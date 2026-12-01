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
