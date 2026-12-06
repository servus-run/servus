import "./service-setup.css";
import { randomUuid } from "./random-uuid.js";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Box,
  Check,
  ClipboardPaste,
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
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  SecurityAdvisorySortField,
  SecuritySortDirection,
  VulnerabilitySeverity,
} from "../shared/security.js";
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
import type { ProjectEnvVariable } from "../shared/workspace-extras.js";
import { api, errorMessage } from "./api.js";
import { useCopyFeedback } from "./clipboard.js";
import { DatabaseConnectionString, DatabaseExternalAccess } from "./DatabaseExternalAccess.js";
import { ServiceMetricsHistoryPanel } from "./ServiceMetricsHistory.js";
import { combineEnvironment, formatEnvironment, parseEnvironment } from "./environment.js";
import { TerminalBoundary } from "./TerminalBoundary.js";
import { SideDrawer } from "./SideDrawer.js";
import {
  FeatureError,
  FeatureLoading,
  FeatureModal,
  SaveFooter,
  useDirtyFormGuard,
  useServiceSave,
} from "./feature-ui.js";
import { StatusPill } from "./ui/index.js";

const SourcePanel = lazy(() => import("./SourcePanel.js").then((m) => ({ default: m.SourcePanel })));
const DatabaseRestore = lazy(() => import("./DatabaseRestore.js").then((m) => ({ default: m.DatabaseRestore })));
const BackupSettings = lazy(() => import("./BackupSettings.js").then((m) => ({ default: m.BackupSettings })));
const RuntimeLogsViewer = lazy(() => import("./RuntimeLogsViewer.js").then((m) => ({ default: m.RuntimeLogsViewer })));
const DomainsRedirectsPanel = lazy(() => import("./DomainsRedirectsPanel.js").then((m) => ({ default: m.DomainsRedirectsPanel })));
const VolumeBackupSettings = lazy(() => import("./VolumeBackupSettings.js").then((m) => ({ default: m.VolumeBackupSettings })));
const ServiceSecurityPanel = lazy(() => import("./ServiceSecurityPanel.js").then((m) => ({ default: m.ServiceSecurityPanel })));
const ServiceScriptsPanel = lazy(() => import("./ServiceScriptsPanel.js").then((m) => ({ default: m.ServiceScriptsPanel })));
const ResourcesPanel = lazy(() => import("./ResourcesPanel.js").then((m) => ({ default: m.ResourcesPanel })));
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

export interface ServiceSecuritySearchState {
  sev?: VulnerabilitySeverity;
  fixable?: boolean;
  q?: string;
  sort?: SecurityAdvisorySortField;
  dir?: SecuritySortDirection;
}

