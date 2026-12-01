import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth.js';
import { SecurityStore } from '../../src/server/security-store.js';
import { Store } from '../../src/server/store.js';
import { sanitizeCsvCell, type AgentSecurityScanFinding, type AgentSecurityScanResult } from '../../src/shared/security.js';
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
});
