import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  ArrowDownToLine,
  Ban,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  ExternalLink,
  LoaderCircle,
  Pause,
  RotateCcw,
  Search,
  Terminal,
  X,
} from "lucide-react";
import type { Action, ActionDetail, Project, Service } from "../shared/types.js";
import { api } from "./api.js";
import { AnsiText } from "./ansi.js";
import { deploymentFailure, deploymentProgress } from "./deployment-progress.js";
import { FeatureModal } from "./feature-ui.js";
import { formatDateTimeLocalized, formatRelativeTimeLocalized, useI18n } from "./i18n.js";
import { Skeleton } from "./Skeleton.js";
import { Badge, ErrorNotice, pendingAction, shortId, Spinner } from "./workspace-shared.js";

export function ActionsTable({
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
  const { locale, t } = useI18n();
  const navigate = useNavigate();
  if (loading) {
    return <Skeleton kind="table" label={t("activity.loading", "Loading activity")} />;
  }
  if (!actions.length) {
    return (
      <div className="surface empty-activity">
        <span className="activity-empty-icon">
          <Activity size={22} />
        </span>
        <div>
          <strong>
            {emptyMessage
              ? t("activity.noMatchingOperations", "No matching operations")
              : t("activity.noOperations", "No operations yet")}
          </strong>
          <p>{emptyMessage ?? t("activity.noOperationsDesc", "Deployments, restarts, and service changes will appear here.")}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="surface action-table">
      <div className="action-table-head">
        <span>{t("activity.operation", "Operation")}</span>
        <span>{t("common.status", "Status")}</span>
        <span>{t("activity.phase", "Phase")}</span>
        <span>{t("activity.started", "Started")}</span>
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
              : void navigate({
                  to: "/services/$serviceId",
                  params: { serviceId: action.serviceId },
                  search: { tab: "deployments", action: action.id },
                })
          }
        >
          <div className="action-name">
            <span
              className={`action-glyph ${
                pendingAction(action)
                  ? "in-progress"
                  : action.status === "succeeded"
                    ? "is-succeeded"
                    : action.status === "failed"
                      ? "is-failed"
                      : "is-cancelled"
              }`}
            >
              {pendingAction(action) ? (
                <LoaderCircle size={14} className="spin" />
              ) : action.status === "succeeded" ? (
                <Check size={14} />
              ) : action.status === "failed" ? (
                <CircleAlert size={14} />
              ) : action.status === "cancelled" ? (
                <Ban size={14} />
              ) : (
                <Terminal size={14} />
              )}
            </span>
            <span>
              <strong>
                {action.type[0]?.toUpperCase()}
                {action.type.slice(1)} service
              </strong>
              <small>
                <span className="mono" title={action.id}>{shortId(action.id)}</span>
                <span className="deployment-run-time">
                  {" "}·{" "}
                  <time dateTime={action.createdAt} title={formatDateTimeLocalized(action.createdAt, locale, true)}>
                    {formatRelativeTimeLocalized(action.createdAt, locale)}
                  </time>
                </span>
              </small>
            </span>
          </div>
          <Badge status={action.status} />
          <span className="action-phase">{action.phase.replaceAll("_", " ")}</span>
          <span className="action-time">
            {formatRelativeTimeLocalized(action.createdAt, locale)}
            <ChevronRight size={15} />
          </span>
        </button>
      ))}
    </div>
  );
}