export function ServiceConfigurationPanel({
  service,
  tab,
  admin,
  canWrite = admin,
  securitySearch,
  onSecuritySearchChange,
}: {
  service: Service;
  tab: ServiceTab;
  admin: boolean;
  canWrite?: boolean;
  securitySearch?: ServiceSecuritySearchState;
  onSecuritySearchChange?: (patch: Partial<ServiceSecuritySearchState>) => void;
}) {
  const client = useQueryClient();
  const deploy = useMutation({
    mutationFn: () =>
      api<Action>(`/services/${service.id}/deploy`, {
        method: "POST",
        body: {},
        idempotent: true,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["service", service.id] });
      void client.invalidateQueries({ queryKey: ["services", service.projectId] });
      void client.invalidateQueries({ queryKey: ["actions"] });
      void client.invalidateQueries({ queryKey: ["configuration-changes", service.id] });
    },
  });
  useEffect(() => {
    deploy.reset();
  }, [service.id, tab]);

  const handleDeploy = canWrite ? () => deploy.mutate() : undefined;
  const deployNotice = deploy.error ? <FeatureError error={deploy.error} /> : null;
  const sectionFallback = (
    <div className="surface loading-surface">
      <FeatureLoading label="Loading section" />
    </div>
  );
  if (tab === "source") {
    return (
      <>
        {deployNotice}
        <Suspense fallback={sectionFallback}>
          <SourcePanel
            service={service}
            admin={admin}
            onDeploy={handleDeploy}
            deployPending={deploy.isPending}
          />
        </Suspense>
      </>
    );
  }
  if (tab === "security") {
    return (
      <Suspense fallback={sectionFallback}>
        <ServiceSecurityPanel
          service={service}
          canWrite={canWrite}
          initialSeverity={securitySearch?.sev}
          initialFixableOnly={securitySearch?.fixable}
          initialQuery={securitySearch?.q}
          initialSortBy={securitySearch?.sort}
          initialSortDir={securitySearch?.dir}
          onSecuritySearchChange={onSecuritySearchChange}
        />
      </Suspense>
    );
  }
  if (tab === "backups") {
    return (
      <Suspense fallback={sectionFallback}>
        {(service.kind ?? "app") === "app"
          ? <VolumeBackupSettings service={service} canWrite={canWrite} admin={admin} />
          : <DatabaseBackupsSection service={service} canWrite={canWrite} admin={admin} />}
      </Suspense>
    );
  }
  if (tab === "environment") {
    return (
      <>
        {deployNotice}
        <EnvironmentPanel
          service={service}
          canWrite={canWrite}
          onDeploy={handleDeploy}
          deployPending={deploy.isPending}
        />
      </>
    );
  }
  if (tab === "domains") {
    return (
      <Suspense fallback={sectionFallback}>
        <DomainsRedirectsPanel service={service} canWrite={canWrite} admin={admin} />
      </Suspense>
    );
  }
  if (tab === "scripts") {
    return (
      <Suspense fallback={sectionFallback}>
        <ServiceScriptsPanel service={service} canWrite={canWrite} />
      </Suspense>
    );
  }
  if (tab === "storage") {
    return (
      <>
        {deployNotice}
        <StoragePanel
          service={service}
          admin={admin}
          canWrite={canWrite}
          onDeploy={handleDeploy}
          deployPending={deploy.isPending}
        />
      </>
    );
  }
  if (tab === "resources") {
    return (
      <>
        {deployNotice}
        <Suspense fallback={sectionFallback}>
          <ResourcesPanel
            service={service}
            canWrite={canWrite}
            onDeploy={handleDeploy}
            deployPending={deploy.isPending}
          />
        </Suspense>
      </>
    );
  }
  if (tab === "logs") {
    return (
      <Suspense fallback={sectionFallback}>
        <RuntimeLogsViewer service={service} />
      </Suspense>
    );
  }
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

function serializeSecretRows(rows: readonly SecretRow[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      name: row.name.trim(),
      secretRef: row.secretRef ?? "",
      replace: row.replace,
      value: row.replace ? row.value : "",
    })),
  );
}

function appendPlainVariable(currentText: string, name: string, value: string): string {
  const formattedLine = formatEnvironment([{ name, value, secret: false }]);
  const existing = currentText.trimEnd();
  return existing ? `${existing}\n${formattedLine}` : formattedLine;
}

