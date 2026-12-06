import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';

const root = fileURLToPath(new URL('../../apps/panel', import.meta.url));

const catalog = [
  {
    id: 'directus',
    schemaVersion: 'servus-blueprint/v1',
    name: 'Directus',
    tagline: 'Headless CMS and SQL data studio.',
    category: 'cms',
    tags: ['cms', 'api'],
    description: 'Standalone Directus fixture summary for browser tests.',
    version: '2026-12-03.test',
    images: ['directus/directus:11.5.1', 'postgres:16-alpine'],
    setup: 'Sign in with admin email.',
    publisher: 'Servus Fixture',
    icon: 'directus',
    inputs: [
      { key: 'adminEmail', label: 'Administrator email', type: 'email', required: true, default: 'admin@example.com' },
      {
        key: 'databaseEngine',
        label: 'Database engine',
        type: 'select',
        default: 'postgres',
        options: [
          { value: 'postgres', label: 'PostgreSQL 16' },
          { value: 'mariadb', label: 'MariaDB 11' },
        ],
      },
    ],
    domains: [{ key: 'primary', label: 'Application domain', service: 'app', port: 8055, primary: true }],
    profiles: [
      { id: 'compact', label: 'Compact', estimatedMemoryMb: 768, estimatedCpus: 1 },
      { id: 'standard', label: 'Standard', estimatedMemoryMb: 1536, estimatedCpus: 2 },
    ],
    defaultProfile: 'standard',
    files: [],
    servicesCount: 2,
    digest: 'digest-directus',
    source: 'remote',
  },
  {
    id: 'nginx-site',
    schemaVersion: 'servus-blueprint/v1',
    name: 'Nginx Site',
    tagline: 'Pinned static Nginx container.',
    category: 'web',
    tags: ['nginx', 'web'],
    description: 'Standalone Nginx Site fixture summary for browser tests.',
    version: '2026-12-03.test',
    images: ['nginx:1.27-alpine'],
    setup: 'Open the assigned domain.',
    publisher: 'Servus Fixture',
    icon: 'nginx',
    inputs: [
      { key: 'siteTitle', label: 'Page title', type: 'text', required: true, default: 'Servus Site' },
      {
        key: 'theme',
        label: 'Accent theme',
        type: 'select',
        default: 'emerald',
        options: [
          { value: 'emerald', label: 'Emerald' },
          { value: 'slate', label: 'Slate' },
        ],
      },
      {
        key: 'cacheMaxAgeSeconds',
        label: 'Static cache max-age (seconds)',
        type: 'number',
        default: 300,
        min: 0,
        max: 86400,
        group: 'advanced',
      },
    ],
    domains: [
      { key: 'primary', label: 'Application domain', service: 'web', port: 80, primary: true },
      { key: 'preview', label: 'Preview domain', service: 'web', port: 80, subdomainPrefix: 'preview' },
    ],
    profiles: [
      { id: 'compact', label: 'Compact', estimatedMemoryMb: 64, estimatedCpus: 0.25 },
      { id: 'performance', label: 'Performance', estimatedMemoryMb: 256, estimatedCpus: 1 },
    ],
    defaultProfile: 'compact',
    files: [{ key: 'nginx_conf', service: 'web', target: '/etc/nginx/conf.d/default.conf' }],
    servicesCount: 1,
    digest: 'digest-nginx-site',
    source: 'remote',
  },
];

const server = await createServer({ root, server: { port: 0 } });
await server.listen();
const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const output = process.env.BLUEPRINT_SCREENSHOTS || '/tmp/servus-blueprint-qa';
await mkdir(output, { recursive: true });
const errors = [];

const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
page.setDefaultTimeout(10000);
page.on('pageerror', error => errors.push(error.message));

const requests = [];
const services = [];
let syncCalls = 0;

