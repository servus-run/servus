import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ClipboardPaste,
  Clock,
  KeyRound,
  Pencil,
  Play,
  Plus,
  Rocket,
  Terminal,
  Trash2,
} from "lucide-react";
import type { Action, Service } from "../shared/types.js";
import type { ProjectEnvVariable, ProjectScript, ScriptExecutionResult } from "../shared/workspace-extras.js";
import { api, errorMessage } from "./api.js";
import { CronScheduleField, inspectCronSchedule } from "./CronScheduleField.js";
import { parseEnvironment } from "./environment.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { SideDrawer } from "./SideDrawer.js";
import { ConfirmDialog } from "./ui/index.js";

interface EnvDraftState {
  originalName?: string;
  wasSecret?: boolean;
  name: string;
  value: string;
  secret: boolean;
}

interface ScriptDraftState {
  id?: string;
  name: string;
  description: string;
  command: string;
  serviceId: string;
  hasSchedule: boolean;
  cronExpression: string;
  scheduleEnabled: boolean;
}

export function ProjectExtras({ projectId, services, canWrite }: { projectId: string; services: Service[]; canWrite: boolean }) {
  const client = useQueryClient();
  const envQuery = useQuery({
    queryKey: ["project-env", projectId],
    queryFn: () => api<{ variables: ProjectEnvVariable[] }>(`/projects/${encodeURIComponent(projectId)}/env`),
  });
  const scriptsQuery = useQuery({
    queryKey: ["project-scripts", projectId],
    queryFn: () => api<{ scripts: ProjectScript[] }>(`/projects/${encodeURIComponent(projectId)}/scripts`),
  });

  const [envDraft, setEnvDraft] = useState<EnvDraftState | null>(null);
  const [envValidationError, setEnvValidationError] = useState<Error | null>(null);
  const [bulkEnvOpen, setBulkEnvOpen] = useState(false);
  const [bulkEnvText, setBulkEnvText] = useState("");
  const [bulkEnvAsSecret, setBulkEnvAsSecret] = useState(false);
  const [bulkEnvError, setBulkEnvError] = useState<Error | null>(null);
  const [confirmDeleteEnv, setConfirmDeleteEnv] = useState<string | null>(null);
  const [envSavedNeedRedeploy, setEnvSavedNeedRedeploy] = useState(false);
  const [redeployStatus, setRedeployStatus] = useState<{
    succeeded: number;
    total: number;
    errors: string[];
  } | null>(null);

  const saveEnv = useMutation({
    mutationFn: (variables: Array<{ name: string; value?: string; secret: boolean }>) =>
      api<{ variables: ProjectEnvVariable[] }>(`/projects/${encodeURIComponent(projectId)}/env`, { method: "PUT", body: { variables } }),
    onSuccess: () => {
      setEnvDraft(null);
      setEnvValidationError(null);
      setBulkEnvOpen(false);
      setBulkEnvText("");
      setBulkEnvError(null);
      setEnvSavedNeedRedeploy(true);
      setRedeployStatus(null);
      void client.invalidateQueries({ queryKey: ["project-env", projectId] });
    },
  });
  const deleteEnv = useMutation({
    mutationFn: (name: string) =>
      api(`/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(name)}`, { method: "DELETE" }),
    onSuccess: () => {
      setConfirmDeleteEnv(null);
      setEnvSavedNeedRedeploy(true);
      setRedeployStatus(null);
      void client.invalidateQueries({ queryKey: ["project-env", projectId] });
    },
  });

  const appServices = services.filter((s) => !s.kind || s.kind === "app");
  const redeployTargets = appServices.filter(
    (s) => s.deployedRevision !== null || s.state === "running" || s.state === "failed" || s.state === "stopped",
  );

  const redeployApps = useMutation({
    mutationFn: async (targets: Service[]) => {
      const results = await Promise.allSettled(
        targets.map((service) =>
          api<Action>(`/services/${encodeURIComponent(service.id)}/deploy`, {
            method: "POST",
            body: {},
            idempotent: true,
          }),
        ),
      );
      let succeeded = 0;
      const errors: string[] = [];
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          succeeded += 1;
        } else {
          errors.push(`${targets[index]?.name ?? "Service"}: ${errorMessage(result.reason)}`);
        }
      });
      return { succeeded, total: targets.length, errors };
    },
    onSuccess: (summary) => {
      setRedeployStatus(summary);
      if (summary.errors.length === 0) {
        setEnvSavedNeedRedeploy(false);
      }
      void client.invalidateQueries({ queryKey: ["actions"] });
      void client.invalidateQueries({ queryKey: ["services", projectId] });
      void client.invalidateQueries({ queryKey: ["project", projectId] });
    },
  });

  const [scriptDraft, setScriptDraft] = useState<ScriptDraftState | null>(null);
  const [confirmDeleteScript, setConfirmDeleteScript] = useState<ProjectScript | null>(null);
  const [runResult, setRunResult] = useState<{ script: ProjectScript; result: ScriptExecutionResult } | null>(null);
  const scriptCronStatus = useMemo(() => {
    if (!scriptDraft?.hasSchedule) return null;
    return inspectCronSchedule(scriptDraft.cronExpression);
  }, [scriptDraft?.hasSchedule, scriptDraft?.cronExpression]);

  const saveScript = useMutation({
    mutationFn: (draft: ScriptDraftState) => {
      const cron = draft.hasSchedule ? draft.cronExpression.trim() : "";
      const payload = {
        name: draft.name,
        description: draft.description,
        command: draft.command,
        serviceId: draft.serviceId || null,
        cronExpression: cron || null,
        scheduleEnabled: draft.hasSchedule && draft.scheduleEnabled && Boolean(cron) && Boolean(draft.serviceId),
      };
      return draft.id
        ? api<{ script: ProjectScript }>(`/projects/${encodeURIComponent(projectId)}/scripts/${encodeURIComponent(draft.id)}`, { method: "PUT", body: payload })
        : api<{ script: ProjectScript }>(`/projects/${encodeURIComponent(projectId)}/scripts`, { method: "POST", body: payload });
    },
    onSuccess: () => {
      setScriptDraft(null);
      void client.invalidateQueries({ queryKey: ["project-scripts", projectId] });
      void client.invalidateQueries({ queryKey: ["service-scripts"] });
    },
  });
  const deleteScript = useMutation({
    mutationFn: (scriptId: string) =>
      api(`/projects/${encodeURIComponent(projectId)}/scripts/${encodeURIComponent(scriptId)}`, { method: "DELETE" }),
    onSuccess: () => {
      setConfirmDeleteScript(null);
      void client.invalidateQueries({ queryKey: ["project-scripts", projectId] });
      void client.invalidateQueries({ queryKey: ["service-scripts"] });
    },
  });
  const runScript = useMutation({
    mutationFn: ({ script, serviceId }: { script: ProjectScript; serviceId?: string }) =>
      api<ScriptExecutionResult>(`/projects/${encodeURIComponent(projectId)}/scripts/${encodeURIComponent(script.id)}/run`, {
        method: "POST",
        body: { ...(serviceId ? { serviceId } : {}), timeoutSeconds: 30 },
      }).then((result) => ({ script, result })),
    onSuccess: (data) => setRunResult(data),
  });

  const variables = envQuery.data?.variables ?? [];
  const scripts = scriptsQuery.data?.scripts ?? [];

  return (
    <div className="project-extras-grid">
      <section className="surface details-card" aria-labelledby="project-env-heading">
        <div className="settings-card-header">
          <div className="settings-card-intro">
            <div className="card-heading">
              <KeyRound size={18} aria-hidden="true" />
              <h3 id="project-env-heading">Shared project environment</h3>
            </div>
            <p>Inherited by all application services in this project on deploy. Service-level variables override matching names.</p>
          </div>
          {canWrite ? (
            <div className="settings-list-actions">
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  saveEnv.reset();
                  setBulkEnvError(null);
                  setBulkEnvOpen(true);
                }}
              >
                <ClipboardPaste size={14} aria-hidden="true" />
                Bulk paste .env
              </button>
              <button
                type="button"
                className="button button-primary button-small"
                onClick={() => {
                  saveEnv.reset();
                  setEnvValidationError(null);
                  setEnvDraft({ name: "", value: "", secret: false });
                }}
              >
                <Plus size={15} aria-hidden="true" />
                Add variable
              </button>
            </div>
          ) : null}
        </div>
        <FeatureError error={envQuery.error || deleteEnv.error || redeployApps.error || (envDraft || bulkEnvOpen ? null : saveEnv.error)} />
        {canWrite && (envSavedNeedRedeploy || redeployStatus) ? (
          <div className="info-notice" role="status" style={{ marginBottom: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                {redeployStatus
                  ? redeployStatus.errors.length === 0
                    ? `Queued redeploy for ${redeployStatus.succeeded} of ${redeployStatus.total} app ${redeployStatus.total === 1 ? "service" : "services"}.`
                    : `Queued ${redeployStatus.succeeded} of ${redeployStatus.total} redeploys. Errors: ${redeployStatus.errors.join("; ")}`
                  : redeployTargets.length > 0
                    ? "Shared project variables saved. Redeploy application services to pick up updated values."
                    : "Shared project variables saved. App services will receive them on their next deployment."}
              </span>
            </div>
            {redeployTargets.length > 0 ? (
              <button
                type="button"
                className="button button-primary button-small"
                disabled={redeployApps.isPending}
                onClick={() => redeployApps.mutate(redeployTargets)}
              >
                <Rocket size={14} aria-hidden="true" />
                {redeployApps.isPending
                  ? "Queueing redeploys..."
                  : `Redeploy ${redeployTargets.length} app ${redeployTargets.length === 1 ? "service" : "services"}`}
              </button>
            ) : null}
          </div>
        ) : null}
        {envQuery.isPending ? (
          <FeatureLoading label="Loading shared variables" />
        ) : variables.length ? (
          <ul className="settings-list" aria-label="Shared project environment variables">
            {variables.map((item) => (
              <li className="settings-list-item" key={item.name}>
                <div className="settings-list-copy">
                  <strong className="mono">{item.name}</strong>
                  <span className="mono">{item.secret ? "Encrypted secret" : item.value || "(empty)"}</span>
                </div>
                {canWrite ? (
                  <div className="settings-list-actions">
                    <button
                      type="button"
                      className="button button-small"
                      aria-label={`Edit ${item.name}`}
                      onClick={() => {
                        saveEnv.reset();
                        setEnvValidationError(null);
                        setEnvDraft({
                          originalName: item.name,
                          wasSecret: item.secret,
                          name: item.name,
                          value: item.secret ? "" : item.value ?? "",
                          secret: item.secret,
                        });
                      }}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      disabled={deleteEnv.isPending}
                      onClick={() => {
                        deleteEnv.reset();
                        setConfirmDeleteEnv(item.name);
                      }}
                      aria-label={`Delete ${item.name}`}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="settings-empty">
            <KeyRound size={18} aria-hidden="true" />
            <div>
              <strong>No shared variables yet</strong>
              <p>Define common values or encrypted secrets once and share them across every service in this project.</p>
            </div>
          </div>
        )}
      </section>

      <section className="surface details-card" aria-labelledby="project-scripts-heading">
        <div className="settings-card-header">
          <div className="settings-card-intro">
            <div className="card-heading">
              <Terminal size={18} aria-hidden="true" />
              <h3 id="project-scripts-heading">Saved operational scripts</h3>
            </div>
            <p>Run repeatable maintenance commands (migrations, cache flushes, health checks) inside a running container.</p>
          </div>
          {canWrite ? (
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => {
                saveScript.reset();
                setScriptDraft({
                  name: "",
                  description: "",
                  command: "",
                  serviceId: appServices[0]?.id ?? services[0]?.id ?? "",
                  hasSchedule: false,
                  cronExpression: "",
                  scheduleEnabled: false,
                });
              }}
            >
              <Plus size={15} aria-hidden="true" />
              Add script
            </button>
          ) : null}
        </div>
        <FeatureError error={scriptsQuery.error || deleteScript.error || runScript.error || (scriptDraft ? null : saveScript.error)} />
        {scriptsQuery.isPending ? (
          <FeatureLoading label="Loading saved scripts" />
        ) : scripts.length ? (
          <ul className="settings-list" aria-label="Saved operational scripts">
            {scripts.map((script) => {
              const target = services.find((s) => s.id === script.serviceId);
              return (
                <li className="settings-list-item" key={script.id}>
                  <div className="settings-list-copy">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{script.name}</strong>
                      {script.scheduleEnabled && script.cronExpression ? (
                        <span className="badge status-running">
                          <Clock size={11} aria-hidden="true" style={{ marginRight: 4 }} />
                          {script.scheduleDescription ?? script.cronExpression}
                        </span>
                      ) : null}
                    </div>
                    <span className="mono">{script.command}</span>
                    {script.description || target ? (
                      <small>{[target ? `Target: ${target.name}` : "No default target", script.description].filter(Boolean).join(" - ")}</small>
                    ) : null}
                  </div>
                  {canWrite ? (
                    <div className="settings-list-actions">
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={runScript.isPending || !(script.serviceId || services[0]?.id)}
                        onClick={() => runScript.mutate({ script, serviceId: script.serviceId ?? services[0]?.id })}
                      >
                        <Play size={14} aria-hidden="true" />
                        Run
                      </button>
                      <button
                        type="button"
                        className="button button-small"
                        aria-label={`Edit script ${script.name}`}
                        onClick={() => {
                          saveScript.reset();
                          setScriptDraft({
                            id: script.id,
                            name: script.name,
                            description: script.description,
                            command: script.command,
                            serviceId: script.serviceId ?? "",
                            hasSchedule: Boolean(script.scheduleEnabled || script.cronExpression),
                            cronExpression: script.cronExpression ?? "",
                            scheduleEnabled: script.scheduleEnabled,
                          });
                        }}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="button button-small"
                        disabled={deleteScript.isPending}
                        onClick={() => {
                          deleteScript.reset();
                          setConfirmDeleteScript(script);
                        }}
                        aria-label={`Delete script ${script.name}`}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="settings-empty">
            <Terminal size={18} aria-hidden="true" />
            <div>
              <strong>No saved scripts yet</strong>
              <p>Save one-click maintenance commands to execute inside any running container in this project.</p>
            </div>
          </div>
        )}
      </section>

      {envDraft ? (
        <SideDrawer
          size="sm"
          icon={<KeyRound size={17} />}
          title={envDraft.originalName ? `Edit variable ${envDraft.originalName}` : "Add shared project variable"}
          description="Inherited by application services in this project on next deploy."
          dismissible={!saveEnv.isPending}
          onClose={() => {
            setEnvValidationError(null);
            setEnvDraft(null);
          }}
        >
          <form
            className="sv-side-drawer-form"
            onSubmit={(event) => {
              event.preventDefault();
              setEnvValidationError(null);
              const trimmedName = envDraft.name.trim();
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedName)) {
                setEnvValidationError(new Error("Variable name must use letters, digits, or underscores and cannot start with a digit."));
                return;
              }
              const isNewOrRenamed = !envDraft.originalName || trimmedName !== envDraft.originalName;
              if (isNewOrRenamed && variables.some((v) => v.name === trimmedName)) {
                setEnvValidationError(new Error(`Variable ${trimmedName} already exists. Edit the existing variable instead.`));
                return;
              }
              const keepingExistingSecret =
                Boolean(envDraft.originalName) &&
                trimmedName === envDraft.originalName &&
                Boolean(envDraft.wasSecret) &&
                envDraft.secret &&
                envDraft.value === "";
              if (envDraft.secret && !keepingExistingSecret && !envDraft.value) {
                setEnvValidationError(new Error("Enter a value for this encrypted secret."));
                return;
              }

              const nextEntry: { name: string; value?: string; secret: boolean } = keepingExistingSecret
                ? { name: trimmedName, secret: true }
                : { name: trimmedName, value: envDraft.value, secret: envDraft.secret };

              const remaining = variables
                .filter((v) => v.name !== (envDraft.originalName ?? trimmedName))
                .map((v) => ({
                  name: v.name,
                  secret: v.secret,
                  ...(v.secret ? {} : { value: v.value ?? "" }),
                }));

              saveEnv.mutate([...remaining, nextEntry]);
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={saveEnv.isPending}>
                <label>
                  Variable name
                  <input
                    className="mono"
                    autoFocus
                    required
                    value={envDraft.name}
                    placeholder="APP_REGION"
                    onChange={(e) => {
                      setEnvValidationError(null);
                      setEnvDraft({ ...envDraft, name: e.target.value });
                    }}
                  />
                </label>
                <label>
                  Value
                  <input
                    className="mono"
                    type={envDraft.secret ? "password" : "text"}
                    value={envDraft.value}
                    placeholder={
                      envDraft.originalName && envDraft.wasSecret && envDraft.secret
                        ? "Leave blank to keep stored secret"
                        : ""
                    }
                    onChange={(e) => {
                      setEnvValidationError(null);
                      setEnvDraft({ ...envDraft, value: e.target.value });
                    }}
                  />
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={envDraft.secret}
                    onChange={(e) => {
                      setEnvValidationError(null);
                      setEnvDraft({ ...envDraft, secret: e.target.checked });
                    }}
                  />
                  Encrypt at rest (secret)
                </label>
              </fieldset>
              <FeatureError error={envValidationError ?? saveEnv.error} />
            </div>
            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button
                  type="button"
                  className="button"
                  disabled={saveEnv.isPending}
                  onClick={() => {
                    setEnvValidationError(null);
                    setEnvDraft(null);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="button button-primary" disabled={saveEnv.isPending}>
                  {saveEnv.isPending ? "Saving..." : "Save variable"}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}

      {bulkEnvOpen ? (
        <SideDrawer
          size="md"
          icon={<ClipboardPaste size={17} />}
          title="Bulk paste shared .env"
          description="Paste KEY=value lines (including optional export prefix, quotes, and # comments) to add or update shared project variables."
          dismissible={!saveEnv.isPending}
          onClose={() => {
            setBulkEnvError(null);
            setBulkEnvOpen(false);
          }}
        >
          <form
            className="sv-side-drawer-form"
            onSubmit={(event) => {
              event.preventDefault();
              setBulkEnvError(null);
              try {
                const imported = parseEnvironment(bulkEnvText);
                if (imported.length === 0) {
                  setBulkEnvError(new Error("Paste at least one KEY=value line to import."));
                  return;
                }
                const importedNames = new Set(imported.map((entry) => entry.name));
                const preserved = variables
                  .filter((v) => !importedNames.has(v.name))
                  .map((v) => ({
                    name: v.name,
                    secret: v.secret,
                    ...(v.secret ? {} : { value: v.value ?? "" }),
                  }));
                const additions = imported.map((entry) => ({
                  name: entry.name,
                  value: entry.value ?? "",
                  secret: bulkEnvAsSecret,
                }));
                saveEnv.mutate([...preserved, ...additions]);
              } catch (error) {
                setBulkEnvError(error instanceof Error ? error : new Error("Invalid .env input."));
              }
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={saveEnv.isPending}>
                <label>
                  .env contents
                  <textarea
                    className="mono"
                    rows={10}
                    spellCheck={false}
                    autoFocus
                    value={bulkEnvText}
                    placeholder={"export NODE_ENV=production\nAPI_KEY=\"secret-value\""}
                    onChange={(e) => {
                      setBulkEnvError(null);
                      setBulkEnvText(e.target.value);
                    }}
                  />
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={bulkEnvAsSecret}
                    onChange={(e) => setBulkEnvAsSecret(e.target.checked)}
                  />
                  Encrypt all pasted variables at rest (secrets)
                </label>
              </fieldset>
              <FeatureError error={bulkEnvError ?? saveEnv.error} />
            </div>
            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button
                  type="button"
                  className="button"
                  disabled={saveEnv.isPending}
                  onClick={() => setBulkEnvOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="button button-primary" disabled={saveEnv.isPending}>
                  {saveEnv.isPending ? "Importing..." : "Save imported variables"}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}

      {scriptDraft ? (
        <SideDrawer
          size="md"
          icon={<Terminal size={17} />}
          title={scriptDraft.id ? "Edit saved script" : "Add saved script"}
          description="Command runs with /bin/sh -c inside the target container (30s timeout)."
          dismissible={!saveScript.isPending}
          onClose={() => setScriptDraft(null)}
        >
          <form
            className="sv-side-drawer-form"
            onSubmit={(event) => {
              event.preventDefault();
              saveScript.mutate(scriptDraft);
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={saveScript.isPending}>
                <label>
                  Name
                  <input autoFocus required value={scriptDraft.name} placeholder="Run DB migrations" onChange={(e) => setScriptDraft({ ...scriptDraft, name: e.target.value })} />
                </label>
                <label>
                  Target service
                  <select value={scriptDraft.serviceId} onChange={(e) => setScriptDraft({ ...scriptDraft, serviceId: e.target.value })}>
                    <option value="">Choose at runtime</option>
                    {services.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Command
                  <textarea className="mono" rows={3} required value={scriptDraft.command} placeholder="npm run migrate" onChange={(e) => setScriptDraft({ ...scriptDraft, command: e.target.value })} />
                </label>
                <label>
                  Description (optional)
                  <input value={scriptDraft.description} onChange={(e) => setScriptDraft({ ...scriptDraft, description: e.target.value })} />
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={scriptDraft.hasSchedule}
                    onChange={(e) => {
                      const nextHasSchedule = e.target.checked;
                      setScriptDraft({
                        ...scriptDraft,
                        hasSchedule: nextHasSchedule,
                        cronExpression: nextHasSchedule
                          ? scriptDraft.cronExpression.trim() || "0 2 * * *"
                          : "",
                        scheduleEnabled: nextHasSchedule ? Boolean(scriptDraft.serviceId) : false,
                      });
                    }}
                  />
                  Configure recurring cron schedule (UTC)
                </label>
                {scriptDraft.hasSchedule ? (
                  <>
                    <CronScheduleField
                      value={scriptDraft.cronExpression}
                      disabled={saveScript.isPending}
                      onChange={(nextCron) => setScriptDraft({ ...scriptDraft, cronExpression: nextCron })}
                    />
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={scriptDraft.scheduleEnabled}
                        disabled={!scriptDraft.serviceId}
                        onChange={(e) => setScriptDraft({ ...scriptDraft, scheduleEnabled: e.target.checked })}
                      />
                      Enable automatic execution on this schedule (requires a target service)
                    </label>
                  </>
                ) : null}
              </fieldset>
              <FeatureError error={saveScript.error} />
            </div>
            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button type="button" className="button" disabled={saveScript.isPending} onClick={() => setScriptDraft(null)}>Cancel</button>
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={saveScript.isPending || Boolean(scriptCronStatus && !scriptCronStatus.ok)}
                >
                  {saveScript.isPending ? "Saving..." : "Save script"}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}

      {runResult ? (
        <SideDrawer
          size="lg"
          icon={<Terminal size={17} />}
          title={`Script output: ${runResult.script.name}`}
          description={`Exit code ${runResult.result.exitCode} in ${runResult.result.durationMs}ms${runResult.result.truncated ? " (output truncated at 64 KiB)" : ""}.`}
          dismissible
          onClose={() => setRunResult(null)}
        >
          <div className="sv-side-drawer-body">
            <div className="servus-terminal-box">
              <div className="servus-terminal-head">
                <span className="mono">{runResult.script.command}</span>
                <span className="mono">exit {runResult.result.exitCode}</span>
              </div>
              <pre className="servus-terminal-pre">{runResult.result.output || "(no output)"}</pre>
            </div>
          </div>
          <div className="sv-side-drawer-footer">
            <div className="sv-side-drawer-footer-actions">
              <button type="button" className="button button-primary" onClick={() => setRunResult(null)}>Close</button>
            </div>
          </div>
        </SideDrawer>
      ) : null}

      <ConfirmDialog
        open={confirmDeleteEnv !== null}
        variant="danger"
        title="Delete shared variable"
        description={
          confirmDeleteEnv ? (
            <>
              Delete shared variable <code className="mono">{confirmDeleteEnv}</code>? Services inheriting it will lose this value on their next deployment.
            </>
          ) : (
            ""
          )
        }
        confirmLabel="Delete variable"
        busy={deleteEnv.isPending}
        onConfirm={() => {
          if (confirmDeleteEnv) deleteEnv.mutate(confirmDeleteEnv);
        }}
        onClose={() => {
          if (!deleteEnv.isPending) setConfirmDeleteEnv(null);
        }}
      />

      <ConfirmDialog
        open={confirmDeleteScript !== null}
        variant="danger"
        title="Delete operational script"
        description={
          confirmDeleteScript ? (
            <>
              Delete saved script <strong>{confirmDeleteScript.name}</strong>? Any configured automatic cron schedule for this script will stop.
            </>
          ) : (
            ""
          )
        }
        confirmLabel="Delete script"
        busy={deleteScript.isPending}
        onConfirm={() => {
          if (confirmDeleteScript) deleteScript.mutate(confirmDeleteScript.id);
        }}
        onClose={() => {
          if (!deleteScript.isPending) setConfirmDeleteScript(null);
        }}
      />
    </div>
  );
}
