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
  const nowIso = '2026-12-02T22:00:00.000Z';

  let savedService = {
    id: 'svc-source-enhanced',
    projectId: 'proj-enhanced',
    name: 'express-webhook',
    kind: 'app',
    image: 'nginx:alpine',
    source: { type: 'image' },
    port: 3000,
    hostname: 'webhook.example.test',
    replicas: 1,
    revision: 1,
    deployedRevision: 1,
    state: 'running',
    domains: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let uploads = [
    {
      id: 'upl-1',
      projectId: 'proj-enhanced',
      filename: 'old-release.tar.gz',
      sizeBytes: 1024 * 512,
      sha256: '1111111111111111111111111111111111111111111111111111111111111111',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'upl-2',
      projectId: 'proj-enhanced',
      filename: 'backup.tar.gz',
      sizeBytes: 1024 * 128,
      sha256: '2222222222222222222222222222222222222222222222222222222222222222',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
  ];

  const patches = [];
  const errors = [];

  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === '/api/v1/setup') return route.fulfill({ status: 200, json: { required: false } });
    if (path === '/api/v1/auth/session') {
      return route.fulfill({
        status: 200,
        json: {
          user: { id: 'usr-1', email: 'admin@example.test', role: 'admin', createdAt: nowIso },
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
    if (path === '/api/v1/integrations/github') return route.fulfill({ status: 200, json: { connected: true } });
    if (path === '/api/v1/projects') {
      return route.fulfill({
        status: 200,
        json: [{ id: savedService.projectId, name: 'test2', description: '', createdAt: nowIso, serviceCount: 1, canWrite: true }],
      });
    }
    if (path === `/api/v1/projects/${savedService.projectId}/services`) {
      return route.fulfill({ status: 200, json: [savedService] });
    }
    if (path === `/api/v1/projects/${savedService.projectId}/source-uploads`) {
      if (method === 'GET') return route.fulfill({ status: 200, json: { uploads } });
      if (method === 'POST') {
        const filename = req.headers()['x-upload-filename'] || 'fresh-app.tar.gz';
        const created = {
          id: `upl-${uploads.length + 1}`,
          projectId: savedService.projectId,
          filename,
          sizeBytes: 2048,
          sha256: '3333333333333333333333333333333333333333333333333333333333333333',
          createdAt: nowIso,
        };
        uploads = [created, ...uploads];
        return route.fulfill({ status: 201, json: created });
      }
    }
    const delMatch = path.match(/^\/api\/v1\/projects\/proj-enhanced\/source-uploads\/([^/]+)$/);
    if (delMatch && method === 'DELETE') {
      uploads = uploads.filter((u) => u.id !== delMatch[1]);
      return route.fulfill({ status: 200, json: { deleted: true } });
    }
    if (path === `/api/v1/services/${savedService.id}`) {
      if (method === 'GET') return route.fulfill({ status: 200, json: savedService });
      if (method === 'PATCH') {
        const patch = req.postDataJSON();
        patches.push(structuredClone(patch));
        assert.equal(patch.expectedRevision, savedService.revision);
        const { expectedRevision, ...rest } = patch;
        savedService = { ...savedService, ...rest, revision: savedService.revision + 1 };
        if (savedService.registry?.password) {
          savedService.registry = {
            server: savedService.registry.server,
            username: savedService.registry.username,
            secretRef: 'sec-reg-1',
          };
        }
        return route.fulfill({ status: 200, json: savedService });
      }
    }
    if (path === `/api/v1/services/${savedService.id}/metrics`) {
      return route.fulfill({ status: 200, json: { cpuPercent: 1.1, memoryBytes: 64 * 1024 * 1024, memoryLimitBytes: 512 * 1024 * 1024, networkRxBytes: 1024, networkTxBytes: 1024, containers: 1 } });
    }
    if (path === `/api/v1/services/${savedService.id}/actions`) return route.fulfill({ status: 200, json: [] });
    if (path === `/api/v1/services/${savedService.id}/security`) {
      return route.fulfill({ status: 200, json: { serviceId: savedService.id, projectId: savedService.projectId, serviceName: savedService.name, image: savedService.image, imageDigest: null, builtFromSource: false, canWrite: true, stale: false, activeScan: null, latestScan: null, lastFailedScan: null } });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/services/${savedService.id}?tab=source`);

  const form = page.getByRole('form', { name: 'Application source' });
  await form.waitFor();

  // 1. Docker image registry auto-sync + password toggle
  await form.getByRole('textbox', { name: 'Docker image', exact: true }).fill('ghcr.io/acme/app:1.0');
  await expect(form.locator('.sv-source-meta-pill', { hasText: 'ghcr.io' })).toBeVisible();
  await form.getByRole('checkbox', { name: 'Authenticate to a private registry' }).check();
  await expect(form.getByRole('textbox', { name: 'Registry hostname', exact: true })).toHaveValue('ghcr.io');
  await form.getByRole('textbox', { name: 'Registry username', exact: true }).fill('octocat');
  const regPw = form.locator('input[name="registry-password"]');
  await regPw.fill('secret-token');
  await expect(regPw).toHaveAttribute('type', 'password');
  const pwToggle = form.getByRole('button', { name: 'Show password', exact: true });
  await expect(pwToggle).toHaveAttribute('aria-pressed', 'false');
  await pwToggle.click();
  await expect(regPw).toHaveAttribute('type', 'text');
  await expect(form.getByRole('button', { name: 'Hide password', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await form.getByRole('button', { name: 'Hide password', exact: true }).click();
  await expect(regPw).toHaveAttribute('type', 'password');
  await form.getByRole('checkbox', { name: 'Authenticate to a private registry' }).uncheck();

  // 2. GitHub two-card workflow: live repo preview, commit status switch, builder radio cards, build resources
  await form.getByRole('radio', { name: 'GitHub', exact: true }).locator('..').click();
  await expect(form.getByRole('heading', { name: 'Application source', exact: true })).toBeVisible();
  await expect(form.getByRole('heading', { name: 'Build', exact: true })).toBeVisible();

  await form.getByRole('textbox', { name: 'GitHub repository', exact: true }).fill('234-studio/234.studio-new');
  const previewLink = form.locator('.sv-source-repo-link');
  await expect(previewLink).toContainText('github.com / 234-studio/234.studio-new');
  await expect(previewLink).toHaveAttribute('href', 'https://github.com/234-studio/234.studio-new');

  const commitSwitch = form.locator('input[name="github-commit-status"]');
  await expect(commitSwitch).toHaveAttribute('switch', '');
  await expect(commitSwitch).toBeChecked();
  await commitSwitch.uncheck();
  await expect(commitSwitch).not.toBeChecked();

  await expect(form.getByRole('textbox', { name: 'Dockerfile', exact: true })).toBeVisible();
  await form.getByRole('radio', { name: /Railpack/ }).locator('..').click();
  await expect(form.getByRole('textbox', { name: 'Dockerfile', exact: true })).toHaveCount(0);
  await expect(form.locator('.sv-source-build-note')).toContainText('Railpack');

  await form.getByText('Advanced build settings', { exact: true }).click();
  await form.getByRole('spinbutton', { name: 'Build CPU quota (%)' }).fill('200');
  await form.getByRole('spinbutton', { name: 'Build memory (MiB)' }).fill('1024');
  await form.getByRole('spinbutton', { name: 'Build timeout (s)' }).fill('300');

  await form.getByRole('button', { name: 'Save configuration' }).click();
  await expect(form.getByText('Configuration saved', { exact: true })).toBeVisible();
  const ghPatch = patches.at(-1);
  assert.equal(ghPatch.source.type, 'git');
  assert.equal(ghPatch.source.repository, 'https://github.com/234-studio/234.studio-new');
  assert.equal(ghPatch.source.builder, 'railpack');
  assert.equal(ghPatch.source.githubCommitStatus, false);
  assert.deepEqual(ghPatch.source.buildResources, { cpuQuotaPercent: 200, memoryMb: 1024, timeoutSeconds: 300 });

  // 3. Inline Dockerfile templates & build resources
  await form.getByRole('radio', { name: 'Inline Dockerfile', exact: true }).locator('..').click();
  await form.getByRole('button', { name: 'Node 22', exact: true }).click();
  await expect(form.locator('textarea[name="dockerfile-content"]')).toHaveValue(/FROM node:22-alpine/);
  await form.getByRole('checkbox', { name: 'Generate an environment file before building' }).check();
  await form.getByRole('spinbutton', { name: 'Build timeout (s)' }).fill('120');
  await form.getByRole('button', { name: 'Save configuration' }).click();
  await expect(form.getByText('Configuration saved', { exact: true })).toBeVisible();
  const dfPatch = patches.at(-1);
  assert.equal(dfPatch.source.type, 'dockerfile');
  assert.match(dfPatch.source.dockerfileContent, /^FROM node:22-alpine/);
  assert.equal(dfPatch.source.envFile, '.env');
  assert.equal(dfPatch.source.buildResources.timeoutSeconds, 120);

  // 4. Code upload dropzone, project archive history, selection, deletion & upload
  await form.getByRole('radio', { name: 'Code upload', exact: true }).locator('..').click();
  await expect(form.getByText('old-release.tar.gz', { exact: true })).toBeVisible();
  await expect(form.getByText('backup.tar.gz', { exact: true })).toBeVisible();

  await form.locator('.sv-source-upload-row', { hasText: 'old-release.tar.gz' }).getByRole('button', { name: 'Use archive' }).click();
  await expect(form.locator('.sv-source-upload-active')).toContainText('old-release.tar.gz');
  await expect(form.getByRole('button', { name: 'Delete old-release.tar.gz' })).toBeDisabled();

  await form.getByRole('button', { name: 'Delete backup.tar.gz' }).click();
  await expect(form.getByText('backup.tar.gz', { exact: true })).toHaveCount(0);

  const fileInput = form.locator('input[type="file"]');
  await fileInput.setInputFiles({
    name: 'fresh-app.tar.gz',
    mimeType: 'application/gzip',
    buffer: Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  });
  await expect(form.locator('.sv-source-upload-active')).toContainText('fresh-app.tar.gz');
  await form.getByRole('button', { name: 'Save configuration' }).click();
  await expect(form.getByText('Configuration saved', { exact: true })).toBeVisible();
  assert.equal(patches.at(-1).source.type, 'upload');
  assert.equal(patches.at(-1).source.filename, 'fresh-app.tar.gz');

  // 5. Responsive & dark/light check across 375 / 768 / 1440 px
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const tabLabel of ['GitHub', 'Git', 'Inline Dockerfile', 'Code upload', 'Docker image']) {
        await form.getByRole('radio', { name: tabLabel, exact: true }).locator('..').click();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          true,
          `No horizontal overflow on ${tabLabel} at ${width}px (${colorScheme})`,
        );
      }
    }
  }

  assert.deepEqual(errors, []);
  console.log('PASS enhanced source UI: two-card Source+Build, builder cards, GitHub preview+switch, registry sync+toggle, Dockerfile templates, archive dropzone+history, dark/light & 375/768/1440px');
} finally {
  await browser?.close();
  await server.close();
}
