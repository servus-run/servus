import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  CircleAlert,
  FileText,
  Folder,
  FolderPlus,
  GitBranch,
  LayoutGrid,
  List,
  PackagePlus,
  Plus,
  RotateCw,
  Settings,
} from "lucide-react";
import type { ComposeWorkload } from "../shared/compose.js";
import type { Project, RuntimeStatus, Service } from "../shared/types.js";
import type { WorkspaceOrdering } from "../shared/workspace-extras.js";
import { api, errorMessage } from "./api.js";
import {
  composeAttention,
  composeDisplayMeta,
  composeHasChanges,
  composeMatchesText,
  fetchComposeWorkloadsSafe,
  matchesComposeStatus,
} from "./compose-display.js";
import { ComposeQuickActions, DashboardActions } from "./DashboardActions.js";
import { HostSparklines } from "./HostSparklines.js";
import { useI18n } from "./i18n.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import { Skeleton } from "./Skeleton.js";
import "./DashboardAttention.css";

type StatusFilter = "all" | "running" | "issues" | "stopped";
type ViewMode = "grid" | "list";

interface IncidentItem {
  key: string;
  kind: "service" | "compose";
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  lastError: string | null;
  canWrite: boolean;
  deployedRevision: number | null;
}

const hasChanges = (service: Service) =>
  service.deployedRevision !== null &&
  service.revision !== service.deployedRevision;

export function serviceAttention(service: Service): number {
  if (service.state === "failed") return 4;
  if (service.state === "unknown") return 3;
  if (service.state === "pending") return 2;
  if (service.state === "deploying" || hasChanges(service)) return 1;
  return 0;
}

export function sortServicesFailureFirst(
  services: readonly Service[],
  savedOrder?: readonly string[],
): Service[] {
  const rank = new Map<string, number>();
  if (savedOrder) {
    savedOrder.forEach((id, index) => {
      if (!rank.has(id)) rank.set(id, index);
    });
  }
  return [...services].sort((a, b) => {
    const attnDiff = serviceAttention(b) - serviceAttention(a);
    if (attnDiff !== 0) return attnDiff;
    if (rank.size > 0) {
      const aRank = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const bRank = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
    }
    return a.name.localeCompare(b.name);
  });
}

export function sortProjectsFailureFirst<
  T extends { project: { id: string; name: string }; score: number },
>(entries: readonly T[], savedOrder?: readonly string[]): T[] {
  const rank = new Map<string, number>();
  if (savedOrder) {
    savedOrder.forEach((id, index) => {
      if (!rank.has(id)) rank.set(id, index);
    });
  }
  return [...entries].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (rank.size > 0) {
      const aRank = rank.get(a.project.id) ?? Number.MAX_SAFE_INTEGER;
      const bRank = rank.get(b.project.id) ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
    }
    return a.project.name.localeCompare(b.project.name);
  });
}

export function dashboardPollingIntervalMs(
  items: readonly { state: string }[] | undefined,
  visibilityState: DocumentVisibilityState =
    typeof document !== "undefined" ? document.visibilityState : "visible",
): number | false {
  if (visibilityState === "hidden") return false;
  const needsFastPoll = items?.some(
    (item) => item.state === "deploying" || item.state === "pending" || item.state === "failed",
  );
  return needsFastPoll ? 5_000 : 15_000;
}

