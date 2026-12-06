import type { ServiceKind, ServiceState } from './types.js';

export const VULNERABILITY_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const;
export type VulnerabilitySeverity = (typeof VULNERABILITY_SEVERITIES)[number];

export const SEVERITY_RANK: Record<VulnerabilitySeverity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  UNKNOWN: 4,
};

export const SECURITY_OVERVIEW_FILTERS = ['all', 'at_risk', 'clean', 'unscanned', 'eosl'] as const;
export type SecurityOverviewFilter = (typeof SECURITY_OVERVIEW_FILTERS)[number];

export const SECURITY_ADVISORY_SORT_FIELDS = ['severity', 'cvss', 'cves', 'package', 'patch'] as const;
export type SecurityAdvisorySortField = (typeof SECURITY_ADVISORY_SORT_FIELDS)[number];

export const SECURITY_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type SecuritySortDirection = (typeof SECURITY_SORT_DIRECTIONS)[number];

export interface ImageTagCandidate {
  tag: string;
  image: string;
}

export interface ImageTagsResult {
  image: string;
  repository: string;
  currentTag: string;
  newerTags: ImageTagCandidate[];
}

export interface CandidateTagScanResult {
  tag: string;
  image: string;
  osFamily: string | null;
  osName: string | null;
  osEosl: boolean;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  unknownCount: number;
  fixableCount: number;
  totalCount: number;
  scannedAt: string;
}

export type SecurityScanStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface SecurityFinding {
  id: string;
  scanId: string;
  severity: VulnerabilitySeverity;
  vulnId: string;
  pkgName: string;
  pkgType: string;
  installedVersion: string;
  fixedVersion: string | null;
  hasFix: boolean;
  title: string | null;
  primaryUrl: string | null;
  target: string | null;
  cvssScore: number | null;
}

export interface SecurityScanSummary {
  id: string;
  serviceId: string;
  projectId: string;
  status: SecurityScanStatus;
  imageRef: string;
  imageDigest: string | null;
  builtFromSource: boolean;
  scannedRunningImage: boolean;
  osFamily: string | null;
  osName: string | null;
  osEosl: boolean;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  unknownCount: number;
  fixableCount: number;
  totalCount: number;
  scannerVersion: string | null;
  dbUpdatedAt: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SecurityActiveScan {
  id: string;
  status: 'queued' | 'running';
  createdAt: string;
  startedAt: string | null;
}

export interface SecurityFailedScan {
  id: string;
  error: string;
  finishedAt: string;
}

export interface SecurityOverviewItem {
  serviceId: string;
  projectId: string;
  projectName: string;
  serviceName: string;
  serviceKind: ServiceKind;
  serviceState: ServiceState;
  image: string;
  imageDigest: string | null;
  builtFromSource: boolean;
  canWrite: boolean;
  isDeployed: boolean;
  workloadKind?: 'service' | 'compose';
  stale: boolean;
  activeScan: SecurityActiveScan | null;
  latestScan: SecurityScanSummary | null;
  lastFailedScan: SecurityFailedScan | null;
}

export interface SecurityOverviewResponse {
  items: SecurityOverviewItem[];
  nextCursor: string | null;
  total: number;
  counts: {
    all: number;
    atRisk: number;
    clean: number;
    unscanned: number;
  };
  totals: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    unknown: number;
    unsupportedOs: number;
    scannedServices: number;
    totalServices: number;
  };
  queue: {
    queued: number;
    running: number;
    activeTotal: number;
  };
  canScanAny: boolean;
  scanner: {
    version: string | null;
    dbUpdatedAt: string | null;
    autoScanAfterDeploy: boolean;
  };
}

export interface ServiceSecurityResponse {
  serviceId: string;
  projectId: string;
  serviceName: string;
  image: string;
  imageDigest: string | null;
  builtFromSource: boolean;
  canWrite: boolean;
  isDeployed: boolean;
  workloadKind?: 'service' | 'compose';
  stale: boolean;
  activeScan: SecurityActiveScan | null;
  latestScan: SecurityScanSummary | null;
  lastFailedScan: SecurityFailedScan | null;
}

