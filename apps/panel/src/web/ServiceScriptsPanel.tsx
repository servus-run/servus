import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { describeBackupCron, parseBackupCron } from "../shared/backups.js";
import type { Service } from "../shared/types.js";
import type { ProjectScript, ScriptExecutionResult } from "../shared/workspace-extras.js";
import { api } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { SegmentedControl } from "./ui/ChoiceGroup.js";
import { Switch } from "./ui/Switch.js";
import "./ServiceScriptsPanel.css";

interface ScriptDraft {
  id?: string;
  serviceId: string | null;
  name: string;
  description: string;
  command: string;
  mode: "manual" | "cron";
  cronExpression: string;
  scheduleEnabled: boolean;
}

type ScriptFilter = "all" | "manual" | "scheduled";

const CRON_PRESETS = [
  { label: "Every 5 min", expr: "*/5 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily 03:00", expr: "0 3 * * *" },
  { label: "Weekly Sun", expr: "0 3 * * 0" },
  { label: "Monthly 1st", expr: "0 3 1 * *" },
] as const;

interface StarterRecipe {
  id: string;
  name: string;
  command: string;
  description: string;
  mode: "manual" | "cron";
  cronExpression: string;
  scheduleEnabled: boolean;
  tag: string;
}

const STARTER_RECIPES: readonly StarterRecipe[] = [
  {
    id: "migrate",
    name: "Run database migrations",
    command: "npm run migrate",
    description: "Apply pending schema migrations inside the live container.",
    mode: "manual",
    cronExpression: "",
    scheduleEnabled: false,
    tag: "Manual",
  },
  {
    id: "cleanup",
    name: "Nightly cleanup",
    command: "npm run cleanup",
    description: "Purge expired sessions and temporary artifacts every night.",
    mode: "cron",
    cronExpression: "0 3 * * *",
    scheduleEnabled: true,
    tag: "0 3 * * *",
  },
  {
    id: "cache",
    name: "Warm or clear cache",
    command: "rm -rf /tmp/app-cache/* && echo 'Cache cleared'",
    description: "Reset local ephemeral cache files on demand.",
    mode: "manual",
    cronExpression: "",
    scheduleEnabled: false,
    tag: "Manual",
  },
  {
    id: "health",
    name: "Inspect disk & memory",
    command: "df -h / && free -m || df -h /",
    description: "Quick container storage and resource snapshot.",
    mode: "manual",
    cronExpression: "",
    scheduleEnabled: false,
    tag: "Manual",
  },
];

/* --------------------------------------------------------------------------
   Cron Preview & Next Upcoming UTC Runs
   -------------------------------------------------------------------------- */
