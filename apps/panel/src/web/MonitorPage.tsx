import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { keepPreviousData, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Activity, Box, Database, Folder, Layers, RefreshCw, Search, X, Zap } from "lucide-react";
import type { Project } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { formatBinaryBytes, HostSparklines } from "./HostSparklines.js";
import { useI18n } from "./i18n.js";
import { MonitorDockerEvents, type EventTypeFilter } from "./MonitorDockerEvents.js";
import { MonitorStoragePanel } from "./MonitorStoragePanel.js";
import "./MonitorPage.css";
import {
  MONITOR_TABS,
  MONITOR_SERVICE_SORT_KEYS,
  MONITOR_STORAGE_SORT_KEYS,
  MONITOR_SORT_KEYS,
  MONITOR_SORT_DIRS,
  MONITOR_EVENT_TYPES,
  isServiceSortKey,
  isStorageSortKey,
  normalizeMonitorSearch,
  buildMonitorSearchParams,
  type MonitorTab,
  type SortKey,
  type StorageSortKey,
  type MonitorSortKey,
  type SortDir,
  type MonitorEventType,
  type MonitorSearchState,
} from "./monitor-search.js";

export {
  MONITOR_TABS,
  MONITOR_SERVICE_SORT_KEYS,
  MONITOR_STORAGE_SORT_KEYS,
  MONITOR_SORT_KEYS,
  MONITOR_SORT_DIRS,
  MONITOR_EVENT_TYPES,
  isServiceSortKey,
  isStorageSortKey,
  normalizeMonitorSearch,
  buildMonitorSearchParams,
  type MonitorTab,
  type SortKey,
  type StorageSortKey,
  type MonitorSortKey,
  type SortDir,
  type MonitorEventType,
  type MonitorSearchState,
};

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
  totalNetworkRxBytes: number;
  totalNetworkTxBytes: number;
  workloads: MonitorWorkloadItem[];
}

interface MonitorWorkloadsResponse {
  sampledAt: string;
  projects: MonitorProjectGroup[];
}

const NUMERIC_KEYS = new Set<SortKey>([
  "cpuPercent",
  "memoryBytes",
  "memoryPercent",
  "networkRxBytes",
  "networkTxBytes",
]);

