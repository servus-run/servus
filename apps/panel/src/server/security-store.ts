import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { snowflakeId } from '../shared/snowflake.js';
import {
  buildFindingAdvisoryUrl,
  groupSecurityFindings,
  isServiceBuiltFromSource,
  normalizeSeverity,
  SEVERITY_RANK,
  type AgentSecurityScanFinding,
  type AgentSecurityScanResult,
  type SecurityActiveScan,
  type SecurityAdvisoriesPageResponse,
  type SecurityAdvisorySortField,
  type SecurityFailedScan,
  type SecurityFinding,
  type SecurityFindingsPageResponse,
  type SecurityOverviewFilter,
  type SecurityOverviewItem,
  type SecurityOverviewResponse,
  type SecurityScanSummary,
  type SecuritySettings,
  type SecuritySortDirection,
  type ServiceSecurityResponse,
  type VulnerabilitySeverity,
} from '../shared/security.js';
import type { Service, ServiceState } from '../shared/types.js';

const SECURITY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS security_scans (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    actor_id TEXT,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled')),
    reuse_cache INTEGER NOT NULL DEFAULT 0 CHECK(reuse_cache IN (0,1)),
    image_ref TEXT NOT NULL,
    image_digest TEXT,
    built_from_source INTEGER NOT NULL DEFAULT 0 CHECK(built_from_source IN (0,1)),
    scanned_running_image INTEGER NOT NULL DEFAULT 0 CHECK(scanned_running_image IN (0,1)),
    os_family TEXT,
    os_name TEXT,
    os_eosl INTEGER NOT NULL DEFAULT 0 CHECK(os_eosl IN (0,1)),
    critical_count INTEGER NOT NULL DEFAULT 0,
    high_count INTEGER NOT NULL DEFAULT 0,
    medium_count INTEGER NOT NULL DEFAULT 0,
    low_count INTEGER NOT NULL DEFAULT 0,
    unknown_count INTEGER NOT NULL DEFAULT 0,
    fixable_count INTEGER NOT NULL DEFAULT 0,
    total_count INTEGER NOT NULL DEFAULT 0,
    scanner_version TEXT,
    db_updated_at TEXT,
    error TEXT,
    worker_id TEXT,
    lease_until TEXT,
    recovery_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS security_scans_active_service
    ON security_scans(service_id) WHERE status IN ('queued','running');
  CREATE INDEX IF NOT EXISTS security_scans_service_status
    ON security_scans(service_id, status, finished_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS security_scans_digest_completed
    ON security_scans(image_digest, status, finished_at DESC) WHERE status = 'completed' AND image_digest IS NOT NULL;
  CREATE INDEX IF NOT EXISTS security_scans_queue
    ON security_scans(status, created_at ASC, id ASC);

  CREATE TABLE IF NOT EXISTS security_findings (
    id TEXT PRIMARY KEY,
    scan_id TEXT NOT NULL REFERENCES security_scans(id) ON DELETE CASCADE,
    severity TEXT NOT NULL CHECK(severity IN ('CRITICAL','HIGH','MEDIUM','LOW','UNKNOWN')),
    severity_rank INTEGER NOT NULL CHECK(severity_rank BETWEEN 0 AND 4),
    vuln_id TEXT NOT NULL,
    pkg_name TEXT NOT NULL,
    pkg_type TEXT NOT NULL,
    installed_version TEXT NOT NULL,
    fixed_version TEXT,
    has_fix INTEGER NOT NULL DEFAULT 0 CHECK(has_fix IN (0,1)),
    title TEXT,
    primary_url TEXT,
    target TEXT,
    cvss_score REAL
  );
  CREATE INDEX IF NOT EXISTS security_findings_scan_order
    ON security_findings(scan_id, severity_rank ASC, has_fix DESC, id ASC);
  CREATE INDEX IF NOT EXISTS security_findings_scan_fixable
    ON security_findings(scan_id, has_fix, severity_rank ASC, id ASC);

  CREATE TABLE IF NOT EXISTS security_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

const nowIso = () => new Date().toISOString();
const startupPause = new Int32Array(new SharedArrayBuffer(4));

function retryStartupLock<T>(operation: () => T): T {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return operation();
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (!/^SQLITE_(BUSY|LOCKED)/.test(code) || Date.now() >= deadline) throw error;
      Atomics.wait(startupPause, 0, 0, 20);
    }
  }
}

