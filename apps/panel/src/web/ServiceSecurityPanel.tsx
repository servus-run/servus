import "./security.css";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  VULNERABILITY_SEVERITIES,
  buildFindingAdvisoryUrl,
  type CandidateTagScanResult,
  type GroupedSecurityAdvisory,
  type ImageTagsResult,
  type SecurityAdvisoriesPageResponse,
  type SecurityAdvisorySortField,
  type SecuritySortDirection,
  type ServiceSecurityResponse,
  type VulnerabilitySeverity,
} from "../shared/security.js";
import type { Service } from "../shared/types.js";
import { api, apiDownload, errorMessage } from "./api.js";
import { FeatureModal } from "./feature-ui.js";
import { SideDrawer } from "./SideDrawer.js";
import { useI18n } from "./i18n.js";
import { Skeleton } from "./Skeleton.js";
import { useWindowVirtualRows } from "./useWindowVirtualRows.js";

const PAGE_LIMIT = 50;
const DESKTOP_ROW_HEIGHT = 54;
const MOBILE_ROW_HEIGHT = 168;
const MOBILE_BREAKPOINT = 700;
const OVERSCAN = 10;

const SEVERITY_LABELS: Record<VulnerabilitySeverity, string> = {
  CRITICAL: "Critical",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  UNKNOWN: "Unknown",
};

const SEVERITY_SHORT: Record<VulnerabilitySeverity, string> = {
  CRITICAL: "CRIT",
  HIGH: "HIGH",
  MEDIUM: "MED",
  LOW: "LOW",
  UNKNOWN: "UNK",
};

function relativeTimeCompact(date: string | null | undefined): string {
  if (!date) return "never";
  const ms = Date.parse(date);
  if (!Number.isFinite(ms)) return "never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 15) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatNumber(value: number, locale = "en"): string {
  return new Intl.NumberFormat(locale).format(value);
}

function formatOsLabel(family: string | null, name: string | null): string | null {
  if (!family && !name) return null;
  const label = family ? family.charAt(0).toUpperCase() + family.slice(1) : "";
  return [label, name].filter(Boolean).join(" ");
}

function cvssBand(score: number | null): string {
  if (score === null) return "is-none";
  if (score >= 9.0) return "is-critical";
  if (score >= 7.0) return "is-high";
  if (score >= 4.0) return "is-medium";
  return "is-low";
}

function supportsNativeSwitch(): boolean {
  return typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;
}

function defaultSortDirForField(field: SecurityAdvisorySortField): SecuritySortDirection {
  return field === "severity" || field === "cvss" || field === "cves" ? "desc" : "asc";
}

