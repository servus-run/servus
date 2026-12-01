import { useQuery } from "@tanstack/react-query";
import { Cpu, HardDrive, MemoryStick, Server } from "lucide-react";
import type { HostMetrics } from "../shared/types.js";
import { api } from "./api.js";

function formatGiBValue(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)}`;
  return gb.toFixed(1).replace(/\.0$/, "");
}

function formatGiBPair(usedBytes: number, totalBytes: number): string {
  return `${formatGiBValue(usedBytes)} / ${formatGiBValue(totalBytes)} GB`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

type Severity = "ok" | "warn" | "crit";

function getSeverity(pct: number, warnAt: number, critAt: number): Severity {
  if (pct >= critAt) return "crit";
  if (pct >= warnAt) return "warn";
  return "ok";
}

export function HostSparklines() {
  const query = useQuery({
    queryKey: ["host-metrics-live"],
    queryFn: ({ signal }) => api<HostMetrics>("/host/metrics", { signal }),
    refetchInterval: 5_000,
    retry: false,
  });

  const data = query.data;
  if (!data || typeof data.memoryTotalBytes !== "number" || typeof data.diskTotalBytes !== "number") {
    return null;
  }

  const cpuCount = Math.max(1, data.cpuCount || 1);
  const cpuPct = Math.min(100, Math.round((data.loadAverage1m / cpuCount) * 100));
  const memPct = data.memoryTotalBytes > 0 ? Math.round((data.memoryUsedBytes / data.memoryTotalBytes) * 100) : 0;
  const diskPct = data.diskTotalBytes > 0 ? Math.round((data.diskUsedBytes / data.diskTotalBytes) * 100) : 0;

  const cpuLevel = getSeverity(cpuPct, 75, 90);
  const memLevel = getSeverity(memPct, 80, 92);
  const diskLevel = getSeverity(diskPct, 80, 90);
  const highLoad = data.loadAverage1m >= cpuCount;

  return (
    <section className="sv-telemetry-strip" aria-label="Server telemetry">
      <div className="sv-telemetry-grid">
        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <Cpu size={13} aria-hidden="true" />
              CPU
            </span>
            <strong className={`sv-telemetry-value is-${cpuLevel}`}>{cpuPct}%</strong>
          </div>
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label="CPU usage"
              aria-valuenow={cpuPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span className={`sv-telemetry-fill is-${cpuLevel}`} style={{ width: `${Math.max(cpuPct, 2)}%` }} />
            </div>
            <span className="sv-telemetry-sub">
              {cpuCount} {cpuCount === 1 ? "core" : "cores"}
            </span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <MemoryStick size={13} aria-hidden="true" />
              Memory
            </span>
            <strong className={`sv-telemetry-value is-${memLevel}`}>{memPct}%</strong>
          </div>
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label="Memory usage"
              aria-valuenow={memPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span className={`sv-telemetry-fill is-${memLevel}`} style={{ width: `${Math.max(memPct, 2)}%` }} />
            </div>
            <span className="sv-telemetry-sub">{formatGiBPair(data.memoryUsedBytes, data.memoryTotalBytes)}</span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <HardDrive size={13} aria-hidden="true" />
              Disk
            </span>
            <strong className={`sv-telemetry-value is-${diskLevel}`}>{diskPct}%</strong>
          </div>
          <div className="sv-telemetry-foot">
            <div
              className="sv-telemetry-bar"
              role="progressbar"
              aria-label="Disk usage"
              aria-valuenow={diskPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span className={`sv-telemetry-fill is-${diskLevel}`} style={{ width: `${Math.max(diskPct, 2)}%` }} />
            </div>
            <span className="sv-telemetry-sub">{formatGiBPair(data.diskUsedBytes, data.diskTotalBytes)}</span>
          </div>
        </div>

        <div className="sv-telemetry-card">
          <div className="sv-telemetry-head">
            <span className="sv-telemetry-label">
              <Server size={13} aria-hidden="true" />
              Uptime
            </span>
            <strong className="sv-telemetry-value">{formatUptime(data.uptimeSeconds)}</strong>
          </div>
          <div className="sv-telemetry-foot">
            <span className={`sv-telemetry-status ${highLoad ? "is-warn" : "is-ok"}`}>
              <span className="sv-telemetry-dot" aria-hidden="true" />
              {highLoad ? "High load" : "Online"}
            </span>
            <span className="sv-telemetry-sub sv-telemetry-sub-right">load {data.loadAverage1m.toFixed(2)}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
