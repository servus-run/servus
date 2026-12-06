import { useId, useMemo } from "react";
import { describeBackupCron, parseBackupCron } from "../shared/backups.js";

export interface CronPresetOption {
  label: string;
  expr: string;
}

export const DEFAULT_CRON_PRESETS: readonly CronPresetOption[] = [
  { label: "Every 15 min", expr: "*/15 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Every 6h", expr: "0 */6 * * *" },
  { label: "Daily 02:00", expr: "0 2 * * *" },
  { label: "Weekly Sun", expr: "0 2 * * 0" },
];

export function nextCronRuns(expression: string, count = 3, from = new Date()): Date[] {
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

export function formatUtcRun(date: Date): string {
  return (
    new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(date) + " UTC"
  );
}

export function formatLocalRun(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function inspectCronSchedule(expression: string): { ok: true; summary: string; runs: Date[] } | { ok: false; error: string } {
  const trimmed = expression.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a 5-field UTC cron expression (for example, 0 2 * * *)." };
  }
  try {
    return {
      ok: true,
      summary: describeBackupCron(trimmed),
      runs: nextCronRuns(trimmed, 3),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid cron expression.",
    };
  }
}

export interface CronScheduleFieldProps {
  id?: string;
  name?: string;
  label?: string;
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  presets?: readonly CronPresetOption[];
  helpText?: string;
}

export function CronScheduleField({
  id: explicitId,
  name = "cron",
  label = "Cron schedule (UTC)",
  value,
  onChange,
  disabled = false,
  presets = DEFAULT_CRON_PRESETS,
  helpText = "Five UTC fields: minute, hour, day, month, weekday.",
}: CronScheduleFieldProps) {
  const fallbackId = useId();
  const id = explicitId ?? `${fallbackId}-cron`;
  const status = useMemo(() => inspectCronSchedule(value), [value]);

  return (
    <div className="sv-cron-field">
      {label ? <label htmlFor={id}>{label}</label> : null}
      {presets.length > 0 ? (
        <div className="sv-cron-presets" role="group" aria-label="Schedule presets">
          {presets.map((preset) => (
            <button
              key={preset.expr}
              type="button"
              className="sv-cron-preset-btn"
              disabled={disabled}
              aria-pressed={value.trim() === preset.expr}
              onClick={() => onChange(preset.expr)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      ) : null}
      <input
        id={id}
        name={name}
        value={value}
        required
        maxLength={128}
        spellCheck={false}
        autoCapitalize="none"
        disabled={disabled}
        aria-invalid={!status.ok}
        aria-describedby={`${id}-help ${id}-preview`}
        placeholder="0 2 * * *"
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-help`} className="feature-helper">
        {helpText}
      </p>
      <div id={`${id}-preview`} className="sv-cron-runs" data-invalid={status.ok ? undefined : "true"} role="status">
        {status.ok ? (
          <>
            <span className="sv-cron-runs-summary">Schedule: {status.summary}</span>
            {status.runs.length > 0 ? (
              <ul className="sv-cron-runs-list">
                {status.runs.map((run, idx) => (
                  <li key={idx}>
                    {formatUtcRun(run)} ({formatLocalRun(run)} local)
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <span>{status.error}</span>
        )}
      </div>
    </div>
  );
}
