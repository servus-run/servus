import { useQuery } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import type { HostMetrics } from "../shared/types.js";
import { api } from "./api.js";
import { formatBinaryBytes, formatUptime } from "./HostSparklines.js";
import { DetailList, DetailRow, SettingsSection } from "./ui/index.js";

export function HostMetricsCard() {
  const query = useQuery({
    queryKey: ["host-metrics"],
    queryFn: ({ signal }) => api<HostMetrics>("/host/metrics", { signal }),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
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
          value={`${formatBinaryBytes(data.memoryUsedBytes)} / ${formatBinaryBytes(data.memoryTotalBytes)} (${memoryPct}%)`}
        />
        <DetailRow
          label="Data disk used"
          mono
          value={`${formatBinaryBytes(data.diskUsedBytes)} / ${formatBinaryBytes(data.diskTotalBytes)} (${diskPct}%)`}
        />
        <DetailRow label="Disk available" mono value={formatBinaryBytes(data.diskAvailableBytes)} />
        <DetailRow label="Uptime" mono value={formatUptime(data.uptimeSeconds)} />
      </DetailList>
    </SettingsSection>
  );
}
