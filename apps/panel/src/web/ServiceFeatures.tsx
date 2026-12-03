import "./service-setup.css";
import { randomUuid } from "./random-uuid.js";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Box,
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  Folder,
  Globe2,
  HardDrive,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  Action,
  ActionDetail,
  ConnectionInfo,
  ContainerInfo,
  DomainConfig,
  EnvironmentVariable,
  MountConfig,
  Project,
  Service,
} from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { SourcePanel } from "./SourcePanel.js";
import { DatabaseRestore } from "./DatabaseRestore.js";
import { DatabaseConnectionString, DatabaseExternalAccess } from "./DatabaseExternalAccess.js";
import { BackupSettings } from "./BackupSettings.js";
import { ServiceMetricsHistoryPanel } from "./ServiceMetricsHistory.js";
import { RuntimeLogsViewer } from "./RuntimeLogsViewer.js";
import { DomainsRedirectsPanel } from "./DomainsRedirectsPanel.js";
import { VolumeBackupSettings } from "./VolumeBackupSettings.js";
import { ServiceSecurityPanel } from "./ServiceSecurityPanel.js";
import { ServiceScriptsPanel } from "./ServiceScriptsPanel.js";
import { ResourcesPanel } from "./ResourcesPanel.js";
import { combineEnvironment, formatEnvironment } from "./environment.js";
import { TerminalBoundary } from "./TerminalBoundary.js";
import {
  FeatureError,
  FeatureLoading,
  FeatureModal,
  SaveFooter,
  useServiceSave,
} from "./feature-ui.js";

const Console = lazy(() => import("./ServiceConsole.js"));
export type ServiceTab =
  | "overview"
  | "source"
  | "logs"
  | "security"
  | "domains"
  | "environment"
  | "deployments"
  | "scripts"
  | "storage"
  | "backups"
  | "resources"
  | "console";
export const serviceTabs: { id: ServiceTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "source", label: "Source" },
  { id: "logs", label: "Logs" },
  { id: "security", label: "Security" },
  { id: "domains", label: "Domains & Redirects" },
  { id: "environment", label: "Environment" },
  { id: "deployments", label: "Deployments" },
  { id: "scripts", label: "Scripts" },
  { id: "storage", label: "Storage" },
  { id: "backups", label: "Backups" },
  { id: "resources", label: "Resources" },
  { id: "console", label: "Console" },
];

export function ServiceConfigurationPanel({
  service,
  tab,
  admin,
  canWrite = admin,
}: {
  service: Service;
  tab: ServiceTab;
  admin: boolean;
  canWrite?: boolean;
}) {
  if (tab === "source") return <SourcePanel service={service} admin={admin} />;
  if (tab === "security") return <ServiceSecurityPanel service={service} canWrite={canWrite} />;
  if (tab === "backups") return (service.kind ?? "app") === "app"
    ? <VolumeBackupSettings service={service} canWrite={canWrite} admin={admin} />
    : <>
      {canWrite && <DatabaseTransfer service={service} admin={admin} />}
      <BackupSettings service={service} canWrite={canWrite} admin={admin} />
    </>;
  if (tab === "environment") return <EnvironmentPanel service={service} />;
  if (tab === "domains") return <DomainsRedirectsPanel service={service} canWrite={canWrite} admin={admin} />;
  if (tab === "scripts") return <ServiceScriptsPanel service={service} canWrite={canWrite} />;
  if (tab === "storage")
    return <StoragePanel service={service} admin={admin} />;
  if (tab === "resources") return <ResourcesPanel service={service} canWrite={canWrite} />;
  if (tab === "logs") return <RuntimeLogsViewer service={service} />;
  if (tab === "console")
    return (
      <TerminalBoundary key={service.id}>
        <Suspense
          fallback={
            <div className="surface loading-surface">
              <FeatureLoading label="Loading terminal" />
            </div>
          }
        >
          <Console service={service} />
        </Suspense>
      </TerminalBoundary>
    );
  return null;
}


interface SecretRow {
  id: string;
  name: string;
  secretRef?: string;
  value: string;
  replace: boolean;
}
const secretRows = (variables: EnvironmentVariable[] = []): SecretRow[] =>
  variables
    .filter((entry) => entry.secret || entry.secretRef)
    .map((entry) => ({
      id: randomUuid(),
      name: entry.name,
      secretRef: entry.secretRef,
      value: "",
      replace: !entry.secretRef,
    }));

