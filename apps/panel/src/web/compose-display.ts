import type {
  ComposeServiceKind,
  ComposeServiceSummary,
  ComposeWorkload,
} from "../shared/compose.js";
import type { Service } from "../shared/types.js";
import { api, RequestError } from "./api.js";
import { applicationUrl } from "./application-url.js";

const DATABASE_LABELS: Record<Exclude<ComposeServiceKind, "app">, string> = {
  postgres: "PostgreSQL",
  mariadb: "MariaDB",
  mysql: "MySQL",
  redis: "Redis",
  mongodb: "MongoDB",
  database: "Database",
};

const SHORT_KIND_TAGS: Record<Exclude<ComposeServiceKind, "app">, string> = {
  postgres: "pg",
  mariadb: "mdb",
  mysql: "mysql",
  redis: "redis",
  mongodb: "mongo",
  database: "db",
};

export async function fetchComposeWorkloadsSafe(
  projectId: string,
  signal?: AbortSignal,
): Promise<ComposeWorkload[]> {
  try {
    const data = await api<unknown>(`/projects/${projectId}/compose`, { signal });
    return Array.isArray(data) ? (data as ComposeWorkload[]) : [];
  } catch (err) {
    if (err instanceof RequestError && err.status === 404) return [];
    throw err;
  }
}

export function composeHasChanges(workload: ComposeWorkload): boolean {
  return (
    workload.deployedRevision !== null &&
    workload.revision !== workload.deployedRevision
  );
}

export function composeAttention(workload: ComposeWorkload): number {
  if (workload.state === "failed") return 4;
  if (workload.state === "pending") return 2;
  if (composeHasChanges(workload)) return 1;
  return 0;
}

export function matchesComposeStatus(
  workload: ComposeWorkload,
  filter: "all" | "running" | "issues" | "stopped",
): boolean {
  if (filter === "all") return true;
  if (filter === "running") return workload.state === "running";
  if (filter === "stopped") return workload.state === "stopped";
  return (
    workload.state === "failed" ||
    workload.state === "pending" ||
    composeHasChanges(workload)
  );
}

export function composeServiceStatus(
  state: ComposeWorkload["state"],
): Service["state"] {
  if (state === "running") return "running";
  if (state === "failed") return "failed";
  if (state === "pending") return "deploying";
  return "stopped";
}

export function composeKindLabel(kind: ComposeServiceKind): string {
  return kind === "app" ? "App" : DATABASE_LABELS[kind];
}

export function composeShortTag(kind: ComposeServiceKind): string {
  return kind === "app" ? "app" : SHORT_KIND_TAGS[kind];
}

export function composeDatabaseKinds(workload: ComposeWorkload): ComposeServiceKind[] {
  return (workload.services ?? [])
    .filter((svc) => svc.kind !== "app")
    .map((svc) => svc.kind);
}

export function composeHasDatabases(workload: ComposeWorkload): boolean {
  return composeDatabaseKinds(workload).length > 0;
}

export function composePrimaryDomain(workload: ComposeWorkload) {
  return workload.domains[0] ?? null;
}

export function composePrimaryUrl(
  workload: ComposeWorkload,
  ingressPort: number,
): string | null {
  if (workload.state !== "running" || workload.deployedRevision === null) {
    return null;
  }
  const domain = composePrimaryDomain(workload);
  if (!domain) return null;
  return applicationUrl(
    {
      hostname: domain.hostname,
      port: domain.port,
      https: domain.https,
      primary: true,
    },
    ingressPort,
  );
}

export function composePrimaryService(
  workload: ComposeWorkload,
): ComposeServiceSummary | null {
  const list = workload.services ?? [];
  return list.find((svc) => svc.kind === "app") ?? list[0] ?? null;
}

export function composeDisplayMeta(workload: ComposeWorkload) {
  const services = workload.services ?? [];
  const primaryService = composePrimaryService(workload);
  const dbServices = services.filter((svc) => svc.kind !== "app");
  const dbLabels = [...new Set(dbServices.map((svc) => composeKindLabel(svc.kind)))];
  const dbSummary = dbLabels.length ? dbLabels.join(" + ") : null;
  const primaryDomain = composePrimaryDomain(workload);
  const sourceLabel =
    workload.sourceType === "git" ? "Git Compose" : "Compose stack";
  const endpointParts: string[] = [];
  if (primaryDomain) endpointParts.push(primaryDomain.hostname);
  else if (primaryService?.image) endpointParts.push(primaryService.image);
  else endpointParts.push(sourceLabel);
  if (dbSummary) endpointParts.push(dbSummary);

  return {
    services,
    primaryService,
    dbServices,
    dbSummary,
    primaryDomain,
    subtitle: endpointParts.join(" · "),
    kindLabel: dbSummary
      ? `Stack · ${dbSummary}`
      : services.length > 1
        ? `Stack · ${services.length} svcs`
        : sourceLabel,
    status: composeServiceStatus(workload.state),
    iconKind: primaryService?.kind,
    iconImage: primaryService?.image ?? undefined,
  };
}

export function composeMatchesText(
  workload: ComposeWorkload,
  needle: string,
): boolean {
  if (!needle) return true;
  if (workload.name.toLowerCase().includes(needle)) return true;
  if (workload.domains.some((d) => d.hostname.toLowerCase().includes(needle))) {
    return true;
  }
  return (workload.services ?? []).some(
    (svc) =>
      svc.name.toLowerCase().includes(needle) ||
      (svc.image ?? "").toLowerCase().includes(needle) ||
      svc.kind.toLowerCase().includes(needle) ||
      composeKindLabel(svc.kind).toLowerCase().includes(needle),
  );
}
