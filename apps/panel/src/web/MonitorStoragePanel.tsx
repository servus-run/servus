import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, ChevronDown, ChevronRight, Copy, HardDrive, Layers, Search, X } from "lucide-react";
import type { MonitorServiceStorageItem, MonitorStorageResponse } from "../shared/host-admin.js";
import type { ServiceKind, ServiceState } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { formatBinaryBytes } from "./HostSparklines.js";
import { useI18n } from "./i18n.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";

export type StorageSortKey = "project" | "service" | "size" | "path";
type SortDir = "ascending" | "descending";

function compareStorageItems(
  a: MonitorServiceStorageItem,
  b: MonitorServiceStorageItem,
  key: StorageSortKey,
  dir: SortDir,
  collator: Intl.Collator,
): number {
  let diff = 0;
  if (key === "size") {
    diff = a.totalBytes - b.totalBytes;
  } else if (key === "project") {
    diff = collator.compare(a.projectName, b.projectName);
  } else if (key === "service") {
    diff = collator.compare(a.serviceName, b.serviceName);
  } else {
    diff = collator.compare(a.primaryPath, b.primaryPath);
  }
  if (diff === 0) {
    diff = b.totalBytes - a.totalBytes || collator.compare(a.serviceName, b.serviceName);
  }
  return dir === "ascending" ? diff : -diff;
}