export interface SecurityFindingsPageResponse {
  scanId: string | null;
  items: SecurityFinding[];
  nextCursor: string | null;
  total: number;
  totalAll: number;
  fixableCount: number;
}

export interface GroupedAdvisoryCve {
  vulnerabilityId: string;
  severity: VulnerabilitySeverity;
  cvssScore: number | null;
  title: string | null;
  primaryUrl: string | null;
}

export interface GroupedSecurityAdvisory {
  id: string;
  cves: GroupedAdvisoryCve[];
  primaryVulnerabilityId: string;
  severity: VulnerabilitySeverity;
  severityRank: number;
  maxCvssScore: number | null;
  pkgType: string;
  pkgNames: string[];
  installedVersion: string;
  fixedVersion: string | null;
  hasFix: boolean;
  title: string | null;
  primaryUrl: string | null;
  findingCount: number;
}

export interface SecurityAdvisoriesPageResponse {
  scanId: string | null;
  items: GroupedSecurityAdvisory[];
  nextCursor: string | null;
  total: number;
  totalAll: number;
  fixableCount: number;
  rawTotal: number;
}

function pickHigherSeverity(a: VulnerabilitySeverity, b: VulnerabilitySeverity): VulnerabilitySeverity {
  return SEVERITY_RANK[a] <= SEVERITY_RANK[b] ? a : b;
}

function pickHigherCvss(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a >= b ? a : b;
}

function compareGroupedCves(a: GroupedAdvisoryCve, b: GroupedAdvisoryCve): number {
  const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (rankDiff !== 0) return rankDiff;
  const cvssDiff = (b.cvssScore ?? -1) - (a.cvssScore ?? -1);
  if (cvssDiff !== 0) return cvssDiff;
  return a.vulnerabilityId.localeCompare(b.vulnerabilityId);
}

/**
 * Merges redundant raw vulnerability findings into operator-actionable advisories:
 * 1) Same CVE across multiple packages sharing pkgType, installedVersion, and fixedVersion.
 * 2) Multiple CVEs sharing identical pkgType, sorted pkgNames, installedVersion, and non-null fixedVersion.
 */
