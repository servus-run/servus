import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import * as tar from 'tar';
import { createApp } from '../../src/server/app.js';
import { AlertsManager } from '../../src/server/alerts.js';
import { Store } from '../../src/server/store.js';
import { Worker } from '../../src/worker/runner.js';
import { AgentRequestError } from '../../src/agent/client.js';
import { inspectVolumeArchive, openVolumeTarStream } from '../../src/agent/volume-archive.js';
import { filterNewerTags, listNewerImageTags, parseImageReference } from '../../src/agent/registry-tags.js';
import { parseGithubRepoSlug, reportGithubCommitStatus } from '../../src/server/github-repositories.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.restoreAllMocks();
  delete process.env.PANEL_ALERT_ALLOW_HOSTS;
  delete process.env.PANEL_REGISTRY_ALLOW_HOSTS;
});

function makeTarBuffer(files: Record<string, string>): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'servus-tar-src-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  const stream = tar.create({ cwd: dir, portable: false }, Object.keys(files));
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

describe('Phase 3 operational, security, monitor, and GitHub features', () => {
  it('migrates legacy alerts.sqlite CHECK constraint and dispatches app & compose deploy failure alerts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p3-alerts-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    process.env.PANEL_ALERT_ALLOW_HOSTS = 'alerts.test';

    // Pre-create an older alerts.sqlite with the legacy CHECK constraint (without deploy_failed metrics)
    const legacyDb = new Database(join(dir, 'alerts.sqlite'));
    legacyDb.exec(`
      CREATE TABLE alert_channels (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('webhook', 'discord', 'slack', 'telegram', 'smtp')),
        enabled INTEGER NOT NULL DEFAULT 1,
        target_summary TEXT NOT NULL,
        has_secret INTEGER NOT NULL DEFAULT 0,
        config_sealed TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE alert_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        metric TEXT NOT NULL CHECK(metric IN ('service_cpu_percent', 'service_memory_percent', 'service_down', 'host_disk_percent', 'host_memory_percent')),
        service_id TEXT,
        threshold REAL NOT NULL,
        cooldown_minutes INTEGER NOT NULL DEFAULT 15,
        max_per_hour INTEGER NOT NULL DEFAULT 4,
        channel_ids_json TEXT NOT NULL,
        last_triggered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE alert_deliveries (
        id TEXT PRIMARY KEY,
        rule_id TEXT,
        rule_name TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        metric TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('sent', 'failed', 'suppressed')),
        attempts INTEGER NOT NULL DEFAULT 1,
        error TEXT,
        created_at TEXT NOT NULL
      );
    `);
    legacyDb.close();

    const store = new Store(dir);
    cleanups.push(() => store.close());
    const admin = store.createUser('admin@example.com', 'fixture-hash', 'admin');
    const delivered: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      delivered.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('ok', { status: 200 });
    };

    const alerts = new AlertsManager({ store, fetch: mockFetch, startEvaluator: false, retryDelayMs: 1 });
    cleanups.push(() => alerts.close());

    const channel = await alerts.createChannel({
      name: 'Ops Webhook',
      type: 'webhook',
      enabled: true,
      url: 'https://alerts.test/hook',
    }, admin.id);

    const appRule = alerts.createRule({
      name: 'App deploy failures',
      metric: 'app_deploy_failed',
      threshold: 1,
      cooldownMinutes: 1,
      maxPerHour: 10,
      channelIds: [channel.id],
    }, admin.id);
    const composeRule = alerts.createRule({
      name: 'Compose deploy failures',
      metric: 'compose_deploy_failed',
      threshold: 1,
      cooldownMinutes: 1,
      maxPerHour: 10,
      channelIds: [channel.id],
    }, admin.id);
    expect(appRule.metric).toBe('app_deploy_failed');
    expect(composeRule.metric).toBe('compose_deploy_failed');

    await alerts.notifyDeployFailure({
      kind: 'app',
      projectId: 'proj-1',
      serviceId: 'svc-1',
      serviceName: 'api-server',
      actionId: 'act-1',
      error: 'Docker build failed on step 4',
    });
    await alerts.notifyDeployFailure({
      kind: 'compose',
      projectId: 'proj-1',
      serviceId: 'cmp-1',
      serviceName: 'blog-stack',
      actionId: 'act-2',
      error: 'Image pull denied',
    });

    expect(delivered).toHaveLength(2);
    expect(String(delivered[0]!.body.message)).toContain('api-server');
    expect(String(delivered[0]!.body.message)).toContain('Docker build failed');
    expect(String(delivered[1]!.body.message)).toContain('blog-stack');
    expect(String(delivered[1]!.body.message)).toContain('Image pull denied');
  });

  it('supports compressed .tar.gz and legacy .tar volume archives and rejects gzip bombs', async () => {
    const rawTar = await makeTarBuffer({ 'hello.txt': 'hello compressed backups!' });
    const gzTar = gzipSync(rawTar);

    const fromRaw = await inspectVolumeArchive(Readable.from([rawTar]));
    const fromGz = await inspectVolumeArchive(Readable.from([gzTar]));
    expect(fromRaw.entries.map(e => e.path)).toEqual(['hello.txt']);
    expect(fromGz.entries.map(e => e.path)).toEqual(['hello.txt']);
    expect(fromGz.entries[0]!.sha256).toBe(fromRaw.entries[0]!.sha256);

    // Gzip bomb protection: 512 KiB of zeroes compresses tiny, but exceeds a 64 KiB cap when decompressed
    const hugeZeroes = Buffer.alloc(512 * 1024, 0);
    const compressedBomb = gzipSync(hugeZeroes);
    expect(compressedBomb.length).toBeLessThan(8 * 1024);

    const unwrapped = openVolumeTarStream(Readable.from([compressedBomb]), 64 * 1024);
    await expect(new Promise<void>((resolve, reject) => {
      unwrapped.on('data', () => {});
      unwrapped.on('end', () => resolve());
      unwrapped.on('error', reject);
    })).rejects.toThrow(/uncompressed limit/i);
  });

  it('parses image references, filters newer compatible tags, and supports Registry v2 Bearer auth', async () => {
    const parsedDockerHub = parseImageReference('postgres:16-alpine');
    expect(parsedDockerHub).toEqual({
      registry: 'docker.io',
      apiHost: 'registry-1.docker.io',
      repository: 'library/postgres',
      displayRepo: 'postgres',
      tag: '16-alpine',
    });

    const parsedGhcr = parseImageReference('ghcr.io/org/app:v1.2.3');
    expect(parsedGhcr).toEqual({
      registry: 'ghcr.io',
      apiHost: 'ghcr.io',
      repository: 'org/app',
      displayRepo: 'ghcr.io/org/app',
      tag: 'v1.2.3',
    });

    expect(filterNewerTags('16-alpine', ['15-alpine', '16-alpine', '17-alpine', '18-alpine', '17-bookworm', '17.2-alpine', '18-rc1']))
      .toEqual(['18-alpine', '17-alpine']);
    expect(filterNewerTags('1.25.1', ['1.24.0', '1.25.1', '1.25.2', '1.27.3', '1.28.0-beta1', '1.27']))
      .toEqual(['1.27.3', '1.25.2']);

    process.env.PANEL_REGISTRY_ALLOW_HOSTS = 'registry.test,auth.test';
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://registry.test/v2/') && !(init?.headers as Record<string, string>)?.authorization) {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate': 'Bearer realm="https://auth.test/token",service="registry.test",scope="repository:team/api:pull"',
          },
        });
      }
      if (url.startsWith('https://auth.test/token')) {
        return new Response(JSON.stringify({ token: 'tok-123' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ name: 'team/api', tags: ['1.0.0', '1.1.0', '1.2.0', '0.9.0'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const result = await listNewerImageTags({ image: 'registry.test/team/api:1.0.0', fetch: mockFetch });
    expect(result.currentTag).toBe('1.0.0');
    expect(result.newerTags.map(t => t.tag)).toEqual(['1.2.0', '1.1.0']);
    expect(calls).toHaveLength(3);

    // Oversized registry responses (> 2 MiB) must be rejected to prevent OOM
    const hugeFetch: typeof fetch = async () =>
      new Response('x'.repeat(2 * 1024 * 1024 + 64), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    await expect(listNewerImageTags({ image: 'registry.test/team/api:1.0.0', fetch: hugeFetch })).rejects.toThrow(/size limit/i);
  });

  it('returns RBAC-scoped grouped monitor workloads sorted by memory desc and supports tag updates + Compose CVE scan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p3-api-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new Store(dir);
    cleanups.push(() => store.close());

    const admin = store.createUser('admin@example.com', 'fixture-hash', 'admin');
    const viewer = store.createUser('viewer@example.com', 'fixture-hash', 'member');

    const projA = store.createProject('Alpha');
    const projB = store.createProject('Beta');
    store.addMember(projA.id, viewer.id, 'viewer');

    const { service: svcSmall } = store.createService(projA.id, { name: 'small-app', image: 'nginx:1.25-alpine', hostname: 'small.localhost', port: 80 }, admin.id);
    const { service: svcBig } = store.createService(projA.id, { name: 'big-app', image: 'nginx:1.25-alpine', hostname: 'big.localhost', port: 80 }, admin.id);
    const { service: svcSecret } = store.createService(projB.id, { name: 'secret-app', image: 'nginx:1.25-alpine', hostname: 'sec.localhost', port: 80 }, admin.id);
    store.db.prepare("UPDATE services SET state = 'running' WHERE id IN (?, ?, ?)").run(svcSmall.id, svcBig.id, svcSecret.id);
    store.db.prepare("UPDATE actions SET status = 'succeeded'").run();
    store.db.prepare("DELETE FROM jobs").run();

    const agentRequest = vi.fn(async (path: string, body?: unknown) => {
      if (path === `/services/${svcSmall.id}/metrics`) {
        return { cpuPercent: 2.5, memoryBytes: 32 * 1024 * 1024, memoryLimitBytes: 256 * 1024 * 1024, networkRxBytes: 100, networkTxBytes: 200, containers: 1 };
      }
      if (path === `/services/${svcBig.id}/metrics`) {
        return { cpuPercent: 12.0, memoryBytes: 180 * 1024 * 1024, memoryLimitBytes: 512 * 1024 * 1024, networkRxBytes: 500, networkTxBytes: 600, containers: 2 };
      }
      if (path === `/services/${svcSecret.id}/metrics`) {
        return { cpuPercent: 90.0, memoryBytes: 900 * 1024 * 1024, memoryLimitBytes: 1024 * 1024 * 1024, networkRxBytes: 0, networkTxBytes: 0, containers: 1 };
      }
      if (path.includes('/compose/') && path.includes('/metrics')) {
        return { cpuPercent: 5.0, memoryBytes: 96 * 1024 * 1024, memoryLimitBytes: 0, networkRxBytes: 10, networkTxBytes: 20, containers: 1 };
      }
      if (path === '/security/image-tags') {
        return { image: 'nginx:1.25-alpine', repository: 'nginx', currentTag: '1.25-alpine', newerTags: [{ tag: '1.27-alpine', image: 'nginx:1.27-alpine' }] };
      }
      if (path === '/security/scan-candidate') {
        const reqBody = body as { image: string };
        return {
          imageRef: reqBody.image,
          imageDigest: null,
          scannedRunningImage: false,
          osFamily: 'alpine',
          osName: '3.20',
          osEosl: false,
          scannerVersion: '0.58.0',
          dbUpdatedAt: new Date().toISOString(),
          findings: [
            {
              severity: 'HIGH',
              vulnId: 'CVE-2026-0001',
              pkgName: 'openssl',
              pkgType: 'alpine',
              installedVersion: '3.1.0',
              fixedVersion: '3.1.4',
              hasFix: true,
              title: 'Sample vuln',
              primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-0001',
              target: 'alpine',
              cvssScore: 7.5,
            },
          ],
        };
      }
      return {};
    });

    const app = await createApp({ dataDir: dir, store, agentRequest: agentRequest as never });
    cleanups.push(() => app.close());

    const adminSession = store.createSession(admin.id);
    const viewerSession = store.createSession(viewer.id);
    const adminHeaders = { cookie: `panel_session=${adminSession.token}`, 'x-csrf-token': adminSession.csrfToken };
    const viewerHeaders = { cookie: `panel_session=${viewerSession.token}`, 'x-csrf-token': viewerSession.csrfToken };

    // Create a Compose workload in Alpha
    const compCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projA.id}/compose`,
      headers: { ...adminHeaders, 'idempotency-key': 'k-comp-1' },
      payload: { name: 'web-stack', source: { type: 'inline', yaml: 'services:\n  web:\n    image: nginx:1.25-alpine\n' }, domains: [] },
    });
    expect(compCreate.statusCode).toBe(202);
    const composeId = (compCreate.json().workload?.id ?? compCreate.json().id) as string;
    store.db.prepare("UPDATE compose_workloads SET state = 'running' WHERE id = ?").run(composeId);

    // Viewer only sees Alpha (NOT Beta), and Alpha workloads are sorted by memoryBytes DESC: big-app (180MB) -> web-stack (96MB) -> small-app (32MB)
    const viewerMon = await app.inject({
      method: 'GET',
      url: '/api/v1/monitor/workloads',
      headers: viewerHeaders,
    });
    expect(viewerMon.statusCode).toBe(200);
    const monBody = viewerMon.json() as { projects: Array<{ id: string; workloads: Array<{ name: string; kind: string; memoryBytes: number }> }> };
    expect(monBody.projects.map(p => p.id)).toEqual([projA.id]);
    expect(monBody.projects[0]!.workloads.map(w => `${w.kind}:${w.name}`)).toEqual([
      'service:big-app',
      'compose:web-stack',
      'service:small-app',
    ]);

    // Check newer tags, scan candidate tag, and switch tag
    const tagsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${svcSmall.id}/security/image-tags`,
      headers: adminHeaders,
    });
    expect(tagsRes.statusCode).toBe(200);
    expect(tagsRes.json().newerTags).toEqual([{ tag: '1.27-alpine', image: 'nginx:1.27-alpine' }]);

    const scanTagRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${svcSmall.id}/security/scan-tag`,
      headers: adminHeaders,
      payload: { tag: '1.27-alpine' },
    });
    expect(scanTagRes.statusCode).toBe(200);
    expect(scanTagRes.json().highCount).toBe(1);
    expect(scanTagRes.json().totalCount).toBe(1);

    const switchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${svcSmall.id}/security/switch-tag`,
      headers: adminHeaders,
      payload: { tag: '1.27-alpine' },
    });
    expect(switchRes.statusCode).toBe(202);
    expect(switchRes.json().service.image).toBe('nginx:1.27-alpine');
    expect(switchRes.json().action.type).toBe('deploy');

    // Compose CVE scan
    const compScan = await app.inject({
      method: 'POST',
      url: `/api/v1/compose/${composeId}/security/scan`,
      headers: adminHeaders,
      payload: {},
    });
    expect(compScan.statusCode).toBe(200);
    expect(compScan.json().latestScan.highCount).toBe(1);
    expect(compScan.json().images[0].image).toBe('nginx:1.25-alpine');

    const compGet = await app.inject({
      method: 'GET',
      url: `/api/v1/compose/${composeId}/security`,
      headers: viewerHeaders,
    });
    expect(compGet.statusCode).toBe(200);
    expect(compGet.json().latestScan.totalCount).toBe(1);
  });

  it('reports GitHub commit statuses on deploy lifecycle and honors per-service opt-out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p3-gh-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new Store(dir);
    cleanups.push(() => store.close());
    const admin = store.createUser('admin@example.com', 'fixture-hash', 'admin');
    store.vault.setGithubConnection('octocat', 'ghp_test_token_12345');

    expect(parseGithubRepoSlug('https://github.com/Acme/Web-App.git')).toEqual({ owner: 'Acme', repo: 'Web-App' });
    expect(parseGithubRepoSlug('git@github.com:Acme/Web-App.git')).toEqual({ owner: 'Acme', repo: 'Web-App' });
    expect(parseGithubRepoSlug('https://gitlab.com/Acme/Web-App.git')).toBeNull();

    const project = store.createProject('GitProj');
    const sha = 'a'.repeat(40);
    const { service: svcEnabled } = store.createService(project.id, {
      name: 'gh-on',
      image: 'nginx:alpine',
      hostname: 'ghon.localhost',
      port: 80,
      source: { type: 'git', repository: 'https://github.com/Acme/Web-App.git', branch: 'main', context: '.', dockerfile: 'Dockerfile', sharedGithub: true, githubCommitStatus: true },
    }, admin.id);
    const { service: svcDisabled } = store.createService(project.id, {
      name: 'gh-off',
      image: 'nginx:alpine',
      hostname: 'ghoff.localhost',
      port: 80,
      source: { type: 'git', repository: 'https://github.com/Acme/Web-App.git', branch: 'main', context: '.', dockerfile: 'Dockerfile', sharedGithub: true, githubCommitStatus: false },
    }, admin.id);

    const ghRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      ghRequests.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{}', { status: 201 });
    };

    const ok = await reportGithubCommitStatus({
      store,
      service: svcEnabled,
      commitSha: sha,
      state: 'pending',
      description: 'Deploying',
      fetch: mockFetch,
    });
    expect(ok).toBe(true);
    expect(ghRequests).toHaveLength(1);
    expect(ghRequests[0]!.url).toBe(`https://api.github.com/repos/Acme/Web-App/statuses/${sha}`);
    expect(ghRequests[0]!.body.state).toBe('pending');

    // Opt-out service must NOT send any commit status
    const skipped = await reportGithubCommitStatus({
      store,
      service: svcDisabled,
      commitSha: sha,
      state: 'pending',
      description: 'Deploying',
      fetch: mockFetch,
    });
    expect(skipped).toBe(false);
    expect(ghRequests).toHaveLength(1);

    // Service without sharedGithub or explicit credential must NEVER borrow admin's shared GitHub PAT
    const { service: svcNoCred } = store.createService(project.id, {
      name: 'gh-nocred',
      image: 'nginx:alpine',
      hostname: 'ghnocred.localhost',
      port: 80,
      source: { type: 'git', repository: 'https://github.com/Acme/Web-App.git', branch: 'main', context: '.', dockerfile: 'Dockerfile' },
    }, admin.id);
    const noCredResult = await reportGithubCommitStatus({
      store,
      service: svcNoCred,
      commitSha: sha,
      state: 'pending',
      description: 'Deploying',
      fetch: mockFetch,
    });
    expect(noCredResult).toBe(false);
    expect(ghRequests).toHaveLength(1);

    // Worker reports pending -> success and triggers onDeployFailed + failure status on error
    store.db.prepare("UPDATE actions SET status = 'succeeded'").run();
    store.db.prepare("DELETE FROM jobs").run();
    const statusEvents: string[] = [];
    const failedEvents: string[] = [];
    store.createAction(svcEnabled.id, 'deploy', admin.id, 'gh-deploy-1', { commitSha: sha });
    const worker = new Worker(store, 60_000, {
      apply: async () => ({ state: 'running', deployedRevision: svcEnabled.revision, imageDigest: 'sha256:' + 'b'.repeat(64), messages: [] }),
      readState: async () => ({ state: 'running', deployedRevision: svcEnabled.revision }),
      reportCommitStatus: async (ev) => { statusEvents.push(`${ev.service.name}:${ev.state}:${ev.commitSha}`); return true; },
      onDeployFailed: async (ev) => { failedEvents.push(`${ev.serviceName}:${ev.error}`); },
    });
    await worker.once();
    expect(statusEvents).toEqual([`gh-on:pending:${sha}`, `gh-on:success:${sha}`]);
    expect(failedEvents).toEqual([]);

    // Now test failure path
    store.createAction(svcEnabled.id, 'deploy', admin.id, 'gh-deploy-2', { commitSha: sha });
    const failWorker = new Worker(store, 60_000, {
      apply: async () => { throw new AgentRequestError('Build step failed', 'definitive', 'BUILD_FAILED', 422); },
      readState: async () => ({ state: 'failed' }),
      reportCommitStatus: async (ev) => { statusEvents.push(`${ev.service.name}:${ev.state}`); return true; },
      onDeployFailed: async (ev) => { failedEvents.push(`${ev.serviceName}:${ev.error}`); },
    });
    await failWorker.once();
    expect(statusEvents.slice(-2)).toEqual(['gh-on:pending', 'gh-on:failure']);
    expect(failedEvents).toEqual(['gh-on:Build step failed']);
  });
});