function serviceKindMeta(service: Service): {
  label: string;
  tone: "app" | "postgres" | "redis" | "db";
  subtitle: string;
  subtitleKind: "domain" | "database" | "image";
} {
  const kind = service.kind ?? "app";
  if (kind === "postgres") {
    return { label: "PostgreSQL", tone: "postgres", subtitle: `${service.image} · :${service.port}`, subtitleKind: "database" };
  }
  if (kind === "redis") {
    return { label: "Redis", tone: "redis", subtitle: `${service.image} · :${service.port}`, subtitleKind: "database" };
  }
  if (kind === "mariadb") {
    return { label: "MariaDB", tone: "db", subtitle: `${service.image} · :${service.port}`, subtitleKind: "database" };
  }
  if (kind === "mysql") {
    return { label: "MySQL", tone: "db", subtitle: `${service.image} · :${service.port}`, subtitleKind: "database" };
  }
  if (kind === "mongodb") {
    return { label: "MongoDB", tone: "db", subtitle: `${service.image} · :${service.port}`, subtitleKind: "database" };
  }
  const primaryDomain =
    service.domains?.find((d) => d.primary)?.hostname ??
    service.domains?.[0]?.hostname ??
    (service.hostname && !service.hostname.endsWith(".internal") ? service.hostname : null);
  const sourceText =
    service.source?.type === "git"
      ? `Git · ${service.source.branch}`
      : service.source?.type === "dockerfile"
        ? "Dockerfile"
        : service.source?.type === "upload"
          ? service.source.filename ?? "Archive"
          : service.image;
  return {
    label: "Application",
    tone: "app",
    subtitle: primaryDomain ?? sourceText,
    subtitleKind: primaryDomain ? "domain" : "image",
  };
}

function matchesStatusFilter(service: Service, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "running") return service.state === "running";
  if (filter === "stopped") return service.state === "stopped";
  return service.state === "failed" || service.state === "unknown" || service.state === "pending" || hasChanges(service);
}

