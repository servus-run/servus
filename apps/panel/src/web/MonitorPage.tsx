import { Fragment, useId, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity, Box, Database, Folder, HardDrive, Layers, RefreshCw, Search, X, Zap } from "lucide-react";
import type { Project } from "../shared/types.js";
import type { DockerDiskUsage, HostAuditEvent } from "../shared/host-admin.js";
import { api, errorMessage } from "./api.js";
import { HostSparklines } from "./HostSparklines.js";
import { useI18n } from "./i18n.js";

interface MonitorWorkloadItem {
  id: string;
  kind: "service" | "compose";
  serviceKind: string;
  projectId: string;
  projectName: string;
  name: string;
  state: string;
  containers: number;
  cpuPercent: number;
  memoryBytes: number;
  memoryLimitBytes: number;
  memoryPercent: number | null;
  networkRxBytes: number;
  networkTxBytes: number;
}

interface MonitorProjectGroup {
  id: string;
  name: string;
  totalMemoryBytes: number;
  totalCpuPercent: number;
  workloads: MonitorWorkloadItem[];
}

interface MonitorWorkloadsResponse {
  sampledAt: string;
  projects: MonitorProjectGroup[];
}

type SortKey = "name" | "state" | "cpuPercent" | "memoryBytes" | "memoryPercent" | "networkRxBytes" | "networkTxBytes";
type SortDir = "ascending" | "descending";

const SORT_LABELS: Record<SortKey, string> = {
  name: "Name",
  state: "Status",
  cpuPercent: "CPU %",
  memoryBytes: "Memory",
  memoryPercent: "Memory %",
  networkRxBytes: "Network In",
  networkTxBytes: "Network Out",
};

const NUMERIC_KEYS = new Set<SortKey>(["cpuPercent", "memoryBytes", "memoryPercent", "networkRxBytes", "networkTxBytes"]);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function compareWorkloads(a: MonitorWorkloadItem, b: MonitorWorkloadItem, key: SortKey, dir: SortDir, collator: Intl.Collator): number {
  let diff = 0;
  if (key === "name") {
    diff = collator.compare(a.name, b.name);
  } else if (key === "state") {
    diff = collator.compare(a.state, b.state);
  } else if (key === "memoryPercent") {
    const av = a.memoryPercent ?? -1;
    const bv = b.memoryPercent ?? -1;
    diff = av - bv;
  } else {
    diff = a[key] - b[key];
  }
  if (diff === 0) {
    diff = collator.compare(a.name, b.name);
  }
  return dir === "ascending" ? diff : -diff;
}

function WorkloadIcon({ item }: { item: MonitorWorkloadItem }) {
  if (item.kind === "compose") return <Layers size={14} />;
  if (item.serviceKind === "redis") return <Zap size={14} />;
  if (item.serviceKind && item.serviceKind !== "app") return <Database size={14} />;
  return <Box size={14} />;
}

function WorkloadRow({ item, showProjectPrefix }: { item: MonitorWorkloadItem; showProjectPrefix: boolean }) {
  const memPct = item.memoryPercent !== null ? `${item.memoryPercent.toFixed(1)}%` : "—";
  return (
    <tr>
      <td>
        {item.kind === "compose" ? (
          <Link to="/projects/$projectId" params={{ projectId: item.projectId }} className="sv-monitor-service-link">
            <span className={`sv-dot status-dot-${item.state}`} aria-hidden="true" />
            <span className="sv-monitor-service-icon" aria-hidden="true">
              <WorkloadIcon item={item} />
            </span>
            {showProjectPrefix ? (
              <>
                <span className="sv-monitor-project-name">{item.projectName}</span>
                <span className="sv-monitor-sep">/</span>
              </>
            ) : null}
            <strong>{item.name}</strong>
            <span className="badge" style={{ marginLeft: 6, fontSize: 11 }}>compose</span>
          </Link>
        ) : (
          <Link to="/services/$serviceId" params={{ serviceId: item.id }} className="sv-monitor-service-link">
            <span className={`sv-dot status-dot-${item.state}`} aria-hidden="true" />
            <span className="sv-monitor-service-icon" aria-hidden="true">
              <WorkloadIcon item={item} />
            </span>
            {showProjectPrefix ? (
              <>
                <span className="sv-monitor-project-name">{item.projectName}</span>
                <span className="sv-monitor-sep">/</span>
              </>
            ) : null}
            <strong>{item.name}</strong>
          </Link>
        )}
      </td>
      <td>
        <span className={`badge status-${item.state}`}>
          <span className="status-dot" />
          {item.state.replaceAll("_", " ")}
        </span>
      </td>
      <td className="mono">{item.cpuPercent.toFixed(1)}%</td>
      <td className="mono">{formatBytes(item.memoryBytes)}</td>
      <td className="mono">{memPct}</td>
      <td className="mono">{formatBytes(item.networkRxBytes)}</td>
      <td className="mono">{formatBytes(item.networkTxBytes)}</td>
    </tr>
  );
}

