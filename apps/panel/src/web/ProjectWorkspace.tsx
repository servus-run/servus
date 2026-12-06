import { lazy, Suspense, useContext, useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeft,
  Box,
  CircleAlert,
  ExternalLink,
  FileText,
  FolderPlus,
  GitBranch,
  Layers,
  LayoutGrid,
  List,
  Network,
  Plus,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import type { ComposeWorkload } from "../shared/compose.js";
import { parseBlueprintStackMeta } from "../shared/blueprint-stack.js";
import type { Project, Service } from "../shared/types.js";
import { api } from "./api.js";
import {
  composeAttention,
  composeDisplayMeta,
  composeHasChanges,
  composeHasDatabases,
  composeMatchesText,
  composePrimaryUrl,
  composeServiceStatus,
  composeShortTag,
  fetchComposeWorkloadsSafe,
  matchesComposeStatus,
} from "./compose-display.js";
import { DashboardActions } from "./DashboardActions.js";
import { DashboardOverview } from "./DashboardOverview.js";
import { useI18n } from "./i18n.js";
import { notifyProjectCreated } from "./notifications.js";
import { ProjectSettings } from "./ServiceFeatures.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import { SideDrawer } from "./SideDrawer.js";
import { Skeleton } from "./Skeleton.js";
import { applySavedOrder, useReorderableList } from "./useReorderableList.js";
import {
  ErrorNotice,
  parseEnumParam,
  parseStringParam,
  ProjectSearchContext,
  SERVICE_KIND_FILTERS,
  SERVICE_STATUS_FILTERS,
  Spinner,
  useAuth,
  useProjects,
  useRuntime,
  useUserPreferences,
  useWorkspaceOrdering,
  type ServiceKindFilter,
  type ServiceStatusFilter,
  type ServiceViewMode,
} from "./workspace-shared.js";

const ActivityFeed = lazy(() => import("./ActivityPage.js").then((m) => ({ default: m.ActivityFeed })));
const CreateService = lazy(() => import("./ServiceCreate.js").then((m) => ({ default: m.CreateService })));
const ComposeProjects = lazy(() => import("./ComposeProjects.js").then((m) => ({ default: m.ComposeProjects })));
const TemplateProjects = lazy(() => import("./TemplateProjects.js").then((m) => ({ default: m.TemplateProjects })));
const ProjectMigrationSection = lazy(() => import("./ProjectTransferAndModules.js").then((m) => ({ default: m.ProjectMigrationSection })));
const ProjectExtras = lazy(() => import("./ProjectExtras.js").then((m) => ({ default: m.ProjectExtras })));

const PROJECT_NAME_PRESETS = ["production", "staging", "internal", "sandbox"] as const;

export type ProjectTab = "services" | "compose" | "templates" | "settings" | "environment" | "activity" | "migration";
export const PROJECT_TABS: readonly ProjectTab[] = ["services", "compose", "templates", "settings", "environment", "activity", "migration"];

export function CreateProject({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const trimmedName = name.trim();
  const mutation = useMutation({
    mutationFn: () =>
      api<Project>("/projects", {
        method: "POST",
        body: { name: trimmedName },
      }),
    onSuccess: (project) => {
      notifyProjectCreated();
      void client.invalidateQueries({ queryKey: ["projects"] });
      onClose();
      void navigate({
        to: "/projects/$projectId",
        params: { projectId: project.id },
      });
    },
  });
  return (
    <SideDrawer
      size="sm"
      icon={<FolderPlus size={17} />}
      title="Create a project"
      description="Give related applications a place to work together."
      onClose={onClose}
    >
      <form
        className="sv-side-drawer-form"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <div className="sv-side-drawer-body">
          <div className="sv-side-drawer-block">
            <div className="sv-side-drawer-block-head">
              <span className="sv-side-drawer-block-label">Project identity</span>
              <span
                className={`sv-side-drawer-block-pill${trimmedName ? " is-accent" : ""}`}
                title="Project identifier"
              >
                {trimmedName || "project-slug"}
              </span>
            </div>
            <label>
              Project name
              <input
                autoFocus
                name="name"
                className="mono"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. production"
                pattern="[a-z0-9][a-z0-9-]*"
                required
                maxLength={63}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
              <small>Use lowercase letters, numbers, and hyphens.</small>
            </label>
            <div className="sv-side-drawer-chips" role="group" aria-label="Suggested names">
              <span className="sv-side-drawer-chips-label">Quick pick:</span>
              {PROJECT_NAME_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="sv-side-drawer-chip"
                  aria-pressed={trimmedName === preset}
                  onClick={() => setName(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <div className="sv-side-drawer-note">
            <Network size={16} aria-hidden="true" />
            <span>
              Each project receives an isolated Docker network where its applications and private
              databases reach each other by service name.
            </span>
          </div>
          <ErrorNotice error={mutation.error} />
        </div>
        <div className="sv-side-drawer-footer">
          <div className="sv-side-drawer-footer-actions">
            <button
              className="button"
              type="button"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              className="button button-primary"
              type="submit"
              disabled={mutation.isPending}
            >
              {mutation.isPending ? (
                <Spinner label="Creating" />
              ) : (
                <>
                  <Plus size={16} />
                  Create project
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </SideDrawer>
  );
}

export function Dashboard() {
  const { user } = useAuth();
  const { preferences, updatePreferences } = useUserPreferences();
  const projects = useProjects();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const statusFilterParam = parseEnumParam(rawSearch?.status, SERVICE_STATUS_FILTERS);
  const queryFilterParam = parseStringParam(rawSearch?.q);
  const search = useContext(ProjectSearchContext);
  const [showCreate, setShowCreate] = useState(false);
  const [showCreateService, setShowCreateService] = useState(false);
  const writableProjects = (projects.data ?? []).filter((project) => project.canWrite === true);
  return (
    <>
      <DashboardOverview
        projects={projects.data}
        loading={projects.isPending}
        error={projects.error}
        userId={user.id}
        canCreate={user.role === "admin"}
        canCreateService={writableProjects.length > 0}
        statusFilter={statusFilterParam ?? "all"}
        onStatusFilterChange={(next) => {
          void navigate({
            to: "/",
            search: {
              q: queryFilterParam,
              status: next === "all" ? undefined : next,
            },
            replace: true,
            resetScroll: false,
          });
        }}
        preferredViewMode={preferences?.dashboardView}
        onViewModeChange={(next) => updatePreferences({ dashboardView: next })}
        search={search}
        onCreate={() => setShowCreate(true)}
        onCreateService={() => setShowCreateService(true)}
      />
      {showCreate ? <CreateProject onClose={() => setShowCreate(false)} /> : null}
      {showCreateService && writableProjects.length > 0 ? (
        <Suspense fallback={null}>
          <CreateService
            projectId={writableProjects[0]!.id}
            projects={writableProjects}
            admin={user.role === "admin"}
            serviceNames={[]}
            onClose={() => setShowCreateService(false)}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export function ProjectContextSidebar({
  projectId,
  projectName,
  services,
  composeWorkloads = [],
  activeServiceId,
  activeWorkloadId,
  canWrite,
  onAddService,
  children,
}: {
  projectId?: string;
  projectName?: string;
  services: Service[];
  composeWorkloads?: ComposeWorkload[];
  activeServiceId?: string;
  activeWorkloadId?: string;
  canWrite: boolean;
  onAddService?: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [sidebarFilter, setSidebarFilter] = useState("");
  const { ordering, saveOrdering } = useWorkspaceOrdering();
  const safeServices = applySavedOrder(
    Array.isArray(services) ? services : [],
    projectId ? ordering?.services?.[projectId] : undefined,
  );
  const safeWorkloads = Array.isArray(composeWorkloads) ? composeWorkloads : [];
  const normalizedFilter = sidebarFilter.trim().toLowerCase();
  const {
    orderedItems: orderedServices,
    announcement: serviceOrderAnnouncement,
    getListProps: getServiceListProps,
    getItemProps: getServiceDragItemProps,
  } = useReorderableList({
    items: safeServices,
    enabled: canWrite && Boolean(projectId) && !normalizedFilter,
    labelOf: (svc) => svc.name,
    onCommit: (orderedIds) => {
      if (projectId) saveOrdering.mutate({ scope: "services", parentId: projectId, orderedIds });
    },
  });
  const filteredServices = normalizedFilter
    ? orderedServices.filter(
        (svc) =>
          svc.name.toLowerCase().includes(normalizedFilter) ||
          (svc.kind ?? "app").toLowerCase().includes(normalizedFilter),
      )
    : orderedServices;
  const filteredWorkloads = normalizedFilter
    ? safeWorkloads.filter((w) => composeMatchesText(w, normalizedFilter))
    : safeWorkloads;
  return (
    <aside className="sv-context-sidebar" aria-label="Project navigation">
      <div className="sv-context-section-head">
        <span className="sv-context-section-label">{t("nav.services", "Services")}</span>
        {canWrite && onAddService ? (
          <button
            type="button"
            className="sv-context-add-btn"
            onClick={onAddService}
            aria-label="Create service in project"
            title="Create service"
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <Link to="/" className="sv-context-service-item sv-context-back-btn">
        <ArrowLeft size={14} className="sv-context-back-icon" aria-hidden="true" />
        <span className="truncate">{t("nav.allProjects", "All projects")}</span>
        {projectName ? (
          <span className="sv-context-back-project" title={projectName}>
            {projectName}
          </span>
        ) : null}
      </Link>

      <div className="sv-context-divider" />

      {safeServices.length + safeWorkloads.length >= 6 ? (
        <div className="sv-context-filter">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={sidebarFilter}
            onChange={(event) => setSidebarFilter(event.target.value)}
            placeholder="Filter services..."
            aria-label="Filter project services"
          />
        </div>
      ) : null}

      <div className="sv-sr-only" role="status" aria-live="polite">
        {serviceOrderAnnouncement}
      </div>

      <div className="sv-context-service-list sv-drag-list" {...getServiceListProps()}>
        {filteredServices.length || filteredWorkloads.length ? (
          <>
            {filteredServices.map((svc, idx) => (
              <div
                key={svc.id}
                className="sv-drag-item"
                {...getServiceDragItemProps(svc, idx)}
              >
                <Link
                  to="/services/$serviceId"
                  params={{ serviceId: svc.id }}
                  viewTransition={false}
                  draggable={false}
                  className={`sv-context-service-item ${activeServiceId === svc.id ? "is-active" : ""}`}
                >
                  <span className={`sv-dot status-dot-${svc.state}`} aria-hidden="true" />
                  <span className="truncate">{svc.name}</span>
                  {svc.kind && svc.kind !== "app" ? (
                    <span className="sv-context-service-kind" aria-hidden="true">
                      {svc.kind === "postgres"
                        ? "pg"
                        : svc.kind === "mariadb"
                          ? "mdb"
                          : svc.kind === "mongodb"
                            ? "mongo"
                            : svc.kind}
                    </span>
                  ) : null}
                </Link>
              </div>
            ))}
            {filteredWorkloads.map((workload) => (
              <div key={`stack-${workload.id}`} className="sv-context-stack-group">
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: workload.projectId }}
                  search={{ tab: "compose", workload: workload.id }}
                  viewTransition={false}
                  draggable={false}
                  className={`sv-context-service-item ${activeWorkloadId === workload.id ? "is-active" : ""}`}
                >
                  <span
                    className={`sv-dot status-dot-${composeServiceStatus(workload.state)}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{workload.name}</span>
                  <span className="sv-context-service-kind" aria-hidden="true">
                    stack
                  </span>
                </Link>
                {workload.services?.length ? (
                  <div className="sv-context-stack-subitems">
                    {workload.services.map((svc) => (
                      <Link
                        key={`${workload.id}-${svc.name}`}
                        to="/projects/$projectId"
                        params={{ projectId: workload.projectId }}
                        search={{ tab: "compose", workload: workload.id }}
                        viewTransition={false}
                        className="sv-context-stack-subitem"
                      >
                        <ServiceBrandIcon
                          kind={svc.kind}
                          image={svc.image ?? undefined}
                          name={svc.name}
                          status={composeServiceStatus(workload.state)}
                          size={13}
                        />
                        <span className="truncate">{svc.name}</span>
                        {svc.kind !== "app" ? (
                          <span className="sv-context-service-kind" aria-hidden="true">
                            {composeShortTag(svc.kind)}
                          </span>
                        ) : null}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </>
        ) : (
          <p className="sidebar-hint" style={{ paddingInline: 8, margin: "4px 0" }}>
            {safeServices.length || safeWorkloads.length ? "No matching services" : "No services yet"}
          </p>
        )}
      </div>

      {children ? (
        <>
          <hr className="sv-context-divider" />
          {children}
        </>
      ) : null}
    </aside>
  );
}

export function ProjectPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const { preferences, updatePreferences } = useUserPreferences();
  const { projectId } = useParams({ strict: false });
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const requestedTab = parseEnumParam(rawSearch?.tab, PROJECT_TABS);
  const urlQuery = parseStringParam(rawSearch?.q);
  const urlStatus = parseEnumParam(rawSearch?.status, SERVICE_STATUS_FILTERS);
  const urlKind = parseEnumParam(rawSearch?.kind, SERVICE_KIND_FILTERS);
  const requestedWorkload = parseStringParam(rawSearch?.workload);

  const navigate = useNavigate();
  const projects = useProjects();
  const project = projects.data?.find((item) => item.id === projectId);
  const [create, setCreate] = useState(false);
  const [serviceFilter, setServiceFilter] = useState(urlQuery ?? "");
  useEffect(() => {
    setServiceFilter(urlQuery ?? "");
  }, [urlQuery]);
  const statusFilter: "all" | ServiceStatusFilter = urlStatus ?? "all";
  const kindFilter: "all" | ServiceKindFilter = urlKind ?? "all";
  const [savedViewMode, setSavedViewMode] = useState<ServiceViewMode>(() => {
    if (preferences?.projectServicesView) return preferences.projectServicesView;
    try {
      return localStorage.getItem(`servus-project-services-view:${user.id}`) === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  const viewMode: ServiceViewMode = preferences?.projectServicesView ?? savedViewMode;
  const updateProjectSearch = (patch: {
    q?: string | undefined;
    status?: ServiceStatusFilter | undefined;
    kind?: ServiceKindFilter | undefined;
  }) => {
    if (!projectId) return;
    void navigate({
      to: "/projects/$projectId",
      params: { projectId },
      search: {
        tab: requestedTab,
        q: "q" in patch ? patch.q : urlQuery,
        status: "status" in patch ? patch.status : urlStatus,
        kind: "kind" in patch ? patch.kind : urlKind,
      },
      replace: true,
      resetScroll: false,
    });
  };
  const setStatusFilter = (next: "all" | ServiceStatusFilter) =>
    updateProjectSearch({ status: next === "all" ? undefined : next });
  const setKindFilter = (next: "all" | ServiceKindFilter) =>
    updateProjectSearch({ kind: next === "all" ? undefined : next });
  const updateServiceFilter = (next: string) => {
    setServiceFilter(next);
    updateProjectSearch({ q: next.trim() ? next : undefined });
  };

  const runtime = useRuntime();

  const resolvedView: "services" | "templates" | "settings" | "activity" =
    requestedTab === "templates" || requestedTab === "compose"
      ? "templates"
      : requestedTab === "settings" || requestedTab === "environment" || requestedTab === "migration"
        ? "settings"
        : requestedTab === "activity"
          ? "activity"
          : "services";

  const [catalogSubTab, setCatalogSubTab] = useState<"templates" | "compose">(
    requestedTab === "compose" ? "compose" : "templates",
  );

  useEffect(() => {
    if (requestedTab === "compose") setCatalogSubTab("compose");
    else if (requestedTab === "templates") setCatalogSubTab("templates");
  }, [requestedTab]);

  const services = useQuery({
    queryKey: ["services", projectId],
    queryFn: () => api<Service[]>(`/projects/${projectId}/services`),
    enabled: !!projectId,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const list = query.state.data;
      return Array.isArray(list) && list.some((s) => s.state === "deploying" || s.state === "pending")
        ? 2_000
        : 8_000;
    },
    refetchIntervalInBackground: false,
  });
  const composeWorkloads = useQuery({
    queryKey: ["compose-project", projectId],
    queryFn: ({ signal }) => fetchComposeWorkloadsSafe(projectId!, signal),
    enabled: !!projectId,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const list = query.state.data;
      return Array.isArray(list) && list.some((w) => w.state === "pending") ? 2_000 : 8_000;
    },
    refetchIntervalInBackground: false,
    retry: false,
  });

  const allServices = services.data ?? [];
  const allWorkloads = Array.isArray(composeWorkloads.data) ? composeWorkloads.data : [];
  const totalServicesCount = allServices.length + allWorkloads.length;
  const runningCount =
    allServices.filter((s) => s.state === "running").length +
    allWorkloads.filter((w) => w.state === "running").length;
  const stoppedCount =
    allServices.filter((s) => s.state === "stopped").length +
    allWorkloads.filter((w) => w.state === "stopped").length;
  const issuesCount =
    allServices.filter(
      (s) =>
        s.state === "failed" ||
        s.state === "unknown" ||
        s.state === "pending" ||
        (s.deployedRevision !== null && s.revision !== s.deployedRevision),
    ).length + allWorkloads.filter((w) => matchesComposeStatus(w, "issues")).length;
  const hasApps =
    allServices.some((s) => !s.kind || s.kind === "app") ||
    allWorkloads.some(
      (w) => !w.services?.length || w.services.some((svc) => svc.kind === "app"),
    );
  const hasDbs =
    allServices.some((s) => s.kind && s.kind !== "app") ||
    allWorkloads.some(composeHasDatabases);

  const filterNeedle = serviceFilter.trim().toLowerCase();
  const { ordering: projectOrdering } = useWorkspaceOrdering();
  const savedProjectServiceOrder = projectId ? projectOrdering?.services?.[projectId] : undefined;
  const filteredServices = allServices
    .filter((s) => {
      const textOk =
        !filterNeedle ||
        s.name.toLowerCase().includes(filterNeedle) ||
        (s.hostname ?? "").toLowerCase().includes(filterNeedle) ||
        s.image.toLowerCase().includes(filterNeedle) ||
        (s.kind ?? "app").toLowerCase().includes(filterNeedle);
      if (!textOk) return false;
      if (kindFilter === "app" && s.kind && s.kind !== "app") return false;
      if (kindFilter === "db" && (!s.kind || s.kind === "app")) return false;
      if (statusFilter === "running") return s.state === "running";
      if (statusFilter === "stopped") return s.state === "stopped";
      if (statusFilter === "issues") {
        return (
          s.state === "failed" ||
          s.state === "unknown" ||
          s.state === "pending" ||
          (s.deployedRevision !== null && s.revision !== s.deployedRevision)
        );
      }
      return true;
    })
    .sort((a, b) => {
      const rank = (s: Service) => (s.state === "failed" ? 3 : s.state === "unknown" ? 2 : s.state === "deploying" ? 1 : 0);
      const diff = rank(b) - rank(a);
      if (diff !== 0) return diff;
      if (savedProjectServiceOrder?.length) {
        const ai = savedProjectServiceOrder.indexOf(a.id);
        const bi = savedProjectServiceOrder.indexOf(b.id);
        const ar = ai === -1 ? Number.MAX_SAFE_INTEGER : ai;
        const br = bi === -1 ? Number.MAX_SAFE_INTEGER : bi;
        if (ar !== br) return ar - br;
      }
      return a.name.localeCompare(b.name);
    });
  const filteredWorkloads = allWorkloads
    .filter((w) => {
      if (!composeMatchesText(w, filterNeedle)) return false;
      if (kindFilter === "app" && w.services?.length && !w.services.some((svc) => svc.kind === "app")) {
        return false;
      }
      if (kindFilter === "db" && !composeHasDatabases(w)) return false;
      return matchesComposeStatus(w, statusFilter);
    })
    .sort((a, b) => composeAttention(b) - composeAttention(a) || a.name.localeCompare(b.name));

  const setPersistedView = (next: ServiceViewMode) => {
    setSavedViewMode(next);
    updatePreferences({ projectServicesView: next });
  };

  const openView = (next: "services" | "templates" | "settings" | "activity") => {
    if (!projectId) return;
    void navigate({
      to: "/projects/$projectId",
      params: { projectId },
      search: next === "services" ? {} : { tab: next },
      viewTransition: false,
      resetScroll: false,
    });
  };

  return (
    <div className="sv-dual-layout">
      <ProjectContextSidebar
        projectId={projectId}
        projectName={project?.name}
        services={allServices}
        composeWorkloads={allWorkloads}
        activeWorkloadId={
          resolvedView === "templates" && catalogSubTab === "compose"
            ? requestedWorkload
            : undefined
        }
        canWrite={project?.canWrite === true}
        onAddService={() => setCreate(true)}
      />

      <div className="sv-context-sheet">
        <div className="sv-context-sheet-inner">
          <div className="sv-service-header">
            <h1 className="sv-service-crumb-title">
              <Link to="/projects/$projectId" params={{ projectId: projectId! }}>
                {project?.name ?? "Project"}
              </Link>
              {resolvedView === "templates" ? (
                <>
                  <span className="sv-service-crumb-sep">/</span>
                  <span>
                    {catalogSubTab === "compose" ? t("nav.compose", "Compose") : t("nav.templates", "Templates")}
                  </span>
                </>
              ) : resolvedView === "activity" ? (
                <>
                  <span className="sv-service-crumb-sep">/</span>
                  <span>{t("nav.activity", "Activity")}</span>
                </>
              ) : resolvedView === "settings" ? (
                <>
                  <span className="sv-service-crumb-sep">/</span>
                  <span>{t("nav.settings", "Settings")}</span>
                </>
              ) : null}
            </h1>

            <div className="sv-service-top-actions">
              {project?.canWrite ? (
                <button
                  type="button"
                  className={resolvedView === "services" ? "button button-primary" : "button"}
                  onClick={() => setCreate(true)}
                >
                  <Plus size={15} aria-hidden="true" />
                  {t("project.newService", "New service")}
                </button>
              ) : null}
              <button
                type="button"
                aria-pressed={resolvedView === "templates"}
                className={resolvedView === "templates" ? "button sv-header-btn-active" : "button"}
                onClick={() => openView(resolvedView === "templates" ? "services" : "templates")}
              >
                <Sparkles size={15} aria-hidden="true" />
                {t("nav.templates", "Templates")}
              </button>
              <button
                type="button"
                aria-pressed={resolvedView === "activity"}
                className={resolvedView === "activity" ? "button sv-header-btn-active" : "button"}
                onClick={() => openView(resolvedView === "activity" ? "services" : "activity")}
              >
                <Activity size={15} aria-hidden="true" />
                {t("nav.activity", "Activity")}
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t("project.settings", "Project settings")}
                title={t("project.settings", "Project settings")}
                aria-pressed={resolvedView === "settings"}
                onClick={() => openView(resolvedView === "settings" ? "services" : "settings")}
              >
                <Settings size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          {resolvedView === "services" ? (
            <div className="sv-project-services-wrap">
              <ErrorNotice error={services.error || composeWorkloads.error} />
              {services.isPending && composeWorkloads.isPending ? (
                <Skeleton kind="table" label="Loading services" />
              ) : (services.error && composeWorkloads.error) ? null : totalServicesCount ? (
                <>
                  <div className="sv-project-toolbar">
                    <div className="sv-project-search">
                      <Search size={14} aria-hidden="true" />
                      <input
                        type="search"
                        value={serviceFilter}
                        onChange={(event) => updateServiceFilter(event.target.value)}
                        placeholder={`Filter ${totalServicesCount} services by name, image, domain...`}
                        aria-label="Filter services in project"
                      />
                    </div>

                    <div className="sv-project-toolbar-right">
                      <div className="sv-status-pills" role="group" aria-label="Filter by status">
                        {(
                          [
                            { key: "all", label: "All", count: totalServicesCount },
                            { key: "running", label: "Running", count: runningCount },
                            ...(issuesCount > 0
                              ? [{ key: "issues" as const, label: "Attention", count: issuesCount }]
                              : []),
                            ...(stoppedCount > 0
                              ? [{ key: "stopped" as const, label: "Stopped", count: stoppedCount }]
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
                            <span className="sv-status-pill-count">{item.count}</span>
                          </button>
                        ))}
                      </div>

                      {hasApps && hasDbs ? (
                        <div className="sv-status-pills" role="group" aria-label="Filter by type">
                          {(
                            [
                              { key: "all", label: "All types" },
                              { key: "app", label: "Apps" },
                              { key: "db", label: "Databases" },
                            ] as const
                          ).map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              aria-pressed={kindFilter === item.key}
                              className={`sv-status-pill ${kindFilter === item.key ? "is-active" : ""}`}
                              onClick={() => setKindFilter(item.key)}
                            >
                              <span>{item.label}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}

                      <div className="sv-view-toggle" role="group" aria-label="Services layout">
                        <button
                          type="button"
                          aria-label="List view"
                          title="Dense table"
                          aria-pressed={viewMode === "list"}
                          className={viewMode === "list" ? "is-active" : ""}
                          onClick={() => setPersistedView("list")}
                        >
                          <List size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Grid view"
                          title="Compact cards"
                          aria-pressed={viewMode === "grid"}
                          className={viewMode === "grid" ? "is-active" : ""}
                          onClick={() => setPersistedView("grid")}
                        >
                          <LayoutGrid size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {!filteredServices.length && !filteredWorkloads.length ? (
                    <div className="surface no-results">
                      <span>No services match the current filters.</span>
                      <button
                        type="button"
                        className="button button-small"
                        onClick={() => {
                          setServiceFilter("");
                          updateProjectSearch({ q: undefined, status: undefined, kind: undefined });
                        }}
                      >
                        Clear filters
                      </button>
                    </div>
                  ) : viewMode === "grid" ? (
                    <div className="dashboard-services-grid sv-project-cards-grid">
                      {filteredServices.map((service) => {
                        const pendingDeploy =
                          service.deployedRevision !== null && service.revision !== service.deployedRevision;
                        const showErrorLine = service.state === "failed" && Boolean(service.lastError);
                        const stackMeta = parseBlueprintStackMeta(service.notes);
                        return (
                          <article
                            key={service.id}
                            className={`dashboard-service-entry ${service.state === "failed" ? "has-failure" : ""}`}
                          >
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: service.id }}
                              viewTransition={false}
                              className="dashboard-service-card"
                            >
                              <span className="dashboard-service-identity">
                                <ServiceBrandIcon service={service} size={22} />
                                <span className="dashboard-service-title-stack">
                                  <span className="dashboard-service-name-row">
                                    <strong title={service.name}>{service.name}</strong>
                                    <span className="sr-only">{service.state.replaceAll("_", " ")}</span>
                                    {stackMeta ? (
                                      <span
                                        className="sv-stack-chip"
                                        title={`Blueprint stack: ${stackMeta.blueprintName ?? stackMeta.blueprintId} (${stackMeta.stackId})`}
                                      >
                                        {stackMeta.blueprintName ?? stackMeta.blueprintId}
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
                                    <span className="dashboard-error-line is-static" title={service.lastError ?? undefined}>
                                      <CircleAlert size={11} aria-hidden="true" />
                                      <span>{service.lastError}</span>
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                            </Link>
                            <DashboardActions
                              service={service}
                              canWrite={project?.canWrite === true}
                              ingressPort={runtime.data?.ingressPort ?? 18080}
                            />
                          </article>
                        );
                      })}
                      {filteredWorkloads.map((workload) => {
                        const meta = composeDisplayMeta(workload);
                        const pendingDeploy = composeHasChanges(workload);
                        const showErrorLine = workload.state === "failed" && Boolean(workload.lastError);
                        const openUrl = composePrimaryUrl(workload, runtime.data?.ingressPort ?? 18080);
                        return (
                          <article
                            key={`compose-${workload.id}`}
                            className={`dashboard-service-entry ${workload.state === "failed" ? "has-failure" : ""}`}
                          >
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: workload.projectId }}
                              search={{ tab: "compose", workload: workload.id }}
                              viewTransition={false}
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
                                    <span className="dashboard-error-line is-static" title={workload.lastError ?? undefined}>
                                      <CircleAlert size={11} aria-hidden="true" />
                                      <span>{workload.lastError}</span>
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                            </Link>
                            {openUrl ? (
                              <div className="dashboard-action-area">
                                <a
                                  href={openUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="dashboard-action-trigger"
                                  aria-label={`Open ${workload.name}`}
                                  title={`Open ${meta.primaryDomain?.hostname ?? workload.name}`}
                                >
                                  <ExternalLink size={14} aria-hidden="true" />
                                </a>
                              </div>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="sv-framed-card sv-dense-services-card">
                      <div className="sv-dense-table-head">
                        <span>Service</span>
                        <span>Source / Image</span>
                        <span>Status</span>
                        <span>Runtime</span>
                        <span className="sv-dense-col-end">Actions</span>
                      </div>
                      <div className="sv-dense-table-body">
                        {filteredServices.map((service) => {
                          const kind = service.kind ?? "app";
                          const primaryDomain =
                            service.domains?.find((d) => d.primary)?.hostname ??
                            service.domains?.[0]?.hostname ??
                            (service.hostname && !service.hostname.endsWith(".internal") ? service.hostname : null);
                          const sourceSummary =
                            service.source?.type === "git"
                              ? `Git · ${service.source.branch}`
                              : service.source?.type === "dockerfile"
                                ? "Inline Dockerfile"
                                : service.source?.type === "upload"
                                  ? `Upload · ${service.source.filename ?? "archive"}`
                                  : service.image;
                          const pendingDeploy =
                            service.deployedRevision !== null && service.revision !== service.deployedRevision;
                          const stackMeta = parseBlueprintStackMeta(service.notes);
                          return (
                            <article
                              key={service.id}
                              className={`sv-dense-service-row ${service.state === "failed" ? "has-failure" : ""}`}
                            >
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: service.id }}
                                viewTransition={false}
                                className="sv-dense-row-link"
                              >
                                <ServiceBrandIcon service={service} size={19} />
                                <span className="sv-dense-row-name">
                                  <strong title={service.name}>{service.name}</strong>
                                  <small title={primaryDomain ?? service.hostname}>
                                    {primaryDomain ?? (kind === "app" ? "Internal" : `${kind} · :${service.port}`)}
                                  </small>
                                </span>
                              </Link>

                              <span className="sv-dense-row-source sv-dense-row-source-stack mono truncate" title={sourceSummary}>
                                <span className="mono truncate">{sourceSummary}</span>
                                {stackMeta ? (
                                  <span className="sv-stack-chip" title={`Blueprint stack: ${stackMeta.blueprintName ?? stackMeta.blueprintId} (${stackMeta.stackId})`}>
                                    {stackMeta.blueprintName ?? stackMeta.blueprintId}
                                  </span>
                                ) : null}
                              </span>

                              <span className="sv-dense-row-status">
                                <span className={`badge status-${service.state}`}>
                                  <span className="status-dot" />
                                  {service.state.replaceAll("_", " ")}
                                </span>
                                {pendingDeploy ? (
                                  <span className="sv-dense-pending" title="Pending deployment">
                                    <GitBranch size={12} aria-hidden="true" />
                                  </span>
                                ) : null}
                              </span>

                              <span className="sv-dense-row-runtime mono">
                                {service.replicas}x · r{service.revision}
                              </span>

                              <div className="sv-dense-row-actions">
                                <Link
                                  to="/services/$serviceId"
                                  params={{ serviceId: service.id }}
                                  search={{ tab: "logs" }}
                                  viewTransition={false}
                                  className="sv-row-quick-btn"
                                  title={`Logs for ${service.name}`}
                                  aria-label={`Logs for ${service.name}`}
                                >
                                  <FileText size={14} aria-hidden="true" />
                                </Link>
                                <DashboardActions
                                  service={service}
                                  canWrite={project?.canWrite === true}
                                  ingressPort={runtime.data?.ingressPort ?? 18080}
                                />
                              </div>
                            </article>
                          );
                        })}
                        {filteredWorkloads.map((workload) => {
                          const meta = composeDisplayMeta(workload);
                          const pendingDeploy = composeHasChanges(workload);
                          const openUrl = composePrimaryUrl(workload, runtime.data?.ingressPort ?? 18080);
                          const primaryImageLabel =
                            meta.primaryService?.image ??
                            (workload.sourceType === "git" ? "Git Compose" : "Inline Compose");
                          const sourceSummary = meta.dbSummary
                            ? `${primaryImageLabel} + ${meta.dbSummary}`
                            : primaryImageLabel;
                          const serviceCount = meta.services.length || 1;
                          return (
                            <article
                              key={`compose-${workload.id}`}
                              className={`sv-dense-service-row ${workload.state === "failed" ? "has-failure" : ""}`}
                            >
                              <Link
                                to="/projects/$projectId"
                                params={{ projectId: workload.projectId }}
                                search={{ tab: "compose", workload: workload.id }}
                                viewTransition={false}
                                className="sv-dense-row-link"
                              >
                                <ServiceBrandIcon
                                  kind={meta.iconKind}
                                  image={meta.iconImage}
                                  name={workload.name}
                                  status={meta.status}
                                  size={19}
                                />
                                <span className="sv-dense-row-name">
                                  <strong title={workload.name}>{workload.name}</strong>
                                  <small title={meta.subtitle}>{meta.primaryDomain?.hostname ?? meta.kindLabel}</small>
                                </span>
                              </Link>

                              <span className="sv-dense-row-source sv-dense-row-source-stack" title={sourceSummary}>
                                <span className="mono truncate">{primaryImageLabel}</span>
                                {meta.dbSummary ? (
                                  <span className="sv-stack-chip" title={`Includes ${meta.dbSummary}`}>
                                    +{meta.dbSummary}
                                  </span>
                                ) : null}
                              </span>

                              <span className="sv-dense-row-status">
                                <span className={`badge status-${workload.state}`}>
                                  <span className="status-dot" />
                                  {workload.state.replaceAll("_", " ")}
                                </span>
                                {pendingDeploy ? (
                                  <span className="sv-dense-pending" title="Pending deployment">
                                    <GitBranch size={12} aria-hidden="true" />
                                  </span>
                                ) : null}
                              </span>

                              <span className="sv-dense-row-runtime mono">
                                {serviceCount} svc{serviceCount === 1 ? "" : "s"} · r{workload.revision}
                              </span>

                              <div className="sv-dense-row-actions">
                                {openUrl ? (
                                  <a
                                    href={openUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="sv-row-quick-btn"
                                    title={`Open ${meta.primaryDomain?.hostname ?? workload.name}`}
                                    aria-label={`Open ${workload.name}`}
                                  >
                                    <ExternalLink size={14} aria-hidden="true" />
                                  </a>
                                ) : null}
                                <Link
                                  to="/projects/$projectId"
                                  params={{ projectId: workload.projectId }}
                                  search={{ tab: "compose", workload: workload.id }}
                                  viewTransition={false}
                                  className="sv-row-quick-btn"
                                  title={`Manage stack ${workload.name}`}
                                  aria-label={`Manage stack ${workload.name}`}
                                >
                                  <Layers size={14} aria-hidden="true" />
                                </Link>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="surface empty-services">
                  <div className="empty-service-icon">
                    <Box size={34} strokeWidth={1.4} />
                  </div>
                  <h2>Your project is empty</h2>
                  <p>
                    Create a service from a Docker image, Git repository, inline Dockerfile, or archive,
                    <br />
                    or launch a ready-to-use Blueprint template or Compose stack.
                  </p>
                  {project?.canWrite ? (
                    <div className="project-empty-actions">
                      <button
                        type="button"
                        className="button button-primary"
                        onClick={() => setCreate(true)}
                      >
                        <Plus size={16} aria-hidden="true" />
                        Create service
                      </button>
                      <button
                        type="button"
                        className="button"
                        onClick={() => openView("templates")}
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        Browse Templates
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : resolvedView === "templates" && projectId ? (
            <div className="sv-page">
              <div className="sv-segmented" role="tablist" aria-label="Create options">
                <button
                  type="button"
                  role="tab"
                  aria-selected={catalogSubTab === "templates"}
                  className={catalogSubTab === "templates" ? "is-active" : ""}
                  onClick={() => {
                    setCatalogSubTab("templates");
                    if (requestedTab === "compose") {
                      void navigate({
                        to: "/projects/$projectId",
                        params: { projectId },
                        search: { tab: "templates" },
                        replace: true,
                        resetScroll: false,
                      });
                    }
                  }}
                >
                  Templates
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={catalogSubTab === "compose"}
                  className={catalogSubTab === "compose" ? "is-active" : ""}
                  onClick={() => {
                    setCatalogSubTab("compose");
                    if (requestedTab !== "compose") {
                      void navigate({
                        to: "/projects/$projectId",
                        params: { projectId },
                        search: { tab: "compose" },
                        replace: true,
                        resetScroll: false,
                      });
                    }
                  }}
                >
                  Compose
                </button>
              </div>
              {catalogSubTab === "templates" ? (
                <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading templates" /></div>}>
                  <TemplateProjects
                    projectId={projectId}
                    projectName={project?.name}
                    canWrite={project?.canWrite === true}
                    isAdmin={user.role === "admin"}
                    onCreated={(result) => {
                      if ("workload" in result) {
                        void navigate({
                          to: "/projects/$projectId",
                          params: { projectId },
                          search: { tab: "compose", workload: result.workload.id },
                        });
                        return;
                      }
                      void navigate({
                        to: "/services/$serviceId",
                        params: { serviceId: result.primaryServiceId },
                      });
                    }}
                  />
                </Suspense>
              ) : (
                <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading Compose workloads" /></div>}>
                  <ComposeProjects
                    projectId={projectId}
                    canWrite={project?.canWrite === true}
                    selectedWorkloadId={requestedWorkload}
                    onImportedServices={(importedServiceId) => {
                      void navigate({
                        to: "/services/$serviceId",
                        params: { serviceId: importedServiceId },
                      });
                    }}
                  />
                </Suspense>
              )}
            </div>
          ) : resolvedView === "settings" && projectId && project ? (
            <div className="sv-page">
              <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading project settings" /></div>}>
                <ProjectExtras projectId={projectId} services={services.data ?? []} canWrite={project.canWrite === true} />
                <ProjectMigrationSection projectId={projectId} projectName={project.name} admin={user.role === "admin"} canWrite={project.canWrite === true} />
              </Suspense>
              {project.canWrite ? (
                <div className="sv-framed-card">
                  <div className="sv-framed-head">
                    <span>Project Danger Zone</span>
                  </div>
                  <div className="sv-framed-body" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                    <div>
                      <strong>Manage or delete project</strong>
                      <p className="servus-help">Rename this project or permanently delete it and all of its services.</p>
                    </div>
                    <ProjectSettings project={project} onDeleted={() => void navigate({ to: "/" })} />
                  </div>
                </div>
              ) : null}
            </div>
          ) : resolvedView === "activity" ? (
            <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading project activity" /></div>}>
              <ActivityFeed scopedProjectId={projectId} />
            </Suspense>
          ) : null}
        </div>
      </div>

      {create && projectId ? (
        <Suspense fallback={null}>
          <CreateService
            projectId={projectId}
            admin={user.role === "admin"}
            serviceNames={services.data?.map((service) => service.name) ?? []}
            onClose={() => setCreate(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