function EnvironmentPanel({ service }: { service: Service }) {
  const [text, setText] = useState(
    formatEnvironment(service.environment ?? []),
  );
  const [secrets, setSecrets] = useState<SecretRow[]>(() =>
    secretRows(service.environment),
  );
  const [validation, setValidation] = useState<Error | null>(null);
  const save = useServiceSave(service);
  const update = (id: string, patch: Partial<SecretRow>) =>
    setSecrets((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  return (
    <form
      className="surface configuration-card feature-wide"
      onChange={() => {
        save.reset();
        setValidation(null);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const entries = secrets.map((row) => ({
            name: row.name,
            secret: true,
            ...(row.replace
              ? { value: row.value }
              : { secretRef: row.secretRef }),
          }));
          const environment = combineEnvironment(text, entries);
          save.mutate(
            { environment },
            {
              onSuccess: (value) => {
                setSecrets(secretRows(value.environment));
                setText(formatEnvironment(value.environment ?? []));
              },
            },
          );
        } catch (error) {
          setValidation(
            error instanceof Error
              ? error
              : new Error("Invalid environment variables."),
          );
        }
      }}
    >
      <div className="configuration-intro">
        <div className="card-heading">
          <FileCode2 size={19} />
          <h2>Environment variables</h2>
        </div>
        <p>
          Save variables for the next deployment. Stored secret values are never
          returned to this editor.
        </p>
      </div>
      <fieldset
        className="configuration-fields feature-full-width"
        disabled={save.isPending}
      >
        <label>
          Variables
          <textarea
            className="mono environment-editor"
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={9}
            spellCheck={false}
            placeholder={"APP_ENV=production\nPORT=3000"}
          />
          <small>
            One KEY=value per line. Blank lines and # comments are allowed. No
            variable expansion or export prefix. Double-quoted values support
            JSON escapes such as {String.raw`\n`}. Raw multiline blocks are not
            supported.
          </small>
        </label>
        <div className="feature-section-heading">
          <div>
            <h3>Encrypted secrets</h3>
            <p>
              Keep an existing value, explicitly replace it, or remove its row.
            </p>
          </div>
          <button
            type="button"
            className="button button-small"
            onClick={() =>
              setSecrets((rows) => [
                ...rows,
                { id: randomUuid(), name: "", value: "", replace: true },
              ])
            }
          >
            <Plus size={15} />
            Add secret
          </button>
        </div>
        {secrets.length ? (
          <div className="secret-rows">
            {secrets.map((row) => (
              <div className="secret-row" key={row.id}>
                <div className="secret-row-fields">
                  <label>
                    Variable name
                    <input
                      className="mono"
                      value={row.name}
                      onChange={(event) =>
                        update(row.id, { name: event.target.value })
                      }
                      placeholder="API_KEY"
                      pattern="[A-Za-z_][A-Za-z0-9_]*"
                      required
                    />
                  </label>
                  <label>
                    {row.secretRef && !row.replace
                      ? "Saved value"
                      : "Secret value"}
                    <input
                      type="password"
                      value={row.value}
                      onChange={(event) =>
                        update(row.id, { value: event.target.value })
                      }
                      disabled={!row.replace}
                      autoComplete="new-password"
                      placeholder={
                        row.secretRef && !row.replace
                          ? "Stored encrypted"
                          : "Enter a secret value"
                      }
                      required={!row.secretRef}
                    />
                  </label>
                  <button
                    type="button"
                    className="icon-button remove-row"
                    aria-label={`Remove secret ${row.name || "row"}`}
                    onClick={() =>
                      setSecrets((rows) =>
                        rows.filter((item) => item.id !== row.id),
                      )
                    }
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
                {row.secretRef ? (
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={row.replace}
                      onChange={(event) =>
                        update(row.id, {
                          replace: event.target.checked,
                          value: "",
                        })
                      }
                    />
                    Replace the stored value
                  </label>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="feature-empty-copy">
            No encrypted environment secrets configured.
          </p>
        )}
        <FeatureError error={validation ?? save.error} />
      </fieldset>
      <SaveFooter pending={save.isPending} saved={save.isSuccess} />
    </form>
  );
}

function StoragePanel({
  service,
  admin,
}: {
  service: Service;
  admin: boolean;
}) {
  const [mounts, setMounts] = useState<(MountConfig & { rowId: string })[]>(
    () =>
      (service.mounts ?? []).map((mount) => ({
        ...mount,
        rowId: randomUuid(),
      })),
  );
  const save = useServiceSave(service);
  const update = (id: string, patch: Partial<MountConfig>) =>
    setMounts((rows) =>
      rows.map((row) => (row.rowId === id ? { ...row, ...patch } : row)),
    );
  return (
    <form
      className="surface configuration-card feature-wide"
      onChange={() => save.reset()}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({
          mounts: mounts.map(({ rowId, ...mount }) =>
            mount.type === "file"
              ? { ...mount, content: mount.content ?? "", readOnly: true }
              : mount,
          ),
        });
      }}
    >
      <div className="configuration-intro">
        <div className="card-heading">
          <HardDrive size={19} />
          <h2>Persistent storage</h2>
        </div>
        <p>
          Managed volumes survive container replacement. File mounts contain the
          saved text. Host bind paths require administrator access.
        </p>
      </div>
      <fieldset
        className="configuration-fields feature-full-width"
        disabled={save.isPending}
      >
        {mounts.map((row) => (
          <div className="mount-editor" key={row.rowId}>
            <div className="feature-section-heading">
              <h3>
                {row.type === "volume"
                  ? "Managed volume"
                  : row.type === "file"
                    ? "Configuration file"
                    : "Host bind mount"}
              </h3>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove mount ${row.name || "row"}`}
                onClick={() =>
                  setMounts((rows) =>
                    rows.filter((item) => item.rowId !== row.rowId),
                  )
                }
              >
                <Trash2 size={17} />
              </button>
            </div>
            <div className="form-grid">
              <label>
                Type
                <select
                  value={row.type}
                  onChange={(event) =>
                    update(row.rowId, {
                      type: event.target.value as MountConfig["type"],
                      readOnly: event.target.value === "file",
                    })
                  }
                >
                  <option value="volume">Managed volume</option>
                  <option value="file">Text file</option>
                  <option value="bind" disabled={!admin}>
                    Host bind mount
                  </option>
                </select>
              </label>
              <label>
                Name
                <input
                  value={row.name}
                  onChange={(event) =>
                    update(row.rowId, { name: event.target.value })
                  }
                  required
                  pattern="[a-z0-9][a-z0-9-]*"
                  placeholder="data"
                />
              </label>
            </div>
            <label>
              Container target
              <input
                className="mono"
                value={row.target}
                onChange={(event) =>
                  update(row.rowId, { target: event.target.value })
                }
                required
                pattern="/.*"
                placeholder="/app/data"
              />
            </label>
            {row.type === "file" ? (
              <label>
                File contents
                <textarea
                  className="mono file-editor"
                  rows={7}
                  value={row.content ?? ""}
                  onChange={(event) =>
                    update(row.rowId, { content: event.target.value })
                  }
                  spellCheck={false}
                />
                <small>
                  File content is visible to users who can read this service
                  configuration. Use encrypted environment variables for
                  secrets.
                </small>
              </label>
            ) : null}
            {row.type === "bind" ? (
              <label>
                Approved host source
                <input
                  className="mono"
                  value={row.source ?? ""}
                  onChange={(event) =>
                    update(row.rowId, { source: event.target.value })
                  }
                  required
                  pattern="/.*"
                  placeholder="/var/lib/panel/mounts/data"
                  disabled={!admin}
                />
                <small>
                  The agent applies its allowed-root policy. Docker socket and
                  protected system paths are blocked.
                </small>
              </label>
            ) : null}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={row.type === "file" || !!row.readOnly}
                disabled={row.type === "file"}
                onChange={(event) =>
                  update(row.rowId, { readOnly: event.target.checked })
                }
              />
              Read-only inside the container
            </label>
          </div>
        ))}
        {!mounts.length ? (
          <p className="feature-empty-copy">
            No mounts configured. Data written only inside the container is
            replaced with the container.
          </p>
        ) : null}
        <button
          type="button"
          className="button button-small"
          onClick={() =>
            setMounts((rows) => [
              ...rows,
              {
                rowId: randomUuid(),
                type: "volume",
                name: "",
                target: "",
                readOnly: false,
              },
            ])
          }
        >
          <Plus size={15} />
          Add mount
        </button>
        <FeatureError error={save.error} />
      </fieldset>
      <SaveFooter pending={save.isPending} saved={save.isSuccess} />
    </form>
  );
}

export function ServiceMetricsPanel({ service }: { service: Service }) {
  return (
    <section className="surface metrics-card metrics-history-card">
      <ServiceMetricsHistoryPanel service={service} />
    </section>
  );
}

export function DatabaseConnection({ service, admin, canWrite }: { service: Service; admin: boolean; canWrite: boolean }) {
  const client = useQueryClient();
  const [visible, setVisible] = useState(false);
  const [revealed, setRevealed] = useState<ConnectionInfo | null>(null);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [customPassword, setCustomPassword] = useState("");
  const connection = useQuery({
    queryKey: ["connection", service.id, service.deployedRevision],
    queryFn: () => api<ConnectionInfo>(`/services/${service.id}/connection`),
  });
  const reveal = useMutation({
    mutationFn: () =>
      api<ConnectionInfo>(`/services/${service.id}/connection/reveal`, {
        method: "POST",
        body: {},
      }),
    onSuccess: (value) => {
      setRevealed(value);
      setVisible(true);
    },
  });
  const rotate = useMutation({
    mutationFn: () =>
      api<{ service: Service; action: Action; rotatedAt: string }>(`/services/${service.id}/database/rotate-password`, {
        method: "POST",
        body: { confirm: true, ...(customPassword.trim() ? { password: customPassword.trim() } : {}) },
      }),
    onSuccess: () => {
      setRotateOpen(false);
      setCustomPassword("");
      setVisible(false);
      setRevealed(null);
      void client.invalidateQueries({ queryKey: ["service", service.id] });
      void client.invalidateQueries({ queryKey: ["services", service.projectId] });
      void client.invalidateQueries({ queryKey: ["actions"] });
      void client.invalidateQueries({ queryKey: ["connection", service.id] });
    },
  });
  useEffect(() => {
    setVisible(false);
    setRevealed(null);
  }, [service.deployedRevision]);
  useEffect(() => {
    if (!visible) return;
    const timeout = setTimeout(() => {
      setVisible(false);
      setRevealed(null);
    }, 60_000);
    return () => clearTimeout(timeout);
  }, [visible]);
  const password = visible && canWrite && (revealed?.deployedRevision === undefined || revealed.deployedRevision === service.deployedRevision) ? revealed?.password : undefined;
  return (
    <section className="surface details-card">
      <div className="card-heading">
        <Database size={18} />
        <h2>Database connection</h2>
      </div>
      <FeatureError error={connection.error ?? reveal.error} />
      {connection.isPending ? (
        <FeatureLoading label="Loading connection details" />
      ) : connection.data ? (
        <>
          <div className="detail-row">
            <span>Internal hostname</span>
            <strong className="mono">{connection.data.host}</strong>
          </div>
          <div className="detail-row">
            <span>Port</span>
            <strong className="mono">{connection.data.port}</strong>
          </div>
          <div className="detail-row">
            <span>Database</span>
            <strong className="mono">
              {connection.data.database || "Not applicable"}
            </strong>
          </div>
          <div className="detail-row">
            <span>Username</span>
            <strong className="mono">
              {connection.data.user || "Not applicable"}
            </strong>
          </div>
          <div className="connection-password">
            <label>
              Password
              <input
                type={password === undefined ? "password" : "text"}
                value={password ?? "************"}
                readOnly
                autoComplete="off"
                aria-label="Database password"
              />
            </label>
            {canWrite && <button
              className="button button-small"
              type="button"
              disabled={reveal.isPending}
              onClick={() => {
                if (visible) {
                  setVisible(false);
                  setRevealed(null);
                } else reveal.mutate();
              }}
            >
              {reveal.isPending ? (
                <FeatureLoading label="Loading" />
              ) : visible ? (
                <>
                  <EyeOff size={15} />
                  Hide
                </>
              ) : (
                <>
                  <Eye size={15} />
                  Reveal
                </>
              )}
            </button>}
            {canWrite && service.state === "running" && <button
              className="button button-small"
              type="button"
              disabled={rotate.isPending}
              onClick={() => setRotateOpen(true)}
            >
              <RefreshCw size={15} />
              Rotate password
            </button>}
          </div>
          {rotate.isSuccess ? <p className="feature-helper" role="status">Password rotated and runtime secret refresh queued. Reveal the new password once the deployment finishes.</p> : null}
          {rotateOpen ? (
            <FeatureModal
              title="Rotate database password"
              description="Updates the live database user password and queues a runtime secret refresh so future restarts and backups use the new credential. Existing applications using the old password will need updating."
              onClose={() => setRotateOpen(false)}
            >
              <form onSubmit={(event) => { event.preventDefault(); rotate.mutate(); }}>
                <label>
                  New password (optional - leave blank to auto-generate)
                  <input
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={128}
                    value={customPassword}
                    onChange={(event) => setCustomPassword(event.target.value)}
                    placeholder="Auto-generated 32-character secret"
                  />
                </label>
                <FeatureError error={rotate.error} />
                <div className="modal-footer">
                  <button type="button" className="button" onClick={() => setRotateOpen(false)}>Cancel</button>
                  <button type="submit" className="button button-primary" disabled={rotate.isPending}>
                    {rotate.isPending ? "Rotating..." : "Rotate password"}
                  </button>
                </div>
              </form>
            </FeatureModal>
          ) : null}
          {canWrite && <DatabaseConnectionString label="Internal connection URL" kind={service.kind} connection={connection.data} host={connection.data.host} port={connection.data.port} password={password} />}
          <p className="feature-helper">
            Use this address inside the project network.{canWrite ? " Revealed credentials are hidden after one minute." : ""}
          </p>
        </>
      ) : null}
      <DatabaseExternalAccess service={service} connection={connection.data} canManage={admin} canReveal={canWrite} password={password} />
    </section>
  );
}

function DatabaseTransfer({ service, admin }: { service: Service; admin: boolean }) {
  const exportMutation = useMutation({
    mutationFn: async () => {
      const result = await api<{ downloadUrl: string }>(`/services/${service.id}/database-export`, { method: "POST", body: {} });
      const expected = `/api/v1/services/${service.id}/database-export/download`;
      if (result.downloadUrl !== expected) throw new Error("The export could not be downloaded.");
      return expected;
    },
    onSuccess: (url) => {
      const link = document.createElement("a");
      link.href = url;
      link.download = "";
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
  });
  return (
    <section className="database-backups database-transfer" aria-labelledby="database-transfer-heading">
      <div className="backup-section">
        <div className="backup-heading"><Database size={19} aria-hidden="true" /><h2 id="database-transfer-heading">Export and restore</h2></div>
        {service.deployedRevision === null ? <p>Deploy this database to export or restore its data.</p> : <>
          <div className="database-transfer-actions">
            <div className="detail-row">
              <span>Database export</span>
              <button className="button button-small" type="button" disabled={exportMutation.isPending} onClick={() => exportMutation.mutate()}>
                {exportMutation.isPending ? <FeatureLoading label="Preparing export" /> : <><Download size={15} aria-hidden="true" /> Download</>}
              </button>
            </div>
            <DatabaseRestore service={service} admin={admin} />
          </div>
          <p className="feature-helper">Exports up to 2 GiB of database data.</p>
        </>}
        <FeatureError error={exportMutation.error} />
      </div>
    </section>
  );
}

export function DestroyService({
  service,
  busy,
  showLabel = false,
  onStarted,
  onFailure,
  onDestroyed,
}: {
  service: Service;
  busy: boolean;
  showLabel?: boolean;
  onStarted: () => void;
  onFailure: () => void;
  onDestroyed: () => void;
}) {
  const [show, setShow] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [actionId, setActionId] = useState<string | null>(null);
  const [deletionError, setDeletionError] = useState<Error | null>(null);
  const remove = useMutation({
    mutationFn: () =>
      api<Action>(`/services/${service.id}`, {
        method: "DELETE",
        idempotent: true,
      }),
    onSuccess: (action) => {
      setActionId(action.id);
      onStarted();
    },
  });
  const status = useQuery({
    queryKey: ["destroy-action", actionId],
    queryFn: () => api<ActionDetail>(`/actions/${actionId}`),
    enabled: !!actionId,
    refetchInterval: (query) =>
      query.state.data &&
      ["succeeded", "failed", "cancelled"].includes(
        query.state.data.action.status,
      )
        ? false
        : 1_000,
  });
  useEffect(() => {
    if (status.data?.action.status === "succeeded") onDestroyed();
    else if (
      status.data &&
      ["failed", "cancelled"].includes(status.data.action.status)
    ) {
      setDeletionError(
        new Error(
          status.data.action.error ??
            "Deletion did not complete. Inspect the action history before retrying.",
        ),
      );
      setActionId(null);
      onFailure();
    }
  }, [status.data?.action.status, onDestroyed, onFailure]);
  return (
    <>
      <button
          className={showLabel ? "button service-action-delete" : "icon-button"}
          type="button"
          aria-label="Delete service"
          title="Delete service"
          disabled={busy}
          onClick={() => setShow(true)}
        >
          <Trash2 size={16} />
          {showLabel ? "Delete service" : null}
      </button>
      {show ? (
        <FeatureModal
          dismissible={!actionId}
          title={`Delete ${service.name}?`}
          description="This stops the workload and removes its service configuration from the project. Existing managed data is retained and will not be automatically attached to a new service."
          onClose={() => {
            if (!actionId) setShow(false);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (confirm === service.name && !actionId) {
                setDeletionError(null);
                remove.mutate();
              }
            }}
          >
            <label>
              Type {service.name} to confirm
              <input
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="off"
                required
                disabled={!!actionId}
              />
            </label>
            <FeatureError
              error={deletionError ?? remove.error ?? status.error}
            />
            {status.data?.action.error ? (
              <FeatureError error={new Error(status.data.action.error)} />
            ) : null}
            {actionId ? (
              <div className="info-notice">
                <Terminal size={17} />
                <span>
                  {status.data?.action.status === "failed"
                    ? "Deletion failed. Inspect the operation output before retrying."
                    : `Removing service: ${status.data?.action.phase ?? "queued"}. This page will return to the project when complete.`}
                </span>
              </div>
            ) : null}
            <div className="modal-footer">
              <button
                className="button"
                type="button"
                disabled={!!actionId}
                onClick={() => setShow(false)}
              >
                Cancel
              </button>
              <button
                className="button button-danger"
                type="submit"
                disabled={
                  confirm !== service.name || remove.isPending || !!actionId
                }
              >
                {remove.isPending ||
                (actionId &&
                  !["failed", "cancelled"].includes(
                    status.data?.action.status ?? "",
                  )) ? (
                  <FeatureLoading label="Deleting" />
                ) : (
                  "Delete service"
                )}
              </button>
            </div>
          </form>
        </FeatureModal>
      ) : null}
    </>
  );
}

export function ProjectSettings({
  project,
  onDeleted,
}: {
  project: Project;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [confirmation, setConfirmation] = useState("");
  const update = useMutation({
    mutationFn: () =>
      api<Project>(`/projects/${project.id}`, {
        method: "PATCH",
        body: { name, description },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["projects"] });
      setOpen(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/projects/${project.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["projects"] });
      onDeleted();
    },
  });
  return (
    <>
      <button
        type="button"
        className="button"
        onClick={() => {
          setName(project.name);
          setDescription(project.description);
          setOpen(true);
        }}
      >
        <Settings2 size={16} />
        Project settings
      </button>
      {open ? (
        <FeatureModal
          title="Project settings"
          description="Rename the project or update its description. Runtime resource identities remain stable."
          onClose={() => setOpen(false)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              update.mutate();
            }}
          >
            <label>
              Project name
              <input
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                pattern="[a-z0-9][a-z0-9-]*"
                required
                maxLength={63}
              />
            </label>
            <label>
              Description
              <textarea
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={500}
              />
            </label>
            <FeatureError error={update.error} />
            <div className="modal-footer">
              <button
                className="button"
                type="button"
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="submit"
                disabled={update.isPending}
              >
                {update.isPending ? (
                  <FeatureLoading label="Saving" />
                ) : (
                  "Save project"
                )}
              </button>
            </div>
          </form>
          <div className="project-delete-section">
            <h3>Delete empty project</h3>
            <p>
              {project.serviceCount
                ? "Remove all services before deleting this project."
                : "This permanently removes the empty project."}
            </p>
            {!project.serviceCount ? (
              <>
                <label>
                  Type {project.name} to confirm
                  <input
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    autoComplete="off"
                  />
                </label>
                <button
                  className="button button-danger"
                  type="button"
                  disabled={confirmation !== project.name || remove.isPending}
                  onClick={() => remove.mutate()}
                >
                  {remove.isPending ? (
                    <FeatureLoading label="Deleting" />
                  ) : (
                    "Delete project"
                  )}
                </button>
                <FeatureError error={remove.error} />
              </>
            ) : null}
          </div>
        </FeatureModal>
      ) : null}
    </>
  );
}
