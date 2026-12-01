import { Skeleton } from "./Skeleton.js";
import { deploymentFailure, deploymentProgress } from "./deployment-progress.js";
import { applicationUrl } from "./application-url.js";
import { DashboardOverview } from "./DashboardOverview.js";
import { DashboardActions } from "./DashboardActions.js";
import {
  ActivityFeed,
  ACTIVITY_STATUS_FILTERS,
  ACTIVITY_TYPE_FILTERS,
  type ActivityStatusFilter,
} from "./ActivityPage.js";
import {
  SecurityPage,
  SECURITY_OVERVIEW_FILTERS,
  type SecurityOverviewFilter,
} from "./SecurityPage.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import React, {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  keepPreviousData,
  QueryClient,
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
  ArrowLeft,
  ArrowRight,
  ArrowUpCircle,
  ArrowUpRight,
  BarChart3,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  Globe2,
  GripVertical,
  HardDrive,
  Home,
  KeyRound,
  Layers3,
  LayoutGrid,
  List,
  LoaderCircle,
  Zap,
  Menu,
  LogOut,
  Palette,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Settings,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  UserRound,
  X,
} from "lucide-react";
import type {
  Action,
  ActionDetail,
  Project,
  RuntimeStatus,
  Service,
  ServiceMetrics,
  ServiceSecurityResponse,
  DomainConfig,
  SessionResponse,
} from "../shared/types.js";
import { api, errorMessage, RequestError, setCsrfToken } from "./api.js";
import { CreateService } from "./ServiceCreate.js";
import { FeatureModal } from "./feature-ui.js";
import { LocalPasswordSettings } from "./LocalPassword.js";
import { ApiTokenSettings } from "./ApiTokenSettings.js";
import { TwoFactorSettings } from "./TwoFactorSettings.js";
import { ComposeProjects } from "./ComposeProjects.js";
import { DeployWebhookSettings } from "./DeployWebhookSettings.js";
import { TemplateProjects } from "./TemplateProjects.js";
import { GithubSettings } from "./GithubSettings.js";
import { HttpsSettings } from "./HttpsSettings.js";
import { HostDomainSettings } from "./HostDomainSettings.js";
import { UpdateSettings, useUpdateDiscovery } from "./UpdateSettings.js";
import { InstallationBackupSettings } from "./InstallationBackupSettings.js";
import { BackupStorageSettings } from "./BackupStorageSettings.js";
import { HostMetricsCard } from "./HostMetricsCard.js";
import { HostAdminPanel } from "./HostAdminPanel.js";
import { DatabaseAdminTools } from "./DatabaseAdminTools.js";
import { I18nProvider, LocaleSwitcher, useI18n } from "./i18n.js";
import { applySavedOrder, useReorderableList } from "./useReorderableList.js";
import type { WorkspaceOrdering, WorkspaceOrderScope } from "../shared/workspace-extras.js";
import { ThemeProvider, SidebarThemeToggle, AppearanceSettings } from "./theme.js";
import { CommandPalette } from "./CommandPalette.js";
import { MonitorPage } from "./MonitorPage.js";
import { PlatformSettings } from "./PlatformSettings.js";
import { DedicatedModulesSection, ProjectMigrationSection } from "./ProjectTransferAndModules.js";
import { AlertsSettings } from "./AlertsSettings.js";
import { BuildConcurrencySettings } from "./BuildConcurrencySettings.js";
import { ProjectAccess } from "./ProjectAccess.js";
import { ProjectExtras } from "./ProjectExtras.js";
import { PanelNotifications, notifyProjectCreated } from "./notifications.js";
import {
  DatabaseConnection,
  DestroyService,
  ProjectSettings,
  ServiceConfigurationPanel,
  ServiceMetricsPanel,
  serviceTabs,
} from "./ServiceFeatures.js";
import type { ServiceTab } from "./ServiceFeatures.js";
import "./styles.css";
import "./Settings.css";
import "./ServiceOperations.css";
import "./workspace-polish.css";
import "./servus-theme.css";
import "./phase2-ux.css";

const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 2_000, refetchOnWindowFocus: true },
  },
});
const queryClient = createQueryClient();
const AuthContext = createContext<SessionResponse | null>(null);
const SessionClientContext = createContext<QueryClient | null>(null);
const useAuth = () => useContext(AuthContext)!;
const pendingAction = (action: Action) =>
  action.status === "queued" || action.status === "running";
const formatDate = (date: string) =>
  new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(date));