await page.route('**/api/v1/**', async route => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  if (path === '/api/v1/templates') {
    return route.fulfill({
      json: {
        templates: catalog,
        catalog: {
          source: 'remote',
          remoteConfigured: true,
          apiOrigin: 'https://api.servus.run',
          catalogVersion: '2026-12-03.test',
          syncedAt: '2026-12-03T12:00:00Z',
          templateCount: catalog.length,
          remoteCount: catalog.length,
        },
      },
    });
  }
  if (path === '/api/v1/templates/sync' && request.method() === 'POST') {
    syncCalls++;
    return route.fulfill({
      json: {
        templates: catalog,
        catalog: {
          source: 'remote',
          remoteConfigured: true,
          apiOrigin: 'https://api.servus.run',
          catalogVersion: '2026-12-03.synced',
          syncedAt: '2026-12-03T12:05:00Z',
          templateCount: catalog.length,
          remoteCount: catalog.length,
        },
      },
    });
  }
  if (path === '/api/v1/host-domain') {
    return route.fulfill({
      json: {
        available: true,
        enabled: true,
        ready: true,
        hostname: 'abc123.host.servus.run',
        busy: false,
      },
    });
  }
  if (path === '/api/v1/templates/parse' && request.method() === 'POST') {
    const body = request.postDataJSON();
    const content = typeof body?.content === 'string' ? body.content : '';
    if (content.includes('bad: [')) {
      return route.fulfill({
        status: 400,
        json: { error: { code: 'INVALID_BLUEPRINT', message: 'Invalid YAML syntax in blueprint.' } },
      });
    }
    const parsed = JSON.parse(content);
    return route.fulfill({
      json: {
        template: {
          id: parsed.id,
          schemaVersion: parsed.schemaVersion,
          name: parsed.name,
          tagline: parsed.tagline,
          category: parsed.category,
          tags: parsed.tags ?? [],
          description: parsed.description,
          version: parsed.version,
          images: parsed.services.map(s => s.image),
          setup: parsed.setup,
          publisher: parsed.publisher ?? 'Custom',
          inputs: parsed.inputs ?? [],
          domains: parsed.domains ?? [],
          profiles: (parsed.profiles ?? []).map(profile => {
            let estimatedMemoryMb = 0;
            let estimatedCpus = 0;
            for (const svc of parsed.services) {
              const ov = profile.services?.[svc.name];
              estimatedMemoryMb += ov?.memoryMb ?? svc.resources.memoryMb;
              estimatedCpus += ov?.cpus ?? svc.resources.cpus;
            }
            return {
              id: profile.id,
              label: profile.label,
              description: profile.description,
              estimatedMemoryMb,
              estimatedCpus: Math.round(estimatedCpus * 100) / 100,
            };
          }),
          defaultProfile: parsed.defaultProfile,
          files: (parsed.files ?? []).map(file => ({ key: file.key, service: file.service, target: file.target })),
          servicesCount: parsed.services.length,
          digest: 'digest-custom-sample',
          source: 'custom',
        },
      },
    });
  }
  if (request.method() === 'POST' && path.includes('/templates/')) {
    const templateId = path.split('/').pop();
    const input = request.postDataJSON();
    requests.push({ path, input });
    const created = [];
    if (templateId === 'directus') {
      const dbKind = input.inputs?.databaseEngine || 'mariadb';
      created.push({
        id: `tpl-db-${services.length + 1}`,
        projectId: 'p1',
        name: `${input.name}-${dbKind}`,
        kind: dbKind,
        image: dbKind === 'postgres' ? 'postgres:17-alpine' : 'mariadb:11.4.13',
        port: dbKind === 'postgres' ? 5432 : 3306,
        hostname: `${input.name}-${dbKind}.internal`,
        replicas: 1,
        revision: 1,
        deployedRevision: 1,
        state: 'running',
        domains: [],
        database: { database: 'directus', user: 'directus' },
        createdAt: '2026-12-03T01:00:00Z',
        updatedAt: '2026-12-03T01:00:00Z',
        lastError: null,
      });
    }
    const appSvc = {
      id: `tpl-app-${services.length + 1}`,
      projectId: 'p1',
      name: input.name,
      kind: 'app',
      image: templateId === 'directus' ? 'directus/directus:11.15.4' : 'nginx:1.27-alpine',
      port: 80,
      hostname: `${input.name}.internal`,
      replicas: 1,
      revision: 1,
      deployedRevision: 1,
      state: 'running',
      domains: [],
      createdAt: '2026-12-03T01:00:00Z',
      updatedAt: '2026-12-03T01:00:00Z',
      lastError: null,
    };
    created.push(appSvc);
    services.push(...created);
    return route.fulfill({
      status: 202,
      json: {
        mode: 'services',
        primaryServiceId: appSvc.id,
        services: created,
        actions: created.map((svc, idx) => ({
          id: `tpl-a-${services.length}-${idx}`,
          serviceId: svc.id,
          projectId: 'p1',
          type: 'deploy',
          status: 'queued',
          phase: 'queued',
          error: null,
          createdAt: '2026-12-03T01:00:00Z',
          updatedAt: '2026-12-03T01:00:00Z',
          finishedAt: null,
        })),
      },
    });
  }
  const singleServiceMatch = path.match(/^\/api\/v1\/services\/([^/]+)$/);
  if (singleServiceMatch) {
    const hit = services.find((item) => item.id === singleServiceMatch[1]);
    if (hit) return route.fulfill({ json: hit });
  }
  if (path === '/api/v1/projects/p1/services') {
    return route.fulfill({ json: services });
  }
  if (path === '/api/v1/projects/p1/compose') {
    return route.fulfill({ json: [] });
  }
  const data =
    path === '/api/v1/auth/session'
      ? { user: { id: 'u1', role: 'admin', email: 'admin@example.test' }, csrfToken: 'csrf-1' }
      : path === '/api/v1/projects'
        ? [{ id: 'p1', name: 'myproj', description: '', canWrite: true, serviceCount: services.length, createdAt: '2026-12-03T01:00:00Z' }]
        : path === '/api/v1/projects/p1'
          ? { id: 'p1', name: 'myproj', description: '', canWrite: true, serviceCount: services.length, createdAt: '2026-12-03T01:00:00Z' }
          : path.endsWith('/configuration-changes')
            ? { status: 'not_deployed', sections: [] }
            : path.endsWith('/actions') || path === '/api/v1/actions'
              ? []
              : {};
  return route.fulfill({ json: data });
});

