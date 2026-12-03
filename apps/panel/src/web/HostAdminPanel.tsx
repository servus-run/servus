import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, HardDrive, RefreshCw, Search, Trash2 } from "lucide-react";
import type { DockerDiskUsage, DockerPruneResult, HostAuditEvent } from "../shared/host-admin.js";
import { api, errorMessage } from "./api.js";
import {
  CheckboxTile,
  EmptyState,
  InlineActions,
  SettingsSection,
  SettingsSubpanel,
  TextInput,
} from "./ui/index.js";

function formatBytes(bytes: number): string {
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

export function HostAdminPanel() {
  const client = useQueryClient();
  const [danglingImages, setDanglingImages] = useState(true);
  const [unusedImages, setUnusedImages] = useState(false);
  const [buildCache, setBuildCache] = useState(true);
  const [stoppedContainers, setStoppedContainers] = useState(true);
  const [eventFilter, setEventFilter] = useState("");

  const usageQuery = useQuery({
    queryKey: ["host-docker-usage"],
    queryFn: ({ signal }) => api<DockerDiskUsage>("/host/docker/usage", { signal }),
    retry: false,
  });

  const eventsQuery = useQuery({
    queryKey: ["host-events", eventFilter],
    queryFn: ({ signal }) =>
      api<{ events: HostAuditEvent[] }>(
        `/host/events?limit=50${eventFilter.trim() ? `&q=${encodeURIComponent(eventFilter.trim())}` : ""}`,
        { signal },
      ),
    retry: false,
  });

  const pruneMutation = useMutation({
    mutationFn: () =>
      api<DockerPruneResult>("/host/docker/prune", {
        method: "POST",
        body: {
          ...(danglingImages ? { danglingImages: true } : {}),
          ...(unusedImages ? { unusedImages: true } : {}),
          ...(buildCache ? { buildCache: true } : {}),
          ...(stoppedContainers ? { stoppedContainers: true } : {}),
        },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["host-docker-usage"] });
      void client.invalidateQueries({ queryKey: ["host-metrics"] });
      void client.invalidateQueries({ queryKey: ["host-events"] });
    },
  });

  const usage =
    usageQuery.data &&
    usageQuery.data.images &&
    usageQuery.data.containers &&
    usageQuery.data.volumes &&
    usageQuery.data.buildCache
      ? usageQuery.data
      : undefined;
  const eventsList = Array.isArray(eventsQuery.data?.events) ? eventsQuery.data.events : [];
  const canPrune = danglingImages || unusedImages || buildCache || stoppedContainers;

  return (
    <>
      <SettingsSection
        ariaLabel="Docker storage and cleanup"
        title="Docker disk usage & cleanup"
        description="Inspect Docker storage consumption and safely prune unused artifacts. Active volumes are never removed."
        icon={<HardDrive size={16} aria-hidden="true" />}
        actions={
          <button
            type="button"
            className="button button-small"
            onClick={() => void usageQuery.refetch()}
            disabled={usageQuery.isFetching}
          >
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </button>
        }
      >
        <div className="sv-settings-form">
          {usageQuery.error ? (
            <div className="error-notice" role="alert" style={{ margin: 0 }}>
              {errorMessage(usageQuery.error)}
            </div>
          ) : null}

          {usage ? (
            <div className="host-storage-kpis">
              <div className="host-storage-kpi">
                <span>Images ({usage.images.count})</span>
                <strong className="mono">{formatBytes(usage.images.totalSizeBytes)}</strong>
                <small>{formatBytes(usage.images.reclaimableBytes)} reclaimable</small>
              </div>
              <div className="host-storage-kpi">
                <span>Containers</span>
                <strong className="mono">{formatBytes(usage.containers.totalSizeBytes)}</strong>
                <small>
                  {usage.containers.runningCount} running · {usage.containers.stoppedCount} stopped
                </small>
              </div>
              <div className="host-storage-kpi">
                <span>Volumes ({usage.volumes.count})</span>
                <strong className="mono">{formatBytes(usage.volumes.totalSizeBytes)}</strong>
                <small>{usage.volumes.activeCount} active (protected)</small>
              </div>
              <div className="host-storage-kpi">
                <span>Build cache ({usage.buildCache.count})</span>
                <strong className="mono">{formatBytes(usage.buildCache.totalSizeBytes)}</strong>
                <small>{formatBytes(usage.buildCache.reclaimableBytes)} reclaimable</small>
              </div>
              <div className="host-storage-kpi">
                <span>Total reclaimable</span>
                <strong className="mono">{formatBytes(usage.totalReclaimableBytes)}</strong>
                <small>Safe to prune</small>
              </div>
            </div>
          ) : usageQuery.isPending ? (
            <p className="sv-ui-description" role="status">
              Loading Docker storage...
            </p>
          ) : null}

          <SettingsSubpanel>
            <div className="sv-host-option-grid">
              <CheckboxTile
                checked={danglingImages}
                onChange={setDanglingImages}
                label="Dangling images"
                description="Untagged intermediate image layers"
              />
              <CheckboxTile
                checked={unusedImages}
                onChange={setUnusedImages}
                label="All unused images"
                description="Images not attached to any container"
              />
              <CheckboxTile
                checked={buildCache}
                onChange={setBuildCache}
                label="Docker BuildKit cache"
                description="Cached build layers and mount data"
              />
              <CheckboxTile
                checked={stoppedContainers}
                onChange={setStoppedContainers}
                label="Stopped containers"
                description="Exited containers no longer running"
              />
            </div>

            <InlineActions>
              <button
                type="button"
                className="button button-primary"
                disabled={!canPrune || pruneMutation.isPending}
                onClick={() => pruneMutation.mutate()}
              >
                <Trash2 size={15} aria-hidden="true" />
                {pruneMutation.isPending ? "Pruning..." : "Prune selected"}
              </button>
              {pruneMutation.data ? (
                <span role="status" className="sv-ui-description mono">
                  Reclaimed {formatBytes(pruneMutation.data.totalReclaimedBytes)} ({pruneMutation.data.imagesDeleted}{" "}
                  images, {pruneMutation.data.containersDeleted} containers)
                </span>
              ) : null}
            </InlineActions>
            {pruneMutation.error ? (
              <div className="error-notice" role="alert" style={{ margin: 0 }}>
                {errorMessage(pruneMutation.error)}
              </div>
            ) : null}
          </SettingsSubpanel>
        </div>
      </SettingsSection>

      <SettingsSection
        ariaLabel="Host audit events"
        title="Host & audit events"
        description="Recent administrative and deployment events recorded by Servus."
        icon={<Activity size={16} aria-hidden="true" />}
        actions={
          <div className="sv-host-filter-bar">
            <TextInput
              size="sm"
              leadingIcon={<Search size={14} />}
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              placeholder="Filter operation or user..."
              aria-label="Filter host events"
            />
            <button
              type="button"
              className="button button-small"
              onClick={() => void eventsQuery.refetch()}
              disabled={eventsQuery.isFetching}
              aria-label="Refresh host events"
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          </div>
        }
      >
        {eventsQuery.error ? (
          <div className="error-notice" role="alert" style={{ margin: 0 }}>
            {errorMessage(eventsQuery.error)}
          </div>
        ) : null}
        {eventsList.length ? (
          <div className="host-events-list">
            {eventsList.map((ev) => (
              <div className="detail-row" key={ev.id}>
                <span style={{ minWidth: 0 }}>
                  <strong className="mono">{ev.operation}</strong>
                  <small className="host-event-meta">
                    {ev.actorEmail ?? ev.actorId} · {ev.resourceId}
                  </small>
                </span>
                <span className="host-event-time mono">{new Date(ev.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        ) : eventsQuery.isPending ? (
          <p className="sv-ui-description" role="status">
            Loading host events...
          </p>
        ) : (
          <EmptyState
            icon={<Activity size={18} />}
            title="No matching events"
            description="Try clearing the filter or run an administrative action to see new audit entries."
          />
        )}
      </SettingsSection>
    </>
  );
}