function highlightOpMessage(text: string, query: string): React.ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let start = 0;
  let idx = lowerText.indexOf(lowerNeedle, start);
  let key = 0;
  while (idx !== -1) {
    if (idx > start) parts.push(text.slice(start, idx));
    parts.push(
      <mark key={key++} className="sv-op-mark">
        {text.slice(idx, idx + needle.length)}
      </mark>,
    );
    start = idx + needle.length;
    idx = lowerText.indexOf(lowerNeedle, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

export function ActionLog({
  actionId,
  service,
  busy = false,
  onRedeployed,
}: {
  actionId?: string;
  service?: Service;
  busy?: boolean;
  onRedeployed?: (action: Action) => void;
}) {
  const { locale } = useI18n();
  const [confirmRedeploy, setConfirmRedeploy] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [copyState, setCopyState] = useState("");
  const [followOutput, setFollowOutput] = useState(true);
  const operationOutputRef = useRef<HTMLDivElement>(null);
  const buildOutputRef = useRef<HTMLPreElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const detail = useQuery({
    queryKey: ["action", actionId],
    queryFn: () => api<ActionDetail>(`/actions/${actionId}`),
    enabled: !!actionId,
    refetchInterval: (query) =>
      query.state.data && !pendingAction(query.state.data.action) ? false : 1_000,
    refetchIntervalInBackground: false,
  });

  const wrongService = !!(service && detail.data && service.id !== detail.data.action.serviceId);
  const queryClientLocal = useQueryClient();
  const [sseFailed, setSseFailed] = useState(false);
  useEffect(() => {
    setSseFailed(false);
  }, [actionId]);

  const isStreamingDeploy =
    !wrongService &&
    !!actionId &&
    detail.data?.action.type === "deploy" &&
    pendingAction(detail.data.action) &&
    typeof EventSource !== "undefined" &&
    !sseFailed;

  useEffect(() => {
    if (!isStreamingDeploy || !actionId) return;
    const source = new EventSource(`/api/v1/actions/${encodeURIComponent(actionId)}/build-log/stream`, {
      withCredentials: true,
    });
    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as { available: boolean; text: string; truncated: boolean };
        queryClientLocal.setQueryData(["build-log", actionId], {
          available: parsed.available,
          text: parsed.text,
          truncated: parsed.truncated,
        });
      } catch {
        // Ignore malformed SSE chunks
      }
    };
    source.addEventListener("done", () => {
      source.close();
      void queryClientLocal.invalidateQueries({ queryKey: ["build-log", actionId] });
    });
    source.onerror = () => {
      source.close();
      setSseFailed(true);
    };
    return () => {
      source.close();
    };
  }, [isStreamingDeploy, actionId, queryClientLocal]);

  const buildLog = useQuery({
    queryKey: ["build-log", actionId],
    queryFn: () => api<{ available: boolean; text: string; truncated: boolean }>(`/actions/${actionId}/build-log`),
    enabled: !wrongService && !!actionId && detail.data?.action.type === "deploy",
    refetchInterval:
      detail.data && pendingAction(detail.data.action) && !isStreamingDeploy ? 2_000 : false,
    refetchIntervalInBackground: false,
    retry: 2,
  });

  const terminalStatus = detail.data && !pendingAction(detail.data.action) ? detail.data.action.status : null;
  useEffect(() => {
    if (terminalStatus && actionId && detail.data?.action.type === "deploy") {
      void queryClientLocal.invalidateQueries({ queryKey: ["build-log", actionId] });
    }
  }, [terminalStatus, actionId, detail.data?.action.type, queryClientLocal]);

  const project = useQuery({
    queryKey: ["project-access", detail.data?.action.projectId],
    queryFn: () => api<Project>(`/projects/${detail.data!.action.projectId}`),
    enabled: !wrongService && !!detail.data?.action.projectId,
  });

  const cancelDeploy = useMutation({
    mutationFn: () => api(`/actions/${actionId}/cancel`, { method: "POST", body: {} }),
    onSuccess: () => {
      void queryClientLocal.invalidateQueries({ queryKey: ["action", actionId] });
      if (detail.data?.action.serviceId) {
        void queryClientLocal.invalidateQueries({ queryKey: ["service-actions", detail.data.action.serviceId] });
      }
      void queryClientLocal.invalidateQueries({ queryKey: ["actions"] });
    },
  });

  const redeploy = useMutation({
    mutationFn: () =>
      api<Action>(
        `/services/${detail.data!.action.serviceId}/deployments/${detail.data!.action.id}/redeploy`,
        { method: "POST", body: { confirm: true }, idempotent: true },
      ),
    onSuccess: (action) => {
      setConfirmRedeploy(false);
      onRedeployed?.(action);
    },
  });

  const sourceCommit = detail.data?.events
    .find((event) => /^Source commit: [a-f0-9]{40,64}$/.test(event.message))
    ?.message.slice("Source commit: ".length);
  const deployedImage = detail.data?.events
    .find((event) => event.message.startsWith("Deployed image: "))
    ?.message.slice("Deployed image: ".length);
  const started = detail.data?.events.find(
    (event) => event.message === "Worker claimed the durable deployment job.",
  )?.createdAt;
  const startTime = started ? Date.parse(started) : NaN;
  const endTime = detail.data?.action.finishedAt ? Date.parse(detail.data.action.finishedAt) : Date.now();
  const duration =
    Number.isFinite(startTime) && Number.isFinite(endTime) && endTime >= startTime
      ? Math.floor((endTime - startTime) / 1000)
      : undefined;

  const searchNeedle = logSearch.toLowerCase();
  const filteredEvents =
    detail.data?.events.filter((event) => event.message.toLowerCase().includes(searchNeedle)) ?? [];
  const rawBuildLines = buildLog.data?.text ? buildLog.data.text.split("\n") : [];
  const buildLines = rawBuildLines.filter((line) => line.toLowerCase().includes(searchNeedle)).join("\n");
  const failure = detail.data ? deploymentFailure(detail.data.action, buildLog.data) : undefined;

  useEffect(() => {
    if (!followOutput) return;
    for (const node of [operationOutputRef.current, buildOutputRef.current]) {
      if (node) node.scrollTop = node.scrollHeight;
    }
  }, [followOutput, detail.data?.events, buildLog.data?.text, logSearch]);

  const pauseIfScrolledUp = (node: HTMLElement) => {
    if (node.scrollHeight - node.scrollTop - node.clientHeight > 32) setFollowOutput(false);
  };
  const canRedeploy =
    !!onRedeployed &&
    !!project.data?.canWrite &&
    detail.data?.action.type === "deploy" &&
    detail.data.action.status === "succeeded" &&
    !!deployedImage &&
    /^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9][a-zA-Z0-9._/:@-]*@sha256:[a-f0-9]{64})$/.test(deployedImage);

  if (wrongService) {
    return (
      <section className="log-card sv-op-card">
        <ErrorNotice error={new Error("This operation belongs to another service.")} />
      </section>
    );
  }

  return (
    <section className="log-card sv-op-card">
      <div className="log-heading">
        <div className="sv-op-head-left">
          <span className="sv-op-head-icon" aria-hidden="true">
            <Terminal size={14} />
          </span>
          <span className="sv-op-head-title">
            {detail.data
              ? `${detail.data.action.type[0]?.toUpperCase()}${detail.data.action.type.slice(1)} output`
              : "Operation output"}
          </span>
          {detail.data ? (
            <Badge status={detail.data.action.status} />
          ) : (
            <span className="log-id">Waiting for an operation</span>
          )}
          {actionId ? (
            <span className="sv-op-run-id" title={actionId}>
              {shortId(actionId)}
            </span>
          ) : null}
        </div>
        <div className="sv-op-head-right">
          {detail.data &&
          project.data?.canWrite &&
          pendingAction(detail.data.action) &&
          (detail.data.action.status === "queued" || detail.data.action.type === "deploy") ? (
            <button
              type="button"
              className="sv-op-head-btn"
              disabled={cancelDeploy.isPending}
              onClick={() => cancelDeploy.mutate()}
            >
              <Ban size={13} aria-hidden="true" />
              {cancelDeploy.isPending ? "Cancelling..." : "Cancel deployment"}
            </button>
          ) : null}
          {canRedeploy ? (
            <button
              type="button"
              className="sv-op-head-btn"
              disabled={busy || redeploy.isPending}
              onClick={() => {
                redeploy.reset();
                setConfirmRedeploy(true);
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Redeploy this version
            </button>
          ) : null}
          {service && detail.data?.action.type === "deploy" ? (
            <Link
              className="sv-op-head-btn"
              to="/services/$serviceId"
              params={{ serviceId: service.id }}
              search={{ tab: "logs" }}
              viewTransition={false}
            >
              Open service logs <ExternalLink size={12} aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      </div>

      <ErrorNotice error={cancelDeploy.error} />

      {failure ? (
        <div className="deploy-diagnosis">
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
        </div>
      ) : null}

      {detail.data ? (
        <div className="sv-op-summary-strip">
          <div className="operation-meta">
            <span className="sv-op-stat">
              Progress: <strong className="sv-op-stat-val">{deploymentProgress(detail.data.action, buildLog.data)}</strong>
            </span>
            {duration !== undefined ? (
              <span className="sv-op-stat">
                Duration: <strong className="sv-op-stat-val">{Math.floor(duration / 60)}m {duration % 60}s</strong>
              </span>
            ) : null}
            <span className="sv-op-stat" title={formatDateTimeLocalized(detail.data.action.createdAt, locale, true)}>
              Queued: <strong className="sv-op-stat-val">{formatDateTimeLocalized(detail.data.action.createdAt, locale, true)}</strong>
            </span>
            {started ? (
              <span className="sv-op-stat" title={formatDateTimeLocalized(started, locale, true)}>
                Started: <strong className="sv-op-stat-val">{formatDateTimeLocalized(started, locale, true)}</strong>
              </span>
            ) : null}
            {detail.data.action.finishedAt ? (
              <span className="sv-op-stat" title={formatDateTimeLocalized(detail.data.action.finishedAt, locale, true)}>
                Finished: <strong className="sv-op-stat-val">{formatDateTimeLocalized(detail.data.action.finishedAt, locale, true)}</strong>
              </span>
            ) : null}
            {sourceCommit ? (
              <span className="sv-op-stat">
                Commit: <code title={sourceCommit}>{sourceCommit.slice(0, 12)}</code>
              </span>
            ) : null}
            {deployedImage ? (
              <span className="sv-op-stat">
                Image: <code title={deployedImage}>{deployedImage}</code>
              </span>
            ) : null}
          </div>
          {service && detail.data.action.type === "deploy" ? (
            <div
              className="deploy-revision"
              title={
                service.deployedRevision === null
                  ? "No revision deployed yet"
                  : "Live service health is checked in Service Overview / Logs"
              }
            >
              <strong>Last deployed revision {service.deployedRevision ?? "-"}</strong>
            </div>
          ) : null}
        </div>
      ) : null}

      {detail.data ? (
        <div className="operation-tools">
          <label className="sv-op-search">
            <span className="sr-only">Search output</span>
            <Search size={13} className="sv-op-search-icon" aria-hidden="true" />
            <input
              type="search"
              placeholder="Filter operation & build output..."
              value={logSearch}
              onChange={(event) => setLogSearch(event.target.value)}
            />
            {logSearch ? (
              <button
                type="button"
                className="sv-op-search-clear"
                aria-label="Clear search"
                onClick={() => setLogSearch("")}
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </label>
          {logSearch.trim() ? (
            <span className="sv-op-match-pill">
              {filteredEvents.length} / {detail.data.events.length} events
            </span>
          ) : null}
          <div className="sv-op-tool-actions">
            <button
              type="button"
              className="sv-op-tool-btn"
              aria-pressed={followOutput}
              onClick={() => setFollowOutput((value) => !value)}
            >
              {followOutput ? <Pause size={12} aria-hidden="true" /> : <ArrowDownToLine size={12} aria-hidden="true" />}
              {followOutput ? "Pause auto-scroll" : "Resume auto-scroll"}
            </button>
            <button
              type="button"
              className="sv-op-tool-btn"
              onClick={() => {
                const events = detail.data!.events
                  .map((event) => `${event.createdAt} ${event.level.toUpperCase()} ${event.message}`)
                  .join("\n");
                const text =
                  buildLog.data?.available && buildLog.data.text
                    ? `${events}\n\nBuild output${buildLog.data.truncated ? " (recent output)" : ""}:\n${buildLog.data.text}`
                    : events;
                if (!navigator.clipboard) {
                  setCopyState("Unable to copy output");
                  return;
                }
                void navigator.clipboard.writeText(text).then(
                  () => {
                    setCopyState("Copied");
                    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
                    copyTimerRef.current = window.setTimeout(() => setCopyState(""), 2500);
                  },
                  () => setCopyState("Unable to copy output"),
                );
              }}
            >
              {copyState === "Copied" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              Copy all output
            </button>
            <span className="sv-op-copy-status" role="status">{copyState}</span>
          </div>
        </div>
      ) : null}

      <div
        className="log-body"
        ref={operationOutputRef}
        onScroll={(event) => pauseIfScrolledUp(event.currentTarget)}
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
            {filteredEvents.map((event) => (
              <div key={event.id} className={`log-line log-${event.level}`}>
                <time>
                  {new Date(event.createdAt).toLocaleTimeString(locale, {
                    hour12: false,
                  })}
                </time>
                <span>{highlightOpMessage(event.message, logSearch)}</span>
              </div>
            ))}
            {detail.data && detail.data.events.length > 0 && logSearch && !filteredEvents.length ? (
              <p className="log-placeholder">No output matches your search.</p>
            ) : null}
            {detail.data && !detail.data.events.length ? (
              <p className="log-placeholder">
                {pendingAction(detail.data.action) ? "Waiting for operation events..." : "No operation events were recorded."}
              </p>
            ) : null}
            {detail.data?.action.error ? (
              <div className="log-line log-error">
                <time>ERROR</time>
                <span>{detail.data.action.error}</span>
              </div>
            ) : null}
            {detail.data && pendingAction(detail.data.action) ? (
              <span className="log-cursor" />
            ) : null}
          </>
        )}
      </div>

      {detail.data?.action.type === "deploy" ? (
        <details
          className="build-log-details"
          onToggle={() => {
            if (followOutput && buildOutputRef.current) {
              buildOutputRef.current.scrollTop = buildOutputRef.current.scrollHeight;
            }
          }}
        >
          <summary>
            <span>Build output</span>
            {buildLog.data?.truncated ? (
              <span className="sv-build-log-meta">(recent output)</span>
            ) : buildLog.data?.available && rawBuildLines.length > 0 ? (
              <span className="sv-build-log-meta">{rawBuildLines.length} lines</span>
            ) : !buildLog.isPending && !buildLog.error && buildLog.data && !buildLog.data.available ? (
              <span className="sv-build-log-meta">unavailable</span>
            ) : null}
          </summary>
          {buildLog.isPending ? (
            <Spinner label="Loading build output" />
          ) : buildLog.error ? (
            <ErrorNotice error={buildLog.error} />
          ) : buildLog.data?.available ? (
            <pre ref={buildOutputRef} onScroll={(event) => pauseIfScrolledUp(event.currentTarget)}>
              <AnsiText
                text={
                  buildLog.data.text
                    ? buildLines || "No build output matches your search."
                    : "Waiting for build output..."
                }
              />
            </pre>
          ) : (
            <p>Build output is not available for this operation.</p>
          )}
        </details>
      ) : null}

      {confirmRedeploy ? (
        <FeatureModal
          title="Redeploy this version?"
          description="The selected image and its saved application configuration will be deployed."
          onClose={() => setConfirmRedeploy(false)}
          dismissible={!redeploy.isPending}
        >
          <p>This does not restore database contents, reverse migrations, or undo external changes. The image must still be available.</p>
          <ErrorNotice error={redeploy.error} />
          <div className="historical-deploy-actions">
            <button type="button" className="button" disabled={redeploy.isPending} onClick={() => setConfirmRedeploy(false)}>
              Cancel
            </button>
            <button type="button" className="button button-primary" disabled={redeploy.isPending} onClick={() => redeploy.mutate()}>
              {redeploy.isPending ? "Queuing..." : "Redeploy version"}
            </button>
          </div>
        </FeatureModal>
      ) : null}
    </section>
  );
}