export function MonitorPage({ projects: _projects, admin }: { projects?: Project[]; admin: boolean }) {
  const { t, locale } = useI18n();
  const tableCaptionId = useId();
  const [tab, setTab] = useState<"services" | "events" | "storage">("services");
  const [search, setSearch] = useState("");
  const [groupByProject, setGroupByProject] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("memoryBytes");
  const [sortDir, setSortDir] = useState<SortDir>("descending");
  const [sortAnnouncement, setSortAnnouncement] = useState("");

  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true, sensitivity: "base" }), [locale]);

  const workloadsQuery = useQuery({
    queryKey: ["monitor-workloads"],
    queryFn: ({ signal }) => api<MonitorWorkloadsResponse>("/monitor/workloads", { signal }),
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

  const eventsQuery = useQuery({
    queryKey: ["monitor-host-events"],
    queryFn: ({ signal }) => api<{ events: HostAuditEvent[] }>("/host/events?limit=60", { signal }),
    enabled: admin && tab === "events",
    refetchInterval: 10_000,
    retry: false,
  });

  const usageQuery = useQuery({
    queryKey: ["host-docker-usage"],
    queryFn: ({ signal }) => api<DockerDiskUsage>("/host/docker/usage", { signal }),
    enabled: admin && tab === "storage",
    retry: false,
  });

  const toggleSort = (nextKey: SortKey) => {
    let nextDir: SortDir;
    if (sortKey === nextKey) {
      nextDir = sortDir === "descending" ? "ascending" : "descending";
    } else {
      nextDir = NUMERIC_KEYS.has(nextKey) ? "descending" : "ascending";
    }
    setSortKey(nextKey);
    setSortDir(nextDir);
    setSortAnnouncement(`Sorted by ${SORT_LABELS[nextKey]}, ${nextDir}.`);
  };

  const normalizedQuery = search.trim().toLowerCase();

  const { groupedRows, flatRows, totalWorkloads } = useMemo(() => {
    const groups = workloadsQuery.data?.projects ?? [];
    const total = groups.reduce((acc, group) => acc + group.workloads.length, 0);
    const filteredGroups: MonitorProjectGroup[] = [];
    const flat: MonitorWorkloadItem[] = [];

    for (const group of groups) {
      const matched = normalizedQuery
        ? group.workloads.filter(
            (w) =>
              w.name.toLowerCase().includes(normalizedQuery) ||
              group.name.toLowerCase().includes(normalizedQuery) ||
              w.state.toLowerCase().includes(normalizedQuery) ||
              w.serviceKind.toLowerCase().includes(normalizedQuery),
          )
        : group.workloads;
      if (matched.length === 0) continue;
      const sortedWorkloads = [...matched].sort((a, b) => compareWorkloads(a, b, sortKey, sortDir, collator));
      const totalMemoryBytes = sortedWorkloads.reduce((acc, w) => acc + w.memoryBytes, 0);
      const totalCpuPercent = sortedWorkloads.reduce((acc, w) => acc + w.cpuPercent, 0);
      filteredGroups.push({
        ...group,
        totalMemoryBytes,
        totalCpuPercent,
        workloads: sortedWorkloads,
      });
      flat.push(...sortedWorkloads);
    }

    filteredGroups.sort((a, b) => {
      if (sortKey === "name") {
        const diff = collator.compare(a.name, b.name);
        return sortDir === "ascending" ? diff : -diff;
      }
      if (sortKey === "cpuPercent") {
        const diff = a.totalCpuPercent - b.totalCpuPercent;
        if (diff !== 0) return sortDir === "ascending" ? diff : -diff;
      } else {
        const diff = a.totalMemoryBytes - b.totalMemoryBytes;
        if (diff !== 0) return sortDir === "ascending" ? diff : -diff;
      }
      return collator.compare(a.name, b.name);
    });

    flat.sort((a, b) => compareWorkloads(a, b, sortKey, sortDir, collator));
    return { groupedRows: filteredGroups, flatRows: flat, totalWorkloads: total };
  }, [workloadsQuery.data, normalizedQuery, sortKey, sortDir, collator]);

  const renderSortHeader = (key: SortKey) => {
    const isSorted = sortKey === key;
    return (
      <th scope="col" aria-sort={isSorted ? sortDir : undefined}>
        <button
          type="button"
          className="sv-sort-btn"
          aria-description="Sortable"
          onClick={() => toggleSort(key)}
        >
          <span>{SORT_LABELS[key]}</span>
          <span className="sv-sort-indicator" aria-hidden="true">▲</span>
        </button>
      </th>
    );
  };

  return (
    <div className="sv-page">
      <header className="sv-page-header">
        <h1>{t("monitor.title", "Monitor")}</h1>
      </header>

      <HostSparklines />

      <div className="sv-framed-card">
        <div className="sv-framed-head">
          <div className="sv-segmented" role="tablist" aria-label="Monitor views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "services"}
              className={tab === "services" ? "is-active" : ""}
              onClick={() => setTab("services")}
            >
              {t("monitor.services", "Services")}
            </button>
            {admin ? (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "events"}
                  className={tab === "events" ? "is-active" : ""}
                  onClick={() => setTab("events")}
                >
                  {t("monitor.events", "Docker Events")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "storage"}
                  className={tab === "storage" ? "is-active" : ""}
                  onClick={() => setTab("storage")}
                >
                  {t("monitor.storage", "Storage")}
                </button>
              </>
            ) : null}
          </div>
          {tab === "services" ? (
            <div className="sv-framed-head-actions">
              <button
                type="button"
                className="button button-small"
                onClick={() => void workloadsQuery.refetch()}
                disabled={workloadsQuery.isFetching}
              >
                <RefreshCw size={13} aria-hidden="true" /> Refresh
              </button>
            </div>
          ) : tab === "storage" && admin ? (
            <div className="sv-framed-head-actions">
              <button
                type="button"
                className="button button-small"
                onClick={() => void usageQuery.refetch()}
                disabled={usageQuery.isFetching}
              >
                <RefreshCw size={13} aria-hidden="true" /> Refresh
              </button>
              <Link to="/settings" hash="host-administration" className="button button-small">
                Cleanup &amp; Console
              </Link>
            </div>
          ) : null}
        </div>

        <div className="sv-framed-body">
          {tab === "services" ? (
            workloadsQuery.error && !workloadsQuery.data ? (
              <div className="error-notice" role="alert">{errorMessage(workloadsQuery.error)}</div>
            ) : workloadsQuery.isPending && !workloadsQuery.data ? (
              <p className="servus-help">Loading service metrics…</p>
            ) : totalWorkloads > 0 ? (
              <>
                <div className="sv-monitor-toolbar">
                  <div className="sv-security-search-field" style={{ maxWidth: 320 }}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Filter by project, service, or status…"
                      aria-label="Filter monitored workloads"
                    />
                    {search ? (
                      <button
                        type="button"
                        className="sv-activity-clear-btn"
                        onClick={() => setSearch("")}
                        aria-label="Clear filter"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <label className="checkbox-label" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={groupByProject}
                      onChange={(event) => setGroupByProject(event.target.checked)}
                    />
                    {t("monitor.groupByProject", "Group by project")}
                  </label>
                </div>

                <div className="sv-sr-only" role="status" aria-live="polite">
                  {sortAnnouncement}
                </div>

                {flatRows.length === 0 ? (
                  <div className="sv-empty-inline">
                    <Activity size={20} aria-hidden="true" />
                    <span>No workloads match "{search.trim()}".</span>
                  </div>
                ) : (
                  <div className="sv-table-region" role="region" aria-labelledby={tableCaptionId} tabIndex={0}>
                    <table className="sv-data-table">
                      <caption id={tableCaptionId} className="sv-sr-only">
                        Service and Compose workload resource usage
                      </caption>
                      <thead>
                        <tr>
                          {renderSortHeader("name")}
                          {renderSortHeader("state")}
                          {renderSortHeader("cpuPercent")}
                          {renderSortHeader("memoryBytes")}
                          {renderSortHeader("memoryPercent")}
                          {renderSortHeader("networkRxBytes")}
                          {renderSortHeader("networkTxBytes")}
                        </tr>
                      </thead>
                      <tbody>
                        {groupByProject
                          ? groupedRows.map((group) => (
                              <Fragment key={group.id}>
                                <tr className="sv-monitor-group-row">
                                  <td colSpan={2}>
                                    <Link
                                      to="/projects/$projectId"
                                      params={{ projectId: group.id }}
                                      className="sv-monitor-service-link"
                                    >
                                      <Folder size={14} aria-hidden="true" />
                                      <span>{group.name}</span>
                                      <span className="servus-help" style={{ marginLeft: 6, fontWeight: 400 }}>
                                        ({group.workloads.length} {group.workloads.length === 1 ? "workload" : "workloads"})
                                      </span>
                                    </Link>
                                  </td>
                                  <td className="mono">{group.totalCpuPercent.toFixed(1)}%</td>
                                  <td className="mono">{formatBytes(group.totalMemoryBytes)}</td>
                                  <td colSpan={3} />
                                </tr>
                                {group.workloads.map((item) => (
                                  <WorkloadRow key={`${item.kind}:${item.id}`} item={item} showProjectPrefix={false} />
                                ))}
                              </Fragment>
                            ))
                          : flatRows.map((item) => (
                              <WorkloadRow key={`${item.kind}:${item.id}`} item={item} showProjectPrefix={true} />
                            ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div className="sv-empty-inline">
                <Activity size={20} aria-hidden="true" />
                <span>No services deployed yet. Create a service inside any project to monitor live resource usage.</span>
              </div>
            )
          ) : tab === "events" ? (
            eventsQuery.error ? (
              <div className="error-notice" role="alert">{errorMessage(eventsQuery.error)}</div>
            ) : eventsQuery.isPending ? (
              <p className="servus-help">Loading host events…</p>
            ) : Array.isArray(eventsQuery.data?.events) && eventsQuery.data.events.length ? (
              <div className="sv-events-feed">
                {eventsQuery.data.events.map((ev) => (
                  <div key={ev.id} className="sv-event-row">
                    <div>
                      <strong className="mono">{ev.operation}</strong>
                      <small>{ev.actorEmail ?? "system"} · {ev.resourceId.slice(0, 12)}</small>
                    </div>
                    <time className="mono">{new Date(ev.createdAt).toLocaleString()}</time>
                  </div>
                ))}
              </div>
            ) : (
              <div className="sv-empty-inline">
                <Activity size={20} aria-hidden="true" />
                <span>No recent host events recorded.</span>
              </div>
            )
          ) : usageQuery.error ? (
            <div className="error-notice" role="alert">{errorMessage(usageQuery.error)}</div>
          ) : usageQuery.data?.images && usageQuery.data?.containers && usageQuery.data?.volumes && usageQuery.data?.buildCache ? (
            <div className="host-storage-kpis" style={{ marginBottom: 0 }}>
              <div className="host-storage-kpi">
                <span>Images ({usageQuery.data.images.count})</span>
                <strong className="mono">{formatBytes(usageQuery.data.images.totalSizeBytes)}</strong>
                <small>{formatBytes(usageQuery.data.images.reclaimableBytes)} reclaimable</small>
              </div>
              <div className="host-storage-kpi">
                <span>Containers</span>
                <strong className="mono">{formatBytes(usageQuery.data.containers.totalSizeBytes)}</strong>
                <small>{usageQuery.data.containers.runningCount} running · {usageQuery.data.containers.stoppedCount} stopped</small>
              </div>
              <div className="host-storage-kpi">
                <span>Volumes ({usageQuery.data.volumes.count})</span>
                <strong className="mono">{formatBytes(usageQuery.data.volumes.totalSizeBytes)}</strong>
                <small>{usageQuery.data.volumes.activeCount} active (protected)</small>
              </div>
              <div className="host-storage-kpi">
                <span>Build cache ({usageQuery.data.buildCache.count})</span>
                <strong className="mono">{formatBytes(usageQuery.data.buildCache.totalSizeBytes)}</strong>
                <small>{formatBytes(usageQuery.data.buildCache.reclaimableBytes)} reclaimable</small>
              </div>
            </div>
          ) : (
            <div className="sv-empty-inline">
              <HardDrive size={20} aria-hidden="true" />
              <span>Loading Docker storage usage…</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