function nextCronRuns(expression: string, count = 3, from = new Date()): Date[] {
  const [minutes, hours, days, months, weekdays] = parseBackupCron(expression);
  const fields = expression.trim().split(/\s+/);
  const domAny = fields[2] === "*";
  const dowAny = fields[4] === "*";
  const results: Date[] = [];
  const cursor = new Date(from.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  const limit = from.getTime() + 366 * 24 * 60 * 60 * 1000;
  let guard = 0;

  while (results.length < count && cursor.getTime() <= limit && guard < 100_000) {
    guard++;
    if (!months!.has(cursor.getUTCMonth() + 1)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const dayOk = days!.has(cursor.getUTCDate());
    const dow = cursor.getUTCDay();
    const dowOk = weekdays!.has(dow) || (dow === 0 && weekdays!.has(7));
    const dateOk = domAny ? dowOk : dowAny ? dayOk : dayOk || dowOk;
    if (!dateOk) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!hours!.has(cursor.getUTCHours())) {
      cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!minutes!.has(cursor.getUTCMinutes())) {
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    results.push(new Date(cursor.getTime()));
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
  }
  return results;
}

function formatUtcRun(date: Date): string {
  return (
    new Intl.DateTimeFormat("en", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(date) + " UTC"
  );
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function previewCron(expr: string): { ok: boolean; text: string; nextRuns: Date[] } | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  try {
    return {
      ok: true,
      text: describeBackupCron(trimmed),
      nextRuns: nextCronRuns(trimmed, 3),
    };
  } catch (error) {
    return {
      ok: false,
      text: error instanceof Error ? error.message : "Invalid cron expression",
      nextRuns: [],
    };
  }
}

/* --------------------------------------------------------------------------
   Top-layer <dialog> slide-over helper (animate-to-from-top-layer)
   -------------------------------------------------------------------------- */
let cachedDisplayTransition: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (typeof window === "undefined" || !window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return typeof window !== "undefined" && Boolean(window.CSS?.supports?.("overlay", "auto")) && canTransitionDisplay();
}

function useTopLayerDrawer(onClose: () => void, dismissible: boolean) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingRef = useRef(false);

  const requestClose = () => {
    if (!dismissible || closingRef.current) return;
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) {
      onClose();
      return;
    }
    if (supportsTopLayerExit()) {
      dialog.close();
      onClose();
      return;
    }
    closingRef.current = true;
    dialog.setAttribute("data-closing", "");
    const animations = dialog.getAnimations ? dialog.getAnimations({ subtree: true }) : [];
    const finish = () => {
      if (dialog.hasAttribute("data-closing")) {
        dialog.removeAttribute("data-closing");
        if (dialog.open) dialog.close();
        closingRef.current = false;
        onClose();
      }
    };
    if (animations.length > 0) {
      void Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => window.setTimeout(resolve, 400)),
      ]).then(finish);
    } else {
      finish();
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const onCancel = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    requestClose();
  };

  const onBackdropClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) requestClose();
  };

  return { dialogRef, requestClose, onCancel, onBackdropClick };
}

/* --------------------------------------------------------------------------
   Post-interaction form validation helper (validate-input-after-interaction)
   -------------------------------------------------------------------------- */
function usePostInteractionValidation(formRef: React.RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const nativeUserInvalid = typeof CSS !== "undefined" && CSS.supports("selector(:user-invalid)");
    const dirty = new WeakMap<Element, { interacted: boolean; blurred: boolean }>();

    const linkError = (el: HTMLElement, shown: boolean) => {
      const errorId = el.dataset.error;
      if (!errorId) return;
      const ids = (el.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter((id) => id && id !== errorId);
      if (shown) ids.push(errorId);
      if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
      else el.removeAttribute("aria-describedby");
    };

    const syncField = (el: EventTarget | null) => {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
      const invalid = nativeUserInvalid
        ? el.matches(":user-invalid")
        : !el.validity.valid && Boolean(dirty.get(el)?.blurred && dirty.get(el)?.interacted);
      if (!nativeUserInvalid) {
        el.classList.toggle("user-invalid-fallback", invalid);
      }
      el.setAttribute("aria-invalid", invalid ? "true" : "false");
      linkError(el, invalid);
    };

    form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((el) => {
      if (!el.hasAttribute("aria-invalid")) el.setAttribute("aria-invalid", "false");
    });

    const onBlur = (event: Event) => {
      if (event.target instanceof Element) {
        const state = dirty.get(event.target) ?? { interacted: false, blurred: false };
        state.blurred = true;
        dirty.set(event.target, state);
      }
      syncField(event.target);
    };
    const onInput = (event: Event) => {
      if (event.target instanceof Element) {
        const state = dirty.get(event.target) ?? { interacted: false, blurred: false };
        state.interacted = true;
        dirty.set(event.target, state);
      }
      syncField(event.target);
    };
    const onInvalid = (event: Event) => {
      if (event.target instanceof Element) {
        dirty.set(event.target, { interacted: true, blurred: true });
      }
      syncField(event.target);
    };

    form.addEventListener("blur", onBlur, true);
    form.addEventListener("input", onInput, true);
    form.addEventListener("invalid", onInvalid, true);
    return () => {
      form.removeEventListener("blur", onBlur, true);
      form.removeEventListener("input", onInput, true);
      form.removeEventListener("invalid", onInvalid, true);
    };
  }, [formRef]);
}

