import { Skeleton } from "./Skeleton.js";
import { applicationUrl } from "./application-url.js";
import {
  ACTIVITY_STATUS_FILTERS,
  ACTIVITY_TYPE_FILTERS,
  type ActivityStatusFilter,
} from "./activity-filters.js";
import {
  SECURITY_ADVISORY_SORT_FIELDS,
  SECURITY_OVERVIEW_FILTERS,
  SECURITY_SORT_DIRECTIONS,
  VULNERABILITY_SEVERITIES,
  type SecurityAdvisorySortField,
  type SecurityOverviewFilter,
  type SecuritySortDirection,
  type VulnerabilitySeverity,
} from "../shared/security.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import React, {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  keepPreviousData,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import {
  Activity,
  ArrowUpCircle,
  ArrowUpRight,
  Ban,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  Globe2,
  Hammer,
  HardDrive,
  Home,
  KeyRound,
  LayoutGrid,
  Menu,
  Network,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  UserRound,
  X,
} from "lucide-react";
import type {
  Action,
  Project,
  Service,
  ServiceMetrics,
  ServiceSecurityResponse,
  DomainConfig,
  SessionResponse,
} from "../shared/types.js";
import type { ComposeWorkload } from "../shared/compose.js";
import { api, RequestError, setCsrfToken } from "./api.js";
import { fetchComposeWorkloadsSafe } from "./compose-display.js";
import { SideDrawer } from "./SideDrawer.js";
import { FeatureModal, hasDirtyForms } from "./feature-ui.js";
import { ConfirmDialog } from "./ui/ConfirmDialog.js";
import { DeployWebhookSettings } from "./DeployWebhookSettings.js";
import { useUpdateDiscovery } from "./UpdateSettings.js";
import { useHostDomain } from "./HostDomainSettings.js";
import {
  I18nProvider,
  LocaleSwitcher,
  useI18n,
} from "./i18n.js";
import { applySavedOrder, useReorderableList } from "./useReorderableList.js";
import type { WorkspaceOrdering, WorkspaceOrderScope } from "../shared/workspace-extras.js";
import { ThemeProvider, SidebarThemeToggle } from "./theme.js";
import { CommandPalette } from "./CommandPalette.js";
import { PanelNotifications } from "./notifications.js";
import {
  DestroyService,
  ServiceConfigurationPanel,
  ServiceMetricsPanel,
  serviceTabs,
  type ServiceSecuritySearchState,
} from "./ServiceFeatures.js";
import type { ServiceTab } from "./ServiceFeatures.js";
import { ServiceOverviewPanel } from "./ServiceOverviewPanel.js";
import { normalizeMonitorSearch, type MonitorSearchState } from "./monitor-search.js";
import { ActionsTable, ActionLog } from "./ActionTimeline.js";
import { AuthForm, ServusAuthScreen, type ServusFlowPollResponse } from "./AuthScreens.js";
import {
  CreateProject,
  Dashboard,
  PROJECT_TABS,
  ProjectContextSidebar,
  ProjectPage,
  type ProjectTab,
} from "./ProjectWorkspace.js";
import {
  AuthContext,
  Badge,
  Brand,
  BrandLogo,
  DEPLOYMENT_STATUS_FILTERS,
  ErrorNotice,
  formatCompactBytes,
  parseBoolParam,
  parseEnumParam,
  parseStringParam,
  pendingAction,
  ProjectSearchContext,
  queryClient,
  QUICK_SEARCH_SHORTCUT,
  SERVICE_KIND_FILTERS,
  SERVICE_STATUS_FILTERS,
  Spinner,
  useAuth,
  useProjects,
  useRuntime,
  useWorkspaceOrdering,
  type DeploymentStatusFilter,
  type ServiceKindFilter,
  type ServiceStatusFilter,
} from "./workspace-shared.js";

const ActivityFeed = lazy(() => import("./ActivityPage.js").then((m) => ({ default: m.ActivityFeed })));
const SecurityPage = lazy(() => import("./SecurityPage.js").then((m) => ({ default: m.SecurityPage })));
const CreateService = lazy(() => import("./ServiceCreate.js").then((m) => ({ default: m.CreateService })));
const SettingsPage = lazy(() => import("./SettingsPage.js").then((m) => ({ default: m.SettingsPage })));
const MonitorPage = lazy(() => import("./MonitorPage.js").then((m) => ({ default: m.MonitorPage })));
import "./styles.css";
import "./ServiceOperations.css";
import "./workspace-polish.css";
import "./servus-theme.css";
import "./Settings.css";
import "./phase2-ux.css";
import "./ui/ui.css";
import "./DeploymentsWorkspace.css";

