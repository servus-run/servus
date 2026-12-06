import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth.js';
import { SecurityStore } from '../../src/server/security-store.js';
import { Store } from '../../src/server/store.js';
import {
  groupSecurityFindings,
  sanitizeCsvCell,
  type AgentSecurityScanFinding,
  type AgentSecurityScanResult,
  type SecurityFinding,
} from '../../src/shared/security.js';
import { SecurityScanWorker } from '../../src/worker/security-runner.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function createSecurityFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'servus-sec-api-'));
  const store = new Store(dir);
  const securityStore = new SecurityStore(dir);
  const app = await createApp({ dataDir: dir, store, securityStore });
  cleanups.push(async () => {
    await app.close();
    securityStore.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { email: 'admin@example.test', password: 'a-long-local-password' },
  });
  expect(setup.statusCode).toBe(200);
  const auth = setup.json();
  const cookie = setup.cookies.find((c) => c.name === 'panel_session')!.value;
  const headers = { cookie: `panel_session=${cookie}`, 'x-csrf-token': auth.csrfToken };

  const projectA = store.createProject('alpha', 'Alpha project', auth.user.id);
  const projectB = store.createProject('beta', 'Beta project', auth.user.id);

  const svcA = store.createService(
    projectA.id,
    {
      name: 'web-app',
      image: 'node:22-bookworm',
      port: 3000,
      hostname: 'web.alpha.test',
      source: { type: 'git', repository: 'https://github.com/org/web', branch: 'main', context: '.', dockerfile: 'Dockerfile' },
    },
    auth.user.id,
  ).service;
  const svcB = store.createService(
    projectA.id,
    { name: 'cache', image: 'redis:7.4-alpine', port: 6379, hostname: 'cache.internal', kind: 'redis' },
    auth.user.id,
  ).service;
  const svcC = store.createService(
    projectB.id,
    { name: 'secret-api', image: 'redis:7.4-alpine', port: 8080, hostname: 'api.beta.test' },
    auth.user.id,
  ).service;

  // Give svcB and svcC identical imageDigest to test deduplication
  const sharedDigest = 'redis:7.4-alpine@sha256:' + 'c'.repeat(64);
  store.updateServiceRuntime(svcA.id, { state: 'running', deployedRevision: 1, imageDigest: 'node:22@sha256:' + 'a'.repeat(64) });
  store.updateServiceRuntime(svcB.id, { state: 'running', deployedRevision: 1, imageDigest: sharedDigest });
  store.updateServiceRuntime(svcC.id, { state: 'running', deployedRevision: 1, imageDigest: sharedDigest });

  return { dir, store, securityStore, app, auth, headers, projectA, projectB, svcA, svcB, svcC, sharedDigest };
}

