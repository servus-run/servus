import { createContext, useContext, useState } from "react";
import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, LoaderCircle } from "lucide-react";
import type { Action, Project, RuntimeStatus, SessionResponse } from "../shared/types.js";
import type { WorkspaceOrdering, WorkspaceOrderScope } from "../shared/workspace-extras.js";
import { api, errorMessage } from "./api.js";
import { useI18n } from "./i18n.js";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 2_000, refetchOnWindowFocus: true },
  },
});

export const AuthContext = createContext<SessionResponse | null>(null);
export const useAuth = () => useContext(AuthContext)!;
export const ProjectSearchContext = createContext("");

export const pendingAction = (action: Action) =>
  action.status === "queued" || action.status === "running";

export const shortId = (id: string) => (id.length > 8 ? id.slice(-8) : id);

export const QUICK_SEARCH_SHORTCUT =
  typeof navigator !== "undefined" &&
  /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "")
    ? "⌘K"
    : "Ctrl+K";

export type ServiceStatusFilter = "running" | "issues" | "stopped";
export type ServiceKindFilter = "app" | "db";
export type ServiceViewMode = "grid" | "list";
export type DeploymentStatusFilter = "failed" | "succeeded" | "queued" | "running" | "cancelled";

export const SERVICE_STATUS_FILTERS: readonly ServiceStatusFilter[] = ["running", "issues", "stopped"];
export const SERVICE_KIND_FILTERS: readonly ServiceKindFilter[] = ["app", "db"];
export const DEPLOYMENT_STATUS_FILTERS: readonly DeploymentStatusFilter[] = [
  "failed",
  "succeeded",
  "queued",
  "running",
  "cancelled",
];

export function parseStringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export function parseEnumParam<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

export function parseBoolParam(value: unknown): boolean | undefined {
  if (value === true || value === "1" || value === "true") return true;
  return undefined;
}

export function formatCompactBytes(bytes: number): string {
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

export function ServusMark({ size = 22 }: { size?: number }) {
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

export function BrandLogo({ size = 22 }: { size?: number }) {
  const { branding } = useI18n();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const logoUrl = branding.logoUrl;

  if (logoUrl && failedUrl !== logoUrl) {
    return (
      <img
        src={logoUrl}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size, objectFit: "contain", borderRadius: 4, display: "block" }}
        onError={() => setFailedUrl(logoUrl)}
      />
    );
  }
  return <ServusMark size={size} />;
}

export function Brand({ compact = false }: { compact?: boolean }) {
  const { branding } = useI18n();
  return (
    <div className={`brand ${compact ? "brand-compact" : ""}`}>
      <span className="brand-symbol" aria-hidden="true">
        <BrandLogo size={22} />
      </span>
      <span>{branding.brandName || "Servus"}</span>
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span className="loading-inline" role="status">
      <LoaderCircle size={17} className="spin" />
      {label}
    </span>
  );
}

export function ErrorNotice({ error }: { error: unknown }) {
  return error ? (
    <div className="error-notice" role="alert">
      <CircleAlert size={17} />
      <span>{errorMessage(error)}</span>
    </div>
  ) : null;
}

export function Badge({ status }: { status: string }) {
  const label = status.replaceAll("_", " ");
  return (
    <span className={`badge status-${status}`}>
      <span className="status-dot" />
      {label}
    </span>
  );
}

export function useRuntime() {
  return useQuery({
    queryKey: ["runtime"],
    queryFn: () => api<RuntimeStatus>("/runtime"),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
}

export function useProjects() {
  return useQuery({
    queryKey: ["projects"],
    queryFn: () => api<Project[]>("/projects"),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  });
}

export function useWorkspaceOrdering() {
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

export function useUserPreferences() {
  const { user } = useAuth();
  const client = useQueryClient();
  const updatePreferences = (patch: Partial<NonNullable<SessionResponse["user"]["preferences"]>>) => {
    const merged = { ...user.preferences, ...patch };
    client.setQueryData<SessionResponse | null>(["session"], (prev) =>
      prev ? { ...prev, user: { ...prev.user, preferences: merged } } : prev,
    );
    try {
      if (patch.dashboardView) localStorage.setItem(`servus-dashboard-view:${user.id}`, patch.dashboardView);
      if (patch.projectServicesView) localStorage.setItem(`servus-project-services-view:${user.id}`, patch.projectServicesView);
    } catch {
      /* ignore */
    }
    void api<{ preferences: NonNullable<SessionResponse["user"]["preferences"]> }>("/auth/preferences", {
      method: "PATCH",
      body: patch,
    }).catch(() => {
      /* fallback to localStorage in static fixtures */
    });
  };
  return { preferences: user.preferences, updatePreferences };
}