/* --------------------------------------------------------------------------
   Script Editor Slide-Over Drawer
   -------------------------------------------------------------------------- */
function ScriptEditorDrawer({
  draft,
  onChange,
  onSubmit,
  onClose,
  saving,
  error,
}: {
  draft: ScriptDraft;
  onChange: (next: ScriptDraft) => void;
  onSubmit: () => void;
  onClose: () => void;
  saving: boolean;
  error: unknown;
}) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const { dialogRef, requestClose, onCancel, onBackdropClick } = useTopLayerDrawer(onClose, !saving);
  usePostInteractionValidation(formRef);

  const cronPreview = useMemo(
    () => (draft.mode === "cron" ? previewCron(draft.cronExpression) : null),
    [draft.mode, draft.cronExpression],
  );
  const cronInvalid = Boolean(
    draft.mode === "cron" &&
      (!draft.cronExpression.trim() || (cronPreview && !cronPreview.ok)),
  );

  return (
    <dialog
      ref={dialogRef}
      className="sv-scr-drawer"
      aria-labelledby={`${id}-title`}
      onCancel={onCancel}
      onClick={onBackdropClick}
    >
      <form
        ref={formRef}
        className="sv-scr-drawer-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (cronInvalid) return;
          onSubmit();
        }}
      >
        <div className="sv-scr-drawer-head">
          <div>
            <h3 id={`${id}-title`}>{draft.id ? "Edit script & schedule" : "New script or cron job"}</h3>
            <p>Runs inside this service container via /bin/sh -c (30s timeout).</p>
          </div>
          <button
            type="button"
            className="sv-scr-icon-btn"
            aria-label="Close drawer"
            disabled={saving}
            onClick={requestClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="sv-scr-drawer-body">
          <fieldset className="sv-scr-drawer-fieldset" disabled={saving}>
            <div className="sv-scr-group">
              <span className="sv-scr-group-title">Command details</span>

              <div className="sv-scr-field">
                <label htmlFor={`${id}-name`}>Name</label>
                <input
                  id={`${id}-name`}
                  required
                  value={draft.name}
                  placeholder="Nightly cleanup"
                  data-error={`${id}-name-err`}
                  onChange={(e) => onChange({ ...draft, name: e.target.value })}
                />
                <div id={`${id}-name-err`} className="sv-scr-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>Enter a descriptive name for this script.</span>
                </div>
              </div>

              <div className="sv-scr-field">
                <div className="sv-scr-field-label-row">
                  <label htmlFor={`${id}-cmd`}>Command</label>
                  <span className="sv-scr-field-hint mono">/bin/sh -c</span>
                </div>
                <textarea
                  id={`${id}-cmd`}
                  className="mono"
                  rows={3}
                  required
                  value={draft.command}
                  placeholder="npm run cleanup"
                  data-error={`${id}-cmd-err`}
                  onChange={(e) => onChange({ ...draft, command: e.target.value })}
                />
                <div id={`${id}-cmd-err`} className="sv-scr-field-error">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>Enter the shell command to execute inside the container.</span>
                </div>
              </div>

              <div className="sv-scr-field">
                <label htmlFor={`${id}-desc`}>Description (optional)</label>
                <input
                  id={`${id}-desc`}
                  value={draft.description}
                  placeholder="Purges expired sessions"
                  onChange={(e) => onChange({ ...draft, description: e.target.value })}
                />
              </div>
            </div>

            <div className="sv-scr-group">
              <div className="sv-scr-group-head">
                <span className="sv-scr-group-title">Trigger &amp; schedule</span>
                <SegmentedControl<"manual" | "cron">
                  ariaLabel="Script trigger mode"
                  value={draft.mode}
                  options={[
                    { value: "manual", label: "Manual only" },
                    { value: "cron", label: "Recurring cron" },
                  ]}
                  onChange={(nextMode) =>
                    onChange({
                      ...draft,
                      mode: nextMode,
                      cronExpression:
                        nextMode === "cron" && !draft.cronExpression.trim()
                          ? "0 3 * * *"
                          : draft.cronExpression,
                      scheduleEnabled: nextMode === "cron" ? true : false,
                    })
                  }
                />
              </div>

              {draft.mode === "manual" ? (
                <p className="sv-scr-field-hint">
                  On-demand command triggered from this tab, the API, or MCP. Switch to Recurring cron to automate runs in UTC.
                </p>
              ) : (
                <>
                  <div className="sv-cron-presets" role="group" aria-label="Cron presets">
                    {CRON_PRESETS.map((preset) => (
                      <button
                        key={preset.expr}
                        type="button"
                        className="sv-cron-preset-btn"
                        aria-pressed={draft.cronExpression.trim() === preset.expr}
                        onClick={() =>
                          onChange({
                            ...draft,
                            cronExpression: preset.expr,
                            scheduleEnabled: true,
                          })
                        }
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="sv-scr-field">
                    <div className="sv-scr-field-label-row">
                      <label htmlFor={`${id}-cron`}>Cron expression (UTC)</label>
                      <span id={`${id}-cron-hint`} className="sv-cron-fields-hint">
                        min · hour · day · month · weekday
                      </span>
                    </div>
                    <input
                      id={`${id}-cron`}
                      className="mono"
                      required
                      value={draft.cronExpression}
                      placeholder="0 3 * * *"
                      aria-describedby={`${id}-cron-hint`}
                      data-error={`${id}-cron-err`}
                      onChange={(e) => onChange({ ...draft, cronExpression: e.target.value })}
                    />
                    <div id={`${id}-cron-err`} className="sv-scr-field-error">
                      <AlertCircle size={13} aria-hidden="true" />
                      <span>Enter a valid 5-field cron expression, for example 0 3 * * *.</span>
                    </div>
                  </div>

                  {cronPreview ? (
                    <div
                      className={`sv-cron-preview-box ${cronPreview.ok ? "" : "is-invalid"}`}
                      role="status"
                    >
                      <div className="sv-cron-preview-head">
                        {cronPreview.ok ? (
                          <CalendarClock size={14} aria-hidden="true" />
                        ) : (
                          <AlertCircle size={14} aria-hidden="true" />
                        )}
                        <span>{cronPreview.text}</span>
                      </div>
                      {cronPreview.ok && cronPreview.nextRuns.length > 0 ? (
                        <div className="sv-cron-next-list">
                          <span>Next runs:</span>
                          {cronPreview.nextRuns.map((run) => (
                            <span key={run.toISOString()} className="sv-cron-next-chip">
                              {formatUtcRun(run)}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </fieldset>

          <FeatureError error={error} />
        </div>

        <div className="sv-scr-drawer-foot">
          {draft.mode === "cron" ? (
            <label className="sv-scr-foot-left">
              <Switch
                aria-label="Enable automatic cron execution"
                checked={draft.scheduleEnabled}
                disabled={saving || !draft.cronExpression.trim()}
                onChange={(e) => onChange({ ...draft, scheduleEnabled: e.target.checked })}
              />
              <span>Schedule active</span>
            </label>
          ) : null}
          <div className="sv-scr-foot-actions">
            <button type="button" className="button button-small" disabled={saving} onClick={requestClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={saving || cronInvalid}
            >
              {saving ? "Saving…" : draft.id ? "Save changes" : "Save script"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

/* --------------------------------------------------------------------------
   Script Output Slide-Over Drawer
   -------------------------------------------------------------------------- */
function ScriptOutputDrawer({
  script,
  result,
  running,
  canRunAgain,
  onRunAgain,
  onClose,
}: {
  script: ProjectScript;
  result: ScriptExecutionResult;
  running: boolean;
  canRunAgain: boolean;
  onRunAgain: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const { dialogRef, requestClose, onCancel, onBackdropClick } = useTopLayerDrawer(onClose, true);

  return (
    <dialog
      ref={dialogRef}
      className="sv-scr-drawer"
      aria-labelledby={`${id}-out-title`}
      onCancel={onCancel}
      onClick={onBackdropClick}
    >
      <div className="sv-scr-drawer-form">
        <div className="sv-scr-drawer-head">
          <div>
            <h3 id={`${id}-out-title`}>{script.name}</h3>
            <p>Container execution result</p>
          </div>
          <button type="button" className="sv-scr-icon-btn" aria-label="Close output" onClick={requestClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="sv-scr-drawer-body">
          <div className="sv-scr-out-meta">
            <span className={`sv-scr-pill ${result.exitCode === 0 ? "is-ok" : "is-fail"}`}>
              Exit {result.exitCode}
            </span>
            <span className="sv-scr-pill">{result.durationMs}ms</span>
            {result.truncated ? (
              <span className="sv-scr-pill is-fail">Truncated at 64 KiB</span>
            ) : null}
          </div>

          <div className="sv-scr-out-cmd">
            <code>$ {script.command}</code>
            <button
              type="button"
              className="sv-scr-icon-btn"
              aria-label="Copy output"
              title={copied ? "Copied" : "Copy output"}
              onClick={() => {
                if (!navigator.clipboard) return;
                void navigator.clipboard.writeText(result.output || "").then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1800);
                });
              }}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            </button>
          </div>

          <pre className="sv-scr-out-pre">{result.output || "(no output)"}</pre>
        </div>

        <div className="sv-scr-drawer-foot">
          <div className="sv-scr-foot-actions">
            {canRunAgain ? (
              <button
                type="button"
                className="button button-small"
                disabled={running}
                onClick={onRunAgain}
              >
                {running ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <RotateCw size={13} aria-hidden="true" />}
                Run again
              </button>
            ) : null}
            <button type="button" className="button button-primary button-small" onClick={requestClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

/* --------------------------------------------------------------------------
   Main ServiceScriptsPanel
   -------------------------------------------------------------------------- */
export function ServiceScriptsPanel({ service, canWrite }: { service: Service; canWrite: boolean }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["service-scripts", service.id],
    queryFn: ({ signal }) =>
      api<{ projectId: string; canWrite: boolean; scripts: ProjectScript[] }>(`/services/${service.id}/scripts`, { signal }),
  });

  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const [filter, setFilter] = useState<ScriptFilter>("all");
  const [runResult, setRunResult] = useState<{ script: ProjectScript; result: ScriptExecutionResult } | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [expandedOutputId, setExpandedOutputId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ["service-scripts", service.id] });
    void client.invalidateQueries({ queryKey: ["project-scripts", service.projectId] });
  };

  const saveScript = useMutation({
    mutationFn: (value: ScriptDraft) => {
      const cronExpr = value.mode === "cron" ? value.cronExpression.trim() || null : null;
      const scheduleEnabled = value.mode === "cron" && value.scheduleEnabled && Boolean(cronExpr);
      const payload = {
        name: value.name.trim(),
        description: value.description.trim(),
        command: value.command,
        serviceId: scheduleEnabled ? (value.serviceId ?? service.id) : value.serviceId,
        cronExpression: cronExpr,
        scheduleEnabled,
      };
      return value.id
        ? api<{ script: ProjectScript }>(`/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(value.id)}`, { method: "PUT", body: payload })
        : api<{ script: ProjectScript }>(`/projects/${encodeURIComponent(service.projectId)}/scripts`, { method: "POST", body: payload });
    },
    onSuccess: () => {
      setDraft(null);
      invalidate();
    },
  });

  const toggleSchedule = useMutation({
    mutationFn: ({ script, enabled }: { script: ProjectScript; enabled: boolean }) =>
      api<{ script: ProjectScript }>(`/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(script.id)}`, {
        method: "PUT",
        body: {
          name: script.name,
          description: script.description,
          command: script.command,
          serviceId: enabled ? (script.serviceId ?? service.id) : script.serviceId,
          cronExpression: script.cronExpression,
          scheduleEnabled: enabled,
        },
      }),
    onSuccess: invalidate,
  });

  const deleteScript = useMutation({
    mutationFn: (scriptId: string) =>
      api(`/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(scriptId)}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });

  const runScript = useMutation({
    mutationFn: (script: ProjectScript) => {
      setRunningId(script.id);
      return api<ScriptExecutionResult>(
        `/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(script.id)}/run`,
        {
          method: "POST",
          body: { serviceId: service.id, timeoutSeconds: 30 },
        },
      ).then((result) => ({ script, result }));
    },
    onSuccess: (data) => {
      setRunResult(data);
      invalidate();
    },
    onSettled: () => setRunningId(null),
  });

  const scripts = query.data?.scripts ?? [];
  const effectiveCanWrite = canWrite && (query.data?.canWrite ?? true);

  const filteredScripts = useMemo(() => {
    if (filter === "manual") return scripts.filter((s) => !s.cronExpression);
    if (filter === "scheduled") return scripts.filter((s) => Boolean(s.cronExpression));
    return scripts;
  }, [scripts, filter]);

  const openNewDraft = (starter?: StarterRecipe) => {
    saveScript.reset();
    setDraft({
      serviceId: service.id,
      name: starter?.name ?? "",
      description: starter?.description ?? "",
      command: starter?.command ?? "",
      mode: starter?.mode ?? "manual",
      cronExpression: starter?.cronExpression ?? "",
      scheduleEnabled: starter?.scheduleEnabled ?? false,
    });
  };

  return (
    <section className="sv-scr-wrap" aria-labelledby="service-scripts-heading">
      <div className="sv-scr-head">
        <div className="sv-scr-head-copy">
          <div className="sv-scr-title-row">
            <h2 id="service-scripts-heading">Scripts &amp; cron jobs</h2>
            <span className="sv-scr-count">{scripts.length}</span>
          </div>
          <p className="sv-scr-subtitle">
            Run one-click maintenance commands or schedule recurring UTC cron jobs inside this container.
          </p>
        </div>

        <div className="sv-scr-head-right">
          {scripts.length > 0 ? (
            <SegmentedControl<ScriptFilter>
              ariaLabel="Filter scripts by trigger"
              value={filter}
              options={[
                { value: "all", label: "All" },
                { value: "manual", label: "Manual" },
                { value: "scheduled", label: "Scheduled" },
              ]}
              onChange={setFilter}
            />
          ) : null}
          {effectiveCanWrite ? (
            <button type="button" className="sv-scr-add-btn" onClick={() => openNewDraft()}>
              <Plus size={14} aria-hidden="true" />
              Add script
            </button>
          ) : null}
        </div>
      </div>

      {service.state !== "running" && scripts.length > 0 ? (
        <div className="sv-scr-stopped-note" role="status">
          <AlertCircle size={14} aria-hidden="true" />
          <span>Start this service to run scripts on demand or execute scheduled cron jobs.</span>
        </div>
      ) : null}

      <FeatureError
        error={query.error || deleteScript.error || runScript.error || toggleSchedule.error || (draft ? null : saveScript.error)}
      />

      {query.isPending ? (
        <FeatureLoading label="Loading service scripts" />
      ) : scripts.length > 0 ? (
        filteredScripts.length > 0 ? (
          <ul className="sv-scr-list" aria-label="Service scripts and scheduled jobs">
            {filteredScripts.map((script) => {
              const hasCron = Boolean(script.cronExpression);
              const cronActive = hasCron && script.scheduleEnabled;
              const isRunning = runningId === script.id;
              const outputOpen = expandedOutputId === script.id;
              const nextRun = (() => {
                if (!cronActive || !script.cronExpression) return null;
                try {
                  return nextCronRuns(script.cronExpression, 1)[0] ?? null;
                } catch {
                  return null;
                }
              })();

              return (
                <li className="sv-scr-item" key={script.id}>
                  <div className="sv-scr-row">
                    <span
                      className={`sv-scr-glyph ${
                        cronActive ? "is-cron-active" : hasCron ? "is-cron-paused" : ""
                      }`}
                      aria-hidden="true"
                    >
                      {hasCron ? <Clock size={15} /> : <Terminal size={15} />}
                    </span>

                    <div className="sv-scr-main">
                      <div className="sv-scr-top-line">
                        <span className="sv-scr-name">{script.name}</span>
                        {cronActive && script.cronExpression ? (
                          <span className="sv-scr-pill is-cron" title={script.cronExpression}>
                            <Clock size={11} aria-hidden="true" />
                            {script.scheduleDescription ?? script.cronExpression}
                          </span>
                        ) : hasCron && script.cronExpression ? (
                          <span className="sv-scr-pill is-paused" title={script.scheduleDescription ?? undefined}>
                            Paused · {script.cronExpression}
                          </span>
                        ) : null}

                        {script.lastRunAt ? (
                          script.lastOutput ? (
                            <button
                              type="button"
                              className={`sv-scr-pill sv-scr-pill-btn ${script.lastExitCode === 0 ? "is-ok" : "is-fail"}`}
                              aria-expanded={outputOpen}
                              title={`Last run ${new Date(script.lastRunAt).toLocaleString()} — click to toggle saved output`}
                              onClick={() => setExpandedOutputId(outputOpen ? null : script.id)}
                            >
                              <span>
                                Exit {script.lastExitCode ?? "?"} · {formatRelativeTime(script.lastRunAt)}
                              </span>
                              {outputOpen ? <ChevronUp size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
                            </button>
                          ) : (
                            <span
                              className={`sv-scr-pill ${script.lastExitCode === 0 ? "is-ok" : "is-fail"}`}
                              title={new Date(script.lastRunAt).toLocaleString()}
                            >
                              Exit {script.lastExitCode ?? "?"} · {formatRelativeTime(script.lastRunAt)}
                            </span>
                          )
                        ) : null}
                      </div>

                      <div className="sv-scr-cmd-row">
                        <code className="sv-scr-cmd" title={script.command}>
                          <span className="sv-scr-cmd-prefix">$</span>
                          <span>{script.command}</span>
                        </code>
                        <button
                          type="button"
                          className="sv-scr-icon-btn"
                          aria-label={`Copy command for ${script.name}`}
                          title={copiedId === script.id ? "Copied" : "Copy command"}
                          onClick={() => {
                            if (!navigator.clipboard) return;
                            void navigator.clipboard.writeText(script.command).then(() => {
                              setCopiedId(script.id);
                              window.setTimeout(() => setCopiedId((curr) => (curr === script.id ? null : curr)), 1600);
                            });
                          }}
                        >
                          {copiedId === script.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                        </button>
                      </div>

                      {script.description || nextRun ? (
                        <div className="sv-scr-meta-line">
                          {script.description ? <span>{script.description}</span> : null}
                          {nextRun ? (
                            <span className="sv-scr-next-run">
                              <CalendarClock size={12} aria-hidden="true" />
                              Next: {formatUtcRun(nextRun)}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {effectiveCanWrite ? (
                      <div className="sv-scr-actions">
                        {hasCron ? (
                          <span className="sv-scr-switch-wrap">
                            <Switch
                              aria-label={`${cronActive ? "Pause" : "Enable"} schedule for ${script.name}`}
                              checked={cronActive}
                              disabled={toggleSchedule.isPending}
                              onChange={(e) => toggleSchedule.mutate({ script, enabled: e.target.checked })}
                            />
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="sv-scr-run-btn"
                          disabled={runScript.isPending || service.state !== "running"}
                          title={service.state !== "running" ? "Start this service before running scripts" : "Run now"}
                          onClick={() => runScript.mutate(script)}
                        >
                          {isRunning ? (
                            <LoaderCircle size={13} className="spin" aria-hidden="true" />
                          ) : (
                            <Play size={12} aria-hidden="true" />
                          )}
                          Run
                        </button>
                        <button
                          type="button"
                          className="sv-scr-icon-btn"
                          aria-label={`Edit ${script.name}`}
                          title="Edit"
                          onClick={() => {
                            saveScript.reset();
                            setDraft({
                              id: script.id,
                              serviceId: script.serviceId,
                              name: script.name,
                              description: script.description,
                              command: script.command,
                              mode: script.cronExpression ? "cron" : "manual",
                              cronExpression: script.cronExpression ?? "",
                              scheduleEnabled: script.scheduleEnabled,
                            });
                          }}
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="sv-scr-icon-btn is-danger"
                          disabled={deleteScript.isPending}
                          aria-label={`Delete ${script.name}`}
                          title="Delete"
                          onClick={() => deleteScript.mutate(script.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {outputOpen && script.lastOutput ? (
                    <div className="sv-scr-inline-output">
                      <div className="sv-scr-inline-output-head">
                        <span>
                          Last output · exit {script.lastExitCode ?? "?"}
                          {script.lastRunAt ? ` · ${new Date(script.lastRunAt).toLocaleString()}` : ""}
                        </span>
                        <button
                          type="button"
                          className="sv-scr-icon-btn"
                          aria-label="Hide last output"
                          onClick={() => setExpandedOutputId(null)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>
                      <pre>{script.lastOutput}</pre>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="sv-scr-empty">
            <div className="sv-scr-empty-head">
              <span className="sv-scr-empty-icon" aria-hidden="true">
                <Terminal size={17} />
              </span>
              <div>
                <strong>No {filter} scripts yet</strong>
                <p>Switch back to All or add a new {filter === "scheduled" ? "cron job" : "manual script"}.</p>
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="sv-scr-empty">
          <div className="sv-scr-empty-head">
            <span className="sv-scr-empty-icon" aria-hidden="true">
              <Terminal size={17} />
            </span>
            <div>
              <strong>No scripts or cron jobs configured yet</strong>
              <p>
                Add repeatable maintenance commands (migrations, cache resets, diagnostics) and optionally automate them on a UTC cron schedule.
              </p>
            </div>
          </div>

          {effectiveCanWrite ? (
            <div>
              <p className="sv-scr-starters-label">Quick starters</p>
              <div className="sv-scr-starter-grid">
                {STARTER_RECIPES.map((recipe) => (
                  <button
                    key={recipe.id}
                    type="button"
                    className="sv-scr-starter-card"
                    onClick={() => openNewDraft(recipe)}
                  >
                    <div className="sv-scr-starter-top">
                      <span className="sv-scr-starter-title">{recipe.name}</span>
                      <span className={`sv-scr-starter-tag ${recipe.mode === "cron" ? "is-cron" : ""}`}>
                        {recipe.tag}
                      </span>
                    </div>
                    <span className="sv-scr-starter-cmd">$ {recipe.command}</span>
                    <span className="sv-scr-starter-desc">{recipe.description}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {draft ? (
        <ScriptEditorDrawer
          draft={draft}
          onChange={setDraft}
          onSubmit={() => saveScript.mutate(draft)}
          onClose={() => setDraft(null)}
          saving={saveScript.isPending}
          error={saveScript.error}
        />
      ) : null}

      {runResult ? (
        <ScriptOutputDrawer
          script={runResult.script}
          result={runResult.result}
          running={runScript.isPending}
          canRunAgain={effectiveCanWrite && service.state === "running"}
          onRunAgain={() => runScript.mutate(runResult.script)}
          onClose={() => setRunResult(null)}
        />
      ) : null}
    </section>
  );
}
