import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Search,
  Settings,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  classifyLogLevel,
  type ArchivedLogEntry,
  type LogLevel,
  type LogWindow,
  type ServiceLogHistory,
} from "../shared/logs.js";
import type { Service, ServiceLogs } from "../shared/types.js";
import { AnsiText } from "./ansi.js";
import { api, errorMessage } from "./api.js";
import "./RuntimeLogsViewer.css";

export type ParsedLogLevel = "error" | "warn" | "info" | "debug";
export type ParsedLogStream = "app" | "http" | "stderr" | "build";

export interface ParsedLogEntry {
  seq: number;
  raw: string;
  rawAnsi: string;
  timestamp: string | null;
  timeShort: string | null;
  message: string;
  ansiMessage: string;
  bodyMessage: string;
  bodyAnsiMessage: string;
  lowerMessage: string;
  replica: string | null;
  level: ParsedLogLevel;
  stream: ParsedLogStream;
}

const MAX_LIVE_LINES = 10_000;
const FIXED_ROW_HEIGHT = 24;
const OVERSCAN = 14;
const FOLLOW_BOTTOM_THRESHOLD = 32;

const ALL_LEVELS: readonly ParsedLogLevel[] = ["error", "warn", "info", "debug"];
const ALL_STREAMS: readonly ParsedLogStream[] = ["app", "http", "stderr", "build"];
const SERVER_LEVEL_ORDER: readonly LogLevel[] = ["error", "warn", "info"];
const ARCHIVE_WINDOWS: readonly LogWindow[] = ["1h", "6h", "24h", "7d"];
const RESERVED_LOG_TAGS = new Set([
  "http",
  "info",
  "inf",
  "warn",
  "wrn",
  "warning",
  "error",
  "err",
  "debug",
  "dbg",
  "trace",
  "verbose",
  "build",
  "stderr",
  "stdout",
  "redacted",
  "fatal",
  "critical",
  "crit",
  "emerg",
  "app",
]);

const LEVEL_META: Record<ParsedLogLevel, { label: string; short: string }> = {
  error: { label: "Error", short: "ERR" },
  warn: { label: "Warning", short: "WRN" },
  info: { label: "Info", short: "INF" },
  debug: { label: "Debug", short: "DBG" },
};

const STREAM_META: Record<ParsedLogStream, { label: string }> = {
  app: { label: "Application" },
  http: { label: "HTTP requests" },
  stderr: { label: "Stderr / errors" },
  build: { label: "Build output" },
};