export function groupSecurityFindings(findings: readonly SecurityFinding[]): GroupedSecurityAdvisory[] {
  if (findings.length === 0) return [];

  interface SingleCveGroup {
    cve: GroupedAdvisoryCve;
    pkgType: string;
    pkgNames: Set<string>;
    installedVersion: string;
    fixedVersion: string | null;
    hasFix: boolean;
    findingCount: number;
  }

  // Pass 1: deduplicate and fold multi-package hits for the same CVE + version + patch.
  const pass1Map = new Map<string, SingleCveGroup>();
  for (const finding of findings) {
    const vulnId = finding.vulnId.trim();
    const pkgType = finding.pkgType.trim();
    const pkgName = finding.pkgName.trim();
    const installedVersion = finding.installedVersion.trim();
    const fixedVersion = finding.fixedVersion && finding.fixedVersion.trim() ? finding.fixedVersion.trim() : null;
    const hasFix = Boolean(fixedVersion) || finding.hasFix;
    const title = finding.title && finding.title.trim() ? finding.title.trim() : null;
    const primaryUrl = finding.primaryUrl && finding.primaryUrl.trim() ? finding.primaryUrl.trim() : null;
    const cvssScore = finding.cvssScore ?? null;
    const key = `${vulnId}\0${pkgType}\0${installedVersion}\0${fixedVersion ?? ''}`;

    const existing = pass1Map.get(key);
    if (!existing) {
      pass1Map.set(key, {
        cve: {
          vulnerabilityId: vulnId,
          severity: finding.severity,
          cvssScore,
          title,
          primaryUrl,
        },
        pkgType,
        pkgNames: new Set(pkgName ? [pkgName] : []),
        installedVersion,
        fixedVersion,
        hasFix,
        findingCount: 1,
      });
      continue;
    }

    if (pkgName) existing.pkgNames.add(pkgName);
    existing.cve.severity = pickHigherSeverity(existing.cve.severity, finding.severity);
    existing.cve.cvssScore = pickHigherCvss(existing.cve.cvssScore, cvssScore);
    if (!existing.cve.title && title) existing.cve.title = title;
    if (!existing.cve.primaryUrl && primaryUrl) existing.cve.primaryUrl = primaryUrl;
    existing.hasFix = existing.hasFix || hasFix;
    existing.findingCount += 1;
  }

  // Pass 2: collapse distinct CVEs that share the exact same package set + installed version + non-null patch.
  interface MergedGroup {
    cvesById: Map<string, GroupedAdvisoryCve>;
    pkgType: string;
    pkgNames: string[];
    installedVersion: string;
    fixedVersion: string | null;
    hasFix: boolean;
    findingCount: number;
  }

  const pass2Map = new Map<string, MergedGroup>();
  let unpatchedSeq = 0;

  for (const group of pass1Map.values()) {
    const sortedPkgs = [...group.pkgNames].sort((a, b) => a.localeCompare(b));
    const key =
      group.fixedVersion !== null
        ? `patched\0${group.pkgType}\0${sortedPkgs.join('\u0001')}\0${group.installedVersion}\0${group.fixedVersion}`
        : `unpatched\0${unpatchedSeq++}`;

    const existing = pass2Map.get(key);
    if (!existing) {
      pass2Map.set(key, {
        cvesById: new Map([[group.cve.vulnerabilityId, group.cve]]),
        pkgType: group.pkgType,
        pkgNames: sortedPkgs,
        installedVersion: group.installedVersion,
        fixedVersion: group.fixedVersion,
        hasFix: group.hasFix,
        findingCount: group.findingCount,
      });
      continue;
    }

    const prevCve = existing.cvesById.get(group.cve.vulnerabilityId);
    if (!prevCve) {
      existing.cvesById.set(group.cve.vulnerabilityId, group.cve);
    } else {
      prevCve.severity = pickHigherSeverity(prevCve.severity, group.cve.severity);
      prevCve.cvssScore = pickHigherCvss(prevCve.cvssScore, group.cve.cvssScore);
      if (!prevCve.title && group.cve.title) prevCve.title = group.cve.title;
      if (!prevCve.primaryUrl && group.cve.primaryUrl) prevCve.primaryUrl = group.cve.primaryUrl;
    }
    existing.hasFix = existing.hasFix || group.hasFix;
    existing.findingCount += group.findingCount;
  }

  const result: GroupedSecurityAdvisory[] = [];
  for (const merged of pass2Map.values()) {
    const cves = [...merged.cvesById.values()].sort(compareGroupedCves);
    const primary = cves[0]!;
    let severity: VulnerabilitySeverity = primary.severity;
    let maxCvssScore: number | null = primary.cvssScore;
    for (let i = 1; i < cves.length; i++) {
      severity = pickHigherSeverity(severity, cves[i]!.severity);
      maxCvssScore = pickHigherCvss(maxCvssScore, cves[i]!.cvssScore);
    }
    const title = primary.title ?? cves.find((c) => c.title)?.title ?? null;
    const primaryUrl = primary.primaryUrl ?? cves.find((c) => c.primaryUrl)?.primaryUrl ?? null;
    const id = `${primary.vulnerabilityId}|${merged.pkgType}|${merged.pkgNames.join(',')}|${merged.installedVersion}|${merged.fixedVersion ?? ''}`;

    result.push({
      id,
      cves,
      primaryVulnerabilityId: primary.vulnerabilityId,
      severity,
      severityRank: SEVERITY_RANK[severity],
      maxCvssScore,
      pkgType: merged.pkgType,
      pkgNames: merged.pkgNames,
      installedVersion: merged.installedVersion,
      fixedVersion: merged.fixedVersion,
      hasFix: merged.hasFix,
      title,
      primaryUrl,
      findingCount: merged.findingCount,
    });
  }

  result.sort((a, b) => {
    const rankDiff = a.severityRank - b.severityRank;
    if (rankDiff !== 0) return rankDiff;
    const fixDiff = Number(b.hasFix) - Number(a.hasFix);
    if (fixDiff !== 0) return fixDiff;
    const cvssDiff = (b.maxCvssScore ?? -1) - (a.maxCvssScore ?? -1);
    if (cvssDiff !== 0) return cvssDiff;
    const vulnDiff = a.primaryVulnerabilityId.localeCompare(b.primaryVulnerabilityId);
    if (vulnDiff !== 0) return vulnDiff;
    const pkgDiff = a.pkgNames.join(',').localeCompare(b.pkgNames.join(','));
    if (pkgDiff !== 0) return pkgDiff;
    return a.id.localeCompare(b.id);
  });

  return result;
}

