import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Cpu,
  HardDrive,
  Layers,
  LoaderCircle,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import type { RestartPolicy, RuntimeStatus, Service, ServicePatch } from "../shared/types.js";
import { api } from "./api.js";
import { FeatureError } from "./feature-ui.js";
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
}: {
  service: Service;
  canWrite?: boolean;
}) {
  const id = useId();
  const client = useQueryClient();
  const database = !!service.kind && service.kind !== "app";
  const maxReplicas = database ? 1 : 5;

  const [cpuText, setCpuText] = useState(
    service.resources?.cpu !== undefined ? String(service.resources.cpu) : "",
  );
  const [memoryText, setMemoryText] = useState(
    service.resources?.memoryMb !== undefined ? String(service.resources.memoryMb) : "",
  );
  const [replicas, setReplicas] = useState(service.replicas);
  const [restartPolicy, setRestartPolicy] = useState<RestartPolicy>(
    service.restartPolicy ?? "always",
  );

  // Sync draft when revision changes externally or after save
  useEffect(() => {
    setCpuText(service.resources?.cpu !== undefined ? String(service.resources.cpu) : "");
    setMemoryText(service.resources?.memoryMb !== undefined ? String(service.resources.memoryMb) : "");
    setReplicas(service.replicas);
    setRestartPolicy(service.restartPolicy ?? "always");
  }, [service.id, service.revision, service.resources?.cpu, service.resources?.memoryMb, service.replicas, service.restartPolicy]);

  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    staleTime: 30_000,
  });

  const save = useMutation({
    mutationFn: (patch: Omit<ServicePatch, "expectedRevision">) =>
      api<Service>(`/services/${service.id}`, {
        method: "PATCH",
        body: { ...patch, expectedRevision: service.revision },
      }),
    onSuccess: (updated) => {
      client.setQueryData(["service", service.id], updated);
      void client.invalidateQueries({ queryKey: ["project", service.projectId] });
      void client.invalidateQueries({ queryKey: ["service-changes", service.id] });
    },
  });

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

  const initialCpu = service.resources?.cpu !== undefined ? String(service.resources.cpu) : "";
  const initialMemory = service.resources?.memoryMb !== undefined ? String(service.resources.memoryMb) : "";
  const initialPolicy: RestartPolicy = service.restartPolicy ?? "always";

  const isDirty =
    cpuText.trim() !== initialCpu ||
    memoryText.trim() !== initialMemory ||
    replicas !== service.replicas ||
    restartPolicy !== initialPolicy;

  const totalCpu = parsedCpu !== undefined ? parsedCpu * replicas : undefined;
  const totalMemory = parsedMemory !== undefined ? parsedMemory * replicas : undefined;
  const hostCpus = runtime.data?.cpus;
  const hostMemoryMb = runtime.data?.memoryBytes
    ? Math.round(runtime.data.memoryBytes / (1024 * 1024))
    : undefined;

  const resetDraft = () => {
    save.reset();
    setCpuText(initialCpu);
    setMemoryText(initialMemory);
    setReplicas(service.replicas);
    setRestartPolicy(initialPolicy);
  };

  const disabled = !canWrite || save.isPending;

  return (
    <form
      className="sv-res-form"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canWrite) return;
        const hasLimits = parsedCpu !== undefined || parsedMemory !== undefined;
        const resourcesPayload = hasLimits
          ? {
              ...(parsedCpu !== undefined ? { cpu: parsedCpu } : {}),
              ...(parsedMemory !== undefined ? { memoryMb: Math.round(parsedMemory) } : {}),
            }
          : service.resources
            ? null
            : undefined;

        save.mutate({
          replicas: Math.min(maxReplicas, Math.max(1, Math.round(replicas || 1))),
          ...(resourcesPayload !== undefined ? { resources: resourcesPayload } : {}),
          restartPolicy,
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

      <FeatureError error={save.error} />

      <div className="sv-res-footer">
        <span
          className={`sv-res-footer-note${
            isDirty ? " is-dirty" : save.isSuccess ? " is-saved" : ""
          }`}
          role="status"
        >
          {save.isSuccess && !isDirty ? (
            <>
              <Check size={14} aria-hidden="true" />
              Saved · deploy to apply changes
            </>
          ) : isDirty ? (
            <>
              <span className="sv-res-status-dot" aria-hidden="true" />
              Unsaved changes · deploy after saving to apply
            </>
          ) : (
            "Saving updates configuration only; deploy to apply to running containers."
          )}
        </span>

        {canWrite ? (
          <div className="sv-res-footer-actions">
            {isDirty ? (
              <button
                type="button"
                className="sv-res-btn-ghost"
                disabled={save.isPending}
                onClick={resetDraft}
              >
                <RotateCcw size={13} aria-hidden="true" />
                Reset
              </button>
            ) : null}
            <button
              type="submit"
              className="sv-res-btn-primary"
              disabled={save.isPending}
            >
              {save.isPending ? (
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
              ) : (
                <Check size={14} aria-hidden="true" />
              )}
              {save.isPending ? "Saving..." : "Save configuration"}
            </button>
          </div>
        ) : null}
      </div>
    </form>
  );
}
