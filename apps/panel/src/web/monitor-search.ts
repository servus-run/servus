export const MONITOR_TABS = ["services", "events", "storage"] as const;
export const MONITOR_SERVICE_SORT_KEYS = [
  "name",
  "state",
  "cpuPercent",
  "memoryBytes",
  "memoryPercent",
  "networkRxBytes",
  "networkTxBytes",
] as const;
export const MONITOR_STORAGE_SORT_KEYS = ["project", "service", "size", "path"] as const;
export const MONITOR_SORT_KEYS = [...MONITOR_SERVICE_SORT_KEYS, ...MONITOR_STORAGE_SORT_KEYS] as const;
export const MONITOR_SORT_DIRS = ["ascending", "descending"] as const;
export const MONITOR_EVENT_TYPES = ["all", "container", "network", "volume", "image", "service"] as const;

export type MonitorTab = (typeof MONITOR_TABS)[number];
export type SortKey = (typeof MONITOR_SERVICE_SORT_KEYS)[number];
export type StorageSortKey = (typeof MONITOR_STORAGE_SORT_KEYS)[number];
export type MonitorSortKey = (typeof MONITOR_SORT_KEYS)[number];
export type SortDir = (typeof MONITOR_SORT_DIRS)[number];
export type MonitorEventType = (typeof MONITOR_EVENT_TYPES)[number];

export interface MonitorSearchState {
  tab?: MonitorTab;
  q?: string;
  sort?: MonitorSortKey;
  dir?: SortDir;
  group?: boolean;
  eventType?: MonitorEventType;
  hideExec?: boolean;
  unmanaged?: boolean;
}

function parseEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function parseBooleanSearchParam(value: unknown): boolean | undefined {
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return undefined;
}

export function isServiceSortKey(key: MonitorSortKey | undefined): key is SortKey {
  return key !== undefined && (MONITOR_SERVICE_SORT_KEYS as readonly string[]).includes(key);
}

export function isStorageSortKey(key: MonitorSortKey | undefined): key is StorageSortKey {
  return key !== undefined && (MONITOR_STORAGE_SORT_KEYS as readonly string[]).includes(key);
}

export function normalizeMonitorSearch(
  raw: Record<string, unknown>,
  admin = true,
): MonitorSearchState {
  const rawTab = parseEnum(raw.tab, MONITOR_TABS);
  const tab: MonitorTab | undefined =
    !admin && (rawTab === "events" || rawTab === "storage") ? "services" : rawTab;
  const q = typeof raw.q === "string" && raw.q.trim() !== "" ? raw.q : undefined;
  const sort = parseEnum(raw.sort, MONITOR_SORT_KEYS);
  const dir = parseEnum(raw.dir, MONITOR_SORT_DIRS);
  const group = parseBooleanSearchParam(raw.group);
  const eventType = parseEnum(raw.eventType, MONITOR_EVENT_TYPES);
  const hideExec = parseBooleanSearchParam(raw.hideExec);
  const unmanaged = parseBooleanSearchParam(raw.unmanaged);
  return {
    ...(tab !== undefined ? { tab } : {}),
    ...(q !== undefined ? { q } : {}),
    ...(sort !== undefined ? { sort } : {}),
    ...(dir !== undefined ? { dir } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(eventType !== undefined ? { eventType } : {}),
    ...(hideExec !== undefined ? { hideExec } : {}),
    ...(unmanaged !== undefined ? { unmanaged } : {}),
  };
}

export function buildMonitorSearchParams(next: MonitorSearchState): MonitorSearchState {
  const activeTab: MonitorTab = next.tab ?? "services";
  const defaultSort: MonitorSortKey = activeTab === "storage" ? "size" : "memoryBytes";
  const out: MonitorSearchState = {};
  if (activeTab !== "services") out.tab = activeTab;
  if (next.q && next.q.trim() !== "") out.q = next.q;
  if (next.sort && next.sort !== defaultSort) out.sort = next.sort;
  if (next.dir && (next.dir !== "descending" || (out.sort !== undefined && out.sort !== defaultSort))) {
    out.dir = next.dir;
  }
  if (next.group === false) out.group = false;
  if (next.eventType && next.eventType !== "all") out.eventType = next.eventType;
  if (next.hideExec === true) out.hideExec = true;
  if (next.unmanaged === false) out.unmanaged = false;
  return out;
}
