import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import type {
  MetricsWindow,
  Service,
  ServiceMetricPoint,
  ServiceMetricsHistory,
} from "../shared/types.js";
import { api } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import "./ServiceMetricsHistory.css";

type TimeZoneMode = "utc" | "local";

const WINDOWS: { id: MetricsWindow; label: string }[] = [
  { id: "1h", label: "1h" },
  { id: "6h", label: "6h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
];

export function formatMetricTimestamp(
  iso: string,
  mode: TimeZoneMode,
  includeDate = false,
): string {
  const date = new Date(iso);
  if (mode === "local") {
    const hhmm = date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    if (!includeDate) return hhmm;
    const mmdd = date.toLocaleDateString([], { month: "short", day: "numeric" });
    return `${mmdd} ${hhmm}`;
  }
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  if (!includeDate) return `${hh}:${mm} UTC`;
  const mon = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${mon}-${day} ${hh}:${mm} UTC`;
}

export function formatMetricBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

interface SecondarySeries {
  label: string;
  stroke: string;
  valueOf: (sample: ServiceMetricPoint) => number | null;
}

function buildSegments(
  samples: ServiceMetricPoint[],
  valueOf: (sample: ServiceMetricPoint) => number | null,
  xFor: (index: number) => number,
  yFor: (value: number) => number,
  recordMarkers: boolean,
) {
  const segments: string[] = [];
  let current: string[] = [];
  const gapXs: number[] = [];
  const generationXs: number[] = [];
  let lastGeneration: string | null = null;

  samples.forEach((sample, index) => {
    const x = xFor(index);
    const val = sample.status === "ok" ? valueOf(sample) : null;
    if (sample.status === "gap" || val === null || !Number.isFinite(val)) {
      if (current.length) {
        segments.push(current.join(" "));
        current = [];
      }
      if (recordMarkers && sample.status === "gap") {
        gapXs.push(x);
      }
      return;
    }
    if (recordMarkers) {
      if (lastGeneration && sample.generation && sample.generation !== lastGeneration) {
        generationXs.push(x);
      }
      if (sample.generation) lastGeneration = sample.generation;
    }
    current.push(`${x.toFixed(1)},${yFor(val).toFixed(1)}`);
  });
  if (current.length) segments.push(current.join(" "));

  return { segments, gapXs, generationXs };
}

function MetricChart({
  title,
  unit,
  samples,
  valueOf,
  formatValue,
  stroke,
  minMax,
  limitValue,
  limitLabel,
  primaryLabel,
  series2,
  timeZone,
  includeDateOnAxis,
}: {
  title: string;
  unit: string;
  samples: ServiceMetricPoint[];
  valueOf: (sample: ServiceMetricPoint) => number | null;
  formatValue: (value: number) => string;
  stroke: string;
  minMax?: number;
  limitValue?: number;
  limitLabel?: string;
  primaryLabel?: string;
  series2?: SecondarySeries;
  timeZone: TimeZoneMode;
  includeDateOnAxis: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const width = 260;
  const height = 84;
  const padX = 4;
  const padY = 8;

  const primaryValues = samples
    .filter((sample) => sample.status === "ok")
    .map(valueOf)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const secondaryValues = series2
    ? samples
        .filter((sample) => sample.status === "ok")
        .map(series2.valueOf)
        .filter((value): value is number => value !== null && Number.isFinite(value))
    : [];

  const allValues = [...primaryValues, ...secondaryValues];
  const peak = allValues.length ? Math.max(...allValues) : 0;
  const latest = primaryValues.length ? primaryValues[primaryValues.length - 1]! : null;
  const latest2 = secondaryValues.length ? secondaryValues[secondaryValues.length - 1]! : null;

  const validLimit = limitValue !== undefined && Number.isFinite(limitValue) && limitValue > 0 ? limitValue : undefined;
  const scaleMax = Math.max(minMax ?? 1, peak * 1.15, validLimit ? validLimit * 1.08 : 0);

  const count = samples.length;
  const xFor = (index: number) =>
    count <= 1 ? width / 2 : padX + (index / (count - 1)) * (width - padX * 2);
  const yFor = (value: number) =>
    height - padY - (Math.min(value, scaleMax) / scaleMax) * (height - padY * 2);

  const primaryPlot = buildSegments(samples, valueOf, xFor, yFor, true);
  const secondaryPlot = series2
    ? buildSegments(samples, series2.valueOf, xFor, yFor, false)
    : null;

  const limitY = validLimit !== undefined ? yFor(validLimit) : null;

  const clampedHover =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < samples.length ? hoverIndex : null;
  const hoveredSample = clampedHover !== null ? samples[clampedHover]! : null;
  const hoveredPrimary =
    hoveredSample && hoveredSample.status === "ok" ? valueOf(hoveredSample) : null;
  const hoveredSecondary =
    hoveredSample && hoveredSample.status === "ok" && series2
      ? series2.valueOf(hoveredSample)
      : null;
  const hoveredX = clampedHover !== null ? xFor(clampedHover) : null;

  function handlePointerMove(clientX: number) {
    const svg = svgRef.current;
    if (!svg || count === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * width;
    if (count === 1) {
      setHoverIndex(0);
      return;
    }
    const usableWidth = width - padX * 2;
    const ratio = Math.max(0, Math.min(1, (svgX - padX) / usableWidth));
    setHoverIndex(Math.round(ratio * (count - 1)));
  }

  return (
    <div className="metrics-chart-card">
      <div className="metrics-chart-top">
        <span className="metrics-chart-title">
          {title} {unit ? `(${unit})` : ""}
        </span>
        <span className="metrics-chart-stat">
          {series2 && primaryLabel ? (
            <>
              <span className="metrics-legend-dot" style={{ background: stroke }} />
              {primaryLabel} {latest !== null ? formatValue(latest) : "--"}
              {" / "}
              <span className="metrics-legend-dot" style={{ background: series2.stroke }} />
              {series2.label} {latest2 !== null ? formatValue(latest2) : "--"}
            </>
          ) : latest !== null ? (
            formatValue(latest)
          ) : (
            "Unavailable"
          )}
        </span>
      </div>

      <div className="metrics-chart-plot">
        {hoveredSample ? (
          <div className="metrics-chart-tooltip" role="status">
            <span className="metrics-chart-tooltip-time">
              {formatMetricTimestamp(hoveredSample.sampledAt, timeZone, true)}
            </span>
            <strong className="metrics-chart-tooltip-val">
              {hoveredSample.status === "gap" ? (
                "Unavailable (gap)"
              ) : series2 && primaryLabel ? (
                <>
                  {primaryLabel}: {hoveredPrimary !== null ? formatValue(hoveredPrimary) : "--"}
                  {" | "}
                  {series2.label}: {hoveredSecondary !== null ? formatValue(hoveredSecondary) : "--"}
                </>
              ) : hoveredPrimary !== null ? (
                formatValue(hoveredPrimary)
              ) : (
                "Unavailable"
              )}
            </strong>
          </div>
        ) : null}

        <svg
          ref={svgRef}
          className="metrics-chart-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title} history${unit ? ` in ${unit}` : ""}. Latest: ${latest !== null ? formatValue(latest) : "unavailable"}. Peak: ${allValues.length ? formatValue(peak) : "unavailable"}.`}
          onMouseMove={(e) => handlePointerMove(e.clientX)}
          onMouseLeave={() => setHoverIndex(null)}
          onTouchStart={(e) => {
            const touch = e.touches[0];
            if (touch) handlePointerMove(touch.clientX);
          }}
          onTouchMove={(e) => {
            const touch = e.touches[0];
            if (touch) handlePointerMove(touch.clientX);
          }}
          onTouchEnd={() => setHoverIndex(null)}
        >
          <title>{unit ? `${title} (${unit})` : title}</title>
          <line
            x1={padX}
            y1={height - padY}
            x2={width - padX}
            y2={height - padY}
            stroke="var(--sv-border-strong)"
            strokeWidth="1"
          />
          <line
            x1={padX}
            y1={padY}
            x2={width - padX}
            y2={padY}
            stroke="var(--sv-border)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          {limitY !== null ? (
            <line
              data-limit="true"
              x1={padX}
              y1={limitY}
              x2={width - padX}
              y2={limitY}
              stroke="#e3b341"
              strokeWidth="1.25"
              strokeDasharray="4 3"
            />
          ) : null}
          {primaryPlot.generationXs.map((x, index) => (
            <line
              key={`gen-${index}`}
              x1={x}
              y1={padY}
              x2={x}
              y2={height - padY}
              stroke="var(--sv-primary)"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          ))}
          {primaryPlot.gapXs.map((x, index) => (
            <line
              key={`gap-${index}`}
              data-gap="true"
              x1={x}
              y1={padY}
              x2={x}
              y2={height - padY}
              stroke="#ffa439"
              strokeWidth="2"
              strokeDasharray="3 2"
            />
          ))}
          {secondaryPlot?.segments.map((points, index) =>
            points.includes(" ") ? (
              <polyline
                key={`s2-${index}`}
                fill="none"
                stroke={series2!.stroke}
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={points}
              />
            ) : (
              <circle
                key={`s2-pt-${index}`}
                cx={Number(points.split(",")[0])}
                cy={Number(points.split(",")[1])}
                r="2.75"
                fill={series2!.stroke}
              />
            ),
          )}
          {primaryPlot.segments.map((points, index) =>
            points.includes(" ") ? (
              <polyline
                key={`seg-${index}`}
                fill="none"
                stroke={stroke}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={points}
              />
            ) : (
              <circle
                key={`pt-${index}`}
                cx={Number(points.split(",")[0])}
                cy={Number(points.split(",")[1])}
                r="3"
                fill={stroke}
              />
            ),
          )}
          {hoveredX !== null ? (
            <line
              data-crosshair="true"
              x1={hoveredX}
              y1={padY}
              x2={hoveredX}
              y2={height - padY}
              stroke="var(--sv-ink-2, var(--sv-border-strong))"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          ) : null}
          {hoveredX !== null && hoveredPrimary !== null && Number.isFinite(hoveredPrimary) ? (
            <circle
              cx={hoveredX}
              cy={yFor(hoveredPrimary)}
              r="3.5"
              fill={stroke}
              stroke="var(--sv-card-bg)"
              strokeWidth="1.5"
            />
          ) : null}
          {hoveredX !== null && series2 && hoveredSecondary !== null && Number.isFinite(hoveredSecondary) ? (
            <circle
              cx={hoveredX}
              cy={yFor(hoveredSecondary)}
              r="3.5"
              fill={series2.stroke}
              stroke="var(--sv-card-bg)"
              strokeWidth="1.5"
            />
          ) : null}
        </svg>
      </div>

      <div className="metrics-chart-axis">
        <span>{samples.length ? formatMetricTimestamp(samples[0]!.sampledAt, timeZone, includeDateOnAxis) : "--"}</span>
        <span>
          Peak {allValues.length ? formatValue(peak) : "--"}
          {validLimit !== undefined ? ` - ${limitLabel ?? `Limit ${formatValue(validLimit)}`}` : ""}
        </span>
        <span>
          {samples.length ? formatMetricTimestamp(samples[samples.length - 1]!.sampledAt, timeZone, includeDateOnAxis) : "--"}
        </span>
      </div>
    </div>
  );
}

