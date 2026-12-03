import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  Globe2,
  HardDrive,
  KeyRound,
  Layers3,
  ShieldCheck,
} from "lucide-react";
import type {
  Action,
  DomainConfig,
  RuntimeStatus,
  Service,
  ServiceMetrics,
  ServiceSecurityResponse,
} from "../shared/types.js";
import { applicationUrl } from "./application-url.js";
import { DatabaseAdminTools } from "./DatabaseAdminTools.js";
import { DatabaseConnection } from "./ServiceFeatures.js";
import "./ServiceOverviewPanel.css";

export interface ServiceOverviewPanelProps {
  service: Service;
  runtime: RuntimeStatus | undefined;
  liveMetrics: ServiceMetrics | undefined;
  actions: Action[];
  security: ServiceSecurityResponse | undefined;
  deployedDomains?: DomainConfig[];
  changed: boolean;
  admin: boolean;
  canWrite: boolean;
}

function serviceKindLabel(kind: Service["kind"]): string {
  switch (kind ?? "app") {
    case "postgres":
      return "PostgreSQL";
    case "redis":
      return "Redis";
    case "mariadb":
      return "MariaDB";
    case "mysql":
      return "MySQL";
    case "mongodb":
      return "MongoDB";
    default:
      return "Application";
  }
}

function actionStatusDisplay(status: Action["status"]): {
  label: string;
  toneClass: string;
} {
  switch (status) {
    case "succeeded":
      return { label: "Succeeded", toneClass: "" };
    case "failed":
      return { label: "Failed", toneClass: "is-danger" };
    case "running":
      return { label: "Running", toneClass: "is-warn" };
    case "queued":
      return { label: "Queued", toneClass: "is-warn" };
    case "cancelled":
      return { label: "Cancelled", toneClass: "" };
  }
}

function formatRelativeTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

function securitySummary(security: ServiceSecurityResponse | undefined): {
  value: string;
  meta: string;
  toneClass: string;
} {
  if (security?.activeScan) {
    return { value: "Scanning…", meta: "In progress", toneClass: "" };
  }
  const latest = security?.latestScan;
  if (!latest) {
    return { value: "Not scanned", meta: "Open security scan", toneClass: "" };
  }
  const eolSuffix = latest.osEosl ? " · EOL OS" : "";
  if (latest.criticalCount > 0) {
    const secondary =
      latest.highCount > 0 ? `${latest.highCount} high` : `${latest.fixableCount} fixable`;
    return {
      value: `${latest.criticalCount} critical`,
      meta: `${secondary}${eolSuffix}`,
      toneClass: "is-danger",
    };
  }
  if (latest.highCount > 0) {
    return {
      value: `${latest.highCount} high`,
      meta: `${latest.fixableCount} fixable${eolSuffix}`,
      toneClass: "is-warn",
    };
  }
  if (latest.osEosl) {
    return {
      value: "EOL base OS",
      meta: `${latest.totalCount} ${latest.totalCount === 1 ? "finding" : "findings"}`,
      toneClass: "is-warn",
    };
  }
  if (latest.totalCount === 0) {
    return { value: "Clean", meta: "0 findings", toneClass: "is-ok" };
  }
  return {
    value: `${latest.totalCount} ${latest.totalCount === 1 ? "finding" : "findings"}`,
    meta: "Medium / low",
    toneClass: "",
  };
}

function resourcesSummary(service: Service): { value: string; meta: string } {
  if (service.resources) {
    const cpuLabel =
      service.resources.cpu !== undefined ? `${service.resources.cpu} vCPU` : "Unlimited CPU";
    const memLabel =
      service.resources.memoryMb !== undefined
        ? `${service.resources.memoryMb} MiB`
        : "Unlimited RAM";
    return { value: `${cpuLabel} · ${memLabel}`, meta: "Custom limits" };
  }
  const defaultMem = service.kind === "mysql" || service.kind === "mongodb" ? 512 : 256;
  return { value: `1 vCPU · ${defaultMem} MiB`, meta: "Default limits" };
}