export interface SecuritySettings {
  autoScanAfterDeploy: boolean;
  scannerVersion: string | null;
  dbUpdatedAt: string | null;
  dbRefreshedAt: string | null;
}

export interface AgentSecurityScanFinding {
  severity: VulnerabilitySeverity;
  vulnId: string;
  pkgName: string;
  pkgType: string;
  installedVersion: string;
  fixedVersion: string | null;
  hasFix: boolean;
  title: string | null;
  primaryUrl: string | null;
  target: string | null;
  cvssScore: number | null;
}

export interface AgentSecurityScanResult {
  imageRef: string;
  imageDigest: string | null;
  scannedRunningImage: boolean;
  osFamily: string | null;
  osName: string | null;
  osEosl: boolean;
  scannerVersion: string | null;
  dbUpdatedAt: string | null;
  findings: AgentSecurityScanFinding[];
}

export interface AgentSecurityDbRefreshResult {
  updated: boolean;
  offlineFallback?: boolean;
  scannerVersion: string | null;
  dbUpdatedAt: string | null;
}

export function normalizeSeverity(value: unknown): VulnerabilitySeverity {
  if (typeof value !== 'string') return 'UNKNOWN';
  const upper = value.trim().toUpperCase();
  if ((VULNERABILITY_SEVERITIES as readonly string[]).includes(upper)) {
    return upper as VulnerabilitySeverity;
  }
  return 'UNKNOWN';
}

export function isServiceBuiltFromSource(service: { source?: { type?: string } }): boolean {
  return Boolean(service.source?.type && service.source.type !== 'image');
}

export function buildFindingAdvisoryUrl(vulnId: string, primaryUrl: string | null | undefined): string | null {
  if (primaryUrl) {
    const candidate = primaryUrl.trim();
    if (candidate.length <= 2048 && !/[\x00-\x1f\x7f]/.test(candidate)) {
      try {
        const parsed = new URL(candidate);
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
          return parsed.href;
        }
      } catch {
        // Fall through to deterministic NVD/GHSA fallback URL.
      }
    }
  }
  const trimmed = vulnId.trim();
  if (/^CVE-\d{4}-\d{4,}$/i.test(trimmed)) {
    return `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(trimmed.toUpperCase())}`;
  }
  if (/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(trimmed)) {
    return `https://github.com/advisories/${encodeURIComponent(trimmed)}`;
  }
  return null;
}

/**
 * RFC-4180 CSV escaping with spreadsheet formula-injection neutralization.
 * Prefixes values starting with =, +, -, @ (even after leading control chars
 * or whitespace), or starting with tab/CR, with a single quote.
 */
export function sanitizeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value).replace(/\0/g, '');
  if (/^[\x00-\x20]*[=+\-@|]|^[\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