/** High-density Projects & Services workspace built to scale cleanly to 100+ services. */
export function DashboardOverview({
  projects,
  loading,
  error,
  userId,
  canCreate,
  canCreateService = false,
  statusFilter: controlledStatusFilter,
  onStatusFilterChange,
  preferredViewMode,
  onViewModeChange,
  search,
  onCreate,
  onCreateService,
}: {
  projects: Project[] | undefined;
  loading: boolean;
  error: unknown;
  userId: string;
  canCreate: boolean;
  canCreateService?: boolean;
  statusFilter?: StatusFilter;
  onStatusFilterChange?: (next: StatusFilter) => void;
  preferredViewMode?: ViewMode;
  onViewModeChange?: (next: ViewMode) => void;
  search: string;
  onCreate: () => void;
  onCreateService?: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [localStatusFilter, setLocalStatusFilter] = useState<StatusFilter>("all");
  const [restartingKey, setRestartingKey] = useState<string | null>(null);
  const [incidentNotice, setIncidentNotice] = useState<Record<string, { tone: "ok" | "err"; text: string }>>({});

  const orderingQuery = useQuery({
    queryKey: ["workspace-ordering"],
    queryFn: ({ signal }) => api<WorkspaceOrdering>("/ordering", { signal }),
    staleTime: 30_000,
    retry: false,
  });
  const statusFilter = controlledStatusFilter ?? localStatusFilter;
  const setStatusFilter = (next: StatusFilter) => {
    setLocalStatusFilter(next);
    onStatusFilterChange?.(next);
  };
  const collapseKey = `servus-dashboard-collapsed:${userId}`;
  const viewKey = `servus-dashboard-view:${userId}`;

  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(
        localStorage.getItem(collapseKey) ?? "[]",
      );
      return Array.isArray(value)
        ? value.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  });

  const [savedViewMode, setSavedViewMode] = useState<ViewMode>(() => {
    if (preferredViewMode) return preferredViewMode;
    try {
      const saved = localStorage.getItem(viewKey);
      return saved === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const viewMode: ViewMode = preferredViewMode ?? savedViewMode;

  const queries = useQueries({
    queries: (projects ?? []).map((project) => ({
      queryKey: ["services", project.id],
      queryFn: () => api<Service[]>(`/projects/${project.id}/services`),
      refetchInterval: (q: { state: { data?: Service[] } }) => dashboardPollingIntervalMs(q.state.data),
      refetchIntervalInBackground: false,
    })),
  });
  const composeQueries = useQueries({
    queries: (projects ?? []).map((project) => ({
      queryKey: ["compose-project", project.id],
      queryFn: ({ signal }) => fetchComposeWorkloadsSafe(project.id, signal),
      refetchInterval: (q: { state: { data?: ComposeWorkload[] } }) =>
        dashboardPollingIntervalMs(Array.isArray(q.state.data) ? q.state.data : undefined),
      refetchIntervalInBackground: false,
      retry: false,
    })),
  });
  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });

  const restartIncident = useMutation({
    mutationFn: async (item: IncidentItem) => {
      if (item.kind === "compose") {
        return api(`/compose/${item.id}/restart`, {
          method: "POST",
          idempotent: true,
        });
      }
      return api(`/services/${item.id}/restart`, {
        method: "POST",
        body: {},
        idempotent: true,
      });
    },
    onMutate: (item) => {
      setRestartingKey(item.key);
      setIncidentNotice((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    },
    onSuccess: (_result, item) => {
      setIncidentNotice((prev) => ({
        ...prev,
        [item.key]: { tone: "ok", text: t("dashboard.restartQueued", "Restart queued") },
      }));
      if (item.kind === "compose") {
        void queryClient.invalidateQueries({ queryKey: ["compose-project", item.projectId] });
        void queryClient.invalidateQueries({ queryKey: ["compose-actions", item.id] });
      } else {
        void queryClient.invalidateQueries({ queryKey: ["services", item.projectId] });
        void queryClient.invalidateQueries({ queryKey: ["service-actions", item.id] });
      }
    },
    onError: (err, item) => {
      setIncidentNotice((prev) => ({
        ...prev,
        [item.key]: { tone: "err", text: errorMessage(err) },
      }));
    },
    onSettled: () => {
      setRestartingKey(null);
    },
  });

  const query = search.trim().toLowerCase();
  const statusActive = statusFilter !== "all";
  const allLoadedServices = queries.flatMap((q) => q.data ?? []);
  const allLoadedWorkloads: ComposeWorkload[] = composeQueries.flatMap((q) =>
    Array.isArray(q.data) ? q.data : [],
  );
  const totalRunning =
    allLoadedServices.filter((s) => s.state === "running").length +
    allLoadedWorkloads.filter((w) => w.state === "running").length;
  const totalStopped =
    allLoadedServices.filter((s) => s.state === "stopped").length +
    allLoadedWorkloads.filter((w) => w.state === "stopped").length;
  const totalIssues =
    allLoadedServices.filter((s) => matchesStatusFilter(s, "issues")).length +
    allLoadedWorkloads.filter((w) => matchesComposeStatus(w, "issues")).length;

  const incidents: IncidentItem[] = (projects ?? []).flatMap((project, index) => {
    const svcList = queries[index]?.data ?? [];
    const compList = Array.isArray(composeQueries[index]?.data)
      ? (composeQueries[index]?.data as ComposeWorkload[])
      : [];
    const failingServices: IncidentItem[] = svcList
      .filter((svc) => svc.state === "failed")
      .map((svc) => ({
        key: `service:${svc.id}`,
        kind: "service",
        id: svc.id,
        name: svc.name,
        projectId: project.id,
        projectName: project.name,
        lastError: svc.lastError,
        canWrite: Boolean(project.canWrite),
        deployedRevision: svc.deployedRevision,
      }));
    const failingCompose: IncidentItem[] = compList
      .filter((w) => w.state === "failed")
      .map((w) => ({
        key: `compose:${w.id}`,
        kind: "compose",
        id: w.id,
        name: w.name,
        projectId: project.id,
        projectName: project.name,
        lastError: w.lastError,
        canWrite: Boolean(project.canWrite),
        deployedRevision: w.deployedRevision,
      }));
    return [...failingServices, ...failingCompose];
  });

  const entries = (projects ?? []).map((project, index) => {
    const result = queries[index]!;
    const composeResult = composeQueries[index];
    const projectMatches = `${project.name} ${project.description}`
      .toLowerCase()
      .includes(query);
    const allServices = result.data ?? [];
    const allWorkloads = Array.isArray(composeResult?.data)
      ? composeResult.data
      : [];
    const savedServiceOrder = orderingQuery.data?.services?.[project.id];
    const filteredServices = allServices.filter((service) => {
      const textOk =
        !query ||
        projectMatches ||
        service.name.toLowerCase().includes(query) ||
        (service.hostname ?? "").toLowerCase().includes(query) ||
        service.image.toLowerCase().includes(query);
      return textOk && matchesStatusFilter(service, statusFilter);
    });
    const services = sortServicesFailureFirst(filteredServices, savedServiceOrder);

    const workloads = allWorkloads
      .filter((workload) => {
        const textOk =
          !query || projectMatches || composeMatchesText(workload, query);
        return textOk && matchesComposeStatus(workload, statusFilter);
      })
      .sort(
        (a, b) =>
          composeAttention(b) - composeAttention(a) ||
          a.name.localeCompare(b.name),
      );
    const serviceScore = result.isError
      ? 5
      : services.reduce((max, service) => Math.max(max, serviceAttention(service)), 0);
    const workloadScore = composeResult?.isError
      ? 5
      : workloads.reduce(
          (max, workload) => Math.max(max, composeAttention(workload)),
          0,
        );
    const score = Math.max(serviceScore, workloadScore);
    return {
      project,
      result,
      allServices,
      allWorkloads,
      services,
      workloads,
      projectMatches,
      score,
    };
  });

  const visibleUnsorted = entries.filter((entry) => {
    if (!entry.result.isSuccess) return true;
    const matchedCount = entry.services.length + entry.workloads.length;
    if (statusActive) return matchedCount > 0;
    return matchedCount > 0 || entry.projectMatches;
  });
  const visible = sortProjectsFailureFirst(visibleUnsorted, orderingQuery.data?.projects);

  const complete =
    !loading &&
    !error &&
    queries.every((result) => result.isSuccess) &&
    composeQueries.every((result) => result.isSuccess || result.isError);
  const filtered = query !== "" || statusActive;

  const updateCollapsed = (next: string[]) => {
    setCollapsed(next);
    try {
      localStorage.setItem(collapseKey, JSON.stringify(next));
    } catch { /* ignore */ }
  };

  const updateViewMode = (next: ViewMode) => {
    setSavedViewMode(next);
    try {
      localStorage.setItem(viewKey, next);
    } catch { /* ignore */ }
    onViewModeChange?.(next);
  };

  return (
    <div className="dashboard-overview">
      <HostSparklines />

      <div className="dashboard-heading">
        <div>
          <h1>{t("nav.overview", "Overview")}</h1>
          <span className="dashboard-scope">
            {query ? t("dashboard.searchResults", "Search results") : t("nav.allProjects", "All projects")}
          </span>
        </div>
        {canCreate || (canCreateService && onCreateService) ? (
          <div className="dashboard-operator-actions">
            {canCreate ? (
              <button
                className={loading || (canCreateService && onCreateService) ? "button" : "button button-primary"}
                type="button"
                onClick={onCreate}
              >
                <FolderPlus size={15} aria-hidden="true" /> {t("dashboard.newProject", "New project")}
              </button>
            ) : null}
            {canCreateService && onCreateService ? (
              <button className="button button-primary" type="button" onClick={onCreateService}>
                <PackagePlus size={15} aria-hidden="true" /> {t("dashboard.newService", "New service")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <section
        className="dashboard-project-region"
        aria-labelledby="dashboard-projects-title"
      >
        <div className="section-heading dashboard-collection-heading sv-fleet-bar">
          <div className="sv-fleet-heading-left">
            <h2 id="dashboard-projects-title">
              {t("nav.projects", "Projects")}{" "}
              <span className="count-pill">
                {loading
                  ? "..."
                  : error || (filtered && !complete)
                    ? "-"
                    : filtered
                      ? `${visible.length}/${projects?.length ?? 0}`
                      : (projects?.length ?? 0)}
              </span>
            </h2>
          </div>

          {projects?.length ? (
            <div className="sv-fleet-controls">
              <div className="sv-status-pills" role="group" aria-label={t("dashboard.serviceStatus", "Service status")}>
                {(
                  [
                    { key: "all", label: t("dashboard.all", "All"), count: allLoadedServices.length + allLoadedWorkloads.length },
                    { key: "running", label: t("dashboard.running", "Running"), count: totalRunning },
                    ...(totalIssues > 0
                      ? [{ key: "issues" as const, label: t("dashboard.attention", "Attention"), count: totalIssues }]
                      : []),
                    ...(totalStopped > 0
                      ? [{ key: "stopped" as const, label: t("dashboard.stopped", "Stopped"), count: totalStopped }]
                      : []),
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={statusFilter === item.key}
                    className={`sv-status-pill ${statusFilter === item.key ? "is-active" : ""} ${item.key === "issues" ? "is-warn" : ""}`}
                    onClick={() => setStatusFilter(item.key)}
                  >
                    <span>{item.label}</span>
                    {complete ? <span className="sv-status-pill-count">{item.count}</span> : null}
                  </button>
                ))}
              </div>

              <div className="sv-view-toggle" role="group" aria-label={t("dashboard.servicesLayout", "Services layout")}>
                <button
                  type="button"
                  aria-label={t("dashboard.gridView", "Grid view")}
                  title={t("dashboard.compactGrid", "Compact grid")}
                  aria-pressed={viewMode === "grid"}
                  className={viewMode === "grid" ? "is-active" : ""}
                  onClick={() => updateViewMode("grid")}
                >
                  <LayoutGrid size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={t("dashboard.listView", "List view")}
                  title={t("dashboard.denseList", "Dense list")}
                  aria-pressed={viewMode === "list"}
                  className={viewMode === "list" ? "is-active" : ""}
                  onClick={() => updateViewMode("list")}
                >
                  <List size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {error ? (
          <div className="error-notice" role="alert">
            <CircleAlert size={17} />
            <span>{errorMessage(error)}</span>
          </div>
        ) : loading ? (
          <Skeleton kind="projects" label={t("dashboard.loadingProjects", "Loading projects")} />
        ) : projects?.length ? (
          <>
            {incidents.length > 0 ? (
              <div className="sv-incident-strip">
                <div className="sv-incident-head">
                  <span className="sv-incident-badge">
                    <CircleAlert size={13} aria-hidden="true" />
                    <span>
                      {incidents.length}{" "}
                      {incidents.length === 1
                        ? t("dashboard.failingWorkload", "failing workload")
                        : t("dashboard.failingWorkloads", "failing workloads")}
                    </span>
                  </span>
                </div>
                <div className="sv-incident-list">
                  {incidents.map((item) => {
                    const notice = incidentNotice[item.key];
                    const isRestarting = restartingKey === item.key && restartIncident.isPending;
                    return (
                      <div key={item.key} className="sv-incident-row">
                        <div className="sv-incident-info">
                          {item.kind === "service" ? (
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: item.id }}
                              className="sv-incident-name"
                            >
                              <span className="sv-incident-project">{item.projectName} /</span>{" "}
                              <strong>{item.name}</strong>
                            </Link>
                          ) : (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: item.projectId }}
                              search={{ tab: "compose", workload: item.id }}
                              className="sv-incident-name"
                            >
                              <span className="sv-incident-project">{item.projectName} /</span>{" "}
                              <strong>{item.name}</strong>
                            </Link>
                          )}
                          {item.lastError ? (
                            <span className="sv-incident-error" title={item.lastError}>
                              {item.lastError}
                            </span>
                          ) : null}
                          {notice ? (
                            <span className={`sv-incident-feedback ${notice.tone === "err" ? "is-err" : ""}`}>
                              {notice.text}
                            </span>
                          ) : null}
                        </div>
                        <div className="sv-incident-actions">
                          {item.kind === "service" ? (
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: item.id }}
                              search={{ tab: "logs" }}
                              className="sv-incident-btn"
                            >
                              <FileText size={12} aria-hidden="true" />
                              <span>{t("dashboard.logs", "Logs")}</span>
                            </Link>
                          ) : (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: item.projectId }}
                              search={{ tab: "compose", workload: item.id }}
                              className="sv-incident-btn"
                            >
                              <FileText size={12} aria-hidden="true" />
                              <span>{t("dashboard.logs", "Logs")}</span>
                            </Link>
                          )}
                          {item.canWrite ? (
                            <button
                              type="button"
                              className="sv-incident-btn is-restart"
                              disabled={isRestarting || item.deployedRevision === null}
                              onClick={() => restartIncident.mutate(item)}
                            >
                              <RotateCw size={12} aria-hidden="true" />
                              <span>
                                {isRestarting
                                  ? t("dashboard.restarting", "Restarting...")
                                  : t("dashboard.restart", "Restart")}
                              </span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="dashboard-project-list">
              {visible.map(({ project, result, allServices, allWorkloads, services, workloads }) => {
                const isCollapsed = collapsed.includes(project.id);
                const isEmpty = result.isSuccess && allServices.length === 0 && allWorkloads.length === 0;
                const visibleCount = services.length + workloads.length;
                const failedCount =
                  services.filter((svc) => svc.state === "failed").length +
                  workloads.filter((w) => w.state === "failed").length;
                return (
                  <section
                    className={`dashboard-project-group ${isCollapsed ? "is-collapsed" : ""} ${isEmpty ? "is-empty-project" : ""}`}
                    key={project.id}
                  >
                    <div className="dashboard-project-heading">
                      <div className="dashboard-project-heading-left">
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          className="dashboard-project-title-link"
                        >
                          <h3>{project.name}</h3>
                        </Link>
                        {result.isSuccess ? (
                          <span className="sv-project-count" aria-label={`${visibleCount} services`}>
                            {visibleCount}
                          </span>
                        ) : null}
                        {isCollapsed && failedCount > 0 ? (
                          <span className="sv-project-failed-pill">
                            {failedCount} {t("dashboard.failed", "failed")}
                          </span>
                        ) : null}
                      </div>

                      <div className="dashboard-project-meta">
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          search={{ tab: "settings" }}
                          className="icon-button sv-project-icon-btn"
                          title={`Settings for ${project.name}`}
                          aria-label={`Settings for ${project.name}`}
                        >
                          <Settings size={14} aria-hidden="true" />
                        </Link>
                        <button
                          type="button"
                          className="dashboard-collapse"
                          aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${project.name}`}
                          aria-expanded={!isCollapsed}
                          aria-controls={`project-services-${project.id}`}
                          onClick={() =>
                            updateCollapsed(
                              isCollapsed
                                ? collapsed.filter((id) => id !== project.id)
                                : [...collapsed, project.id],
                            )
                          }
                        >
                          <ChevronDown size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div
                      id={`project-services-${project.id}`}
                      className="dashboard-project-body"
                      hidden={isCollapsed}
                    >
                      {result.isPending ? (
                        <Skeleton kind="services" label={t("dashboard.loadingServices", "Loading services")} />
                      ) : result.error ? (
                        <div
                          className="dashboard-services-message dashboard-project-error"
                          role="alert"
                        >
                          <CircleAlert size={16} aria-hidden="true" />
                          <span>{errorMessage(result.error)}</span>
                          <button
                            className="button button-small"
                            onClick={() => void result.refetch()}
                          >
                            {t("common.tryAgain", "Try again")}
                          </button>
                        </div>
                      ) : visibleCount ? (
                        <div
                          className={
                            viewMode === "list"
                              ? "dashboard-services-list"
                              : "dashboard-services-grid"
                          }
                        >
                          {services.map((service) => {
                            const meta = serviceKindMeta(service);
                            const pendingDeploy = hasChanges(service);
                            const showErrorLine = service.state === "failed" && Boolean(service.lastError);
                            return (
                              <article
                                key={service.id}
                                className={`dashboard-service-entry ${viewMode === "list" ? "is-list-row" : ""} ${service.state === "failed" ? "has-failure" : ""}`}
                              >
                                <Link
                                  to="/services/$serviceId"
                                  params={{ serviceId: service.id }}
                                  className="dashboard-service-card"
                                >
                                  <span className="dashboard-service-identity">
                                    <ServiceBrandIcon service={service} size={22} />
                                    <span className="dashboard-service-title-stack">
                                      <span className="dashboard-service-name-row">
                                        <strong title={service.name}>{service.name}</strong>
                                        <span className="sr-only">{service.state.replaceAll("_", " ")}</span>
                                        {service.state === "failed" && !showErrorLine ? (
                                          <span className="sv-state-chip status-failed">
                                            {t("dashboard.failedChip", "Failed")}
                                          </span>
                                        ) : null}
                                        {service.state !== "running" && service.state !== "failed" ? (
                                          <span className={`sv-state-chip status-${service.state}`}>
                                            {service.state.replaceAll("_", " ")}
                                          </span>
                                        ) : null}
                                        {pendingDeploy && service.state !== "failed" ? (
                                          <span className="sv-state-chip status-pending" title="Pending deployment">
                                            <GitBranch size={10} aria-hidden="true" />
                                            Pending
                                          </span>
                                        ) : null}
                                      </span>
                                      {showErrorLine ? (
                                        <span
                                          className="dashboard-error-line is-static"
                                          title={service.lastError ?? undefined}
                                        >
                                          <CircleAlert size={11} aria-hidden="true" />
                                          <span>{service.lastError}</span>
                                        </span>
                                      ) : viewMode === "list" ? (
                                        <span className="dashboard-service-endpoint" title={meta.subtitle}>
                                          <span>{meta.subtitle}</span>
                                        </span>
                                      ) : null}
                                    </span>
                                  </span>

                                  {viewMode === "list" ? (
                                    <span className="dashboard-service-meta">
                                      <small className="dashboard-service-kind">
                                        {meta.label}
                                        {service.replicas > 1 ? ` · ${service.replicas}×` : ""}
                                      </small>
                                    </span>
                                  ) : null}
                                </Link>
                                <DashboardActions
                                  service={service}
                                  canWrite={!!project.canWrite}
                                  ingressPort={runtime.data?.ingressPort ?? 18080}
                                />
                              </article>
                            );
                          })}
                          {workloads.map((workload) => {
                            const meta = composeDisplayMeta(workload);
                            const pendingDeploy = composeHasChanges(workload);
                            const showErrorLine = workload.state === "failed" && Boolean(workload.lastError);
                            return (
                              <article
                                key={`compose-${workload.id}`}
                                className={`dashboard-service-entry ${viewMode === "list" ? "is-list-row" : ""} ${workload.state === "failed" ? "has-failure" : ""}`}
                              >
                                <Link
                                  to="/projects/$projectId"
                                  params={{ projectId: project.id }}
                                  search={{ tab: "compose", workload: workload.id }}
                                  className="dashboard-service-card"
                                >
                                  <span className="dashboard-service-identity">
                                    <ServiceBrandIcon
                                      kind={meta.iconKind}
                                      image={meta.iconImage}
                                      name={workload.name}
                                      status={meta.status}
                                      size={22}
                                    />
                                    <span className="dashboard-service-title-stack">
                                      <span className="dashboard-service-name-row">
                                        <strong title={workload.name}>{workload.name}</strong>
                                        <span className="sr-only">{workload.state.replaceAll("_", " ")}</span>
                                        {meta.dbSummary ? (
                                          <span className="sv-stack-chip" title={`Includes ${meta.dbSummary}`}>
                                            +{meta.dbSummary}
                                          </span>
                                        ) : null}
                                        {workload.state === "failed" && !showErrorLine ? (
                                          <span className="sv-state-chip status-failed">
                                            {t("dashboard.failedChip", "Failed")}
                                          </span>
                                        ) : null}
                                        {workload.state !== "running" && workload.state !== "failed" ? (
                                          <span className={`sv-state-chip status-${workload.state}`}>
                                            {workload.state.replaceAll("_", " ")}
                                          </span>
                                        ) : null}
                                        {pendingDeploy && workload.state !== "failed" ? (
                                          <span className="sv-state-chip status-pending" title="Pending deployment">
                                            <GitBranch size={10} aria-hidden="true" />
                                            Pending
                                          </span>
                                        ) : null}
                                      </span>
                                      {showErrorLine ? (
                                        <span
                                          className="dashboard-error-line is-static"
                                          title={workload.lastError ?? undefined}
                                        >
                                          <CircleAlert size={11} aria-hidden="true" />
                                          <span>{workload.lastError}</span>
                                        </span>
                                      ) : viewMode === "list" ? (
                                        <span className="dashboard-service-endpoint" title={meta.subtitle}>
                                          <span>{meta.subtitle}</span>
                                        </span>
                                      ) : null}
                                    </span>
                                  </span>

                                  {viewMode === "list" ? (
                                    <span className="dashboard-service-meta">
                                      <small className="dashboard-service-kind">{meta.kindLabel}</small>
                                    </span>
                                  ) : null}
                                </Link>
                                <ComposeQuickActions
                                  workload={workload}
                                  canWrite={!!project.canWrite}
                                  ingressPort={runtime.data?.ingressPort ?? 18080}
                                />
                              </article>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="dashboard-services-empty-row">
                          <p className="dashboard-services-message">
                            {allServices.length || allWorkloads.length
                              ? t("dashboard.noMatchingServices", "No services match the current filters.")
                              : t("dashboard.noServicesYet", "No services yet. Open the project to add one.")}
                          </p>
                          {!allServices.length && !allWorkloads.length ? (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: project.id }}
                              className="sv-empty-open-link"
                            >
                              <Plus size={13} aria-hidden="true" />
                              <span>{t("dashboard.addService", "Add service")}</span>
                            </Link>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </section>
                );
              })}
              {!visible.length ? (
                <div className="surface no-results">
                  <span>{t("dashboard.noMatchingProjects", "No projects or services match the current filters.")}</span>
                  {statusActive ? (
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => setStatusFilter("all")}
                    >
                      {t("dashboard.showAllServices", "Show all services")}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="empty-projects dashboard-empty surface">
            <Folder size={32} aria-hidden="true" />
            <h2>{t("dashboard.noProjectsYet", "No projects yet")}</h2>
            <p>
              {canCreate
                ? t(
                    "dashboard.emptyAdminDesc",
                    "Create a project to group your applications, then add a service to deploy.",
                  )
                : t("dashboard.emptyMemberDesc", "Ask an administrator to give you access to a project.")}
            </p>
            <ol className="dashboard-onboarding-steps">
              <li>{t("dashboard.onboardStep1", "1. Create a project")}</li>
              <li>{t("dashboard.onboardStep2", "2. Deploy a Docker image, Git repo, or Blueprint")}</li>
              <li>{t("dashboard.onboardStep3", "3. Attach HTTPS domains and backups")}</li>
            </ol>
            {canCreate ? (
              <button className="button button-primary" onClick={onCreate}>
                <Plus size={16} />
                {t("dashboard.createFirstProject", "Create your first project")}
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
