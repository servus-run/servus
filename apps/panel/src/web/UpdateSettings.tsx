import { randomUuid } from "./random-uuid.js";
import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { z } from "zod";
import { FeatureModal } from "./feature-ui.js";
import { api, RequestError } from "./api.js";
import { ReleaseNotes } from "./ReleaseNotes.js";
import { version as packageVersion } from "../../package.json";
import {
  DetailList,
  DetailRow,
  Field,
  Fieldset,
  InlineActions,
  RadioCardGroup,
  SettingsSection,
  StatusPill,
  TextInput,
  ToggleRow,
} from "./ui/index.js";

type UpdateDiscovery =
  | { status: "checking" | "unavailable" }
  | { status: "no_newer_version" | "ahead"; current: string; latest: string }
  | { status: "release_pending"; tag: string }
  | { status: "candidate"; tag: string; commit: string; digest: string };
type UpdateOperation = { status: "accepted" | "verifying" | "verified" | "verification_failed" | "recovery_required" };
type UpdatePreparation = { status: "preparing" | "prepared" | "completed" | "recovery_required" };
type UpdateApplication = { status: "requested" | "dispatching" | "awaiting_completion" | "completed" | "recovery_required" };

const storageKey = "servus.update.operation.v1";
const savedUpdate = z.strictObject({
  operationId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  tag: z.string().regex(/^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/).max(64),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  stage: z.enum(["submit", "verifying", "preparing", "applying", "verification_failed", "retry_verification", "attention"]),
});
type SavedUpdate = z.infer<typeof savedUpdate>;
class StorageError extends Error {}

function atLeastVersion(current: string, target: string): boolean {
  const parse = (value: string) =>
    /^(?:v)?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(value)?.slice(1).map((part) => BigInt(part));
  const installed = parse(current);
  const wanted = parse(target);
  if (!installed || !wanted) return false;
  for (let index = 0; index < 3; index++) {
    if (installed[index] !== wanted[index]) return installed[index]! > wanted[index]!;
  }
  return true;
}