export function MonitorStoragePanel({
  search: controlledSearch,
  onSearchChange,
  showUnmanaged: controlledShowUnmanaged,
  onShowUnmanagedChange,
  sortKey: controlledSortKey,
  sortDir: controlledSortDir,
  onSortChange,
}: {
  search?: string;
  onSearchChange?: (next: string) => void;
  showUnmanaged?: boolean;
  onShowUnmanagedChange?: (next: boolean) => void;
  sortKey?: StorageSortKey;
  sortDir?: SortDir;
  onSortChange?: (key: StorageSortKey, dir: SortDir) => void;
} = {}) {
  const { t, locale } = useI18n();
  const captionId = useId();
  const [localSearch, setLocalSearch] = useState(controlledSearch ?? "");
  const [localShowUnmanaged, setLocalShowUnmanaged] = useState(true);
  const [localSortKey, setLocalSortKey] = useState<StorageSortKey>("size");
  const [localSortDir, setLocalSortDir] = useState<SortDir>("descending");
  const [sortAnnouncement, setSortAnnouncement] = useState("");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  useEffect(() => {
    if (controlledSearch !== undefined) {
      setLocalSearch((prev) => (prev.trim() === controlledSearch.trim() ? prev : controlledSearch));
    }
  }, [controlledSearch]);

  const search = localSearch;
  const showUnmanaged = controlledShowUnmanaged ?? localShowUnmanaged;
  const sortKey = controlledSortKey ?? localSortKey;
  const sortDir = controlledSortDir ?? localSortDir;

  const updateSearch = (next: string) => {
    setLocalSearch(next);
    onSearchChange?.(next);
  };

  const setShowUnmanaged = (next: boolean) => {
    setLocalShowUnmanaged(next);
    onShowUnmanagedChange?.(next);
  };

  const sortLabels: Record<StorageSortKey, string> = {
    project: t("monitor.storage.colProject", "Project"),
    service: t("monitor.storage.colService", "Service"),
    size: t("monitor.storage.colSize", "Size"),
    path: t("monitor.storage.colPath", "Path"),
  };

  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true, sensitivity: "base" }), [locale]);

  const storageQuery = useQuery({
    queryKey: ["monitor-storage"],
    queryFn: ({ signal }) => api<MonitorStorageResponse>("/monitor/storage", { signal }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const rawServices = storageQuery.data?.services ?? [];
  const hasUnmanaged = rawServices.some((item) => item.kind === "unmanaged");
  const normalizedQuery = search.trim().toLowerCase();

  const { sortedRows, maxTotalBytes, filteredTotalBytes } = useMemo(() => {
    const filtered = rawServices.filter((item) => {
      if (!showUnmanaged && item.kind === "unmanaged") return false;
      if (!normalizedQuery) return true;
      return (
        item.projectName.toLowerCase().includes(normalizedQuery) ||
        item.serviceName.toLowerCase().includes(normalizedQuery) ||
        item.primaryPath.toLowerCase().includes(normalizedQuery) ||
        item.paths.some(
          (p) =>
            p.path.toLowerCase().includes(normalizedQuery) ||
            (p.target ?? "").toLowerCase().includes(normalizedQuery) ||
            (p.volumeName ?? "").toLowerCase().includes(normalizedQuery),
        )
      );
    });

    const sorted = [...filtered].sort((a, b) => compareStorageItems(a, b, sortKey, sortDir, collator));
    const maxBytes = sorted.reduce((max, item) => Math.max(max, item.totalBytes), 0);
    const total = sorted.reduce((sum, item) => sum + item.totalBytes, 0);
    return { sortedRows: sorted, maxTotalBytes: maxBytes, filteredTotalBytes: total };
  }, [rawServices, showUnmanaged, normalizedQuery, sortKey, sortDir, collator]);

  const toggleSort = (nextKey: StorageSortKey) => {
    let nextDir: SortDir;
    if (sortKey === nextKey) {
      nextDir = sortDir === "descending" ? "ascending" : "descending";
    } else {
      nextDir = nextKey === "size" ? "descending" : "ascending";
    }
    setLocalSortKey(nextKey);
    setLocalSortDir(nextDir);
    onSortChange?.(nextKey, nextDir);
    setSortAnnouncement(`Sorted by ${sortLabels[nextKey]}, ${nextDir}, ${sortedRows.length} rows.`);
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const copyPath = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedPath(value);
      window.setTimeout(() => {
        setCopiedPath((current) => (current === value ? null : current));
      }, 1500);
    } catch {
      /* ignore clipboard error */
    }
  };

  const renderSortHeader = (key: StorageSortKey, extraClass = "") => {
    const isSorted = sortKey === key;
    return (
      <th scope="col" aria-sort={isSorted ? sortDir : undefined} className={extraClass || undefined}>
        <button
          type="button"
          className="sv-sort-btn"
          aria-description="Sortable"
          onClick={() => toggleSort(key)}
        >
          <span>{sortLabels[key]}</span>
          <span className="sv-sort-indicator" aria-hidden="true">▲</span>
        </button>
      </th>
    );
  };

  const usage = storageQuery.data?.usage;

  if (storageQuery.error && !storageQuery.data) {
    return (
      <div className="error-notice" role="alert">
        {errorMessage(storageQuery.error)}
      </div>
    );
  }

  if (!usage?.images || !usage?.containers || !usage?.volumes || !usage?.buildCache) {
    return (
      <div className="sv-empty-inline">
        <HardDrive size={20} aria-hidden="true" />
        <span>{t("monitor.storage.loading", "Loading Docker storage usage...")}</span>
      </div>
    );
  }

  return (
    <div className="sv-monitor-storage">
      <div className="host-storage-kpis">
        <div className="host-storage-kpi">
          <span>
            {t("monitor.storage.images", "Images")} ({usage.images.count})
          </span>
          <strong className="mono">{formatBinaryBytes(usage.images.totalSizeBytes)}</strong>
          <small>
            {formatBinaryBytes(usage.images.reclaimableBytes)} {t("monitor.storage.reclaimable", "reclaimable")}
          </small>
        </div>
        <div className="host-storage-kpi">
          <span>{t("monitor.containers", "Containers")}</span>
          <strong className="mono">{formatBinaryBytes(usage.containers.totalSizeBytes)}</strong>
          <small>
            {usage.containers.runningCount} {t("monitor.storage.running", "running")} · {usage.containers.stoppedCount}{" "}
            {t("monitor.storage.stopped", "stopped")}
          </small>
        </div>
        <div className="host-storage-kpi">
          <span>
            {t("monitor.volumes", "Volumes")} ({usage.volumes.count})
          </span>
          <strong className="mono">{formatBinaryBytes(usage.volumes.totalSizeBytes)}</strong>
          <small>
            {usage.volumes.activeCount} {t("monitor.storage.activeProtected", "active (protected)")}
          </small>
        </div>
        <div className="host-storage-kpi">
          <span>
            {t("monitor.storage.buildCache", "Build cache")} ({usage.buildCache.count})
          </span>
          <strong className="mono">{formatBinaryBytes(usage.buildCache.totalSizeBytes)}</strong>
          <small>
            {formatBinaryBytes(usage.buildCache.reclaimableBytes)} {t("monitor.storage.reclaimable", "reclaimable")}
          </small>
        </div>
      </div>

      <div className="sv-monitor-toolbar">
        <div className="sv-security-search-field sv-monitor-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => updateSearch(event.target.value)}
            placeholder={t("monitor.storage.filterPlaceholder", "Filter by project, service, or path...")}
            aria-label={t("monitor.storage.filterAria", "Filter service storage")}
          />
          {search ? (
            <button
              type="button"
              className="sv-activity-clear-btn"
              onClick={() => updateSearch("")}
              aria-label={t("monitor.clearFilter", "Clear filter")}
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="sv-storage-toolbar-right">
          {hasUnmanaged ? (
            <label className="checkbox-label" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={showUnmanaged}
                onChange={(event) => setShowUnmanaged(event.target.checked)}
              />
              {t("monitor.storage.showUnmanaged", "Show host / external")}
            </label>
          ) : null}
          <span className="sv-monitor-summary mono">
            {sortedRows.length} {sortedRows.length === 1 ? t("monitor.storage.itemSingular", "item") : t("monitor.storage.itemPlural", "items")} ·{" "}
            {formatBinaryBytes(filteredTotalBytes)}
          </span>
        </div>
      </div>

      <div className="sv-sr-only" role="status" aria-live="polite">
        {sortAnnouncement}
      </div>

      {sortedRows.length === 0 ? (
        <div className="sv-events-empty">
          <HardDrive size={20} aria-hidden="true" />
          <span>
            {rawServices.length === 0
              ? t("monitor.storage.empty", "No service volumes or container layers recorded yet.")
              : `${t("monitor.storage.noMatch", "No storage entries match")} "${search.trim()}".`}
          </span>
        </div>
      ) : (
        <div className="sv-storage-shell">
          <div className="sv-table-region sv-storage-region" role="region" aria-labelledby={captionId} tabIndex={0}>
            <table className="sv-data-table sv-storage-table">
              <caption id={captionId} className="sv-sr-only">
                {t("monitor.storage.caption", "Service storage usage breakdown")}
              </caption>
              <thead>
                <tr>
                  {renderSortHeader("project", "sv-col-project")}
                  {renderSortHeader("service", "sv-col-service")}
                  {renderSortHeader("size", "sv-col-size is-numeric")}
                  {renderSortHeader("path", "sv-col-path")}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((item) => {
                  const isExpanded = Boolean(expandedIds[item.id]);
                  const isEmptyPath = !item.primaryPath || item.primaryPath === "-" || item.primaryPath === "\u2014";
                  const displayPrimaryPath = isEmptyPath ? "-" : item.primaryPath;
                  const canExpand = item.paths.length > 0 && !isEmptyPath;
                  const sharePct =
                    maxTotalBytes > 0 && item.totalBytes > 0
                      ? Math.max(2, Math.round((item.totalBytes / maxTotalBytes) * 100))
                      : 0;
                  const breakdownParts: string[] = [];
                  if (item.volumesBytes > 0) breakdownParts.push(`vol ${formatBinaryBytes(item.volumesBytes)}`);
                  if (item.bindBytes > 0) breakdownParts.push(`bind ${formatBinaryBytes(item.bindBytes)}`);
                  if (item.containersBytes > 0) breakdownParts.push(`rw ${formatBinaryBytes(item.containersBytes)}`);
                  const showBreakdown = breakdownParts.length > 1;

                  return (
                    <Fragment key={item.id}>
                      <tr className={`sv-storage-tr ${item.kind === "unmanaged" ? "is-unmanaged" : ""} ${isExpanded ? "is-expanded" : ""}`}>
                        <td className="sv-col-project" data-label={sortLabels.project}>
                          {item.projectId ? (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: item.projectId }}
                              className="sv-storage-project-link sv-single-line-text"
                              title={item.projectName}
                            >
                              {item.projectName}
                            </Link>
                          ) : (
                            <span className="sv-storage-muted sv-single-line-text" title={item.projectName}>
                              {item.projectName}
                            </span>
                          )}
                        </td>
                        <td className="sv-col-service" data-label={sortLabels.service}>
                          {item.kind === "service" ? (
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: item.id }}
                              className="sv-monitor-service-link sv-table-entity-link"
                            >
                              <ServiceBrandIcon
                                service={{
                                  name: item.serviceName,
                                  kind: (item.serviceKind as ServiceKind) ?? "app",
                                  image: item.image ?? "",
                                  state: (item.state as ServiceState) ?? "running",
                                }}
                                size={14}
                              />
                              <strong className="sv-single-line-text" title={item.serviceName}>{item.serviceName}</strong>
                              {item.volumeCount > 1 ? (
                                <span className="sv-mini-chip">{item.volumeCount} vols</span>
                              ) : null}
                            </Link>
                          ) : item.kind === "compose" && item.projectId ? (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: item.projectId }}
                              search={{ tab: "compose", workload: item.id }}
                              className="sv-monitor-service-link sv-table-entity-link"
                            >
                              <span className="sv-monitor-service-icon" aria-hidden="true">
                                <Layers size={13} />
                              </span>
                              <strong className="sv-single-line-text" title={item.serviceName}>{item.serviceName}</strong>
                              <span className="sv-mini-chip">compose</span>
                            </Link>
                          ) : (
                            <span className="sv-monitor-service-link sv-table-entity-link">
                              <span className="sv-monitor-service-icon" aria-hidden="true">
                                <HardDrive size={13} />
                              </span>
                              <strong className="sv-single-line-text" title={item.serviceName}>{item.serviceName}</strong>
                              <span className="sv-mini-chip">{item.serviceKind}</span>
                            </span>
                          )}
                        </td>
                        <td className="sv-col-size is-numeric" data-label={sortLabels.size}>
                          <div className="sv-storage-size-cell">
                            <strong className="mono">{formatBinaryBytes(item.totalBytes)}</strong>
                            {sharePct > 0 ? (
                              <div className="sv-share-track" aria-hidden="true">
                                <div
                                  className={`sv-share-fill ${item.kind === "unmanaged" ? "is-muted" : ""}`}
                                  style={{ width: `${sharePct}%` }}
                                />
                              </div>
                            ) : null}
                            {showBreakdown ? (
                              <small className="mono sv-storage-breakdown">{breakdownParts.join(" · ")}</small>
                            ) : null}
                          </div>
                        </td>
                        <td className="sv-col-path" data-label={sortLabels.path}>
                          <div className="sv-storage-path-cell">
                            <span
                              className={`sv-single-line-text mono ${isEmptyPath ? "sv-storage-muted" : ""}`}
                              title={displayPrimaryPath}
                            >
                              {displayPrimaryPath}
                            </span>
                            {item.paths.length > 1 ? (
                              <span className="sv-mini-chip">+{item.paths.length - 1}</span>
                            ) : null}
                            {canExpand ? (
                              <button
                                type="button"
                                className="sv-row-expand-btn"
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? `Hide storage paths for ${item.serviceName}`
                                    : `Inspect storage paths for ${item.serviceName}`
                                }
                                onClick={() => toggleExpand(item.id)}
                              >
                                {isExpanded ? (
                                  <ChevronDown size={14} aria-hidden="true" />
                                ) : (
                                  <ChevronRight size={14} aria-hidden="true" />
                                )}
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                      {isExpanded ? (
                        <tr className="sv-storage-detail-row">
                          <td colSpan={4}>
                            <div className="sv-storage-drawer">
                              {item.paths.map((entry) => (
                                <div key={`${entry.kind}:${entry.path}`} className="sv-storage-path-item">
                                  <span className={`sv-mini-chip is-${entry.kind}`}>{entry.kind}</span>
                                  {entry.target ? (
                                    <span className="sv-storage-target mono" title={entry.target}>
                                      {entry.target}
                                    </span>
                                  ) : null}
                                  <span className="sv-storage-fullpath mono" title={entry.path}>
                                    {entry.path}
                                  </span>
                                  <strong className="mono sv-storage-item-bytes">
                                    {formatBinaryBytes(entry.sizeBytes)}
                                  </strong>
                                  <button
                                    type="button"
                                    className="sv-copy-icon-btn"
                                    aria-label={`Copy path ${entry.path}`}
                                    title={t("monitor.storage.copyPath", "Copy path")}
                                    onClick={() => void copyPath(entry.path)}
                                  >
                                    {copiedPath === entry.path ? (
                                      <Check size={12} aria-hidden="true" />
                                    ) : (
                                      <Copy size={12} aria-hidden="true" />
                                    )}
                                  </button>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