interface ScanRow {
  id: string;
  service_id: string;
  project_id: string;
  actor_id: string | null;
  status: SecurityScanSummary['status'];
  reuse_cache: number;
  image_ref: string;
  image_digest: string | null;
  built_from_source: number;
  scanned_running_image: number;
  os_family: string | null;
  os_name: string | null;
  os_eosl: number;
  critical_count: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  unknown_count: number;
  fixable_count: number;
  total_count: number;
  scanner_version: string | null;
  db_updated_at: string | null;
  error: string | null;
  worker_id: string | null;
  lease_until: string | null;
  recovery_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface FindingRow {
  id: string;
  scan_id: string;
  severity: VulnerabilitySeverity;
  severity_rank: number;
  vuln_id: string;
  pkg_name: string;
  pkg_type: string;
  installed_version: string;
  fixed_version: string | null;
  has_fix: number;
  title: string | null;
  primary_url: string | null;
  target: string | null;
  cvss_score: number | null;
}

export interface ClaimedSecurityScan {
  id: string;
  serviceId: string;
  projectId: string;
  imageRef: string;
  imageDigest: string | null;
  builtFromSource: boolean;
  reuseCache: boolean;
  recovered: boolean;
  workerId: string;
  leaseUntil: string;
}

export interface SecurityServiceContext extends Service {
  projectName: string;
  canWrite: boolean;
}

export interface ComposeOverviewInput {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  state: ServiceState;
  images: string[];
  canWrite: boolean;
}

function mapScanRow(row: ScanRow): SecurityScanSummary {
  return {
    id: row.id,
    serviceId: row.service_id,
    projectId: row.project_id,
    status: row.status,
    imageRef: row.image_ref,
    imageDigest: row.image_digest,
    builtFromSource: Boolean(row.built_from_source),
    scannedRunningImage: Boolean(row.scanned_running_image),
    osFamily: row.os_family,
    osName: row.os_name,
    osEosl: Boolean(row.os_eosl),
    criticalCount: row.critical_count,
    highCount: row.high_count,
    mediumCount: row.medium_count,
    lowCount: row.low_count,
    unknownCount: row.unknown_count,
    fixableCount: row.fixable_count,
    totalCount: row.total_count,
    scannerVersion: row.scanner_version,
    dbUpdatedAt: row.db_updated_at,
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function mapFindingRow(row: FindingRow): SecurityFinding {
  return {
    id: row.id,
    scanId: row.scan_id,
    severity: row.severity,
    vulnId: row.vuln_id,
    pkgName: row.pkg_name,
    pkgType: row.pkg_type,
    installedVersion: row.installed_version,
    fixedVersion: row.fixed_version,
    hasFix: Boolean(row.has_fix),
    title: row.title,
    primaryUrl: row.primary_url,
    target: row.target,
    cvssScore: row.cvss_score,
  };
}

function isScanStale(service: Service, latestScan: SecurityScanSummary | null): boolean {
  if (!latestScan) return false;
  if (service.imageDigest && service.imageDigest !== latestScan.imageDigest) {
    return true;
  }
  return false;
}

function isScanAtRisk(scan: SecurityScanSummary | null): boolean {
  if (!scan) return false;
  return scan.totalCount > 0 || scan.osEosl;
}

export function summarizeFindings(findings: readonly AgentSecurityScanFinding[]) {
  let critical = 0;
  let high = 0;
  let medium = 0;
  let low = 0;
  let unknown = 0;
  let fixable = 0;
  for (const item of findings) {
    const sev = normalizeSeverity(item.severity);
    if (sev === 'CRITICAL') critical += 1;
    else if (sev === 'HIGH') high += 1;
    else if (sev === 'MEDIUM') medium += 1;
    else if (sev === 'LOW') low += 1;
    else unknown += 1;
    if (item.hasFix || Boolean(item.fixedVersion && item.fixedVersion.trim())) fixable += 1;
  }
  return {
    critical,
    high,
    medium,
    low,
    unknown,
    fixable,
    total: findings.length,
  };
}

/**
 * Disposable vulnerability scan store kept separately from panel.sqlite so
 * schema v9 and installation snapshot semantics remain untouched. Restored
 * installations start with an empty vulnerability cache and rescan running images.
 */
export class SecurityStore {
  readonly db: Database.Database;

  constructor(readonly dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const dbPath = join(dataDir, 'security.sqlite');
    this.db = new Database(dbPath);
    try { chmodSync(dbPath, 0o600); } catch { /* ignore on unsupported fs */ }
    this.db.pragma('busy_timeout = 5000');
    retryStartupLock(() => this.db.pragma('journal_mode = WAL'));
    this.db.pragma('foreign_keys = ON');
    retryStartupLock(() => {
      this.db.exec(SECURITY_SCHEMA_SQL);
      const cols = new Set((this.db.prepare('PRAGMA table_info(security_scans)').all() as { name: string }[]).map((c) => c.name));
      if (!cols.has('recovery_count')) {
        this.db.exec('ALTER TABLE security_scans ADD COLUMN recovery_count INTEGER NOT NULL DEFAULT 0');
      }
    });
  }

  close() {
    this.db.close();
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM security_meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  private setMeta(key: string, value: string) {
    this.db.prepare(
      'INSERT INTO security_meta(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    ).run(key, value, nowIso());
  }

  getSettings(): SecuritySettings {
    return {
      autoScanAfterDeploy: this.getMeta('auto_scan_after_deploy') === '1',
      scannerVersion: this.getMeta('scanner_version'),
      dbUpdatedAt: this.getMeta('db_updated_at'),
      dbRefreshedAt: this.getMeta('db_refreshed_at'),
    };
  }

  isAutoScanAfterDeployEnabled(): boolean {
    return this.getMeta('auto_scan_after_deploy') === '1';
  }

  setAutoScanAfterDeploy(enabled: boolean): SecuritySettings {
    this.setMeta('auto_scan_after_deploy', enabled ? '1' : '0');
    return this.getSettings();
  }

  recordScannerMeta(meta: { scannerVersion?: string | null; dbUpdatedAt?: string | null; dbRefreshedAt?: string | null }) {
    if (meta.scannerVersion) this.setMeta('scanner_version', meta.scannerVersion);
    if (meta.dbUpdatedAt) this.setMeta('db_updated_at', meta.dbUpdatedAt);
    if (meta.dbRefreshedAt) this.setMeta('db_refreshed_at', meta.dbRefreshedAt);
  }

  enqueueScan(
    service: Service,
    actorId: string | null,
    options: { reuseCache?: boolean } = {},
  ): { scan: SecurityScanSummary; alreadyActive: boolean } {
    return this.db.transaction(() => {
      const existing = this.db.prepare(
        "SELECT * FROM security_scans WHERE service_id = ? AND status IN ('queued','running') LIMIT 1",
      ).get(service.id) as ScanRow | undefined;
      if (existing) {
        return { scan: mapScanRow(existing), alreadyActive: true };
      }
      const id = snowflakeId();
      const ts = nowIso();
      const builtFromSource = isServiceBuiltFromSource(service) ? 1 : 0;
      const reuseCache = options.reuseCache ? 1 : 0;
      this.db.prepare(`
        INSERT INTO security_scans (
          id, service_id, project_id, actor_id, status, reuse_cache,
          image_ref, image_digest, built_from_source, created_at
        ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
      `).run(
        id,
        service.id,
        service.projectId,
        actorId,
        reuseCache,
        service.image,
        service.imageDigest ?? null,
        builtFromSource,
        ts,
      );
      const inserted = this.db.prepare('SELECT * FROM security_scans WHERE id = ?').get(id) as ScanRow;
      return { scan: mapScanRow(inserted), alreadyActive: false };
    }).immediate();
  }

  enqueueScanMany(
    services: readonly Service[],
    actorId: string | null,
    options: { reuseCache?: boolean } = {},
  ): { queued: number; alreadyActive: number; scanIds: string[] } {
    return this.db.transaction(() => {
      let queued = 0;
      let alreadyActive = 0;
      const scanIds: string[] = [];
      const checkActive = this.db.prepare(
        "SELECT id FROM security_scans WHERE service_id = ? AND status IN ('queued','running') LIMIT 1",
      );
      const insertScan = this.db.prepare(`
        INSERT INTO security_scans (
          id, service_id, project_id, actor_id, status, reuse_cache,
          image_ref, image_digest, built_from_source, created_at
        ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
      `);
      const reuseCache = options.reuseCache ? 1 : 0;
      const ts = nowIso();
      for (const service of services) {
        if (service.deletedAt) continue;
        const active = checkActive.get(service.id) as { id: string } | undefined;
        if (active) {
          alreadyActive += 1;
          continue;
        }
        const id = snowflakeId();
        insertScan.run(
          id,
          service.id,
          service.projectId,
          actorId,
          reuseCache,
          service.image,
          service.imageDigest ?? null,
          isServiceBuiltFromSource(service) ? 1 : 0,
          ts,
        );
        queued += 1;
        scanIds.push(id);
      }
      return { queued, alreadyActive, scanIds };
    }).immediate();
  }

  cancelPendingScans(allowedServiceIds?: ReadonlySet<string>): { cancelled: number } {
    return this.db.transaction(() => {
      const ts = nowIso();
      if (!allowedServiceIds) {
        const res = this.db.prepare(
          "UPDATE security_scans SET status = 'cancelled', error = 'Cancelled before execution', finished_at = ?, lease_until = NULL WHERE status = 'queued'",
        ).run(ts);
        return { cancelled: res.changes };
      }
      if (allowedServiceIds.size === 0) return { cancelled: 0 };
      let cancelled = 0;
      const stmt = this.db.prepare(
        "UPDATE security_scans SET status = 'cancelled', error = 'Cancelled before execution', finished_at = ?, lease_until = NULL WHERE status = 'queued' AND service_id = ?",
      );
      for (const serviceId of allowedServiceIds) {
        cancelled += stmt.run(ts, serviceId).changes;
      }
      return { cancelled };
    }).immediate();
  }

  claimNextScan(workerId: string, leaseMs: number): ClaimedSecurityScan | null {
    return this.db.transaction(() => {
      const current = nowIso();
      for (;;) {
        const row = this.db.prepare(`
          SELECT * FROM security_scans
          WHERE status = 'queued' OR (status = 'running' AND lease_until <= ?)
          ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, created_at ASC, id ASC
          LIMIT 1
        `).get(current) as ScanRow | undefined;
        if (!row) return null;
        const recovered = row.status === 'running';
        if (recovered && (row.recovery_count ?? 0) >= 2) {
          this.db.prepare(
            "UPDATE security_scans SET status = 'failed', error = 'Vulnerability scan exceeded recovery retries after unexpected interruption.', lease_until = NULL, finished_at = ? WHERE id = ?",
          ).run(current, row.id);
          continue;
        }
        const until = new Date(Date.now() + leaseMs).toISOString();
        const startedAt = row.started_at ?? current;
        this.db.prepare(
          "UPDATE security_scans SET status = 'running', worker_id = ?, lease_until = ?, started_at = ?, recovery_count = recovery_count + ? WHERE id = ?",
        ).run(workerId, until, startedAt, recovered ? 1 : 0, row.id);
        return {
          id: row.id,
          serviceId: row.service_id,
          projectId: row.project_id,
          imageRef: row.image_ref,
          imageDigest: row.image_digest,
          builtFromSource: Boolean(row.built_from_source),
          reuseCache: Boolean(row.reuse_cache),
          recovered,
          workerId,
          leaseUntil: until,
        };
      }
    }).immediate();
  }

  requeueAbortedScan(scanId: string, workerId: string): boolean {
    return this.db.prepare(
      "UPDATE security_scans SET status = 'queued', worker_id = NULL, lease_until = NULL, started_at = NULL WHERE id = ? AND worker_id = ? AND status = 'running'",
    ).run(scanId, workerId).changes === 1;
  }

  renewScanLease(scanId: string, workerId: string, leaseMs: number): boolean {
    const until = new Date(Date.now() + leaseMs).toISOString();
    return this.db.prepare(
      "UPDATE security_scans SET lease_until = ? WHERE id = ? AND worker_id = ? AND status = 'running' AND lease_until > ?",
    ).run(until, scanId, workerId, nowIso()).changes === 1;
  }

  private ownsRunningScan(scanId: string, workerId: string): boolean {
    return Boolean(
      this.db.prepare(
        "SELECT 1 FROM security_scans WHERE id = ? AND worker_id = ? AND status = 'running' AND lease_until > ?",
      ).get(scanId, workerId, nowIso()),
    );
  }

  findReusableCompletedScan(
    imageDigest: string | null | undefined,
    maxAgeMs: number,
    expectedDbUpdatedAt: string | null,
  ): SecurityScanSummary | null {
    if (!imageDigest || !imageDigest.trim() || !expectedDbUpdatedAt) return null;
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const row = this.db.prepare(`
      SELECT * FROM security_scans
      WHERE image_digest = ?
        AND status = 'completed'
        AND finished_at IS NOT NULL
        AND finished_at >= ?
        AND db_updated_at = ?
        AND (total_count = 0 OR EXISTS (SELECT 1 FROM security_findings f WHERE f.scan_id = security_scans.id))
      ORDER BY finished_at DESC, id DESC
      LIMIT 1
    `).get(imageDigest, cutoff, expectedDbUpdatedAt) as ScanRow | undefined;
    return row ? mapScanRow(row) : null;
  }

  private pruneOlderFindingsForService(serviceId: string, keepScanId: string) {
    // Delete findings belonging to older scans for this service so disk stays bounded.
    this.db.prepare(`
      DELETE FROM security_findings
      WHERE scan_id IN (
        SELECT id FROM security_scans
        WHERE service_id = ? AND id != ?
      )
    `).run(serviceId, keepScanId);
    // Keep only the 5 most recent historical scan rows per service (excluding active ones).
    this.db.prepare(`
      DELETE FROM security_scans
      WHERE service_id = ?
        AND id != ?
        AND status NOT IN ('queued','running')
        AND id NOT IN (
          SELECT id FROM security_scans
          WHERE service_id = ? AND status NOT IN ('queued','running')
          ORDER BY COALESCE(finished_at, created_at) DESC, id DESC
          LIMIT 5
        )
    `).run(serviceId, keepScanId, serviceId);
  }

  completeScanFromReuse(
    scanId: string,
    workerId: string,
    sourceScanId: string,
    meta: { imageRef: string; scannedRunningImage: boolean },
  ): boolean {
    return this.db.transaction(() => {
      if (!this.ownsRunningScan(scanId, workerId)) return false;
      const target = this.db.prepare('SELECT * FROM security_scans WHERE id = ?').get(scanId) as ScanRow | undefined;
      const source = this.db.prepare("SELECT * FROM security_scans WHERE id = ? AND status = 'completed'").get(sourceScanId) as ScanRow | undefined;
      if (!target || !source) return false;

      const sourceFindings = this.db.prepare(
        'SELECT severity, severity_rank, vuln_id, pkg_name, pkg_type, installed_version, fixed_version, has_fix, title, primary_url, target, cvss_score FROM security_findings WHERE scan_id = ?',
      ).all(sourceScanId) as Omit<FindingRow, 'id' | 'scan_id'>[];

      // Refuse reuse if the source scan's findings were already pruned or incomplete.
      if (sourceFindings.length !== source.total_count) return false;

      const insertFinding = this.db.prepare(`
        INSERT INTO security_findings (
          id, scan_id, severity, severity_rank, vuln_id, pkg_name, pkg_type,
          installed_version, fixed_version, has_fix, title, primary_url, target, cvss_score
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const f of sourceFindings) {
        insertFinding.run(
          snowflakeId(),
          scanId,
          f.severity,
          f.severity_rank,
          f.vuln_id,
          f.pkg_name,
          f.pkg_type,
          f.installed_version,
          f.fixed_version,
          f.has_fix,
          f.title,
          f.primary_url,
          f.target,
          f.cvss_score,
        );
      }

      const ts = nowIso();
      this.db.prepare(`
        UPDATE security_scans SET
          status = 'completed',
          image_ref = ?,
          image_digest = ?,
          scanned_running_image = ?,
          os_family = ?,
          os_name = ?,
          os_eosl = ?,
          critical_count = ?,
          high_count = ?,
          medium_count = ?,
          low_count = ?,
          unknown_count = ?,
          fixable_count = ?,
          total_count = ?,
          scanner_version = ?,
          db_updated_at = ?,
          error = NULL,
          lease_until = NULL,
          finished_at = ?
        WHERE id = ?
      `).run(
        meta.imageRef || source.image_ref,
        source.image_digest,
        meta.scannedRunningImage ? 1 : 0,
        source.os_family,
        source.os_name,
        source.os_eosl,
        source.critical_count,
        source.high_count,
        source.medium_count,
        source.low_count,
        source.unknown_count,
        source.fixable_count,
        source.total_count,
        source.scanner_version,
        source.db_updated_at,
        ts,
        scanId,
      );

      this.pruneOlderFindingsForService(target.service_id, scanId);
      return true;
    }).immediate();
  }

  completeScan(scanId: string, workerId: string, result: AgentSecurityScanResult): boolean {
    return this.db.transaction(() => {
      if (!this.ownsRunningScan(scanId, workerId)) return false;
      const target = this.db.prepare('SELECT * FROM security_scans WHERE id = ?').get(scanId) as ScanRow | undefined;
      if (!target) return false;
      this.writeScanFindingsAndComplete(scanId, target.service_id, result, nowIso());
      return true;
    }).immediate();
  }

  recordDirectCompletedScan(
    serviceId: string,
    projectId: string,
    actorId: string | null,
    result: AgentSecurityScanResult,
  ): SecurityScanSummary {
    return this.db.transaction(() => {
      const id = snowflakeId();
      const ts = nowIso();
      this.db.prepare(`
        INSERT INTO security_scans (
          id, service_id, project_id, actor_id, status, reuse_cache,
          image_ref, image_digest, built_from_source, created_at, started_at
        ) VALUES (?, ?, ?, ?, 'running', 0, ?, ?, 0, ?, ?)
      `).run(
        id,
        serviceId,
        projectId,
        actorId,
        result.imageRef,
        result.imageDigest,
        ts,
        ts,
      );
      this.writeScanFindingsAndComplete(id, serviceId, result, ts);
      const row = this.db.prepare('SELECT * FROM security_scans WHERE id = ?').get(id) as ScanRow;
      return mapScanRow(row);
    }).immediate();
  }

  private writeScanFindingsAndComplete(
    scanId: string,
    serviceId: string,
    result: AgentSecurityScanResult,
    finishedAt: string,
  ) {
    const counts = summarizeFindings(result.findings);
    const insertFinding = this.db.prepare(`
      INSERT INTO security_findings (
        id, scan_id, severity, severity_rank, vuln_id, pkg_name, pkg_type,
        installed_version, fixed_version, has_fix, title, primary_url, target, cvss_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of result.findings) {
      const severity = normalizeSeverity(item.severity);
      const fixedVersion = item.fixedVersion && item.fixedVersion.trim() ? item.fixedVersion.trim() : null;
      const hasFix = item.hasFix || Boolean(fixedVersion) ? 1 : 0;
      insertFinding.run(
        snowflakeId(),
        scanId,
        severity,
        SEVERITY_RANK[severity],
        item.vulnId.slice(0, 128),
        item.pkgName.slice(0, 256),
        (item.pkgType || 'os').slice(0, 64),
        item.installedVersion.slice(0, 256),
        fixedVersion ? fixedVersion.slice(0, 512) : null,
        hasFix,
        item.title ? item.title.slice(0, 500) : null,
        buildFindingAdvisoryUrl(item.vulnId, item.primaryUrl),
        item.target ? item.target.slice(0, 256) : null,
        typeof item.cvssScore === 'number' && Number.isFinite(item.cvssScore) ? item.cvssScore : null,
      );
    }

    this.db.prepare(`
      UPDATE security_scans SET
        status = 'completed',
        image_ref = ?,
        image_digest = ?,
        scanned_running_image = ?,
        os_family = ?,
        os_name = ?,
        os_eosl = ?,
        critical_count = ?,
        high_count = ?,
        medium_count = ?,
        low_count = ?,
        unknown_count = ?,
        fixable_count = ?,
        total_count = ?,
        scanner_version = ?,
        db_updated_at = ?,
        error = NULL,
        lease_until = NULL,
        finished_at = ?
      WHERE id = ?
    `).run(
      result.imageRef,
      result.imageDigest,
      result.scannedRunningImage ? 1 : 0,
      result.osFamily,
      result.osName,
      result.osEosl ? 1 : 0,
      counts.critical,
      counts.high,
      counts.medium,
      counts.low,
      counts.unknown,
      counts.fixable,
      counts.total,
      result.scannerVersion,
      result.dbUpdatedAt,
      finishedAt,
      scanId,
    );

    if (result.scannerVersion) this.setMeta('scanner_version', result.scannerVersion);
    if (result.dbUpdatedAt) this.setMeta('db_updated_at', result.dbUpdatedAt);
    this.pruneOlderFindingsForService(serviceId, scanId);
  }

  /** Direct completed-scan writer for sandbox seeding and tests. */
  recordCompletedScanDirect(input: {
    serviceId: string;
    projectId: string;
    builtFromSource: boolean;
    finishedAt?: string;
    result: AgentSecurityScanResult;
  }): SecurityScanSummary {
    return this.db.transaction(() => {
      const id = snowflakeId();
      const finishedAt = input.finishedAt ?? nowIso();
      const startedAt = new Date(Date.parse(finishedAt) - 12_000).toISOString();
      this.db.prepare(`
        INSERT INTO security_scans (
          id, service_id, project_id, actor_id, status, reuse_cache,
          image_ref, image_digest, built_from_source, created_at, started_at
        ) VALUES (?, ?, ?, NULL, 'running', 0, ?, ?, ?, ?, ?)
      `).run(
        id,
        input.serviceId,
        input.projectId,
        input.result.imageRef,
        input.result.imageDigest,
        input.builtFromSource ? 1 : 0,
        startedAt,
        startedAt,
      );
      this.writeScanFindingsAndComplete(id, input.serviceId, input.result, finishedAt);
      const row = this.db.prepare('SELECT * FROM security_scans WHERE id = ?').get(id) as ScanRow;
      return mapScanRow(row);
    }).immediate();
  }

  failScan(scanId: string, workerId: string, error: string): boolean {
    return this.db.transaction(() => {
      if (!this.ownsRunningScan(scanId, workerId)) return false;
      const target = this.db.prepare('SELECT service_id FROM security_scans WHERE id = ?').get(scanId) as { service_id: string } | undefined;
      this.db.prepare(
        "UPDATE security_scans SET status = 'failed', error = ?, lease_until = NULL, finished_at = ? WHERE id = ?",
      ).run(error.slice(0, 2000), nowIso(), scanId);
      if (target) {
        this.db.prepare(`
          DELETE FROM security_scans
          WHERE service_id = ?
            AND status IN ('failed','cancelled')
            AND id NOT IN (
              SELECT id FROM security_scans
              WHERE service_id = ? AND status IN ('failed','cancelled')
              ORDER BY COALESCE(finished_at, created_at) DESC, id DESC
              LIMIT 5
            )
        `).run(target.service_id, target.service_id);
      }
      return true;
    }).immediate();
  }

  private latestCompletedScanRow(serviceId: string): ScanRow | undefined {
    return this.db.prepare(`
      SELECT * FROM security_scans
      WHERE service_id = ? AND status = 'completed'
      ORDER BY finished_at DESC, id DESC
      LIMIT 1
    `).get(serviceId) as ScanRow | undefined;
  }

  private activeScanRow(serviceId: string): ScanRow | undefined {
    return this.db.prepare(`
      SELECT * FROM security_scans
      WHERE service_id = ? AND status IN ('queued','running')
      LIMIT 1
    `).get(serviceId) as ScanRow | undefined;
  }

  private latestFailedScanAfter(serviceId: string, completedFinishedAt: string | null): SecurityFailedScan | null {
    const row = this.db.prepare(`
      SELECT id, error, finished_at FROM security_scans
      WHERE service_id = ? AND status = 'failed' AND finished_at IS NOT NULL
      ORDER BY finished_at DESC, id DESC
      LIMIT 1
    `).get(serviceId) as { id: string; error: string | null; finished_at: string } | undefined;
    if (!row) return null;
    if (completedFinishedAt && row.finished_at <= completedFinishedAt) return null;
    return {
      id: row.id,
      error: row.error || 'Vulnerability scan failed.',
      finishedAt: row.finished_at,
    };
  }

  getServiceSecurity(service: Service, canWrite: boolean): ServiceSecurityResponse {
    return this.db.transaction(() => {
      const active = this.activeScanRow(service.id);
      const completedRow = this.latestCompletedScanRow(service.id);
      const latestScan = completedRow ? mapScanRow(completedRow) : null;
      const lastFailedScan = this.latestFailedScanAfter(service.id, latestScan?.finishedAt ?? null);
      return {
        serviceId: service.id,
        projectId: service.projectId,
        serviceName: service.name,
        image: service.image,
        imageDigest: service.imageDigest ?? null,
        builtFromSource: isServiceBuiltFromSource(service),
        canWrite,
        isDeployed: service.deployedRevision !== null || Boolean(service.imageDigest),
        stale: isScanStale(service, latestScan),
        activeScan: active
          ? { id: active.id, status: active.status as 'queued' | 'running', createdAt: active.created_at, startedAt: active.started_at }
          : null,
        latestScan,
        lastFailedScan,
      };
    })();
  }

  listOverview(
    services: readonly SecurityServiceContext[],
    options: {
      filter?: SecurityOverviewFilter;
      q?: string;
      limit?: number;
      cursor?: string;
      composeWorkloads?: readonly ComposeOverviewInput[];
    } = {},
  ): SecurityOverviewResponse {
    return this.db.transaction(() => {
      const limit = Math.min(100, Math.max(1, options.limit ?? 50));
      const composeWorkloads = options.composeWorkloads ?? [];
      const serviceIds = new Set([
        ...services.map((s) => s.id),
        ...composeWorkloads.map((c) => c.id),
      ]);

      const activeByService = new Map<string, SecurityActiveScan>();
      const latestByService = new Map<string, SecurityScanSummary>();
      const failedByService = new Map<string, SecurityFailedScan>();

      if (serviceIds.size > 0) {
        const activeRows = this.db.prepare(
          "SELECT id, service_id, status, created_at, started_at FROM security_scans WHERE status IN ('queued','running')",
        ).all() as Array<{ id: string; service_id: string; status: 'queued' | 'running'; created_at: string; started_at: string | null }>;
        for (const row of activeRows) {
          if (serviceIds.has(row.service_id)) {
            activeByService.set(row.service_id, {
              id: row.id,
              status: row.status,
              createdAt: row.created_at,
              startedAt: row.started_at,
            });
          }
        }

        // SQLite 3.25+ window function gives latest completed scan per service in one pass.
        const completedRows = this.db.prepare(`
          SELECT * FROM (
            SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.service_id ORDER BY s.finished_at DESC, s.id DESC) AS rn
            FROM security_scans s
            WHERE s.status = 'completed'
          ) WHERE rn = 1
        `).all() as ScanRow[];
        for (const row of completedRows) {
          if (serviceIds.has(row.service_id)) {
            latestByService.set(row.service_id, mapScanRow(row));
          }
        }

        const failedRows = this.db.prepare(`
          SELECT id, service_id, error, finished_at FROM (
            SELECT id, service_id, error, finished_at,
              ROW_NUMBER() OVER (PARTITION BY service_id ORDER BY finished_at DESC, id DESC) AS rn
            FROM security_scans
            WHERE status = 'failed' AND finished_at IS NOT NULL
          ) WHERE rn = 1
        `).all() as Array<{ id: string; service_id: string; error: string | null; finished_at: string }>;
        for (const row of failedRows) {
          if (!serviceIds.has(row.service_id)) continue;
          const completed = latestByService.get(row.service_id);
          if (completed?.finishedAt && row.finished_at <= completed.finishedAt) continue;
          failedByService.set(row.service_id, {
            id: row.id,
            error: row.error || 'Vulnerability scan failed.',
            finishedAt: row.finished_at,
          });
        }
      }

      let atRiskCount = 0;
      let cleanCount = 0;
      let unscannedCount = 0;
      let totalCritical = 0;
      let totalHigh = 0;
      let totalMedium = 0;
      let totalLow = 0;
      let totalUnknown = 0;
      let totalUnsupportedOs = 0;
      let scannedServices = 0;
      let queuedCount = 0;
      let runningCount = 0;

      const serviceItems: SecurityOverviewItem[] = services.map((service) => {
        const latestScan = latestByService.get(service.id) ?? null;
        const activeScan = activeByService.get(service.id) ?? null;
        const lastFailedScan = failedByService.get(service.id) ?? null;

        if (activeScan?.status === 'queued') queuedCount += 1;
        else if (activeScan?.status === 'running') runningCount += 1;

        if (latestScan) {
          scannedServices += 1;
          totalCritical += latestScan.criticalCount;
          totalHigh += latestScan.highCount;
          totalMedium += latestScan.mediumCount;
          totalLow += latestScan.lowCount;
          totalUnknown += latestScan.unknownCount;
          if (latestScan.osEosl) totalUnsupportedOs += 1;
          if (isScanAtRisk(latestScan)) atRiskCount += 1;
          else cleanCount += 1;
        } else {
          unscannedCount += 1;
        }

        return {
          serviceId: service.id,
          projectId: service.projectId,
          projectName: service.projectName,
          serviceName: service.name,
          serviceKind: service.kind ?? 'app',
          serviceState: service.state,
          image: service.image,
          imageDigest: service.imageDigest ?? null,
          builtFromSource: isServiceBuiltFromSource(service),
          canWrite: service.canWrite,
          isDeployed: service.deployedRevision !== null || Boolean(service.imageDigest),
          workloadKind: 'service',
          stale: isScanStale(service, latestScan),
          activeScan,
          latestScan,
          lastFailedScan,
        };
      });

      const composeItems: SecurityOverviewItem[] = composeWorkloads.map((workload) => {
        const latestScan = latestByService.get(workload.id) ?? null;
        const activeScan = activeByService.get(workload.id) ?? null;
        const lastFailedScan = failedByService.get(workload.id) ?? null;

        if (activeScan?.status === 'queued') queuedCount += 1;
        else if (activeScan?.status === 'running') runningCount += 1;

        if (latestScan) {
          scannedServices += 1;
          totalCritical += latestScan.criticalCount;
          totalHigh += latestScan.highCount;
          totalMedium += latestScan.mediumCount;
          totalLow += latestScan.lowCount;
          totalUnknown += latestScan.unknownCount;
          if (latestScan.osEosl) totalUnsupportedOs += 1;
          if (isScanAtRisk(latestScan)) atRiskCount += 1;
          else cleanCount += 1;
        } else {
          unscannedCount += 1;
        }

        return {
          serviceId: workload.id,
          projectId: workload.projectId,
          projectName: workload.projectName,
          serviceName: workload.name,
          serviceKind: 'app',
          serviceState: workload.state,
          image: workload.images.join(', ') || 'Compose stack',
          imageDigest: null,
          builtFromSource: workload.images.length === 0,
          canWrite: workload.canWrite,
          isDeployed: workload.state === 'running' || workload.images.length > 0,
          workloadKind: 'compose',
          stale: false,
          activeScan,
          latestScan,
          lastFailedScan,
        };
      });

      const allItems: SecurityOverviewItem[] = [...serviceItems, ...composeItems];

      const filter = options.filter ?? 'all';
      const needle = options.q?.trim().toLowerCase() ?? '';

      const filtered = allItems.filter((item) => {
        if (filter === 'at_risk' && !isScanAtRisk(item.latestScan)) return false;
        if (filter === 'clean' && (!item.latestScan || isScanAtRisk(item.latestScan))) return false;
        if (filter === 'unscanned' && item.latestScan !== null) return false;
        if (filter === 'eosl' && !item.latestScan?.osEosl) return false;
        if (needle) {
          const hay = `${item.projectName} / ${item.serviceName} ${item.image} ${item.imageDigest ?? ''} ${item.latestScan?.osName ?? ''} ${item.latestScan?.osFamily ?? ''}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });

      filtered.sort((a, b) => {
        const ac = a.latestScan?.criticalCount ?? -1;
        const bc = b.latestScan?.criticalCount ?? -1;
        if (ac !== bc) return bc - ac;
        const ah = a.latestScan?.highCount ?? -1;
        const bh = b.latestScan?.highCount ?? -1;
        if (ah !== bh) return bh - ah;
        const ae = a.latestScan?.osEosl ? 1 : 0;
        const be = b.latestScan?.osEosl ? 1 : 0;
        if (ae !== be) return be - ae;
        const at = a.latestScan?.totalCount ?? -1;
        const bt = b.latestScan?.totalCount ?? -1;
        if (at !== bt) return bt - at;
        const aa = a.activeScan ? (a.activeScan.status === 'running' ? 2 : 1) : 0;
        const ba = b.activeScan ? (b.activeScan.status === 'running' ? 2 : 1) : 0;
        if (aa !== ba) return ba - aa;
        const ascan = a.latestScan ? 1 : 0;
        const bscan = b.latestScan ? 1 : 0;
        if (ascan !== bscan) return bscan - ascan;
        const projCmp = a.projectName.localeCompare(b.projectName, undefined, { sensitivity: 'base' });
        if (projCmp !== 0) return projCmp;
        const nameCmp = a.serviceName.localeCompare(b.serviceName, undefined, { sensitivity: 'base' });
        if (nameCmp !== 0) return nameCmp;
        return a.serviceId.localeCompare(b.serviceId);
      });

      let offset = 0;
      if (options.cursor && /^\d+$/.test(options.cursor)) {
        offset = Math.min(filtered.length, Number(options.cursor));
      }
      const pageItems = filtered.slice(offset, offset + limit);
      const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null;
      const settings = this.getSettings();

      return {
        items: pageItems,
        nextCursor,
        total: filtered.length,
        counts: {
          all: allItems.length,
          atRisk: atRiskCount,
          clean: cleanCount,
          unscanned: unscannedCount,
        },
        totals: {
          critical: totalCritical,
          high: totalHigh,
          medium: totalMedium,
          low: totalLow,
          unknown: totalUnknown,
          unsupportedOs: totalUnsupportedOs,
          scannedServices,
          totalServices: allItems.length,
        },
        queue: {
          queued: queuedCount,
          running: runningCount,
          activeTotal: queuedCount + runningCount,
        },
        canScanAny: allItems.some((item) => item.canWrite),
        scanner: {
          version: settings.scannerVersion,
          dbUpdatedAt: settings.dbUpdatedAt,
          autoScanAfterDeploy: settings.autoScanAfterDeploy,
        },
      };
    })();
  }

  private buildFindingsFilter(
    scanId: string,
    options: { severity?: VulnerabilitySeverity; fixableOnly?: boolean; q?: string },
  ) {
    const where: string[] = ['scan_id = ?'];
    const params: unknown[] = [scanId];
    if (options.severity) {
      where.push('severity = ?');
      params.push(options.severity);
    }
    if (options.fixableOnly) {
      where.push('has_fix = 1');
    }
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      const like = `%${needle.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(`(
        LOWER(vuln_id) LIKE ? ESCAPE '\\'
        OR LOWER(pkg_name) LIKE ? ESCAPE '\\'
        OR LOWER(installed_version) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(fixed_version, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(title, '')) LIKE ? ESCAPE '\\'
      )`);
      for (let i = 0; i < 5; i += 1) params.push(like);
    }
    return { where, params };
  }

  private parseFindingsCursor(cursor: string | undefined, expectedScanId: string): { rank: number; hasFix: number; id: string } | null {
    if (!cursor) return null;
    const parts = cursor.split('|');
    if (parts.length === 4) {
      const [cursorScanId, rankStr, fixStr, id] = parts;
      if (cursorScanId !== expectedScanId) return null;
      if (/^[0-4]$/.test(rankStr!) && /^[01]$/.test(fixStr!) && id) {
        return { rank: Number(rankStr), hasFix: Number(fixStr), id };
      }
      return null;
    }
    if (parts.length === 3 && /^[0-4]$/.test(parts[0]!) && /^[01]$/.test(parts[1]!) && parts[2]) {
      return { rank: Number(parts[0]), hasFix: Number(parts[1]), id: parts[2] };
    }
    return null;
  }

  listAdvisoriesPage(
    serviceId: string,
    options: {
      severity?: VulnerabilitySeverity;
      fixableOnly?: boolean;
      q?: string;
      sortBy?: SecurityAdvisorySortField;
      sortDir?: SecuritySortDirection;
      limit?: number;
      cursor?: string;
    } = {},
  ): SecurityAdvisoriesPageResponse {
    return this.db.transaction(() => {
      // Pin to cursor's scanId when still present so mid-scroll rescans never splice rows.
      const cursorParts = options.cursor ? options.cursor.split('|') : [];
      const cursorScanId = cursorParts.length === 2 ? cursorParts[0]! : null;
      const parsedOffset = cursorParts.length === 2 ? Number(cursorParts[1]) : 0;
      const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
      const pinned = cursorScanId
        ? (this.db.prepare("SELECT * FROM security_scans WHERE id = ? AND service_id = ? AND status = 'completed'").get(cursorScanId, serviceId) as ScanRow | undefined)
        : undefined;
      const latest = pinned ?? this.latestCompletedScanRow(serviceId);
      if (!latest) {
        return { scanId: null, items: [], nextCursor: null, total: 0, totalAll: 0, fixableCount: 0, rawTotal: 0 };
      }

      const limit = Math.min(200, Math.max(1, options.limit ?? 50));
      const allRows = this.db
        .prepare('SELECT * FROM security_findings WHERE scan_id = ?')
        .all(latest.id) as FindingRow[];
      const groupedAll = groupSecurityFindings(allRows.map(mapFindingRow));
      const totalAll = groupedAll.length;
      const fixableCount = groupedAll.filter((item) => item.hasFix).length;
      const rawTotal = latest.total_count;

      const needle = options.q ? options.q.trim().toLowerCase() : '';
      const hasFilter = Boolean(options.severity || options.fixableOnly || needle);
      const filtered = hasFilter
        ? groupedAll.filter((item) => {
            if (options.fixableOnly && !item.hasFix) return false;
            if (options.severity && item.severity !== options.severity && !item.cves.some((c) => c.severity === options.severity)) {
              return false;
            }
            if (needle) {
              const matches =
                item.primaryVulnerabilityId.toLowerCase().includes(needle) ||
                item.installedVersion.toLowerCase().includes(needle) ||
                (item.fixedVersion ? item.fixedVersion.toLowerCase().includes(needle) : false) ||
                item.pkgNames.some((pkg) => pkg.toLowerCase().includes(needle)) ||
                item.cves.some(
                  (c) =>
                    c.vulnerabilityId.toLowerCase().includes(needle) ||
                    (c.title ? c.title.toLowerCase().includes(needle) : false),
                );
              if (!matches) return false;
            }
            return true;
          })
        : groupedAll;

      let ordered = filtered;
      if (options.sortBy) {
        const sortBy = options.sortBy;
        const dir = options.sortDir ?? (sortBy === 'severity' || sortBy === 'cvss' || sortBy === 'cves' ? 'desc' : 'asc');
        const factor = dir === 'asc' ? 1 : -1;
        const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
        ordered = [...filtered].sort((a, b) => {
          let cmp = 0;
          if (sortBy === 'severity') {
            cmp = (b.severityRank - a.severityRank) * factor;
          } else if (sortBy === 'cvss') {
            if (a.maxCvssScore === null && b.maxCvssScore !== null) return 1;
            if (b.maxCvssScore === null && a.maxCvssScore !== null) return -1;
            cmp = ((a.maxCvssScore ?? 0) - (b.maxCvssScore ?? 0)) * factor;
          } else if (sortBy === 'cves') {
            cmp = (a.cves.length - b.cves.length) * factor;
          } else if (sortBy === 'package') {
            cmp = collator.compare(a.pkgNames.join(', '), b.pkgNames.join(', ')) * factor;
          } else if (sortBy === 'patch') {
            if (!a.fixedVersion && b.fixedVersion) return 1;
            if (a.fixedVersion && !b.fixedVersion) return -1;
            cmp = collator.compare(a.fixedVersion ?? '', b.fixedVersion ?? '') * factor;
          }
          if (cmp !== 0) return cmp;
          const rankTie = a.severityRank - b.severityRank;
          if (rankTie !== 0) return rankTie;
          const cvssTie = (b.maxCvssScore ?? -1) - (a.maxCvssScore ?? -1);
          if (cvssTie !== 0) return cvssTie;
          return collator.compare(a.primaryVulnerabilityId, b.primaryVulnerabilityId);
        });
      }

      const effectiveOffset = cursorScanId && !pinned ? 0 : offset;
      const pageItems = ordered.slice(effectiveOffset, effectiveOffset + limit);
      const nextCursor =
        effectiveOffset + pageItems.length < ordered.length ? `${latest.id}|${effectiveOffset + pageItems.length}` : null;

      return {
        scanId: latest.id,
        items: pageItems,
        nextCursor,
        total: ordered.length,
        totalAll,
        fixableCount,
        rawTotal,
      };
    })();
  }

  listFindingsPage(
    serviceId: string,
    options: { severity?: VulnerabilitySeverity; fixableOnly?: boolean; q?: string; limit?: number; cursor?: string } = {},
  ): SecurityFindingsPageResponse {
    return this.db.transaction(() => {
      // Pin to cursor's scanId when still present so mid-scroll rescans never splice rows.
      const cursorScanId = options.cursor && options.cursor.split('|').length === 4 ? options.cursor.split('|')[0] : null;
      const pinned = cursorScanId
        ? (this.db.prepare("SELECT * FROM security_scans WHERE id = ? AND service_id = ? AND status = 'completed'").get(cursorScanId, serviceId) as ScanRow | undefined)
        : undefined;
      const latest = pinned ?? this.latestCompletedScanRow(serviceId);
      if (!latest) {
        return { scanId: null, items: [], nextCursor: null, total: 0, totalAll: 0, fixableCount: 0 };
      }
      const limit = Math.min(200, Math.max(1, options.limit ?? 50));
      const { where, params } = this.buildFindingsFilter(latest.id, options);

      const totalRow = this.db.prepare(
        `SELECT COUNT(*) AS total FROM security_findings WHERE ${where.join(' AND ')}`,
      ).get(...params) as { total: number };

      const pageWhere = [...where];
      const pageParams = [...params];
      const parsedCursor = this.parseFindingsCursor(options.cursor, latest.id);
      if (parsedCursor) {
        pageWhere.push(`(
          severity_rank > ?
          OR (severity_rank = ? AND has_fix < ?)
          OR (severity_rank = ? AND has_fix = ? AND id > ?)
        )`);
        pageParams.push(
          parsedCursor.rank,
          parsedCursor.rank,
          parsedCursor.hasFix,
          parsedCursor.rank,
          parsedCursor.hasFix,
          parsedCursor.id,
        );
      }

      const rows = this.db.prepare(`
        SELECT * FROM security_findings
        WHERE ${pageWhere.join(' AND ')}
        ORDER BY severity_rank ASC, has_fix DESC, id ASC
        LIMIT ?
      `).all(...pageParams, limit + 1) as FindingRow[];

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const items = sliced.map(mapFindingRow);
      const last = sliced[sliced.length - 1];
      const nextCursor = hasMore && last ? `${latest.id}|${last.severity_rank}|${last.has_fix}|${last.id}` : null;

      return {
        scanId: latest.id,
        items,
        nextCursor,
        total: totalRow.total,
        totalAll: latest.total_count,
        fixableCount: latest.fixable_count,
      };
    })();
  }

  getLatestCompletedScan(serviceId: string): SecurityScanSummary | null {
    const latest = this.latestCompletedScanRow(serviceId);
    return latest ? mapScanRow(latest) : null;
  }

  /**
   * Synchronous keyset-batched fetch for async CSV streaming. Keeps zero
   * better-sqlite3 iterators open across async ticks so concurrent writes never
   * fail with "This database connection is busy executing a query".
   */
  listFindingsBatch(
    scanId: string,
    options: { severity?: VulnerabilitySeverity; fixableOnly?: boolean; q?: string; cursor?: string; limit?: number } = {},
  ): { items: SecurityFinding[]; nextCursor: string | null } {
    const limit = Math.min(500, Math.max(1, options.limit ?? 250));
    const { where, params } = this.buildFindingsFilter(scanId, options);
    const parsedCursor = this.parseFindingsCursor(options.cursor, scanId);
    if (parsedCursor) {
      where.push(`(
        severity_rank > ?
        OR (severity_rank = ? AND has_fix < ?)
        OR (severity_rank = ? AND has_fix = ? AND id > ?)
      )`);
      params.push(
        parsedCursor.rank,
        parsedCursor.rank,
        parsedCursor.hasFix,
        parsedCursor.rank,
        parsedCursor.hasFix,
        parsedCursor.id,
      );
    }
    const rows = this.db.prepare(`
      SELECT * FROM security_findings
      WHERE ${where.join(' AND ')}
      ORDER BY severity_rank ASC, has_fix DESC, id ASC
      LIMIT ?
    `).all(...params, limit + 1) as FindingRow[];
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const last = sliced[sliced.length - 1];
    return {
      items: sliced.map(mapFindingRow),
      nextCursor: hasMore && last ? `${scanId}|${last.severity_rank}|${last.has_fix}|${last.id}` : null,
    };
  }
}