function compareWorkloads(
  a: MonitorWorkloadItem,
  b: MonitorWorkloadItem,
  key: SortKey,
  dir: SortDir,
  collator: Intl.Collator,
): number {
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

function WorkloadRow({
  item,
  showProjectPrefix,
  labels,
}: {
  item: MonitorWorkloadItem;
  showProjectPrefix: boolean;
  labels: Record<SortKey, string>;
}) {
  const memPct = item.memoryPercent !== null ? `${item.memoryPercent.toFixed(1)}%` : "-";
  return (
    <tr>
      <td data-label={labels.name}>
        {item.kind === "compose" ? (
          <Link
            to="/projects/$projectId"
            params={{ projectId: item.projectId }}
            search={{ tab: "compose", workload: item.id }}
            className="sv-monitor-service-link"
          >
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
      <td data-label={labels.state}>
        <span className={`badge status-${item.state}`}>
          <span className="status-dot" />
          {item.state.replaceAll("_", " ")}
        </span>
      </td>
      <td className="mono" data-label={labels.cpuPercent}>{item.cpuPercent.toFixed(1)}%</td>
      <td className="mono" data-label={labels.memoryBytes}>{formatBinaryBytes(item.memoryBytes)}</td>
      <td className="mono" data-label={labels.memoryPercent}>{memPct}</td>
      <td className="mono" data-label={labels.networkRxBytes}>{formatBinaryBytes(item.networkRxBytes)}</td>
      <td className="mono" data-label={labels.networkTxBytes}>{formatBinaryBytes(item.networkTxBytes)}</td>
    </tr>
  );
}

export function MonitorPage({
  projects: _projects,
  admin,
  searchState: controlledSearchState,
  onSearchChange,
}: {
  projects?: Project[];
  admin: boolean;
  searchState?: MonitorSearchState;
  onSearchChange?: (next: MonitorSearchState, options?: { replace?: boolean }) => void;
}) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const tableCaptionId = useId();
  const [sortAnnouncement, setSortAnnouncement] = useState("");

  const normalizedSearch = useMemo(
    () => normalizeMonitorSearch((controlledSearchState ?? routeSearch) as Record<string, unknown>, admin),
    [controlledSearchState, routeSearch, admin],
  );

  const tab: MonitorTab = normalizedSearch.tab ?? "services";
  const urlQuery = normalizedSearch.q ?? "";
  const [searchInput, setSearchInput] = useState(urlQuery);
  useEffect(() => {
    setSearchInput((prev) => (prev.trim() === urlQuery.trim() ? prev : urlQuery));
  }, [urlQuery]);

  const groupByProject = normalizedSearch.group ?? true;
  const sortKey: SortKey = isServiceSortKey(normalizedSearch.sort) ? normalizedSearch.sort : "memoryBytes";
  const sortDir: SortDir = normalizedSearch.dir ?? "descending";
  const storageSortKey: StorageSortKey = isStorageSortKey(normalizedSearch.sort) ? normalizedSearch.sort : "size";
  const eventType: EventTypeFilter = normalizedSearch.eventType ?? "all";
  const hideExec = normalizedSearch.hideExec ?? false;
  const showUnmanaged = normalizedSearch.unmanaged ?? true;

  const commitSearchPatch = (
    patch: Partial<MonitorSearchState>,
    options: { replace?: boolean } = { replace: true },
  ) => {
    const merged: MonitorSearchState = {
      ...normalizedSearch,
      ...patch,
    };
    const next = buildMonitorSearchParams(merged);
    if (onSearchChange) {
      onSearchChange(next, options);
      return;
    }
    void navigate({
      to: "/monitor",
      search: next as never,
      replace: options.replace ?? true,
      resetScroll: false,
    });
  };

  const switchTab = (nextTab: MonitorTab) => {
    if (nextTab === tab) return;
    commitSearchPatch(
      {
        tab: nextTab,
        sort: undefined,
        dir: undefined,
      },
      { replace: false },
    );
  };

  const sortLabels: Record<SortKey, string> = {
    name: t("monitor.name", "Name"),
    state: t("monitor.status", "Status"),
    cpuPercent: t("monitor.cpuPercent", "CPU %"),
    memoryBytes: t("monitor.memory", "Memory"),
    memoryPercent: t("monitor.memoryPercent", "Memory %"),
    networkRxBytes: t("monitor.col.netRxTotal", "Net Rx (total)"),
    networkTxBytes: t("monitor.col.netTxTotal", "Net Tx (total)"),
  };

  const sortTooltips: Partial<Record<SortKey, string>> = {
    networkRxBytes: t(
      "monitor.col.netRxTooltip",
      "Cumulative bytes received over the container lifetime",
    ),
    networkTxBytes: t(
      "monitor.col.netTxTooltip",
      "Cumulative bytes transmitted over the container lifetime",
    ),
  };

  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true, sensitivity: "base" }), [locale]);

  const workloadsQuery = useQuery({
    queryKey: ["monitor-workloads"],
    queryFn: ({ signal }) => api<MonitorWorkloadsResponse>("/monitor/workloads", { signal }),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
  });

  const storageFetching = useIsFetching({ queryKey: ["monitor-storage"] }) > 0;

  const toggleSort = (nextKey: SortKey) => {
    let nextDir: SortDir;
    if (sortKey === nextKey) {
      nextDir = sortDir === "descending" ? "ascending" : "descending";
    } else {
      nextDir = NUMERIC_KEYS.has(nextKey) ? "descending" : "ascending";
    }
    commitSearchPatch({ sort: nextKey, dir: nextDir });
    setSortAnnouncement(`Sorted by ${sortLabels[nextKey]}, ${nextDir}.`);
  };

  const normalizedQuery = searchInput.trim().toLowerCase();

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
      const totalNetworkRxBytes = sortedWorkloads.reduce((acc, w) => acc + w.networkRxBytes, 0);
      const totalNetworkTxBytes = sortedWorkloads.reduce((acc, w) => acc + w.networkTxBytes, 0);
      filteredGroups.push({
        ...group,
        totalMemoryBytes,
        totalCpuPercent,
        totalNetworkRxBytes,
        totalNetworkTxBytes,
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
      } else if (sortKey === "networkRxBytes") {
        const diff = a.totalNetworkRxBytes - b.totalNetworkRxBytes;
        if (diff !== 0) return sortDir === "ascending" ? diff : -diff;
      } else if (sortKey === "networkTxBytes") {
        const diff = a.totalNetworkTxBytes - b.totalNetworkTxBytes;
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
    const tooltip = sortTooltips[key];
    return (
      <th scope="col" aria-sort={isSorted ? sortDir : undefined} title={tooltip}>
        <button
          type="button"
          className="sv-sort-btn"
          aria-description="Sortable"
          title={tooltip}
          onClick={() => toggleSort(key)}
        >
          <span>{sortLabels[key]}</span>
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

      <section className="sv-monitor-section" aria-label={t("monitor.views", "Monitor views")}>
        <div className="sv-monitor-tabs-bar">
          <div className="sv-segmented" role="tablist" aria-label={t("monitor.views", "Monitor views")}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "services"}
              className={tab === "services" ? "is-active" : ""}
              onClick={() => switchTab("services")}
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
                  onClick={() => switchTab("events")}
                >
                  {t("monitor.events", "Docker Events")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "storage"}
                  className={tab === "storage" ? "is-active" : ""}
                  onClick={() => switchTab("storage")}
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
                <RefreshCw size={13} aria-hidden="true" /> {t("common.refresh", "Refresh")}
              </button>
            </div>
          ) : tab === "storage" && admin ? (
            <div className="sv-framed-head-actions">
              <button
                type="button"
                className="button button-small"
                onClick={() => void queryClient.refetchQueries({ queryKey: ["monitor-storage"] })}
                disabled={storageFetching}
              >
                <RefreshCw size={13} aria-hidden="true" /> {t("common.refresh", "Refresh")}
              </button>
              <Link to="/settings" hash="host-administration" className="button button-small">
                {t("monitor.storage.manageCleanup", "Manage cleanup")}
              </Link>
            </div>
          ) : null}
        </div>

        <div className="sv-monitor-content">
          {tab === "services" ? (
            workloadsQuery.error && !workloadsQuery.data ? (
              <div className="error-notice" role="alert">{errorMessage(workloadsQuery.error)}</div>
            ) : workloadsQuery.isPending && !workloadsQuery.data ? (
              <p className="servus-help">{t("monitor.loadingMetrics", "Loading service metrics...")}</p>
            ) : totalWorkloads > 0 ? (
              <>
                <div className="sv-monitor-toolbar">
                  <div className="sv-security-search-field" style={{ maxWidth: 320 }}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={searchInput}
                      onChange={(event) => {
                        const next = event.target.value;
                        setSearchInput(next);
                        commitSearchPatch({ q: next.trim() ? next : undefined });
                      }}
                      placeholder={t("monitor.filterPlaceholder", "Filter by project, service, or status...")}
                      aria-label={t("monitor.filterAria", "Filter monitored workloads")}
                    />
                    {searchInput ? (
                      <button
                        type="button"
                        className="sv-activity-clear-btn"
                        onClick={() => {
                          setSearchInput("");
                          commitSearchPatch({ q: undefined });
                        }}
                        aria-label={t("monitor.clearFilter", "Clear filter")}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <label className="checkbox-label" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={groupByProject}
                      onChange={(event) => commitSearchPatch({ group: event.target.checked })}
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
                    <span>
                      {t("monitor.noWorkloadsMatch", "No workloads match")} "{searchInput.trim()}".
                    </span>
                  </div>
                ) : (
                  <div className="sv-table-region" role="region" aria-labelledby={tableCaptionId} tabIndex={0}>
                    <table className="sv-data-table">
                      <caption id={tableCaptionId} className="sv-sr-only">
                        {t("monitor.tableCaption", "Service and Compose workload resource usage")}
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
                                  <td colSpan={2} data-label={sortLabels.name}>
                                    <Link
                                      to="/projects/$projectId"
                                      params={{ projectId: group.id }}
                                      className="sv-monitor-service-link"
                                    >
                                      <Folder size={14} aria-hidden="true" />
                                      <span>{group.name}</span>
                                      <span className="servus-help" style={{ marginLeft: 6, fontWeight: 400 }}>
                                        ({group.workloads.length}{" "}
                                        {group.workloads.length === 1
                                          ? t("monitor.workloadSingular", "workload")
                                          : t("monitor.workloadPlural", "workloads")})
                                      </span>
                                    </Link>
                                  </td>
                                  <td className="mono" data-label={sortLabels.cpuPercent}>
                                    {group.totalCpuPercent.toFixed(1)}%
                                  </td>
                                  <td className="mono" data-label={sortLabels.memoryBytes}>
                                    {formatBinaryBytes(group.totalMemoryBytes)}
                                  </td>
                                  <td className="mono" data-label={sortLabels.memoryPercent}>
                                    -
                                  </td>
                                  <td className="mono" data-label={sortLabels.networkRxBytes}>
                                    {formatBinaryBytes(group.totalNetworkRxBytes)}
                                  </td>
                                  <td className="mono" data-label={sortLabels.networkTxBytes}>
                                    {formatBinaryBytes(group.totalNetworkTxBytes)}
                                  </td>
                                </tr>
                                {group.workloads.map((item) => (
                                  <WorkloadRow
                                    key={`${item.kind}:${item.id}`}
                                    item={item}
                                    showProjectPrefix={false}
                                    labels={sortLabels}
                                  />
                                ))}
                              </Fragment>
                            ))
                          : flatRows.map((item) => (
                              <WorkloadRow
                                key={`${item.kind}:${item.id}`}
                                item={item}
                                showProjectPrefix={true}
                                labels={sortLabels}
                              />
                            ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div className="sv-empty-inline">
                <Activity size={20} aria-hidden="true" />
                <span>
                  {t(
                    "monitor.emptyWorkloads",
                    "No services deployed yet. Create a service inside any project to monitor live resource usage.",
                  )}
                </span>
              </div>
            )
          ) : tab === "events" && admin ? (
            <MonitorDockerEvents
              search={urlQuery}
              onSearchChange={(next) => commitSearchPatch({ q: next.trim() ? next : undefined })}
              typeFilter={eventType}
              onTypeFilterChange={(next) => commitSearchPatch({ eventType: next })}
              hideExec={hideExec}
              onHideExecChange={(next) => commitSearchPatch({ hideExec: next })}
            />
          ) : tab === "storage" && admin ? (
            <MonitorStoragePanel
              search={urlQuery}
              onSearchChange={(next) => commitSearchPatch({ q: next.trim() ? next : undefined })}
              showUnmanaged={showUnmanaged}
              onShowUnmanagedChange={(next) => commitSearchPatch({ unmanaged: next })}
              sortKey={storageSortKey}
              sortDir={sortDir}
              onSortChange={(nextKey, nextDir) => commitSearchPatch({ sort: nextKey, dir: nextDir })}
            />
          ) : null}
        </div>
      </section>
    </div>
  );
}