export function ServiceMetricsHistoryPanel({ service }: { service: Service }) {
  const [window, setWindow] = useState<MetricsWindow>("1h");
  const [timeZone, setTimeZone] = useState<TimeZoneMode>("utc");

  const history = useQuery({
    queryKey: ["service-metrics-history", service.id, window],
    queryFn: () =>
      api<ServiceMetricsHistory>(
        `/services/${service.id}/metrics/history?window=${window}`,
      ),
    refetchInterval: 30_000,
  });

  const samples = history.data?.samples ?? [];
  const gapCount = samples.filter((sample) => sample.status === "gap").length;
  const generations = new Set(
    samples
      .filter((sample) => sample.status === "ok" && sample.generation)
      .map((sample) => sample.generation!),
  );

  const hasNetworkIo = samples.some(
    (sample) =>
      sample.status === "ok" &&
      ((sample.networkRxBytes !== undefined && sample.networkRxBytes !== null) ||
        (sample.networkTxBytes !== undefined && sample.networkTxBytes !== null)),
  );
  const hasBlockIo = samples.some(
    (sample) =>
      sample.status === "ok" &&
      ((sample.blockReadBytes !== undefined && sample.blockReadBytes !== null) ||
        (sample.blockWriteBytes !== undefined && sample.blockWriteBytes !== null)),
  );

  const replicaScale = Math.max(1, service.replicas || 1);
  const cpuLimitPercent =
    service.resources?.cpu !== undefined && Number.isFinite(service.resources.cpu) && service.resources.cpu > 0
      ? service.resources.cpu * 100 * replicaScale
      : undefined;
  const memoryLimitMb =
    service.resources?.memoryMb !== undefined &&
    Number.isFinite(service.resources.memoryMb) &&
    service.resources.memoryMb > 0
      ? service.resources.memoryMb * replicaScale
      : undefined;

  const includeDateOnAxis = window === "7d";

  return (
    <div className="metrics-history" role="region" aria-label="Historical metrics">
      <div className="metrics-history-header">
        <div className="card-heading metrics-history-heading">
          <Activity size={18} aria-hidden="true" />
          <h2>Usage history ({window})</h2>
        </div>

        <div className="metrics-history-controls">
          <div
            className="metrics-window-group"
            role="group"
            aria-label="Timestamp timezone"
          >
            <button
              type="button"
              aria-pressed={timeZone === "utc"}
              onClick={() => setTimeZone("utc")}
            >
              UTC
            </button>
            <button
              type="button"
              aria-pressed={timeZone === "local"}
              onClick={() => setTimeZone("local")}
            >
              Local
            </button>
          </div>

          <div
            className="metrics-window-group"
            role="group"
            aria-label="Metrics history range"
          >
            {WINDOWS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={window === option.id}
                onClick={() => setWindow(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <FeatureError error={history.error} />
      {history.isPending ? (
        <p className="feature-empty-copy">Loading historical samples...</p>
      ) : samples.length === 0 ? (
        <p className="feature-empty-copy">
          Samples are collected every minute while this service is running (up to 7 days retained).
        </p>
      ) : (
        <>
          <div className="metrics-history-notes">
            <span>
              {samples.length} {samples.length === 1 ? "sample" : "samples"} (every{" "}
              {history.data?.intervalSeconds ?? 60}s)
            </span>
            {gapCount > 0 ? (
              <span className="metrics-history-gap-note">
                {gapCount} unavailable {gapCount === 1 ? "interval" : "intervals"} (gap)
              </span>
            ) : null}
            {generations.size > 1 ? (
              <span>Container generation changed ({generations.size} generations)</span>
            ) : null}
            {history.data?.truncated && history.data.earliestAvailableAt ? (
              <span>
                History capped; earliest sample at{" "}
                {formatMetricTimestamp(history.data.earliestAvailableAt, timeZone)}
              </span>
            ) : null}
          </div>

          <div className="metrics-charts-grid">
            <MetricChart
              title="CPU usage"
              unit="%"
              samples={samples}
              valueOf={(sample) => sample.cpuPercent}
              formatValue={(value) => `${value.toFixed(1)}%`}
              stroke="#2ecda7"
              minMax={10}
              limitValue={cpuLimitPercent}
              limitLabel={cpuLimitPercent !== undefined ? `Limit ${cpuLimitPercent.toFixed(0)}%` : undefined}
              timeZone={timeZone}
              includeDateOnAxis={includeDateOnAxis}
            />
            <MetricChart
              title="Memory usage"
              unit="MiB"
              samples={samples}
              valueOf={(sample) =>
                sample.memoryBytes !== null ? sample.memoryBytes / (1024 * 1024) : null
              }
              formatValue={(value) => `${value.toFixed(1)} MiB`}
              stroke="#3399ff"
              minMax={16}
              limitValue={memoryLimitMb}
              limitLabel={memoryLimitMb !== undefined ? `Limit ${memoryLimitMb.toFixed(0)} MiB` : undefined}
              timeZone={timeZone}
              includeDateOnAxis={includeDateOnAxis}
            />
            <MetricChart
              title="Running containers"
              unit="count"
              samples={samples}
              valueOf={(sample) => sample.containers}
              formatValue={(value) => `${Math.round(value)}`}
              stroke="var(--sv-primary)"
              minMax={2}
              timeZone={timeZone}
              includeDateOnAxis={includeDateOnAxis}
            />
            {hasNetworkIo ? (
              <MetricChart
                title="Network I/O"
                unit="bytes"
                samples={samples}
                primaryLabel="RX"
                valueOf={(sample) => sample.networkRxBytes ?? null}
                series2={{
                  label: "TX",
                  stroke: "#a855f7",
                  valueOf: (sample) => sample.networkTxBytes ?? null,
                }}
                formatValue={formatMetricBytes}
                stroke="#0ea5e9"
                minMax={1024}
                timeZone={timeZone}
                includeDateOnAxis={includeDateOnAxis}
              />
            ) : null}
            {hasBlockIo ? (
              <MetricChart
                title="Block I/O"
                unit="bytes"
                samples={samples}
                primaryLabel="Read"
                valueOf={(sample) => sample.blockReadBytes ?? null}
                series2={{
                  label: "Write",
                  stroke: "#f59e0b",
                  valueOf: (sample) => sample.blockWriteBytes ?? null,
                }}
                formatValue={formatMetricBytes}
                stroke="#14b8a6"
                minMax={1024}
                timeZone={timeZone}
                includeDateOnAxis={includeDateOnAxis}
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
