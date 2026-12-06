import "./security.css";
import { useEffect, useId, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Folder,
  LoaderCircle,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  SECURITY_OVERVIEW_FILTERS,
  type SecurityOverviewFilter,
  type SecurityOverviewItem,
  type SecurityOverviewResponse,
} from "../shared/security.js";
import { api, errorMessage } from "./api.js";
import { formatDateTimeLocalized, formatRelativeTimeLocalized, useI18n } from "./i18n.js";
import { ServiceBrandIcon } from "./ServiceIcon.js";
import { Skeleton } from "./Skeleton.js";
import { useWindowVirtualRows } from "./useWindowVirtualRows.js";

export { SECURITY_OVERVIEW_FILTERS, type SecurityOverviewFilter };

const PAGE_LIMIT = 50;
const DESKTOP_ROW_HEIGHT = 64;
const MOBILE_ROW_HEIGHT = 204;
const MOBILE_BREAKPOINT = 760;
const OVERSCAN = 8;

function formatOsLabel(family: string | null, name: string | null): string | null {
  if (!family && !name) return null;
  const label = family ? family.charAt(0).toUpperCase() + family.slice(1) : "";
  return [label, name].filter(Boolean).join(" ");
}

function supportsNativeSwitch(): boolean {
  return typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;
}

