import { useEffect, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Cpu,
  GitBranch,
  HardDrive,
  Layers,
  Minus,
  Network,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  DeploymentStrategyConfig,
  RestartPolicy,
  RuntimeStatus,
  Service,
  ServicePatch,
} from "../shared/types.js";
import { api } from "./api.js";
import {
  FeatureError,
  formatShellArgs,
  SaveFooter,
  splitShellArgs,
  useDirtyFormGuard,
  useServiceSave,
} from "./feature-ui.js";
import { ToggleRow } from "./ui/index.js";
import "./ResourcesPanel.css";

const CPU_PRESETS = [
  { label: "Unlimited", value: "" },
  { label: "0.25", value: "0.25" },
  { label: "0.5", value: "0.5" },
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "4", value: "4" },
] as const;

const MEMORY_PRESETS = [
  { label: "Unlimited", value: "" },
  { label: "128 MiB", value: "128" },
  { label: "256 MiB", value: "256" },
  { label: "512 MiB", value: "512" },
  { label: "1 GiB", value: "1024" },
  { label: "2 GiB", value: "2048" },
  { label: "4 GiB", value: "4096" },
] as const;

const RESTART_POLICIES: readonly {
  value: RestartPolicy;
  title: string;
  description: string;
}[] = [
  {
    value: "always",
    title: "Always",
    description: "Restart automatically after crashes or host reboots.",
  },
  {
    value: "on-failure",
    title: "On failure",
    description: "Restart only on non-zero exit (up to 5 attempts).",
  },
  {
    value: "none",
    title: "Never",
    description: "Leave container stopped after it exits.",
  },
];