describe('security vulnerability scanning API, worker & RBAC', () => {
  it('neutralizes CSV formula injection cells while keeping normal values intact', () => {
    expect(sanitizeCsvCell('=CMD|\' /C calc\'!A0')).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeCsvCell('+1+1')).toBe("'+1+1");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvCell('\x01=1+1')).toBe("'\x01=1+1");
    expect(sanitizeCsvCell('|calc')).toBe("'|calc");
    expect(sanitizeCsvCell('  =HYPERLINK("https://evil.test")')).toBe('"\'  =HYPERLINK(""https://evil.test"")"');
    expect(sanitizeCsvCell('21.2.0, 21.1.5')).toBe('"21.2.0, 21.1.5"');
    expect(sanitizeCsvCell('CVE-2026-27739')).toBe('CVE-2026-27739');
  });

  it('runs queued scans, deduplicates matching digests on scan-all, and paginates + exports CSV safely', async () => {
    const { store, securityStore, app, headers, svcA, svcB, svcC } = await createSecurityFixture();

    // Verify panel.sqlite stayed untouched at schema v9
    expect(store.db.pragma('user_version', { simple: true })).toBe(9);

    // Enqueue scan-all
    const scanAllRes = await app.inject({ method: 'POST', url: '/api/v1/security/scan-all', headers, payload: {} });
    expect(scanAllRes.statusCode).toBe(200);
    expect(scanAllRes.json()).toEqual({ queued: 3, alreadyActive: 0, totalTargets: 3 });

    // Re-calling scan-all while queued does not duplicate scans
    const dupRes = await app.inject({ method: 'POST', url: '/api/v1/security/scan-all', headers, payload: {} });
    expect(dupRes.json()).toEqual({ queued: 0, alreadyActive: 3, totalTargets: 3 });

    const manyFindings: AgentSecurityScanFinding[] = Array.from({ length: 65 }, (_, i) => ({
      severity: i < 10 ? 'CRITICAL' : i < 30 ? 'HIGH' : 'MEDIUM',
      vulnId: `CVE-2026-${10000 + i}`,
      pkgName: i === 0 ? '=evilpkg' : `pkg-${i % 7}`,
      pkgType: i % 2 === 0 ? 'npm' : 'deb',
      installedVersion: `1.0.${i}`,
      fixedVersion: i % 3 === 0 ? null : `1.1.${i}`,
      hasFix: i % 3 !== 0,
      title: i === 0 ? '+FORMULA_TITLE' : `Advisory ${i}`,
      primaryUrl: `https://nvd.nist.gov/vuln/detail/CVE-2026-${10000 + i}`,
      target: 'app/package-lock.json',
      cvssScore: i < 10 ? 9.5 : 7.2,
    }));

    const scannedImages: string[] = [];
    const scanWorker = new SecurityScanWorker(store, securityStore, {
      refreshDb: vi.fn(async () => ({
        updated: true,
        offlineFallback: false,
        scannerVersion: '0.76.2',
        dbUpdatedAt: '2026-11-30T12:00:00.000Z',
      })),
      scanImage: vi.fn(async (input): Promise<AgentSecurityScanResult> => {
        scannedImages.push(input.serviceId);
        if (input.serviceId === svcA.id) {
          return {
            imageRef: input.image,
            imageDigest: input.imageDigest ?? null,
            scannedRunningImage: true,
            osFamily: 'debian',
            osName: '10.13',
            osEosl: true,
            scannerVersion: '0.76.2',
            dbUpdatedAt: '2026-11-30T12:00:00.000Z',
            findings: manyFindings,
          };
        }
        return {
          imageRef: input.image,
          imageDigest: input.imageDigest ?? null,
          scannedRunningImage: true,
          osFamily: 'alpine',
          osName: '3.21.3',
          osEosl: false,
          scannerVersion: '0.76.2',
          dbUpdatedAt: '2026-11-30T12:00:00.000Z',
          findings: [],
        };
      }),
    });

    // Process all 3 queued scans
    expect(await scanWorker.once()).toBe(true);
    expect(await scanWorker.once()).toBe(true);
    expect(await scanWorker.once()).toBe(true);
    expect(await scanWorker.once()).toBe(false);

    // Because svcB and svcC share the exact same imageDigest, Trivy was invoked only twice (svcA + svcB), and svcC reused svcB's completed scan!
    expect(scannedImages).toHaveLength(2);
    expect(scannedImages).toContain(svcA.id);

    // Overview lists svcA first (highest critical + EOSL), followed by clean svcB & svcC
    const overview = (await app.inject({ url: '/api/v1/security/overview?filter=all', headers })).json();
    expect(overview.counts).toEqual({ all: 3, atRisk: 1, clean: 2, unscanned: 0 });
    expect(overview.totals.critical).toBe(10);
    expect(overview.totals.unsupportedOs).toBe(1);
    expect(overview.items[0].serviceId).toBe(svcA.id);
    expect(overview.items[0].builtFromSource).toBe(true);
    expect(overview.items[0].latestScan.osEosl).toBe(true);

    // Filter clean vs at_risk
    const cleanOnly = (await app.inject({ url: '/api/v1/security/overview?filter=clean', headers })).json();
    expect(cleanOnly.items.map((i: { serviceId: string }) => i.serviceId).sort()).toEqual([svcB.id, svcC.id].sort());

    // Findings cursor pagination (25 + 25 + 15 = 65 without duplicates)
    const collectedIds: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const url = `/api/v1/services/${svcA.id}/security/findings?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = (await app.inject({ url, headers })).json();
      for (const item of res.items) collectedIds.push(item.id);
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    expect(collectedIds).toHaveLength(65);
    expect(new Set(collectedIds).size).toBe(65);

    // Severity + fixableOnly filter
    const critFixable = (
      await app.inject({
        url: `/api/v1/services/${svcA.id}/security/findings?severity=CRITICAL&fixableOnly=1`,
        headers,
      })
    ).json();
    expect(critFixable.items.every((f: { severity: string; hasFix: boolean }) => f.severity === 'CRITICAL' && f.hasFix)).toBe(true);
    expect(critFixable.total).toBe(6); // indices 1,2,4,5,7,8 out of 0..9

    // Export CSV streams RFC-4180 output with formula-injection protection
    const csvRes = await app.inject({ url: `/api/v1/services/${svcA.id}/security/export.csv`, headers });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    const lines = csvRes.body.trim().split('\r\n');
    expect(lines[0]).toBe('Severity,CVE ID,Package,Type,Installed,Fixed In,CVSS,Title,URL');
    expect(lines).toHaveLength(66);
    expect(csvRes.body).toContain("'=evilpkg");
    expect(csvRes.body).toContain("'+FORMULA_TITLE");

    // Manual single-service scan bypasses digest cache and calls scanner again
    const singleScanRes = await app.inject({ method: 'POST', url: `/api/v1/services/${svcC.id}/security/scan`, headers, payload: {} });
    expect(singleScanRes.statusCode).toBe(202);
    expect(await scanWorker.once()).toBe(true);
    expect(scannedImages).toHaveLength(3);
    expect(scannedImages[2]).toBe(svcC.id);

    // Refuses to reuse a completed scan whose findings were pruned
    const latestForA = securityStore.getLatestCompletedScan(svcA.id)!;
    securityStore.db.prepare('DELETE FROM security_findings WHERE scan_id = ?').run(latestForA.id);
    expect(
      securityStore.findReusableCompletedScan(latestForA.imageDigest, 3600_000, latestForA.dbUpdatedAt),
    ).toBeNull();
  });

  it('enforces per-project RBAC, viewer read-only restrictions, CSRF, and admin-only settings', async () => {
    const { store, app, headers, projectA, svcA, svcC } = await createSecurityFixture();

    const viewer = store.createUser('viewer@example.test', await hashPassword('viewer-long-password'), 'member');
    store.addMember(projectA.id, viewer.id, 'viewer');
    const viewerSession = store.createSession(viewer.id);
    const viewerHeaders = {
      cookie: `panel_session=${viewerSession.token}`,
      'x-csrf-token': viewerSession.csrfToken,
    };

    // Viewer sees only projectA services (svcA, svcB) and never projectB (svcC)
    const viewerOverview = (await app.inject({ url: '/api/v1/security/overview', headers: viewerHeaders })).json();
    const visibleIds = viewerOverview.items.map((item: { serviceId: string }) => item.serviceId);
    expect(visibleIds).toContain(svcA.id);
    expect(visibleIds).not.toContain(svcC.id);
    expect(viewerOverview.items.every((item: { canWrite: boolean }) => item.canWrite === false)).toBe(true);

    // Viewer cannot read svcC security or trigger scan on svcA (read-only)
    expect((await app.inject({ url: `/api/v1/services/${svcC.id}/security`, headers: viewerHeaders })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/services/${svcA.id}/security/scan`, headers: viewerHeaders, payload: {} })).statusCode).toBe(404);

    // Missing CSRF rejected on scan mutation
    expect((await app.inject({ method: 'POST', url: '/api/v1/security/scan-all', headers: { cookie: headers.cookie }, payload: {} })).statusCode).toBe(403);

    // Auto-scan settings toggle is admin-only
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/security/settings', headers: viewerHeaders, payload: { autoScanAfterDeploy: true } })).statusCode).toBe(403);
    const updatedSettings = await app.inject({ method: 'PATCH', url: '/api/v1/security/settings', headers, payload: { autoScanAfterDeploy: true } });
    expect(updatedSettings.statusCode).toBe(200);
    expect(updatedSettings.json().autoScanAfterDeploy).toBe(true);
  });

  it('groups multi-package CVEs and same-patch advisories while keeping different patches and unpatched CVEs separate', () => {
    const baseFinding = (
      id: string,
      overrides: Partial<SecurityFinding> & Pick<SecurityFinding, 'vulnId' | 'pkgName'>,
    ): SecurityFinding => ({
      id,
      scanId: 'scan-1',
      severity: 'HIGH',
      pkgType: 'alpine',
      installedVersion: '1.0.0-r0',
      fixedVersion: '1.0.0-r1',
      hasFix: true,
      title: `Title ${overrides.vulnId}`,
      primaryUrl: `https://nvd.nist.gov/vuln/detail/${overrides.vulnId}`,
      target: null,
      cvssScore: 7.5,
      ...overrides,
    });

    const raw: SecurityFinding[] = [
      // Rule 1: Same CVE across 3 packages sharing version & patch
      baseFinding('1', { vulnId: 'CVE-2026-140044', pkgName: 'ssl_client', installedVersion: '1.37.0-r31', fixedVersion: '1.37.0-r32' }),
      baseFinding('2', { vulnId: 'CVE-2026-140044', pkgName: 'busybox', installedVersion: '1.37.0-r31', fixedVersion: '1.37.0-r32' }),
      baseFinding('3', { vulnId: 'CVE-2026-140044', pkgName: 'busybox-binsh', installedVersion: '1.37.0-r31', fixedVersion: '1.37.0-r32' }),
      // Rule 2: Different CVEs on same package + installed + non-null patch
      baseFinding('4', { vulnId: 'CVE-2026-86143', pkgName: 'libxml2', installedVersion: '2.13.9-r3', fixedVersion: '2.13.9-r4', cvssScore: 7.3 }),
      baseFinding('5', { vulnId: 'CVE-2026-86138', pkgName: 'libxml2', installedVersion: '2.13.9-r3', fixedVersion: '2.13.9-r4', cvssScore: 7.8 }),
      baseFinding('6', { vulnId: 'CVE-2026-86139', pkgName: 'libxml2', installedVersion: '2.13.9-r3', fixedVersion: '2.13.9-r4', cvssScore: 7.8 }),
      // Different patch on same package stays separate
      baseFinding('7', { vulnId: 'CVE-2026-11979', pkgName: 'libxml2', installedVersion: '2.13.9-r3', fixedVersion: '2.13.9-r5', cvssScore: 7.8 }),
      // Multi-package pairs with two distinct patches become 2 groups (not merged across patches)
      baseFinding('8', { vulnId: 'CVE-2026-107494', pkgName: 'libcrypto3', installedVersion: '3.5.9-r1', fixedVersion: '3.5.10-r0' }),
      baseFinding('9', { vulnId: 'CVE-2026-107494', pkgName: 'libssl3', installedVersion: '3.5.9-r1', fixedVersion: '3.5.10-r0' }),
      baseFinding('10', { vulnId: 'CVE-2026-124709', pkgName: 'libcrypto3', installedVersion: '3.5.9-r1', fixedVersion: '3.5.9-r2' }),
      baseFinding('11', { vulnId: 'CVE-2026-124709', pkgName: 'libssl3', installedVersion: '3.5.9-r1', fixedVersion: '3.5.9-r2' }),
      // Unpatched distinct CVEs stay separate
      baseFinding('12', { vulnId: 'CVE-2026-99001', pkgName: 'curl', installedVersion: '8.0.0', fixedVersion: null, hasFix: false, severity: 'MEDIUM', cvssScore: 5.3 }),
      baseFinding('13', { vulnId: 'CVE-2026-99002', pkgName: 'curl', installedVersion: '8.0.0', fixedVersion: null, hasFix: false, severity: 'MEDIUM', cvssScore: 5.0 }),
    ];

    const grouped = groupSecurityFindings(raw);
    expect(grouped).toHaveLength(7);

    const libxmlPatchR4 = grouped.find((g) => g.fixedVersion === '2.13.9-r4')!;
    expect(libxmlPatchR4.pkgNames).toEqual(['libxml2']);
    expect(libxmlPatchR4.cves.map((c) => c.vulnerabilityId)).toEqual(['CVE-2026-86138', 'CVE-2026-86139', 'CVE-2026-86143']);
    expect(libxmlPatchR4.maxCvssScore).toBe(7.8);
    expect(libxmlPatchR4.findingCount).toBe(3);

    const libxmlPatchR5 = grouped.find((g) => g.fixedVersion === '2.13.9-r5')!;
    expect(libxmlPatchR5.cves).toHaveLength(1);
    expect(libxmlPatchR5.primaryVulnerabilityId).toBe('CVE-2026-11979');

    const busyboxGroup = grouped.find((g) => g.primaryVulnerabilityId === 'CVE-2026-140044')!;
    expect(busyboxGroup.pkgNames).toEqual(['busybox', 'busybox-binsh', 'ssl_client']);
    expect(busyboxGroup.cves).toHaveLength(1);
    expect(busyboxGroup.findingCount).toBe(3);

    const openSslA = grouped.find((g) => g.primaryVulnerabilityId === 'CVE-2026-107494')!;
    const openSslB = grouped.find((g) => g.primaryVulnerabilityId === 'CVE-2026-124709')!;
    expect(openSslA.pkgNames).toEqual(['libcrypto3', 'libssl3']);
    expect(openSslB.pkgNames).toEqual(['libcrypto3', 'libssl3']);

    const unpatched = grouped.filter((g) => !g.hasFix);
    expect(unpatched).toHaveLength(2);
  });

  it('serves paginated grouped advisories on /security/advisories while leaving /findings and export.csv raw, and scan-all skips undeployed services', async () => {
    const { store, securityStore, app, headers, projectA, svcA, auth } = await createSecurityFixture();

    // Add an undeployed service (deployedRevision: null, imageDigest: null)
    const undeployed = store.createService(
      projectA.id,
      { name: 'never-deployed', image: 'nginx:alpine', port: 80, hostname: 'undeployed.alpha.test' },
      auth.user.id,
    ).service;

    // scan-all queues 3 deployed services and skips the undeployed one
    const scanAllRes = await app.inject({ method: 'POST', url: '/api/v1/security/scan-all', headers, payload: {} });
    expect(scanAllRes.statusCode).toBe(200);
    expect(scanAllRes.json()).toEqual({ queued: 3, alreadyActive: 0, totalTargets: 3 });

    const overview = (await app.inject({ url: '/api/v1/security/overview', headers })).json();
    const undeployedOverview = overview.items.find((i: { serviceId: string }) => i.serviceId === undeployed.id);
    const deployedOverview = overview.items.find((i: { serviceId: string }) => i.serviceId === svcA.id);
    expect(undeployedOverview.isDeployed).toBe(false);
    expect(undeployedOverview.workloadKind).toBe('service');
    expect(undeployedOverview.activeScan).toBeNull();
    expect(undeployedOverview.lastFailedScan).toBeNull();
    expect(deployedOverview.isDeployed).toBe(true);
    expect(deployedOverview.workloadKind).toBe('service');

    // Cancel queued scans before directly recording a completed scan for svcA
    securityStore.cancelPendingScans();
    const findings: AgentSecurityScanFinding[] = [
      {
        severity: 'HIGH',
        vulnId: 'CVE-2026-140044',
        pkgName: 'busybox',
        pkgType: 'alpine',
        installedVersion: '1.37.0-r31',
        fixedVersion: '1.37.0-r32',
        hasFix: true,
        title: 'Busybox flaw',
        primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-140044',
        target: null,
        cvssScore: 7.5,
      },
      {
        severity: 'HIGH',
        vulnId: 'CVE-2026-140044',
        pkgName: 'ssl_client',
        pkgType: 'alpine',
        installedVersion: '1.37.0-r31',
        fixedVersion: '1.37.0-r32',
        hasFix: true,
        title: 'Busybox flaw',
        primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-140044',
        target: null,
        cvssScore: 7.5,
      },
      {
        severity: 'HIGH',
        vulnId: 'CVE-2026-86138',
        pkgName: 'libxml2',
        pkgType: 'alpine',
        installedVersion: '2.13.9-r3',
        fixedVersion: '2.13.9-r4',
        hasFix: true,
        title: 'XML bug 1',
        primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-86138',
        target: null,
        cvssScore: 7.8,
      },
      {
        severity: 'HIGH',
        vulnId: 'CVE-2026-86140',
        pkgName: 'libxml2',
        pkgType: 'alpine',
        installedVersion: '2.13.9-r3',
        fixedVersion: '2.13.9-r4',
        hasFix: true,
        title: 'XML bug 2',
        primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-86140',
        target: null,
        cvssScore: 7.4,
      },
      {
        severity: 'MEDIUM',
        vulnId: 'CVE-2026-99001',
        pkgName: 'curl',
        pkgType: 'alpine',
        installedVersion: '8.0.0',
        fixedVersion: null,
        hasFix: false,
        title: 'Curl unpatched',
        primaryUrl: null,
        target: null,
        cvssScore: 5.0,
      },
    ];
    securityStore.recordDirectCompletedScan(svcA.id, projectA.id, auth.user.id, {
      imageRef: 'node:22-bookworm',
      imageDigest: 'node:22@sha256:' + 'a'.repeat(64),
      builtFromSource: false,
      scannedRunningImage: true,
      osFamily: 'alpine',
      osName: '3.21.3',
      osEosl: false,
      scannerVersion: '0.76.2',
      dbUpdatedAt: '2026-12-04T00:00:00Z',
      findings,
    });

    // Grouped advisories collapses 5 raw findings -> 3 groups
    const page1 = (await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?limit=2`, headers })).json();
    expect(page1.total).toBe(3);
    expect(page1.totalAll).toBe(3);
    expect(page1.rawTotal).toBe(5);
    expect(page1.fixableCount).toBe(2);
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = (
      await app.inject({
        url: `/api/v1/services/${svcA.id}/security/advisories?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`,
        headers,
      })
    ).json();
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    // Searching a secondary CVE preserves all CVEs inside that grouped row
    const searchSecondary = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?q=CVE-2026-86140`, headers })
    ).json();
    expect(searchSecondary.total).toBe(1);
    expect(searchSecondary.items[0].cves).toHaveLength(2);

    // fixableOnly excludes unpatched curl
    const fixable = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?fixableOnly=1`, headers })
    ).json();
    expect(fixable.total).toBe(2);

    // Raw /findings and export.csv still contain all 5 ungrouped findings
    const rawFindings = (await app.inject({ url: `/api/v1/services/${svcA.id}/security/findings`, headers })).json();
    expect(rawFindings.total).toBe(5);
    const csvRes = await app.inject({ url: `/api/v1/services/${svcA.id}/security/export.csv`, headers });
    expect(csvRes.body.trim().split('\r\n')).toHaveLength(6);

    // Server-side advisory sorting across cvss, package, severity, and patch
    const byCvssAsc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=cvss&sortDir=asc`, headers })
    ).json();
    expect(byCvssAsc.items.map((i: { maxCvssScore: number }) => i.maxCvssScore)).toEqual([5.0, 7.5, 7.8]);

    const byCvssDesc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=cvss&sortDir=desc`, headers })
    ).json();
    expect(byCvssDesc.items.map((i: { maxCvssScore: number }) => i.maxCvssScore)).toEqual([7.8, 7.5, 5.0]);

    const byPkgAsc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=package&sortDir=asc`, headers })
    ).json();
    expect(byPkgAsc.items.map((i: { pkgNames: string[] }) => i.pkgNames[0])).toEqual(['busybox', 'curl', 'libxml2']);

    const byPkgDesc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=package&sortDir=desc`, headers })
    ).json();
    expect(byPkgDesc.items.map((i: { pkgNames: string[] }) => i.pkgNames[0])).toEqual(['libxml2', 'curl', 'busybox']);

    const bySevDesc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=severity&sortDir=desc`, headers })
    ).json();
    expect(bySevDesc.items.map((i: { severity: string }) => i.severity)).toEqual(['HIGH', 'HIGH', 'MEDIUM']);

    const bySevAsc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=severity&sortDir=asc`, headers })
    ).json();
    expect(bySevAsc.items.map((i: { severity: string }) => i.severity)).toEqual(['MEDIUM', 'HIGH', 'HIGH']);

    const byPatchAsc = (
      await app.inject({ url: `/api/v1/services/${svcA.id}/security/advisories?sortBy=patch&sortDir=asc`, headers })
    ).json();
    expect(byPatchAsc.items.map((i: { fixedVersion: string | null }) => i.fixedVersion)).toEqual([
      '1.37.0-r32',
      '2.13.9-r4',
      null,
    ]);

    // Fleet overview includes active Compose workloads with workloadKind: 'compose'
    const now = new Date().toISOString();
    const composeCfg = store.vault.seal(
      JSON.stringify({
        source: {
          type: 'inline',
          yaml: 'services:\n  web:\n    image: nginx:alpine\n',
        },
        domains: [],
      }),
    );
    store.db
      .prepare(
        "INSERT INTO compose_workloads(id, project_id, name, revision, deployed_revision, state, configuration, created_at, updated_at) VALUES(?,?,?,1,1,'running',?,?,?)",
      )
      .run('cmp-sec-test-1', projectA.id, 'compose-edge', composeCfg, now, now);

    const overviewWithCompose = (await app.inject({ url: '/api/v1/security/overview', headers })).json();
    const composeItem = overviewWithCompose.items.find(
      (i: { serviceId: string }) => i.serviceId === 'cmp-sec-test-1',
    );
    expect(composeItem).toBeTruthy();
    expect(composeItem.workloadKind).toBe('compose');
    expect(composeItem.serviceName).toBe('compose-edge');
    expect(composeItem.image).toBe('nginx:alpine');
    expect(composeItem.isDeployed).toBe(true);
  });
});
