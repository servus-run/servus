import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  HardDrive,
  Layers,
  Network,
  Package,
  Pause,
  Play,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { DockerRuntimeEvent } from "../shared/host-admin.js";
import type { ServiceKind } from "../shared/types.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";

const MAX_VISIBLE_EVENTS = 300;
const MAX_PAUSED_BUFFER = 200;

type StreamConnection = "connecting" | "live" | "reconnecting" | "unavailable";
type EventTypeFilter = "all" | "container" | "network" | "volume" | "image" | "service";

function formatShortTime(timeMs: number, fallbackIso: string): string {
  const date = Number.isFinite(timeMs) ? new Date(timeMs) : new Date(fallbackIso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatFullTime(timeMs: number, fallbackIso: string): string {
  const date = Number.isFinite(timeMs) ? new Date(timeMs) : new Date(fallbackIso);
  if (Number.isNaN(date.getTime())) return fallbackIso;
  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function EventTypeIcon({ type }: { type: string }) {
  switch (type) {
    case "network":
      return <Network size={12} aria-hidden="true" />;
    case "volume":
      return <HardDrive size={12} aria-hidden="true" />;
    case "image":
      return <Package size={12} aria-hidden="true" />;
    case "service":
      return <Layers size={12} aria-hidden="true" />;
    default:
      return <Box size={12} aria-hidden="true" />;
  }
}

export function MonitorDockerEvents() {
  const tableCaptionId = useId();
  const [events, setEvents] = useState<DockerRuntimeEvent[]>([]);
  const [pausedBuffer, setPausedBuffer] = useState<DockerRuntimeEvent[]>([]);
  const [paused, setPaused] = useState(false);
  const [connection, setConnection] = useState<StreamConnection>("connecting");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<EventTypeFilter>("all");
  const [search, setSearch] = useState("");
  const [hideExec, setHideExec] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const lastCursorSecRef = useRef<number | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let disposed = false;
    let stream: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1_000;

    const connect = () => {
      if (disposed) return;
      if (stream) {
        stream.close();
        stream = null;
      }
      setConnection((prev) => (prev === "live" || prev === "reconnecting" ? "reconnecting" : "connecting"));
      const query = lastCursorSecRef.current ? `?since=${encodeURIComponent(String(lastCursorSecRef.current))}` : "";
      const next = new EventSource(`/api/v1/host/docker/events/stream${query}`);
      stream = next;

      next.onopen = () => {
        if (disposed) return;
        retryDelay = 1_000;
        setConnection("live");
        setStreamError(null);
      };

      next.onmessage = (message) => {
        if (disposed) return;
        let parsed: DockerRuntimeEvent;
        try {
          parsed = JSON.parse(message.data) as DockerRuntimeEvent;
        } catch {
          return;
        }
        if (!parsed || typeof parsed.id !== "string") return;
        if (seenIdsRef.current.has(parsed.id)) return;
        seenIdsRef.current.add(parsed.id);
        if (seenIdsRef.current.size > MAX_VISIBLE_EVENTS * 3) {
          const oldest = seenIdsRef.current.values().next().value;
          if (oldest) seenIdsRef.current.delete(oldest);
        }

        const eventSec = Math.floor((parsed.timeMs || Date.now()) / 1000);
        if (lastCursorSecRef.current === null || eventSec > lastCursorSecRef.current) {
          lastCursorSecRef.current = eventSec;
        }

        setConnection("live");
        setStreamError(null);

        if (pausedRef.current) {
          setPausedBuffer((prev) => [parsed, ...prev].slice(0, MAX_PAUSED_BUFFER));
        } else {
          setEvents((prev) => [parsed, ...prev].slice(0, MAX_VISIBLE_EVENTS));
        }
      };

      next.addEventListener("unavailable", (event) => {
        if (disposed) return;
        try {
          const data = JSON.parse((event as MessageEvent).data) as { message?: string };
          setStreamError(data.message ?? "Docker event stream is unavailable.");
        } catch {
          setStreamError("Docker event stream is unavailable.");
        }
        setConnection("unavailable");
      });

      next.onerror = () => {
        if (disposed) return;
        setConnection("reconnecting");
        if (next.readyState === EventSource.CLOSED) {
          next.close();
          if (stream === next) stream = null;
          if (retryTimer) clearTimeout(retryTimer);
          const delay = retryDelay;
          retryDelay = Math.min(retryDelay * 2, 15_000);
          retryTimer = setTimeout(connect, delay);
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

    window.addEventListener("online", handleOnline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener("online", handleOnline);
      if (retryTimer) clearTimeout(retryTimer);
      if (stream) {
        stream.close();
        stream = null;
      }
    };
  }, []);

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      if (pausedBuffer.length) {
        setEvents((prev) => {
          const seen = new Set(prev.map((e) => e.id));
          const merged = [...pausedBuffer.filter((e) => !seen.has(e.id)), ...prev];
          return merged.slice(0, MAX_VISIBLE_EVENTS);
        });
        setPausedBuffer([]);
      }
      setStatusAnnouncement("Docker events stream resumed.");
    } else {
      setPaused(true);
      setStatusAnnouncement("Docker events stream paused.");
    }
  };

  const clearEvents = () => {
    setEvents([]);
    setPausedBuffer([]);
    setExpandedIds({});
    setStatusAnnouncement("Docker events cleared.");
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const copyCommand = async (ev: DockerRuntimeEvent) => {
    try {
      await navigator.clipboard.writeText(ev.action);
      setCopiedId(ev.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === ev.id ? null : current));
      }, 1500);
    } catch {
      /* ignore clipboard error */
    }
  };

  const typeCounts = useMemo(() => {
    const counts = { all: 0, container: 0, network: 0, volume: 0, image: 0, service: 0 };
    for (const ev of events) {
      if (hideExec && ev.actionName.startsWith("exec_")) continue;
      counts.all++;
      if (ev.type === "container") counts.container++;
      else if (ev.type === "network") counts.network++;
      else if (ev.type === "volume") counts.volume++;
      else if (ev.type === "image") counts.image++;
      else if (ev.type === "service") counts.service++;
    }
    return counts;
  }, [events, hideExec]);

  const normalizedQuery = search.trim().toLowerCase();

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (hideExec && ev.actionName.startsWith("exec_")) return false;
      if (typeFilter !== "all" && ev.type !== typeFilter) return false;
      if (!normalizedQuery) return true;
      return (
        ev.type.toLowerCase().includes(normalizedQuery) ||
        ev.action.toLowerCase().includes(normalizedQuery) ||
        (ev.serviceName ?? "").toLowerCase().includes(normalizedQuery) ||
        (ev.projectName ?? "").toLowerCase().includes(normalizedQuery) ||
        (ev.actorName ?? "").toLowerCase().includes(normalizedQuery) ||
        ev.actorId.toLowerCase().includes(normalizedQuery) ||
        Object.values(ev.attributes).some((val) => val.toLowerCase().includes(normalizedQuery))
      );
    });
  }, [events, hideExec, typeFilter, normalizedQuery]);

  const statusTone = paused
    ? "is-paused"
    : connection === "live"
      ? "is-live"
      : connection === "unavailable"
        ? "is-error"
        : "is-reconnecting";

  const statusText = paused
    ? pausedBuffer.length > 0
      ? `Paused (+${pausedBuffer.length})`
      : "Paused"
    : connection === "live"
      ? "Live"
      : connection === "reconnecting"
        ? "Reconnecting"
        : connection === "unavailable"
          ? "Unavailable"
          : "Connecting";

  return (
    <div className="sv-events-panel">
      <div className="sv-events-topbar">
        <div className="sv-events-stream-actions">
          <span className={`sv-stream-pill ${statusTone}`}>
            <span className="sv-stream-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </span>
          <button
            type="button"
            className="button button-small"
            aria-pressed={paused}
            onClick={togglePause}
          >
            {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
            <span>{paused ? "Resume" : "Pause"}</span>
          </button>
          <button
            type="button"
            className="button button-small"
            onClick={clearEvents}
            disabled={events.length === 0 && pausedBuffer.length === 0}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>Clear</span>
          </button>
        </div>

        <span className="sv-monitor-summary mono">
          {filteredEvents.length}
          {filteredEvents.length !== events.length ? ` / ${events.length}` : ""} events
        </span>
      </div>

      <div className="sv-monitor-toolbar">
        <div className="sv-events-toolbar-left">
          <div className="sv-security-search-field sv-monitor-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter by action, service, container, image…"
              aria-label="Filter Docker events"
            />
            {search ? (
              <button
                type="button"
                className="sv-activity-clear-btn"
                onClick={() => setSearch("")}
                aria-label="Clear filter"
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="sv-status-pills" role="group" aria-label="Filter by Docker event type">
            {(
              [
                { key: "all", label: "All", count: typeCounts.all },
                { key: "container", label: "Container", count: typeCounts.container },
                { key: "network", label: "Network", count: typeCounts.network },
                { key: "volume", label: "Volume", count: typeCounts.volume },
                { key: "image", label: "Image", count: typeCounts.image },
                ...(typeCounts.service > 0
                  ? [{ key: "service" as const, label: "Service", count: typeCounts.service }]
                  : []),
              ] as const
            ).map((pill) => (
              <button
                key={pill.key}
                type="button"
                aria-pressed={typeFilter === pill.key}
                className={`sv-status-pill ${typeFilter === pill.key ? "is-active" : ""}`}
                onClick={() => setTypeFilter(pill.key)}
              >
                <span>{pill.label}</span>
                {pill.count > 0 || pill.key === "all" ? (
                  <span className="sv-status-pill-count">{pill.count}</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        <label className="checkbox-label" style={{ margin: 0 }}>
          <input
            type="checkbox"
            checked={hideExec}
            onChange={(event) => setHideExec(event.target.checked)}
          />
          Hide exec
        </label>
      </div>

      <div className="sv-sr-only" role="status" aria-live="polite">
        {statusAnnouncement}
      </div>

      {streamError && events.length === 0 ? (
        <div className="error-notice" role="alert">
          {streamError}
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="sv-events-empty">
          <Activity size={20} aria-hidden="true" />
          <span>
            {events.length === 0
              ? connection === "live"
                ? "Connected. Waiting for Docker engine events…"
                : "Connecting to Docker event stream…"
              : "No Docker events match the current filters."}
          </span>
        </div>
      ) : (
        <div className="sv-events-shell">
          <div className="sv-table-region sv-events-region" role="region" aria-labelledby={tableCaptionId} tabIndex={0}>
            <table className="sv-data-table sv-events-table">
              <caption id={tableCaptionId} className="sv-sr-only">
                Live Docker engine event stream
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="sv-col-time">Time</th>
                  <th scope="col" className="sv-col-type">Type</th>
                  <th scope="col" className="sv-col-actor">Service / Actor</th>
                  <th scope="col" className="sv-col-action">Action</th>
                  <th scope="col" className="sv-col-expand"><span className="sv-sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((ev) => {
                  const isExpanded = Boolean(expandedIds[ev.id]);
                  const attrEntries = Object.entries(ev.attributes);
                  return (
                    <Fragment key={ev.id}>
                      <tr className={`sv-event-tr is-sev-${ev.severity} ${isExpanded ? "is-expanded" : ""}`}>
                        <td className="sv-col-time mono">
                          <time dateTime={ev.time} title={formatFullTime(ev.timeMs, ev.time)}>
                            {formatShortTime(ev.timeMs, ev.time)}
                          </time>
                        </td>
                        <td className="sv-col-type">
                          <span className={`sv-event-type-pill is-${ev.type}`}>
                            <EventTypeIcon type={ev.type} />
                            <span>{ev.type}</span>
                          </span>
                        </td>
                        <td className="sv-col-actor">
                          {ev.serviceId && ev.serviceName ? (
                            ev.workloadKind === "compose" && ev.projectId ? (
                              <Link
                                to="/projects/$projectId"
                                params={{ projectId: ev.projectId }}
                                className="sv-monitor-service-link sv-table-entity-link"
                              >
                                <span className="sv-monitor-service-icon" aria-hidden="true">
                                  <Layers size={13} />
                                </span>
                                {ev.projectName ? (
                                  <>
                                    <span className="sv-monitor-project-name">{ev.projectName}</span>
                                    <span className="sv-monitor-sep">/</span>
                                  </>
                                ) : null}
                                <strong className="sv-single-line-text">{ev.serviceName}</strong>
                              </Link>
                            ) : (
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: ev.serviceId }}
                                className="sv-monitor-service-link sv-table-entity-link"
                              >
                                <ServiceBrandIcon
                                  service={{
                                    name: ev.serviceName,
                                    kind: (ev.serviceKind as ServiceKind | undefined) ?? "app",
                                    image: ev.attributes.image ?? "",
                                    state: "running",
                                  }}
                                  size={14}
                                />
                                {ev.projectName ? (
                                  <>
                                    <span className="sv-monitor-project-name">{ev.projectName}</span>
                                    <span className="sv-monitor-sep">/</span>
                                  </>
                                ) : null}
                                <strong className="sv-single-line-text">{ev.serviceName}</strong>
                              </Link>
                            )
                          ) : (
                            <span
                              className="sv-single-line-text sv-event-actor mono"
                              title={ev.actorName || ev.actorId || "daemon"}
                            >
                              {ev.actorName || ev.actorId || "daemon"}
                            </span>
                          )}
                        </td>
                        <td className="sv-col-action">
                          <div className="sv-event-action-cell">
                            <span className={`sv-event-action-pill is-${ev.severity}`}>
                              {ev.actionName}
                            </span>
                            {ev.actionDetail ? (
                              <span className="sv-single-line-text sv-event-detail mono" title={ev.actionDetail}>
                                {ev.actionDetail}
                              </span>
                            ) : ev.attributes.exitCode && ev.actionName === "die" ? (
                              <span className="sv-single-line-text sv-event-detail mono">
                                exit code {ev.attributes.exitCode}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="sv-col-expand">
                          <button
                            type="button"
                            className="sv-row-expand-btn"
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? "Hide event details" : "Inspect event details"}
                            onClick={() => toggleExpand(ev.id)}
                          >
                            {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                          </button>
                        </td>
                      </tr>
                      {isExpanded ? (
                        <tr className="sv-event-detail-row">
                          <td colSpan={5}>
                            <div className="sv-event-drawer">
                              <div className="sv-event-drawer-cmd-head">
                                <span className="sv-drawer-label">Event action</span>
                                <button
                                  type="button"
                                  className="button button-small"
                                  onClick={() => void copyCommand(ev)}
                                >
                                  {copiedId === ev.id ? (
                                    <>
                                      <Check size={12} aria-hidden="true" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy size={12} aria-hidden="true" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                              </div>
                              <pre className="sv-event-command-pre mono">{ev.action}</pre>
                              <dl className="sv-event-meta-grid">
                                <div>
                                  <dt>Timestamp</dt>
                                  <dd className="mono">{formatFullTime(ev.timeMs, ev.time)}</dd>
                                </div>
                                <div>
                                  <dt>Actor ID</dt>
                                  <dd className="mono">{ev.actorId || "—"}</dd>
                                </div>
                                {ev.actorName ? (
                                  <div>
                                    <dt>Actor name</dt>
                                    <dd className="mono">{ev.actorName}</dd>
                                  </div>
                                ) : null}
                                {ev.projectName ? (
                                  <div>
                                    <dt>Project</dt>
                                    <dd>{ev.projectName}</dd>
                                  </div>
                                ) : null}
                                {attrEntries.map(([key, value]) => (
                                  <div key={key}>
                                    <dt>{key}</dt>
                                    <dd className="mono">{value}</dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
