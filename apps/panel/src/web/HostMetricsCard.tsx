import { useQuery } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import type { HostMetrics } from "../shared/types.js";
import { api } from "./api.js";
import { DetailList, DetailRow, SettingsSection } from "./ui/index.js";

function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function HostMetricsCard() {
  const query = useQuery({
    queryKey: ["host-metrics"],
    queryFn: ({ signal }) => api<HostMetrics>("/host/metrics", { signal }),
    refetchInterval: 30_000,
    retry: false,
  });

  const data = query.data;
  if (!data || typeof data.memoryTotalBytes !== "number" || typeof data.diskTotalBytes !== "number") {
    return null;
  }

  const memoryPct = data.memoryTotalBytes > 0 ? Math.round((data.memoryUsedBytes / data.memoryTotalBytes) * 100) : 0;
  const diskPct = data.diskTotalBytes > 0 ? Math.round((data.diskUsedBytes / data.diskTotalBytes) * 100) : 0;

  return (
    <SettingsSection
      ariaLabel="Host resources"
      title="Host resources"
      icon={<HardDrive size={16} aria-hidden="true" />}
      compactHeader
    >
      <DetailList>
        <DetailRow
          label="CPU load (1 / 5 / 15m)"
          mono
          value={`${[data.loadAverage1m, data.loadAverage5m, data.loadAverage15m].map((v) => v.toFixed(2)).join(" / ")} (${data.cpuCount} cores)`}
        />
        <DetailRow
          label="Memory used"
          mono
          value={`${formatGiB(data.memoryUsedBytes)} / ${formatGiB(data.memoryTotalBytes)} (${memoryPct}%)`}
        />
        <DetailRow
          label="Data disk used"
          mono
          value={`${formatGiB(data.diskUsedBytes)} / ${formatGiB(data.diskTotalBytes)} (${diskPct}%)`}
        />
        <DetailRow label="Disk available" mono value={formatGiB(data.diskAvailableBytes)} />
        <DetailRow label="Uptime" mono value={formatUptime(data.uptimeSeconds)} />
      </DetailList>
    </SettingsSection>
  );
}