try {
  await page.goto(`${base}/projects/p1?tab=templates`);
  const region = page.getByRole('region', { name: 'Application templates', exact: true });
  const form = page.getByRole('form', { name: 'Application templates', exact: true });
  await expect(form).toBeVisible();
  await expect(region.getByText('Remote API')).toBeVisible();

  await region.getByRole('button', { name: 'Sync catalog', exact: true }).click();
  await expect.poll(() => syncCalls).toBe(1);

  await form.getByRole('combobox', { name: 'Application', exact: true }).selectOption('nginx-site');
  await expect(form.getByText('/etc/nginx/conf.d/default.conf')).toBeVisible();
  await form.getByRole('textbox', { name: 'Workload name', exact: true }).fill('landing');
  await form.getByRole('radio', { name: /Performance/ }).click();
  await form.getByRole('checkbox', { name: 'Auto-generate HTTPS domain' }).check();
  await expect(form.getByText('https://myproj-landing.abc123.host.servus.run')).toBeVisible();
  await form.getByRole('textbox', { name: 'Page title', exact: true }).fill('Launch Page');
  await form.getByRole('combobox', { name: 'Accent theme', exact: true }).selectOption('slate');
  await form.getByText(/Advanced blueprint options/).click();
  await form.getByRole('spinbutton', { name: 'Static cache max-age (seconds)', exact: true }).fill('7200');
  await form.getByRole('button', { name: 'Deploy template', exact: true }).click();
  await expect(page).toHaveURL(/\/services\/tpl-app-1$/);
  await expect(page.locator('.sv-service-crumb-title')).toContainText('landing');

  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], {
    path: '/api/v1/projects/p1/templates/nginx-site',
    input: {
      name: 'landing',
      autoDomain: true,
      profile: 'performance',
      inputs: {
        siteTitle: 'Launch Page',
        theme: 'slate',
        cacheMaxAgeSeconds: 7200,
      },
    },
  });

  await page.goto(`${base}/projects/p1?tab=templates`);
  await form.getByRole('combobox', { name: 'Application', exact: true }).selectOption('directus');
  await form.getByRole('textbox', { name: 'Workload name', exact: true }).fill('cms');
  await form.getByRole('combobox', { name: 'Database engine', exact: true }).selectOption('mariadb');
  await form.getByRole('button', { name: 'Deploy template', exact: true }).click();
  await expect(page).toHaveURL(/\/services\/tpl-app-/);
  await expect(page.getByLabel('Project navigation')).toContainText('cms-mariadb');
  assert.equal(requests[1].input.inputs.databaseEngine, 'mariadb');

  await page.goto(`${base}/projects/p1?tab=templates`);
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
      true,
      `${width}: no horizontal overflow`,
    );
    await page.screenshot({ path: `${output}/blueprints-${width}.png`, fullPage: true });
  }

  // Test Paste Blueprint mode: invalid syntax error -> Load sample -> Validate -> Deploy
  await region.getByRole('tab', { name: 'Paste Blueprint', exact: true }).click();
  const pasteBox = region.getByLabel('Blueprint JSON or YAML');
  await expect(pasteBox).toBeVisible();
  await pasteBox.fill('bad: [');
  await region.getByRole('button', { name: 'Validate blueprint', exact: true }).click();
  await expect(region.getByText('Invalid YAML syntax in blueprint.')).toBeVisible();

  await region.getByRole('button', { name: 'Load sample', exact: true }).click();
  await region.getByRole('button', { name: 'Validate blueprint', exact: true }).click();
  await expect(region.getByText(/Validated Custom Nginx Page/)).toBeVisible();

  await form.getByRole('textbox', { name: 'Workload name', exact: true }).fill('pasted-web');
  await form.getByRole('radio', { name: /Standard/ }).click();
  await form.getByRole('textbox', { name: 'Page title', exact: true }).fill('My Pasted Landing');
  await form.getByRole('button', { name: 'Deploy template', exact: true }).click();
  await expect(page).toHaveURL(/\/services\/tpl-app-/);
  await expect(page.locator('.sv-service-crumb-title')).toContainText('pasted-web');

  assert.equal(requests.length, 3);
  assert.equal(requests[2].path, '/api/v1/projects/p1/templates/custom');
  assert.equal(requests[2].input.name, 'pasted-web');
  assert.equal(requests[2].input.profile, 'standard');
  assert.deepEqual(requests[2].input.inputs, { siteTitle: 'My Pasted Landing' });
  assert.equal(typeof requests[2].input.content, 'string');
  assert.equal(requests[2].input.content.includes('"id": "custom-nginx"'), true);

  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
      true,
      `paste ${width}: no horizontal overflow`,
    );
    await page.screenshot({ path: `${output}/blueprints-paste-${width}.png`, fullPage: true });
  }

  assert.deepEqual(errors, []);
  console.log(`PASS blueprint dynamic form, remote sync, paste blueprint, resource profiles, auto-domain, and responsive QA at ${output}`);
} finally {
  await browser.close();
  await server.close();
}
