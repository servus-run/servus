import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Box,
  ChevronDown,
  CircleAlert,
  Database,
  Folder,
  FolderPlus,
  GitBranch,
  Globe2,
  LayoutGrid,
  List,
  PackagePlus,
  Plus,
  Settings,
} from "lucide-react";
import type { Project, RuntimeStatus, Service } from "../shared/types.js";
import type { WorkspaceOrdering } from "../shared/workspace-extras.js";
import { api, errorMessage } from "./api.js";
import { DashboardActions } from "./DashboardActions.js";
import { HostSparklines } from "./HostSparklines.js";
import { useI18n } from "./i18n.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import { Skeleton } from "./Skeleton.js";
import { applySavedOrder } from "./useReorderableList.js";
import "./DashboardAttention.css";

type StatusFilter = "all" | "running" | "issues" | "stopped";
type ViewMode = "grid" | "list";

const hasChanges = (service: Service) =>
  service.deployedRevision !== null &&
  service.revision !== service.deployedRevision;

const attention = (service: Service) =>
  service.state === "failed"
    ? 4
    : service.state === "unknown"
      ? 3
      : service.state === "pending"
        ? 2
        : service.state === "deploying" || hasChanges(service)
          ? 1
          : 0;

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
  const [localStatusFilter, setLocalStatusFilter] = useState<StatusFilter>("all");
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
      refetchInterval: 5_000,
    })),
  });
  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    refetchInterval: 15_000,
  });

  const query = search.trim().toLowerCase();
  const statusActive = statusFilter !== "all";
  const allLoadedServices = queries.flatMap((q) => q.data ?? []);
  const totalRunning = allLoadedServices.filter((s) => s.state === "running").length;
  const totalStopped = allLoadedServices.filter((s) => s.state === "stopped").length;
  const totalIssues = allLoadedServices.filter((s) => matchesStatusFilter(s, "issues")).length;

  const entries = (projects ?? []).map((project, index) => {
    const result = queries[index]!;
    const projectMatches = `${project.name} ${project.description}`
      .toLowerCase()
      .includes(query);
    const allServices = result.data ?? [];
    const savedServiceOrder = orderingQuery.data?.services?.[project.id];
    const services = allServices.filter((service) => {
      const textOk =
        !query ||
        projectMatches ||
        service.name.toLowerCase().includes(query) ||
        (service.hostname ?? "").toLowerCase().includes(query) ||
        service.image.toLowerCase().includes(query);
      return textOk && matchesStatusFilter(service, statusFilter);
    });
    if (savedServiceOrder?.length) {
      const ordered = applySavedOrder(services, savedServiceOrder);
      services.splice(0, services.length, ...ordered);
    } else {
      services.sort(
        (a, b) => attention(b) - attention(a) || a.name.localeCompare(b.name),
      );
    }
    const score = result.isError
      ? 5
      : services.reduce((max, service) => Math.max(max, attention(service)), 0);
    return { project, result, allServices, services, projectMatches, score };
  });

  const visible = entries.filter((entry) => {
    if (!entry.result.isSuccess) return true;
    if (statusActive) return entry.services.length > 0;
    return entry.services.length > 0 || entry.projectMatches;
  });
  const savedProjectOrder = orderingQuery.data?.projects;
  if (savedProjectOrder?.length) {
    const rank = new Map(savedProjectOrder.map((id, idx) => [id, idx]));
    visible.sort(
      (a, b) =>
        (rank.get(a.project.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.project.id) ?? Number.MAX_SAFE_INTEGER) ||
        b.score - a.score ||
        a.project.name.localeCompare(b.project.name),
    );
  } else {
    visible.sort(
      (a, b) => b.score - a.score || a.project.name.localeCompare(b.project.name),
    );
  }

  const complete =
    !loading && !error && queries.every((result) => result.isSuccess);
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
            {query ? "Search results" : t("nav.allProjects", "All projects")}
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
                <FolderPlus size={15} aria-hidden="true" /> New project
              </button>
            ) : null}
            {canCreateService && onCreateService ? (
              <button className="button button-primary" type="button" onClick={onCreateService}>
                <PackagePlus size={15} aria-hidden="true" /> New service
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
              Projects{" "}
              <span className="count-pill">
                {loading
                  ? "…"
                  : error || (filtered && !complete)
                    ? "—"
                    : filtered
                      ? `${visible.length}/${projects?.length ?? 0}`
                      : (projects?.length ?? 0)}
              </span>
            </h2>
          </div>

          {projects?.length ? (
            <div className="sv-fleet-controls">
              <div className="sv-status-pills" role="group" aria-label="Service status">
                {(
                  [
                    { key: "all", label: "All", count: allLoadedServices.length },
                    { key: "running", label: "Running", count: totalRunning },
                    ...(totalIssues > 0
                      ? [{ key: "issues" as const, label: "Attention", count: totalIssues }]
                      : []),
                    ...(totalStopped > 0
                      ? [{ key: "stopped" as const, label: "Stopped", count: totalStopped }]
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

              <div className="sv-view-toggle" role="group" aria-label="Services layout">
                <button
                  type="button"
                  aria-label="Grid view"
                  title="Compact grid"
                  aria-pressed={viewMode === "grid"}
                  className={viewMode === "grid" ? "is-active" : ""}
                  onClick={() => updateViewMode("grid")}
                >
                  <LayoutGrid size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="List view"
                  title="Dense list"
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
          <Skeleton kind="projects" label="Loading projects" />
        ) : projects?.length ? (
          <div className="dashboard-project-list">
            {visible.map(({ project, result, allServices, services }) => {
              const isCollapsed = collapsed.includes(project.id);
              const isEmpty = result.isSuccess && allServices.length === 0;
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
                        <span className="sv-project-folder-icon" aria-hidden="true">
                          <Folder size={14} />
                        </span>
                        <h3>{project.name}</h3>
                      </Link>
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
                      <Skeleton kind="services" label="Loading services" />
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
                          Try again
                        </button>
                      </div>
                    ) : services.length ? (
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
                                    ) : (
                                      <span className="dashboard-service-endpoint" title={meta.subtitle}>
                                        {meta.subtitleKind === "domain" ? (
                                          <Globe2 size={11} aria-hidden="true" />
                                        ) : meta.subtitleKind === "database" ? (
                                          <Database size={11} aria-hidden="true" />
                                        ) : (
                                          <Box size={11} aria-hidden="true" />
                                        )}
                                        <span>{meta.subtitle}</span>
                                      </span>
                                    )}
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
                      </div>
                    ) : (
                      <div className="dashboard-services-empty-row">
                        <p className="dashboard-services-message">
                          {result.data?.length
                            ? "No services match the current filters."
                            : "No services yet. Open the project to add one."}
                        </p>
                        {!result.data?.length ? (
                          <Link
                            to="/projects/$projectId"
                            params={{ projectId: project.id }}
                            className="sv-empty-open-link"
                          >
                            <Plus size={13} aria-hidden="true" />
                            <span>Add service</span>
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
                <span>No projects or services match the current filters.</span>
                {statusActive ? (
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => setStatusFilter("all")}
                  >
                    Show all services
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="empty-projects surface">
            <Folder size={32} aria-hidden="true" />
            <h2>No projects yet</h2>
            <p>
              {canCreate
                ? "Create a project to group your applications, then add a service to deploy."
                : "Ask an administrator to give you access to a project."}
            </p>
            {canCreate ? (
              <button className="button button-primary" onClick={onCreate}>
                <Plus size={16} />
                Create your first project
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