// Strip ANSI CSI / OSC escape sequences cleanly so Docker output stays legible
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;
const ISO_PREFIX_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+(.*)$/;
// eslint-disable-next-line no-control-regex
const RAW_ISO_PREFIX_PATTERN = /^(?:\u001b\[[0-9;]*m)*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?:\u001b\[[0-9;]*m)*\s+/;
const PIPE_REPLICA_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_.:@-]{0,63})\s*\|\s+(.*)$/;
// eslint-disable-next-line no-control-regex
const RAW_PIPE_REPLICA_PATTERN = /^(?:\u001b\[[0-9;]*m)*[A-Za-z0-9][A-Za-z0-9_.:@-]{0,63}(?:\u001b\[[0-9;]*m)*\s*\|\s+(?:\u001b\[[0-9;]*m)*/;
const BRACKET_REPLICA_PATTERN = /^\[(#?\d+|[A-Za-z0-9][A-Za-z0-9_.:@-]{0,47})\]\s+(.*)$/;
// eslint-disable-next-line no-control-regex
const RAW_BRACKET_REPLICA_PATTERN = /^(?:\u001b\[[0-9;]*m)*\[(?:#?\d+|[A-Za-z0-9][A-Za-z0-9_.:@-]{0,47})\](?:\u001b\[[0-9;]*m)*\s+(?:\u001b\[[0-9;]*m)*/;
const TIME_OR_DATE_TAG_PATTERN = /^(?:\d{2}:\d{2}(?::\d{2})?|\d{4}-\d{2}-\d{2})/;

function normalizeReplicaLabel(raw: string): string {
  const trimmed = raw.trim();
  const swarmMatch = /^panel-app-[^.]+\.(\d+)(?:\.[A-Za-z0-9]+)?(?:@.*)?$/i.exec(trimmed);
  if (swarmMatch) return `#${swarmMatch[1]}`;
  const taskMatch = /^[^.]+\.(\d+)\.[A-Za-z0-9]{10,}(?:@.*)?$/.exec(trimmed);
  if (taskMatch) return `#${taskMatch[1]}`;
  return trimmed;
}

export function extractLogReplica(
  message: string,
  ansiMessage = message,
): { replica: string | null; bodyMessage: string; bodyAnsiMessage: string } {
  const pipeMatch = PIPE_REPLICA_PATTERN.exec(message);
  if (pipeMatch && !RESERVED_LOG_TAGS.has(pipeMatch[1]!.toLowerCase())) {
    const replica = normalizeReplicaLabel(pipeMatch[1]!);
    const bodyMessage = pipeMatch[2]!;
    const bodyAnsiMessage = RAW_PIPE_REPLICA_PATTERN.test(ansiMessage)
      ? ansiMessage.replace(RAW_PIPE_REPLICA_PATTERN, "")
      : bodyMessage;
    return { replica, bodyMessage, bodyAnsiMessage };
  }

  const bracketMatch = BRACKET_REPLICA_PATTERN.exec(message);
  if (bracketMatch) {
    const tag = bracketMatch[1]!;
    if (!RESERVED_LOG_TAGS.has(tag.toLowerCase()) && !TIME_OR_DATE_TAG_PATTERN.test(tag)) {
      const replica = normalizeReplicaLabel(tag);
      const bodyMessage = bracketMatch[2]!;
      const bodyAnsiMessage = RAW_BRACKET_REPLICA_PATTERN.test(ansiMessage)
        ? ansiMessage.replace(RAW_BRACKET_REPLICA_PATTERN, "")
        : bodyMessage;
      return { replica, bodyMessage, bodyAnsiMessage };
    }
  }

  const trimmed = message.trimStart();
  if (trimmed.startsWith("{") && trimmed.length <= 4096) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const candidate =
          record.replica ??
          record.container ??
          record.containerName ??
          record.container_name ??
          record.instance ??
          record.task;
        if (typeof candidate === "string" || typeof candidate === "number") {
          const text = String(candidate).trim();
          if (text.length > 0 && text.length <= 64) {
            return {
              replica: normalizeReplicaLabel(text),
              bodyMessage: message,
              bodyAnsiMessage: ansiMessage,
            };
          }
        }
      }
    } catch {
      // Ignore malformed JSON log lines
    }
  }

  return { replica: null, bodyMessage: message, bodyAnsiMessage: ansiMessage };
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function formatShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(11, 23);
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const frac = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${frac}`;
}

export function detectLogStream(message: string): ParsedLogStream {
  if (/^\[?stderr\]?[:\s]/i.test(message) || /\bstderr\b/i.test(message)) return "stderr";
  if (
    /^\[http\]/i.test(message) ||
    /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*\s+\d{3}\b/.test(message) ||
    /HTTP\/[12](?:\.\d)?"\s+\d{3}/.test(message)
  ) {
    return "http";
  }
  if (/^#\d+\s+/.test(message) || /^Step\s+\d+\/\d+\s*:/.test(message) || /^\[build\]/i.test(message)) {
    return "build";
  }
  if (classifyLogLevel(message) === "error") return "stderr";
  return "app";
}

export function detectLogLevel(message: string): ParsedLogLevel {
  if (
    /"level"\s*:\s*(?:"(?:error|fatal|critical|err)"|50|60)/i.test(message) ||
    classifyLogLevel(message) === "error" ||
    (/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*\s+5\d\d\b/.test(message))
  ) {
    return "error";
  }
  if (
    /"level"\s*:\s*(?:"(?:warn|warning)"|40)/i.test(message) ||
    classifyLogLevel(message) === "warn" ||
    (/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*\s+4\d\d\b/.test(message))
  ) {
    return "warn";
  }
  if (
    /"level"\s*:\s*(?:"(?:debug|trace|verbose)"|10|20)/i.test(message) ||
    /\b(?:debug|trace|verbose)\b/i.test(message)
  ) {
    return "debug";
  }
  return "info";
}

export function parseLogLine(rawLine: string, seq: number, fallbackTimestamp?: string): ParsedLogEntry {
  const clean = stripAnsi(rawLine);
  const match = ISO_PREFIX_PATTERN.exec(clean);
  const timestamp = match ? match[1]! : (fallbackTimestamp ?? null);
  const message = match ? match[2]! : clean;
  const ansiMessage =
    match && RAW_ISO_PREFIX_PATTERN.test(rawLine)
      ? rawLine.replace(RAW_ISO_PREFIX_PATTERN, "")
      : match
        ? message
        : rawLine;
  const { replica, bodyMessage, bodyAnsiMessage } = extractLogReplica(message, ansiMessage);
  const level = detectLogLevel(bodyMessage);
  const stream = detectLogStream(bodyMessage);
  return {
    seq,
    raw: clean,
    rawAnsi: rawLine,
    timestamp,
    timeShort: timestamp ? formatShortTime(timestamp) : null,
    message,
    ansiMessage,
    bodyMessage,
    bodyAnsiMessage,
    lowerMessage: message.toLowerCase(),
    replica,
    level,
    stream,
  };
}

export interface SearchMatcher {
  active: boolean;
  error: string | null;
  test: (entry: ParsedLogEntry) => boolean;
  regex: RegExp | null;
}

export function buildSearchMatcher(query: string, useRegex: boolean, caseSensitive: boolean): SearchMatcher {
  const trimmed = query.trim();
  if (!trimmed) {
    return { active: false, error: null, test: () => true, regex: null };
  }
  if (useRegex) {
    try {
      const re = new RegExp(trimmed, caseSensitive ? "g" : "gi");
      return {
        active: true,
        error: null,
        regex: re,
        test: (entry) => {
          re.lastIndex = 0;
          if (re.test(entry.message)) return true;
          if (entry.replica !== null) {
            re.lastIndex = 0;
            if (re.test(entry.replica)) return true;
          }
          return entry.timestamp !== null && ((re.lastIndex = 0), re.test(entry.timestamp));
        },
      };
    } catch (err) {
      return {
        active: true,
        error: err instanceof Error ? err.message : "Invalid regular expression",
        regex: null,
        test: () => true,
      };
    }
  }
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(escaped, caseSensitive ? "g" : "gi");
  const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
  return {
    active: true,
    error: null,
    regex: re,
    test: (entry) => {
      if (caseSensitive) {
        return (
          entry.message.includes(needle) ||
          (entry.replica !== null && entry.replica.includes(needle)) ||
          (entry.timestamp !== null && entry.timestamp.includes(needle))
        );
      }
      return (
        entry.lowerMessage.includes(needle) ||
        (entry.replica !== null && entry.replica.toLowerCase().includes(needle)) ||
        (entry.timestamp !== null && entry.timestamp.toLowerCase().includes(needle))
      );
    },
  };
}

function renderHighlightedText(text: string, regex: RegExp | null): ReactNode {
  if (!regex) return text;
  regex.lastIndex = 0;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = regex.exec(text)) !== null && guard < 80) {
    guard++;
    if (match[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push(
      <mark key={`${match.index}-${guard}`} className="sv-log-mark">
        {match[0]}
      </mark>,
    );
    lastIndex = match.index + match[0].length;
  }
  if (parts.length === 0) return text;
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

function findIndexAtOffset(offsets: number[], targetOffset: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid]! <= targetOffset) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

/** Position a popover below its trigger when CSS Anchor Positioning (position-area) is unavailable. */
function usePopoverFallback(
  popoverRef: React.RefObject<HTMLDivElement | null>,
  triggerRef: React.RefObject<HTMLButtonElement | null>,
) {
  useEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    const onToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      if (toggleEvent.newState !== "open") return;
      if (typeof CSS !== "undefined" && CSS.supports("position-area", "block-end")) return;
      const trigger = triggerRef.current;
      if (!trigger) return;
      const t = trigger.getBoundingClientRect();
      const m = popover.getBoundingClientRect();
      const gap = 6;
      const below = t.bottom + gap + m.height <= window.innerHeight - 8;
      const top = below ? t.bottom + gap : Math.max(8, t.top - gap - m.height);
      const left = Math.max(8, Math.min(t.right - m.width, window.innerWidth - m.width - 8));
      popover.style.top = `${top}px`;
      popover.style.left = `${left}px`;
    };
    popover.addEventListener("toggle", onToggle);
    return () => popover.removeEventListener("toggle", onToggle);
  }, [popoverRef, triggerRef]);
}

export function RuntimeLogsViewer({ service }: { service: Service }) {
  const baseId = useId();
  const viewportId = `${baseId}-viewport`;
  const streamsPopoverId = `${baseId}-streams`;
  const levelsPopoverId = `${baseId}-levels`;
  const settingsPopoverId = `${baseId}-settings`;

  const [sourceMode, setSourceMode] = useState<"live" | "archive">("live");
  const [archiveWindow, setArchiveWindow] = useState<LogWindow>("24h");
  const [streamActive, setStreamActive] = useState(true);
  const [connection, setConnection] = useState<"Connecting" | "Live" | "Reconnecting" | "Unavailable" | "Paused">("Connecting");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [liveEntries, setLiveEntries] = useState<ParsedLogEntry[]>([]);
  const [unseenCount, setUnseenCount] = useState(0);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState("");
  const deferredQuery = useDeferredValue(searchQuery);
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [selectedStreams, setSelectedStreams] = useState<Set<ParsedLogStream>>(() => new Set(ALL_STREAMS));
  const [selectedLevels, setSelectedLevels] = useState<Set<ParsedLogLevel>>(() => new Set(ALL_LEVELS));
  const [selectedReplica, setSelectedReplica] = useState<string>("all");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Archive pagination state
  const [olderPages, setOlderPages] = useState<ArchivedLogEntry[]>([]);
  const [olderNextBeforeId, setOlderNextBeforeId] = useState<number | null>(null);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  // Display settings
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [copiedSeq, setCopiedSeq] = useState<number | null>(null);

  // Virtual scroll state
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);
  const [measureTick, setMeasureTick] = useState(0);

  // Refs
  const viewportRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const streamsBtnRef = useRef<HTMLButtonElement>(null);
  const streamsPopRef = useRef<HTMLDivElement>(null);
  const levelsBtnRef = useRef<HTMLButtonElement>(null);
  const levelsPopRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const settingsPopRef = useRef<HTMLDivElement>(null);

  const seqRef = useRef(0);
  const lastCursorRef = useRef<string | null>(null);
  const autoFollowRef = useRef(autoFollow);
  autoFollowRef.current = autoFollow;
  const programmaticScrollRef = useRef(false);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const rowObserverRef = useRef<ResizeObserver | null>(null);

  usePopoverFallback(streamsPopRef, streamsBtnRef);
  usePopoverFallback(levelsPopRef, levelsBtnRef);
  usePopoverFallback(settingsPopRef, settingsBtnRef);

  const announceStatus = useCallback((msg: string) => {
    setStatusMessage("");
    requestAnimationFrame(() => setStatusMessage(msg));
  }, []);

  // Reset state when switching services and immediately stream live
  useEffect(() => {
    seqRef.current = 0;
    lastCursorRef.current = null;
    measuredHeightsRef.current.clear();
    setLiveEntries([]);
    setUnseenCount(0);
    setStreamError(null);
    setStreamActive(true);
    setAutoFollow(true);
    setSelectedReplica("all");
    setScrollTop(0);
  }, [service.id]);

  // Always live on entry via SSE EventSource with auto-reconnect
  useEffect(() => {
    if (sourceMode !== "live" || !streamActive) {
      if (!streamActive) setConnection("Paused");
      return;
    }

    let disposed = false;
    let stream: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1_000;
    setConnection("Connecting");
    setStreamError(null);

    const connect = () => {
      if (disposed) return;
      if (stream) {
        stream.close();
        stream = null;
      }
      const query = lastCursorRef.current
        ? `?since=${encodeURIComponent(lastCursorRef.current)}`
        : "";
      const next = new EventSource(`/api/v1/services/${service.id}/logs/stream${query}`);
      stream = next;

      next.onopen = () => {
        if (disposed) return;
        retryDelay = 1_000;
        setConnection("Live");
        setStreamError(null);
      };

      next.onmessage = (event) => {
        if (disposed) return;
        if (event.lastEventId) lastCursorRef.current = event.lastEventId;
        try {
          const message = JSON.parse(event.data) as ServiceLogs;
          if (!Array.isArray(message.lines) || message.lines.length === 0) return;
          retryDelay = 1_000;
          setConnection("Live");
          setStreamError(null);

          const parsed = message.lines.map((line) => parseLogLine(line, ++seqRef.current));
          setLiveEntries((prev) => {
            const combined = prev.length === 0 ? parsed : [...prev, ...parsed];
            return combined.length > MAX_LIVE_LINES
              ? combined.slice(combined.length - MAX_LIVE_LINES)
              : combined;
          });
          if (!autoFollowRef.current) {
            setUnseenCount((n) => n + parsed.length);
          }
        } catch {
          setStreamError("The log stream returned an unreadable event.");
        }
      };

      next.addEventListener("unavailable", () => {
        if (disposed) return;
        setConnection("Unavailable");
        setStreamError("Agent cannot read runtime logs right now. Retrying automatically...");
      });

      next.onerror = () => {
        if (disposed) return;
        setConnection("Reconnecting");
        setStreamError("Log stream interrupted. Reconnecting from last cursor...");
        if (next.readyState === EventSource.CLOSED) {
          next.close();
          if (stream === next) stream = null;
          if (retryTimer) clearTimeout(retryTimer);
          const delay = retryDelay;
          retryDelay = Math.min(retryDelay * 2, 15_000);
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            connect();
          }, delay);
        }
      };
    };

    const handleOnline = () => {
      if (disposed) return;
      if (!stream || stream.readyState === EventSource.CLOSED) {
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = undefined;
        }
        retryDelay = 1_000;
        connect();
      }
    };

    connect();
    window.addEventListener("online", handleOnline);
    return () => {
      disposed = true;
      window.removeEventListener("online", handleOnline);
      if (retryTimer) clearTimeout(retryTimer);
      stream?.close();
    };
  }, [sourceMode, streamActive, service.id]);

  // Archive mode query (reuses the same virtualized log viewer)
  const archiveServerLevels = useMemo(() => {
    const wanted = new Set<LogLevel>();
    if (selectedLevels.has("error")) wanted.add("error");
    if (selectedLevels.has("warn")) wanted.add("warn");
    if (selectedLevels.has("info") || selectedLevels.has("debug")) wanted.add("info");
    return SERVER_LEVEL_ORDER.filter((lvl) => wanted.has(lvl));
  }, [selectedLevels]);
  const archiveLevelsParam =
    archiveServerLevels.length > 0 && archiveServerLevels.length < 3
      ? archiveServerLevels.join(",")
      : null;

  useEffect(() => {
    setOlderPages([]);
    setOlderNextBeforeId(null);
    setOlderHasMore(null);
    setOlderError(null);
  }, [service.id, sourceMode, archiveWindow, archiveLevelsParam, deferredQuery, useRegex]);

  const archiveQuery = useQuery({
    queryKey: ["runtime-logs-history", service.id, archiveWindow, archiveLevelsParam ?? "all", deferredQuery],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        window: archiveWindow,
        ...(archiveLevelsParam ? { levels: archiveLevelsParam } : { level: "all" }),
        limit: "500",
        ...(!useRegex && deferredQuery.trim() ? { q: deferredQuery.trim().slice(0, 200) } : {}),
      });
      return api<ServiceLogHistory>(`/services/${service.id}/logs/history?${params.toString()}`, { signal });
    },
    enabled: sourceMode === "archive",
    refetchOnWindowFocus: false,
    retry: false,
  });

  const effectiveHasMore = olderHasMore !== null ? olderHasMore : Boolean(archiveQuery.data?.hasMore);
  const effectiveBeforeId = olderHasMore !== null ? olderNextBeforeId : (archiveQuery.data?.nextBeforeId ?? null);

  const handleLoadOlder = async () => {
    if (loadingOlder || !effectiveHasMore || effectiveBeforeId === null) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const params = new URLSearchParams({
        window: archiveWindow,
        ...(archiveLevelsParam ? { levels: archiveLevelsParam } : { level: "all" }),
        beforeId: String(effectiveBeforeId),
        limit: "500",
        ...(!useRegex && deferredQuery.trim() ? { q: deferredQuery.trim().slice(0, 200) } : {}),
      });
      const page = await api<ServiceLogHistory>(`/services/${service.id}/logs/history?${params.toString()}`);
      const viewport = viewportRef.current;
      const prevScrollTop = viewport?.scrollTop ?? 0;
      setOlderPages((prev) => {
        const seenIds = new Set(prev.map((item) => item.id));
        const fresh = page.entries.filter((item) => !seenIds.has(item.id));
        return [...fresh, ...prev];
      });
      setOlderNextBeforeId(page.nextBeforeId ?? null);
      setOlderHasMore(Boolean(page.hasMore));
      if (viewport && prevScrollTop > 0 && page.entries.length > 0 && !wrapLines) {
        requestAnimationFrame(() => {
          const el = viewportRef.current;
          if (!el) return;
          const nextTop = prevScrollTop + page.entries.length * FIXED_ROW_HEIGHT;
          programmaticScrollRef.current = true;
          el.scrollTop = nextTop;
          setScrollTop(nextTop);
          requestAnimationFrame(() => {
            programmaticScrollRef.current = false;
          });
        });
      }
      announceStatus(`Loaded ${page.entries.length} older log lines`);
    } catch (err) {
      setOlderError(errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  };

  const archiveEntries = useMemo(() => {
    const latestEntries = archiveQuery.data?.entries ?? [];
    const seenIds = new Set<number>();
    const combined: ArchivedLogEntry[] = [];
    for (const item of [...olderPages, ...latestEntries]) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      combined.push(item);
    }
    return combined.map((entry, idx) => parseLogLine(entry.line, entry.id || idx + 1, entry.observedAt));
  }, [olderPages, archiveQuery.data]);

  const allEntries = sourceMode === "live" ? liveEntries : archiveEntries;

  // Per-level, per-stream, and per-replica counts across current source buffer
  const counts = useMemo(() => {
    const levels: Record<ParsedLogLevel, number> = { error: 0, warn: 0, info: 0, debug: 0 };
    const streams: Record<ParsedLogStream, number> = { app: 0, http: 0, stderr: 0, build: 0 };
    const replicas = new Map<string, number>();
    for (const entry of allEntries) {
      levels[entry.level]++;
      streams[entry.stream]++;
      if (entry.replica) {
        replicas.set(entry.replica, (replicas.get(entry.replica) ?? 0) + 1);
      }
    }
    return { levels, streams, replicas };
  }, [allEntries]);

  const distinctReplicas = useMemo(
    () => Array.from(counts.replicas.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [counts.replicas],
  );
  const showReplicaPills = service.replicas > 1 || distinctReplicas.length > 1;
  const showReplicaFilter = distinctReplicas.length > 1;
  const activeReplicaFilter =
    selectedReplica !== "all" && distinctReplicas.includes(selectedReplica) ? selectedReplica : "all";

  const matcher = useMemo(
    () => buildSearchMatcher(deferredQuery, useRegex, caseSensitive),
    [deferredQuery, useRegex, caseSensitive],
  );

  const filteredEntries = useMemo(() => {
    const filterStream = selectedStreams.size < ALL_STREAMS.length;
    const filterLevel = selectedLevels.size < ALL_LEVELS.length;
    const filterReplica = activeReplicaFilter !== "all";
    if (!filterStream && !filterLevel && !filterReplica && (!matcher.active || matcher.error)) {
      return allEntries;
    }
    return allEntries.filter((entry) => {
      if (filterStream && !selectedStreams.has(entry.stream)) return false;
      if (filterLevel && !selectedLevels.has(entry.level)) return false;
      if (filterReplica && entry.replica !== activeReplicaFilter) return false;
      if (matcher.active && !matcher.error && !matcher.test(entry)) return false;
      return true;
    });
  }, [allEntries, selectedStreams, selectedLevels, activeReplicaFilter, matcher]);

  // Clamp active match index when filtered results change
  useEffect(() => {
    setActiveMatchIdx((prev) => {
      if (filteredEntries.length === 0) return 0;
      return Math.min(prev, filteredEntries.length - 1);
    });
  }, [filteredEntries.length]);

  // Observe viewport resize
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 520);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextHeight = Math.round(entry.contentRect.height);
        if (nextHeight > 0) setViewportHeight(nextHeight);
        if (wrapLines) {
          measuredHeightsRef.current.clear();
          setMeasureTick((t) => t + 1);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [wrapLines, fullscreen]);

  // Row height observer only when wrapLines is active
  useEffect(() => {
    if (!wrapLines) {
      rowObserverRef.current?.disconnect();
      rowObserverRef.current = null;
      measuredHeightsRef.current.clear();
      return;
    }
    let rafId: number | null = null;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const seqAttr = (entry.target as HTMLElement).dataset.logSeq;
        if (!seqAttr) continue;
        const seq = Number(seqAttr);
        const h = Math.max(FIXED_ROW_HEIGHT, Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height));
        if (measuredHeightsRef.current.get(seq) !== h) {
          measuredHeightsRef.current.set(seq, h);
          changed = true;
        }
      }
      if (changed && rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setMeasureTick((t) => t + 1);
        });
      }
    });
    rowObserverRef.current = observer;
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      rowObserverRef.current = null;
    };
  }, [wrapLines]);

  const attachRowMeasure = useCallback(
    (node: HTMLDivElement | null) => {
      if (!wrapLines || !node || !rowObserverRef.current) return;
      rowObserverRef.current.observe(node);
    },
    [wrapLines],
  );

  // Prefix-sum offsets for virtual scrolling
  const virtualMetrics = useMemo(() => {
    const count = filteredEntries.length;
    if (!wrapLines) {
      const totalHeight = count * FIXED_ROW_HEIGHT;
      const startIndex = Math.max(0, Math.floor(scrollTop / FIXED_ROW_HEIGHT) - OVERSCAN);
      const endIndex = Math.min(count, Math.ceil((scrollTop + viewportHeight) / FIXED_ROW_HEIGHT) + OVERSCAN);
      return {
        totalHeight,
        startIndex,
        endIndex,
        offsetY: startIndex * FIXED_ROW_HEIGHT,
        offsets: null as number[] | null,
      };
    }

    const offsets = new Array<number>(count + 1);
    offsets[0] = 0;
    const measured = measuredHeightsRef.current;
    for (let i = 0; i < count; i++) {
      const entry = filteredEntries[i]!;
      const est = measured.get(entry.seq) ?? Math.max(FIXED_ROW_HEIGHT, Math.ceil((entry.message.length + 18) / 96) * 22 + 4);
      offsets[i + 1] = offsets[i]! + est;
    }
    const totalHeight = offsets[count]!;
    const rawStart = count > 0 ? findIndexAtOffset(offsets, scrollTop) : 0;
    const startIndex = Math.max(0, rawStart - OVERSCAN);
    const rawEnd = count > 0 ? findIndexAtOffset(offsets, scrollTop + viewportHeight) + 1 : 0;
    const endIndex = Math.min(count, rawEnd + OVERSCAN);
    return {
      totalHeight,
      startIndex,
      endIndex,
      offsetY: offsets[startIndex] ?? 0,
      offsets,
    };
    // measureTick intentionally triggers recomputation when ResizeObserver records wrapped row heights
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredEntries, wrapLines, scrollTop, viewportHeight, measureTick]);

  const scrollToBottom = useCallback((reEnableFollow = true) => {
    const el = viewportRef.current;
    if (!el) return;
    if (reEnableFollow) {
      setAutoFollow(true);
      setUnseenCount(0);
    }
    programmaticScrollRef.current = true;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = maxTop;
    setScrollTop(maxTop);
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  const scrollToRowIndex = useCallback(
    (index: number) => {
      const el = viewportRef.current;
      if (!el || filteredEntries.length === 0) return;
      const clamped = Math.max(0, Math.min(index, filteredEntries.length - 1));
      const rowTop = virtualMetrics.offsets ? virtualMetrics.offsets[clamped]! : clamped * FIXED_ROW_HEIGHT;
      const targetTop = Math.max(0, rowTop - viewportHeight / 2 + FIXED_ROW_HEIGHT);
      setAutoFollow(false);
      programmaticScrollRef.current = true;
      el.scrollTop = targetTop;
      setScrollTop(targetTop);
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    },
    [filteredEntries.length, virtualMetrics.offsets, viewportHeight],
  );

  // Auto-follow bottom whenever new entries arrive or height grows
  useLayoutEffect(() => {
    if (!autoFollow || sourceMode !== "live") return;
    const el = viewportRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = maxTop;
    setScrollTop(maxTop);
    const frame = requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [filteredEntries.length, virtualMetrics.totalHeight, autoFollow, sourceMode]);

  // Roving tabindex fallback for toolbar when native focusgroup is unsupported (modern-web-guidance: toolbar)
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || (typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype)) return;

    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([hidden])'));

    const items = getItems();
    items.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      const list = getItems();
      if (!target || !list.includes(target as HTMLButtonElement)) return;
      list.forEach((btn) => {
        btn.tabIndex = btn === target ? 0 : -1;
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const list = getItems();
      const idx = list.indexOf(document.activeElement as HTMLButtonElement);
      if (idx < 0 || list.length < 2) return;
      const rtl = getComputedStyle(bar).direction === "rtl";
      let nextIdx = -1;
      if (event.key === "ArrowRight") nextIdx = (idx + (rtl ? -1 : 1) + list.length) % list.length;
      else if (event.key === "ArrowLeft") nextIdx = (idx + (rtl ? 1 : -1) + list.length) % list.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = list.length - 1;
      if (nextIdx >= 0) {
        event.preventDefault();
        list[nextIdx]?.focus();
      }
    };

    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // Global keyboard shortcuts: Escape exits fullscreen, '/' focuses log search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && fullscreen) {
        event.preventDefault();
        setFullscreen(false);
        return;
      }
      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement)
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const toggleStream = (stream: ParsedLogStream) => {
    setSelectedStreams((prev) => {
      const next = new Set(prev);
      if (next.has(stream)) {
        if (next.size > 1) next.delete(stream);
      } else {
        next.add(stream);
      }
      return next;
    });
  };

  const toggleLevel = (level: ParsedLogLevel) => {
    setSelectedLevels((prev) => {
      const next = new Set(prev);
      if (next.has(level)) {
        if (next.size > 1) next.delete(level);
      } else {
        next.add(level);
      }
      return next;
    });
  };

  const stepMatch = (delta: number) => {
    if (!matcher.active || matcher.error || filteredEntries.length === 0) return;
    const next = (activeMatchIdx + delta + filteredEntries.length) % filteredEntries.length;
    setActiveMatchIdx(next);
    scrollToRowIndex(next);
  };

  const handleCopyAll = async () => {
    try {
      const text = filteredEntries.map((e) => e.raw).join("\n");
      await navigator.clipboard.writeText(text);
      announceStatus(`Copied ${filteredEntries.length} log lines`);
    } catch {
      announceStatus("Copy failed");
    }
  };

  const handleCopyLine = async (entry: ParsedLogEntry) => {
    try {
      await navigator.clipboard.writeText(entry.raw);
      setCopiedSeq(entry.seq);
      announceStatus("Copied log line");
      setTimeout(() => setCopiedSeq((prev) => (prev === entry.seq ? null : prev)), 1400);
    } catch {
      announceStatus("Copy failed");
    }
  };

  const handleDownload = () => {
    const text = filteredEntries.map((e) => e.raw).join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${service.name.replace(/[^a-z0-9-_]+/gi, "-")}-logs.log`;
    link.click();
    URL.revokeObjectURL(url);
    announceStatus(`Downloaded ${filteredEntries.length} log lines`);
  };

  const handleClearLive = () => {
    measuredHeightsRef.current.clear();
    setLiveEntries([]);
    setUnseenCount(0);
    setScrollTop(0);
    announceStatus("Cleared live log buffer");
  };

  const resetAllFilters = () => {
    setSearchQuery("");
    setUseRegex(false);
    setCaseSensitive(false);
    setSelectedStreams(new Set(ALL_STREAMS));
    setSelectedLevels(new Set(ALL_LEVELS));
    setSelectedReplica("all");
  };

  const streamsFiltered = selectedStreams.size < ALL_STREAMS.length;
  const levelsFiltered = selectedLevels.size < ALL_LEVELS.length;
  const replicaFiltered = activeReplicaFilter !== "all";
  const hasAnyFilter = streamsFiltered || levelsFiltered || replicaFiltered || Boolean(searchQuery.trim());
  const visibleSlice = filteredEntries.slice(virtualMetrics.startIndex, virtualMetrics.endIndex);

  const dotTone =
    sourceMode === "archive"
      ? ""
      : !streamActive
        ? ""
        : connection === "Live"
          ? "is-live"
          : connection === "Unavailable"
            ? "is-error"
            : "is-connecting";

  return (
    <>
      {fullscreen ? <div className="sv-logs-backdrop" onClick={() => setFullscreen(false)} aria-hidden="true" /> : null}

      <section
        className={`sv-logs-shell ${fullscreen ? "is-fullscreen" : ""}`}
        aria-label="Runtime logs"
      >
        <div className="sv-logs-header">
          {/* Source mode switcher: Live (default) vs Archive */}
          <div className="sv-logs-source-switch" role="group" aria-label="Log source">
            <button
              type="button"
              className="sv-logs-source-btn"
              aria-pressed={sourceMode === "live"}
              onClick={() => {
                setSourceMode("live");
                setAutoFollow(true);
              }}
            >
              <span className={`sv-logs-dot ${sourceMode === "live" ? dotTone : ""}`} aria-hidden="true" />
              Live
            </button>
            <button
              type="button"
              className="sv-logs-source-btn"
              aria-pressed={sourceMode === "archive"}
              onClick={() => setSourceMode("archive")}
            >
              Archive
            </button>
          </div>

          {sourceMode === "archive" ? (
            <div className="sv-logs-window-group" role="group" aria-label="Archive time range">
              {ARCHIVE_WINDOWS.map((win) => (
                <button
                  key={win}
                  type="button"
                  className="sv-logs-window-btn"
                  aria-pressed={archiveWindow === win}
                  onClick={() => setArchiveWindow(win)}
                >
                  {win}
                </button>
              ))}
            </div>
          ) : null}

          {/* Search input with regex, case toggle & match stepper */}
          <div className={`sv-logs-search ${matcher.error ? "has-error" : ""}`}>
            <Search size={14} className="sv-logs-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setActiveMatchIdx(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  stepMatch(event.shiftKey ? -1 : 1);
                } else if (event.key === "Escape" && searchQuery) {
                  event.preventDefault();
                  setSearchQuery("");
                }
              }}
              placeholder="Search logs..."
              aria-label="Search runtime logs"
              spellCheck={false}
            />
            <div className="sv-logs-search-meta">
              {matcher.active && !matcher.error ? (
                <>
                  <span className={`sv-logs-match-count ${filteredEntries.length === 0 ? "is-empty" : ""}`}>
                    {filteredEntries.length > 0 ? `${activeMatchIdx + 1}/${filteredEntries.length}` : "0"}
                  </span>
                  <button
                    type="button"
                    className="sv-logs-micro-btn"
                    aria-label="Previous match"
                    title="Previous match (Shift+Enter)"
                    aria-disabled={filteredEntries.length === 0 ? "true" : undefined}
                    onClick={() => stepMatch(-1)}
                  >
                    <ChevronUp size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sv-logs-micro-btn"
                    aria-label="Next match"
                    title="Next match (Enter)"
                    aria-disabled={filteredEntries.length === 0 ? "true" : undefined}
                    onClick={() => stepMatch(1)}
                  >
                    <ChevronDown size={13} aria-hidden="true" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="sv-logs-micro-btn"
                aria-pressed={caseSensitive}
                aria-label="Match case"
                title="Match case"
                onClick={() => setCaseSensitive((v) => !v)}
              >
                Aa
              </button>
              <button
                type="button"
                className="sv-logs-micro-btn"
                aria-pressed={useRegex}
                aria-label="Use regular expression"
                title="Regular expression"
                onClick={() => setUseRegex((v) => !v)}
              >
                .*
              </button>
              {searchQuery ? (
                <button
                  type="button"
                  className="sv-logs-micro-btn"
                  aria-label="Clear search"
                  title="Clear search"
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {showReplicaFilter ? (
            <select
              className="sv-logs-replica-select"
              aria-label="Filter by replica"
              value={activeReplicaFilter}
              onChange={(event) => setSelectedReplica(event.target.value)}
            >
              <option value="all">All replicas ({distinctReplicas.length})</option>
              {distinctReplicas.map((rep) => (
                <option key={rep} value={rep}>
                  {rep} ({counts.replicas.get(rep) ?? 0})
                </option>
              ))}
            </select>
          ) : null}

          {/* Right toolbar: Streams, Levels, Settings gear, Fullscreen */}
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label="Log viewer controls"
            aria-controls={viewportId}
            className="sv-logs-toolbar"
            {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
          >
            <div role="group" aria-label="Log filters" className="sv-logs-toolbar-group">
              <button
                ref={streamsBtnRef}
                type="button"
                className={`sv-logs-tool-btn ${streamsFiltered ? "is-filtered" : ""}`}
                popoverTarget={streamsPopoverId}
              >
                <span>Streams</span>
                {streamsFiltered ? (
                  <span className="sv-logs-tool-badge">{selectedStreams.size}</span>
                ) : null}
                <ChevronDown size={13} aria-hidden="true" />
              </button>

              <button
                ref={levelsBtnRef}
                type="button"
                className={`sv-logs-tool-btn ${levelsFiltered ? "is-filtered" : ""}`}
                popoverTarget={levelsPopoverId}
              >
                <span>Levels</span>
                {levelsFiltered ? (
                  <span className="sv-logs-tool-badge">{selectedLevels.size}</span>
                ) : null}
                <ChevronDown size={13} aria-hidden="true" />
              </button>
            </div>

            <span role="separator" aria-orientation="vertical" className="sv-logs-toolbar-sep" />

            <div role="group" aria-label="View options" className="sv-logs-toolbar-group">
              <button
                ref={settingsBtnRef}
                type="button"
                className="sv-logs-tool-btn is-icon"
                popoverTarget={settingsPopoverId}
                aria-label="Log display settings and actions"
                title="Display settings & actions"
              >
                <Settings size={15} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="sv-logs-tool-btn is-icon"
                aria-pressed={fullscreen}
                aria-label={fullscreen ? "Exit fullscreen" : "Expand logs fullscreen"}
                title={fullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
                onClick={() => setFullscreen((v) => !v)}
              >
                {fullscreen ? (
                  <Minimize2 size={15} aria-hidden="true" />
                ) : (
                  <Maximize2 size={15} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Streams Popover */}
        <div ref={streamsPopRef} id={streamsPopoverId} popover="auto" className="sv-log-popover">
          <div className="sv-log-popover-head">
            <span>Streams</span>
            <button
              type="button"
              className="sv-log-popover-link"
              onClick={() => setSelectedStreams(new Set(ALL_STREAMS))}
            >
              All
            </button>
          </div>
          <div className="sv-log-popover-list">
            {ALL_STREAMS.map((stream) => {
              const checked = selectedStreams.has(stream);
              return (
                <button
                  key={stream}
                  type="button"
                  className="sv-log-check-row"
                  aria-pressed={checked}
                  onClick={() => toggleStream(stream)}
                >
                  <span className="sv-log-check-left">
                    <span className="sv-log-check-box" aria-hidden="true">
                      {checked ? <Check size={11} strokeWidth={3} /> : null}
                    </span>
                    <span>{STREAM_META[stream].label}</span>
                  </span>
                  <span className="sv-log-check-count">{counts.streams[stream]}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Levels Popover */}
        <div ref={levelsPopRef} id={levelsPopoverId} popover="auto" className="sv-log-popover">
          <div className="sv-log-popover-head">
            <span>Log levels</span>
            <span style={{ display: "inline-flex", gap: 10 }}>
              <button
                type="button"
                className="sv-log-popover-link"
                onClick={() => setSelectedLevels(new Set(["error", "warn"]))}
              >
                Errors & warn
              </button>
              <button
                type="button"
                className="sv-log-popover-link"
                onClick={() => setSelectedLevels(new Set(ALL_LEVELS))}
              >
                All
              </button>
            </span>
          </div>
          <div className="sv-log-popover-list">
            {ALL_LEVELS.map((level) => {
              const checked = selectedLevels.has(level);
              return (
                <button
                  key={level}
                  type="button"
                  className="sv-log-check-row"
                  aria-pressed={checked}
                  onClick={() => toggleLevel(level)}
                >
                  <span className="sv-log-check-left">
                    <span className="sv-log-check-box" aria-hidden="true">
                      {checked ? <Check size={11} strokeWidth={3} /> : null}
                    </span>
                    <span className={`sv-lvl-dot lvl-${level}`} aria-hidden="true" />
                    <span>{LEVEL_META[level].label}</span>
                  </span>
                  <span className="sv-log-check-count">{counts.levels[level]}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Display settings & actions Popover */}
        <div ref={settingsPopRef} id={settingsPopoverId} popover="auto" className="sv-log-popover">
          <div className="sv-log-popover-head">
            <span>Display</span>
          </div>
          <div className="sv-log-popover-list">
            <button
              type="button"
              className="sv-log-check-row"
              aria-pressed={showTimestamps}
              onClick={() => setShowTimestamps((v) => !v)}
            >
              <span className="sv-log-check-left">
                <span className="sv-log-check-box" aria-hidden="true">
                  {showTimestamps ? <Check size={11} strokeWidth={3} /> : null}
                </span>
                <span>Show timestamps</span>
              </span>
            </button>
            <button
              type="button"
              className="sv-log-check-row"
              aria-pressed={showLineNumbers}
              onClick={() => setShowLineNumbers((v) => !v)}
            >
              <span className="sv-log-check-left">
                <span className="sv-log-check-box" aria-hidden="true">
                  {showLineNumbers ? <Check size={11} strokeWidth={3} /> : null}
                </span>
                <span>Line numbers</span>
              </span>
            </button>
            <button
              type="button"
              className="sv-log-check-row"
              aria-pressed={wrapLines}
              onClick={() => setWrapLines((v) => !v)}
            >
              <span className="sv-log-check-left">
                <span className="sv-log-check-box" aria-hidden="true">
                  {wrapLines ? <Check size={11} strokeWidth={3} /> : null}
                </span>
                <span>Wrap long lines</span>
              </span>
            </button>
            {sourceMode === "live" ? (
              <button
                type="button"
                className="sv-log-check-row"
                aria-pressed={autoFollow}
                onClick={() => {
                  if (autoFollow) setAutoFollow(false);
                  else scrollToBottom(true);
                }}
              >
                <span className="sv-log-check-left">
                  <span className="sv-log-check-box" aria-hidden="true">
                    {autoFollow ? <Check size={11} strokeWidth={3} /> : null}
                  </span>
                  <span>Auto-follow latest</span>
                </span>
              </button>
            ) : null}
          </div>

          <hr className="sv-log-popover-divider" />

          <div className="sv-log-popover-list">
            <button
              type="button"
              className="sv-log-action-row"
              onClick={() => {
                void handleCopyAll();
                settingsPopRef.current?.hidePopover?.();
              }}
            >
              <Copy size={14} aria-hidden="true" />
              <span>Copy visible logs</span>
            </button>
            <button
              type="button"
              className="sv-log-action-row"
              onClick={() => {
                handleDownload();
                settingsPopRef.current?.hidePopover?.();
              }}
            >
              <Download size={14} aria-hidden="true" />
              <span>Download .log</span>
            </button>
            {sourceMode === "live" ? (
              <button
                type="button"
                className="sv-log-action-row is-danger"
                onClick={() => {
                  handleClearLive();
                  settingsPopRef.current?.hidePopover?.();
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Clear buffer</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Inline error / regex / archive warning notices */}
        {matcher.error ? (
          <div className="sv-logs-banner is-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>Invalid regex: {matcher.error}</span>
          </div>
        ) : null}
        {sourceMode === "live" && streamError ? (
          <div className="sv-logs-banner" role="status">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{streamError}</span>
          </div>
        ) : null}
        {sourceMode === "archive" && (archiveQuery.error || olderError) ? (
          <div className="sv-logs-banner is-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{archiveQuery.error ? errorMessage(archiveQuery.error) : olderError}</span>
          </div>
        ) : null}
        {sourceMode === "archive" && archiveQuery.data?.truncated ? (
          <div className="sv-logs-banner" role="status">
            <AlertCircle size={14} aria-hidden="true" />
            <span>
              Archive capacity reached; oldest lines were trimmed.
              {archiveQuery.data.earliestAvailableAt
                ? ` Earliest available: ${new Date(archiveQuery.data.earliestAvailableAt).toLocaleString()}.`
                : ""}
            </span>
          </div>
        ) : null}

        {/* Virtualized log output viewport */}
        <div className="sv-logs-stage">
          {sourceMode === "archive" && (effectiveHasMore || olderPages.length > 0) ? (
            <div className="sv-logs-archive-bar">
              <span className="sv-logs-archive-meta">
                {effectiveHasMore
                  ? "Older archived lines available"
                  : "Reached oldest matching lines in this window"}
              </span>
              {effectiveHasMore ? (
                <button
                  type="button"
                  className="sv-logs-load-older-btn"
                  disabled={loadingOlder || effectiveBeforeId === null}
                  onClick={() => void handleLoadOlder()}
                >
                  {loadingOlder ? "Loading older..." : "Load older"}
                </button>
              ) : null}
            </div>
          ) : null}
          <div
            id={viewportId}
            ref={viewportRef}
            className={`sv-logs-viewport ${wrapLines ? "is-wrapped" : ""}`}
            role="log"
            aria-label={sourceMode === "live" ? "Runtime application logs" : "Archived application logs"}
            aria-live="off"
            onScroll={(event) => {
              const el = event.currentTarget;
              setScrollTop(el.scrollTop);
              if (programmaticScrollRef.current || sourceMode !== "live") return;
              const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
              if (distanceToBottom <= FOLLOW_BOTTOM_THRESHOLD) {
                if (!autoFollowRef.current) {
                  setAutoFollow(true);
                  setUnseenCount(0);
                }
              } else if (autoFollowRef.current) {
                setAutoFollow(false);
              }
            }}
          >
            {filteredEntries.length > 0 ? (
              <div className="sv-logs-spacer" style={{ height: virtualMetrics.totalHeight }}>
                <div
                  className="sv-logs-window"
                  style={{ transform: `translate3d(0, ${virtualMetrics.offsetY}px, 0)` }}
                >
                  {visibleSlice.map((entry, sliceIdx) => {
                    const rowIndex = virtualMetrics.startIndex + sliceIdx;
                    const isActiveMatch = matcher.active && !matcher.error && rowIndex === activeMatchIdx;
                    const showReplicaPill = showReplicaPills && Boolean(entry.replica);
                    const displayPlain = showReplicaPill ? entry.bodyMessage : entry.message;
                    const displayAnsi = showReplicaPill ? entry.bodyAnsiMessage : entry.ansiMessage;
                    return (
                      <div
                        key={entry.seq}
                        ref={wrapLines ? attachRowMeasure : undefined}
                        data-log-seq={entry.seq}
                        className={`sv-log-row is-${entry.level} ${isActiveMatch ? "is-active-match" : ""}`}
                      >
                        {showLineNumbers ? (
                          <span className="sv-log-lineno" aria-hidden="true">
                            {rowIndex + 1}
                          </span>
                        ) : null}
                        {showTimestamps && entry.timeShort ? (
                          <span className="sv-log-time" title={entry.timestamp ?? undefined}>
                            {entry.timeShort}
                          </span>
                        ) : null}
                        <span className={`sv-log-lvl lvl-${entry.level}`}>
                          {LEVEL_META[entry.level].short}
                        </span>
                        {showReplicaPill ? (
                          <span className="sv-log-replica">{entry.replica}</span>
                        ) : null}
                        <span className="sv-log-msg">
                          {matcher.active && !matcher.error ? (
                            renderHighlightedText(displayPlain, matcher.regex)
                          ) : (
                            <AnsiText text={displayAnsi} />
                          )}
                        </span>
                        <button
                          type="button"
                          className="sv-log-row-copy"
                          aria-label={`Copy line ${rowIndex + 1}`}
                          title="Copy line"
                          onClick={() => void handleCopyLine(entry)}
                        >
                          {copiedSeq === entry.seq ? (
                            <Check size={11} aria-hidden="true" />
                          ) : (
                            <Copy size={11} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="sv-logs-empty">
                <div className="sv-logs-empty-inner">
                  <Terminal size={20} style={{ color: "var(--sv-muted)" }} aria-hidden="true" />
                  <strong>
                    {sourceMode === "archive" && archiveQuery.isPending
                      ? "Loading archived logs..."
                      : sourceMode === "live" && connection === "Connecting"
                        ? "Connecting to live log stream..."
                        : hasAnyFilter && allEntries.length > 0
                          ? "No log lines match your filters"
                          : sourceMode === "live"
                            ? "Waiting for runtime output"
                            : "No archived logs in this range"}
                  </strong>
                  <span>
                    {hasAnyFilter && allEntries.length > 0
                      ? `Showing 0 of ${allEntries.length.toLocaleString()} buffered lines.`
                      : sourceMode === "live"
                        ? "Connected to Docker logs. New lines stream automatically as the service writes output."
                        : `Archive keeps up to ${archiveQuery.data?.retentionDays ?? 7} days of redacted service logs.`}
                  </span>
                  {hasAnyFilter && allEntries.length > 0 ? (
                    <button type="button" className="button button-small" onClick={resetAllFilters}>
                      Reset filters
                    </button>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          {sourceMode === "live" && !autoFollow && filteredEntries.length > 0 ? (
            <button
              type="button"
              className="sv-logs-jump-pill"
              onClick={() => scrollToBottom(true)}
            >
              <ArrowDown size={13} aria-hidden="true" />
              {unseenCount > 0
                ? `${unseenCount.toLocaleString()} new ${unseenCount === 1 ? "line" : "lines"} · Follow live`
                : "Jump to latest"}
            </button>
          ) : null}
        </div>

        {/* Slim footer bar */}
        <div className="sv-logs-footer">
          <div className="sv-logs-footer-left">
            {sourceMode === "live" ? (
              <button
                type="button"
                className="sv-logs-live-toggle"
                aria-pressed={!streamActive}
                onClick={() => {
                  setStreamActive((active) => {
                    const next = !active;
                    if (next) setAutoFollow(true);
                    return next;
                  });
                }}
              >
                {streamActive ? (
                  <Pause size={11} aria-hidden="true" />
                ) : (
                  <Play size={11} aria-hidden="true" />
                )}
                <span>{streamActive ? `${connection}` : "Paused"}</span>
              </button>
            ) : (
              <span>Archive · last {archiveWindow}</span>
            )}
            <span className="mono">
              {hasAnyFilter
                ? `${filteredEntries.length.toLocaleString()} / ${allEntries.length.toLocaleString()} lines`
                : `${allEntries.length.toLocaleString()} lines`}
            </span>
            {hasAnyFilter ? (
              <button type="button" className="sv-logs-reset-btn" onClick={resetAllFilters}>
                Reset filters
              </button>
            ) : null}
          </div>

          <div className="sv-logs-footer-right">
            <span className="sv-logs-kbd-hint">
              <kbd>/</kbd> search
            </span>
            {fullscreen ? (
              <span className="sv-logs-kbd-hint">
                <kbd>Esc</kbd> exit fullscreen
              </span>
            ) : null}
          </div>
        </div>
      </section>

      {/* Dedicated live region outside toolbar for action feedback (modern-web-guidance: toolbar) */}
      <p className="sv-sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
    </>
  );
}
