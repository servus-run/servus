import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';

const root = fileURLToPath(new URL('../../apps/panel', import.meta.url));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
await server.listen();

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  const nowIso = new Date(Date.now() - 5 * 60_000).toISOString();

  const project = {
    id: 'proj-1',
    name: 'test2',
    description: 'Overview QA project',
    createdAt: '2026-12-01T10:00:00.000Z',
    serviceCount: 3,
    canWrite: true,
  };

  const appService = {
    id: 'svc-app',
    projectId: project.id,
    name: 'express-webhook',
    kind: 'app',
    image: 'express-hook:node22',
    source: {
      type: 'git',
      repository: 'https://github.com/acme/express-webhook-very-long-repository-name.git',
      branch: 'main',
      context: '.',
      dockerfile: 'Dockerfile',
      builder: 'railpack',
    },
    port: 3000,
    hostname: 'webhook.example.test',
    domains: [
      {
        hostname: 'webhook.example.test',
        port: 3000,
        primary: true,
        https: true,
        pathPrefix: '/api',
        basicAuth: { users: ['admin:$2a$10$hash'] },
      },
      {
        hostname: 'alt.example.test',
        port: 3000,
      },
    ],
    ports: [{ publishedPort: 8080, targetPort: 3000, protocol: 'tcp' }],
    environment: [
      { name: 'NODE_ENV', value: 'production' },
      { name: 'WEBHOOK_SECRET', secret: true, secretRef: 'sec-1' },
    ],
    mounts: [{ type: 'volume', name: 'webhook-data', target: '/app/data' }],
    resources: { cpu: 2, memoryMb: 512 },
    restartPolicy: 'on-failure',
    healthcheck: { command: ['CMD', 'curl', '-f', 'http://localhost:3000/health'], intervalSeconds: 15 },
    notes: 'Processes incoming payment provider webhooks.',
    replicas: 1,
    revision: 3,
    deployedRevision: 3,
    state: 'running',
    sourceCommit: 'a1b2c3d4e5f678901234567890abcdef12345678',
    imageDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    lastError: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: nowIso,
  };

  const dbService = {
    id: 'svc-db',
    projectId: project.id,
    name: 'orders-pg',
    kind: 'postgres',
    image: 'postgres:18-alpine',
    source: { type: 'image' },
    port: 5432,
    hostname: '',
    domains: [],
    environment: [],
    mounts: [{ type: 'volume', name: 'pgdata', target: '/var/lib/postgresql/data' }],
    replicas: 1,
    revision: 1,
    deployedRevision: 1,
    state: 'running',
    lastError: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: nowIso,
  };

  const stoppedService = {
    id: 'svc-stopped',
    projectId: project.id,
    name: 'internal-worker',
    kind: 'app',
    image: 'worker:latest',
    source: { type: 'image' },
    port: 4000,
    hostname: '',
    domains: [],
    environment: [],
    mounts: [],
    replicas: 1,
    revision: 2,
    deployedRevision: null,
    state: 'stopped',
    lastError: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: nowIso,
  };

  const servicesById = new Map([
    [appService.id, appService],
    [dbService.id, dbService],
    [stoppedService.id, stoppedService],
  ]);

  const appActions = [
    {
      id: 'act-deploy-1',
      projectId: project.id,
      serviceId: appService.id,
      type: 'deploy',
      status: 'succeeded',
      phase: 'done',
      error: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: nowIso,
    },
  ];

  const appSecurity = {
    serviceId: appService.id,
    projectId: project.id,
    serviceName: appService.name,
    image: appService.image,
    imageDigest: appService.imageDigest,
    builtFromSource: true,
    canWrite: true,
    stale: false,
    activeScan: null,
    latestScan: {
      id: 'scan-1',
      serviceId: appService.id,
      projectId: project.id,
      status: 'completed',
      imageRef: appService.image,
      imageDigest: appService.imageDigest,
      builtFromSource: true,
      scannedRunningImage: true,
      osFamily: 'debian',
      osName: '12',
      osEosl: false,
      criticalCount: 2,
      highCount: 1,
      mediumCount: 0,
      lowCount: 0,
      unknownCount: 0,
      fixableCount: 2,
      totalCount: 3,
      scannerVersion: '0.58.0',
      dbUpdatedAt: nowIso,
      error: null,
      createdAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
    },
    lastFailedScan: null,
  };

  const appMetrics = {
    cpuPercent: 1.9,
    memoryBytes: 154 * 1024 * 1024,
    memoryLimitBytes: 512 * 1024 * 1024,
    networkRxBytes: 42 * 1024 * 1024,
    networkTxBytes: 28 * 1024 * 1024,
    containers: 1,
  };

  const appHistory = {
    serviceId: appService.id,
    window: '1h',
    intervalSeconds: 60,
    retentionHours: 24,
    earliestAvailableAt: '2026-12-02T20:38:00.000Z',
    truncated: false,
    samples: [
      {
        sampledAt: '2026-12-02T20:38:00.000Z',
        status: 'ok',
        cpuPercent: 2.1,
        memoryBytes: 150 * 1024 * 1024,
        memoryLimitBytes: 512 * 1024 * 1024,
        containers: 1,
        generation: 'gen1',
      },
      {
        sampledAt: '2026-12-02T21:37:00.000Z',
        status: 'ok',
        cpuPercent: 1.9,
        memoryBytes: 154 * 1024 * 1024,
        memoryLimitBytes: 512 * 1024 * 1024,
        containers: 1,
        generation: 'gen1',
      },
    ],
  };

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.addInitScript(() => {
    window.__copiedValues = [];
    const mockClipboard = {
      writeText: async (text) => {
        window.__copiedValues.push(text);
      },
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: mockClipboard,
      configurable: true,
    });
  });

  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/v1/setup') return route.fulfill({ status: 200, json: { required: false } });
    if (path === '/api/v1/auth/session') {
      return route.fulfill({
        status: 200,
        json: {
          user: { id: 'usr-1', email: 'admin@example.test', role: 'admin', createdAt: project.createdAt },
          csrfToken: 'csrf-1',
        },
      });
    }
    if (path === '/api/v1/platform/branding') {
      return route.fulfill({
        status: 200,
        json: { brandName: 'Servus', defaultLocale: 'en', accentColor: '#235d67' },
      });
    }
    if (path === '/api/v1/runtime') {
      return route.fulfill({
        status: 200,
        json: { online: true, ingressPort: 18080, httpsConfigured: true, httpsAccess: 'direct' },
      });
    }
    if (path === '/api/v1/updates') return route.fulfill({ status: 200, json: { applyAvailable: false } });
    if (path === '/api/v1/projects') return route.fulfill({ status: 200, json: [project] });
    if (path === `/api/v1/projects/${project.id}`) return route.fulfill({ status: 200, json: project });
    if (path === `/api/v1/projects/${project.id}/services`) {
      return route.fulfill({ status: 200, json: Array.from(servicesById.values()) });
    }
    const serviceMatch = path.match(/^\/api\/v1\/services\/([^/]+)(?:\/(.*))?$/);
    if (serviceMatch) {
      const id = serviceMatch[1];
      const sub = serviceMatch[2] || '';
      const svc = servicesById.get(id);
      if (!svc) return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found' } } });
      if (!sub) return route.fulfill({ status: 200, json: svc });
      if (sub === 'actions') return route.fulfill({ status: 200, json: id === appService.id ? appActions : [] });
      if (sub === 'metrics') return route.fulfill({ status: 200, json: id === appService.id ? appMetrics : { cpuPercent: 0.4, memoryBytes: 32 * 1024 * 1024, memoryLimitBytes: 256 * 1024 * 1024, networkRxBytes: 1024, networkTxBytes: 2048, containers: 1 } });
      if (sub === 'metrics/history') return route.fulfill({ status: 200, json: { ...appHistory, serviceId: id } });
      if (sub === 'security') return route.fulfill({ status: 200, json: id === appService.id ? appSecurity : { serviceId: id, projectId: project.id, serviceName: svc.name, image: svc.image, imageDigest: null, builtFromSource: false, canWrite: true, stale: false, activeScan: null, latestScan: null, lastFailedScan: null } });
      if (sub === 'security/findings') return route.fulfill({ status: 200, json: { scanId: id === appService.id ? 'scan-1' : null, items: [], nextCursor: null } });
      if (sub === 'connection') return route.fulfill({ status: 200, json: { host: 'orders-pg.internal', port: 5432, database: 'orders', user: 'orders_rw', externalAccess: { saved: { enabled: false }, deployed: { enabled: false }, pendingChanges: false, host: null } } });
      if (sub === 'database/admin-tool') return route.fulfill({ status: 200, json: { active: false } });
      if (sub === 'configuration-changes') return route.fulfill({ status: 200, json: { status: 'not_deployed', sections: [] } });
      if (sub === 'environment' || sub === 'storage') return route.fulfill({ status: 200, json: {} });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  // 1. App service overview across dark & light modes and 375 / 768 / 1440 px viewports
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}/services/${appService.id}?tab=overview`);

      const toolbarMetrics = page.getByLabel('Live service resource summary');
      await expect(toolbarMetrics).toContainText('1.9%');
      await expect(toolbarMetrics).toContainText('154.0 MB');
      await expect(toolbarMetrics).toContainText('512.0 MB');
      await expect(toolbarMetrics).toContainText('42.0 MB / 28.0 MB');

      await expect(page.getByText('Current container measurements')).toHaveCount(0);
      await expect(page.getByText('Network received')).toHaveCount(0);
      await expect(page.getByText('Network sent')).toHaveCount(0);

      await expect(page.getByRole('heading', { name: 'Domains & ports', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'General info', exact: true })).toBeVisible();

      await expect(page.getByRole('link', { name: 'webhook.example.test/api', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'alt.example.test', exact: true })).toBeVisible();
      await expect(page.locator('.sv-overview-badge', { hasText: 'Primary' })).toBeVisible();
      await expect(page.locator('.sv-overview-badge', { hasText: 'HTTPS' })).toBeVisible();
      await expect(page.locator('.sv-overview-badge', { hasText: 'Auth' })).toBeVisible();

      await expect(page.getByText('express-webhook:3000', { exact: true })).toBeVisible();
      await expect(page.getByText('8080 → 3000/tcp', { exact: true })).toBeVisible();
      await expect(page.getByText('1 / 1 running', { exact: true })).toBeVisible();
      await expect(page.getByText('restart: on-failure', { exact: true })).toBeVisible();
      await expect(page.getByText('v3', { exact: true })).toBeVisible();
      await expect(page.getByText('a1b2c3d4e5f6', { exact: true })).toBeVisible();
      await expect(page.getByText('Processes incoming payment provider webhooks.', { exact: true })).toBeVisible();

      await expect(page.locator('.sv-overview-tile', { hasText: 'Environment' })).toContainText('2 variables');
      await expect(page.locator('.sv-overview-tile', { hasText: 'Environment' })).toContainText('1 encrypted');
      await expect(page.locator('.sv-overview-tile', { hasText: 'Storage' })).toContainText('1 mount');
      await expect(page.locator('.sv-overview-tile', { hasText: 'Storage' })).toContainText('/app/data');
      await expect(page.locator('.sv-overview-tile', { hasText: 'Resources' })).toContainText('2 vCPU · 512 MiB');
      await expect(page.locator('.sv-overview-tile.is-danger', { hasText: 'Security' })).toContainText('2 critical');

      await expect(page.getByRole('region', { name: 'Historical metrics' })).toBeVisible();

      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
        `No horizontal overflow for app overview at ${width}px (${colorScheme})`,
      );
    }
  }

  // Test copy button focus + clipboard + quick-link navigation
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/services/${appService.id}?tab=overview`);

  const copyInternalBtn = page.getByRole('button', { name: 'Copy internal address express-webhook:3000' });
  await copyInternalBtn.focus();
  await expect(copyInternalBtn).toBeFocused();
  await copyInternalBtn.click();
  const copied = await page.evaluate(() => window.__copiedValues);
  assert.ok(copied.includes('express-webhook:3000'), 'Copy button wrote internal address to clipboard');
  await expect(page.locator('.sv-overview-stack [role="status"]')).toContainText('Internal address copied to clipboard');

  await page.locator('.sv-overview-tile-link', { hasText: 'Security' }).click();
  assert.equal(new URL(page.url()).searchParams.get('tab'), 'security');

  await page.goto(`${base}/services/${appService.id}?tab=overview`);
  await page.getByRole('link', { name: 'Manage' }).click();
  assert.equal(new URL(page.url()).searchParams.get('tab'), 'domains');

  // 2. Database service overview
  await page.goto(`${base}/services/${dbService.id}?tab=overview`);
  await expect(page.getByRole('heading', { name: 'Database connection', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'General info', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Domains & ports', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Temporary admin UI/ })).toBeVisible();
  await expect(page.locator('.sv-overview-tile', { hasText: 'Resources' })).toContainText('1 vCPU · 256 MiB');

  // 3. Stopped private service overview
  await page.goto(`${base}/services/${stoppedService.id}?tab=overview`);
  const stoppedToolbar = page.getByLabel('Live service resource summary');
  await expect(stoppedToolbar).toContainText('CPU —');
  await expect(stoppedToolbar).toContainText('Memory —');
  await expect(stoppedToolbar).toContainText('Network I/O —');
  await expect(page.getByText('Private service', { exact: true })).toBeVisible();
  await expect(page.getByText('Not deployed yet', { exact: true })).toBeVisible();

  assert.deepEqual(errors, []);
  console.log('PASS service overview: app/db/stopped states, domains & ports, general info, quick tiles, clipboard, dark/light & 375/768/1440px');
} finally {
  await browser?.close();
  await server.close();
}
