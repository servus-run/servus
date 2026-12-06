import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Cpu, HardDrive, MemoryStick, RefreshCw, Server } from "lucide-react";
import type { HostMetrics } from "../shared/types.js";
import { api } from "./api.js";
import { useI18n } from "./i18n.js";

export const MAX_TELEMETRY_SAMPLES = 20;

const BINARY_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

export type Severity = "ok" | "warn" | "crit";

export interface TelemetrySample {
  sampledAt: string;
  loadPct: number;
  memPct: number;
  diskPct: number;
}

export interface SparklineGeometry {
  linePath: string;
  areaPath: string;
  min: number;
  max: number;
  delta: number;
}

function resolveBinaryUnit(bytes: number): { value: number; unitIndex: number } {
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BINARY_UNITS.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return { value, unitIndex };
}

function formatScaledNumber(value: number, unitIndex: number): string {
  if (unitIndex === 0) return `${Math.round(value)}`;
  if (value >= 100) return `${Math.round(value)}`;
  return value.toFixed(1).replace(/\.0$/, "");
}

export function formatBinaryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const { value, unitIndex } = resolveBinaryUnit(bytes);
  return `${formatScaledNumber(value, unitIndex)} ${BINARY_UNITS[unitIndex]}`;
}

export function formatBinaryPair(usedBytes: number, totalBytes: number): string {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return `${formatBinaryBytes(usedBytes)} / 0 B`;
  }
  if (!Number.isFinite(usedBytes) || usedBytes <= 0) {
    return `0 B / ${formatBinaryBytes(totalBytes)}`;
  }
  const used = resolveBinaryUnit(usedBytes);
  const total = resolveBinaryUnit(totalBytes);
  if (used.unitIndex === total.unitIndex) {
    return `${formatScaledNumber(used.value, used.unitIndex)} / ${formatScaledNumber(total.value, total.unitIndex)} ${BINARY_UNITS[total.unitIndex]}`;
  }
  return `${formatBinaryBytes(usedBytes)} / ${formatBinaryBytes(totalBytes)}`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function getSeverity(pct: number, warnAt: number, critAt: number): Severity {
  if (pct >= critAt) return "crit";
  if (pct >= warnAt) return "warn";
  return "ok";
}

export function computeLoadSummary(
  loadAverage1m: number,
  cpuCount: number,
): {
  cpuCount: number;
  loadRatioPct: number;
  highLoad: boolean;
  severity: Severity;
} {
  const safeCores = Math.max(1, Number.isFinite(cpuCount) && cpuCount > 0 ? Math.round(cpuCount) : 1);
  const safeLoad = Number.isFinite(loadAverage1m) && loadAverage1m >= 0 ? loadAverage1m : 0;
  const loadRatioPct = Math.round((safeLoad / safeCores) * 100);
  const highLoad = safeLoad >= safeCores;
  const severity: Severity = highLoad ? "crit" : loadRatioPct >= 75 ? "warn" : "ok";
  return { cpuCount: safeCores, loadRatioPct, highLoad, severity };
}

export function appendTelemetrySample(
  history: readonly TelemetrySample[],
  next: TelemetrySample,
  maxSamples = MAX_TELEMETRY_SAMPLES,
): TelemetrySample[] {
  const limit = Math.max(1, maxSamples);
  if (history.length > 0 && history[history.length - 1]!.sampledAt === next.sampledAt) {
    return [...history.slice(0, -1), next].slice(-limit);
  }
  return [...history, next].slice(-limit);
}

export function buildSparklinePath(
  values: readonly number[],
  width = 80,
  height = 20,
  padding = 2,
): SparklineGeometry {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) {
    return { linePath: "", areaPath: "", min: 0, max: 0, delta: 0 };
  }
  const roundCoord = (n: number) => Number(n.toFixed(1));
  const midY = roundCoord(height / 2);
  if (clean.length === 1) {
    const val = clean[0]!;
    const linePath = `M0,${midY} L${roundCoord(width)},${midY}`;
    return {
      linePath,
      areaPath: `${linePath} L${roundCoord(width)},${roundCoord(height)} L0,${roundCoord(height)} Z`,
      min: val,
      max: val,
      delta: 0,
    };
  }
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const delta = clean[clean.length - 1]! - clean[0]!;
  if (max === min) {
    const linePath = `M0,${midY} L${roundCoord(width)},${midY}`;
    return {
      linePath,
      areaPath: `${linePath} L${roundCoord(width)},${roundCoord(height)} L0,${roundCoord(height)} Z`,
      min,
      max,
      delta: 0,
    };
  }
  const usableHeight = Math.max(1, height - padding * 2);
  const coords = clean.map((val, index) => {
    const x = roundCoord((index / (clean.length - 1)) * width);
    const ratio = (val - min) / (max - min);
    const y = roundCoord(height - padding - ratio * usableHeight);
    return { x, y };
  });
  const linePath = coords
    .map((pt, index) => `${index === 0 ? "M" : "L"}${pt.x},${pt.y}`)
    .join(" ");
  const lastX = coords[coords.length - 1]!.x;
  const firstX = coords[0]!.x;
  const areaPath = `${linePath} L${lastX},${roundCoord(height)} L${firstX},${roundCoord(height)} Z`;
  return { linePath, areaPath, min, max, delta };
}