export function ServiceSecurityPanel({
  service,
  canWrite = false,
  initialSeverity,
  initialFixableOnly = false,
  initialQuery = "",
  initialSortBy = "severity",
  initialSortDir = "desc",
  onSecuritySearchChange,
}: {
  service: Service;
  canWrite?: boolean;
  initialSeverity?: VulnerabilitySeverity;
  initialFixableOnly?: boolean;
  initialQuery?: string;
  initialSortBy?: SecurityAdvisorySortField;
  initialSortDir?: SecuritySortDirection;
  onSecuritySearchChange?: (patch: {
    sev?: VulnerabilitySeverity;
    fixable?: boolean;
    q?: string;
    sort?: SecurityAdvisorySortField;
    dir?: SecuritySortDirection;
  }) => void;
}) {
  const client = useQueryClient();
  const { locale } = useI18n();
  const formatNum = (value: number) => formatNumber(value, locale);
  const tableCaptionId = useId();
  const nativeSwitch = useMemo(() => supportsNativeSwitch(), []);

  const [severityFilter, setSeverityFilter] = useState<VulnerabilitySeverity | null>(initialSeverity ?? null);
  const [fixableOnly, setFixableOnly] = useState(Boolean(initialFixableOnly));
  const [search, setSearch] = useState(initialQuery);
  const [debouncedSearch, setDebouncedSearch] = useState(initialQuery);
  const [sortBy, setSortBy] = useState<SecurityAdvisorySortField>(initialSortBy);
  const [sortDir, setSortDir] = useState<SecuritySortDirection>(initialSortDir);
  const [sortAnnouncement, setSortAnnouncement] = useState("");
  const [selectedAdvisory, setSelectedAdvisory] = useState<GroupedSecurityAdvisory | null>(null);
  const [copiedDetails, setCopiedDetails] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const onSearchChangeRef = useRef(onSecuritySearchChange);
  onSearchChangeRef.current = onSecuritySearchChange;
  const [exportError, setExportError] = useState<string | null>(null);
  const [tagResults, setTagResults] = useState<ImageTagsResult | null>(null);
  const [scannedTags, setScannedTags] = useState<Record<string, CandidateTagScanResult>>({});
  const [scanningTag, setScanningTag] = useState<string | null>(null);
  const [confirmSwitchTag, setConfirmSwitchTag] = useState<{ tag: string; image: string } | null>(null);
  const [tagError, setTagError] = useState<string | null>(null);
  const [switchSuccess, setSwitchSuccess] = useState<string | null>(null);
  const isImageService = !service.source || service.source.type === "image";
  const isDeployedDatabase = Boolean(service.kind && service.kind !== "app" && service.deployedRevision !== null);
  const isPg17Database = service.kind === "postgres" && service.image.startsWith("postgres:17");

  useEffect(() => {
    setSeverityFilter(initialSeverity ?? null);
  }, [initialSeverity]);

  useEffect(() => {
    setFixableOnly(Boolean(initialFixableOnly));
  }, [initialFixableOnly]);

  useEffect(() => {
    setSearch(initialQuery);
    setDebouncedSearch(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setSortBy(initialSortBy);
    setSortDir(initialSortDir);
  }, [initialSortBy, initialSortDir]);

  useEffect(() => {
    setCopiedDetails(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [selectedAdvisory?.id]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedSearch(search);
      const trimmed = search.trim();
      if (trimmed !== initialQuery.trim()) {
        onSearchChangeRef.current?.({ q: trimmed || undefined });
      }
    }, 180);
    return () => window.clearTimeout(id);
  }, [search, initialQuery]);

  const updateSeverityFilter = (next: VulnerabilitySeverity | null) => {
    setSeverityFilter(next);
    onSecuritySearchChange?.({ sev: next ?? undefined });
  };

  const updateFixableOnly = (next: boolean) => {
    setFixableOnly(next);
    onSecuritySearchChange?.({ fixable: next ? true : undefined });
  };

  const handleSort = (field: SecurityAdvisorySortField, label: string) => {
    const nextDir: SecuritySortDirection =
      sortBy === field ? (sortDir === "asc" ? "desc" : "asc") : defaultSortDirForField(field);
    setSortBy(field);
    setSortDir(nextDir);
    setSortAnnouncement(`Sorted by ${label}, ${nextDir === "asc" ? "ascending" : "descending"}`);
    if (field === "severity" && nextDir === "desc") {
      onSecuritySearchChange?.({ sort: undefined, dir: undefined });
    } else {
      onSecuritySearchChange?.({ sort: field, dir: nextDir });
    }
  };

  const summaryQuery = useQuery({
    queryKey: ["service-security", service.id],
    queryFn: () => api<ServiceSecurityResponse>(`/services/${service.id}/security`),
    refetchInterval: (q) => (q.state.data?.activeScan ? 1800 : false),
  });

  const latestScanId = summaryQuery.data?.latestScan?.id ?? null;
  const activeScanStatus = summaryQuery.data?.activeScan?.status ?? null;
  const wasActiveRef = useRef(false);
  const previousScanIdRef = useRef<string | null>(null);
  useEffect(() => {
    const isNowActive = Boolean(activeScanStatus);
    const finishedTransition = wasActiveRef.current && !isNowActive;
    const scanChanged = Boolean(latestScanId && previousScanIdRef.current && previousScanIdRef.current !== latestScanId);
    if (finishedTransition || scanChanged) {
      void client.invalidateQueries({ queryKey: ["service-security-findings", service.id] });
      void client.invalidateQueries({ queryKey: ["security-overview"] });
    }
    wasActiveRef.current = isNowActive;
    previousScanIdRef.current = latestScanId;
  }, [activeScanStatus, latestScanId, client, service.id]);

  const effectiveQuery = debouncedSearch.trim() || undefined;

  const findingsQuery = useInfiniteQuery({
    queryKey: [
      "service-security-findings",
      service.id,
      latestScanId ?? "none",
      severityFilter ?? "",
      fixableOnly ? "1" : "0",
      effectiveQuery ?? "",
      sortBy,
      sortDir,
    ],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      params.set("limit", String(PAGE_LIMIT));
      if (severityFilter) params.set("severity", severityFilter);
      if (fixableOnly) params.set("fixableOnly", "1");
      if (effectiveQuery) params.set("q", effectiveQuery);
      params.set("sortBy", sortBy);
      params.set("sortDir", sortDir);
      if (pageParam) params.set("cursor", pageParam);
      return api<SecurityAdvisoriesPageResponse>(`/services/${service.id}/security/advisories?${params.toString()}`);
    },
    enabled: Boolean(latestScanId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

  const triggerScan = useMutation({
    mutationFn: () => api(`/services/${service.id}/security/scan`, { method: "POST", body: {} }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["service-security", service.id] });
      void client.invalidateQueries({ queryKey: ["security-overview"] });
    },
  });

  const exportCsv = useMutation({
    mutationFn: async () => {
      setExportError(null);
      const params = new URLSearchParams();
      if (severityFilter) params.set("severity", severityFilter);
      if (fixableOnly) params.set("fixableOnly", "1");
      if (effectiveQuery) params.set("q", effectiveQuery);
      const qs = params.toString();
      const { blob, headers } = await apiDownload(
        `/services/${service.id}/security/export.csv${qs ? `?${qs}` : ""}`,
        { method: "GET" },
      );
      const disposition = headers.get("content-disposition") || "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] || `servus-cve-${service.name}.csv`;
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    },
    onError: (err) => setExportError(errorMessage(err)),
  });

  const checkNewerTags = useMutation({
    mutationFn: () => api<ImageTagsResult>(`/services/${service.id}/security/image-tags`),
    onMutate: () => {
      setTagError(null);
      setSwitchSuccess(null);
    },
    onSuccess: (res) => {
      setTagResults(res);
    },
    onError: (err) => setTagError(errorMessage(err)),
  });

  const scanCandidateTag = useMutation({
    mutationFn: (tag: string) =>
      api<CandidateTagScanResult>(`/services/${service.id}/security/scan-tag`, {
        method: "POST",
        body: { tag },
      }),
    onMutate: (tag) => {
      setTagError(null);
      setScanningTag(tag);
    },
    onSuccess: (res) => {
      setScannedTags((prev) => ({ ...prev, [res.tag]: res }));
    },
    onError: (err) => setTagError(errorMessage(err)),
    onSettled: () => setScanningTag(null),
  });

  const switchImageTag = useMutation({
    mutationFn: (tag: string) =>
      api(`/services/${service.id}/security/switch-tag`, {
        method: "POST",
        body: { tag },
      }),
    onMutate: () => {
      setTagError(null);
      setSwitchSuccess(null);
    },
    onSuccess: (_data, tag) => {
      setConfirmSwitchTag(null);
      setTagResults(null);
      setScannedTags({});
      setSwitchSuccess(`Switched image tag to ${tag} and queued deployment.`);
      void client.invalidateQueries({ queryKey: ["service", service.id] });
      void client.invalidateQueries({ queryKey: ["service-actions", service.id] });
      void client.invalidateQueries({ queryKey: ["service-security", service.id] });
      void client.invalidateQueries({ queryKey: ["security-overview"] });
    },
    onError: (err) => setTagError(errorMessage(err)),
  });

  const items = useMemo<GroupedSecurityAdvisory[]>(() => {
    const seen = new Set<string>();
    const flat: GroupedSecurityAdvisory[] = [];
    for (const page of findingsQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        flat.push(item);
      }
    }
    return flat;
  }, [findingsQuery.data]);

  const {
    setContainerEl,
    setBodyEl,
    setSentinelEl,
    rowHeight,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
  } = useWindowVirtualRows({
    itemCount: items.length,
    desktopRowHeight: DESKTOP_ROW_HEIGHT,
    mobileRowHeight: MOBILE_ROW_HEIGHT,
    mobileBreakpoint: MOBILE_BREAKPOINT,
    overscan: OVERSCAN,
    hasNextPage: Boolean(findingsQuery.hasNextPage),
    isFetchingNextPage: findingsQuery.isFetchingNextPage,
    isFetchNextPageError: findingsQuery.isFetchNextPageError,
    fetchNextPage: findingsQuery.fetchNextPage,
    resetKey: `${severityFilter ?? ""}|${fixableOnly ? "1" : "0"}|${effectiveQuery ?? ""}|${latestScanId ?? ""}`,
  });

  const visibleItems = items.slice(startIndex, endIndex);

  const data = summaryQuery.data;
  const scan = data?.latestScan ?? null;
  const activeScan = data?.activeScan ?? null;
  const isScanning = Boolean(activeScan) || triggerScan.isPending;
  const osLabel = scan ? formatOsLabel(scan.osFamily, scan.osName) : null;
  const firstAdvisoriesPage = findingsQuery.data?.pages[0];
  const totalAll = scan?.totalCount ?? 0;
  const groupedTotalAll = firstAdvisoriesPage?.totalAll ?? totalAll;
  const filteredTotal = firstAdvisoriesPage?.total ?? groupedTotalAll;
  const rawTotal = firstAdvisoriesPage?.rawTotal ?? totalAll;
  const fixableCount = scan?.fixableCount ?? 0;
  const fixablePct = totalAll > 0 ? Math.round((fixableCount / totalAll) * 100) : null;

  const severityCounts: Record<VulnerabilitySeverity, number> = {
    CRITICAL: scan?.criticalCount ?? 0,
    HIGH: scan?.highCount ?? 0,
    MEDIUM: scan?.mediumCount ?? 0,
    LOW: scan?.lowCount ?? 0,
    UNKNOWN: scan?.unknownCount ?? 0,
  };

  const verdict = !scan
    ? { label: "Unscanned", tone: "is-muted" }
    : scan.criticalCount > 0
      ? { label: "Critical exposure", tone: "is-critical" }
      : scan.highCount > 0 || scan.osEosl
        ? { label: scan.osEosl ? "Unsupported OS" : "High exposure", tone: "is-high" }
        : scan.totalCount > 0
          ? { label: "Moderate", tone: "is-medium" }
          : { label: "Clean image", tone: "is-clean" };

  if (summaryQuery.isPending) {
    return (
      <div className="sv-audit-stack">
        <Skeleton kind="table" label="Loading vulnerability audit" />
      </div>
    );
  }

  return (
    <div className="sv-audit-stack">
      {scan?.osEosl ? (
        <div className="sv-eosl-banner" role="alert">
          <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>
              {osLabel ? `${osLabel} has reached End of Service Life (EOSL).` : "Base operating system has reached End of Service Life (EOSL)."}
            </strong>{" "}
            <span>
              This base OS no longer receives upstream security updates. Upgrade to a newer supported image tag to restore security patching.
            </span>
          </div>
        </div>
      ) : null}

      {/* Asymmetric 2-Column Audit Hero */}
      <div className="sv-audit-hero">
        {/* Left Card: Image Audit & Severity Composition */}
        <section className="surface sv-audit-card sv-audit-overview-card" aria-labelledby="svc-audit-heading">
          <div className="sv-audit-card-head">
            <div className="sv-audit-title-row">
              <h2 id="svc-audit-heading">Image audit</h2>
              <span className={`sv-audit-verdict ${verdict.tone}`}>{verdict.label}</span>
              {data?.stale ? <span className="sv-sec-stale-dot">Image changed</span> : null}
            </div>
            {canWrite ? (
              <button
                type="button"
                className="button button-primary button-small sv-audit-scan-btn"
                disabled={isScanning}
                onClick={() => triggerScan.mutate()}
              >
                {isScanning ? (
                  <>
                    <LoaderCircle size={13} className="spin" aria-hidden="true" />
                    <span>{activeScan?.status === "queued" ? "Queued" : "Scanning"}</span>
                  </>
                ) : (
                  <>
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>Scan image</span>
                  </>
                )}
              </button>
            ) : null}
          </div>

          <div className="sv-audit-source-line">
            <span className={data?.builtFromSource ? "sv-audit-source-text" : "sv-audit-source-text mono"} title={scan?.imageRef ?? service.image}>
              {data?.builtFromSource ? "Built from source" : (scan?.imageRef ?? service.image)}
            </span>
            {osLabel ? (
              <span className="sv-sec-os-wrap">
                <span className="sv-svc-security-os-tag">{osLabel}</span>
                {scan?.osEosl ? (
                  <span className="sv-sec-eol-tag" title="Base OS reached End of Service Life">
                    <AlertTriangle size={10} aria-hidden="true" />
                    EOL
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>

          {/* Proportional 8px Severity Composition Bar */}
          <div className="sv-audit-comp-section">
            <div className="sv-audit-comp-meta">
              <strong className="sv-audit-total-num">{formatNum(totalAll)}</strong>
              <span className="sv-audit-total-label">
                {totalAll === 1 ? "finding detected" : "findings detected"}
                {groupedTotalAll > 0 && groupedTotalAll < totalAll ? ` · ${formatNum(groupedTotalAll)} grouped` : ""}
              </span>
              {activeScan ? (
                <span className="sv-audit-live-note" role="status">
                  {activeScan.status === "running" ? "Scanning live image…" : "Queued for scan…"}
                </span>
              ) : null}
            </div>
            <div className="sv-audit-comp-bar" aria-hidden="true">
              {totalAll > 0 ? (
                VULNERABILITY_SEVERITIES.map((sev) => {
                  const count = severityCounts[sev];
                  if (count === 0) return null;
                  const dimmed = severityFilter !== null && severityFilter !== sev;
                  return (
                    <span
                      key={sev}
                      className={`sv-audit-comp-seg is-${sev.toLowerCase()} ${dimmed ? "is-dimmed" : ""}`}
                      style={{ flex: count }}
                    />
                  );
                })
              ) : (
                <span className={`sv-audit-comp-seg ${scan ? "is-clean" : "is-empty"}`} style={{ flex: 1 }} />
              )}
            </div>
          </div>

          {/* Interactive Severity Filter Chips */}
          <div className="sv-audit-sev-chips" role="group" aria-label="Filter advisories by severity">
            <button
              type="button"
              className={`sv-audit-sev-chip ${severityFilter === null ? "is-active" : ""}`}
              aria-pressed={severityFilter === null}
              disabled={!scan}
              onClick={() => updateSeverityFilter(null)}
            >
              <span>All</span>
              <strong>{formatNum(totalAll)}</strong>
            </button>
            {VULNERABILITY_SEVERITIES.map((sev) => {
              const count = severityCounts[sev];
              const active = severityFilter === sev;
              return (
                <button
                  key={sev}
                  type="button"
                  className={`sv-audit-sev-chip is-${sev.toLowerCase()} ${active ? "is-active" : ""}`}
                  aria-pressed={active}
                  disabled={!scan || count === 0}
                  onClick={() => updateSeverityFilter(severityFilter === sev ? null : sev)}
                >
                  <span className={`sv-sev-dot is-${sev.toLowerCase()}`} aria-hidden="true" />
                  <span>{SEVERITY_LABELS[sev]}</span>
                  <strong>{formatNum(count)}</strong>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right Card: Remediation Readiness & Runtime Intel */}
        <section className="surface sv-audit-card sv-audit-remediation-card" aria-label="Remediation summary">
          <div className="sv-audit-card-head">
            <h2>Remediation</h2>
            <button
              type="button"
              className="button button-small sv-findings-export-btn"
              disabled={!scan || totalAll === 0 || exportCsv.isPending}
              onClick={() => exportCsv.mutate()}
            >
              {exportCsv.isPending ? (
                <LoaderCircle size={13} className="spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              <span>Export CSV</span>
            </button>
          </div>

          <div className="sv-audit-fix-meter">
            <div className="sv-audit-fix-head">
              <strong className="sv-audit-fix-pct">
                {fixablePct !== null ? `${fixablePct}%` : scan ? "100%" : "—"}
              </strong>
              <span className="sv-audit-fix-ratio">
                {scan ? (
                  totalAll > 0 ? (
                    <>
                      <strong>{formatNum(fixableCount)}</strong> of {formatNum(totalAll)} have a fix
                    </>
                  ) : (
                    "No patches needed"
                  )
                ) : (
                  "Not scanned"
                )}
              </span>
            </div>
            <progress
              className="sv-sec-progress is-fixable"
              value={totalAll > 0 ? fixableCount : scan ? 1 : 0}
              max={totalAll > 0 ? totalAll : 1}
              aria-label="Patchable vulnerabilities ratio"
            />
          </div>

          <dl className="sv-audit-meta-grid">
            <div>
              <dt>Scanned</dt>
              <dd title={scan?.finishedAt ? new Date(scan.finishedAt).toLocaleString() : undefined}>
                {scan?.finishedAt
                  ? `${relativeTimeCompact(scan.finishedAt)}${scan.scannedRunningImage ? " · Live" : ""}`
                  : "Never"}
              </dd>
            </div>
            <div>
              <dt>Scanner</dt>
              <dd>{scan?.scannerVersion ? `Trivy ${scan.scannerVersion}` : "Trivy"}</dd>
            </div>
          </dl>

          <label className="sv-switch-label sv-audit-fix-toggle">
            <input
              type="checkbox"
              role="switch"
              {...({ switch: "" } as Record<string, string>)}
              data-native-switch={nativeSwitch ? "true" : "false"}
              className="sv-switch-input"
              checked={fixableOnly}
              disabled={!scan || totalAll === 0}
              onChange={(event) => updateFixableOnly(event.target.checked)}
            />
            <span>Fix available only</span>
          </label>
        </section>
      </div>

      {triggerScan.isError ? (
        <div className="error-notice" role="alert">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>{errorMessage(triggerScan.error)}</span>
        </div>
      ) : null}

      {data?.lastFailedScan ? (
        <div className="error-notice" role="alert">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>
            Last scan failed ({relativeTimeCompact(data.lastFailedScan.finishedAt)}): {data.lastFailedScan.error}
          </span>
        </div>
      ) : null}

      {exportError ? (
        <div className="error-notice" role="alert">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{exportError}</span>
        </div>
      ) : null}

      {isImageService ? (
        <section className="sv-tag-updates-card" aria-labelledby="svc-tag-updates-heading">
          <div className="sv-audit-card-head" style={{ marginBottom: 0 }}>
            <div>
              <h2 id="svc-tag-updates-heading" style={{ fontSize: 15, margin: 0 }}>Image tag updates</h2>
              <p className="servus-help" style={{ margin: "4px 0 0" }}>
                Check the registry for newer compatible tags of <span className="mono">{service.image}</span>, scan them before upgrading, and switch in one click.
              </p>
            </div>
            <button
              type="button"
              className="button button-small"
              disabled={checkNewerTags.isPending}
              onClick={() => checkNewerTags.mutate()}
            >
              {checkNewerTags.isPending ? (
                <>
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  <span>Checking…</span>
                </>
              ) : (
                <>
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>Check newer tags</span>
                </>
              )}
            </button>
          </div>

          {tagError ? (
            <div className="error-notice" role="alert" style={{ margin: 0 }}>
              <ShieldAlert size={15} aria-hidden="true" />
              <span>{tagError}</span>
            </div>
          ) : null}

          {switchSuccess ? (
            <div className="sv-cron-preview" role="status">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>{switchSuccess}</span>
            </div>
          ) : null}

          {tagResults ? (
            tagResults.newerTags.length === 0 ? (
              <p className="servus-help" style={{ margin: 0 }}>
                No newer tags found for <span className="mono">{tagResults.repository}:{tagResults.currentTag}</span>.
              </p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {tagResults.newerTags.map((candidate) => {
                  const candidateScan = scannedTags[candidate.tag];
                  const isCandidateScanning = scanningTag === candidate.tag && scanCandidateTag.isPending;
                  const delta = candidateScan && scan ? candidateScan.totalCount - scan.totalCount : null;
                  return (
                    <div key={candidate.tag} className="sv-tag-row">
                      <div style={{ display: "grid", gap: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong className="mono">{candidate.image}</strong>
                          {candidateScan ? (
                            <>
                              <span className="servus-help mono">
                                {candidateScan.criticalCount} C · {candidateScan.highCount} H · {candidateScan.mediumCount + candidateScan.lowCount + candidateScan.unknownCount} M/L
                              </span>
                              {delta !== null ? (
                                <span className={`badge ${delta <= 0 ? "status-running" : "status-failed"}`}>
                                  {delta === 0 ? "0 delta" : delta < 0 ? `${delta} CVEs` : `+${delta} CVEs`}
                                </span>
                              ) : null}
                              {candidateScan.osEosl ? (
                                <span className="sv-sec-eol-tag" title="Candidate OS reached End of Service Life">EOL</span>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {canWrite ? (
                          <>
                            <button
                              type="button"
                              className="button button-small"
                              disabled={scanCandidateTag.isPending}
                              onClick={() => scanCandidateTag.mutate(candidate.tag)}
                            >
                              {isCandidateScanning ? (
                                <>
                                  <LoaderCircle size={12} className="spin" aria-hidden="true" />
                                  <span>Scanning…</span>
                                </>
                              ) : (
                                <span>{candidateScan ? "Rescan" : "Scan tag"}</span>
                              )}
                            </button>
                            {!isDeployedDatabase ? (
                              <button
                                type="button"
                                className="button button-primary button-small"
                                disabled={switchImageTag.isPending}
                                onClick={() => {
                                  switchImageTag.reset();
                                  setConfirmSwitchTag(candidate);
                                }}
                              >
                                Switch &amp; deploy
                              </button>
                            ) : isPg17Database ? (
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: service.id }}
                                search={{ tab: "overview" }}
                                hash="db-migration"
                                className="button button-small"
                              >
                                <span>Open DB migration</span>
                                <ArrowRight size={12} aria-hidden="true" />
                              </Link>
                            ) : (
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: service.id }}
                                search={{ tab: "backups" }}
                                className="button button-small"
                              >
                                <span>Open backups &amp; restore</span>
                                <ArrowRight size={12} aria-hidden="true" />
                              </Link>
                            )}
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {/* Bottom Card: 5-Column Advisory Findings Table with CVSS */}
      <section className="surface sv-svc-security-card sv-svc-findings-card" aria-labelledby="svc-findings-heading">
        <div className="sv-audit-findings-bar">
          <div className="sv-audit-findings-left">
            <h2 id="svc-findings-heading">Advisories</h2>
            <span className="sv-findings-summary-text">
              {scan ? (
                groupedTotalAll > 0 ? (
                  <>
                    <strong>{formatNum(filteredTotal)}</strong>
                    {filteredTotal !== groupedTotalAll ? ` of ${formatNum(groupedTotalAll)}` : ""}
                    {rawTotal > groupedTotalAll ? ` · ${formatNum(rawTotal)} findings` : ""}
                    {severityFilter ? ` · ${SEVERITY_LABELS[severityFilter]}` : ""}
                    {fixableOnly ? " · Patchable" : ""}
                  </>
                ) : (
                  <span className="sv-findings-clean-note">
                    <ShieldCheck size={14} aria-hidden="true" />
                    0 CVEs
                  </span>
                )
              ) : (
                "No report yet"
              )}
            </span>
          </div>

          <div className="sv-audit-findings-right">
            <div className="sv-findings-search-field">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Filter CVE, package, version…"
                aria-label="Search vulnerability advisories"
                disabled={!scan || totalAll === 0}
              />
              {search ? (
                <button
                  type="button"
                  className="sv-activity-clear-btn"
                  onClick={() => {
                    setSearch("");
                    setDebouncedSearch("");
                    onSecuritySearchChange?.({ q: undefined });
                  }}
                  aria-label="Clear search"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {severityFilter || fixableOnly || search ? (
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  setSeverityFilter(null);
                  setFixableOnly(false);
                  setSearch("");
                  setDebouncedSearch("");
                  onSecuritySearchChange?.({ sev: undefined, fixable: undefined, q: undefined });
                }}
              >
                Clear
              </button>
            ) : null}
          </div>
        </div>

        <div role="status" className="sr-only">
          {sortAnnouncement}
        </div>

        {!scan ? (
          <div className="sv-security-empty">
            <ShieldCheck size={26} aria-hidden="true" />
            <strong>No audit report yet</strong>
            <p>Click "Scan image" to inspect the running Docker container image with Trivy.</p>
          </div>
        ) : findingsQuery.isPending && items.length === 0 ? (
          <div style={{ padding: "8px 0 20px" }}>
            <Skeleton kind="table" label="Loading vulnerability advisories" />
          </div>
        ) : items.length === 0 ? (
          <div className="sv-security-empty">
            <ShieldCheck size={26} aria-hidden="true" />
            <strong>{totalAll === 0 ? "Image is clean" : "No advisories match your filter"}</strong>
            <p>
              {totalAll === 0
                ? "Zero known CVEs detected across OS packages and application dependencies."
                : "Adjust severity, patchable filter, or search query to inspect other findings."}
            </p>
          </div>
        ) : (
          <div
            ref={setContainerEl}
            className="sv-findings-table-wrap"
            role="region"
            tabIndex={0}
            aria-labelledby={tableCaptionId}
          >
            <table className="sv-findings-table is-five-col" role="table">
              <caption id={tableCaptionId} className="sr-only">
                Vulnerability advisories for {service.name}
              </caption>
              <thead role="rowgroup">
                <tr role="row">
                  {(
                    [
                      ["severity", "ADVISORY", "sv-col-advisory"],
                      ["cvss", "CVSS", "sv-col-cvss"],
                      ["package", "PACKAGE", "sv-col-pkg"],
                    ] as const
                  ).map(([field, label, colClass]) => {
                    const active = sortBy === field;
                    const SortIcon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
                    return (
                      <th
                        key={field}
                        scope="col"
                        role="columnheader"
                        className={colClass}
                        aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
                      >
                        <button
                          type="button"
                          className="sv-sort-btn"
                          aria-description="Sortable"
                          onClick={() => handleSort(field, label)}
                        >
                          <span>{label}</span>
                          <span className="sv-sort-icon" aria-hidden="true">
                            <SortIcon size={12} />
                          </span>
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col" role="columnheader" className="sv-col-installed">INSTALLED</th>
                  {(() => {
                    const active = sortBy === "patch";
                    const SortIcon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
                    return (
                      <th
                        scope="col"
                        role="columnheader"
                        className="sv-col-fixed"
                        aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
                      >
                        <button
                          type="button"
                          className="sv-sort-btn"
                          aria-description="Sortable"
                          onClick={() => handleSort("patch", "PATCH")}
                        >
                          <span>PATCH</span>
                          <span className="sv-sort-icon" aria-hidden="true">
                            <SortIcon size={12} />
                          </span>
                        </button>
                      </th>
                    );
                  })()}
                </tr>
              </thead>
              <tbody ref={setBodyEl} role="rowgroup">
                {topSpacerHeight > 0 ? (
                  <tr className="sv-virtual-spacer" aria-hidden="true">
                    <td colSpan={5} style={{ height: topSpacerHeight, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {visibleItems.map((advisory) => {
                  const primaryUrl = advisory.primaryUrl || buildFindingAdvisoryUrl(advisory.primaryVulnerabilityId, null);
                  const pkgSummary = advisory.pkgNames.join(", ");
                  const extraCves = advisory.cves.length - 1;
                  return (
                    <tr
                      key={advisory.id}
                      role="row"
                      className="sv-finding-row"
                      style={{ height: rowHeight }}
                      onClick={() => setSelectedAdvisory(advisory)}
                    >
                      <th scope="row" role="rowheader" className="sv-finding-id-cell">
                        <div className="sv-finding-advisory-wrap">
                          <span className={`sv-sev-rail is-${advisory.severity.toLowerCase()}`} aria-hidden="true" />
                          <span className={`sv-sev-code is-${advisory.severity.toLowerCase()}`}>
                            {SEVERITY_SHORT[advisory.severity]}
                          </span>
                          {primaryUrl ? (
                            <a
                              href={primaryUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="sv-finding-cve-link mono"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <span>{advisory.primaryVulnerabilityId}</span>
                              <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="sv-finding-cve-text mono">{advisory.primaryVulnerabilityId}</span>
                          )}
                          {extraCves > 0 ? (
                            <button
                              type="button"
                              className="sv-finding-group-pill mono"
                              aria-label={`Inspect +${extraCves} ${extraCves === 1 ? "CVE" : "CVEs"} merged into ${pkgSummary}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedAdvisory(advisory);
                              }}
                            >
                              +{extraCves} {extraCves === 1 ? "CVE" : "CVEs"}
                            </button>
                          ) : null}
                        </div>
                      </th>
                      <td role="cell" className="sv-finding-cvss-cell" data-label="CVSS">
                        <span className={`sv-cvss-chip mono ${cvssBand(advisory.maxCvssScore)}`}>
                          {advisory.maxCvssScore !== null ? advisory.maxCvssScore.toFixed(1) : "-"}
                        </span>
                      </td>
                      <td role="cell" className="sv-finding-pkg-cell" data-label="Package">
                        <div className="sv-finding-pkg-wrap">
                          <button
                            type="button"
                            className="sv-finding-pkg-trigger mono"
                            title={pkgSummary}
                            aria-label={`Inspect ${pkgSummary} (${advisory.primaryVulnerabilityId})`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedAdvisory(advisory);
                            }}
                          >
                            {pkgSummary}
                          </button>
                          {advisory.pkgNames.length > 2 ? (
                            <span className="sv-finding-group-pill is-pkg mono">{advisory.pkgNames.length} pkgs</span>
                          ) : null}
                          <span className="sv-finding-pkg-type">{advisory.pkgType}</span>
                        </div>
                      </td>
                      <td role="cell" className="sv-finding-ver-cell" data-label="Installed">
                        <span className="mono sv-finding-ver-text" title={advisory.installedVersion}>
                          {advisory.installedVersion}
                        </span>
                      </td>
                      <td role="cell" className="sv-finding-fix-cell" data-label="Patch">
                        {advisory.fixedVersion ? (
                          <span className="sv-finding-patch-wrap" title={advisory.fixedVersion}>
                            <ArrowRight size={11} className="sv-finding-patch-arrow" aria-hidden="true" />
                            <span className="mono sv-finding-ver-text is-fix">{advisory.fixedVersion}</span>
                          </span>
                        ) : (
                          <span className="sv-finding-no-fix">Unpatched</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {bottomSpacerHeight > 0 ? (
                  <tr className="sv-virtual-spacer" aria-hidden="true">
                    <td colSpan={5} style={{ height: bottomSpacerHeight, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}

        {scan && totalAll > 0 ? (
          <div ref={setSentinelEl} className="sv-activity-footer-bar">
            <span className="sv-activity-footer-meta">
              Showing {formatNum(items.length)} of {formatNum(filteredTotal)}{" "}
              {filteredTotal === 1 ? "advisory" : "advisories"}
            </span>
            {findingsQuery.hasNextPage ? (
              <button
                type="button"
                className="button button-small"
                disabled={findingsQuery.isFetchingNextPage}
                onClick={() => void findingsQuery.fetchNextPage()}
              >
                {findingsQuery.isFetchingNextPage ? (
                  <>
                    <LoaderCircle size={13} className="spin" aria-hidden="true" />
                    <span>Loading more…</span>
                  </>
                ) : (
                  <span>Load more</span>
                )}
              </button>
            ) : items.length > 0 ? (
              <span className="sv-activity-footer-end">All matching advisories loaded</span>
            ) : null}
          </div>
        ) : null}
      </section>

      {confirmSwitchTag ? (
        <FeatureModal
          title={`Switch image to ${confirmSwitchTag.tag}?`}
          description={`This updates ${service.name} from ${service.image} to ${confirmSwitchTag.image} and immediately queues a deployment.`}
          onClose={() => {
            switchImageTag.reset();
            setConfirmSwitchTag(null);
          }}
          dismissible={!switchImageTag.isPending}
        >
          {switchImageTag.isError ? (
            <div className="error-notice" role="alert" style={{ margin: "12px 24px 0" }}>
              <ShieldAlert size={15} aria-hidden="true" />
              <span>{errorMessage(switchImageTag.error)}</span>
            </div>
          ) : null}
          <div className="sv-confirm-actions">
            <button
              type="button"
              className="button"
              autoFocus
              disabled={switchImageTag.isPending}
              onClick={() => {
                switchImageTag.reset();
                setConfirmSwitchTag(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={switchImageTag.isPending}
              onClick={() => switchImageTag.mutate(confirmSwitchTag.tag)}
            >
              {switchImageTag.isPending ? "Switching…" : "Switch & deploy"}
            </button>
          </div>
        </FeatureModal>
      ) : null}

      {selectedAdvisory ? (
        <SideDrawer
          size="md"
          icon={<ShieldAlert size={17} />}
          title={`${selectedAdvisory.primaryVulnerabilityId}${selectedAdvisory.cves.length > 1 ? ` (+${selectedAdvisory.cves.length - 1} ${selectedAdvisory.cves.length - 1 === 1 ? "CVE" : "CVEs"})` : ""} · ${selectedAdvisory.pkgNames.join(", ")}`}
          description={
            selectedAdvisory.cves.length > 1
              ? `${selectedAdvisory.cves.length} advisories share ${selectedAdvisory.fixedVersion ? `patch ${selectedAdvisory.fixedVersion}` : "package metadata"} across ${selectedAdvisory.pkgNames.length} package${selectedAdvisory.pkgNames.length === 1 ? "" : "s"}.`
              : selectedAdvisory.title || "Container image vulnerability advisory"
          }
          className="sv-finding-drawer"
          onClose={() => setSelectedAdvisory(null)}
        >
          <div className="sv-side-drawer-body">
            <div className="sv-finding-modal-badges">
              <span className={`sv-sev-badge is-${selectedAdvisory.severity.toLowerCase()}`}>
                {selectedAdvisory.severity}
              </span>
              {selectedAdvisory.maxCvssScore !== null ? (
                <span className={`sv-cvss-chip mono ${cvssBand(selectedAdvisory.maxCvssScore)}`}>
                  CVSS {selectedAdvisory.maxCvssScore.toFixed(1)}
                </span>
              ) : null}
              <span className="sv-finding-pkg-type">{selectedAdvisory.pkgType}</span>
              {selectedAdvisory.findingCount > 1 ? (
                <span className="sv-finding-group-pill mono">
                  {selectedAdvisory.findingCount} raw findings
                </span>
              ) : null}
            </div>

            <div className="sv-side-drawer-block">
              <div className="sv-side-drawer-block-head">
                <span className="sv-side-drawer-block-label">Package &amp; patch</span>
                <span className={`sv-side-drawer-block-pill${selectedAdvisory.hasFix ? " is-accent" : ""}`}>
                  {selectedAdvisory.hasFix ? "Fix available" : "Unpatched"}
                </span>
              </div>
              <dl className="sv-finding-drawer-grid">
                <div>
                  <dt>{selectedAdvisory.pkgNames.length > 1 ? `Packages (${selectedAdvisory.pkgNames.length})` : "Package"}</dt>
                  <dd>
                    {selectedAdvisory.pkgNames.length > 1 ? (
                      <ul className="sv-finding-chip-list">
                        {selectedAdvisory.pkgNames.map((pkg) => (
                          <li key={pkg} className="sv-finding-pkg-chip mono">
                            {pkg}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="mono">{selectedAdvisory.pkgNames[0]}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Installed version</dt>
                  <dd className="mono">{selectedAdvisory.installedVersion}</dd>
                </div>
                <div>
                  <dt>Patched version</dt>
                  <dd className={`mono${selectedAdvisory.fixedVersion ? " is-fix" : ""}`}>
                    {selectedAdvisory.fixedVersion ?? "No upstream patch available yet"}
                  </dd>
                </div>
              </dl>
            </div>

            {selectedAdvisory.cves.length > 1 ? (
              <div className="sv-side-drawer-block">
                <div className="sv-side-drawer-block-head">
                  <span className="sv-side-drawer-block-label">Included CVEs</span>
                  <span className="sv-side-drawer-block-pill">{selectedAdvisory.cves.length}</span>
                </div>
                <ul className="sv-finding-cve-list sv-finding-drawer-cve-list">
                  {selectedAdvisory.cves.map((cve) => {
                    const url = cve.primaryUrl || buildFindingAdvisoryUrl(cve.vulnerabilityId, null);
                    return (
                      <li key={cve.vulnerabilityId} className="sv-finding-cve-item">
                        <div className="sv-finding-cve-item-head">
                          <span className={`sv-sev-code is-${cve.severity.toLowerCase()}`}>
                            {SEVERITY_SHORT[cve.severity]}
                          </span>
                          {cve.cvssScore !== null ? (
                            <span className={`sv-cvss-chip mono ${cvssBand(cve.cvssScore)}`}>
                              {cve.cvssScore.toFixed(1)}
                            </span>
                          ) : null}
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="sv-finding-cve-link mono"
                            >
                              <span>{cve.vulnerabilityId}</span>
                              <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="sv-finding-cve-text mono">{cve.vulnerabilityId}</span>
                          )}
                        </div>
                        {cve.title ? <p className="sv-finding-cve-desc">{cve.title}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="sv-side-drawer-footer">
            <small className="sv-side-drawer-footer-note">
              {selectedAdvisory.findingCount > 1
                ? `Grouped from ${formatNum(selectedAdvisory.findingCount)} scan findings.`
                : `Detected in ${service.name}.`}
            </small>
            <div className="sv-side-drawer-footer-actions">
              <button
                type="button"
                className="button"
                onClick={() => {
                  const primaryUrl =
                    selectedAdvisory.primaryUrl || buildFindingAdvisoryUrl(selectedAdvisory.primaryVulnerabilityId, null);
                  const details = [
                    `Advisory: ${selectedAdvisory.primaryVulnerabilityId}`,
                    `Service: ${service.name} (${service.image})`,
                    `Severity: ${selectedAdvisory.severity}${selectedAdvisory.maxCvssScore !== null ? ` · CVSS ${selectedAdvisory.maxCvssScore.toFixed(1)}` : ""}`,
                    `Packages (${selectedAdvisory.pkgType}): ${selectedAdvisory.pkgNames.join(", ")}`,
                    `Installed: ${selectedAdvisory.installedVersion}`,
                    `Patched: ${selectedAdvisory.fixedVersion ?? "No upstream patch available yet"}`,
                    ...(selectedAdvisory.cves.length > 1
                      ? [`Included CVEs (${selectedAdvisory.cves.length}): ${selectedAdvisory.cves.map((c) => c.vulnerabilityId).join(", ")}`]
                      : []),
                    ...(primaryUrl ? [`URL: ${primaryUrl}`] : []),
                  ].join("\n");
                  void navigator.clipboard?.writeText(details).then(() => {
                    setCopiedDetails(true);
                    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
                    copyTimerRef.current = window.setTimeout(() => {
                      setCopiedDetails(false);
                      copyTimerRef.current = null;
                    }, 2000);
                  }).catch(() => undefined);
                }}
              >
                {copiedDetails ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                <span>{copiedDetails ? "Copied" : "Copy details"}</span>
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setSelectedAdvisory(null)}
              >
                Close
              </button>
              {(() => {
                const primaryUrl =
                  selectedAdvisory.primaryUrl || buildFindingAdvisoryUrl(selectedAdvisory.primaryVulnerabilityId, null);
                return primaryUrl ? (
                  <a
                    href={primaryUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="button button-primary"
                  >
                    <span>Open advisory</span>
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                ) : null;
              })()}
            </div>
          </div>
        </SideDrawer>
      ) : null}
    </div>
  );
}