export function ServiceOverviewPanel({
  service,
  runtime,
  liveMetrics,
  actions,
  security,
  deployedDomains,
  changed,
  admin,
  canWrite,
}: ServiceOverviewPanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyText = async (key: string, value: string, label: string) => {
    if (!navigator.clipboard?.writeText) {
      setCopyAnnouncement(`Copy unavailable for ${label}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setCopyAnnouncement(`${label} copied to clipboard`);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setCopyAnnouncement(`Failed to copy ${label}`);
    }
  };

  const database = !!service.kind && service.kind !== "app";
  const ingressPort = runtime?.ingressPort ?? 18080;

  const rawDomains =
    service.domains ??
    (service.hostname
      ? [{ hostname: service.hostname, port: service.port ?? 80, primary: true }]
      : []);
  const configuredDomains = [...rawDomains]
    .filter((d) => typeof d.hostname === "string" && d.hostname.trim() !== "")
    .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
  const visibleDomains = configuredDomains.slice(0, 4);
  const extraDomainsCount = Math.max(0, configuredDomains.length - visibleDomains.length);

  const hasValidPort = typeof service.port === "number" && Number.isFinite(service.port) && service.port > 0;
  const internalAddress = hasValidPort ? `${service.name}:${service.port}` : service.name;
  const containerPorts = Array.from(
    new Set(
      [service.port, ...configuredDomains.map((d) => d.port)].filter(
        (port): port is number => typeof port === "number" && Number.isFinite(port) && port > 0,
      ),
    ),
  );
  const httpsEnabled = Boolean(runtime?.httpsConfigured || configuredDomains.some((d) => d.https));

  const latestAction = actions.find((a) => a.type === "deploy") ?? actions[0];
  const latestStatus = latestAction ? actionStatusDisplay(latestAction.status) : null;
  const latestRelTime = latestAction
    ? formatRelativeTime(latestAction.finishedAt ?? latestAction.createdAt)
    : "";

  const replicasText =
    service.state === "running" && liveMetrics?.containers !== undefined
      ? `${liveMetrics.containers} / ${service.replicas} running`
      : String(service.replicas);
  const restartLabel =
    service.restartPolicy === "on-failure"
      ? "on-failure"
      : service.restartPolicy === "none"
        ? "never"
        : "always";

  const envVars = service.environment ?? [];
  const secretCount = envVars.filter((entry) => entry.secret || entry.secretRef).length;
  const envValue =
    envVars.length === 0
      ? "None"
      : envVars.length === 1
        ? "1 variable"
        : `${envVars.length} variables`;
  const envMeta = secretCount > 0 ? `${secretCount} encrypted` : "No secrets";

  const mounts = service.mounts ?? [];
  const storageValue =
    mounts.length === 0
      ? "Ephemeral"
      : mounts.length === 1
        ? "1 mount"
        : `${mounts.length} mounts`;
  const storageMeta =
    mounts.length === 0
      ? "No persistent mounts"
      : mounts.length === 1
        ? mounts[0]!.target
        : `${mounts[0]!.target} +${mounts.length - 1}`;

  const resources = resourcesSummary(service);
  const sec = securitySummary(security);
  const healthcheckCmd = service.healthcheck?.command?.length
    ? service.healthcheck.command.join(" ")
    : null;

  return (
    <div className="sv-overview-stack">
      <span className="sv-sr-only" role="status" aria-live="polite">
        {copyAnnouncement}
      </span>

      <div className="sv-overview-main-grid">
        {database ? (
          <DatabaseConnection service={service} admin={admin} canWrite={canWrite} />
        ) : (
          <article className="surface details-card sv-overview-card">
            <div className="sv-overview-card-header">
              <div className="card-heading">
                <Globe2 size={18} aria-hidden="true" />
                <h2>Domains &amp; ports</h2>
              </div>
              <Link
                to="/services/$serviceId"
                params={{ serviceId: service.id }}
                search={{ tab: "domains" }}
                className="sv-overview-card-link"
              >
                Manage <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            </div>

            {visibleDomains.length > 0 ? (
              <div className="sv-overview-domain-list">
                {visibleDomains.map((domain, idx) => {
                  const url = applicationUrl(domain, ingressPort);
                  const isLive =
                    service.deployedRevision === null
                      ? false
                      : changed && deployedDomains
                        ? deployedDomains.some(
                            (d) =>
                              d.hostname === domain.hostname &&
                              (d.pathPrefix ?? "/") === (domain.pathPrefix ?? "/"),
                          )
                        : true;
                  const displayHost = `${domain.hostname}${
                    domain.pathPrefix && domain.pathPrefix !== "/" ? domain.pathPrefix : ""
                  }`;
                  const copyKey = `domain-${idx}`;
                  const hasAuth = Boolean(
                    domain.basicAuth?.users.length || domain.digestAuth?.users.length,
                  );

                  return (
                    <div
                      className="sv-overview-domain-row"
                      key={`${domain.hostname}:${domain.pathPrefix ?? "/"}:${idx}`}
                    >
                      <div className="sv-overview-domain-main">
                        {isLive && url ? (
                          <a
                            className="sv-overview-domain-url mono"
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            title={url}
                          >
                            {displayHost}
                          </a>
                        ) : (
                          <span
                            className="sv-overview-domain-url is-muted mono"
                            title={displayHost}
                          >
                            {displayHost}
                          </span>
                        )}
                        <div className="sv-overview-badges">
                          {domain.primary ? (
                            <span className="sv-overview-badge is-primary">Primary</span>
                          ) : null}
                          {domain.https ? (
                            <span className="sv-overview-badge is-https">HTTPS</span>
                          ) : (
                            <span className="sv-overview-badge mono">HTTP :{ingressPort}</span>
                          )}
                          {typeof domain.port === "number" &&
                          Number.isFinite(domain.port) &&
                          domain.port > 0 ? (
                            <span className="sv-overview-badge mono">:{domain.port}</span>
                          ) : null}
                          {!isLive ? (
                            <span className="sv-overview-badge is-warn">Pending deploy</span>
                          ) : null}
                          {hasAuth ? <span className="sv-overview-badge">Auth</span> : null}
                          {domain.ipAllowList?.length ? (
                            <span className="sv-overview-badge">IP filter</span>
                          ) : null}
                          {domain.redirectTarget ? (
                            <span className="sv-overview-badge">Redirect</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="sv-overview-row-actions">
                        <button
                          type="button"
                          className="sv-copy-icon-btn"
                          aria-label={`Copy ${url ?? displayHost}`}
                          title="Copy URL"
                          onClick={() => void copyText(copyKey, url ?? displayHost, displayHost)}
                        >
                          {copiedKey === copyKey ? (
                            <Check size={13} aria-hidden="true" />
                          ) : (
                            <Copy size={13} aria-hidden="true" />
                          )}
                        </button>
                        {isLive && url ? (
                          <a
                            className="sv-copy-icon-btn"
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open ${displayHost}`}
                            title="Open in new tab"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {extraDomainsCount > 0 ? (
                  <Link
                    to="/services/$serviceId"
                    params={{ serviceId: service.id }}
                    search={{ tab: "domains" }}
                    className="sv-overview-more-link"
                  >
                    +{extraDomainsCount} more {extraDomainsCount === 1 ? "domain" : "domains"}
                  </Link>
                ) : null}
              </div>
            ) : (
              <div className="sv-overview-empty-route">
                <div>
                  <strong>Private service</strong>
                  <span>No public domains</span>
                </div>
                {canWrite ? (
                  <Link
                    to="/services/$serviceId"
                    params={{ serviceId: service.id }}
                    search={{ tab: "domains" }}
                    className="button button-small"
                  >
                    Add domain
                  </Link>
                ) : null}
              </div>
            )}

            <div className="detail-row">
              <span>Internal address</span>
              <span className="sv-overview-value-with-copy">
                <strong className="mono sv-overview-trunc-mono" title={internalAddress}>
                  {internalAddress}
                </strong>
                <button
                  type="button"
                  className="sv-copy-icon-btn"
                  aria-label={`Copy internal address ${internalAddress}`}
                  title="Copy internal address"
                  onClick={() =>
                    void copyText("internal-address", internalAddress, "Internal address")
                  }
                >
                  {copiedKey === "internal-address" ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                </button>
              </span>
            </div>

            <div className="detail-row">
              <span>Container port</span>
              <strong className="mono">
                {containerPorts.length ? containerPorts.join(", ") : "—"}
              </strong>
            </div>

            <div className="detail-row">
              <span>Published ports</span>
              {service.ports?.length ? (
                <div className="sv-overview-badges">
                  {service.ports.map((port, idx) => (
                    <span
                      className="sv-overview-badge mono"
                      key={`${port.publishedPort}:${port.targetPort}:${port.protocol ?? "tcp"}:${idx}`}
                    >
                      {port.publishedPort} → {port.targetPort}/{port.protocol ?? "tcp"}
                    </span>
                  ))}
                </div>
              ) : (
                <strong>Ingress only</strong>
              )}
            </div>

            <div className="detail-row">
              <span>Ingress</span>
              <strong className="mono">
                {httpsEnabled ? `HTTPS :443 · HTTP :${ingressPort}` : `HTTP :${ingressPort}`}
              </strong>
            </div>
          </article>
        )}

        <article className="surface details-card sv-overview-card">
          <div className="sv-overview-card-header">
            <div className="card-heading">
              <Layers3 size={18} aria-hidden="true" />
              <h2>General info</h2>
            </div>
            <Link
              to="/services/$serviceId"
              params={{ serviceId: service.id }}
              search={{ tab: "source" }}
              className="sv-overview-card-link"
            >
              Source <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          </div>

          <div className="detail-row">
            <span>Type</span>
            <strong>{serviceKindLabel(service.kind)}</strong>
          </div>

          <div className="detail-row">
            <span>Source</span>
            {service.source?.type === "git" ? (
              <span className="sv-overview-source-cell">
                <strong
                  className="sv-overview-trunc-mono mono"
                  title={service.source.repository}
                >
                  {service.source.repository}
                </strong>
                <span className="sv-overview-badge mono">{service.source.branch}</span>
                {service.source.builder && service.source.builder !== "dockerfile" ? (
                  <span className="sv-overview-badge">{service.source.builder}</span>
                ) : null}
              </span>
            ) : service.source?.type === "dockerfile" ? (
              <strong>Inline Dockerfile</strong>
            ) : service.source?.type === "upload" ? (
              <strong
                className="sv-overview-trunc-mono"
                title={service.source.filename ?? service.source.uploadId}
              >
                Archive · {service.source.filename ?? service.source.uploadId}
              </strong>
            ) : (
              <span className="sv-overview-value-with-copy">
                <strong className="mono sv-overview-trunc-mono" title={service.image}>
                  {service.image}
                </strong>
                <button
                  type="button"
                  className="sv-copy-icon-btn"
                  aria-label={`Copy image ${service.image}`}
                  title="Copy image"
                  onClick={() => void copyText("image", service.image, "Image")}
                >
                  {copiedKey === "image" ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                </button>
              </span>
            )}
          </div>

          <div className="detail-row">
            <span>Replicas &amp; restart</span>
            <span className="sv-overview-inline-group">
              <strong className="mono">{replicasText}</strong>
              <span className="sv-overview-badge">restart: {restartLabel}</span>
            </span>
          </div>

          <div className="detail-row">
            <span>Revision</span>
            {service.deployedRevision === null ? (
              <span className="sv-overview-inline-group">
                <strong className="mono">Saved v{service.revision}</strong>
                <span className="sv-overview-badge is-warn">Not deployed</span>
              </span>
            ) : changed ? (
              <span className="sv-overview-inline-group">
                <strong className="mono">v{service.deployedRevision}</strong>
                <span className="sv-overview-badge is-warn mono">Saved v{service.revision}</span>
              </span>
            ) : (
              <strong className="mono">v{service.deployedRevision}</strong>
            )}
          </div>

          <div className="detail-row">
            <span>Last deployment</span>
            {latestAction && latestStatus ? (
              <Link
                to="/services/$serviceId"
                params={{ serviceId: service.id }}
                search={{ tab: "deployments", action: latestAction.id }}
                className={`sv-overview-inline-link ${latestStatus.toneClass}`.trim()}
                title={latestAction.finishedAt ?? latestAction.createdAt}
              >
                <span>{latestStatus.label}</span>
                {latestRelTime ? (
                  <span className="sv-overview-reltime">{latestRelTime}</span>
                ) : null}
                <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            ) : (
              <strong className="is-muted">Not deployed yet</strong>
            )}
          </div>

          {service.sourceCommit ? (
            <div className="detail-row">
              <span>Built commit</span>
              <span className="sv-overview-value-with-copy">
                <strong className="mono" title={service.sourceCommit}>
                  {service.sourceCommit.slice(0, 12)}
                </strong>
                <button
                  type="button"
                  className="sv-copy-icon-btn"
                  aria-label="Copy commit SHA"
                  title="Copy commit SHA"
                  onClick={() =>
                    void copyText("commit", service.sourceCommit!, "Commit SHA")
                  }
                >
                  {copiedKey === "commit" ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                </button>
              </span>
            </div>
          ) : null}

          {service.imageDigest ? (
            <div className="detail-row">
              <span>Image digest</span>
              <span className="sv-overview-value-with-copy">
                <strong
                  className="mono sv-overview-trunc-mono"
                  title={service.imageDigest}
                >
                  {service.imageDigest}
                </strong>
                <button
                  type="button"
                  className="sv-copy-icon-btn"
                  aria-label="Copy image digest"
                  title="Copy image digest"
                  onClick={() =>
                    void copyText("digest", service.imageDigest!, "Image digest")
                  }
                >
                  {copiedKey === "digest" ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                </button>
              </span>
            </div>
          ) : null}

          {healthcheckCmd ? (
            <div className="detail-row">
              <span>Healthcheck</span>
              <span className="sv-overview-source-cell">
                <strong className="mono sv-overview-trunc-mono" title={healthcheckCmd}>
                  {healthcheckCmd}
                </strong>
                <span className="sv-overview-badge mono">
                  {service.healthcheck?.intervalSeconds ?? 30}s
                </span>
              </span>
            </div>
          ) : null}

          {service.notes?.trim() ? (
            <div className="sv-overview-notes">
              <span className="sv-overview-notes-label">Notes</span>
              <p>{service.notes.trim()}</p>
            </div>
          ) : null}
        </article>
      </div>

      {database && canWrite ? (
        <div className="sv-overview-db-tools">
          <DatabaseAdminTools service={service} canWrite={canWrite} />
        </div>
      ) : null}

      <div className="sv-overview-quick-grid">
        <Link
          to="/services/$serviceId"
          params={{ serviceId: service.id }}
          search={{ tab: "environment" }}
          className="sv-overview-tile-link"
        >
          <article className="sv-overview-tile">
            <div className="sv-overview-tile-top">
              <span className="sv-overview-tile-label">
                <KeyRound size={15} aria-hidden="true" />
                <span>Environment</span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </div>
            <strong className="sv-overview-tile-value">{envValue}</strong>
            <span className="sv-overview-tile-meta">{envMeta}</span>
          </article>
        </Link>

        <Link
          to="/services/$serviceId"
          params={{ serviceId: service.id }}
          search={{ tab: "storage" }}
          className="sv-overview-tile-link"
        >
          <article className="sv-overview-tile">
            <div className="sv-overview-tile-top">
              <span className="sv-overview-tile-label">
                <HardDrive size={15} aria-hidden="true" />
                <span>Storage</span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </div>
            <strong className="sv-overview-tile-value">{storageValue}</strong>
            <span className="sv-overview-tile-meta" title={mounts[0]?.target}>
              {storageMeta}
            </span>
          </article>
        </Link>

        <Link
          to="/services/$serviceId"
          params={{ serviceId: service.id }}
          search={{ tab: "resources" }}
          className="sv-overview-tile-link"
        >
          <article className="sv-overview-tile">
            <div className="sv-overview-tile-top">
              <span className="sv-overview-tile-label">
                <Cpu size={15} aria-hidden="true" />
                <span>Resources</span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </div>
            <strong className="sv-overview-tile-value">{resources.value}</strong>
            <span className="sv-overview-tile-meta">{resources.meta}</span>
          </article>
        </Link>

        <Link
          to="/services/$serviceId"
          params={{ serviceId: service.id }}
          search={{ tab: "security" }}
          className="sv-overview-tile-link"
        >
          <article className={`sv-overview-tile ${sec.toneClass}`.trim()}>
            <div className="sv-overview-tile-top">
              <span className="sv-overview-tile-label">
                <ShieldCheck size={15} aria-hidden="true" />
                <span>Security</span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </div>
            <strong className="sv-overview-tile-value">{sec.value}</strong>
            <span className="sv-overview-tile-meta">{sec.meta}</span>
          </article>
        </Link>
      </div>
    </div>
  );
}