function AuthGate() {
  const client = useQueryClient();
  const [callbackDone, setCallbackDone] = useState(false);
  const [callbackError, setCallbackError] = useState<unknown>(null);
  const handledTopCallbackRef = useRef<string | null>(null);
  const isCallbackPath =
    typeof window !== "undefined" && window.location.pathname === "/auth/servus/callback";

  useEffect(() => {
    if (!isCallbackPath) return;
    const params = new URLSearchParams(window.location.search);
    const flowId = params.get("flowId");
    if (!flowId || handledTopCallbackRef.current === flowId) return;
    handledTopCallbackRef.current = flowId;

    void api<ServusFlowPollResponse>("/auth/servus/complete", {
      method: "POST",
      body: { flowId },
    })
      .then(async (res) => {
        if (res.status === "approved") {
          setCsrfToken(res.csrfToken);
          client.setQueryData(["session"], { user: res.user, csrfToken: res.csrfToken });
          await client.invalidateQueries({ queryKey: ["setup"], exact: true });
          try {
            if ("BroadcastChannel" in window) {
              const channel = new BroadcastChannel("servus-auth");
              channel.postMessage({ type: "servus-auth-complete", flowId });
              channel.close();
            }
          } catch {
            /* ignore BroadcastChannel failures */
          }
          try {
            window.opener?.postMessage(
              { type: "servus-auth-complete", flowId },
              window.location.origin,
            );
          } catch {
            /* ignore opener failures */
          }
          if (window.opener || window.name === "servus-connect") {
            window.close();
          }
          window.history.replaceState({}, "", "/");
          setCallbackDone(true);
        } else {
          window.history.replaceState({}, "", "/");
          setCallbackDone(true);
        }
      })
      .catch((error) => {
        setCallbackError(error);
        window.history.replaceState({}, "", "/");
        setCallbackDone(true);
      });
  }, [isCallbackPath, client]);

  const session = useQuery({
    queryKey: ["session"],
    queryFn: async ({ signal }) => {
      try {
        const data = await api<SessionResponse>("/auth/session", { signal });
        signal.throwIfAborted();
        setCsrfToken(data.csrfToken);
        return data;
      } catch (error) {
        if (error instanceof RequestError && error.status === 401) {
          signal.throwIfAborted();
          setCsrfToken("");
          return null;
        }
        throw error;
      }
    },
    retry: false,
  });
  const setup = useQuery({
    queryKey: ["setup"],
    queryFn: () =>
      api<{
        required: boolean;
        mode?: "servus-account" | "local";
        appOrigin?: string;
        breakGlassAvailable?: boolean;
        revoked?: boolean;
      }>("/setup"),
  });
  if (isCallbackPath && !callbackDone)
    return (
      <div className="screen-loading">
        <Brand />
        <Spinner label="Completing Servus authorization" />
      </div>
    );
  if (session.isPending || setup.isPending)
    return (
      <div className="screen-loading">
        <Brand />
        <Spinner label="Opening your workspace" />
      </div>
    );
  if (session.error || setup.error || callbackError)
    return (
      <div className="screen-loading">
        <Brand />
        <ErrorNotice error={callbackError ?? session.error ?? setup.error} />
        <button
          className="button"
          onClick={() => {
            setCallbackError(null);
            void session.refetch();
            void setup.refetch();
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!session.data || (setup.data?.mode === "servus-account" && setup.data.required)) {
    if (setup.data?.mode === "servus-account") {
      return (
        <ServusAuthScreen
          required={setup.data.required}
          appOrigin={setup.data.appOrigin ?? "https://app.servus.run"}
          breakGlassAvailable={Boolean(setup.data.breakGlassAvailable)}
          revoked={Boolean(setup.data.revoked)}
        />
      );
    }
    return <AuthForm setup={setup.data?.required ?? false} />;
  }
  return <AuthenticatedApp key={session.data.csrfToken} auth={session.data} />;
}

function AuthenticatedApp({ auth }: { auth: SessionResponse }) {
  return (
    <AuthContext.Provider value={auth}>
      <RouterProvider router={router} />
    </AuthContext.Provider>
  );
}

function serviceTabIcon(id: ServiceTab) {
  switch (id) {
    case "overview": return <LayoutGrid size={15} aria-hidden="true" />;
    case "source": return <Code2 size={15} aria-hidden="true" />;
    case "deployments": return <Rocket size={15} aria-hidden="true" />;
    case "security": return <ShieldCheck size={15} aria-hidden="true" />;
    case "environment": return <KeyRound size={15} aria-hidden="true" />;
    case "domains": return <Globe2 size={15} aria-hidden="true" />;
    case "scripts": return <Terminal size={15} aria-hidden="true" />;
    case "storage": return <HardDrive size={15} aria-hidden="true" />;
    case "backups": return <Database size={15} aria-hidden="true" />;
    case "resources": return <Cpu size={15} aria-hidden="true" />;
    case "logs": return <FileText size={15} aria-hidden="true" />;
    case "console": return <Terminal size={15} aria-hidden="true" />;
  }
}

function Shell() {
  const { user } = useAuth();
  const { t, branding } = useI18n();
  const client = useQueryClient();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const previousPath = useRef(path);
  const mainRef = useRef<HTMLElement>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const [mobileNavigation, setMobileNavigation] = useState(() => window.matchMedia("(max-width: 800px)").matches);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickCreateProject, setQuickCreateProject] = useState(false);
  const nativePopover = "popover" in HTMLElement.prototype;
  const isDualPane = path.startsWith("/projects/") || path.startsWith("/services/") || path === "/settings";

  useEffect(() => {
    const media = window.matchMedia("(max-width: 800px)");
    const update = () => setMobileNavigation(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);
  useEffect(() => {
    const navigation = navigationRef.current;
    if (nativePopover && navigation?.matches(":popover-open")) navigation.hidePopover();
    setNavigationOpen(false);
  }, [path, mobileNavigation, nativePopover]);
  useEffect(() => {
    if (nativePopover || !navigationOpen) return;
    navigationRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();
    const outside = (event: PointerEvent) => {
      if (!navigationRef.current?.contains(event.target as Node) && !navigationTrigger.current?.contains(event.target as Node)) setNavigationOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setNavigationOpen(false); navigationTrigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [nativePopover, navigationOpen]);
  useEffect(() => {
    if (previousPath.current !== path) {
      previousPath.current = path;
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [path]);
  const projects = useProjects();
  const hostDomain = useHostDomain();
  const isRemoteHttp =
    typeof window !== "undefined" &&
    window.location.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) &&
    !window.location.hostname.endsWith(".localhost");
  const httpsBannerDomain = isRemoteHttp && hostDomain.data?.hostname && (hostDomain.data.enabled || hostDomain.data.ready)
    ? { hostname: hostDomain.data.hostname, ready: hostDomain.data.ready }
    : null;
  const { discovery: updateDiscovery } = useUpdateDiscovery(user.role === "admin");
  const availableUpdate = !updateDiscovery.isError && updateDiscovery.data?.discovery.status === "candidate" ? updateDiscovery.data.discovery : undefined;
  const serviceId = path.startsWith("/services/") ? path.split("/")[2] : undefined;
  const routeProjectId = path.startsWith("/projects/") ? path.split("/")[2] : undefined;
  const currentService = useQuery({
    queryKey: ["service", serviceId],
    queryFn: () => api<Service>(`/services/${serviceId}`),
    enabled: !!serviceId,
  });
  const projectId = currentService.data?.projectId ?? routeProjectId;
  const currentProject = projects.data?.find((project) => project.id === projectId);
  const navigate = useNavigate();
  const routeSearch = useRouterState({
    select: (state) => state.location.search as Record<string, unknown>,
  });
  const isOverviewPage = path === "/";
  const urlOverviewQuery = isOverviewPage ? (parseStringParam(routeSearch.q) ?? "") : "";
  const urlOverviewStatus = isOverviewPage ? parseEnumParam(routeSearch.status, SERVICE_STATUS_FILTERS) : undefined;
  const [projectSearch, setProjectSearch] = useState(urlOverviewQuery);
  useEffect(() => {
    setProjectSearch(urlOverviewQuery);
  }, [urlOverviewQuery]);
  const [overviewSidebarFilter, setOverviewSidebarFilter] = useState("");
  const { ordering, saveOrdering } = useWorkspaceOrdering();
  const sortedSidebarProjects = applySavedOrder(projects.data ?? [], ordering?.projects);
  const {
    orderedItems: sidebarProjects,
    announcement: projectOrderAnnouncement,
    getListProps: getProjectListProps,
    getItemProps: getProjectDragItemProps,
  } = useReorderableList({
    items: sortedSidebarProjects,
    enabled: user.role === "admin" && !overviewSidebarFilter.trim(),
    labelOf: (p) => p.name,
    onCommit: (orderedIds) => saveOrdering.mutate({ scope: "projects", orderedIds }),
  });
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const updateOverviewSearch = (nextValue: string) => {
    setProjectSearch(nextValue);
    void navigate({
      to: "/",
      search: {
        q: nextValue.trim() ? nextValue : undefined,
        status: urlOverviewStatus,
      },
      replace: true,
      resetScroll: false,
    });
  };
  const routeSectionKey = path.startsWith("/services/")
    ? "service"
    : path.startsWith("/projects/")
      ? "project"
      : path === "/activity"
        ? "activity"
        : path === "/monitor"
          ? "monitor"
          : path === "/security"
            ? "security"
            : path === "/settings"
              ? "settings"
              : "overview";
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Tab") setKeyboardNavigation(true); };
    const onPointerDown = () => setKeyboardNavigation(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => { window.removeEventListener("keydown", onKeyDown); window.removeEventListener("pointerdown", onPointerDown); };
  }, []);
  const logout = useMutation({
    mutationFn: () => api("/auth/logout", { method: "POST", body: {} }),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey: ["session"], exact: true });
      setCsrfToken("");
      client.setQueryData(["session"], null);
      client.removeQueries({
        predicate: (query) =>
          !["session", "setup", "platform-branding"].includes(String(query.queryKey[0])),
      });
    },
  });
  const locationName = path.startsWith("/services/")
    ? "Service"
    : path.startsWith("/projects/")
      ? "Project"
      : path === "/activity"
        ? "Activity"
        : path === "/monitor"
          ? "Monitor"
          : path === "/security"
            ? "Security"
            : path === "/settings"
              ? "Settings"
              : "Overview";
  const compactRail = !mobileNavigation;
  return (
    <div className={`app-layout ${compactRail ? "is-rail-mode" : ""} ${isDualPane ? "is-dual-pane-shell" : ""}`}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside id="workspace-navigation" ref={navigationRef} className="sidebar" popover={mobileNavigation && nativePopover ? "auto" : undefined} data-navigation-open={navigationOpen} onToggle={event => setNavigationOpen(event.newState === "open")} onClick={event => {
        if (!(event.target as Element).closest("a")) return;
        if (nativePopover && navigationRef.current?.matches(":popover-open")) navigationRef.current.hidePopover();
        setNavigationOpen(false);
      }}>
        <div className="sv-brand-header">
          <Link to="/" className="brand-link" aria-label="Servus overview" data-tooltip={compactRail ? `${branding.brandName || "Servus"} · v0.1.0` : undefined}>
            {compactRail ? (
              <span className="brand-symbol" aria-hidden="true">
                <BrandLogo size={24} />
              </span>
            ) : (
              <Brand />
            )}
          </Link>
          {!compactRail ? <span className="sv-version-chip">v0.1.0</span> : null}
        </div>
        <nav aria-label="Main navigation">
          <Link
            to="/"
            aria-current={path === "/" ? "page" : undefined}
            className={`nav-item ${path === "/" || path.startsWith("/projects/") || path.startsWith("/services/") ? "active" : ""}`}
            data-tooltip={compactRail ? t("nav.overview", "Overview") : undefined}
          >
            <Home size={17} aria-hidden="true" />
            <span className="sv-nav-text">{t("nav.overview", "Overview")}</span>
          </Link>
          <Link
            to="/activity"
            aria-current={path === "/activity" ? "page" : undefined}
            className={`nav-item ${path === "/activity" ? "active" : ""}`}
            data-tooltip={compactRail ? t("nav.activity", "Activity") : undefined}
          >
            <Activity size={17} aria-hidden="true" />
            <span className="sv-nav-text">{t("nav.activity", "Activity")}</span>
          </Link>
          <Link
            to="/monitor"
            aria-current={path === "/monitor" ? "page" : undefined}
            className={`nav-item ${path === "/monitor" ? "active" : ""}`}
            data-tooltip={compactRail ? t("nav.monitor", "Monitor") : undefined}
          >
            <BarChart3 size={17} aria-hidden="true" />
            <span className="sv-nav-text">{t("nav.monitor", "Monitor")}</span>
          </Link>
          <Link
            to="/security"
            aria-current={path === "/security" ? "page" : undefined}
            className={`nav-item ${path === "/security" ? "active" : ""}`}
            data-tooltip={compactRail ? t("nav.security", "Security") : undefined}
          >
            <ShieldCheck size={17} aria-hidden="true" />
            <span className="sv-nav-text">{t("nav.security", "Security")}</span>
          </Link>
          <Link
            to="/settings"
            aria-current={path === "/settings" ? "page" : undefined}
            className={`nav-item ${path === "/settings" ? "active" : ""}`}
            data-tooltip={compactRail ? t("nav.settings", "Settings") : undefined}
          >
            <Settings size={17} aria-hidden="true" />
            <span className="sv-nav-text">{t("nav.settings", "Settings")}</span>
          </Link>
        </nav>

        <div className="sidebar-bottom">
          {!compactRail && availableUpdate ? (
            <Link
              to="/settings"
              hash="updates"
              className="sidebar-update"
              aria-label={`Update available: ${availableUpdate.tag}`}
            >
              <RefreshCw size={15} aria-hidden="true" />
              <span><strong>Update available</strong><small>{availableUpdate.tag}</small></span>
              <ChevronRight size={14} aria-hidden="true" />
            </Link>
          ) : null}

          {compactRail ? (
            <>
              <button
                type="button"
                className="sv-rail-btn"
                onClick={() => setPaletteOpen(true)}
                aria-label={`${t("nav.quickSearch", "Quick Search")} (${QUICK_SEARCH_SHORTCUT})`}
                data-tooltip={`${t("nav.quickSearch", "Quick Search")} · ${QUICK_SEARCH_SHORTCUT}`}
              >
                <Search size={17} aria-hidden="true" />
              </button>
              {user.role === "admin" || availableUpdate ? (
                <Link
                  to="/settings"
                  hash="updates"
                  className={`sv-rail-btn sv-rail-update-btn ${availableUpdate ? "has-update" : ""}`}
                  aria-label={availableUpdate ? `Update available: ${availableUpdate.tag}` : "Updates"}
                  data-tooltip={availableUpdate ? `Update available · ${availableUpdate.tag}` : "Updates · Up to date"}
                >
                  <ArrowUpCircle size={17} aria-hidden="true" />
                  {availableUpdate ? <span className="sv-rail-dot" aria-hidden="true" /> : null}
                </Link>
              ) : null}
              <SidebarThemeToggle compact />
              <LocaleSwitcher compact />
              <Link
                to="/settings"
                hash="account-access"
                className="sv-rail-btn sv-rail-profile-btn"
                aria-label={`Profile and account settings (${user.email})`}
                data-tooltip={`${user.email} · Profile & settings`}
              >
                <UserRound size={17} aria-hidden="true" />
              </Link>
              <button
                type="button"
                className="sv-rail-btn logout-button"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
                aria-label={t("actions.signOut", "Sign out")}
                data-tooltip={t("actions.signOut", "Sign out")}
              >
                <LogOut size={17} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="sv-sidebar-utility-btn"
                onClick={() => setPaletteOpen(true)}
              >
                <span className="sv-sidebar-utility-label">
                  <Search size={15} aria-hidden="true" />
                  <span>{t("nav.quickSearch", "Quick Search")}</span>
                </span>
                <kbd className="sv-kbd">{QUICK_SEARCH_SHORTCUT}</kbd>
              </button>
              <SidebarThemeToggle />
              <div className="sv-sidebar-lang-row">
                <span>{t("nav.language", "Language")}</span>
                <LocaleSwitcher size="sm" align="end" />
              </div>
              <div className="sv-sidebar-host-row" title={window.location.host}>
                <Server size={13} aria-hidden="true" />
                <strong className="mono">{window.location.hostname}</strong>
              </div>
              <div className="sidebar-user">
                <span className="user-avatar">{user.email[0]?.toUpperCase()}</span>
                <span>
                  <strong>{user.email.split("@")[0]}</strong>
                  <small>{user.role === "admin" ? "Administrator" : "Member"}</small>
                </span>
                <button
                  className="icon-button logout-button"
                  onClick={() => logout.mutate()}
                  disabled={logout.isPending}
                  aria-label="Sign out"
                  title="Sign out"
                >
                  <LogOut size={16} />
                </button>
              </div>
            </>
          )}
        </div>
      </aside>
      <div className={`app-main ${isOverviewPage ? "has-overview-sidebar" : ""}`}>
        {isOverviewPage ? (
          <aside className="sv-context-sidebar sv-overview-projects-sidebar" aria-label="Projects quick select">
            <div className="sv-context-section-head">
              <span className="sv-context-section-label">{t("nav.projects", "Projects")}</span>
              {user.role === "admin" ? (
                <button
                  type="button"
                  className="sv-context-add-btn"
                  onClick={() => setQuickCreateProject(true)}
                  aria-label="Create project"
                  title="New project"
                >
                  <Plus size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <Link
              to="/"
              className="sv-context-service-item is-active"
              aria-current="page"
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span className="truncate">{t("nav.allProjects", "All projects")}</span>
              <span className="sv-context-service-kind">
                {(projects.data ?? []).reduce((sum, p) => sum + (p.serviceCount ?? 0), 0)}
              </span>
            </Link>

            {(projects.data?.length ?? 0) > 0 ? <div className="sv-context-divider" /> : null}

            {(projects.data?.length ?? 0) >= 6 ? (
              <div className="sv-context-filter">
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  value={overviewSidebarFilter}
                  onChange={(event) => setOverviewSidebarFilter(event.target.value)}
                  placeholder="Filter projects…"
                  aria-label="Filter projects in sidebar"
                />
              </div>
            ) : null}

            <div className="sv-sr-only" role="status" aria-live="polite">
              {projectOrderAnnouncement}
            </div>

            <nav
              className="sv-context-project-list sv-drag-list"
              aria-label="Quick project navigation"
              {...getProjectListProps()}
            >
              {sidebarProjects
                .filter((project) => {
                  const q = overviewSidebarFilter.trim().toLowerCase();
                  return !q || project.name.toLowerCase().includes(q);
                })
                .map((project, idx) => (
                  <div
                    key={project.id}
                    className="sv-drag-item"
                    {...getProjectDragItemProps(project, idx)}
                  >
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: project.id }}
                      draggable={false}
                      className="sv-context-service-item"
                    >
                      <Folder size={14} aria-hidden="true" />
                      <span className="truncate">{project.name}</span>
                      <span className="sv-context-service-kind">{project.serviceCount}</span>
                    </Link>
                  </div>
                ))}
            </nav>
          </aside>
        ) : null}
        <div className="sv-sheet-container">
          <header className={`topbar ${path === "/" ? "topbar-dashboard" : ""}`}>
            <nav className="breadcrumbs" aria-label="Breadcrumb">
              <Link to="/">Workspace</Link>
              <ChevronRight size={14} aria-hidden="true" />
              {serviceId ? <>
                {projectId ? <><Link to="/projects/$projectId" params={{ projectId }}>{currentProject?.name ?? "Project"}</Link><ChevronRight size={14} aria-hidden="true" /></> : null}
                <strong aria-current="page">{currentService.data?.name ?? "Service"}</strong>
              </> : <strong aria-current="page">{routeProjectId ? currentProject?.name ?? "Project" : locationName}</strong>}
            </nav>
            <button ref={navigationTrigger} type="button" className="button mobile-menu-button" aria-controls="workspace-navigation" aria-expanded={navigationOpen} popoverTarget={nativePopover ? "workspace-navigation" : undefined} onClick={nativePopover ? undefined : () => setNavigationOpen(!navigationOpen)}><Menu size={17} aria-hidden="true" />Menu</button>
            <div className="topbar-right">
              {path === "/" ? <div className={`search-field topbar-search ${keyboardNavigation ? "keyboard-navigation" : ""}`}>
                <Search size={16} aria-hidden="true" />
                <input aria-label="Search projects and services" placeholder="Search projects and services..." value={projectSearch} onChange={(event) => updateOverviewSearch(event.target.value)} />
                <button type="button" className="sv-search-pill-action" onClick={() => setPaletteOpen(true)} aria-label="Open quick search" title={`Quick search (${QUICK_SEARCH_SHORTCUT})`}>{QUICK_SEARCH_SHORTCUT}</button>
              </div> : null}
            </div>
          </header>
          <main id="main-content" className={`content ${path === "/" ? "content-dashboard" : ""} ${isDualPane ? "is-dual-pane" : ""}`} ref={mainRef} tabIndex={-1}>
            {httpsBannerDomain ? (
              <div className={`sv-host-https-banner${httpsBannerDomain.ready ? " is-ready" : ""}`} role="status">
                <div className="sv-host-https-banner-copy">
                  <Globe2 size={15} aria-hidden="true" />
                  {httpsBannerDomain.ready ? (
                    <span>
                      HTTPS domain is ready: <code className="mono">https://{httpsBannerDomain.hostname}</code>. Switch to encrypted access for secure cookies and WebSockets.
                    </span>
                  ) : (
                    <span>
                      Provisioning HTTPS domain <code className="mono">{httpsBannerDomain.hostname}</code>. Wildcard TLS synchronization is in progress.
                    </span>
                  )}
                </div>
                {httpsBannerDomain.ready ? (
                  <a
                    className="button button-primary"
                    href={`https://${httpsBannerDomain.hostname}${window.location.pathname}${window.location.search}`}
                  >
                    <span>Switch to HTTPS</span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            ) : null}
            <div key={routeSectionKey} className="sv-route-stage">
              <ProjectSearchContext.Provider value={projectSearch}><Outlet /></ProjectSearchContext.Provider>
            </div>
          </main>
        </div>
      </div>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={projects.data ?? []}
        canCreateProject={user.role === "admin"}
        onCreateProject={() => setQuickCreateProject(true)}
      />
      {quickCreateProject ? <CreateProject onClose={() => setQuickCreateProject(false)} /> : null}
    </div>
  );
}

const compactServiceLayout = "(max-width: 980px)";
const serviceTabGroups: { title: string; sections: ServiceTab[] }[] = [
  { title: "Observe", sections: ["overview", "logs", "security", "deployments", "console"] },
  { title: "Configure", sections: ["source", "domains", "environment", "scripts", "resources"] },
  { title: "Data", sections: ["storage", "backups"] },
];

function ServiceSections({
  serviceId, tab, selectedAction, actionCount, criticalCount = 0, compact,
}: {
  serviceId: string;
  tab: ServiceTab;
  selectedAction?: string;
  actionCount: number;
  criticalCount?: number;
  compact: boolean;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  const [pendingTab, setPendingTab] = useState<ServiceTab | null>(null);
  const confirmDialog = (
    <ConfirmDialog
      open={!!pendingTab}
      title="Discard unsaved changes?"
      description="You have unsaved configuration changes on this tab. Switching tabs now will discard your edits."
      confirmLabel="Discard changes"
      variant="danger"
      onClose={() => setPendingTab(null)}
      onConfirm={() => {
        const nextTab = pendingTab;
        setPendingTab(null);
        dialog.current?.close();
        if (nextTab) {
          void navigate({
            to: "/services/$serviceId",
            params: { serviceId },
            search: { tab: nextTab, action: nextTab === "deployments" ? selectedAction : undefined },
            viewTransition: false,
            resetScroll: false,
          });
        }
      }}
    />
  );
  function sectionLink(item: (typeof serviceTabs)[number]) {
    const tabLabel = t(`service.tab.${item.id}`, item.label);
    return (
      <Link
        key={item.id}
        to="/services/$serviceId"
        params={{ serviceId }}
        search={{ tab: item.id, action: item.id === "deployments" ? selectedAction : undefined }}
        viewTransition={false}
        resetScroll={false}
        aria-current={tab === item.id ? "page" : undefined}
        className={tab === item.id ? "selected" : ""}
        onClick={(event) => {
          if (item.id !== tab && hasDirtyForms()) {
            event.preventDefault();
            setPendingTab(item.id);
            return;
          }
          dialog.current?.close();
        }}
      >
        <span className="sv-context-nav-label">
          {serviceTabIcon(item.id)}
          <span>{tabLabel}</span>
        </span>
        {item.id === "deployments" && actionCount > 0 ? <span className="tab-count">{actionCount}</span> : null}
        {item.id === "security" && criticalCount > 0 ? <span className="tab-count is-critical">{criticalCount}</span> : null}
      </Link>
    );
  }
  if (!compact) {
    return (
      <>
        <nav className="sv-context-nav" aria-label="Service sections">
          {serviceTabs.map(sectionLink)}
        </nav>
        {confirmDialog}
      </>
    );
  }
  const current = serviceTabs.find(item => item.id === tab)!;
  return (
    <>
      <button
        className="button service-section-trigger"
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        Section: {t(`service.tab.${current.id}`, current.label)} <ChevronDown size={16} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="service-section-sheet" aria-labelledby={label}>
        <div className="service-section-sheet-header">
          <h2 id={label}>Service sections</h2>
          <form method="dialog">
            <button className="icon-button" type="submit" aria-label="Close service sections">
              <X size={19} aria-hidden="true" />
            </button>
          </form>
        </div>
        <nav aria-label="Service sections">
          {serviceTabGroups.map(({ title, sections }) => (
            <div key={title} className="service-section-group">
              <h3>{title}</h3>
              <div>{sections.map(id => sectionLink(serviceTabs.find(item => item.id === id)!))}</div>
            </div>
          ))}
        </nav>
      </dialog>
      {confirmDialog}
    </>
  );
}

function ServicePage() {
  const { serviceId } = useParams({ strict: false });
  const client = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const runtime = useRuntime();
  const projects = useProjects();
  const {
    tab = "overview",
    action: selectedAction,
    status: urlDeploymentStatus,
    sev: urlSecSeverity,
    fixable: urlSecFixable,
    q: urlSecQuery,
    sort: urlSecSort,
    dir: urlSecDir,
  } = serviceRoute.useSearch();
  const updateSecuritySearch = (patch: Partial<ServiceSecuritySearchState>) => {
    if (!serviceId) return;
    void navigate({
      to: "/services/$serviceId",
      params: { serviceId },
      search: {
        tab: "security",
        sev: "sev" in patch ? patch.sev : urlSecSeverity,
        fixable: "fixable" in patch ? patch.fixable : urlSecFixable,
        q: "q" in patch ? patch.q : urlSecQuery,
        sort: "sort" in patch ? patch.sort : urlSecSort,
        dir: "dir" in patch ? patch.dir : urlSecDir,
      },
      replace: true,
      resetScroll: false,
    });
  };
  const [compact, setCompact] = useState(() => window.matchMedia(compactServiceLayout).matches);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [createInProject, setCreateInProject] = useState(false);
  const secondaryDisclosure = useRef<HTMLDetailsElement>(null);
  const deploymentStatus = urlDeploymentStatus ?? "";
  const setDeploymentStatus = (next: string) => {
    if (!serviceId) return;
    void navigate({
      to: "/services/$serviceId",
      params: { serviceId },
      search: {
        tab: "deployments",
        action: selectedAction,
        status: parseEnumParam(next, DEPLOYMENT_STATUS_FILTERS),
      },
      replace: true,
      resetScroll: false,
    });
  };
  useEffect(() => {
    const media = window.matchMedia(compactServiceLayout);
    const update = () => {
      if (media.matches && secondaryDisclosure.current?.querySelector("dialog[open]")) setActionsOpen(true);
      setCompact(media.matches);
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const selectAction = (action: string) => void navigate({
    to: "/services/$serviceId", params: { serviceId: serviceId! },
    search: { tab: "deployments", action, status: urlDeploymentStatus },
    replace: true,
    resetScroll: false,
  });
  const [destroying, setDestroying] = useState(false);
  const [confirmOp, setConfirmOp] = useState<"stop" | "force-rebuild" | null>(null);
  const serviceQuery = useQuery({
    queryKey: ["service", serviceId],
    queryFn: () => api<Service>(`/services/${serviceId}`),
    enabled: !!serviceId,
    refetchInterval: (query) => {
      if (destroying) return false;
      const state = query.state.data?.state;
      return state === "deploying" || state === "pending" ? 2_000 : 8_000;
    },
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    initialData: () => {
      if (!serviceId) return undefined;
      for (const [, list] of client.getQueriesData<Service[]>({ queryKey: ["services"] })) {
        const hit = Array.isArray(list) ? list.find((item) => item.id === serviceId) : undefined;
        if (hit) return hit;
      }
      return undefined;
    },
    initialDataUpdatedAt: 0,
  });
  const projectServicesQuery = useQuery({
    queryKey: ["services", serviceQuery.data?.projectId],
    queryFn: () => api<Service[]>(`/projects/${serviceQuery.data!.projectId}/services`),
    enabled: !!serviceQuery.data?.projectId,
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
  });
  const projectComposeQuery = useQuery({
    queryKey: ["compose-project", serviceQuery.data?.projectId],
    queryFn: ({ signal }) => fetchComposeWorkloadsSafe(serviceQuery.data!.projectId, signal),
    enabled: !!serviceQuery.data?.projectId,
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const liveMetricsQuery = useQuery({
    queryKey: ["service-metrics", serviceId],
    queryFn: () => api<ServiceMetrics>(`/services/${serviceId}/metrics`),
    enabled: !!serviceId && serviceQuery.data?.state === "running",
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const serviceSecurityQuery = useQuery({
    queryKey: ["service-security", serviceId],
    queryFn: () => api<ServiceSecurityResponse>(`/services/${serviceId}/security`),
    enabled: !!serviceId,
    retry: false,
    staleTime: 30_000,
  });
  const changesQuery = useQuery({
    queryKey: ["configuration-changes", serviceId, serviceQuery.data?.revision, serviceQuery.data?.deployedRevision],
    queryFn: () =>
      api<{
        status: "not_deployed" | "unavailable" | "available";
        sections: string[];
        diffs?: Array<{ section: string; field: string; deployed: string; saved: string }>;
        deployedPrimaryDomain?: DomainConfig | null;
        deployedDomains?: DomainConfig[];
      }>(`/services/${serviceId}/configuration-changes`),
    enabled: !!serviceId && !!serviceQuery.data && serviceQuery.data.deployedRevision !== null && serviceQuery.data.revision !== serviceQuery.data.deployedRevision,
    placeholderData: keepPreviousData,
  });
  const actionsQuery = useQuery({
    queryKey: ["service-actions", serviceId],
    queryFn: () => api<Action[]>(`/services/${serviceId}/actions`),
    enabled: !!serviceId,
    refetchInterval: (query) => {
      const list = query.state.data;
      return Array.isArray(list) && list.some(pendingAction) ? 1_500 : 10_000;
    },
    refetchIntervalInBackground: false,
  });
  const execute = useMutation({
    mutationFn: (operation: "deploy" | "force-rebuild" | "start" | "stop" | "restart") =>
      api<Action>(`/services/${serviceId}/${operation === "force-rebuild" ? "deploy" : operation}`, {
        method: "POST",
        body: operation === "force-rebuild" ? {forceRebuild:true} : {},
        idempotent: true,
      }),
    onSuccess: (action) => {
      selectAction(action.id);
      void client.invalidateQueries({
        queryKey: ["service-actions", serviceId],
      });
      void client.invalidateQueries({ queryKey: ["service", serviceId] });
      void client.invalidateQueries({ queryKey: ["actions"] });
    },
  });
  const cancelAction = useMutation({
    mutationFn: (targetActionId: string) =>
      api(`/actions/${targetActionId}/cancel`, { method: "POST", body: {} }),
    onSuccess: (_res, targetActionId) => {
      void client.invalidateQueries({ queryKey: ["service-actions", serviceId] });
      void client.invalidateQueries({ queryKey: ["action", targetActionId] });
      void client.invalidateQueries({ queryKey: ["actions"] });
    },
  });
  const [showPendingDiff, setShowPendingDiff] = useState(false);
  const diffsQuery = useQuery({
    queryKey: ["configuration-diffs", serviceId, serviceQuery.data?.revision, serviceQuery.data?.deployedRevision],
    queryFn: () =>
      api<{
        status: "not_deployed" | "unavailable" | "available";
        diffs: Array<{ section: string; field: string; deployed: string; saved: string }>;
      }>(`/services/${serviceId}/configuration-diffs`),
    enabled:
      !!serviceId &&
      showPendingDiff &&
      !!serviceQuery.data &&
      serviceQuery.data.deployedRevision !== null &&
      serviceQuery.data.revision !== serviceQuery.data.deployedRevision,
    placeholderData: keepPreviousData,
  });
  if (serviceQuery.isPending)
    return (
      <div className="sv-context-sheet" style={{ margin: 0, border: 0 }}>
        <Skeleton kind="service" label="Loading service" />
      </div>
    );
  if (!serviceQuery.data)
    return (
      <div className="sv-context-sheet" style={{ margin: 0, border: 0 }}>
        <ErrorNotice error={serviceQuery.error ?? new Error("Service not found.")} />
      </div>
    );
  const service = serviceQuery.data;
  const currentProject = projects.data?.find((project) => project.id === service.projectId);
  const database = !!service.kind && service.kind !== "app";
  const canWrite = currentProject?.canWrite === true;
  const busy = !!(
    destroying ||
    execute.isPending ||
    actionsQuery.data?.some(pendingAction)
  );
  const changed = service.revision !== service.deployedRevision;
  const actions = actionsQuery.data ?? [];
  const activeCancellableAction = actions.find(
    (action) => pendingAction(action) && (action.status === "queued" || action.type === "deploy"),
  );
  const filteredActions = deploymentStatus ? actions.filter(action => action.status === deploymentStatus) : actions;
  const actionId = selectedAction ?? filteredActions[0]?.id;
  const domains = service.domains ?? [
    { hostname: service.hostname, port: service.port, primary: true },
  ];
  const savedPrimaryDomain = domains.find((domain) => domain.primary) ?? domains[0];
  const savedPrimaryDeployed =
    savedPrimaryDomain && changesQuery.data?.status === "available"
      ? changesQuery.data.deployedDomains?.find(
          (d) =>
            d.hostname === savedPrimaryDomain.hostname &&
            (d.pathPrefix ?? "/") === (savedPrimaryDomain.pathPrefix ?? "/"),
        ) ?? null
      : null;
  const primaryDomain =
    service.deployedRevision === null
      ? null
      : changed
        ? changesQuery.data?.status === "available"
          ? savedPrimaryDeployed ?? changesQuery.data.deployedPrimaryDomain ?? null
          : null
        : savedPrimaryDomain;
  const appUrl = applicationUrl(primaryDomain, runtime.data?.ingressPort ?? 18080);
  const sourceLabel =
    service.source?.type === "git"
      ? `${service.source.repository} · ${service.source.branch}${service.source.builder && service.source.builder !== "dockerfile" ? ` (${service.source.builder})` : ""}`
      : service.source?.type === "dockerfile"
        ? "Inline Dockerfile"
        : service.source?.type === "upload"
          ? `Uploaded archive · ${service.source.filename ?? service.source.uploadId}`
          : service.image;
  const canForceRebuild =
    !database &&
    (service.source?.type === "git" ||
      service.source?.type === "dockerfile" ||
      service.source?.type === "upload");
  const secondaryActions = canWrite ? (
    <>
      {service.deployedRevision !== null && <>
        <button type="button" className="button" onClick={() => execute.mutate("restart")} disabled={busy}>
          <RefreshCw size={14} aria-hidden="true" /> Restart
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            if (service.state === "stopped") execute.mutate("start");
            else setConfirmOp("stop");
          }}
          disabled={busy}
        >
          {service.state === "stopped" ? <Play size={14} aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
          {service.state === "stopped" ? "Start" : "Stop"}
        </button>
      </>}
      {!database ? (
        <button
          className="button"
          type="button"
          disabled={busy || !canForceRebuild}
          title={
            canForceRebuild
              ? "Rebuild image from scratch without Docker layer cache"
              : "Force rebuild is available for Git, Dockerfile, and archive builds"
          }
          onClick={() => setConfirmOp("force-rebuild")}
        >
          <Hammer size={14} aria-hidden="true" /> Force rebuild
        </button>
      ) : null}
      <DestroyService
        service={service}
        busy={busy}
        showLabel={compact}
        onStarted={() => setDestroying(true)}
        onFailure={() => setDestroying(false)}
        onDestroyed={() => {
          void client.invalidateQueries({ queryKey: ["projects"] });
          void client.invalidateQueries({ queryKey: ["services", service.projectId] });
          void navigate({ to: "/projects/$projectId", params: { projectId: service.projectId } });
        }}
      />
      {confirmOp === "stop" ? (
        <FeatureModal
          title={`Stop ${service.name}?`}
          description="Stopping this service takes it offline until you start it again."
          onClose={() => setConfirmOp(null)}
          dismissible={!execute.isPending}
        >
          <div className="sv-confirm-actions">
            <button type="button" className="button" autoFocus disabled={execute.isPending} onClick={() => setConfirmOp(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={execute.isPending}
              onClick={() => {
                setConfirmOp(null);
                execute.mutate("stop");
              }}
            >
              Stop service
            </button>
          </div>
        </FeatureModal>
      ) : null}
      {confirmOp === "force-rebuild" ? (
        <FeatureModal
          title={`Force rebuild ${service.name}?`}
          description="This rebuilds the image from scratch without Docker layer cache and triggers a new deployment."
          onClose={() => setConfirmOp(null)}
          dismissible={!execute.isPending}
        >
          <div className="sv-confirm-actions">
            <button type="button" className="button" autoFocus disabled={execute.isPending} onClick={() => setConfirmOp(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={execute.isPending}
              onClick={() => {
                setConfirmOp(null);
                execute.mutate("force-rebuild");
              }}
            >
              Force rebuild
            </button>
          </div>
        </FeatureModal>
      ) : null}
    </>
  ) : null;
  const projectServices = Array.isArray(projectServicesQuery.data) ? projectServicesQuery.data : [service];
  const liveMetrics = liveMetricsQuery.data;
  return (
    <div className="sv-dual-layout">
      <ProjectContextSidebar
        projectId={service.projectId}
        projectName={currentProject?.name}
        services={projectServices}
        composeWorkloads={Array.isArray(projectComposeQuery.data) ? projectComposeQuery.data : []}
        activeServiceId={service.id}
        canWrite={canWrite}
        onAddService={() => setCreateInProject(true)}
      >
        {!compact ? (
          <ServiceSections
            serviceId={service.id}
            tab={tab}
            selectedAction={selectedAction}
            actionCount={actions.length}
            criticalCount={serviceSecurityQuery.data?.latestScan?.criticalCount ?? 0}
            compact={false}
          />
        ) : null}
      </ProjectContextSidebar>

      <div className="sv-context-sheet">
        <div className="sv-context-sheet-inner">
          <div className="service-heading" style={{ display: "grid", gap: 14, marginBottom: 0 }}>
            <div className="sv-service-header">
              <div>
                <h1 className="sv-service-crumb-title">
                  <Link to="/projects/$projectId" params={{ projectId: service.projectId }}>
                    {currentProject?.name ?? "Project"}
                  </Link>
                  <span className="sv-service-crumb-sep">/</span>
                  <span>{service.name}</span>
                  <span className={`sv-type-pill ${database ? "is-db" : ""}`}>
                    {database ? service.kind : "APP"}
                  </span>
                  <Badge status={service.state} />
                </h1>
                <p className="mono service-image" style={{ margin: "4px 0 0", fontSize: 12.5 }}>{sourceLabel}</p>
              </div>
              <div className="sv-service-top-actions">
                {canWrite ? (
                  <button type="button" className="button button-small" onClick={() => setCreateInProject(true)}>
                    <Plus size={14} aria-hidden="true" /> Service
                  </button>
                ) : null}
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: service.projectId }}
                  search={{ tab: "templates" }}
                  className="button button-small"
                >
                  <Sparkles size={14} aria-hidden="true" /> Templates
                </Link>
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: service.projectId }}
                  search={{ tab: "settings" }}
                  className="icon-button"
                  aria-label="Project settings"
                  title="Project settings"
                >
                  <Settings size={16} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="sv-action-toolbar-frame">
              <div className="sv-action-toolbar-top service-heading-actions">
                {canWrite && (
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={() => execute.mutate("deploy")}
                    disabled={busy}
                  >
                    {busy ? <Spinner label="In progress" /> : <><Play size={15} aria-hidden="true" /> Deploy</>}
                  </button>
                )}
                {canWrite && activeCancellableAction ? (
                  <button
                    type="button"
                    className="button"
                    disabled={cancelAction.isPending}
                    onClick={() => cancelAction.mutate(activeCancellableAction.id)}
                  >
                    <Ban size={14} aria-hidden="true" />
                    {cancelAction.isPending ? "Cancelling..." : "Cancel deployment"}
                  </button>
                ) : null}
                {!database && appUrl ? (
                  <a
                    href={appUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="button"
                  >
                    <ExternalLink size={15} />
                    Open app
                  </a>
                ) : null}
                <Link
                  to="/services/$serviceId"
                  params={{ serviceId: service.id }}
                  search={{ tab: "logs" }}
                  className={`button ${tab === "logs" ? "is-active" : ""}`}
                >
                  <FileText size={14} aria-hidden="true" />
                  Logs
                </Link>
                {canWrite ? (
                  <details
                    ref={secondaryDisclosure}
                    className="service-actions-disclosure"
                    open={!compact || actionsOpen}
                    onToggle={event => { if (compact) setActionsOpen(event.currentTarget.open); }}
                    onKeyDown={event => {
                      if (compact && event.key === "Escape" && event.currentTarget.open && !(event.target as Element).closest("dialog")) {
                        event.preventDefault();
                        event.currentTarget.open = false;
                        event.currentTarget.querySelector("summary")?.focus();
                      }
                    }}
                  >
                    <summary className="button">Actions <ChevronDown size={15} aria-hidden="true" /></summary>
                    <div className="service-action-options">{secondaryActions}</div>
                  </details>
                ) : null}
              </div>
              <div className="sv-action-toolbar-metrics" aria-label="Live service resource summary">
                <span>
                  CPU{" "}
                  <strong>
                    {service.state === "running" && liveMetrics
                      ? `${liveMetrics.cpuPercent.toFixed(1)}%`
                      : "—"}
                  </strong>
                </span>
                <span>
                  Memory{" "}
                  <strong>
                    {service.state === "running" && liveMetrics
                      ? formatCompactBytes(liveMetrics.memoryBytes)
                      : "—"}
                  </strong>
                  {service.state === "running" && liveMetrics && liveMetrics.memoryLimitBytes > 0 ? (
                    <span className="sv-metric-limit">
                      / {formatCompactBytes(liveMetrics.memoryLimitBytes)}
                    </span>
                  ) : null}
                </span>
                <span>
                  Network I/O{" "}
                  <strong>
                    {service.state === "running" && liveMetrics
                      ? `${formatCompactBytes(liveMetrics.networkRxBytes)} / ${formatCompactBytes(liveMetrics.networkTxBytes)}`
                      : "—"}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {compact ? (
            <ServiceSections
              serviceId={service.id}
              tab={tab}
              selectedAction={selectedAction}
              actionCount={actions.length}
              criticalCount={serviceSecurityQuery.data?.latestScan?.criticalCount ?? 0}
              compact={true}
            />
          ) : null}

          <ErrorNotice error={execute.error || cancelAction.error} />
          {service.lastError && !(tab === "deployments" && actions[0]?.status === "failed" && actionId === actions[0].id) ? (
            <div className="error-notice">
              <CircleAlert size={17} />
              <span>{service.lastError}</span>
            </div>
          ) : null}
          {changed ? (
            <div id="configuration-changes" className="change-notice">
              <GitBranch size={17} />
              <div className="sv-change-notice-content">
                <div className="sv-change-notice-top">
                  <div className="sv-change-notice-summary">
                    <strong>
                      {service.deployedRevision === null
                        ? "Waiting for the first deployment"
                        : "Configuration changes are ready"}
                    </strong>
                    <span>
                      Saved revision {service.revision}
                      {service.deployedRevision !== null
                        ? ` · Last deployed revision ${service.deployedRevision}`
                        : ""}
                      . Deploy to apply the saved settings.
                    </span>
                    {changesQuery.data?.status === "available" ? (
                      <span>
                        {changesQuery.data.sections.length
                          ? `Changed: ${changesQuery.data.sections.join(", ")}.`
                          : "No configuration differences found."}
                      </span>
                    ) : changesQuery.data?.status === "unavailable" ? (
                      <span>Details for the running revision are unavailable.</span>
                    ) : null}
                  </div>
                  <div className="sv-change-notice-actions">
                    {changesQuery.data?.status === "available" && changesQuery.data.sections.length > 0 ? (
                      <button
                        type="button"
                        className="button button-small"
                        aria-expanded={showPendingDiff}
                        onClick={() => setShowPendingDiff((prev) => !prev)}
                      >
                        {showPendingDiff ? "Hide pending diff" : "View pending diff"}
                      </button>
                    ) : null}
                    {canWrite ? (
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={busy}
                        onClick={() => execute.mutate("deploy")}
                      >
                        <Play size={13} aria-hidden="true" />
                        Deploy now
                      </button>
                    ) : null}
                  </div>
                </div>
                {showPendingDiff ? (
                  <div className="sv-change-diff-box">
                    {diffsQuery.isPending ? (
                      <Spinner label="Loading diff" />
                    ) : diffsQuery.error ? (
                      <ErrorNotice error={diffsQuery.error} />
                    ) : diffsQuery.data?.diffs?.length ? (
                      <ul className="sv-change-diff-list">
                        {diffsQuery.data.diffs.map((item, idx) => (
                          <li key={`${item.section}-${item.field}-${idx}`} className="sv-change-diff-row">
                            <span className="sv-change-diff-field">
                              <span>{item.field}</span>
                              <small>{item.section}</small>
                            </span>
                            <span className="sv-change-diff-vals">
                              <span className="sv-change-diff-old" title="Deployed">
                                {item.deployed}
                              </span>
                              <span aria-hidden="true">-&gt;</span>
                              <span className="sv-change-diff-new" title="Saved">
                                {item.saved}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="feature-helper">No field-level changes detected.</span>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {tab === "deployments" ? (
            <div className="sv-deploy-shell">
              <div className="operations-grid deployment-workspace">
                <div className="deployment-history">
                  <div className="section-heading deployment-history-heading">
                    <div className="sv-dep-history-title">
                      <h2>Deployments</h2>
                      <span className="sv-dep-count">{filteredActions.length}</span>
                    </div>
                    <label>
                      <span className="sr-only">Filter deployment history by status</span>
                      <select value={deploymentStatus} onChange={event => setDeploymentStatus(event.target.value)}>
                        <option value="">All statuses</option>
                        <option value="failed">Failed</option>
                        <option value="succeeded">Succeeded</option>
                        <option value="queued">Queued</option>
                        <option value="running">Running</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </label>
                  </div>
                  <ErrorNotice error={actionsQuery.error} />
                  {!actionsQuery.isError ? <ActionsTable
                    actions={filteredActions}
                    loading={actionsQuery.isPending}
                    onSelect={(action) => selectAction(action.id)}
                    selectedId={actionId}
                    emptyMessage={deploymentStatus ? "No operations match this status." : undefined}
                  /> : null}
                </div>
                <ActionLog key={`${service.id}:${actionId ?? ""}`} actionId={actionId} service={service} busy={busy} onRedeployed={canWrite ? action => {selectAction(action.id);void client.invalidateQueries({queryKey:["service-actions",serviceId]});void client.invalidateQueries({queryKey:["service",serviceId]});} : undefined} />
                {canWrite && service.source?.type === "git" ? <div className="deployment-webhook">
                  <DeployWebhookSettings service={service} canWrite={canWrite}/>
                </div> : null}
              </div>
            </div>
          ) : tab !== "overview" ? (
            <ServiceConfigurationPanel
              key={`${service.id}-${tab}`}
              service={service}
              tab={tab}
              admin={user.role === "admin"}
              canWrite={canWrite}
              securitySearch={{
                sev: urlSecSeverity,
                fixable: urlSecFixable,
                q: urlSecQuery,
                sort: urlSecSort,
                dir: urlSecDir,
              }}
              onSecuritySearchChange={updateSecuritySearch}
            />
          ) : (
            <div className="sv-service-overview">
              <ServiceOverviewPanel
                service={service}
                runtime={runtime.data}
                liveMetrics={liveMetrics}
                actions={actions}
                security={serviceSecurityQuery.data}
                deployedDomains={
                  changesQuery.data?.status === "available"
                    ? changesQuery.data.deployedDomains
                    : undefined
                }
                changed={changed}
                admin={user.role === "admin"}
                canWrite={canWrite}
              />
              <ServiceMetricsPanel service={service} />
            </div>
          )}
        </div>
      </div>

      {createInProject ? (
        <Suspense fallback={null}>
          <CreateService
            projectId={service.projectId}
            admin={user.role === "admin"}
            serviceNames={projectServicesQuery.data?.map((s) => s.name) ?? [service.name]}
            onClose={() => setCreateInProject(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function ActivityPage() {
  const {
    action: selected,
    q: urlQuery,
    status: urlStatus,
    project: urlProject,
    type: urlType,
  } = activityRoute.useSearch();
  const navigate = useNavigate();
  const [totalCount, setTotalCount] = useState<number | null>(null);

  const updateActivitySearch = (patch: {
    action?: string | undefined;
    q?: string | undefined;
    status?: ActivityStatusFilter | undefined;
    project?: string | undefined;
    type?: Action["type"] | undefined;
  }) => {
    void navigate({
      to: "/activity",
      search: {
        action: "action" in patch ? patch.action : selected,
        q: "q" in patch ? patch.q : urlQuery,
        status: "status" in patch ? patch.status : urlStatus,
        project: "project" in patch ? patch.project : urlProject,
        type: "type" in patch ? patch.type : urlType,
      },
      replace: true,
      resetScroll: false,
    });
  };

  return (
    <div className="sv-page sv-activity-page">
      <header className="sv-page-header">
        <div>
          <h1>Activity</h1>
          <p className="sv-page-subtitle">
            Recent deployments, restarts, and service operations across all projects.
          </p>
        </div>
        {totalCount !== null ? (
          <span className="subtle-count">{totalCount} operations</span>
        ) : null}
      </header>
      <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading activity" /></div>}>
        <ActivityFeed
          initialSearch={urlQuery ?? ""}
          initialStatus={urlStatus ?? "all"}
          initialProject={urlProject ?? ""}
          initialType={urlType ?? ""}
          onFiltersChange={(patch) => updateActivitySearch(patch)}
          onInspectAction={(action) => updateActivitySearch({ action: action.id })}
          onTotalChange={setTotalCount}
        />
      </Suspense>
      {selected ? (
        <SideDrawer
          size="lg"
          icon={<Activity size={17} />}
          title="Operation output"
          description="Persisted operation timeline and deployment logs."
          onClose={() => updateActivitySearch({ action: undefined })}
        >
          <div className="sv-side-drawer-body">
            <ActionLog key={selected} actionId={selected} />
          </div>
          <div className="sv-side-drawer-footer">
            <div className="sv-side-drawer-footer-actions">
              <button
                type="button"
                className="button"
                onClick={() => updateActivitySearch({ action: undefined })}
              >
                Close
              </button>
            </div>
          </div>
        </SideDrawer>
      ) : null}
    </div>
  );
}

function MonitorRoutePage() {
  const { user } = useAuth();
  const projects = useProjects();
  return (
    <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="metrics" label="Loading monitor" /></div>}>
      <MonitorPage projects={projects.data ?? []} admin={user.role === "admin"} />
    </Suspense>
  );
}

function SecurityRoutePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { filter, q } = securityRoute.useSearch();
  return (
    <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading security overview" /></div>}>
      <SecurityPage
        admin={user.role === "admin"}
        initialFilter={filter ?? "all"}
        initialQuery={q ?? ""}
        onFiltersChange={(patch) => {
          void navigate({
            to: "/security",
            search: {
              filter: "filter" in patch ? patch.filter : filter,
              q: "q" in patch ? patch.q : q,
            },
            replace: true,
            resetScroll: false,
          });
        }}
      />
    </Suspense>
  );
}

function SettingsRoutePage() {
  const runtime = useRuntime();
  const { user } = useAuth();
  return (
    <Suspense fallback={<div className="surface loading-surface"><Skeleton kind="table" label="Loading settings" /></div>}>
      <SettingsPage user={user} runtime={runtime} />
    </Suspense>
  );
}

const rootRoute = createRootRoute({
  component: Shell,
  notFoundComponent: () => (
    <div className="surface empty-services">
      <h1>Page not found</h1>
      <p>This workspace page does not exist.</p>
      <Link to="/" className="button">
        Back to overview
      </Link>
    </div>
  ),
});
const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (search: Record<string, unknown>): {
    q?: string;
    status?: ServiceStatusFilter;
  } => ({
    q: parseStringParam(search.q),
    status: parseEnumParam(search.status, SERVICE_STATUS_FILTERS),
  }),
  component: Dashboard,
});
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId",
  validateSearch: (search: Record<string, unknown>): {
    tab?: ProjectTab;
    q?: string;
    status?: ServiceStatusFilter;
    kind?: ServiceKindFilter;
    workload?: string;
  } => ({
    tab: typeof search.tab === "string" && (PROJECT_TABS as readonly string[]).includes(search.tab) ? (search.tab as ProjectTab) : undefined,
    q: parseStringParam(search.q),
    status: parseEnumParam(search.status, SERVICE_STATUS_FILTERS),
    kind: parseEnumParam(search.kind, SERVICE_KIND_FILTERS),
    workload: parseStringParam(search.workload),
  }),
  component: ProjectPage,
});
const serviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId",
  validateSearch: (search: Record<string, unknown>): {
    tab?: ServiceTab;
    action?: string;
    status?: DeploymentStatusFilter;
    sev?: VulnerabilitySeverity;
    fixable?: boolean;
    q?: string;
    sort?: SecurityAdvisorySortField;
    dir?: SecuritySortDirection;
  } => ({
    tab: serviceTabs.find((item) => item.id === search.tab)?.id,
    action: typeof search.action === "string" ? search.action : undefined,
    status: parseEnumParam(search.status, DEPLOYMENT_STATUS_FILTERS),
    sev: parseEnumParam(search.sev, VULNERABILITY_SEVERITIES),
    fixable: parseBoolParam(search.fixable),
    q: parseStringParam(search.q),
    sort: parseEnumParam(search.sort, SECURITY_ADVISORY_SORT_FIELDS),
    dir: parseEnumParam(search.dir, SECURITY_SORT_DIRECTIONS),
  }),
  component: ServicePage,
});
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/activity",
  validateSearch: (search: Record<string, unknown>): {
    action?: string;
    q?: string;
    status?: ActivityStatusFilter;
    project?: string;
    type?: Action["type"];
  } => ({
    action: typeof search.action === "string" ? search.action : undefined,
    q: parseStringParam(search.q),
    status: parseEnumParam(search.status, ACTIVITY_STATUS_FILTERS),
    project: parseStringParam(search.project),
    type: parseEnumParam(search.type, ACTIVITY_TYPE_FILTERS),
  }),
  component: ActivityPage,
});
const monitorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/monitor",
  validateSearch: (search: Record<string, unknown>): MonitorSearchState =>
    normalizeMonitorSearch(search),
  component: MonitorRoutePage,
});
const securityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/security",
  validateSearch: (search: Record<string, unknown>): {
    filter?: SecurityOverviewFilter;
    q?: string;
  } => ({
    filter: parseEnumParam(search.filter, SECURITY_OVERVIEW_FILTERS),
    q: parseStringParam(search.q),
  }),
  component: SecurityRoutePage,
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsRoutePage,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    dashboardRoute,
    projectRoute,
    serviceRoute,
    activityRoute,
    monitorRoute,
    securityRoute,
    settingsRoute,
  ]),
  defaultPreload: "intent",
  defaultViewTransition: false,
  parseSearch: (searchStr) => {
    const out: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(searchStr)) out[k] = v;
    return out;
  },
  stringifySearch: (search) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(search ?? {})) {
      if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  },
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <AuthGate />
          <PanelNotifications />
        </I18nProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