export function formatSparklineDelta(values: readonly number[], unit = "%"): string {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return "baseline";
  const rounded = Math.round(clean[clean.length - 1]! - clean[0]!);
  if (rounded > 0) return `+${rounded}${unit}`;
  return `${rounded}${unit}`;
}

function TelemetrySparkline({
  values,
  severity,
  label,
}: {
  values: readonly number[];
  severity: Severity;
  label: string;
}) {
  const geometry = buildSparklinePath(values, 80, 20, 2);
  const deltaText = formatSparklineDelta(values, "%");
  return (
    <div className="sv-telemetry-trend">
      <svg
        className={`sv-telemetry-sparkline is-${severity}`}
        viewBox="0 0 80 20"
        width={80}
        height={20}
        aria-hidden="true"
      >
        {geometry.areaPath ? <path className="sv-telemetry-spark-area" d={geometry.areaPath} /> : null}
        {geometry.linePath ? <path className="sv-telemetry-spark-line" d={geometry.linePath} /> : null}
      </svg>
      <span
        className="sv-telemetry-delta"
        title={`${label}: ${deltaText} (${values.length} ${values.length === 1 ? "sample" : "samples"})`}
      >
        {deltaText}
      </span>
    </div>
  );
}

export function HostSparklines() {
  const { t } = useI18n();
  const [samples, setSamples] = useState<TelemetrySample[]>([]);
  const query = useQuery({
    queryKey: ["host-metrics"],
    queryFn: ({ signal }) => api<HostMetrics>("/host/metrics", { signal }),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  const data = query.data;
  const validData =
    data && typeof data.memoryTotalBytes === "number" && typeof data.diskTotalBytes === "number"
      ? data
      : null;

  useEffect(() => {
    if (!validData) return;
    const { loadRatioPct } = computeLoadSummary(validData.loadAverage1m, validData.cpuCount);
    const memPct =
      validData.memoryTotalBytes > 0
        ? Math.round((validData.memoryUsedBytes / validData.memoryTotalBytes) * 100)
        : 0;
    const diskPct =
      validData.diskTotalBytes > 0
        ? Math.round((validData.diskUsedBytes / validData.diskTotalBytes) * 100)
        : 0;
    const sampledAt = validData.sampledAt || `${validData.uptimeSeconds}:${loadRatioPct}:${memPct}:${diskPct}`;
    setSamples((prev) =>
      appendTelemetrySample(prev, {
        sampledAt,
        loadPct: loadRatioPct,
        memPct,
        diskPct,
      }),
    );
  }, [validData]);

  if (query.isPending && !validData) {
    return (
      <section
        className="sv-telemetry-strip"
        aria-label={t("telemetry.serverTelemetry", "Server telemetry")}
        aria-busy="true"
      >
        <div
          className="sv-telemetry-grid sv-telemetry-skeleton"
          role="status"
          aria-label={t("telemetry.loading", "Loading server telemetry")}
        >
          <span className="sr-only">{t("telemetry.loading", "Loading server telemetry")}</span>
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="sv-telemetry-card" aria-hidden="true">
              <div className="sv-telemetry-head">
                <span className="skeleton-block sv-telemetry-skel-label" />
                <span className="skeleton-block sv-telemetry-skel-value" />
              </div>
              <div className="sv-telemetry-foot">
                <span className="skeleton-block sv-telemetry-skel-bar" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (!validData) {
    return (
      <section className="sv-telemetry-strip" aria-label={t("telemetry.serverTelemetry", "Server telemetry")}>
        <div className="sv-telemetry-error" role="status">
          <div className="sv-telemetry-error-copy">
            <CircleAlert size={15} aria-hidden="true" />
            <span>{t("telemetry.unavailable", "Host telemetry unavailable.")}</span>
          </div>
          <button
            type="button"
            className="button button-small"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>{t("telemetry.retry", "Retry")}</span>
          </button>
        </div>
      </section>
    );
  }

  const { cpuCount, loadRatioPct, highLoad, severity: loadLevel } = computeLoadSummary(
    validData.loadAverage1m,
    validData.cpuCount,
  );
  const memPct =
    validData.memoryTotalBytes > 0
      ? Math.round((validData.memoryUsedBytes / validData.memoryTotalBytes) * 100)
      : 0;
  const diskPct =
    validData.diskTotalBytes > 0
      ? Math.round((validData.diskUsedBytes / validData.diskTotalBytes) * 100)
      : 0;

  const memLevel = getSeverity(memPct, 80, 92);
  const diskLevel = getSeverity(diskPct, 80, 90);

  const loadSeries = samples.length ? samples.map((s) => s.loadPct) : [loadRatioPct];
  const memSeries = samples.length ? samples.map((s) => s.memPct) : [memPct];
  const diskSeries = samples.length ? samples.map((s) => s.diskPct) : [diskPct];

  return (
    <section className="sv-telemetry-strip" aria-label={t("telemetry.serverTelemetry", "Server telemetry")}>
      <div className="sv-telemetry-grid">
        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <Cpu size={13} aria-hidden="true" />
              {t("telemetry.loadAvg", "Load Avg")}
            </span>
            <strong className={`sv-telemetry-value is-${loadLevel}`}>
              {validData.loadAverage1m.toFixed(2)}
            </strong>
          </div>
          <TelemetrySparkline
            values={loadSeries}
            severity={loadLevel}
            label={t("telemetry.loadTrend", "Load trend")}
          />
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label={t("telemetry.loadCapacity", "Load capacity")}
              aria-valuenow={loadRatioPct}
              aria-valuemin={0}
              aria-valuemax={Math.max(100, loadRatioPct)}
            >
              <span
                className={`sv-telemetry-fill is-${loadLevel}`}
                style={{ width: `${Math.min(100, Math.max(loadRatioPct, 2))}%` }}
              />
            </div>
            <span className="sv-telemetry-sub">
              {loadRatioPct}% capacity · {cpuCount}{" "}
              {cpuCount === 1 ? t("telemetry.core", "core") : t("telemetry.cores", "cores")}
            </span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <MemoryStick size={13} aria-hidden="true" />
              {t("telemetry.memory", "Memory")}
            </span>
            <strong className={`sv-telemetry-value is-${memLevel}`}>{memPct}%</strong>
          </div>
          <TelemetrySparkline
            values={memSeries}
            severity={memLevel}
            label={t("telemetry.memoryTrend", "Memory trend")}
          />
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label={t("telemetry.memoryUsage", "Memory usage")}
              aria-valuenow={memPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className={`sv-telemetry-fill is-${memLevel}`}
                style={{ width: `${Math.min(100, Math.max(memPct, 2))}%` }}
              />
            </div>
            <span className="sv-telemetry-sub">
              {formatBinaryPair(validData.memoryUsedBytes, validData.memoryTotalBytes)}
            </span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <HardDrive size={13} aria-hidden="true" />
              {t("telemetry.disk", "Disk")}
            </span>
            <strong className={`sv-telemetry-value is-${diskLevel}`}>{diskPct}%</strong>
          </div>
          <TelemetrySparkline
            values={diskSeries}
            severity={diskLevel}
            label={t("telemetry.diskTrend", "Disk trend")}
          />
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label={t("telemetry.diskUsage", "Disk usage")}
              aria-valuenow={diskPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className={`sv-telemetry-fill is-${diskLevel}`}
                style={{ width: `${Math.min(100, Math.max(diskPct, 2))}%` }}
              />
            </div>
            <span className="sv-telemetry-sub">
              {formatBinaryPair(validData.diskUsedBytes, validData.diskTotalBytes)}
            </span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <Server size={13} aria-hidden="true" />
              {t("telemetry.uptime", "Uptime")}
            </span>
            <strong className="sv-telemetry-value">{formatUptime(validData.uptimeSeconds)}</strong>
          </div>
          <div className="sv-telemetry-trend">
            <span className="sv-telemetry-delta">
              5m {validData.loadAverage5m.toFixed(2)} · 15m {validData.loadAverage15m.toFixed(2)}
            </span>
          </div>
          <div className="sv-telemetry-foot">
            <span className={`sv-telemetry-status ${highLoad ? "is-warn" : "is-ok"}`}>
              <span className="sv-telemetry-dot" aria-hidden="true" />
              {highLoad ? t("telemetry.highLoad", "High load") : t("telemetry.online", "Online")}
            </span>
            <span className="sv-telemetry-sub sv-telemetry-sub-right">
              {cpuCount} {cpuCount === 1 ? t("telemetry.core", "core") : t("telemetry.cores", "cores")}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