const relative = (date: string) => {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(date).getTime()) / 60_000),
  );
  return minutes < 1
    ? "Just now"
    : minutes < 60
      ? `${minutes}m ago`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h ago`
        : `${Math.floor(minutes / 1440)}d ago`;
};
const shortId = (id: string) => (id.length > 8 ? id.slice(-8) : id);

function ServusMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 501 501"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M300.555 0.783691C411.012 0.783691 500.555 90.3268 500.555 200.784C500.555 311.241 411.012 400.784 300.555 400.784H100.555L129.844 371.494C175.119 326.219 236.526 300.784 300.555 300.784C355.783 300.784 400.555 256.012 400.555 200.784C400.555 145.555 355.783 100.784 300.555 100.784H200.555C145.326 100.784 100.555 145.555 100.555 200.784V400.784L0.554688 500.784V200.784C0.554688 90.3268 90.0977 0.783691 200.555 0.783691H300.555Z"
        fill="currentColor"
      />
    </svg>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`brand ${compact ? "brand-compact" : ""}`}>
      <span className="brand-symbol" aria-hidden="true">
        <ServusMark size={22} />
      </span>
      <span>
        Servus
      </span>
    </div>
  );
}

function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span className="loading-inline" role="status">
      <LoaderCircle size={17} className="spin" />
      {label}
    </span>
  );
}
function ErrorNotice({ error }: { error: unknown }) {
  return error ? (
    <div className="error-notice" role="alert">
      <CircleAlert size={17} />
      <span>{errorMessage(error)}</span>
    </div>
  ) : null;
}
function Badge({ status }: { status: string }) {
  const label = status.replaceAll("_", " ");
  return (
    <span className={`badge status-${status}`}>
      <span className="status-dot" />
      {label}
    </span>
  );
}

function AuthGate() {
  const sessionClient = useQueryClient();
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
    queryFn: () => api<{ required: boolean }>("/setup"),
    enabled: session.data === null,
  });
  if (session.isPending || (session.data === null && setup.isPending))
    return (
      <div className="screen-loading">
        <Brand />
        <Spinner label="Opening your workspace" />
      </div>
    );
  if (session.error || setup.error)
    return (
      <div className="screen-loading">
        <Brand />
        <ErrorNotice error={session.error ?? setup.error} />
        <button
          className="button"
          onClick={() => {
            void session.refetch();
            void setup.refetch();
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!session.data) return <AuthForm setup={setup.data?.required ?? false} />;
  return <AuthenticatedApp key={session.data.csrfToken} auth={session.data} sessionClient={sessionClient} />;
}

function AuthenticatedApp({ auth, sessionClient }: { auth: SessionResponse; sessionClient: QueryClient }) {
  const [client] = useState(createQueryClient);
  return <SessionClientContext.Provider value={sessionClient}>
    <AuthContext.Provider value={auth}>
      <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>
    </AuthContext.Provider>
  </SessionClientContext.Provider>;
}

function AuthForm({ setup }: { setup: boolean }) {
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordMismatch, setPasswordMismatch] = useState(false);
  const confirmation = useRef<HTMLInputElement>(null);
  const [totpCode, setTotpCode] = useState("");
  const passwordInputType = showPasswords ? "text" : "password";
  const mutation = useMutation({
    mutationFn: () =>
      api<SessionResponse>(setup ? "/setup" : "/auth/login", {
        method: "POST",
        body: { email, password, ...(!setup && totpCode ? { totpCode } : {}) },
      }),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: ["session"], exact: true });
      setCsrfToken(data.csrfToken);
      client.setQueryData(["session"], data);
    },
  });
  return (
    <main className={`sv-auth-screen${setup ? " is-setup" : ""}`}>
      <div className="sv-auth-corner">
        <SidebarThemeToggle compact />
      </div>
      <div className="sv-auth-shell">
        <div className="sv-auth-bento">
          <div className="sv-auth-brand-row">
            <Brand />
            <span className="sv-version-chip">v0.7.3</span>
          </div>

          <div className="sv-auth-copy">
            <h1>
              {setup ? (
                <>
                  Set up your
                  <br />
                  <span>control plane.</span>
                </>
              ) : (
                <>
                  Your server.
                  <br />
                  <span>Under control.</span>
                </>
              )}
            </h1>
            <p>
              {setup
                ? "Create the first administrator account to unlock this Servus instance."
                : "Deploy apps, databases, and domains from one fast private workspace."}
            </p>
          </div>

          <div className="sv-auth-footer">
            <a
              href="https://servus.run/?ref=panel-login"
              target="_blank"
              rel="noopener noreferrer"
              className="sv-auth-powered"
            >
              <span>Powered by</span>
              <strong>servus.run</strong>
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
        </div>

        <section className="sv-auth-form-side" aria-labelledby="setup-form-heading">
          <div className="sv-auth-form-inner">
            <div className="sv-auth-form-head">
              <h2 id="setup-form-heading">
                {setup ? "Create administrator" : "Welcome back"}
              </h2>
              <p>
                {setup
                  ? "Use a strong password with at least 8 characters."
                  : "Sign in to your account to continue."}
              </p>
            </div>

            <form
              className="sv-auth-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (setup && confirmation.current?.value !== password) {
                  setPasswordMismatch(true);
                  confirmation.current?.focus();
                  return;
                }
                mutation.mutate();
              }}
            >
              <div className="sv-auth-field">
                <label htmlFor="setup-email">Email address</label>
                <input
                  id="setup-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  placeholder="you@example.com"
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>

              <div className="sv-auth-field">
                <div className="sv-auth-field-row">
                  <label htmlFor="setup-password">Password</label>
                  <button
                    type="button"
                    className="sv-auth-toggle-btn"
                    aria-controls={setup ? "setup-password setup-password-confirmation" : "setup-password"}
                    onClick={() => setShowPasswords((visible) => !visible)}
                  >
                    {showPasswords ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  id="setup-password"
                  name="password"
                  type={passwordInputType}
                  autoComplete={setup ? "new-password" : "current-password"}
                  placeholder={setup ? "At least 8 characters" : "Enter your password"}
                  minLength={setup ? 8 : undefined}
                  maxLength={128}
                  spellCheck={false}
                  autoCapitalize="none"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setPasswordMismatch(false);
                  }}
                  required
                />
              </div>

              {setup ? (
                <div className="sv-auth-field">
                  <label htmlFor="setup-password-confirmation">Confirm password</label>
                  <input
                    id="setup-password-confirmation"
                    name="passwordConfirmation"
                    ref={confirmation}
                    type={passwordInputType}
                    autoComplete="new-password"
                    placeholder="Repeat password"
                    maxLength={128}
                    spellCheck={false}
                    autoCapitalize="none"
                    required
                    onChange={() => setPasswordMismatch(false)}
                    aria-invalid={passwordMismatch}
                    aria-describedby={passwordMismatch ? "setup-password-error" : undefined}
                  />
                  {passwordMismatch ? (
                    <p id="setup-password-error" className="sv-auth-field-error" aria-live="polite">
                      Passwords do not match.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {!setup &&
              (totpCode ||
                (mutation.error instanceof RequestError &&
                  ["TWO_FACTOR_REQUIRED", "TWO_FACTOR_CODE_INVALID"].includes(mutation.error.code))) ? (
                <div className="sv-auth-field">
                  <label htmlFor="signin-totp">Authenticator or recovery code</label>
                  <input
                    id="signin-totp"
                    name="totpCode"
                    type="text"
                    autoComplete="one-time-code"
                    placeholder="123 456"
                    spellCheck={false}
                    autoCapitalize="none"
                    value={totpCode}
                    maxLength={64}
                    onChange={(event) => setTotpCode(event.target.value)}
                    required
                  />
                </div>
              ) : null}

              <ErrorNotice error={mutation.error} />

              <button className="sv-auth-submit" type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? (
                  <Spinner label={setup ? "Creating administrator" : "Signing in"} />
                ) : (
                  <>
                    <span>{setup ? "Create administrator" : "Sign in"}</span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          </div>
        </section>
      </div>
    </main>
  );
}

function useRuntime() {
  return useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    refetchInterval: 15_000,
  });
}
function useProjects() {
  return useQuery({
    queryKey: ["projects"],
    queryFn: () => api<Project[]>("/projects"),
    refetchInterval: 5_000,
  });
}

function useWorkspaceOrdering() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["workspace-ordering"],
    queryFn: ({ signal }) => api<WorkspaceOrdering>("/ordering", { signal }),
    staleTime: 30_000,
    retry: false,
  });
  const save = useMutation({
    mutationFn: (payload: { scope: WorkspaceOrderScope; parentId?: string; orderedIds: string[] }) =>
      api("/ordering", { method: "PUT", body: payload }),
    onMutate: async (payload) => {
      await client.cancelQueries({ queryKey: ["workspace-ordering"] });
      const prev = client.getQueryData<WorkspaceOrdering>(["workspace-ordering"]);
      client.setQueryData<WorkspaceOrdering>(["workspace-ordering"], (current) => {
        const base: WorkspaceOrdering = current ?? { projects: [], services: {} };
        if (payload.scope === "projects") {
          return { ...base, projects: payload.orderedIds };
        }
        return {
          ...base,
          services: { ...base.services, [payload.parentId!]: payload.orderedIds },
        };
      });
      return { prev };
    },
    onError: (_err, _payload, ctx) => {
      if (ctx?.prev) client.setQueryData(["workspace-ordering"], ctx.prev);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["workspace-ordering"] });
    },
  });
  return { ordering: query.data, saveOrdering: save };
}
function useActions(projectId?: string) {
  return useQuery({
    queryKey: ["actions", projectId ?? "all"],
    queryFn: () =>
      api<Action[]>(
        `/actions${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
      ),
    refetchInterval: 2_000,
  });
}

const ProjectSearchContext = createContext("");

type ServiceStatusFilter = "running" | "issues" | "stopped";
type ServiceKindFilter = "app" | "db";
type ServiceViewMode = "grid" | "list";
type DeploymentStatusFilter = "failed" | "succeeded" | "queued" | "running" | "cancelled";

const SERVICE_STATUS_FILTERS: readonly ServiceStatusFilter[] = ["running", "issues", "stopped"];
const SERVICE_KIND_FILTERS: readonly ServiceKindFilter[] = ["app", "db"];
const DEPLOYMENT_STATUS_FILTERS: readonly DeploymentStatusFilter[] = ["failed", "succeeded", "queued", "running", "cancelled"];

function parseStringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function parseEnumParam<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function useUserPreferences() {
  const { user } = useAuth();
  const sessionClient = useContext(SessionClientContext)!;
  const updatePreferences = (patch: Partial<NonNullable<SessionResponse["user"]["preferences"]>>) => {
    const merged = { ...user.preferences, ...patch };
    sessionClient.setQueryData<SessionResponse | null>(["session"], (prev) =>
      prev ? { ...prev, user: { ...prev.user, preferences: merged } } : prev,
    );
    try {
      if (patch.dashboardView) localStorage.setItem(`servus-dashboard-view:${user.id}`, patch.dashboardView);
      if (patch.projectServicesView) localStorage.setItem(`servus-project-services-view:${user.id}`, patch.projectServicesView);
    } catch { /* ignore */ }
    void api<{ preferences: NonNullable<SessionResponse["user"]["preferences"]> }>("/auth/preferences", {
      method: "PATCH",
      body: patch,
    }).catch(() => { /* fallback to localStorage in static fixtures */ });
  };
  return { preferences: user.preferences, updatePreferences };
}

function formatCompactBytes(bytes: number): string {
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
  const { t } = useI18n();
  const client = useQueryClient();
  const sessionClient = useContext(SessionClientContext)!;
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
    getItemProps: getProjectDragItemProps,
    getHandleProps: getProjectDragHandleProps,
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
      await sessionClient.cancelQueries({ queryKey: ["session"], exact: true });
      setCsrfToken("");
      client.clear();
      sessionClient.setQueryData(["session"], null);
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
          <Link to="/" className="brand-link" aria-label="Servus overview" data-tooltip={compactRail ? "Servus · v0.7.3" : undefined}>
            {compactRail ? (
              <span className="brand-symbol" aria-hidden="true">
                <ServusMark size={24} />
              </span>
            ) : (
              <Brand />
            )}
          </Link>
          {!compactRail ? <span className="sv-version-chip">v0.7.3</span> : null}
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
                aria-label="Sign out"
                data-tooltip="Sign out"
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
                  <span>Quick Search</span>
                </span>
                <kbd className="sv-kbd">⌘K</kbd>
              </button>
              <SidebarThemeToggle />
              <div className="sv-sidebar-lang-row">
                <span>Language</span>
                <LocaleSwitcher />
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

            <nav className="sv-context-project-list sv-drag-list" aria-label="Quick project navigation">
              {sidebarProjects
                .filter((project) => {
                  const q = overviewSidebarFilter.trim().toLowerCase();
                  return !q || project.name.toLowerCase().includes(q);
                })
                .map((project, idx) => (
                  <div
                    key={project.id}
                    className="sv-drag-item"
                    style={{ display: "flex", alignItems: "center", gap: 2 }}
                    {...getProjectDragItemProps(project.id)}
                  >
                    {user.role === "admin" && !overviewSidebarFilter.trim() && sidebarProjects.length > 1 ? (
                      <button {...getProjectDragHandleProps(project, idx)}>
                        <GripVertical size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: project.id }}
                      className="sv-context-service-item"
                      style={{ flex: 1, minWidth: 0 }}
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
                <button type="button" className="sv-search-pill-action" onClick={() => setPaletteOpen(true)} aria-label="Open quick search" title="Quick search (⌘K)">⌘K</button>
              </div> : null}
            </div>
          </header>
          <main id="main-content" className={`content ${path === "/" ? "content-dashboard" : ""} ${isDualPane ? "is-dual-pane" : ""}`} ref={mainRef} tabIndex={-1}>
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

function Modal({
  title,
  description,
  children,
  onClose,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby="modal-title"
      aria-describedby="modal-description"
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-heading">
        <div>
          <h2 id="modal-title">{title}</h2>
          <p id="modal-description">{description}</p>
        </div>
        <button
          onClick={onClose}
          className="icon-button"
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function CreateProject({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const mutation = useMutation({
    mutationFn: () =>
      api<Project>("/projects", {
        method: "POST",
        body: { name },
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
    <Modal
      title="Create a project"
      description="Give related applications a place to work together."
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <label>
          Project name
          <input
            autoFocus
            name="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. production"
            pattern="[a-z0-9][a-z0-9-]*"
            required
            maxLength={63}
          />
          <small>Use lowercase letters, numbers, and hyphens.</small>
        </label>
        <ErrorNotice error={mutation.error} />
        <div className="modal-footer">
          <button className="button" type="button" onClick={onClose}>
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
      </form>
    </Modal>
  );
}

function Dashboard() {
  const { user } = useAuth();
  const { preferences, updatePreferences } = useUserPreferences();
  const projects = useProjects();
  const navigate = useNavigate();
  const dashboardSearch = dashboardRoute.useSearch();
  const search = useContext(ProjectSearchContext);
  const [showCreate, setShowCreate] = useState(false);
  const [showCreateService, setShowCreateService] = useState(false);
  const writableProjects = (projects.data ?? []).filter((project) => project.canWrite === true);
  return <>
    <DashboardOverview
      projects={projects.data}
      loading={projects.isPending}
      error={projects.error}
      userId={user.id}
      canCreate={user.role === "admin"}
      canCreateService={writableProjects.length > 0}
      statusFilter={dashboardSearch.status ?? "all"}
      onStatusFilterChange={(next) => {
        void navigate({
          to: "/",
          search: {
            ...dashboardSearch,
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
      <CreateService
        projectId={writableProjects[0]!.id}
        projects={writableProjects}
        admin={user.role === "admin"}
        serviceNames={[]}
        onClose={() => setShowCreateService(false)}
      />
    ) : null}
  </>;
}

type ProjectTab = "services" | "compose" | "templates" | "settings" | "environment" | "activity" | "migration";
const PROJECT_TABS: readonly ProjectTab[] = ["services", "compose", "templates", "settings", "environment", "activity", "migration"];

function ProjectContextSidebar({
  projectId,
  projectName,
  services,
  activeServiceId,
  canWrite,
  onAddService,
  children,
}: {
  projectId?: string;
  projectName?: string;
  services: Service[];
  activeServiceId?: string;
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
  const normalizedFilter = sidebarFilter.trim().toLowerCase();
  const {
    orderedItems: orderedServices,
    announcement: serviceOrderAnnouncement,
    getItemProps: getServiceDragItemProps,
    getHandleProps: getServiceDragHandleProps,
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

      {safeServices.length >= 6 ? (
        <div className="sv-context-filter">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={sidebarFilter}
            onChange={(event) => setSidebarFilter(event.target.value)}
            placeholder="Filter services…"
            aria-label="Filter project services"
          />
        </div>
      ) : null}

      <div className="sv-sr-only" role="status" aria-live="polite">
        {serviceOrderAnnouncement}
      </div>

      <div className="sv-context-service-list sv-drag-list">
        {filteredServices.length ? (
          filteredServices.map((svc, idx) => (
            <div
              key={svc.id}
              className="sv-drag-item"
              style={{ display: "flex", alignItems: "center", gap: 2 }}
              {...getServiceDragItemProps(svc.id)}
            >
              {canWrite && projectId && !normalizedFilter && filteredServices.length > 1 ? (
                <button {...getServiceDragHandleProps(svc, idx)}>
                  <GripVertical size={13} aria-hidden="true" />
                </button>
              ) : null}
              <Link
                to="/services/$serviceId"
                params={{ serviceId: svc.id }}
                viewTransition={false}
                className={`sv-context-service-item ${activeServiceId === svc.id ? "is-active" : ""}`}
                style={{ flex: 1, minWidth: 0 }}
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
          ))
        ) : (
          <p className="sidebar-hint" style={{ paddingInline: 8, margin: "4px 0" }}>
            {safeServices.length ? "No matching services" : "No services yet"}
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

function ProjectPage() {
  const { user } = useAuth();
  const { preferences, updatePreferences } = useUserPreferences();
  const { projectId } = useParams({ strict: false });
  const {
    tab: requestedTab,
    q: urlQuery,
    status: urlStatus,
    kind: urlKind,
  } = projectRoute.useSearch();
  const navigate = useNavigate();
  const projects = useProjects();
  const project = projects.data?.find((item) => item.id === projectId);
  const actions = useActions(projectId);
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

  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    refetchInterval: 30_000,
  });

  // Normalize legacy deep links into the clean Servus workspace views:
  // - templates / compose -> Templates & Create Hub (with sub-tabs Templates | Modules | Compose)
  // - settings / environment / migration -> Project Settings (Shared Env, Saved Scripts, Export/Import, Danger Zone)
  const resolvedView: "services" | "templates" | "settings" | "activity" =
    requestedTab === "templates" || requestedTab === "compose"
      ? "templates"
      : requestedTab === "settings" || requestedTab === "environment" || requestedTab === "migration"
        ? "settings"
        : requestedTab === "activity"
          ? "activity"
          : "services";

  const [catalogSubTab, setCatalogSubTab] = useState<"templates" | "modules" | "compose">(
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
    refetchInterval: 2_000,
  });

  const allServices = services.data ?? [];
  const runningCount = allServices.filter((s) => s.state === "running").length;
  const stoppedCount = allServices.filter((s) => s.state === "stopped").length;
  const issuesCount = allServices.filter(
    (s) =>
      s.state === "failed" ||
      s.state === "unknown" ||
      s.state === "pending" ||
      (s.deployedRevision !== null && s.revision !== s.deployedRevision),
  ).length;
  const hasApps = allServices.some((s) => !s.kind || s.kind === "app");
  const hasDbs = allServices.some((s) => s.kind && s.kind !== "app");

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
      if (savedProjectServiceOrder?.length) {
        const ai = savedProjectServiceOrder.indexOf(a.id);
        const bi = savedProjectServiceOrder.indexOf(b.id);
        const ar = ai === -1 ? Number.MAX_SAFE_INTEGER : ai;
        const br = bi === -1 ? Number.MAX_SAFE_INTEGER : bi;
        if (ar !== br) return ar - br;
      }
      const rank = (s: Service) => (s.state === "failed" ? 3 : s.state === "unknown" ? 2 : s.state === "deploying" ? 1 : 0);
      return rank(b) - rank(a) || a.name.localeCompare(b.name);
    });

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
                  <span>Templates</span>
                </>
              ) : resolvedView === "settings" ? (
                <>
                  <span className="sv-service-crumb-sep">/</span>
                  <span>Settings</span>
                </>
              ) : null}
            </h1>

            <div className="sv-service-top-actions">
              {project?.canWrite ? (
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => setCreate(true)}
                >
                  <Plus size={15} aria-hidden="true" />
                  New service
                </button>
              ) : null}
              <button
                type="button"
                className={`button ${resolvedView === "templates" ? "button-primary" : ""}`}
                onClick={() => openView(resolvedView === "templates" ? "services" : "templates")}
              >
                <Sparkles size={15} aria-hidden="true" />
                Templates
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Project settings"
                title="Project settings"
                aria-pressed={resolvedView === "settings"}
                onClick={() => openView(resolvedView === "settings" ? "services" : "settings")}
              >
                <Settings size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          {resolvedView === "services" ? (
            <div className="sv-project-services-wrap">
              <ErrorNotice error={services.error} />
              {services.isPending ? (
                <Skeleton kind="table" label="Loading services" />
              ) : services.error ? null : allServices.length ? (
                <>
                  <div className="sv-project-toolbar">
                    <div className="sv-project-search">
                      <Search size={14} aria-hidden="true" />
                      <input
                        type="search"
                        value={serviceFilter}
                        onChange={(event) => updateServiceFilter(event.target.value)}
                        placeholder={`Filter ${allServices.length} services by name, image, domain…`}
                        aria-label="Filter services in project"
                      />
                    </div>

                    <div className="sv-project-toolbar-right">
                      <div className="sv-status-pills" role="group" aria-label="Filter by status">
                        {(
                          [
                            { key: "all", label: "All", count: allServices.length },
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

                  {!filteredServices.length ? (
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
                        const kind = service.kind ?? "app";
                        const tone = kind === "postgres" ? "postgres" : kind === "redis" ? "redis" : kind !== "app" ? "db" : "app";
                        const kindLabel =
                          kind === "app"
                            ? "Application"
                            : kind === "postgres"
                              ? "PostgreSQL"
                              : kind === "mariadb"
                                ? "MariaDB"
                                : kind === "mysql"
                                  ? "MySQL"
                                  : kind === "mongodb"
                                    ? "MongoDB"
                                    : "Redis";
                        const primaryDomain =
                          service.domains?.find((d) => d.primary)?.hostname ??
                          service.domains?.[0]?.hostname ??
                          (service.hostname && !service.hostname.endsWith(".internal") ? service.hostname : null);
                        const subtitleKind =
                          kind !== "app" ? "database" : primaryDomain ? "domain" : "image";
                        const subtitle =
                          kind !== "app"
                            ? `${service.image} · :${service.port}`
                            : primaryDomain ?? service.image;
                        const pendingDeploy =
                          service.deployedRevision !== null && service.revision !== service.deployedRevision;
                        const showErrorLine = service.state === "failed" && Boolean(service.lastError);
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
                                  ) : (
                                    <span className="dashboard-service-endpoint" title={subtitle}>
                                      {subtitleKind === "domain" ? (
                                        <Globe2 size={11} aria-hidden="true" />
                                      ) : subtitleKind === "database" ? (
                                        <Database size={11} aria-hidden="true" />
                                      ) : (
                                        <Box size={11} aria-hidden="true" />
                                      )}
                                      <span>{subtitle}</span>
                                    </span>
                                  )}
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
                          const tone = kind === "postgres" ? "postgres" : kind === "redis" ? "redis" : kind !== "app" ? "db" : "app";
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

                              <span className="sv-dense-row-source mono truncate" title={sourceSummary}>
                                {sourceSummary}
                              </span>

                              <span className="sv-dense-row-status">
                                <Badge status={service.state} />
                                {pendingDeploy ? (
                                  <span className="sv-dense-pending" title="Pending deployment">
                                    <GitBranch size={12} aria-hidden="true" />
                                  </span>
                                ) : null}
                              </span>

                              <span className="sv-dense-row-runtime mono">
                                {service.replicas}× · r{service.revision}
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
                    or launch a ready-to-use template, WordPress, Box, or Compose stack.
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
                  onClick={() => setCatalogSubTab("templates")}
                >
                  Templates
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={catalogSubTab === "modules"}
                  className={catalogSubTab === "modules" ? "is-active" : ""}
                  onClick={() => setCatalogSubTab("modules")}
                >
                  WordPress &amp; Box
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={catalogSubTab === "compose"}
                  className={catalogSubTab === "compose" ? "is-active" : ""}
                  onClick={() => setCatalogSubTab("compose")}
                >
                  Compose
                </button>
              </div>
              {catalogSubTab === "templates" ? (
                <TemplateProjects projectId={projectId} canWrite={project?.canWrite === true} />
              ) : catalogSubTab === "modules" ? (
                <DedicatedModulesSection projectId={projectId} canWrite={project?.canWrite === true} />
              ) : (
                <ComposeProjects projectId={projectId} canWrite={project?.canWrite === true} />
              )}
            </div>
          ) : resolvedView === "settings" && projectId && project ? (
            <div className="sv-page">
              <ProjectExtras projectId={projectId} services={services.data ?? []} canWrite={project.canWrite === true} />
              <ProjectMigrationSection projectId={projectId} projectName={project.name} admin={user.role === "admin"} canWrite={project.canWrite === true} />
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
            <ActivityFeed scopedProjectId={projectId} />
          ) : null}
        </div>
      </div>

      {create && projectId ? (
        <CreateService
          projectId={projectId}
          admin={user.role === "admin"}
          serviceNames={services.data?.map((service) => service.name) ?? []}
          onClose={() => setCreate(false)}
        />
      ) : null}
    </div>
  );
}

function ActionsTable({
  actions,
  loading,
  onSelect,
  selectedId,
  emptyMessage,
}: {
  actions: Action[];
  loading?: boolean;
  onSelect?: (action: Action) => void;
  selectedId?: string;
  emptyMessage?: string;
}) {
  if (loading)
    return (
      <Skeleton kind="table" label="Loading activity" />
    );
  if (!actions.length)
    return (
      <div className="surface empty-activity">
        <span className="activity-empty-icon">
          <Activity size={22} />
        </span>
        <div>
          <strong>{emptyMessage ? "No matching operations" : "No operations yet"}</strong>
          <p>{emptyMessage ?? "Deployments and service actions will appear here."}</p>
        </div>
      </div>
    );
  return (
    <div className="surface action-table">
      <div className="action-table-head">
        <span>Operation</span>
        <span>Status</span>
        <span>Phase</span>
        <span>Started</span>
      </div>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className="action-row"
          aria-pressed={selectedId !== undefined ? selectedId === action.id : undefined}
          onClick={() =>
            onSelect
              ? onSelect(action)
              : void router.navigate({
                  to: "/services/$serviceId",
                  params: { serviceId: action.serviceId },
                  search: { tab: "deployments", action: action.id },
                })
          }
        >
          <div className="action-name">
            <span
              className={`action-glyph ${pendingAction(action) ? "in-progress" : ""}`}
            >
              {pendingAction(action) ? (
                <LoaderCircle size={17} className="spin" />
              ) : action.status === "succeeded" ? (
                <Check size={17} />
              ) : action.status === "failed" ? (
                <CircleAlert size={17} />
              ) : (
                <Terminal size={17} />
              )}
            </span>
            <span>
              <strong>
                {action.type[0]?.toUpperCase()}
                {action.type.slice(1)} service
              </strong>
              <small>
                <span className="mono" title={action.id}>{shortId(action.id)}</span>
                <span className="deployment-run-time"> · <time dateTime={action.createdAt} title={formatDate(action.createdAt)}>{relative(action.createdAt)}</time></span>
              </small>
            </span>
          </div>
          <Badge status={action.status} />
          <span className="action-phase">
            {action.phase.replaceAll("_", " ")}
          </span>
          <span className="action-time">
            {relative(action.createdAt)}
            <ChevronRight size={15} />
          </span>
        </button>
      ))}
    </div>
  );
}

const compactServiceLayout = "(max-width: 980px)";
const serviceTabGroups: { title: string; sections: ServiceTab[] }[] = [
  { title: "Observe", sections: ["overview", "deployments", "security", "logs", "console"] },
  { title: "Configure", sections: ["source", "environment", "domains", "scripts", "resources"] },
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
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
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
        onClick={() => dialog.current?.close()}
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
    return <nav className="sv-context-nav" aria-label="Service sections">{serviceTabs.map(sectionLink)}</nav>;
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
  const { tab = "overview", action: selectedAction, status: urlDeploymentStatus } = serviceRoute.useSearch();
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
    refetchInterval: destroying ? false : 2_000,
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
    refetchInterval: 5_000,
    placeholderData: keepPreviousData,
  });
  const liveMetricsQuery = useQuery({
    queryKey: ["service-metrics", serviceId],
    queryFn: () => api<ServiceMetrics>(`/services/${serviceId}/metrics`),
    enabled: !!serviceId && serviceQuery.data?.state === "running",
    refetchInterval: 5_000,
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
    queryFn: () => api<{status:"not_deployed"|"unavailable"|"available"; sections:string[];deployedPrimaryDomain?:DomainConfig|null;deployedDomains?:DomainConfig[]}>(`/services/${serviceId}/configuration-changes`),
    enabled: !!serviceId && !!serviceQuery.data && serviceQuery.data.deployedRevision !== null && serviceQuery.data.revision !== serviceQuery.data.deployedRevision,
    placeholderData: keepPreviousData,
  });
  const actionsQuery = useQuery({
    queryKey: ["service-actions", serviceId],
    queryFn: () => api<Action[]>(`/services/${serviceId}/actions`),
    enabled: !!serviceId,
    refetchInterval: 1_500,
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
  const filteredActions = deploymentStatus ? actions.filter(action => action.status === deploymentStatus) : actions;
  const actionId = selectedAction ?? filteredActions[0]?.id;
  const domains = service.domains ?? [
    { hostname: service.hostname, port: service.port, primary: true },
  ];
  const savedPrimaryDomain = domains.find((domain) => domain.primary) ?? domains[0];
  const savedPrimaryAlreadyDeployed = Boolean(
    savedPrimaryDomain &&
      changesQuery.data?.status === "available" &&
      changesQuery.data.deployedDomains?.some(
        (d) =>
          d.hostname === savedPrimaryDomain.hostname &&
          (d.pathPrefix ?? "/") === (savedPrimaryDomain.pathPrefix ?? "/"),
      ),
  );
  const primaryDomain = service.deployedRevision === null ? null : changed
    ? savedPrimaryAlreadyDeployed
      ? savedPrimaryDomain
      : changesQuery.data?.status === "available"
        ? changesQuery.data.deployedPrimaryDomain
        : savedPrimaryDomain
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
      {service.source?.type === "git" ? <button className="button" type="button" disabled={busy} onClick={() => setConfirmOp("force-rebuild")}>Force rebuild</button> : null}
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
                <span>CPU <strong>{liveMetrics ? `${liveMetrics.cpuPercent.toFixed(1)}%` : "0.0%"}</strong></span>
                <span>Memory <strong>{liveMetrics ? formatCompactBytes(liveMetrics.memoryBytes) : "0 B"}</strong></span>
                <span>
                  Network I/O{" "}
                  <strong>
                    {liveMetrics
                      ? `${formatCompactBytes(liveMetrics.networkRxBytes)} / ${formatCompactBytes(liveMetrics.networkTxBytes)}`
                      : "0 B / 0 B"}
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

          <ErrorNotice error={execute.error} />
          {service.lastError && !(tab === "deployments" && actions[0]?.status === "failed" && actionId === actions[0].id) ? (
            <div className="error-notice">
              <CircleAlert size={17} />
              <span>{service.lastError}</span>
            </div>
          ) : null}
          {changed ? (
            <div id="configuration-changes" className="change-notice">
              <GitBranch size={17} />
              <div>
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
                {changesQuery.data?.status === "available" ? <span>{changesQuery.data.sections.length ? `Changed: ${changesQuery.data.sections.join(", ")}.` : "No configuration differences found."}</span> : changesQuery.data?.status === "unavailable" ? <span>Details for the running revision are unavailable.</span> : null}
              </div>
            </div>
          ) : null}

          {tab === "deployments" ? (
            <div className="operations-grid deployment-workspace">
              <div className="deployment-history">
                <div className="section-heading deployment-history-heading">
                  <h2>Deployments and operations</h2>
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
          ) : tab !== "overview" ? (
            <ServiceConfigurationPanel
              key={`${service.id}-${tab}`}
              service={service}
              tab={tab}
              admin={user.role === "admin"}
              canWrite={canWrite}
            />
          ) : (
            <>
              <ServiceMetricsPanel service={service} />
              <div className="service-overview-grid">
                {database ? (
                  <>
                    <DatabaseConnection service={service} admin={user.role === "admin"} canWrite={canWrite} />
                    <DatabaseAdminTools service={service} canWrite={canWrite} />
                  </>
                ) : (
                  <section className="surface details-card">
                    <div className="card-heading">
                      <Globe2 size={18} />
                      <h2>Networking</h2>
                    </div>
                    <div className="detail-row">
                      <span>Primary hostname</span>
                      {appUrl && primaryDomain ? (
                        <a
                          className="mono"
                          href={appUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {primaryDomain.hostname}
                          <ArrowUpRight size={13} />
                        </a>
                      ) : (
                        <strong>Private service</strong>
                      )}
                    </div>
                    <div className="detail-row">
                      <span>Configured domains</span>
                      <strong>{domains.length}</strong>
                    </div>
                    <div className="detail-row">
                      <span>Container port</span>
                      <strong className="mono">{service.port}</strong>
                    </div>
                    <div className="detail-row">
                      <span>Ingress</span>
                      <strong>
                        HTTP{" "}
                        <span className="muted mono">
                          :{runtime.data?.ingressPort ?? 18080}
                        </span>
                      </strong>
                    </div>
                  </section>
                )}
                <section className="surface details-card">
                  <div className="card-heading">
                    <Layers3 size={18} />
                    <h2>Deployment</h2>
                  </div>
                  <div className="detail-row">
                    <span>Type</span>
                    <strong>{service.kind ?? "app"}</strong>
                  </div>
                  <div className="detail-row">
                    <span>Replicas</span>
                    <strong>{service.replicas}</strong>
                  </div>
                  <div className="detail-row">
                    <span>Saved revision</span>
                    <strong className="mono">{service.revision}</strong>
                  </div>
                  <div className="detail-row">
                    <span>Deployed revision</span>
                    <strong className="mono">
                      {service.deployedRevision ?? "Not deployed"}
                    </strong>
                  </div>
                  {service.sourceCommit ? (
                    <div className="detail-row">
                      <span>Built commit</span>
                      <strong className="mono" title={service.sourceCommit}>
                        {service.sourceCommit.slice(0, 12)}
                      </strong>
                    </div>
                  ) : null}
                  {service.imageDigest ? (
                    <div className="detail-row">
                      <span>Image digest</span>
                      <strong
                        className="mono digest-value"
                        title={service.imageDigest}
                      >
                        {service.imageDigest}
                      </strong>
                    </div>
                  ) : null}
                </section>
              </div>
            </>
          )}
        </div>
      </div>

      {createInProject ? (
        <CreateService
          projectId={service.projectId}
          admin={user.role === "admin"}
          serviceNames={projectServicesQuery.data?.map((s) => s.name) ?? [service.name]}
          onClose={() => setCreateInProject(false)}
        />
      ) : null}
    </div>
  );
}

function ActionLog({ actionId, service, busy = false, onRedeployed }: {
  actionId?: string;
  service?: Service;
  busy?: boolean;
  onRedeployed?: (action: Action) => void;
}) {
  const [confirmRedeploy, setConfirmRedeploy] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [copyState, setCopyState] = useState("");
  const [followOutput, setFollowOutput] = useState(true);
  const operationOutputRef = useRef<HTMLDivElement>(null);
  const buildOutputRef = useRef<HTMLPreElement>(null);
  const detail = useQuery({
    queryKey: ["action", actionId],
    queryFn: () => api<ActionDetail>(`/actions/${actionId}`),
    enabled: !!actionId,
    refetchInterval: (query) =>
      query.state.data && !pendingAction(query.state.data.action)
        ? false
        : 1_000,
  });
  const wrongService = !!(service && detail.data && service.id !== detail.data.action.serviceId);
  const queryClientLocal = useQueryClient();
  const buildLog = useQuery({
    queryKey:["build-log",actionId],
    queryFn:()=>api<{available:boolean;text:string;truncated:boolean}>(`/actions/${actionId}/build-log`),
    enabled:!wrongService && !!actionId && detail.data?.action.type === "deploy",
    refetchInterval: detail.data && pendingAction(detail.data.action) ? 2_000 : false,
    retry: 2,
  });
  const terminalStatus = detail.data && !pendingAction(detail.data.action) ? detail.data.action.status : null;
  useEffect(() => {
    if (terminalStatus && actionId && detail.data?.action.type === "deploy") {
      void queryClientLocal.invalidateQueries({ queryKey: ["build-log", actionId] });
    }
  }, [terminalStatus, actionId, detail.data?.action.type, queryClientLocal]);
  const project = useQuery({queryKey:["project-access",detail.data?.action.projectId],queryFn:()=>api<Project>(`/projects/${detail.data!.action.projectId}`),enabled:!wrongService && !!onRedeployed && !!detail.data?.action.projectId});
  const redeploy = useMutation({
    mutationFn:()=>api<Action>(`/services/${detail.data!.action.serviceId}/deployments/${detail.data!.action.id}/redeploy`,{method:"POST",body:{confirm:true},idempotent:true}),
    onSuccess:action=>{setConfirmRedeploy(false);onRedeployed?.(action);},
  });
  const sourceCommit = detail.data?.events.find(event => /^Source commit: [a-f0-9]{40,64}$/.test(event.message))?.message.slice('Source commit: '.length);
  const deployedImage = detail.data?.events.find(event => event.message.startsWith('Deployed image: '))?.message.slice('Deployed image: '.length);
  const started = detail.data?.events.find(event => event.message === 'Worker claimed the durable deployment job.')?.createdAt;
  const startTime = started ? Date.parse(started) : NaN;
  const endTime = detail.data?.action.finishedAt ? Date.parse(detail.data.action.finishedAt) : Date.now();
  const duration = Number.isFinite(startTime) && Number.isFinite(endTime) && endTime >= startTime ? Math.floor((endTime-startTime)/1000) : undefined;
  const buildLines = buildLog.data?.text.split('\n').filter(line => line.toLowerCase().includes(logSearch.toLowerCase())).join('\n') ?? '';
  const failure = detail.data ? deploymentFailure(detail.data.action, buildLog.data) : undefined;
  useEffect(()=>{
    if(!followOutput)return;
    for(const node of [operationOutputRef.current,buildOutputRef.current])if(node)node.scrollTop=node.scrollHeight;
  },[followOutput,detail.data?.events,buildLog.data?.text,logSearch]);
  const pauseIfScrolledUp = (node:HTMLElement) => {if(node.scrollHeight-node.scrollTop-node.clientHeight>32)setFollowOutput(false);};
  const canRedeploy = !!onRedeployed && !!project.data?.canWrite && detail.data?.action.type === "deploy" && detail.data.action.status === "succeeded" && !!deployedImage && /^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9][a-zA-Z0-9._/:@-]*@sha256:[a-f0-9]{64})$/.test(deployedImage);
  if (wrongService) {
    return <section className="log-card"><ErrorNotice error={new Error("This operation belongs to another service.")} /></section>;
  }
  return (
    <section className="log-card">
      <div className="log-heading">
        <span>
          <Terminal size={16} />
          {detail.data
            ? `${detail.data.action.type[0]?.toUpperCase()}${detail.data.action.type.slice(1)} output`
            : "Operation output"}
        </span>
        <span>
          {detail.data ? (
            <Badge status={detail.data.action.status} />
          ) : (
            <span className="log-id">Waiting for an operation</span>
          )}
        </span>
      </div>
      {failure || (service && detail.data?.action.type === "deploy") ? (
        <div className="deploy-diagnosis">
          {failure ? (
            <>
              <div className="deploy-failure">
                <h3>{failure.title}</h3>
                <p>{failure.cause}</p>
                {failure.nextStep ? <p>{failure.nextStep}</p> : null}
              </div>
              {failure.stage ? (
                <ol className="deploy-phases" aria-label="Deployment stages">
                  <li>Queued</li>
                  <li className="failed">{failure.stage === "source" ? "Source preparation failed" : "Build failed"}</li>
                  <li>Apply {failure.laterStagesUnreached ? "skipped" : "unconfirmed"}</li>
                  <li>Health check {failure.laterStagesUnreached ? "skipped" : "unconfirmed"}</li>
                </ol>
              ) : null}
            </>
          ) : null}
          {service ? (
            <div className="deploy-revision">
              <div>
                <strong>Last deployed revision {service.deployedRevision ?? "—"}</strong>
                <small>{service.deployedRevision === null ? "No revision deployed yet" : "Live service health is unverified in this view"}</small>
              </div>
              <Link className="button button-small" to="/services/$serviceId" params={{ serviceId: service.id }} search={{ tab: "logs" }} viewTransition={false}>
                Open service logs <ChevronRight size={14} aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
      {detail.data ? <div className="operation-tools">
        <div className="operation-meta"><span>Progress: {deploymentProgress(detail.data.action,buildLog.data)}</span><span>Queued: {new Date(detail.data.action.createdAt).toLocaleString()}</span>{started ? <span>Started: {new Date(started).toLocaleString()}</span> : null}{duration!==undefined ? <span>Duration: {Math.floor(duration/60)}m {duration%60}s</span> : null}{detail.data.action.finishedAt ? <span>Finished: {new Date(detail.data.action.finishedAt).toLocaleString()}</span> : null}{sourceCommit ? <span>Commit: <code>{sourceCommit}</code></span> : null}{deployedImage ? <span>Image: <code>{deployedImage}</code></span> : null}</div>
        <label>Search output <input type="search" value={logSearch} onChange={event => setLogSearch(event.target.value)} /></label>
        <button type="button" className="button button-small" aria-pressed={followOutput} onClick={()=>setFollowOutput(value=>!value)}>{followOutput ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button>
        <button type="button" className="button button-small" onClick={() => {
          const events = detail.data!.events.map(event => `${event.createdAt} ${event.level.toUpperCase()} ${event.message}`).join("\n");
          const text = buildLog.data?.available && buildLog.data.text ? `${events}\n\nBuild output${buildLog.data.truncated?' (recent output)':''}:\n${buildLog.data.text}` : events;
          if(!navigator.clipboard){setCopyState("Unable to copy output");return;}
          void navigator.clipboard.writeText(text).then(() => setCopyState("Copied"), () => setCopyState("Unable to copy output"));
        }}>Copy all output</button><span role="status">{copyState}</span>
      </div> : null}
      <div
        className="log-body"
        ref={operationOutputRef}
        onScroll={event=>pauseIfScrolledUp(event.currentTarget)}
        role="log"
        aria-label="Operation output"
        aria-live="polite"
      >
        {!actionId ? (
          <p className="log-placeholder">Deployment output will appear here.</p>
        ) : detail.isPending && !detail.data ? (
          <Spinner label="Connecting to operation" />
        ) : detail.error && !detail.data ? (
          <ErrorNotice error={detail.error} />
        ) : (
          <>
            {detail.error ? (
              <div className="sv-inline-poll-warning" role="status">
                Connection interrupted while refreshing live status. Retrying automatically...
              </div>
            ) : null}
            {detail.data?.events.filter(event => event.message.toLowerCase().includes(logSearch.toLowerCase())).map((event) => (
              <div key={event.id} className={`log-line log-${event.level}`}>
                <time>
                  {new Date(event.createdAt).toLocaleTimeString("en", {
                    hour12: false,
                  })}
                </time>
                <span>{event.message}</span>
              </div>
            ))}
            {detail.data && detail.data.events.length > 0 && logSearch && !detail.data.events.some(event => event.message.toLowerCase().includes(logSearch.toLowerCase())) ? <p className="log-placeholder">No output matches your search.</p> : null}
            {detail.data && !detail.data.events.length ? (
              <p className="log-placeholder">
                {pendingAction(detail.data.action) ? "Waiting for operation events…" : "No operation events were recorded."}
              </p>
            ) : null}
            {detail.data?.action.error ? (
              <div className="log-line log-error">
                <span>{detail.data.action.error}</span>
              </div>
            ) : null}
            {detail.data && pendingAction(detail.data.action) ? (
              <span className="log-cursor" />
            ) : null}
          </>
        )}
      </div>
      {detail.data?.action.type === "deploy" ? <details className="build-log-details" onToggle={()=>{if(followOutput && buildOutputRef.current)buildOutputRef.current.scrollTop=buildOutputRef.current.scrollHeight;}}>
        <summary>Build output {buildLog.data?.truncated ? "(recent output)" : ""}</summary>
        {buildLog.isPending ? <Spinner label="Loading build output" /> : buildLog.error ? <ErrorNotice error={buildLog.error} /> : buildLog.data?.available ? <pre ref={buildOutputRef} onScroll={event=>pauseIfScrolledUp(event.currentTarget)}>{buildLog.data.text ? buildLines || "No build output matches your search." : "Waiting for build output..."}</pre> : <p>Build output is not available for this operation.</p>}
      </details> : null}
      {canRedeploy ? <div className="historical-deploy-action"><button type="button" className="button button-small" disabled={busy || redeploy.isPending} onClick={()=>{redeploy.reset();setConfirmRedeploy(true);}}>Redeploy this version</button></div> : null}
      {confirmRedeploy ? <FeatureModal title="Redeploy this version?" description="The selected image and its saved application configuration will be deployed." onClose={()=>setConfirmRedeploy(false)} dismissible={!redeploy.isPending}>
        <p>This does not restore database contents, reverse migrations, or undo external changes. The image must still be available.</p>
        <ErrorNotice error={redeploy.error} />
        <div className="historical-deploy-actions"><button type="button" className="button" disabled={redeploy.isPending} onClick={()=>setConfirmRedeploy(false)}>Cancel</button><button type="button" className="button button-primary" disabled={redeploy.isPending} onClick={()=>redeploy.mutate()}>{redeploy.isPending ? "Queuing..." : "Redeploy version"}</button></div>
      </FeatureModal> : null}
      <div className="log-footer">
        <span>Persisted operation history</span>
        {actionId ? <span className="mono">{shortId(actionId)}</span> : null}
      </div>
    </section>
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
      <ActivityFeed
        initialSearch={urlQuery ?? ""}
        initialStatus={urlStatus ?? "all"}
        initialProject={urlProject ?? ""}
        initialType={urlType ?? ""}
        onFiltersChange={(patch) => updateActivitySearch(patch)}
        onInspectAction={(action) => updateActivitySearch({ action: action.id })}
        onTotalChange={setTotalCount}
      />
      {selected ? (
        <FeatureModal
          title="Operation output"
          description="Persisted operation timeline and deployment logs."
          onClose={() => updateActivitySearch({ action: undefined })}
        >
          <ActionLog key={selected} actionId={selected} />
        </FeatureModal>
      ) : null}
    </div>
  );
}

function MonitorRoutePage() {
  const { user } = useAuth();
  const projects = useProjects();
  return <MonitorPage projects={projects.data ?? []} admin={user.role === "admin"} />;
}

function SecurityRoutePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { filter, q } = securityRoute.useSearch();
  return (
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
  );
}

function SettingsPage() {
  const runtime = useRuntime();
  const { user } = useAuth();
  const admin = user.role === "admin";
  return (
    <div className="sv-dual-layout">
      <aside className="sv-context-sidebar" aria-label="Settings menu">
        <div className="sv-context-section-head"><span>User</span></div>
        <nav className="sv-context-nav" aria-label="Settings sections">
          <a href="#appearance">
            <span className="sv-context-nav-label">
              <Palette size={15} aria-hidden="true" />
              <span>Appearance</span>
            </span>
          </a>
          <a href="#account-access">
            <span className="sv-context-nav-label">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Account &amp; access</span>
            </span>
          </a>
          <div className="sv-context-section-head" style={{ marginTop: 10 }}><span>Server</span></div>
          <a href="#instance">
            <span className="sv-context-nav-label">
              <Server size={15} aria-hidden="true" />
              <span>Instance</span>
            </span>
          </a>
          {admin ? (
            <>
              <a href="#connectivity">
                <span className="sv-context-nav-label">
                  <Globe2 size={15} aria-hidden="true" />
                  <span>Connectivity</span>
                </span>
              </a>
              <a href="#settings-backups">
                <span className="sv-context-nav-label">
                  <Database size={15} aria-hidden="true" />
                  <span>Backups</span>
                </span>
              </a>
              <a href="#host-administration">
                <span className="sv-context-nav-label">
                  <HardDrive size={15} aria-hidden="true" />
                  <span>Host</span>
                </span>
              </a>
              <a href="#platform-branding">
                <span className="sv-context-nav-label">
                  <Palette size={15} aria-hidden="true" />
                  <span>Branding</span>
                </span>
              </a>
            </>
          ) : null}
        </nav>
      </aside>

      <div className="sv-context-sheet">
        <div className="sv-context-sheet-inner settings-page">
          <header className="sv-page-header settings-heading">
            <h1>Settings</h1>
          </header>

          <AppearanceSettings />

          <section className="settings-group" id="instance" aria-labelledby="settings-instance-heading">
            <h2 id="settings-instance-heading">Instance</h2>
            <ErrorNotice error={runtime.error} />
            <div className="instance-grid">
              <section className="surface details-card">
                <div className="card-heading">
                  <Server size={19} />
                  <h3>Docker runtime</h3>
                </div>
                <div className="detail-row">
                  <span>Connection</span>
                  <strong>
                    {runtime.isPending
                      ? "Checking"
                      : runtime.data?.online
                        ? "Connected"
                        : "Offline"}
                  </strong>
                </div>
                <div className="detail-row">
                  <span>Engine version</span>
                  <strong className="mono">
                    {runtime.data?.engineVersion ?? "Unavailable"}
                  </strong>
                </div>
                <div className="detail-row">
                  <span>CPUs</span>
                  <strong>{runtime.data?.cpus ?? "Unavailable"}</strong>
                </div>
                <div className="detail-row">
                  <span>Memory capacity</span>
                  <strong>
                    {runtime.data?.memoryBytes
                      ? `${(runtime.data.memoryBytes / 1024 ** 3).toFixed(1)} GiB`
                      : "Unavailable"}
                  </strong>
                </div>
                <div className="detail-row">
                  <span>Swarm state</span>
                  <strong>{runtime.data?.swarmState ?? "Unavailable"}</strong>
                </div>
                <div className="detail-row">
                  <span>HTTP ingress port</span>
                  <strong className="mono">
                    {runtime.data?.ingressPort ?? 18080}
                  </strong>
                </div>
                {runtime.data?.error ? (
                  <div className="error-notice">
                    <CircleAlert size={16} />
                    {runtime.data.error}
                  </div>
                ) : null}
              </section>
              <div className="settings-instance-side">
                <section className="surface details-card">
                  <div className="card-heading">
                    <ShieldCheck size={19} />
                    <h3>Workspace access</h3>
                  </div>
                  <div className="detail-row">
                    <span>Signed in as</span>
                    <strong>{user.email}</strong>
                  </div>
                  <div className="detail-row">
                    <span>Role</span>
                    <strong className="capitalize">{user.role}</strong>
                  </div>
                </section>
                {admin ? <HostMetricsCard /> : null}
                {admin ? <UpdateSettings /> : null}
              </div>
            </div>
          </section>

          {admin ? <>
            <section className="settings-group" id="connectivity" aria-labelledby="settings-connectivity-heading">
              <h2 id="settings-connectivity-heading">Connectivity</h2>
              <HostDomainSettings />
              <HttpsSettings configured={runtime.data?.httpsConfigured === true} access={runtime.data?.httpsAccess} recoveryRequired={runtime.data?.ingressRecoveryRequired === true} busy={runtime.data?.ingressBusy === true} />
              <GithubSettings />
              <AlertsSettings />
              <BuildConcurrencySettings />
            </section>

            <section className="settings-group" id="settings-backups" aria-labelledby="settings-backups-heading">
              <h2 id="settings-backups-heading">Backups</h2>
              <BackupStorageSettings />
              <InstallationBackupSettings userId={user.id} />
            </section>

            <HostAdminPanel />
            <PlatformSettings />
          </> : null}

          <section className="settings-group" id="account-access" aria-labelledby="settings-account-heading">
            <h2 id="settings-account-heading">Account &amp; access</h2>
            <LocalPasswordSettings />
            <TwoFactorSettings />
            <ApiTokenSettings canCreateProject={admin} />
            {admin ? <ProjectAccess /> : null}
          </section>
        </div>
      </div>
    </div>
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
  } => ({
    tab: typeof search.tab === "string" && (PROJECT_TABS as readonly string[]).includes(search.tab) ? (search.tab as ProjectTab) : undefined,
    q: parseStringParam(search.q),
    status: parseEnumParam(search.status, SERVICE_STATUS_FILTERS),
    kind: parseEnumParam(search.kind, SERVICE_KIND_FILTERS),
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
  } => ({
    tab: serviceTabs.find((item) => item.id === search.tab)?.id,
    action: typeof search.action === "string" ? search.action : undefined,
    status: parseEnumParam(search.status, DEPLOYMENT_STATUS_FILTERS),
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
  component: SettingsPage,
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