function readUpdate(): SavedUpdate | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = savedUpdate.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function useUpdateDiscovery(enabled: boolean) {
  const capability = useQuery({
    queryKey: ["updates"],
    queryFn: () => api<{ applyAvailable: boolean; currentVersion?: string }>("/updates"),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
  const discovery = useQuery({
    queryKey: ["updates", "discovery"],
    queryFn: () => api<{ discovery: UpdateDiscovery }>("/updates/discovery"),
    enabled: enabled && Boolean(capability.data?.applyAvailable),
    retry: false,
    staleTime: 60_000,
    refetchInterval: (query) => (query.state.data?.discovery.status === "checking" ? 5_000 : 6 * 60 * 60 * 1000),
  });
  return { capability, discovery };
}

type Preferences = {
  automatic: boolean;
  installTime: string;
  timeZone: string;
  channel: "production" | "beta";
  lastAutomaticUpdate: { operationId: string; tag: string; stage: string } | null;
};

function UpdatePolicySettings() {
  const id = useId();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Pick<Preferences, "automatic" | "channel" | "installTime" | "timeZone"> | null>(null);
  const [saved, setSaved] = useState(false);

  const query = useQuery({
    queryKey: ["updates", "preferences"],
    queryFn: () => api<{ preferences: Preferences }>("/updates/preferences"),
    retry: false,
    refetchInterval: 15000,
  });

  const mutation = useMutation({
    mutationFn: (body: Pick<Preferences, "automatic" | "channel" | "installTime" | "timeZone">) =>
      api<{ preferences: Preferences }>("/updates/preferences", { method: "PUT", body }),
    onSuccess: (data) => {
      client.setQueryData(["updates", "preferences"], data);
      setDraft(null);
      setSaved(true);
      void client.invalidateQueries({ queryKey: ["updates", "discovery"] });
    },
  });

  const value = draft ?? query.data?.preferences;
  if (!value) {
    return (
      <p className="sv-settings-status-line" role="status">
        {query.error
          ? "Update preferences are unavailable. The host update service may need to be upgraded."
          : "Loading update preferences..."}
      </p>
    );
  }

  const change = (next: Pick<Preferences, "automatic" | "channel" | "installTime" | "timeZone">) => {
    setDraft(next);
    setSaved(false);
    mutation.reset();
  };
  const automatic = query.data?.preferences.lastAutomaticUpdate;

  return (
    <form
      className="sv-settings-form sv-settings-subsection"
      onSubmit={(event) => {
        event.preventDefault();
        mutation.mutate({
          automatic: value.automatic,
          channel: value.channel,
          installTime: value.installTime,
          timeZone: value.timeZone,
        });
      }}
    >
      <Fieldset legend="Update preferences" legendSrOnly variant="plain" disabled={mutation.isPending}>
        <ToggleRow
          id={`${id}-auto`}
          title="Automatic updates"
          description="Check and install new versions from the selected channel at the scheduled time. Turning this off does not interrupt an update already started."
          checked={value.automatic}
          onChange={(checked) => change({ ...value, automatic: checked })}
        />

        <Fieldset legend="Release channel" variant="plain">
          <RadioCardGroup
            name="update-channel"
            columns={2}
            value={value.channel}
            onChange={(channel) => change({ ...value, channel })}
            options={[
              {
                value: "production",
                title: "Production",
                description: "Published GitHub releases only. Drafts and prereleases are excluded.",
              },
              {
                value: "beta",
                title: "Beta",
                description: "Every new version tag, including builds without a production release. Signatures are verified before installation.",
              },
            ]}
          />
        </Fieldset>

        <div style={{ maxWidth: 280 }}>
          <Field
            htmlFor={`${id}-install-time`}
            label={`Installation time (${value.timeZone})`}
            description="Default: 02:00. Automatic installation starts within five minutes of this time. Manual installation is always available."
            descriptionId={`${id}-install-time-help`}
          >
            <TextInput
              id={`${id}-install-time`}
              type="time"
              required
              aria-describedby={`${id}-install-time-help`}
              value={value.installTime}
              onChange={(event) => change({ ...value, installTime: event.target.value })}
            />
          </Field>
        </div>

        <InlineActions>
          <button type="submit" className="button" disabled={!draft || mutation.isPending}>
            {mutation.isPending ? "Saving..." : "Save preferences"}
          </button>
          {saved ? (
            <p className="sv-ui-description" role="status">
              Update preferences saved.
            </p>
          ) : null}
        </InlineActions>
      </Fieldset>

      {mutation.error ? (
        <p role="alert" className="error-notice" style={{ margin: 0 }}>
          Could not save update preferences. Try again.
        </p>
      ) : null}
      {automatic ? (
        <p className="sv-settings-status-line" role="status">
          Automatic update {automatic.tag}:{" "}
          {automatic.stage === "attention"
            ? "needs attention. Check the update service logs; this version will not be retried automatically."
            : automatic.stage}
          .
        </p>
      ) : null}
    </form>
  );
}

export function UpdateSettings() {
  const [confirmation, setConfirmation] = useState<{ tag: string; commit: string; digest: string; channel: string } | null>(null);
  const [run, setRun] = useState<SavedUpdate | null>(readUpdate);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [missingOperation, setMissingOperation] = useState(false);
  const [staleProgress, setStaleProgress] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [alreadyCurrent, setAlreadyCurrent] = useState<string | null>(null);
  const [resume, setResume] = useState(0);
  const { capability, discovery } = useUpdateDiscovery(true);
  const health = useQuery({
    queryKey: ["panel-health"],
    queryFn: () => api<{ version?: string }>("/health"),
    enabled: capability.isSuccess && !capability.data.currentVersion,
    retry: false,
    staleTime: 60_000,
  });
  const installedVersion =
    capability.data?.currentVersion ?? (health.data?.version === "unknown" ? undefined : health.data?.version);
  const policy = useQuery({
    queryKey: ["updates", "preferences"],
    queryFn: () => api<{ preferences: Preferences }>("/updates/preferences"),
    enabled: Boolean(capability.data?.applyAvailable),
    retry: false,
  });

  useEffect(() => {
    if (!run || run.stage === "attention" || run.stage === "verification_failed" || !capability.data?.applyAvailable) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = (next: SavedUpdate) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        throw new StorageError();
      }
      setRun(next);
    };
    const clearIfAlreadyInstalled = async (): Promise<boolean> => {
      let current: string | undefined;
      try {
        const cap = await api<{ currentVersion?: string }>("/updates", { signal: controller.signal });
        current = cap.currentVersion;
        if (!current) {
          try {
            const h = await api<{ status?: string; version?: string }>("/health", { signal: controller.signal });
            if (h.status === "ok" && typeof h.version === "string") current = h.version;
          } catch {
            /* Older installations may not expose build information. */
          }
        }
        if (!current || !/^(?:v)?\d+\.\d+\.\d+$/.test(current)) {
          const result = await api<{ discovery: UpdateDiscovery }>("/updates/discovery", { signal: controller.signal });
          if (result.discovery.status === "no_newer_version" || result.discovery.status === "ahead") {
            current = result.discovery.current;
          }
        }
      } catch {
        return false;
      }
      if (!current || !atLeastVersion(current, run.tag) || controller.signal.aborted) return false;
      const saved = readUpdate();
      if (
        saved?.operationId !== run.operationId ||
        saved.stage !== run.stage ||
        saved.tag !== run.tag ||
        saved.commit !== run.commit ||
        saved.digest !== run.digest
      ) {
        setRun(saved);
        return true;
      }
      try {
        localStorage.removeItem(storageKey);
      } catch {
        throw new StorageError();
      }
      setRun(null);
      setFailure("");
      setMessage("");
      setMissingOperation(false);
      setStaleProgress(false);
      setCompleted(false);
      setAlreadyCurrent(`v${current.replace(/^v/, "")}`);
      void capability.refetch();
      void discovery.refetch();
      return true;
    };
    const tick = async () => {
      const path = `/updates/${run.operationId}`;
      try {
        const options = { signal: controller.signal };
        if (run.stage === "submit") {
          setMessage("Starting update...");
          const { operationId, tag, commit, digest } = run;
          await api<{ operation: UpdateOperation }>("/updates", {
            ...options,
            method: "POST",
            body: { operationId, tag, commit, digest },
          });
          save({ ...run, stage: "verifying" });
          return;
        }
        if (run.stage === "retry_verification") {
          setMessage("Retrying release verification...");
          await api<{ operation: UpdateOperation }>(`${path}/retry`, { ...options, method: "POST", body: {} });
          save({ ...run, stage: "verifying" });
          return;
        }
        if (run.stage === "verifying") {
          setMessage("Checking the release signature...");
          const { operation } = await api<{ operation: UpdateOperation }>(path, options);
          if (operation.status === "verified") {
            save({ ...run, stage: "preparing" });
            return;
          }
          if (operation.status === "verification_failed" || operation.status === "recovery_required") {
            save({ ...run, stage: operation.status === "verification_failed" ? "verification_failed" : "attention" });
            setFailure(
              operation.status === "verification_failed"
                ? "The release could not be verified. Check the update service logs."
                : "The update needs attention. Check the server before trying again.",
            );
            return;
          }
        } else if (run.stage === "preparing") {
          setMessage("Preparing the update...");
          const { operation } = await api<{ operation: UpdatePreparation }>(`${path}/prepare`, {
            ...options,
            method: "POST",
            body: {},
          });
          if (operation.status === "prepared" || operation.status === "completed") {
            save({ ...run, stage: "applying" });
            return;
          }
          if (operation.status === "recovery_required") {
            save({ ...run, stage: "attention" });
            setFailure("The update needs attention. Check the server before trying again.");
            return;
          }
        } else {
          setMessage("Installing the update. The panel may briefly disconnect...");
          let operation: UpdateApplication;
          try {
            ({ operation } = await api<{ operation: UpdateApplication }>(`${path}/apply`, options));
          } catch (error) {
            if (!(error instanceof RequestError && error.status === 404)) throw error;
            if (await clearIfAlreadyInstalled()) return;
            ({ operation } = await api<{ operation: UpdateApplication }>(`${path}/apply`, {
              ...options,
              method: "POST",
              body: {},
            }));
          }
          if (operation.status === "completed") {
            try {
              localStorage.removeItem(storageKey);
            } catch {
              throw new StorageError();
            }
            setRun(null);
            setCompleted(true);
            setMessage("");
            void capability.refetch();
            void discovery.refetch();
            return;
          }
          if (operation.status === "recovery_required") {
            save({ ...run, stage: "attention" });
            setFailure("The update needs attention. Check the server before trying again.");
            return;
          }
        }
        setFailure("");
        timer = setTimeout(tick, run.stage === "preparing" ? 15000 : 5000);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof StorageError) {
          setFailure("Could not save update progress in this browser. Enable browser storage and try again.");
          return;
        }
        if (!(error instanceof RequestError) || error.status === 0 || error.status === 429 || error.status >= 500) {
          const restarting =
            error instanceof RequestError &&
            (error.code === "MAINTENANCE" || error.status === 502 || error.status === 503);
          setMessage(
            restarting && run.stage === "applying"
              ? "Installing the update and restarting Servus..."
              : "Waiting for the update service...",
          );
          timer = setTimeout(
            tick,
            error instanceof RequestError && error.status === 429 ? 60000 : restarting ? 5000 : 15000,
          );
          return;
        }
        if (error instanceof RequestError && error.status === 404) {
          setMissingOperation(true);
          setFailure(
            "This update operation is no longer available. Clear the saved browser progress, then check the update status before starting again.",
          );
          return;
        }
        if (error instanceof RequestError && error.status === 400 && error.code === "INVALID_UPDATE") {
          try {
            await api(`${path}/apply`, { signal: controller.signal });
          } catch (statusError) {
            if (statusError instanceof RequestError && statusError.status === 404) {
              try {
                if (await clearIfAlreadyInstalled()) return;
              } catch {
                setFailure("Could not clear update progress in this browser.");
                return;
              }
              setStaleProgress(true);
              setMessage("");
              setFailure(
                "The saved update cannot be resumed. Clear its browser progress and check for updates again; this does not cancel a server operation.",
              );
              return;
            }
          }
        }
        setFailure(error.message);
      }
    };
    void tick();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [run, capability.data?.applyAvailable, resume]);

  const candidate = completed || discovery.isFetching ? undefined : discovery.data?.discovery;
  const start = () => {
    if (!confirmation) return;
    try {
      const next: SavedUpdate = {
        operationId: randomUuid(),
        tag: confirmation.tag,
        commit: confirmation.commit,
        digest: confirmation.digest,
        stage: "submit",
      };
      localStorage.setItem(storageKey, JSON.stringify(next));
      setFailure("");
      setCompleted(false);
      setAlreadyCurrent(null);
      setConfirmation(null);
      setRun(next);
    } catch {
      setFailure("Could not save update progress in this browser. Enable browser storage and try again.");
    }
  };

  return (
    <SettingsSection
      id="updates"
      title="Updates"
      description="Manage installed Servus releases, automatic update schedules, and signed manual upgrades."
      icon={<RefreshCw size={16} aria-hidden="true" />}
      actions={
        <StatusPill tone={candidate?.status === "candidate" ? "accent" : "neutral"}>
          <span className="mono">{installedVersion ?? packageVersion}</span>
        </StatusPill>
      }
    >
      <div className="sv-settings-form">
        <DetailList>
          <DetailRow
            label={installedVersion ? "Installed version" : "Package version"}
            mono
            value={installedVersion ?? packageVersion}
          />
        </DetailList>

        {capability.data?.applyAvailable ? <UpdatePolicySettings /> : null}

        <div className="sv-settings-subsection">
          {capability.isPending ? (
            <p className="sv-settings-status-line">Checking update settings...</p>
          ) : capability.error ? (
            <p className="error-notice" role="alert" style={{ margin: 0 }}>
              Could not load update settings.
            </p>
          ) : !capability.data?.applyAvailable ? (
            <p className="sv-settings-status-line">Updates are not configured on this installation.</p>
          ) : run ? (
            <div className="sv-settings-form">
              <p className="sv-settings-status-line">
                <strong>Update {run.tag}</strong>
              </p>
              <p className="sv-settings-status-line" role="status" aria-live="polite">
                {missingOperation
                  ? "Update status unavailable."
                  : staleProgress
                    ? "Saved update progress needs attention."
                    : run.stage === "attention"
                      ? "Update needs attention."
                      : run.stage === "verification_failed"
                        ? "Release verification failed."
                        : message || "Checking update progress..."}
              </p>
              {failure ? (
                <div className="error-notice" role="alert" style={{ margin: 0 }}>
                  {failure}
                </div>
              ) : null}
              <InlineActions>
                {run.stage === "verification_failed" ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      try {
                        const next = { ...run, stage: "retry_verification" as const };
                        localStorage.setItem(storageKey, JSON.stringify(next));
                        setFailure("");
                        setRun(next);
                      } catch {
                        setFailure("Could not save update progress in this browser. Enable browser storage and try again.");
                      }
                    }}
                  >
                    Retry verification
                  </button>
                ) : null}
                {missingOperation || staleProgress ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      try {
                        localStorage.removeItem(storageKey);
                        setRun(null);
                        setMissingOperation(false);
                        setStaleProgress(false);
                        setFailure("");
                        setMessage("");
                        void discovery.refetch();
                      } catch {
                        setFailure("Could not clear update progress in this browser.");
                      }
                    }}
                  >
                    Clear saved progress
                  </button>
                ) : null}
                {failure &&
                !missingOperation &&
                !staleProgress &&
                run.stage !== "attention" &&
                run.stage !== "verification_failed" ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      setFailure("");
                      setResume((value) => value + 1);
                    }}
                  >
                    Check again
                  </button>
                ) : null}
              </InlineActions>
            </div>
          ) : (
            <div className="sv-settings-form">
              <p className="sv-settings-status-line">Check for a new version of Servus.</p>
              {completed ? (
                <p className="sv-settings-status-line" role="status">
                  Update installed.{" "}
                  <button type="button" className="button button-small" onClick={() => window.location.reload()}>
                    Reload panel
                  </button>
                </p>
              ) : null}
              {alreadyCurrent ? (
                <p className="sv-settings-status-line" role="status">
                  Version {alreadyCurrent} is already installed. The old saved update progress was cleared; no new
                  installation was started.
                </p>
              ) : null}
              {discovery.error ? (
                <div className="error-notice" role="alert" style={{ margin: 0 }}>
                  Could not check for updates. Try again.
                </div>
              ) : null}
              {failure ? (
                <div className="error-notice" role="alert" style={{ margin: 0 }}>
                  {failure}
                </div>
              ) : null}
              {discovery.isFetching || candidate?.status === "checking" ? (
                <p className="sv-settings-status-line" role="status">
                  Checking for updates...
                </p>
              ) : null}
              {candidate?.status === "unavailable" ? (
                <p className="sv-settings-status-line" role="status">
                  Update information is unavailable. Try again later.
                </p>
              ) : null}
              {candidate?.status === "no_newer_version" ? (
                <p className="sv-settings-status-line" role="status">
                  Servus is up to date.
                </p>
              ) : null}
              {candidate?.status === "ahead" ? (
                <p className="sv-settings-status-line" role="status">
                  This installation is newer than the latest release.
                </p>
              ) : null}
              {candidate?.status === "release_pending" ? (
                <p className="sv-settings-status-line" role="status">
                  Release {candidate.tag} is not ready yet.
                </p>
              ) : null}
              {candidate?.status === "candidate" ? (
                <p className="sv-settings-status-line" role="status">
                  Version {candidate.tag} is available. Its signature will be checked before installation.
                </p>
              ) : null}
              <InlineActions className="sv-update-actions-bar">
                <button
                  type="button"
                  className="button"
                  disabled={discovery.isFetching || candidate?.status === "checking"}
                  onClick={() => {
                    setCompleted(false);
                    void discovery.refetch();
                  }}
                >
                  Check for updates
                </button>
                {candidate?.status === "candidate" ? (
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={() => {
                      if (candidate?.status === "candidate") {
                        setConfirmation({
                          ...candidate,
                          channel: policy.data?.preferences.channel ?? "production",
                        });
                      }
                    }}
                  >
                    Install update
                  </button>
                ) : null}
              </InlineActions>
            </div>
          )}
        </div>
      </div>

      {confirmation ? (
        <FeatureModal
          title={`Install ${confirmation.tag}?`}
          description="The panel may briefly disconnect during installation. Keep this tab open to follow its progress."
          onClose={() => setConfirmation(null)}
        >
          <div className="update-confirm-body">
            <p>
              Version: <strong>{confirmation.tag}</strong> · Channel:{" "}
              <strong>{confirmation.channel === "beta" ? "Beta" : "Production"}</strong>
            </p>
            <ReleaseNotes tag={confirmation.tag} />
            <p>
              The release signature will be verified before installation. Install now, independently of the automatic
              update schedule?
            </p>
            <div className="update-confirm-actions">
              <button type="button" className="button" autoFocus onClick={() => setConfirmation(null)}>
                Cancel
              </button>
              <button type="button" className="button button-primary" onClick={start}>
                Confirm installation
              </button>
            </div>
          </div>
        </FeatureModal>
      ) : null}
    </SettingsSection>
  );
}
