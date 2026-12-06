import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  Check,
  CircleAlert,
  FileText,
  Folder,
  LoaderCircle,
  Play,
  RefreshCw,
  Rocket,
  Search,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { Action, ActionPageResponse, ActionType, ServiceState } from "../shared/types.js";
import {
  ACTIVITY_STATUS_FILTERS,
  ACTIVITY_TYPE_FILTERS,
  type ActivityStatusFilter,
} from "./activity-filters.js";
export {
  ACTIVITY_STATUS_FILTERS,
  ACTIVITY_TYPE_FILTERS,
  type ActivityStatusFilter,
} from "./activity-filters.js";
import { api } from "./api.js";
import { formatDateTimeLocalized, formatRelativeTimeLocalized, useI18n } from "./i18n.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import { Skeleton } from "./Skeleton.js";
import { useWindowVirtualRows } from "./useWindowVirtualRows.js";

const PAGE_LIMIT = 50;
const DESKTOP_ROW_HEIGHT = 60;
const MOBILE_ROW_HEIGHT = 164;
const MOBILE_BREAKPOINT = 720;
const OVERSCAN = 8;

function shortActionId(id: string): string {
  return id.length > 8 ? id.slice(-8) : id;
}

function formatDuration(createdAt: string, finishedAt: string | null): string | null {
  if (!finishedAt) return null;
  const start = Date.parse(createdAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const totalSec = Math.round((end - start) / 1000);
  if (totalSec < 1) return "<1s";
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${s}s`;
}

function operationLabel(
  type: ActionType,
  t: (key: string, fallback?: string) => string,
): string {
  switch (type) {
    case "deploy":
      return t("activity.op.deploy", "Deploy");
    case "restart":
      return t("activity.op.restart", "Restart");
    case "start":
      return t("activity.op.start", "Start");
    case "stop":
      return t("activity.op.stop", "Stop");
    case "destroy":
      return t("activity.op.destroy", "Destroy");
  }
}

function OperationIcon({ type }: { type: ActionType }) {
  switch (type) {
    case "deploy":
      return <Rocket size={13} aria-hidden="true" />;
    case "restart":
      return <RefreshCw size={13} aria-hidden="true" />;
    case "start":
      return <Play size={13} aria-hidden="true" />;
    case "stop":
      return <Square size={13} aria-hidden="true" />;
    case "destroy":
      return <Trash2 size={13} aria-hidden="true" />;
  }
}

function statusToServiceDot(status: Action["status"]): ServiceState {
  if (status === "succeeded") return "running";
  if (status === "failed") return "failed";
  if (status === "running" || status === "queued") return "deploying";
  return "stopped";
}

function statusLabel(
  status: Action["status"],
  t: (key: string, fallback?: string) => string,
): string {
  const fallback = status.charAt(0).toUpperCase() + status.slice(1);
  return t(`activity.status.${status}`, fallback);
}

function StatusPill({
  status,
  t,
}: {
  status: Action["status"];
  t: (key: string, fallback?: string) => string;
}) {
  const active = status === "queued" || status === "running";
  return (
    <span className={`sv-activity-status is-${status}`}>
      {active ? (
        <LoaderCircle size={12} className="spin" aria-hidden="true" />
      ) : status === "succeeded" ? (
        <Check size={12} aria-hidden="true" />
      ) : status === "failed" ? (
        <CircleAlert size={12} aria-hidden="true" />
      ) : (
        <X size={12} aria-hidden="true" />
      )}
      <span>{statusLabel(status, t)}</span>
    </span>
  );
}

export function ActivityFeed({
  scopedProjectId,
  initialSearch = "",
  initialStatus = "all",
  initialProject = "",
  initialType = "",
  onFiltersChange,
  onInspectAction,
  onTotalChange,
}: {
  scopedProjectId?: string;
  initialSearch?: string;
  initialStatus?: ActivityStatusFilter;
  initialProject?: string;
  initialType?: ActionType | "";
  onFiltersChange?: (patch: {
    q?: string | undefined;
    status?: ActivityStatusFilter | undefined;
    project?: string | undefined;
    type?: ActionType | undefined;
  }) => void;
  onInspectAction?: (action: Action) => void;
  onTotalChange?: (total: number) => void;
}) {
  const { t, locale } = useI18n();
  const formatNum = (value: number) => new Intl.NumberFormat(locale).format(value);
  const hideProject = Boolean(scopedProjectId);
  const [search, setSearch] = useState(initialSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState<ActivityStatusFilter>(initialStatus);
  const [projectFilter, setProjectFilter] = useState(initialProject);
  const [typeFilter, setTypeFilter] = useState<ActionType | "">(initialType);

  useEffect(() => {
    setSearch(initialSearch);
  }, [initialSearch]);
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(search), 180);
    return () => window.clearTimeout(id);
  }, [search]);
  useEffect(() => {
    setStatusFilter(initialStatus);
  }, [initialStatus]);
  useEffect(() => {
    setProjectFilter(initialProject);
  }, [initialProject]);
  useEffect(() => {
    setTypeFilter(initialType);
  }, [initialType]);

  const effectiveProjectId = scopedProjectId || projectFilter || undefined;
  const effectiveStatus = statusFilter === "all" ? undefined : statusFilter;
  const effectiveType = typeFilter || undefined;
  const effectiveQuery = debouncedSearch.trim() || undefined;

  const query = useInfiniteQuery({
    queryKey: [
      "actions-page",
      effectiveProjectId ?? "",
      effectiveStatus ?? "",
      effectiveType ?? "",
      effectiveQuery ?? "",
    ],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      params.set("paginated", "1");
      params.set("limit", String(PAGE_LIMIT));
      if (effectiveProjectId) params.set("projectId", effectiveProjectId);
      if (effectiveStatus) params.set("status", effectiveStatus);
      if (effectiveType) params.set("type", effectiveType);
      if (effectiveQuery) params.set("q", effectiveQuery);
      if (pageParam) params.set("cursor", pageParam);
      return api<ActionPageResponse>(`/actions?${params.toString()}`);
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => {
      const firstPage = q.state.data?.pages[0];
      return firstPage && firstPage.counts.active > 0 ? 3_000 : 12_000;
    },
  });

  const firstPage = query.data?.pages[0];
  const counts = firstPage?.counts ?? { all: 0, active: 0, failed: 0, succeeded: 0, cancelled: 0 };
  const projectOptions = firstPage?.projects ?? [];
  const filteredTotal = firstPage?.total ?? 0;

  useEffect(() => {
    if (firstPage) onTotalChange?.(firstPage.counts.all);
  }, [firstPage, onTotalChange]);

  const items = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const seen = new Set<string>();
    const merged: Action[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
      }
    }
    return merged;
  }, [query.data]);

  // Whole-page window virtual scroll + IntersectionObserver lazy loading
  const {
    setContainerEl,
    setBodyEl,
    setSentinelEl,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
  } = useWindowVirtualRows({
    itemCount: items.length,
    desktopRowHeight: DESKTOP_ROW_HEIGHT,
    mobileRowHeight: MOBILE_ROW_HEIGHT,
    mobileBreakpoint: MOBILE_BREAKPOINT,
    overscan: OVERSCAN,
    hasNextPage: Boolean(query.hasNextPage),
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    resetKey: `${effectiveProjectId ?? ""}|${effectiveStatus ?? ""}|${effectiveType ?? ""}|${effectiveQuery ?? ""}`,
  });

  const visibleItems = items.slice(startIndex, endIndex);

  const updateSearch = (next: string) => {
    setSearch(next);
    onFiltersChange?.({ q: next.trim() ? next : undefined });
  };

  const updateStatus = (next: ActivityStatusFilter) => {
    setStatusFilter(next);
    onFiltersChange?.({ status: next === "all" ? undefined : next });
  };

  const updateProject = (next: string) => {
    setProjectFilter(next);
    onFiltersChange?.({ project: next || undefined });
  };

  const updateType = (next: ActionType | "") => {
    setTypeFilter(next);
    onFiltersChange?.({ type: next || undefined });
  };

  const clearFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setStatusFilter("all");
    setProjectFilter("");
    setTypeFilter("");
    onFiltersChange?.({ q: undefined, status: undefined, project: undefined, type: undefined });
  };

  const hasActiveFilters = Boolean(
    search.trim() || statusFilter !== "all" || (!hideProject && projectFilter) || typeFilter,
  );
  const initialLoading = query.isPending && !query.data;
  const colServiceLabel = t("activity.service", "Service");
  const colOpLabel = t("activity.operation", "Operation");
  const colStatusLabel = t("common.status", "Status");
  const colStartedLabel = t("activity.started", "Started");
  const colActionsLabel = t("common.actions", "Actions");
  const tableLabelVars = {
    "--label-2": JSON.stringify(colOpLabel),
    "--label-3": JSON.stringify(colStatusLabel),
    "--label-4": JSON.stringify(colStartedLabel),
    "--label-5": JSON.stringify(colActionsLabel),
  } as CSSProperties;

  return (
    <div className="sv-activity-feed">
      {!initialLoading && (counts.all > 0 || hasActiveFilters) ? (
        <div className="sv-activity-toolbar">
          <div className="sv-status-pills" role="group" aria-label={t("activity.filterByStatus", "Filter operations by status")}>
            {(
              [
                { key: "all", label: t("activity.all", "All"), count: counts.all },
                ...(counts.active > 0 ? [{ key: "active" as const, label: t("activity.active", "Active"), count: counts.active }] : []),
                ...(counts.failed > 0 ? [{ key: "failed" as const, label: t("activity.failed", "Failed"), count: counts.failed }] : []),
                { key: "succeeded", label: t("activity.succeeded", "Succeeded"), count: counts.succeeded },
                ...(counts.cancelled > 0 ? [{ key: "cancelled" as const, label: t("activity.cancelled", "Cancelled"), count: counts.cancelled }] : []),
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={statusFilter === item.key}
                className={`sv-status-pill ${statusFilter === item.key ? "is-active" : ""} ${item.key === "failed" ? "is-warn" : ""}`}
                onClick={() => updateStatus(item.key)}
              >
                <span>{item.label}</span>
                <span className="sv-status-pill-count">{formatNum(item.count)}</span>
              </button>
            ))}
          </div>

          <div className="sv-activity-filters">
            <div className="sv-search-inline sv-activity-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(event) => updateSearch(event.target.value)}
                placeholder={t("activity.filterPlaceholder", "Filter activity...")}
                aria-label={t("activity.filterPlaceholder", "Filter activity...")}
              />
            </div>

            {!hideProject && projectOptions.length > 1 ? (
              <select
                className="sv-activity-select"
                aria-label={t("activity.filterByProject", "Filter by project")}
                value={projectFilter}
                onChange={(event) => updateProject(event.target.value)}
              >
                <option value="">{t("activity.allProjects", "All projects")}</option>
                {projectOptions.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            ) : null}

            <select
              className="sv-activity-select"
              aria-label={t("activity.filterByType", "Filter by operation type")}
              value={typeFilter}
              onChange={(event) => updateType(event.target.value as ActionType | "")}
            >
              <option value="">{t("activity.allOperations", "All operations")}</option>
              {ACTIVITY_TYPE_FILTERS.map((op) => (
                <option key={op} value={op}>
                  {operationLabel(op, t)}
                </option>
              ))}
            </select>

            {hasActiveFilters ? (
              <button type="button" className="sv-activity-clear-btn" onClick={clearFilters}>
                {t("common.clear", "Clear")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {initialLoading ? (
        <Skeleton kind="table" label={t("activity.loading", "Loading activity")} />
      ) : query.isError ? (
        <div className="surface empty-activity" role="alert">
          <span className="activity-empty-icon">
            <CircleAlert size={22} />
          </span>
          <div>
            <strong>{t("activity.unableToLoad", "Unable to load activity")}</strong>
            <p>{query.error instanceof Error ? query.error.message : t("activity.failedToFetch", "Failed to fetch operations.")}</p>
          </div>
          <button type="button" className="button button-small" onClick={() => void query.refetch()}>
            {t("common.retry", "Try again")}
          </button>
        </div>
      ) : !items.length ? (
        <div className="surface empty-activity">
          <span className="activity-empty-icon">
            {hasActiveFilters ? <Search size={20} /> : <Activity size={22} />}
          </span>
          <div>
            <strong>
              {hasActiveFilters
                ? t("activity.noMatchingOperations", "No matching operations")
                : t("activity.noOperations", "No operations yet")}
            </strong>
            <p>
              {hasActiveFilters
                ? t("activity.noMatchingDesc", "No activity matches your current filters.")
                : t("activity.noOperationsDesc", "Deployments, restarts, and service changes will appear here.")}
            </p>
          </div>
          {hasActiveFilters ? (
            <button type="button" className="button button-small" onClick={clearFilters}>
              {t("common.clearFilters", "Clear filters")}
            </button>
          ) : null}
        </div>
      ) : (
        <div className={`sv-activity-card ${query.isPlaceholderData ? "is-updating" : ""}`}>
          <div
            ref={setContainerEl}
            role="region"
            aria-labelledby="activity-table-caption"
            className="sv-activity-table-wrap"
          >
            <table
              className="sv-activity-table"
              aria-rowcount={filteredTotal}
              style={tableLabelVars}
            >
              <caption id="activity-table-caption" className="sr-only">
                {t("activity.tableCaption", "Service operations and deployment history")}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{colServiceLabel}</th>
                  <th scope="col">{colOpLabel}</th>
                  <th scope="col">{colStatusLabel}</th>
                  <th scope="col">{colStartedLabel}</th>
                  <th scope="col" className="sv-col-end">
                    {colActionsLabel}
                  </th>
                </tr>
              </thead>
              <tbody ref={setBodyEl}>
                {topSpacerHeight > 0 ? (
                  <tr className="sv-virtual-spacer" aria-hidden="true">
                    <td colSpan={5} style={{ height: topSpacerHeight }} />
                  </tr>
                ) : null}

                {visibleItems.map((action, idx) => {
                  const duration = formatDuration(action.createdAt, action.finishedAt);
                  const deleted = action.serviceDeleted === true;
                  const displayName = action.serviceName ?? `${colServiceLabel} ${shortActionId(action.serviceId)}`;
                  const opLabel = operationLabel(action.type, t);
                  const phaseLabel = action.phase.replaceAll("_", " ");
                  return (
                    <tr
                      key={action.id}
                      aria-rowindex={startIndex + idx + 1}
                      className={`sv-activity-tr ${action.status === "failed" ? "is-failed" : ""} ${action.status === "running" || action.status === "queued" ? "is-active" : ""}`}
                    >
                      <th scope="row" className="sv-activity-service-cell">
                        <div className="sv-activity-service-wrap">
                          <ServiceBrandIcon
                            kind={action.serviceKind}
                            image={action.serviceImage}
                            name={action.serviceName}
                            status={statusToServiceDot(action.status)}
                            size={19}
                          />
                          <div className="sv-activity-service-copy">
                            <div className="sv-activity-service-line">
                              {deleted ? (
                                <span className="sv-activity-service-name is-deleted" title={displayName}>
                                  {displayName}
                                </span>
                              ) : (
                                <Link
                                  to="/services/$serviceId"
                                  params={{ serviceId: action.serviceId }}
                                  className="sv-activity-service-link"
                                  title={displayName}
                                >
                                  {displayName}
                                </Link>
                              )}
                              {deleted ? <span className="sv-state-chip">{t("activity.deleted", "Deleted")}</span> : null}
                              {!hideProject && action.projectName ? (
                                <Link
                                  to="/projects/$projectId"
                                  params={{ projectId: action.projectId }}
                                  className="sv-activity-project-pill"
                                  title={action.projectName}
                                >
                                  <Folder size={10} aria-hidden="true" />
                                  <span>{action.projectName}</span>
                                </Link>
                              ) : null}
                            </div>
                            {action.error ? (
                              <span className="sv-activity-sub is-error" title={action.error}>
                                {action.error}
                              </span>
                            ) : action.serviceImage ? (
                              <span className="sv-activity-sub mono" title={action.serviceImage}>
                                {action.serviceImage}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </th>

                      <td className="sv-activity-op-cell" data-label={colOpLabel}>
                        <div className="sv-activity-op-main">
                          <span className="sv-activity-op-badge">
                            <OperationIcon type={action.type} />
                            <span>{opLabel}</span>
                          </span>
                          <span className="sv-activity-op-id mono" title={action.id}>
                            #{shortActionId(action.id)}
                          </span>
                        </div>
                      </td>

                      <td className="sv-activity-status-cell" data-label={colStatusLabel}>
                        <div className="sv-activity-status-stack">
                          <StatusPill status={action.status} t={t} />
                          <span className="sv-activity-phase">
                            {phaseLabel}
                            {duration ? ` · ${duration}` : ""}
                          </span>
                        </div>
                      </td>

                      <td className="sv-activity-time-cell" data-label={colStartedLabel}>
                        <time
                          dateTime={action.createdAt}
                          title={formatDateTimeLocalized(action.createdAt, locale, true)}
                          className="sv-activity-time"
                        >
                          {formatRelativeTimeLocalized(action.createdAt, locale)}
                        </time>
                      </td>

                      <td className="sv-activity-actions-cell sv-col-end" data-label={colActionsLabel}>
                        <div className="sv-activity-row-actions">
                          {!deleted ? (
                            <>
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: action.serviceId }}
                                search={{ tab: "deployments", action: action.id }}
                                className="sv-activity-action-link"
                                title={`${opLabel} - ${displayName}`}
                              >
                                <Terminal size={12} aria-hidden="true" />
                                <span>{action.type === "deploy" ? t("activity.deployLog", "Deploy log") : t("activity.output", "Output")}</span>
                              </Link>
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: action.serviceId }}
                                search={{ tab: "logs" }}
                                className="sv-activity-action-link"
                                title={`${t("activity.logs", "Logs")} - ${displayName}`}
                              >
                                <FileText size={12} aria-hidden="true" />
                                <span>{t("activity.logs", "Logs")}</span>
                              </Link>
                            </>
                          ) : onInspectAction ? (
                            <button
                              type="button"
                              className="sv-activity-action-link"
                              onClick={() => onInspectAction(action)}
                            >
                              <Terminal size={12} aria-hidden="true" />
                              <span>{t("activity.inspect", "Inspect")}</span>
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {bottomSpacerHeight > 0 ? (
                  <tr className="sv-virtual-spacer" aria-hidden="true">
                    <td colSpan={5} style={{ height: bottomSpacerHeight }} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div ref={setSentinelEl} className="sv-activity-footer-bar">
            <span className="sv-activity-footer-status">
              {query.isFetchingNextPage ? (
                <>
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  <span>{t("activity.loadingMoreOps", "Loading more operations...")}</span>
                </>
              ) : (
                <span>
                  {t("activity.loadedOf", "Loaded {loaded} of {total} operations")
                    .replace("{loaded}", formatNum(items.length))
                    .replace("{total}", formatNum(filteredTotal))}
                  {query.hasNextPage ? ` · ${t("activity.scrollToLoadMore", "Scroll to load more")}` : ""}
                </span>
              )}
            </span>
            {query.hasNextPage ? (
              <button
                type="button"
                className="button button-small"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? t("common.loading", "Loading...") : t("common.loadMore", "Load more")}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