export function SecurityPage({
  admin,
  initialFilter = "all",
  initialQuery = "",
  onFiltersChange,
}: {
  admin: boolean;
  initialFilter?: SecurityOverviewFilter;
  initialQuery?: string;
  onFiltersChange?: (patch: { filter?: SecurityOverviewFilter | undefined; q?: string | undefined }) => void;
}) {
  const client = useQueryClient();
  const { t, locale } = useI18n();
  const formatNum = (value: number) => new Intl.NumberFormat(locale).format(value);
  const tableCaptionId = useId();
  const [filter, setFilter] = useState<SecurityOverviewFilter>(initialFilter);
  const [search, setSearch] = useState(initialQuery);
  const [debouncedSearch, setDebouncedSearch] = useState(initialQuery);
  const [scanningServiceId, setScanningServiceId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const nativeSwitch = useMemo(() => supportsNativeSwitch(), []);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);
  useEffect(() => {
    setSearch((prev) => (prev.trim() === initialQuery.trim() ? prev : initialQuery));
  }, [initialQuery]);
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedSearch(search);
      const trimmed = search.trim();
      if (trimmed !== initialQuery.trim()) {
        onFiltersChange?.({ filter: filter === "all" ? undefined : filter, q: trimmed || undefined });
      }
    }, 180);
    return () => window.clearTimeout(id);
  }, [search, filter, initialQuery, onFiltersChange]);

  const effectiveQuery = debouncedSearch.trim() || undefined;

  const query = useInfiniteQuery({
    queryKey: ["security-overview", filter, effectiveQuery ?? ""],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      params.set("filter", filter);
      params.set("limit", String(PAGE_LIMIT));
      if (effectiveQuery) params.set("q", effectiveQuery);
      if (pageParam) params.set("cursor", pageParam);
      return api<SecurityOverviewResponse>(`/security/overview?${params.toString()}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => {
      const activeTotal = q.state.data?.pages[0]?.queue.activeTotal ?? 0;
      return activeTotal > 0 ? 2000 : false;
    },
  });

  const firstPage = query.data?.pages[0];
  const counts = firstPage?.counts ?? { all: 0, atRisk: 0, clean: 0, unscanned: 0 };
  const totals = firstPage?.totals ?? {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    unknown: 0,
    unsupportedOs: 0,
    scannedServices: 0,
    totalServices: 0,
  };
  const queue = firstPage?.queue ?? { queued: 0, running: 0, activeTotal: 0 };
  const scanner = firstPage?.scanner ?? { version: null, dbUpdatedAt: null, autoScanAfterDeploy: false };
  const totalMatching = firstPage?.total ?? 0;

  const items = useMemo<SecurityOverviewItem[]>(() => {
    const seen = new Set<string>();
    const flat: SecurityOverviewItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.serviceId)) continue;
        seen.add(item.serviceId);
        flat.push(item);
      }
    }
    return flat;
  }, [query.data]);

  const scanAll = useMutation({
    mutationFn: () => api<{ queued: number; alreadyActive: number; totalTargets: number }>("/security/scan-all", { method: "POST", body: {} }),
    onMutate: () => setBannerError(null),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["security-overview"] });
      void client.invalidateQueries({ queryKey: ["service-security"] });
    },
    onError: (err) => setBannerError(errorMessage(err)),
  });

  const cancelAll = useMutation({
    mutationFn: () => api<{ cancelled: number }>("/security/cancel-all", { method: "POST", body: {} }),
    onMutate: () => setBannerError(null),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["security-overview"] });
      void client.invalidateQueries({ queryKey: ["service-security"] });
    },
    onError: (err) => setBannerError(errorMessage(err)),
  });

  const scanOne = useMutation({
    mutationFn: (item: SecurityOverviewItem) =>
      api(
        item.workloadKind === "compose"
          ? `/compose/${item.serviceId}/security/scan`
          : `/services/${item.serviceId}/security/scan`,
        { method: "POST", body: {} },
      ),
    onMutate: (item) => {
      setBannerError(null);
      setScanningServiceId(item.serviceId);
    },
    onSuccess: (_data, item) => {
      void client.invalidateQueries({ queryKey: ["security-overview"] });
      if (item.workloadKind === "compose") {
        void client.invalidateQueries({ queryKey: ["compose-security", item.serviceId] });
      } else {
        void client.invalidateQueries({ queryKey: ["service-security", item.serviceId] });
      }
    },
    onError: (err) => setBannerError(errorMessage(err)),
    onSettled: () => setScanningServiceId(null),
  });

  const toggleAutoScan = useMutation({
    mutationFn: (enabled: boolean) => api("/security/settings", { method: "PATCH", body: { autoScanAfterDeploy: enabled } }),
    onMutate: () => setBannerError(null),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["security-overview"] });
    },
    onError: (err) => setBannerError(errorMessage(err)),
  });

  // Whole-page window virtual scroll + IntersectionObserver lazy loading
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
    hasNextPage: Boolean(query.hasNextPage),
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    resetKey: `${filter}|${effectiveQuery ?? ""}`,
  });

  const visibleItems = items.slice(startIndex, endIndex);

  const setFilterSynced = (next: SecurityOverviewFilter) => {
    setFilter(next);
    onFiltersChange?.({ filter: next === "all" ? undefined : next, q: search.trim() || undefined });
  };

  const canScanAny = firstPage?.canScanAny ?? admin;
  const hasFilters = filter !== "all" || Boolean(search.trim());

  const cleanPct = totals.scannedServices > 0
    ? Math.round((counts.clean / totals.scannedServices) * 100)
    : null;
  const totalVulns = totals.critical + totals.high + totals.medium + totals.low + totals.unknown;
  const colWorkloadLabel = t("security.workload", "Workload");
  const colBaseOsLabel = t("security.baseOs", "Base OS");
  const colSeverityLabel = t("security.severityProfile", "Severity profile");
  const colScannedLabel = t("security.scanned", "Scanned");
  const colActionsLabel = t("common.actions", "Actions");
  const searchPlaceholder = t("security.searchPlaceholder", "Search workload, project, image, or OS...");

  return (
    <div className="sv-sec-page">
      {/* Header row */}
      <header className="sv-sec-header">
        <div className="sv-sec-title-group">
          <h1 className="sv-sec-title">{t("security.title", "Security")}</h1>
          <span
            className="sv-sec-db-chip"
            title={scanner.version ? `Trivy ${scanner.version}` : t("security.dbTooltip", "Trivy vulnerability database")}
          >
            <span className="sv-sec-db-dot" aria-hidden="true" />
            <span>
              {t("security.db", "DB")}{" "}
              {scanner.dbUpdatedAt
                ? formatRelativeTimeLocalized(scanner.dbUpdatedAt, locale)
                : t("security.dbReady", "ready")}
            </span>
          </span>
        </div>

        <div className="sv-sec-header-actions">
          {admin ? (
            <label className="sv-switch-label sv-sec-autoscan">
              <input
                type="checkbox"
                role="switch"
                {...({ switch: "" } as Record<string, string>)}
                data-native-switch={nativeSwitch ? "true" : "false"}
                className="sv-switch-input"
                checked={scanner.autoScanAfterDeploy}
                disabled={toggleAutoScan.isPending}
                onChange={(event) => toggleAutoScan.mutate(event.target.checked)}
              />
              <span>{t("security.autoScan", "Auto-scan on deploy")}</span>
            </label>
          ) : null}

          {canScanAny ? (
            <div className="sv-sec-action-group">
              {queue.queued > 0 ? (
                <button
                  type="button"
                  className="button button-small"
                  disabled={cancelAll.isPending}
                  onClick={() => cancelAll.mutate()}
                >
                  <X size={14} aria-hidden="true" />
                  <span>{t("common.cancel", "Cancel")} ({formatNum(queue.queued)})</span>
                </button>
              ) : null}
              <button
                type="button"
                className="button button-primary sv-sec-scan-fleet-btn"
                disabled={scanAll.isPending || queue.activeTotal > 0}
                onClick={() => scanAll.mutate()}
              >
                {scanAll.isPending || queue.activeTotal > 0 ? (
                  <>
                    <LoaderCircle size={14} className="spin" aria-hidden="true" />
                    <span>
                      {t("security.scanning", "Scanning")} ({queue.activeTotal ? formatNum(queue.activeTotal) : "..."})
                    </span>
                  </>
                ) : (
                  <>
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>{t("security.scanFleet", "Scan fleet")}</span>
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>
      </header>

      {/* 4-Card Fleet Posture KPI Grid */}
      <section className="sv-sec-kpi-grid" aria-label={t("security.subtitle", "Container CVE audits & fleet posture")}>
        <div className="sv-sec-kpi-card">
          <div className="sv-sec-kpi-top">
            <span className="sv-sec-kpi-label">{t("security.cleanRate", "Clean rate")}</span>
            <span className="sv-sec-kpi-meta">
              {t("security.scannedCount", "{clean} / {scanned} scanned")
                .replace("{clean}", formatNum(counts.clean))
                .replace("{scanned}", formatNum(totals.scannedServices))}
            </span>
          </div>
          <div className="sv-sec-kpi-val-row">
            <strong className="sv-sec-kpi-value">{cleanPct !== null ? `${formatNum(cleanPct)}%` : "-"}</strong>
            <span className="sv-sec-kpi-sub">
              {counts.unscanned > 0
                ? t("security.unscannedCount", "{count} unscanned").replace("{count}", formatNum(counts.unscanned))
                : t("security.fullCoverage", "100% coverage")}
            </span>
          </div>
          <div className="sv-sec-share-track" aria-hidden="true">
            {counts.clean > 0 ? <span className="is-clean" style={{ flex: counts.clean }} /> : null}
            {counts.atRisk > 0 ? <span className="is-risk" style={{ flex: counts.atRisk }} /> : null}
            {counts.unscanned > 0 ? <span className="is-muted" style={{ flex: counts.unscanned }} /> : null}
          </div>
        </div>

        <div className={`sv-sec-kpi-card ${totals.critical > 0 ? "is-alert-critical" : ""}`}>
          <div className="sv-sec-kpi-top">
            <span className="sv-sec-kpi-label">{t("security.criticalCves", "Critical CVEs")}</span>
            <span className="sv-sec-kpi-meta">
              {t("security.totalCount", "{count} total").replace("{count}", formatNum(totalVulns))}
            </span>
          </div>
          <div className="sv-sec-kpi-val-row">
            <strong className="sv-sec-kpi-value">{formatNum(totals.critical)}</strong>
            <span className="sv-sec-kpi-sub is-high-accent">
              {t("security.highCount", "{count} high").replace("{count}", formatNum(totals.high))}
            </span>
          </div>
          <div className="sv-sec-share-track" aria-hidden="true">
            {totals.critical > 0 ? <span className="is-critical" style={{ flex: totals.critical }} /> : null}
            {totals.high > 0 ? <span className="is-high" style={{ flex: totals.high }} /> : null}
            {totals.medium > 0 ? <span className="is-medium" style={{ flex: totals.medium }} /> : null}
            {totals.low + totals.unknown > 0 ? <span className="is-low" style={{ flex: totals.low + totals.unknown }} /> : null}
          </div>
        </div>

        <button
          type="button"
          className={`sv-sec-kpi-card is-interactive ${filter === "at_risk" ? "is-selected" : ""}`}
          aria-pressed={filter === "at_risk"}
          onClick={() => setFilterSynced(filter === "at_risk" ? "all" : "at_risk")}
        >
          <div className="sv-sec-kpi-top">
            <span className="sv-sec-kpi-label">{t("security.atRiskWorkloads", "At-risk workloads")}</span>
            <span className="sv-sec-kpi-meta">
              {t("security.totalCount", "{count} total").replace("{count}", formatNum(totals.totalServices))}
            </span>
          </div>
          <div className="sv-sec-kpi-val-row">
            <strong className="sv-sec-kpi-value">{formatNum(counts.atRisk)}</strong>
            <span className="sv-sec-kpi-sub">
              {filter === "at_risk" ? t("security.filtered", "Filtered") : t("security.clickToFilter", "Click to filter")}
            </span>
          </div>
          <progress
            className="sv-sec-progress is-risk"
            value={counts.atRisk}
            max={Math.max(1, totals.totalServices)}
            aria-label={t("security.atRiskWorkloads", "At-risk workloads")}
          />
        </button>

        <button
          type="button"
          className={`sv-sec-kpi-card is-interactive ${totals.unsupportedOs > 0 ? "is-alert-eosl" : ""} ${filter === "eosl" ? "is-selected" : ""}`}
          aria-pressed={filter === "eosl"}
          onClick={() => setFilterSynced(filter === "eosl" ? "all" : "eosl")}
        >
          <div className="sv-sec-kpi-top">
            <span className="sv-sec-kpi-label">{t("security.eolOs", "End-of-life OS")}</span>
            {totals.unsupportedOs > 0 ? <AlertTriangle size={14} className="sv-sec-eosl-icon" aria-hidden="true" /> : null}
          </div>
          <div className="sv-sec-kpi-val-row">
            <strong className="sv-sec-kpi-value">{formatNum(totals.unsupportedOs)}</strong>
            <span className="sv-sec-kpi-sub">
              {filter === "eosl"
                ? t("security.filtered", "Filtered")
                : totals.unsupportedOs > 0
                  ? t("security.baseUpgradeNeeded", "Base upgrade needed")
                  : t("security.allSupported", "All supported")}
            </span>
          </div>
          <progress
            className="sv-sec-progress is-eosl"
            value={totals.unsupportedOs}
            max={Math.max(1, totals.scannedServices)}
            aria-label={t("security.eolOs", "End-of-life OS")}
          />
        </button>
      </section>

      {/* Filter + Search Toolbar */}
      <div className="sv-sec-toolbar">
        <div className="sv-sec-search-wrap">
          <div className="sv-security-search-field">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
            {search ? (
              <button
                type="button"
                className="sv-activity-clear-btn"
                onClick={() => setSearch("")}
                aria-label={t("security.clearSearch", "Clear search")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {hasFilters ? (
            <button
              type="button"
              className="button button-small"
              onClick={() => {
                setFilter("all");
                setSearch("");
                onFiltersChange?.({ filter: undefined, q: undefined });
              }}
            >
              {t("common.reset", "Reset")}
            </button>
          ) : null}
        </div>

        <div className="sv-status-pills" role="group" aria-label="Filter workloads by posture">
          <button
            type="button"
            className={`sv-status-pill ${filter === "all" ? "is-active" : ""}`}
            aria-pressed={filter === "all"}
            onClick={() => setFilterSynced("all")}
          >
            <span>{t("security.filter.all", "All")}</span>
            <span className="sv-status-pill-count">{formatNum(counts.all)}</span>
          </button>
          <button
            type="button"
            className={`sv-status-pill is-failed ${filter === "at_risk" ? "is-active" : ""}`}
            aria-pressed={filter === "at_risk"}
            onClick={() => setFilterSynced("at_risk")}
          >
            <span>{t("security.filter.atRisk", "At risk")}</span>
            <span className="sv-status-pill-count">{formatNum(counts.atRisk)}</span>
          </button>
          <button
            type="button"
            className={`sv-status-pill is-running ${filter === "clean" ? "is-active" : ""}`}
            aria-pressed={filter === "clean"}
            onClick={() => setFilterSynced("clean")}
          >
            <span>{t("security.filter.clean", "Clean")}</span>
            <span className="sv-status-pill-count">{formatNum(counts.clean)}</span>
          </button>
          {totals.unsupportedOs > 0 || filter === "eosl" ? (
            <button
              type="button"
              className={`sv-status-pill is-failed ${filter === "eosl" ? "is-active" : ""}`}
              aria-pressed={filter === "eosl"}
              onClick={() => setFilterSynced("eosl")}
            >
              <span>{t("security.filter.eosl", "EOL OS")}</span>
              <span className="sv-status-pill-count">{formatNum(totals.unsupportedOs)}</span>
            </button>
          ) : null}
          {counts.unscanned > 0 ? (
            <button
              type="button"
              className={`sv-status-pill ${filter === "unscanned" ? "is-active" : ""}`}
              aria-pressed={filter === "unscanned"}
              onClick={() => setFilterSynced("unscanned")}
            >
              <span>{t("security.filter.unscanned", "Unscanned")}</span>
              <span className="sv-status-pill-count">{formatNum(counts.unscanned)}</span>
            </button>
          ) : null}
        </div>
      </div>

      {bannerError || query.isError ? (
        <div className="error-notice" role="alert">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>{bannerError || errorMessage(query.error)}</span>
        </div>
      ) : null}

      {/* 5-Column Virtualized Posture Matrix */}
      <div className="sv-sec-matrix-card">
        {query.isPending && items.length === 0 ? (
          <div style={{ padding: 16 }}>
            <Skeleton kind="table" label={t("security.loadingResults", "Loading security scan results")} />
          </div>
        ) : items.length === 0 ? (
          <div className="sv-security-empty">
            <ShieldCheck size={28} aria-hidden="true" />
            <strong>
              {hasFilters
                ? t("security.emptyMatchingTitle", "No workloads match these filters")
                : t("security.emptyTitle", "No workloads available to scan")}
            </strong>
            <p>
              {hasFilters
                ? t("security.emptyMatchingDesc", "Switch back to All or clear your search query.")
                : t("security.emptyDesc", "Deploy a service to inspect its container image for CVE advisories.")}
            </p>
          </div>
        ) : (
          <div
            ref={setContainerEl}
            className="sv-sec-matrix-wrap"
            role="region"
            tabIndex={0}
            aria-labelledby={tableCaptionId}
          >
            <table className="sv-sec-matrix" role="table">
              <caption id={tableCaptionId} className="sr-only">
                {t("security.tableCaption", "Container image vulnerability matrix")}
              </caption>
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader" className="sv-mcol-workload">{colWorkloadLabel}</th>
                  <th scope="col" role="columnheader" className="sv-mcol-os">{colBaseOsLabel}</th>
                  <th scope="col" role="columnheader" className="sv-mcol-exposure">{colSeverityLabel}</th>
                  <th scope="col" role="columnheader" className="sv-mcol-scanned">{colScannedLabel}</th>
                  <th scope="col" role="columnheader" className="sv-mcol-actions">{colActionsLabel}</th>
                </tr>
              </thead>
              <tbody ref={setBodyEl} role="rowgroup">
                {topSpacerHeight > 0 ? (
                  <tr className="sv-virtual-spacer" aria-hidden="true">
                    <td colSpan={5} style={{ height: topSpacerHeight, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {visibleItems.map((item) => {
                  const scan = item.latestScan;
                  const isCompose = item.workloadKind === "compose";
                  const isScanning = Boolean(item.activeScan) || scanningServiceId === item.serviceId;
                  const isClean = Boolean(scan && scan.totalCount === 0 && !scan.osEosl);
                  const sourceText = item.builtFromSource
                    ? t("security.builtFromSource", "Built from source")
                    : item.image;
                  const osLabel = scan ? formatOsLabel(scan.osFamily, scan.osName) : null;
                  const minorCount = scan ? scan.mediumCount + scan.lowCount + scan.unknownCount : 0;

                  return (
                    <tr
                      key={item.serviceId}
                      role="row"
                      className={`sv-sec-matrix-row ${scan && scan.criticalCount > 0 ? "has-critical" : ""}`}
                      style={{ height: rowHeight }}
                    >
                      <th scope="row" role="rowheader" className="sv-sec-cell-workload">
                        <div className="sv-sec-workload-wrap">
                          <ServiceBrandIcon
                            kind={item.serviceKind}
                            image={item.image}
                            name={item.serviceName}
                            status={item.serviceState}
                            size={21}
                          />
                          <div className="sv-sec-workload-copy">
                            <div className="sv-sec-workload-head">
                              {isCompose ? (
                                <Link
                                  to="/projects/$projectId"
                                  params={{ projectId: item.projectId }}
                                  search={{ tab: "compose", workload: item.serviceId }}
                                  className="sv-sec-workload-link"
                                >
                                  {item.serviceName}
                                </Link>
                              ) : (
                                <Link
                                  to="/services/$serviceId"
                                  params={{ serviceId: item.serviceId }}
                                  search={{ tab: "security" }}
                                  className="sv-sec-workload-link"
                                >
                                  {item.serviceName}
                                </Link>
                              )}
                              {isCompose ? <span className="sv-sec-compose-pill">Compose</span> : null}
                              <Link
                                to="/projects/$projectId"
                                params={{ projectId: item.projectId }}
                                className="sv-activity-project-pill"
                              >
                                <Folder size={10} aria-hidden="true" />
                                <span>{item.projectName}</span>
                              </Link>
                            </div>
                            <span
                              className={`sv-sec-workload-sub ${item.builtFromSource ? "" : "mono"}`}
                              title={item.imageDigest || item.image}
                            >
                              {sourceText}
                            </span>
                          </div>
                        </div>
                      </th>

                      <td role="cell" className="sv-sec-cell-os" data-label={colBaseOsLabel}>
                        {osLabel ? (
                          <span className="sv-sec-os-wrap">
                            <span className="sv-sec-os-name">{osLabel}</span>
                            {scan?.osEosl ? (
                              <span className="sv-sec-eol-tag" title={t("security.eolTooltip", "Base OS reached End of Service Life")}>
                                {t("security.eolTag", "EOL")}
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="sv-sec-muted-val">-</span>
                        )}
                      </td>

                      <td role="cell" className="sv-sec-cell-exposure" data-label={colSeverityLabel}>
                        {scan ? (
                          isClean ? (
                            <span className="sv-sec-clean-chip">
                              <Check size={12} aria-hidden="true" />
                              <span>{t("security.cleanLabel", "Clean")}</span>
                            </span>
                          ) : scan.totalCount === 0 && scan.osEosl ? (
                            <span className="sv-sec-eol-only">{t("security.eolOnly", "0 CVEs · EOL base")}</span>
                          ) : (
                            <div className="sv-sec-exposure-stack">
                              <div className="sv-sec-sev-nums">
                                <span className={`sv-sec-num ${scan.criticalCount > 0 ? "is-critical" : "is-zero"}`}>
                                  <strong>{formatNum(scan.criticalCount)}</strong> {t("security.sevCriticalShort", "C")}
                                </span>
                                <span className={`sv-sec-num ${scan.highCount > 0 ? "is-high" : "is-zero"}`}>
                                  <strong>{formatNum(scan.highCount)}</strong> {t("security.sevHighShort", "H")}
                                </span>
                                <span className={`sv-sec-num ${minorCount > 0 ? "is-minor" : "is-zero"}`}>
                                  <strong>{formatNum(minorCount)}</strong> {t("security.sevMinorShort", "M/L")}
                                </span>
                              </div>
                              <div className="sv-sec-mini-bar" aria-hidden="true">
                                {scan.criticalCount > 0 ? <span className="is-critical" style={{ flex: scan.criticalCount }} /> : null}
                                {scan.highCount > 0 ? <span className="is-high" style={{ flex: scan.highCount }} /> : null}
                                {scan.mediumCount > 0 ? <span className="is-medium" style={{ flex: scan.mediumCount }} /> : null}
                                {scan.lowCount + scan.unknownCount > 0 ? (
                                  <span className="is-low" style={{ flex: scan.lowCount + scan.unknownCount }} />
                                ) : null}
                              </div>
                            </div>
                          )
                        ) : !isCompose && !item.isDeployed && !item.activeScan ? (
                          <span className="sv-sec-muted-val">{t("security.notDeployed", "Not deployed")}</span>
                        ) : item.lastFailedScan ? (
                          <div className="sv-sec-failed-stack">
                            <span className="sv-sec-failed-tag">{t("security.scanFailed", "Scan failed")}</span>
                            {item.lastFailedScan.error ? (
                              <span className="sv-sec-failed-reason" title={item.lastFailedScan.error}>
                                {item.lastFailedScan.error}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="sv-sec-muted-val">{t("security.unscannedLabel", "Unscanned")}</span>
                        )}
                      </td>

                      <td role="cell" className="sv-sec-cell-scanned" data-label={colScannedLabel}>
                        <div className="sv-sec-time-stack">
                          <span
                            className="sv-sec-time-val"
                            title={scan?.finishedAt ? formatDateTimeLocalized(scan.finishedAt, locale, true) : undefined}
                          >
                            {item.activeScan
                              ? item.activeScan.status === "running"
                                ? `${t("security.scanning", "Scanning")}...`
                                : t("security.queued", "Queued")
                              : scan?.finishedAt
                                ? formatRelativeTimeLocalized(scan.finishedAt, locale)
                                : t("security.never", "Never")}
                          </span>
                          {item.stale ? <span className="sv-sec-stale-dot">{t("security.changed", "Changed")}</span> : null}
                        </div>
                      </td>

                      <td role="cell" className="sv-sec-cell-actions" data-label={colActionsLabel}>
                        <div className="sv-sec-row-actions">
                          {item.canWrite ? (
                            !isCompose && !item.isDeployed && !isScanning ? (
                              <Link
                                to="/services/$serviceId"
                                params={{ serviceId: item.serviceId }}
                                search={{ tab: "overview" }}
                                className="sv-activity-action-link sv-sec-scan-btn"
                              >
                                <Rocket size={12} aria-hidden="true" />
                                <span>{t("security.deploy", "Deploy")}</span>
                              </Link>
                            ) : (
                              <button
                                type="button"
                                className="sv-activity-action-link sv-sec-scan-btn"
                                disabled={isScanning}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  scanOne.mutate(item);
                                }}
                              >
                                {isScanning ? (
                                  <LoaderCircle size={12} className="spin" aria-hidden="true" />
                                ) : (
                                  <RefreshCw size={12} aria-hidden="true" />
                                )}
                                <span>
                                  {isScanning
                                    ? item.activeScan?.status === "queued"
                                      ? t("security.queued", "Queued")
                                      : t("security.scanning", "Scanning")
                                    : t("security.scan", "Scan")}
                                </span>
                              </button>
                            )
                          ) : null}
                          {isCompose ? (
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: item.projectId }}
                              search={{ tab: "compose", workload: item.serviceId }}
                              className="sv-activity-action-link"
                            >
                              <span>{t("security.audit", "Audit")}</span>
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </Link>
                          ) : (
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: item.serviceId }}
                              search={{ tab: "security" }}
                              className="sv-activity-action-link"
                            >
                              <span>{t("security.audit", "Audit")}</span>
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </Link>
                          )}
                        </div>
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

        <div ref={setSentinelEl} className="sv-activity-footer-bar">
          <span className="sv-activity-footer-meta">
            {t("security.showingWorkloads", "Showing {shown} of {total} {unit}")
              .replace("{shown}", formatNum(items.length))
              .replace("{total}", formatNum(totalMatching))
              .replace(
                "{unit}",
                totalMatching === 1
                  ? t("security.workloadSingular", "workload")
                  : t("security.workloadPlural", "workloads"),
              )}
            {query.isFetching && !query.isFetchingNextPage ? ` · ${t("common.refreshing", "Refreshing...")}` : ""}
          </span>
          {query.hasNextPage ? (
            <button
              type="button"
              className="button button-small"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? (
                <>
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  <span>{t("common.loadingMore", "Loading more...")}</span>
                </>
              ) : (
                <span>{t("common.loadMore", "Load more")}</span>
              )}
            </button>
          ) : items.length > 0 ? (
            <span className="sv-activity-footer-end">{t("security.allWorkloadsLoaded", "All workloads loaded")}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