function formatCpu(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded} vCPU`;
}

function formatMemory(mb: number): string {
  if (mb >= 1024 && mb % 256 === 0) {
    const gib = Math.round((mb / 1024) * 100) / 100;
    return `${gib} GiB`;
  }
  return `${Math.round(mb)} MiB`;
}

export function ResourcesPanel({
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
  const id = useId();
  const client = useQueryClient();
  const database = !!service.kind && service.kind !== "app";
  const maxReplicas = database ? 1 : 5;
  const hasWritableMount = (service.mounts ?? []).some(
    (mount) => !(mount.readOnly ?? mount.type === "file"),
  );
  const allowStartFirst = !database && !hasWritableMount;
  const hasPublishedPorts = (service.ports?.length ?? 0) > 0;
  const allowDnsrr = !database && !hasPublishedPorts;

  const initialCpu = service.resources?.cpu !== undefined ? String(service.resources.cpu) : "";
  const initialMemory =
    service.resources?.memoryMb !== undefined ? String(service.resources.memoryMb) : "";
  const initialPolicy: RestartPolicy = service.restartPolicy ?? "always";
  const initialHealthEnabled = Boolean(service.healthcheck?.command?.length);
  const initialHealthCommand = formatShellArgs(service.healthcheck?.command);
  const initialHealthInterval = String(service.healthcheck?.intervalSeconds ?? 30);
  const initialHealthTimeout = String(service.healthcheck?.timeoutSeconds ?? 5);
  const initialHealthRetries = String(service.healthcheck?.retries ?? 3);
  const initialHealthStartPeriod = String(service.healthcheck?.startPeriodSeconds ?? 0);
  const initialDeployOrder: NonNullable<DeploymentStrategyConfig["order"]> = allowStartFirst
    ? (service.deploymentStrategy?.order ?? "start-first")
    : "stop-first";
  const initialDeployParallelism = String(
    database ? 1 : (service.deploymentStrategy?.parallelism ?? 1),
  );
  const initialFailureAction: NonNullable<DeploymentStrategyConfig["failureAction"]> =
    service.deploymentStrategy?.failureAction ?? "rollback";
  const initialMonitorSeconds = String(service.deploymentStrategy?.monitorSeconds ?? 15);
  const initialEndpointMode: "vip" | "dnsrr" = allowDnsrr
    ? (service.endpointMode ?? "vip")
    : "vip";

  const [cpuText, setCpuText] = useState(initialCpu);
  const [memoryText, setMemoryText] = useState(initialMemory);
  const [replicas, setReplicas] = useState(service.replicas);
  const [restartPolicy, setRestartPolicy] = useState<RestartPolicy>(initialPolicy);
  const [healthEnabled, setHealthEnabled] = useState(initialHealthEnabled);
  const [healthCommandText, setHealthCommandText] = useState(initialHealthCommand);
  const [healthIntervalText, setHealthIntervalText] = useState(initialHealthInterval);
  const [healthTimeoutText, setHealthTimeoutText] = useState(initialHealthTimeout);
  const [healthRetriesText, setHealthRetriesText] = useState(initialHealthRetries);
  const [healthStartPeriodText, setHealthStartPeriodText] = useState(initialHealthStartPeriod);
  const [deployOrder, setDeployOrder] =
    useState<NonNullable<DeploymentStrategyConfig["order"]>>(initialDeployOrder);
  const [deployParallelismText, setDeployParallelismText] = useState(initialDeployParallelism);
  const [failureAction, setFailureAction] =
    useState<NonNullable<DeploymentStrategyConfig["failureAction"]>>(initialFailureAction);
  const [monitorSecondsText, setMonitorSecondsText] = useState(initialMonitorSeconds);
  const [endpointMode, setEndpointMode] = useState<"vip" | "dnsrr">(initialEndpointMode);
  const [validationError, setValidationError] = useState<string | null>(null);

  const parsedCpu = useMemo(() => {
    const t = cpuText.trim().replace(",", ".");
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }, [cpuText]);

  const parsedMemory = useMemo(() => {
    const t = memoryText.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }, [memoryText]);

  const healthDirty =
    healthEnabled !== initialHealthEnabled ||
    (healthEnabled &&
      (healthCommandText.trim() !== initialHealthCommand.trim() ||
        healthIntervalText.trim() !== initialHealthInterval ||
        healthTimeoutText.trim() !== initialHealthTimeout ||
        healthRetriesText.trim() !== initialHealthRetries ||
        healthStartPeriodText.trim() !== initialHealthStartPeriod));

  const strategyDirty =
    deployOrder !== initialDeployOrder ||
    deployParallelismText.trim() !== initialDeployParallelism ||
    failureAction !== initialFailureAction ||
    monitorSecondsText.trim() !== initialMonitorSeconds;

  const isDirty =
    cpuText.trim() !== initialCpu ||
    memoryText.trim() !== initialMemory ||
    replicas !== service.replicas ||
    restartPolicy !== initialPolicy ||
    healthDirty ||
    strategyDirty ||
    endpointMode !== initialEndpointMode;

  useDirtyFormGuard(isDirty);

  // Sync draft when revision changes externally or after save
  useEffect(() => {
    setCpuText(initialCpu);
    setMemoryText(initialMemory);
    setReplicas(service.replicas);
    setRestartPolicy(initialPolicy);
    setHealthEnabled(initialHealthEnabled);
    setHealthCommandText(initialHealthCommand);
    setHealthIntervalText(initialHealthInterval);
    setHealthTimeoutText(initialHealthTimeout);
    setHealthRetriesText(initialHealthRetries);
    setHealthStartPeriodText(initialHealthStartPeriod);
    setDeployOrder(initialDeployOrder);
    setDeployParallelismText(initialDeployParallelism);
    setFailureAction(initialFailureAction);
    setMonitorSecondsText(initialMonitorSeconds);
    setEndpointMode(initialEndpointMode);
    setValidationError(null);
  }, [
    service.id,
    service.revision,
    initialCpu,
    initialMemory,
    service.replicas,
    initialPolicy,
    initialHealthEnabled,
    initialHealthCommand,
    initialHealthInterval,
    initialHealthTimeout,
    initialHealthRetries,
    initialHealthStartPeriod,
    initialDeployOrder,
    initialDeployParallelism,
    initialFailureAction,
    initialMonitorSeconds,
    initialEndpointMode,
  ]);

  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    staleTime: 30_000,
  });

  const save = useServiceSave(service, undefined, isDirty);

  const totalCpu = parsedCpu !== undefined ? parsedCpu * replicas : undefined;
  const totalMemory = parsedMemory !== undefined ? parsedMemory * replicas : undefined;
  const hostCpus = runtime.data?.cpus;
  const hostMemoryMb = runtime.data?.memoryBytes
    ? Math.round(runtime.data.memoryBytes / (1024 * 1024))
    : undefined;

  const clearStatus = () => {
    save.reset();
    setValidationError(null);
  };

  const resetDraft = () => {
    clearStatus();
    setCpuText(initialCpu);
    setMemoryText(initialMemory);
    setReplicas(service.replicas);
    setRestartPolicy(initialPolicy);
    setHealthEnabled(initialHealthEnabled);
    setHealthCommandText(initialHealthCommand);
    setHealthIntervalText(initialHealthInterval);
    setHealthTimeoutText(initialHealthTimeout);
    setHealthRetriesText(initialHealthRetries);
    setHealthStartPeriodText(initialHealthStartPeriod);
    setDeployOrder(initialDeployOrder);
    setDeployParallelismText(initialDeployParallelism);
    setFailureAction(initialFailureAction);
    setMonitorSecondsText(initialMonitorSeconds);
    setEndpointMode(initialEndpointMode);
  };

  const disabled = !canWrite || save.isPending;

  return (
    <form
      className="sv-res-form"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canWrite || !isDirty) return;
        setValidationError(null);

        const hasLimits = parsedCpu !== undefined || parsedMemory !== undefined;
        const resourcesPayload = hasLimits
          ? {
              ...(parsedCpu !== undefined ? { cpu: parsedCpu } : {}),
              ...(parsedMemory !== undefined ? { memoryMb: Math.round(parsedMemory) } : {}),
            }
          : service.resources
            ? null
            : undefined;

        let healthcheckPayload: ServicePatch["healthcheck"];
        if (healthEnabled) {
          const command = splitShellArgs(healthCommandText);
          if (command.length === 0) {
            setValidationError("Enter a healthcheck command before saving.");
            return;
          }
          if (command.length > 16) {
            setValidationError("Healthcheck command accepts up to 16 arguments.");
            return;
          }
          if (command.some((part) => part.length > 256)) {
            setValidationError("Each healthcheck argument must be 256 characters or fewer.");
            return;
          }
          const intervalSeconds = Math.round(Number(healthIntervalText));
          const timeoutSeconds = Math.round(Number(healthTimeoutText));
          const retries = Math.round(Number(healthRetriesText));
          const startPeriodSeconds = Math.round(Number(healthStartPeriodText));
          if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
            setValidationError("Healthcheck interval must be between 5 and 300 seconds.");
            return;
          }
          if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 60) {
            setValidationError("Healthcheck timeout must be between 1 and 60 seconds.");
            return;
          }
          if (!Number.isFinite(retries) || retries < 1 || retries > 20) {
            setValidationError("Healthcheck retries must be between 1 and 20.");
            return;
          }
          if (!Number.isFinite(startPeriodSeconds) || startPeriodSeconds < 0 || startPeriodSeconds > 300) {
            setValidationError("Healthcheck start period must be between 0 and 300 seconds.");
            return;
          }
          healthcheckPayload = {
            command,
            intervalSeconds,
            timeoutSeconds,
            retries,
            startPeriodSeconds,
          };
        }

        const parallelism = Math.round(Number(deployParallelismText));
        const monitorSeconds = Math.round(Number(monitorSecondsText));
        if (!Number.isFinite(parallelism) || parallelism < 1 || parallelism > 5) {
          setValidationError("Rollout parallelism must be between 1 and 5.");
          return;
        }
        if (!Number.isFinite(monitorSeconds) || monitorSeconds < 5 || monitorSeconds > 300) {
          setValidationError("Failure monitor window must be between 5 and 300 seconds.");
          return;
        }

        const effectiveOrder: NonNullable<DeploymentStrategyConfig["order"]> = allowStartFirst
          ? deployOrder
          : "stop-first";
        const effectiveEndpointMode: "vip" | "dnsrr" = allowDnsrr ? endpointMode : "vip";

        const patch: Omit<ServicePatch, "expectedRevision"> = {
          replicas: Math.min(maxReplicas, Math.max(1, Math.round(replicas || 1))),
          ...(resourcesPayload !== undefined ? { resources: resourcesPayload } : {}),
          restartPolicy,
          ...(healthcheckPayload ? { healthcheck: healthcheckPayload } : {}),
          ...(strategyDirty || service.deploymentStrategy !== undefined
            ? {
                deploymentStrategy: {
                  order: effectiveOrder,
                  parallelism: database ? 1 : parallelism,
                  failureAction,
                  monitorSeconds,
                },
              }
            : {}),
          ...(effectiveEndpointMode !== initialEndpointMode || service.endpointMode !== undefined
            ? { endpointMode: effectiveEndpointMode }
            : {}),
        };

        save.mutate(patch, {
          onSuccess: () => {
            void client.invalidateQueries({ queryKey: ["project", service.projectId] });
          },
        });
      }}
    >
      <div className="sv-res-head">
        <div className="sv-res-head-copy">
          <h2 id={`${id}-heading`}>Resources and replicas</h2>
          <p>
            Set per-replica CPU and memory ceilings, replica count, and container restart policy.
          </p>
        </div>

        <div className="sv-res-footprint" aria-label="Total service allocation">
          <div className="sv-res-fp-cell">
            <span className="sv-res-fp-label">Total CPU</span>
            <span className={`sv-res-fp-value${totalCpu === undefined ? " is-muted" : ""}`}>
              {totalCpu !== undefined
                ? `${formatCpu(totalCpu)}${hostCpus ? ` / ${hostCpus}` : ""}`
                : "Unlimited"}
            </span>
          </div>
          <div className="sv-res-fp-cell">
            <span className="sv-res-fp-label">Total memory</span>
            <span className={`sv-res-fp-value${totalMemory === undefined ? " is-muted" : ""}`}>
              {totalMemory !== undefined
                ? `${formatMemory(totalMemory)}${hostMemoryMb ? ` / ${formatMemory(hostMemoryMb)}` : ""}`
                : "Unlimited"}
            </span>
          </div>
          <div className="sv-res-fp-cell">
            <span className="sv-res-fp-label">Replicas</span>
            <span className="sv-res-fp-value">{replicas}</span>
          </div>
        </div>
      </div>

      {/* Compute limits per replica */}
      <fieldset className="sv-res-fieldset" disabled={disabled}>
        <legend className="sv-res-legend">Compute limits (per replica)</legend>
        <div className="sv-res-compute-grid">
          {/* CPU Limit */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <Cpu size={14} />
                </span>
                <label htmlFor={`${id}-cpu`}>CPU limit</label>
              </div>
              <span className={`sv-res-pill${parsedCpu !== undefined ? " is-set" : ""}`}>
                {parsedCpu !== undefined ? formatCpu(parsedCpu) : "Unlimited"}
              </span>
            </div>

            <div className="sv-res-input-wrap">
              <input
                id={`${id}-cpu`}
                name="cpu"
                type="number"
                inputMode="decimal"
                min={0.1}
                max={64}
                step={0.1}
                placeholder="Unlimited"
                value={cpuText}
                aria-describedby={`${id}-cpu-help`}
                onChange={(event) => {
                  save.reset();
                  setCpuText(event.target.value);
                }}
              />
              <span className="sv-res-input-suffix">
                {cpuText.trim() && canWrite ? (
                  <button
                    type="button"
                    className="sv-res-clear-btn"
                    aria-label="Clear CPU limit"
                    title="Set unlimited"
                    onClick={() => {
                      save.reset();
                      setCpuText("");
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                <span className="sv-res-unit" aria-hidden="true">vCPU</span>
              </span>
            </div>

            <div className="sv-res-presets" role="group" aria-label="CPU limit presets">
              {CPU_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="sv-res-chip"
                  aria-pressed={cpuText.trim().replace(",", ".") === preset.value}
                  onClick={() => {
                    save.reset();
                    setCpuText(preset.value);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <p id={`${id}-cpu-help`} className="sv-res-help">
              1 vCPU equals one logical host core. Can be enforced without a memory limit.
            </p>
          </div>

          {/* Memory Limit */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <HardDrive size={14} />
                </span>
                <label htmlFor={`${id}-memory`}>Memory limit</label>
              </div>
              <span className={`sv-res-pill${parsedMemory !== undefined ? " is-set" : ""}`}>
                {parsedMemory !== undefined ? formatMemory(parsedMemory) : "Unlimited"}
              </span>
            </div>

            <div className="sv-res-input-wrap">
              <input
                id={`${id}-memory`}
                name="memoryMb"
                type="number"
                inputMode="numeric"
                min={32}
                max={131072}
                step={1}
                placeholder={database ? "512" : "Unlimited"}
                value={memoryText}
                aria-describedby={`${id}-memory-help`}
                onChange={(event) => {
                  save.reset();
                  setMemoryText(event.target.value);
                }}
              />
              <span className="sv-res-input-suffix">
                {memoryText.trim() && canWrite ? (
                  <button
                    type="button"
                    className="sv-res-clear-btn"
                    aria-label="Clear memory limit"
                    title="Set unlimited"
                    onClick={() => {
                      save.reset();
                      setMemoryText("");
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
                <span className="sv-res-unit" aria-hidden="true">MiB</span>
              </span>
            </div>

            <div className="sv-res-presets" role="group" aria-label="Memory limit presets">
              {MEMORY_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="sv-res-chip"
                  aria-pressed={memoryText.trim() === preset.value}
                  onClick={() => {
                    save.reset();
                    setMemoryText(preset.value);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <p id={`${id}-memory-help`} className="sv-res-help">
              Hard memory ceiling per replica (32 MiB to 128 GiB). Leave blank for no limit.
            </p>
          </div>
        </div>
      </fieldset>

      {/* Scaling & Availability */}
      <fieldset className="sv-res-fieldset" disabled={disabled}>
        <legend className="sv-res-legend">Scaling &amp; availability</legend>
        <div className="sv-res-scaling-grid">
          {/* Replicas */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <Layers size={14} />
                </span>
                <label htmlFor={`${id}-replicas`}>Replicas</label>
              </div>
              <span className="sv-res-pill">
                {database ? "Locked to 1" : `${replicas} of ${maxReplicas}`}
              </span>
            </div>

            <div className="sv-res-stepper-row">
              <div className="sv-res-stepper">
                <button
                  type="button"
                  className="sv-res-step-btn"
                  aria-label="Decrease replicas"
                  disabled={database || replicas <= 1}
                  onClick={() => {
                    save.reset();
                    setReplicas((n) => Math.max(1, n - 1));
                  }}
                >
                  <Minus size={14} aria-hidden="true" />
                </button>
                <input
                  id={`${id}-replicas`}
                  name="replicas"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={maxReplicas}
                  value={replicas}
                  required
                  disabled={database}
                  aria-describedby={`${id}-replicas-help`}
                  onChange={(event) => {
                    save.reset();
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) setReplicas(next);
                  }}
                />
                <button
                  type="button"
                  className="sv-res-step-btn"
                  aria-label="Increase replicas"
                  disabled={database || replicas >= maxReplicas}
                  onClick={() => {
                    save.reset();
                    setReplicas((n) => Math.min(maxReplicas, n + 1));
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                </button>
              </div>

              {!database ? (
                <div className="sv-res-slots" aria-hidden="true">
                  {Array.from({ length: maxReplicas }, (_, index) => (
                    <span
                      key={index}
                      className={`sv-res-slot-dot${index < replicas ? " is-active" : ""}`}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            <p id={`${id}-replicas-help`} className="sv-res-help">
              {database
                ? "Managed database services run one replica backed by local persistent storage."
                : "Each replica runs independently with its own configured CPU and memory limits."}
            </p>
          </div>

          {/* Restart Policy (visible radio cards per modern-web-guidance forms) */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <RefreshCw size={14} />
                </span>
                <span className="sv-res-card-label">Restart policy</span>
              </div>
              <span className="sv-res-pill is-set">
                {RESTART_POLICIES.find((p) => p.value === restartPolicy)?.title}
              </span>
            </div>

            <fieldset className="sv-res-policy-fieldset">
              <legend>Restart policy</legend>
              <div className="sv-res-policy-list">
                {RESTART_POLICIES.map((policy) => (
                  <label key={policy.value} className="sv-res-policy-opt">
                    <span className="sv-res-policy-top">
                      <input
                        type="radio"
                        name="restartPolicy"
                        value={policy.value}
                        checked={restartPolicy === policy.value}
                        onChange={() => {
                          save.reset();
                          setRestartPolicy(policy.value);
                        }}
                      />
                      <strong>{policy.title}</strong>
                    </span>
                    <small>{policy.description}</small>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </div>
      </fieldset>

      {/* Healthcheck, deployment strategy and endpoint mode */}
      <fieldset className="sv-res-fieldset" disabled={disabled}>
        <legend className="sv-res-legend">Healthcheck and rollout behavior</legend>
        <div className="sv-res-scaling-grid">
          {/* Healthcheck */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <Activity size={14} />
                </span>
                <span className="sv-res-card-label">Container healthcheck</span>
              </div>
              <span className={`sv-res-pill${healthEnabled ? " is-set" : ""}`}>
                {healthEnabled ? "Enabled" : "Image default"}
              </span>
            </div>

            {service.healthcheck ? (
              <p className="sv-res-help">
                Custom healthcheck probe is configured. Update the probe command or timings below.
              </p>
            ) : (
              <ToggleRow
                title="Enable custom healthcheck"
                description="Run a periodic probe command inside each container to verify readiness."
                checked={healthEnabled}
                disabled={disabled}
                onChange={(checked) => {
                  clearStatus();
                  setHealthEnabled(checked);
                }}
              />
            )}

            {healthEnabled ? (
              <div className="sv-res-advanced-fields">
                <div className="sv-res-field-stack">
                  <label className="sv-res-mini-label" htmlFor={`${id}-hc-command`}>
                    Probe command
                  </label>
                  <div className="sv-res-input-wrap">
                    <input
                      id={`${id}-hc-command`}
                      type="text"
                      value={healthCommandText}
                      placeholder="curl -fsS http://127.0.0.1:3000/health"
                      onChange={(event) => {
                        clearStatus();
                        setHealthCommandText(event.target.value);
                      }}
                    />
                  </div>
                </div>
                <div className="sv-res-mini-grid">
                  <div className="sv-res-field-stack">
                    <label className="sv-res-mini-label" htmlFor={`${id}-hc-interval`}>
                      Interval (s)
                    </label>
                    <div className="sv-res-input-wrap">
                      <input
                        id={`${id}-hc-interval`}
                        type="number"
                        min={5}
                        max={300}
                        value={healthIntervalText}
                        onChange={(event) => {
                          clearStatus();
                          setHealthIntervalText(event.target.value);
                        }}
                      />
                    </div>
                  </div>
                  <div className="sv-res-field-stack">
                    <label className="sv-res-mini-label" htmlFor={`${id}-hc-timeout`}>
                      Timeout (s)
                    </label>
                    <div className="sv-res-input-wrap">
                      <input
                        id={`${id}-hc-timeout`}
                        type="number"
                        min={1}
                        max={60}
                        value={healthTimeoutText}
                        onChange={(event) => {
                          clearStatus();
                          setHealthTimeoutText(event.target.value);
                        }}
                      />
                    </div>
                  </div>
                  <div className="sv-res-field-stack">
                    <label className="sv-res-mini-label" htmlFor={`${id}-hc-retries`}>
                      Retries
                    </label>
                    <div className="sv-res-input-wrap">
                      <input
                        id={`${id}-hc-retries`}
                        type="number"
                        min={1}
                        max={20}
                        value={healthRetriesText}
                        onChange={(event) => {
                          clearStatus();
                          setHealthRetriesText(event.target.value);
                        }}
                      />
                    </div>
                  </div>
                  <div className="sv-res-field-stack">
                    <label className="sv-res-mini-label" htmlFor={`${id}-hc-start`}>
                      Start period (s)
                    </label>
                    <div className="sv-res-input-wrap">
                      <input
                        id={`${id}-hc-start`}
                        type="number"
                        min={0}
                        max={300}
                        value={healthStartPeriodText}
                        onChange={(event) => {
                          clearStatus();
                          setHealthStartPeriodText(event.target.value);
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Deployment strategy */}
          <div className="sv-res-card">
            <div className="sv-res-card-head">
              <div className="sv-res-card-title">
                <span className="sv-res-card-icon" aria-hidden="true">
                  <GitBranch size={14} />
                </span>
                <span className="sv-res-card-label">Deployment strategy</span>
              </div>
              <span className="sv-res-pill is-set">
                {deployOrder === "start-first" && allowStartFirst ? "Start-first" : "Stop-first"}
              </span>
            </div>

            <div className="sv-res-advanced-fields">
              <div className="sv-res-radio-pair">
                <label className="sv-res-policy-opt">
                  <span className="sv-res-policy-top">
                    <input
                      type="radio"
                      name="deployOrder"
                      value="start-first"
                      disabled={!allowStartFirst}
                      checked={deployOrder === "start-first" && allowStartFirst}
                      onChange={() => {
                        clearStatus();
                        setDeployOrder("start-first");
                      }}
                    />
                    <strong>Start-first</strong>
                  </span>
                  <small>Start the replacement task before stopping the old task.</small>
                </label>
                <label className="sv-res-policy-opt">
                  <span className="sv-res-policy-top">
                    <input
                      type="radio"
                      name="deployOrder"
                      value="stop-first"
                      checked={deployOrder === "stop-first" || !allowStartFirst}
                      onChange={() => {
                        clearStatus();
                        setDeployOrder("stop-first");
                      }}
                    />
                    <strong>Stop-first</strong>
                  </span>
                  <small>Stop existing task before launching the updated container.</small>
                </label>
              </div>
              {!allowStartFirst ? (
                <p className="sv-res-help">
                  {database
                    ? "Managed databases require stop-first deployment order."
                    : "Services with writable persistent mounts require stop-first deployment order."}
                </p>
              ) : null}

              <div className="sv-res-mini-grid">
                <div className="sv-res-field-stack">
                  <label className="sv-res-mini-label" htmlFor={`${id}-ds-failure`}>
                    Failure action
                  </label>
                  <select
                    id={`${id}-ds-failure`}
                    className="sv-res-select"
                    value={failureAction}
                    onChange={(event) => {
                      clearStatus();
                      setFailureAction(
                        event.target.value as NonNullable<DeploymentStrategyConfig["failureAction"]>,
                      );
                    }}
                  >
                    <option value="rollback">Rollback</option>
                    <option value="pause">Pause</option>
                    <option value="continue">Continue</option>
                  </select>
                </div>
                <div className="sv-res-field-stack">
                  <label className="sv-res-mini-label" htmlFor={`${id}-ds-parallelism`}>
                    Parallelism
                  </label>
                  <div className="sv-res-input-wrap">
                    <input
                      id={`${id}-ds-parallelism`}
                      type="number"
                      min={1}
                      max={database ? 1 : 5}
                      disabled={database}
                      value={deployParallelismText}
                      onChange={(event) => {
                        clearStatus();
                        setDeployParallelismText(event.target.value);
                      }}
                    />
                  </div>
                </div>
                <div className="sv-res-field-stack">
                  <label className="sv-res-mini-label" htmlFor={`${id}-ds-monitor`}>
                    Monitor (s)
                  </label>
                  <div className="sv-res-input-wrap">
                    <input
                      id={`${id}-ds-monitor`}
                      type="number"
                      min={5}
                      max={300}
                      value={monitorSecondsText}
                      onChange={(event) => {
                        clearStatus();
                        setMonitorSecondsText(event.target.value);
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </fieldset>

      {/* Endpoint mode */}
      <fieldset className="sv-res-fieldset" disabled={disabled}>
        <legend className="sv-res-legend">Service discovery endpoint mode</legend>
        <div className="sv-res-card">
          <div className="sv-res-card-head">
            <div className="sv-res-card-title">
              <span className="sv-res-card-icon" aria-hidden="true">
                <Network size={14} />
              </span>
              <span className="sv-res-card-label">Endpoint mode</span>
            </div>
            <span className="sv-res-pill is-set">
              {endpointMode === "dnsrr" && allowDnsrr ? "DNSRR" : "VIP"}
            </span>
          </div>

          <div className="sv-res-radio-pair">
            <label className="sv-res-policy-opt">
              <span className="sv-res-policy-top">
                <input
                  type="radio"
                  name="endpointMode"
                  value="vip"
                  checked={endpointMode === "vip" || !allowDnsrr}
                  onChange={() => {
                    clearStatus();
                    setEndpointMode("vip");
                  }}
                />
                <strong>Virtual IP (VIP)</strong>
              </span>
              <small>Swarm assigns a stable virtual IP load-balanced across healthy tasks.</small>
            </label>
            <label className="sv-res-policy-opt">
              <span className="sv-res-policy-top">
                <input
                  type="radio"
                  name="endpointMode"
                  value="dnsrr"
                  disabled={!allowDnsrr}
                  checked={endpointMode === "dnsrr" && allowDnsrr}
                  onChange={() => {
                    clearStatus();
                    setEndpointMode("dnsrr");
                  }}
                />
                <strong>DNS Round Robin (DNSRR)</strong>
              </span>
              <small>DNS returns individual container task IPs directly without Swarm VIP.</small>
            </label>
          </div>
          {!allowDnsrr ? (
            <p className="sv-res-help">
              {database
                ? "Managed databases require VIP endpoint mode."
                : "Services with published host ports require VIP endpoint mode."}
            </p>
          ) : null}
        </div>
      </fieldset>

      <FeatureError error={validationError ?? save.error} />

      {canWrite ? (
        <SaveFooter
          pending={save.isPending}
          saved={save.isSuccess}
          disabled={!isDirty}
          dirty={isDirty}
          onDiscard={resetDraft}
          onDeploy={onDeploy}
          deployPending={deployPending}
        />
      ) : (
        <div className="sv-res-footer">
          <span className="sv-res-footer-note" role="status">
            Read-only access. Contact a project editor to change service resource settings.
          </span>
        </div>
      )}
    </form>
  );
}