function EnvironmentPanel({
  service,
  canWrite = true,
  onDeploy,
  deployPending = false,
}: {
  service: Service;
  canWrite?: boolean;
  onDeploy?: () => void;
  deployPending?: boolean;
}) {
  const isApp = (service.kind ?? "app") === "app";
  const initialText = formatEnvironment(service.environment ?? []);
  const initialSecretsSnapshot = serializeSecretRows(secretRows(service.environment));

  const [text, setText] = useState(initialText);
  const [secrets, setSecrets] = useState<SecretRow[]>(() => secretRows(service.environment));
  const [validation, setValidation] = useState<Error | null>(null);
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [loadingSecretId, setLoadingSecretId] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<Error | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkAsSecrets, setBulkAsSecrets] = useState(false);
  const [bulkError, setBulkError] = useState<Error | null>(null);

  const { copiedKey, failedKey, announcement, copyValue, reportFailure } = useCopyFeedback();

  const dirty =
    text !== initialText || serializeSecretRows(secrets) !== initialSecretsSnapshot;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useDirtyFormGuard(dirty);
  const save = useServiceSave(service, undefined, dirty);

  const projectEnv = useQuery({
    queryKey: ["project-env", service.projectId],
    queryFn: () =>
      api<{ variables: ProjectEnvVariable[] }>(`/projects/${service.projectId}/env`),
    enabled: isApp,
  });

  useEffect(() => {
    setRevealedValues({});
    setLoadingSecretId(null);
    setRevealError(null);
    if (!dirtyRef.current) {
      setText(formatEnvironment(service.environment ?? []));
      setSecrets(secretRows(service.environment));
      setValidation(null);
    }
  }, [service.id, service.revision]);

  const parsedPlainEntries = useMemo(() => {
    try {
      return parseEnvironment(text);
    } catch {
      return null;
    }
  }, [text]);

  const definedServiceVarNames = useMemo(() => {
    const names = new Set<string>();
    for (const row of secrets) {
      const name = row.name.trim();
      if (name) names.add(name);
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const clean = trimmed.replace(/^export\s+/, "");
      const eq = clean.indexOf("=");
      if (eq > 0) {
        const name = clean.slice(0, eq).trim();
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) names.add(name);
      }
    }
    return names;
  }, [text, secrets]);

  const update = (id: string, patch: Partial<SecretRow>) =>
    setSecrets((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );

  const revealRowSecret = async (row: SecretRow) => {
    setLoadingSecretId(row.id);
    setRevealError(null);
    try {
      const response = await api<{ secrets: Record<string, string> }>(
        `/services/${encodeURIComponent(service.id)}/environment/reveal`,
        { method: "POST", body: { name: row.name } },
      );
      const val = response.secrets[row.name];
      if (val === undefined) {
        throw new Error(`Secret ${row.name} could not be retrieved.`);
      }
      setRevealedValues((prev) => ({ ...prev, [row.name]: val }));
      return val;
    } catch (error) {
      setRevealError(error instanceof Error ? error : new Error("Unable to reveal secret."));
      return null;
    } finally {
      setLoadingSecretId((current) => (current === row.id ? null : current));
    }
  };

  const copyRowSecret = async (row: SecretRow) => {
    const existing = revealedValues[row.name];
    if (existing !== undefined) {
      await copyValue(row.id, existing, row.name);
      return;
    }
    const fetched = await revealRowSecret(row);
    if (fetched !== null) {
      await copyValue(row.id, fetched, row.name);
    } else {
      reportFailure(row.id, row.name);
    }
  };

  const lockPlainVariable = (entry: EnvironmentVariable) => {
    if (!canWrite) return;
    save.reset();
    setValidation(null);
    const current = parsedPlainEntries ?? [];
    const remaining = current.filter((item) => item.name !== entry.name);
    setText(formatEnvironment(remaining));
    setSecrets((rows) => {
      const existingIndex = rows.findIndex((row) => row.name.trim() === entry.name);
      const nextRow: SecretRow = {
        id: existingIndex >= 0 ? rows[existingIndex]!.id : randomUuid(),
        name: entry.name,
        value: entry.value ?? "",
        replace: true,
      };
      if (existingIndex >= 0) {
        return rows.map((row, idx) => (idx === existingIndex ? nextRow : row));
      }
      return [...rows, nextRow];
    });
  };

  const unlockSecretRow = async (row: SecretRow) => {
    if (!canWrite) return;
    const targetName = row.name.trim();
    if (!targetName) return;
    save.reset();
    setValidation(null);
    setRevealError(null);
    let plainValue = row.value;
    if (row.secretRef && !row.replace) {
      const cached = revealedValues[row.name];
      if (cached !== undefined) {
        plainValue = cached;
      } else {
        const fetched = await revealRowSecret(row);
        if (fetched === null) return;
        plainValue = fetched;
      }
    }
    setSecrets((rows) => rows.filter((item) => item.id !== row.id));
    if (parsedPlainEntries) {
      const filtered = parsedPlainEntries.filter((item) => item.name !== targetName);
      setText(formatEnvironment([...filtered, { name: targetName, value: plainValue, secret: false }]));
    } else {
      setText((current) => appendPlainVariable(current, targetName, plainValue));
    }
  };

  const applyBulkImport = (event: React.FormEvent) => {
    event.preventDefault();
    setBulkError(null);
    try {
      const imported = parseEnvironment(bulkText);
      if (imported.length === 0) {
        setBulkError(new Error("Paste one or more KEY=value lines to import."));
        return;
      }
      save.reset();
      setValidation(null);

      let nextPlain = parsedPlainEntries ? [...parsedPlainEntries] : parseEnvironment(text || "");
      let nextSecrets = [...secrets];

      for (const item of imported) {
        if (bulkAsSecrets) {
          nextPlain = nextPlain.filter((entry) => entry.name !== item.name);
          const idx = nextSecrets.findIndex((row) => row.name.trim() === item.name);
          const nextRow: SecretRow = {
            id: idx >= 0 ? nextSecrets[idx]!.id : randomUuid(),
            name: item.name,
            value: item.value ?? "",
            replace: true,
          };
          if (idx >= 0) nextSecrets[idx] = nextRow;
          else nextSecrets.push(nextRow);
        } else {
          nextSecrets = nextSecrets.filter((row) => row.name.trim() !== item.name);
          const idx = nextPlain.findIndex((entry) => entry.name === item.name);
          if (idx >= 0) nextPlain[idx] = { name: item.name, value: item.value ?? "", secret: false };
          else nextPlain.push({ name: item.name, value: item.value ?? "", secret: false });
        }
      }

      setText(formatEnvironment(nextPlain));
      setSecrets(nextSecrets);
      setBulkText("");
      setBulkOpen(false);
    } catch (error) {
      setBulkError(error instanceof Error ? error : new Error("Invalid .env input."));
    }
  };

  const handleDiscard = () => {
    save.reset();
    setValidation(null);
    setRevealError(null);
    setRevealedValues({});
    setText(formatEnvironment(service.environment ?? []));
    setSecrets(secretRows(service.environment));
  };

  const inheritedVars = projectEnv.data?.variables ?? [];

  return (
    <>
      <form
        className="surface configuration-card feature-wide"
        onChange={() => {
          save.reset();
          setValidation(null);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canWrite || !dirty) return;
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
                  setRevealedValues({});
                  setRevealError(null);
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
        <span className="sv-sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
        <div className="configuration-intro">
          <div className="card-heading">
            <FileCode2 size={19} />
            <h2>Environment variables</h2>
          </div>
          <p>
            Save variables for the next deployment. Stored secrets stay encrypted at rest and can be revealed on demand.
          </p>
        </div>
        <fieldset
          className="configuration-fields feature-full-width"
          disabled={save.isPending || !canWrite}
        >
          {isApp ? (
            <details className="sv-inherited-env-panel">
              <summary className="sv-inherited-env-summary">
                <span>Inherited from project ({inheritedVars.length})</span>
                <span className="sv-inherited-env-hint">
                  Shared variables apply automatically unless overridden below
                </span>
              </summary>
              <div className="sv-inherited-env-body">
                {projectEnv.isPending ? (
                  <FeatureLoading label="Loading shared project variables" />
                ) : projectEnv.error ? (
                  <FeatureError error={projectEnv.error} />
                ) : inheritedVars.length > 0 ? (
                  <ul className="sv-inherited-env-list">
                    {inheritedVars.map((variable) => {
                      const overridden = definedServiceVarNames.has(variable.name);
                      return (
                        <li key={variable.name} className="sv-inherited-env-row">
                          <span className="sv-inherited-env-key mono">{variable.name}</span>
                          <span className="sv-inherited-env-val mono">
                            {variable.secret ? "Encrypted secret" : variable.value ?? ""}
                          </span>
                          {overridden ? (
                            <StatusPill tone="warning">Overridden by service</StatusPill>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="feature-empty-copy">
                    No shared project variables configured yet.
                  </p>
                )}
                <div className="sv-inherited-env-footer">
                  <Link
                    className="button button-small"
                    to="/projects/$projectId"
                    params={{ projectId: service.projectId }}
                    search={{ tab: "environment" }}
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    Manage project variables
                  </Link>
                </div>
              </div>
            </details>
          ) : null}

          <div className="sv-env-editor-head">
            <span>Plain variables</span>
            {canWrite ? (
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  setBulkError(null);
                  setBulkOpen(true);
                }}
              >
                <ClipboardPaste size={14} aria-hidden="true" />
                Bulk paste .env
              </button>
            ) : null}
          </div>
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
              One KEY=value per line. Optional leading export prefix, blank lines, and # comments are allowed. Double-quoted values support JSON escapes such as {String.raw`\n`}.
            </small>
          </label>

          {parsedPlainEntries && parsedPlainEntries.length > 0 && canWrite ? (
            <div className="sv-plain-lock-bar" aria-label="Convert plain variables to secrets">
              <span className="sv-plain-lock-title">Convert variable to encrypted secret:</span>
              <div className="sv-plain-lock-chips">
                {parsedPlainEntries.map((entry) => (
                  <button
                    key={entry.name}
                    type="button"
                    className="sv-plain-lock-chip"
                    title={`Encrypt ${entry.name} as secret`}
                    onClick={() => lockPlainVariable(entry)}
                  >
                    <Lock size={12} aria-hidden="true" />
                    <span className="mono">{entry.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="feature-section-heading">
            <div>
              <h3>Encrypted secrets</h3>
              <p>
                Keep an existing value, reveal or copy it, toggle secret lock, replace it, or remove its row.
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
              {secrets.map((row) => {
                const stored = Boolean(row.secretRef && !row.replace);
                const revealedValue = stored ? revealedValues[row.name] : undefined;
                const isRevealed = revealedValue !== undefined;
                const isCopied = copiedKey === row.id;
                const isFailed = failedKey === row.id;
                return (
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
                      {stored
                        ? "Saved value"
                        : "Secret value"}
                      <input
                        type={isRevealed ? "text" : "password"}
                        className={isRevealed ? "mono" : undefined}
                        value={isRevealed ? revealedValue : row.value}
                        readOnly={isRevealed}
                        onChange={(event) => {
                          if (!isRevealed) update(row.id, { value: event.target.value });
                        }}
                        disabled={stored && !isRevealed}
                        autoComplete="new-password"
                        placeholder={
                          stored
                            ? "Stored encrypted"
                            : "Enter a secret value"
                        }
                        required={!row.secretRef}
                      />
                    </label>
                    <div className="secret-row-actions">
                      {stored && canWrite ? (
                        <>
                          <button
                            type="button"
                            className="icon-button secret-row-btn"
                            aria-label={isRevealed ? `Hide secret ${row.name || "row"}` : `Reveal secret ${row.name || "row"}`}
                            title={isRevealed ? "Hide secret" : "Reveal secret"}
                            disabled={loadingSecretId === row.id}
                            onClick={() => {
                              if (isRevealed) {
                                setRevealedValues((prev) => {
                                  const next = { ...prev };
                                  delete next[row.name];
                                  return next;
                                });
                              } else {
                                void revealRowSecret(row);
                              }
                            }}
                          >
                            {isRevealed ? (
                              <EyeOff size={16} aria-hidden="true" />
                            ) : (
                              <Eye size={16} aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className="icon-button secret-row-btn"
                            data-copied={isCopied ? "" : undefined}
                            data-failed={isFailed ? "" : undefined}
                            aria-label={`Copy secret ${row.name || "row"}`}
                            title={isCopied ? "Copied" : isFailed ? "Copy failed" : "Copy secret"}
                            onClick={() => void copyRowSecret(row)}
                          >
                            {isCopied ? (
                              <Check size={16} aria-hidden="true" />
                            ) : (
                              <Copy size={16} aria-hidden="true" />
                            )}
                          </button>
                        </>
                      ) : null}
                      {canWrite ? (
                        <button
                          type="button"
                          className="icon-button secret-row-btn"
                          aria-label={`Convert secret ${row.name || "row"} to plain variable`}
                          title="Convert to plain variable"
                          disabled={loadingSecretId === row.id || !row.name.trim()}
                          onClick={() => void unlockSecretRow(row)}
                        >
                          <LockOpen size={16} aria-hidden="true" />
                        </button>
                      ) : null}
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
                        <Trash2 size={17} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {row.secretRef ? (
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={row.replace}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          if (checked) {
                            setRevealedValues((prev) => {
                              const next = { ...prev };
                              delete next[row.name];
                              return next;
                            });
                          }
                          update(row.id, {
                            replace: checked,
                            value: "",
                          });
                        }}
                      />
                      Replace the stored value
                    </label>
                  ) : null}
                </div>
                );
              })}
            </div>
          ) : (
            <p className="feature-empty-copy">
              No encrypted environment secrets configured.
            </p>
          )}
          <FeatureError error={validation ?? revealError ?? save.error} />
        </fieldset>
        {canWrite ? (
          <SaveFooter
            pending={save.isPending}
            saved={save.isSuccess}
            disabled={!dirty}
            dirty={dirty}
            onDiscard={handleDiscard}
            onDeploy={onDeploy}
            deployPending={deployPending}
          />
        ) : null}
      </form>
      {bulkOpen ? (
        <FeatureModal
          title="Bulk paste .env variables"
          description="Paste KEY=value lines (including optional export prefix, quotes, and # comments) to add or update variables in this form."
          onClose={() => setBulkOpen(false)}
        >
          <form onSubmit={applyBulkImport}>
            <label>
              .env snippet
              <textarea
                className="mono environment-editor"
                rows={8}
                spellCheck={false}
                value={bulkText}
                onChange={(event) => {
                  setBulkError(null);
                  setBulkText(event.target.value);
                }}
                placeholder={"export APP_ENV=production\nAPI_KEY=\"secret-token\""}
              />
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={bulkAsSecrets}
                onChange={(event) => setBulkAsSecrets(event.target.checked)}
              />
              Import pasted variables as encrypted secrets
            </label>
            <FeatureError error={bulkError} />
            <div className="modal-footer">
              <button
                type="button"
                className="button"
                onClick={() => setBulkOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="button button-primary">
                Apply .env entries
              </button>
            </div>
          </form>
        </FeatureModal>
      ) : null}
    </>
  );
}

function serializeMounts(mounts: readonly MountConfig[] = []): string {
  return JSON.stringify(
    mounts.map((mount) => ({
      type: mount.type,
      name: mount.name,
      target: mount.target,
      readOnly: mount.type === "file" ? true : Boolean(mount.readOnly),
      ...(mount.type === "file" ? { content: mount.content ?? "" } : {}),
      ...(mount.type === "bind" ? { source: mount.source ?? "" } : {}),
    })),
  );
}

function StoragePanel({
  service,
  admin,
  canWrite = true,
  onDeploy,
  deployPending = false,
}: {
  service: Service;
  admin: boolean;
  canWrite?: boolean;
  onDeploy?: () => void;
  deployPending?: boolean;
}) {
  const [mounts, setMounts] = useState<(MountConfig & { rowId: string })[]>(
    () =>
      (service.mounts ?? []).map((mount) => ({
        ...mount,
        rowId: randomUuid(),
      })),
  );
  const initialMountsSnapshot = serializeMounts(service.mounts ?? []);
  const currentMountsSnapshot = serializeMounts(mounts);
  const dirty = currentMountsSnapshot !== initialMountsSnapshot;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useDirtyFormGuard(dirty);
  const save = useServiceSave(service, undefined, dirty);

  useEffect(() => {
    if (!dirtyRef.current) {
      setMounts(
        (service.mounts ?? []).map((mount) => ({
          ...mount,
          rowId: randomUuid(),
        })),
      );
    }
  }, [service.id, service.revision]);

  const update = (id: string, patch: Partial<MountConfig>) =>
    setMounts((rows) =>
      rows.map((row) => (row.rowId === id ? { ...row, ...patch } : row)),
    );

  const handleDiscard = () => {
    save.reset();
    setMounts(
      (service.mounts ?? []).map((mount) => ({
        ...mount,
        rowId: randomUuid(),
      })),
    );
  };

  return (
    <form
      className="surface configuration-card feature-wide"
      onChange={() => save.reset()}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canWrite || !dirty) return;
        save.mutate(
          {
            mounts: mounts.map(({ rowId, ...mount }) =>
              mount.type === "file"
                ? { ...mount, content: mount.content ?? "", readOnly: true }
                : mount,
            ),
          },
          {
            onSuccess: (updated) => {
              setMounts(
                (updated.mounts ?? []).map((mount) => ({
                  ...mount,
                  rowId: randomUuid(),
                })),
              );
            },
          },
        );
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
        disabled={save.isPending || !canWrite}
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
      {canWrite ? (
        <SaveFooter
          pending={save.isPending}
          saved={save.isSuccess}
          disabled={!dirty}
          dirty={dirty}
          onDiscard={handleDiscard}
          onDeploy={onDeploy}
          deployPending={deployPending}
        />
      ) : null}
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

function buildInternalDatabaseUrl(
  kind: Service["kind"],
  info: ConnectionInfo,
  secretPassword: string,
): string {
  const scheme =
    kind === "postgres"
      ? "postgresql"
      : kind === "redis"
        ? "redis"
        : kind === "mongodb"
          ? "mongodb"
          : "mysql";
  const address = info.host.includes(":") && !info.host.startsWith("[") ? `[${info.host}]` : info.host;
  const suffix = kind === "mongodb" ? "?authSource=admin" : "";
  return `${scheme}://${encodeURIComponent(info.user)}:${encodeURIComponent(secretPassword)}@${address}:${info.port}/${encodeURIComponent(info.database)}${suffix}`;
}

export function DatabaseConnection({ service, admin, canWrite }: { service: Service; admin: boolean; canWrite: boolean }) {
  const client = useQueryClient();
  const [visible, setVisible] = useState(false);
  const [revealed, setRevealed] = useState<ConnectionInfo | null>(null);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [customPassword, setCustomPassword] = useState("");
  const [copySecretBusy, setCopySecretBusy] = useState<"password" | "url" | null>(null);
  const [copyError, setCopyError] = useState<Error | null>(null);
  const { copiedKey, failedKey, announcement, copyValue, reportFailure } = useCopyFeedback();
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
    setCopyError(null);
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

  const copyRevealedCredential = async (target: "password" | "url") => {
    if (!connection.data || !canWrite) return;
    setCopyError(null);
    const key = target === "password" ? "db-password" : "db-internal-url";
    const label = target === "password" ? "Database password" : "Internal connection URL";

    if (password !== undefined) {
      const valueToCopy =
        target === "password"
          ? password
          : buildInternalDatabaseUrl(service.kind, connection.data, password);
      await copyValue(key, valueToCopy, label);
      return;
    }

    setCopySecretBusy(target);
    try {
      const revealedInfo = await api<ConnectionInfo>(`/services/${service.id}/connection/reveal`, {
        method: "POST",
        body: {},
      });
      if (!revealedInfo.password) {
        throw new Error("Database password could not be retrieved.");
      }
      const valueToCopy =
        target === "password"
          ? revealedInfo.password
          : buildInternalDatabaseUrl(service.kind, revealedInfo, revealedInfo.password);
      await copyValue(key, valueToCopy, label);
    } catch (error) {
      reportFailure(key, label);
      setCopyError(error instanceof Error ? error : new Error("Failed to copy database credential."));
    } finally {
      setCopySecretBusy((current) => (current === target ? null : current));
    }
  };

  return (
    <section className="surface details-card">
      <span className="sv-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      <div className="card-heading">
        <Database size={18} />
        <h2>Database connection</h2>
      </div>
      <FeatureError error={connection.error ?? reveal.error ?? copyError} />
      {connection.isPending ? (
        <FeatureLoading label="Loading connection details" />
      ) : connection.data ? (
        <>
          <div className="detail-row">
            <span>Internal hostname</span>
            <div className="sv-detail-copy-value">
              <strong className="mono">{connection.data.host}</strong>
              <button
                type="button"
                className="icon-button secret-row-btn"
                data-copied={copiedKey === "db-host" ? "" : undefined}
                data-failed={failedKey === "db-host" ? "" : undefined}
                aria-label="Copy internal hostname"
                title={copiedKey === "db-host" ? "Copied" : "Copy internal hostname"}
                onClick={() => void copyValue("db-host", connection.data.host, "Internal hostname")}
              >
                {copiedKey === "db-host" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div className="detail-row">
            <span>Port</span>
            <div className="sv-detail-copy-value">
              <strong className="mono">{connection.data.port}</strong>
              <button
                type="button"
                className="icon-button secret-row-btn"
                data-copied={copiedKey === "db-port" ? "" : undefined}
                data-failed={failedKey === "db-port" ? "" : undefined}
                aria-label="Copy port"
                title={copiedKey === "db-port" ? "Copied" : "Copy port"}
                onClick={() => void copyValue("db-port", String(connection.data.port), "Port")}
              >
                {copiedKey === "db-port" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div className="detail-row">
            <span>Database</span>
            <div className="sv-detail-copy-value">
              <strong className="mono">
                {connection.data.database || "Not applicable"}
              </strong>
              {connection.data.database ? (
                <button
                  type="button"
                  className="icon-button secret-row-btn"
                  data-copied={copiedKey === "db-name" ? "" : undefined}
                  data-failed={failedKey === "db-name" ? "" : undefined}
                  aria-label="Copy database name"
                  title={copiedKey === "db-name" ? "Copied" : "Copy database name"}
                  onClick={() => void copyValue("db-name", connection.data.database, "Database")}
                >
                  {copiedKey === "db-name" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                </button>
              ) : null}
            </div>
          </div>
          <div className="detail-row">
            <span>Username</span>
            <div className="sv-detail-copy-value">
              <strong className="mono">
                {connection.data.user || "Not applicable"}
              </strong>
              {connection.data.user ? (
                <button
                  type="button"
                  className="icon-button secret-row-btn"
                  data-copied={copiedKey === "db-user" ? "" : undefined}
                  data-failed={failedKey === "db-user" ? "" : undefined}
                  aria-label="Copy username"
                  title={copiedKey === "db-user" ? "Copied" : "Copy username"}
                  onClick={() => void copyValue("db-user", connection.data.user, "Username")}
                >
                  {copiedKey === "db-user" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                </button>
              ) : null}
            </div>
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
            {canWrite && (
              <button
                className="button button-small"
                type="button"
                data-copied={copiedKey === "db-password" ? "" : undefined}
                data-failed={failedKey === "db-password" ? "" : undefined}
                disabled={copySecretBusy === "password"}
                onClick={() => void copyRevealedCredential("password")}
              >
                {copySecretBusy === "password" ? (
                  <FeatureLoading label="Copying" />
                ) : copiedKey === "db-password" ? (
                  <>
                    <Check size={15} />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy size={15} />
                    Copy
                  </>
                )}
              </button>
            )}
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
          {canWrite && (
            <div className="sv-connection-string-row">
              <DatabaseConnectionString label="Internal connection URL" kind={service.kind} connection={connection.data} host={connection.data.host} port={connection.data.port} password={password} />
              <button
                type="button"
                className="button button-small"
                data-copied={copiedKey === "db-internal-url" ? "" : undefined}
                data-failed={failedKey === "db-internal-url" ? "" : undefined}
                disabled={copySecretBusy === "url"}
                onClick={() => void copyRevealedCredential("url")}
              >
                {copySecretBusy === "url" ? (
                  <FeatureLoading label="Copying" />
                ) : copiedKey === "db-internal-url" ? (
                  <>
                    <Check size={15} />
                    Copied URL
                  </>
                ) : (
                  <>
                    <Copy size={15} />
                    Copy URL
                  </>
                )}
              </button>
            </div>
          )}
          <p className="feature-helper">
            Use this address inside the project network.{canWrite ? " Revealed credentials are hidden after one minute." : ""}
          </p>
        </>
      ) : null}
      <DatabaseExternalAccess service={service} connection={connection.data} canManage={admin} canReveal={canWrite} password={password} />
    </section>
  );
}

function DatabaseBackupsSection({ service, canWrite, admin }: { service: Service; canWrite: boolean; admin: boolean }) {
  const [restoreState, setRestoreState] = useState<{ open: boolean; backupId: string | null }>({ open: false, backupId: null });
  return <>
    {canWrite && (
      <DatabaseTransfer
        service={service}
        admin={admin}
        restoreOpen={restoreState.open}
        restoreBackupId={restoreState.backupId}
        onRestoreOpenChange={(open) => setRestoreState((prev) => ({ open, backupId: open ? prev.backupId : null }))}
      />
    )}
    <BackupSettings
      service={service}
      canWrite={canWrite}
      admin={admin}
      onRestoreBackup={canWrite ? (backup) => setRestoreState({ open: true, backupId: backup.id }) : undefined}
    />
  </>;
}

function DatabaseTransfer({
  service,
  admin,
  restoreOpen,
  restoreBackupId,
  onRestoreOpenChange,
}: {
  service: Service;
  admin: boolean;
  restoreOpen?: boolean;
  restoreBackupId?: string | null;
  onRestoreOpenChange?: (open: boolean) => void;
}) {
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
            <DatabaseRestore
              service={service}
              admin={admin}
              open={restoreOpen}
              initialBackupId={restoreBackupId}
              onOpenChange={onRestoreOpenChange}
            />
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
  const formId = useId();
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
        <SideDrawer
          size="md"
          icon={<Settings2 size={17} />}
          title="Project settings"
          description="Rename the project or update its description. Runtime resource identities remain stable."
          dismissible={!update.isPending && !remove.isPending}
          onClose={() => setOpen(false)}
        >
          <div className="sv-side-drawer-body">
            <div className="sv-side-drawer-block">
              <div className="sv-side-drawer-block-head">
                <span className="sv-side-drawer-block-label">General</span>
              </div>
              <form
                id={formId}
                className="settings-form-fields"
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
              </form>
            </div>
            <div className="sv-side-drawer-block">
              <div className="sv-side-drawer-block-head">
                <span className="sv-side-drawer-block-label">Danger zone</span>
              </div>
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
            </div>
          </div>
          <div className="sv-side-drawer-footer">
            <div className="sv-side-drawer-footer-actions">
              <button
                className="button"
                type="button"
                disabled={update.isPending || remove.isPending}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="submit"
                form={formId}
                disabled={update.isPending}
              >
                {update.isPending ? (
                  <FeatureLoading label="Saving" />
                ) : (
                  "Save project"
                )}
              </button>
            </div>
          </div>
        </SideDrawer>
      ) : null}
    </>
  );
}
