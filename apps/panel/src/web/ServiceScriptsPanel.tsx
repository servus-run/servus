import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Pencil, Play, Plus, Terminal, Trash2 } from "lucide-react";
import { describeBackupCron } from "../shared/backups.js";
import type { Service } from "../shared/types.js";
import type { ProjectScript, ScriptExecutionResult } from "../shared/workspace-extras.js";
import { api } from "./api.js";
import { FeatureError, FeatureLoading, FeatureModal } from "./feature-ui.js";

interface ScriptDraft {
  id?: string;
  serviceId: string | null;
  name: string;
  description: string;
  command: string;
  cronExpression: string;
  scheduleEnabled: boolean;
}

function previewCron(expr: string): { ok: boolean; text: string } | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  try {
    return { ok: true, text: describeBackupCron(trimmed) };
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : "Invalid cron expression" };
  }
}

export function ServiceScriptsPanel({ service, canWrite }: { service: Service; canWrite: boolean }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["service-scripts", service.id],
    queryFn: ({ signal }) =>
      api<{ projectId: string; canWrite: boolean; scripts: ProjectScript[] }>(`/services/${service.id}/scripts`, { signal }),
  });

  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const [runResult, setRunResult] = useState<{ script: ProjectScript; result: ScriptExecutionResult } | null>(null);

  const cronPreview = useMemo(() => (draft ? previewCron(draft.cronExpression) : null), [draft]);
  const cronInvalid = Boolean(
    draft &&
      ((draft.cronExpression.trim() && cronPreview && !cronPreview.ok) ||
        (draft.scheduleEnabled && !draft.cronExpression.trim())),
  );

  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ["service-scripts", service.id] });
    void client.invalidateQueries({ queryKey: ["project-scripts", service.projectId] });
  };

  const saveScript = useMutation({
    mutationFn: (value: ScriptDraft) => {
      const scheduleEnabled = value.scheduleEnabled && Boolean(value.cronExpression.trim());
      const payload = {
        name: value.name,
        description: value.description,
        command: value.command,
        serviceId: scheduleEnabled ? (value.serviceId ?? service.id) : value.serviceId,
        cronExpression: value.cronExpression.trim() || null,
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

  const deleteScript = useMutation({
    mutationFn: (scriptId: string) =>
      api(`/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(scriptId)}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });

  const runScript = useMutation({
    mutationFn: (script: ProjectScript) =>
      api<ScriptExecutionResult>(`/projects/${encodeURIComponent(service.projectId)}/scripts/${encodeURIComponent(script.id)}/run`, {
        method: "POST",
        body: { serviceId: service.id, timeoutSeconds: 30 },
      }).then((result) => ({ script, result })),
    onSuccess: (data) => {
      setRunResult(data);
      invalidate();
    },
  });

  const scripts = query.data?.scripts ?? [];
  const effectiveCanWrite = canWrite && (query.data?.canWrite ?? true);

  return (
    <section className="surface details-card" aria-labelledby="service-scripts-heading">
      <div className="settings-card-header">
        <div className="settings-card-intro">
          <div className="card-heading">
            <Terminal size={18} aria-hidden="true" />
            <h2 id="service-scripts-heading">Scripts &amp; cron jobs</h2>
          </div>
          <p>
            Run one-click maintenance commands or schedule recurring cron jobs inside this running container (UTC).
          </p>
        </div>
        {effectiveCanWrite ? (
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => {
              saveScript.reset();
              setDraft({
                serviceId: service.id,
                name: "",
                description: "",
                command: "",
                cronExpression: "",
                scheduleEnabled: false,
              });
            }}
          >
            <Plus size={15} aria-hidden="true" />
            Add script or cron job
          </button>
        ) : null}
      </div>

      <FeatureError error={query.error || deleteScript.error || runScript.error || (draft ? null : saveScript.error)} />

      {query.isPending ? (
        <FeatureLoading label="Loading service scripts" />
      ) : scripts.length ? (
        <ul className="settings-list" aria-label="Service scripts and scheduled jobs">
          {scripts.map((script) => (
            <li className="settings-list-item" key={script.id}>
              <div className="settings-list-copy">
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>{script.name}</strong>
                  {script.scheduleEnabled && script.cronExpression ? (
                    <span className="badge status-running" title={script.scheduleDescription ?? script.cronExpression}>
                      <Clock size={11} aria-hidden="true" style={{ marginRight: 4 }} />
                      {script.scheduleDescription ?? script.cronExpression}
                    </span>
                  ) : script.cronExpression ? (
                    <span className="badge status-stopped">Schedule paused ({script.cronExpression})</span>
                  ) : null}
                  {script.lastRunAt ? (
                    <span className={`badge ${script.lastExitCode === 0 ? "status-running" : "status-failed"}`}>
                      Last exit {script.lastExitCode ?? "?"} · {new Date(script.lastRunAt).toLocaleString()}
                    </span>
                  ) : null}
                </div>
                <span className="mono">{script.command}</span>
                {script.description ? <small>{script.description}</small> : null}
                {script.lastOutput ? (
                  <small className="mono" style={{ opacity: 0.85, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {script.lastOutput.slice(0, 220)}{script.lastOutput.length > 220 ? "…" : ""}
                  </small>
                ) : null}
              </div>
              {effectiveCanWrite ? (
                <div className="settings-list-actions">
                  <button
                    type="button"
                    className="button button-primary button-small"
                    disabled={runScript.isPending || service.state !== "running"}
                    title={service.state !== "running" ? "Start this service before running scripts" : "Run now"}
                    onClick={() => runScript.mutate(script)}
                  >
                    <Play size={14} aria-hidden="true" />
                    Run
                  </button>
                  <button
                    type="button"
                    className="button button-small"
                    aria-label={`Edit ${script.name}`}
                    onClick={() => {
                      saveScript.reset();
                      setDraft({
                        id: script.id,
                        serviceId: script.serviceId,
                        name: script.name,
                        description: script.description,
                        command: script.command,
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
                    onClick={() => deleteScript.mutate(script.id)}
                    aria-label={`Delete ${script.name}`}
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
          <Terminal size={18} aria-hidden="true" />
          <div>
            <strong>No scripts or cron jobs configured yet</strong>
            <p>Add repeatable commands (database migrations, cache warmups, periodic cleanup) and optionally schedule them with a cron expression.</p>
          </div>
        </div>
      )}

      {draft ? (
        <FeatureModal
          title={draft.id ? "Edit script & schedule" : "New script or cron job"}
          description="Commands run inside this service container via /bin/sh -c (30s timeout). Schedules evaluate in UTC."
          dismissible={!saveScript.isPending}
          onClose={() => setDraft(null)}
        >
          <form
            className="settings-modal-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (cronInvalid) return;
              saveScript.mutate(draft);
            }}
          >
            <fieldset className="settings-form-fields" disabled={saveScript.isPending}>
              <label>
                Name
                <input
                  required
                  value={draft.name}
                  placeholder="Nightly cleanup"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Command
                <textarea
                  className="mono"
                  rows={3}
                  required
                  value={draft.command}
                  placeholder="npm run cleanup"
                  onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                />
              </label>
              <label>
                Description (optional)
                <input
                  value={draft.description}
                  placeholder="Purges expired sessions"
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </label>
              <label>
                Cron schedule (UTC, optional — 5 fields)
                <input
                  className="mono"
                  value={draft.cronExpression}
                  placeholder="0 3 * * *"
                  onChange={(e) => setDraft({ ...draft, cronExpression: e.target.value })}
                />
              </label>
              {cronPreview ? (
                <div className={`sv-cron-preview ${cronPreview.ok ? "" : "sv-cron-invalid"}`} role="status">
                  <Clock size={14} aria-hidden="true" />
                  <span>{cronPreview.text}</span>
                </div>
              ) : null}
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={draft.scheduleEnabled}
                  disabled={!draft.cronExpression.trim()}
                  onChange={(e) => setDraft({ ...draft, scheduleEnabled: e.target.checked })}
                />
                Enable automatic cron execution while service is running
              </label>
            </fieldset>
            <FeatureError error={saveScript.error} />
            <div className="settings-modal-actions">
              <button type="button" className="button" onClick={() => setDraft(null)}>Cancel</button>
              <button type="submit" className="button button-primary" disabled={saveScript.isPending || cronInvalid}>
                {saveScript.isPending ? "Saving…" : "Save script"}
              </button>
            </div>
          </form>
        </FeatureModal>
      ) : null}

      {runResult ? (
        <FeatureModal
          title={`Script output: ${runResult.script.name}`}
          description={`Exit code ${runResult.result.exitCode} in ${runResult.result.durationMs}ms${runResult.result.truncated ? " (output truncated at 64 KiB)" : ""}.`}
          dismissible
          onClose={() => setRunResult(null)}
        >
          <div style={{ padding: "16px 24px 0" }}>
            <div className="servus-terminal-box">
              <div className="servus-terminal-head">
                <span className="mono">{runResult.script.command}</span>
                <span className="mono">exit {runResult.result.exitCode}</span>
              </div>
              <pre className="servus-terminal-pre">{runResult.result.output || "(no output)"}</pre>
            </div>
          </div>
          <div className="settings-modal-actions" style={{ padding: "16px 24px" }}>
            <button type="button" className="button button-primary" onClick={() => setRunResult(null)}>Close</button>
          </div>
        </FeatureModal>
      ) : null}
    </section>
  );
}
