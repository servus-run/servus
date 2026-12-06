import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { Store } from '../../src/server/store.js';
import { compileComposeDefinition, parseComposeDefinition } from '../../src/agent/compose-configuration.js';
import { computeCatalogSha256 } from '../../src/server/blueprint-compiler.js';
import { servusBlueprintSchema, type ServusBlueprintV1 } from '../../src/shared/template-blueprint.js';
import type { agentRequest } from '../../src/agent/client.js';

function createRemoteFixtureBlueprints(): ServusBlueprintV1[] {
  const specs = [
    {
      schemaVersion: 'servus-blueprint/v1',
      id: 'directus',
      name: 'Directus',
      tagline: 'Headless CMS and API backed by SQL.',
      description: 'Standalone Directus test fixture blueprint with conditional DB and Redis cache.',
      category: 'cms',
      tags: ['cms', 'api'],
      version: '2026-12-03.1',
      publisher: 'Directus Fixture',
      icon: 'directus',
      setup: 'Sign in with the configured admin email.',
      inputs: [
        { key: 'adminEmail', label: 'Administrator email', type: 'email', required: true, default: 'admin@example.com' },
        { key: 'adminPassword', label: 'Administrator password', type: 'password', secret: true },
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
        { key: 'enableCache', label: 'Enable Redis cache', type: 'boolean', default: true },
      ],
      secrets: [
        { key: 'appKey', format: 'uuid', bytes: 16 },
        { key: 'appSecret', format: 'hex', bytes: 32 },
        { key: 'dbPassword', format: 'base64url', bytes: 32 },
        { key: 'generatedAdminPassword', format: 'alphanumeric', bytes: 20 },
      ],
      domains: [{ key: 'primary', label: 'Application domain', service: 'app', port: 8055, primary: true }],
      defaultProfile: 'standard',
      profiles: [
        {
          id: 'compact',
          label: 'Compact',
          services: {
            app: { cpus: 0.5, memoryMb: 512 },
            postgres: { cpus: 0.5, memoryMb: 256 },
            mariadb: { cpus: 0.5, memoryMb: 256 },
            cache: { cpus: 0.25, memoryMb: 128 },
          },
        },
        {
          id: 'standard',
          label: 'Standard',
          services: {
            app: { cpus: 1, memoryMb: 1024 },
            postgres: { cpus: 1, memoryMb: 512 },
            mariadb: { cpus: 1, memoryMb: 512 },
            cache: { cpus: 0.5, memoryMb: 256 },
          },
        },
      ],
      files: [],
      volumes: [
        { name: 'uploads' },
        { name: 'postgres_data', when: { input: 'databaseEngine', equals: 'postgres' } },
        { name: 'mariadb_data', when: { input: 'databaseEngine', equals: 'mariadb' } },
      ],
      networks: [{ name: 'app' }, { name: 'internal', internal: true }],
      services: [
        {
          name: 'app',
          image: 'directus/directus:11.5.1',
          expose: [8055],
          dependsOn: ['postgres', 'mariadb', 'cache'],
          volumes: [{ volume: 'uploads', target: '/directus/uploads' }],
          networks: ['app', 'internal'],
          resources: { cpus: 1, memoryMb: 1024 },
          environment: {
            KEY: '{{secrets.appKey}}',
            SECRET: '{{secrets.appSecret}}',
            PUBLIC_URL: '{{domains.primary.url|http://localhost:8055}}',
            ADMIN_EMAIL: '{{inputs.adminEmail}}',
            ADMIN_PASSWORD: [
              { when: { inputTruthy: 'adminPassword' }, value: '{{inputs.adminPassword}}' },
              { value: '{{secrets.generatedAdminPassword}}' },
            ],
            DB_CLIENT: [
              { when: { input: 'databaseEngine', equals: 'postgres' }, value: 'pg' },
              { when: { input: 'databaseEngine', equals: 'mariadb' }, value: 'mysql' },
            ],
            DB_HOST: [
              { when: { input: 'databaseEngine', equals: 'postgres' }, value: 'postgres' },
              { when: { input: 'databaseEngine', equals: 'mariadb' }, value: 'mariadb' },
            ],
            DB_PORT: [
              { when: { input: 'databaseEngine', equals: 'postgres' }, value: '5432' },
              { when: { input: 'databaseEngine', equals: 'mariadb' }, value: '3306' },
            ],
            DB_DATABASE: 'directus',
            DB_USER: 'directus',
            DB_PASSWORD: '{{secrets.dbPassword}}',
            CACHE_ENABLED: [
              { when: { inputTruthy: 'enableCache' }, value: 'true' },
              { value: 'false' },
            ],
            REDIS: { when: { inputTruthy: 'enableCache' }, value: 'redis://cache:6379' },
          },
        },
        {
          name: 'postgres',
          image: 'postgres:16-alpine',
          when: { input: 'databaseEngine', equals: 'postgres' },
          volumes: [{ volume: 'postgres_data', target: '/var/lib/postgresql/data' }],
          networks: ['internal'],
          resources: { cpus: 0.5, memoryMb: 256 },
          environment: { POSTGRES_USER: 'directus', POSTGRES_DB: 'directus', POSTGRES_PASSWORD: '{{secrets.dbPassword}}' },
        },
        {
          name: 'mariadb',
          image: 'mariadb:11.4',
          when: { input: 'databaseEngine', equals: 'mariadb' },
          volumes: [{ volume: 'mariadb_data', target: '/var/lib/mysql' }],
          networks: ['internal'],
          resources: { cpus: 0.5, memoryMb: 256 },
          environment: { MARIADB_USER: 'directus', MARIADB_DATABASE: 'directus', MARIADB_PASSWORD: '{{secrets.dbPassword}}', MARIADB_ROOT_PASSWORD: '{{secrets.dbPassword}}' },
        },
        {
          name: 'cache',
          image: 'redis:7.4-alpine',
          when: { inputTruthy: 'enableCache' },
          networks: ['internal'],
          resources: { cpus: 0.25, memoryMb: 128 },
        },
      ],
    },
    {
      schemaVersion: 'servus-blueprint/v1',
      id: 'listmonk',
      name: 'Listmonk',
      tagline: 'Newsletter and mailing list manager.',
      description: 'Standalone Listmonk test fixture blueprint with inline TOML config.',
      category: 'communication',
      tags: ['newsletter'],
      version: '2026-12-03.1',
      publisher: 'Listmonk Fixture',
      icon: 'listmonk',
      setup: 'Run installer on first boot.',
      inputs: [],
      secrets: [{ key: 'dbPassword', format: 'base64url', bytes: 32 }],
      domains: [{ key: 'primary', label: 'Application domain', service: 'app', port: 9000, primary: true }],
      defaultProfile: 'compact',
      profiles: [{ id: 'compact', label: 'Compact', services: { app: { cpus: 0.5, memoryMb: 256 }, database: { cpus: 0.5, memoryMb: 256 } } }],
      files: [
        {
          key: 'listmonk_config',
          service: 'app',
          target: '/listmonk/config.toml',
          mode: 292,
          content: '[app]\naddress = "0.0.0.0:9000"\n',
        },
      ],
      volumes: [{ name: 'pgdata' }],
      networks: [{ name: 'app' }, { name: 'internal', internal: true }],
      services: [
        { name: 'app', image: 'listmonk/listmonk:v4.1.0', expose: [9000], dependsOn: ['database'], networks: ['app', 'internal'], resources: { cpus: 0.5, memoryMb: 256 }, environment: { LISTMONK_db__password: '{{secrets.dbPassword}}' } },
        { name: 'database', image: 'postgres:16-alpine', volumes: [{ volume: 'pgdata', target: '/var/lib/postgresql/data' }], networks: ['internal'], resources: { cpus: 0.5, memoryMb: 256 }, environment: { POSTGRES_PASSWORD: '{{secrets.dbPassword}}' } },
      ],
    },
    {
      schemaVersion: 'servus-blueprint/v1',
      id: 'meilisearch',
      name: 'Meilisearch',
      tagline: 'Fast search engine.',
      description: 'Standalone Meilisearch test fixture blueprint.',
      category: 'search',
      tags: ['search'],
      version: '2026-12-03.1',
      publisher: 'Meilisearch Fixture',
      icon: 'meilisearch',
      setup: 'Use generated master key.',
      inputs: [],
      secrets: [{ key: 'masterKey', format: 'hex', bytes: 24 }],
      domains: [{ key: 'primary', label: 'Application domain', service: 'app', port: 7700, primary: true }],
      defaultProfile: 'compact',
      profiles: [{ id: 'compact', label: 'Compact', services: { app: { cpus: 0.5, memoryMb: 512 } } }],
      files: [],
      volumes: [{ name: 'meili_data' }],
      networks: [{ name: 'app' }],
      services: [
        {
          name: 'app',
          image: 'getmeili/meilisearch:v1.12.8',
          expose: [7700],
          volumes: [{ volume: 'meili_data', target: '/meili_data' }],
          networks: ['app'],
          resources: { cpus: 0.5, memoryMb: 512 },
          environment: { MEILI_MASTER_KEY: '{{secrets.masterKey}}' },
        },
      ],
    },
    {
      schemaVersion: 'servus-blueprint/v1',
      id: 'nginx-site',
      name: 'Nginx Site',
      tagline: 'Pinned Nginx static web server with inline config.',
      description: 'Standalone Nginx Site test fixture blueprint.',
      category: 'web',
      tags: ['nginx', 'web'],
      version: '2026-12-03.1',
      publisher: 'Nginx Fixture',
      icon: 'nginx',
      setup: 'Visit the assigned domain.',
      inputs: [
        { key: 'siteTitle', label: 'Page title', type: 'text', required: true, default: 'Servus Site' },
        { key: 'headline', label: 'Headline', type: 'text', default: 'Deployed with Servus' },
        { key: 'theme', label: 'Accent theme', type: 'select', default: 'emerald', options: [{ value: 'emerald', label: 'Emerald' }, { value: 'slate', label: 'Slate' }] },
        { key: 'enableGzip', label: 'Gzip compression', type: 'select', default: 'on', options: [{ value: 'on', label: 'Enabled' }, { value: 'off', label: 'Disabled' }] },
        { key: 'cacheMaxAgeSeconds', label: 'Static cache max-age (seconds)', type: 'number', default: 300, min: 0, max: 86400, group: 'advanced' },
      ],
      secrets: [],
      domains: [
        { key: 'primary', label: 'Application domain', service: 'web', port: 80, primary: true },
        { key: 'preview', label: 'Preview domain', service: 'web', port: 80, subdomainPrefix: 'preview' },
      ],
      defaultProfile: 'compact',
      profiles: [
        { id: 'compact', label: 'Compact', services: { web: { cpus: 0.25, memoryMb: 64 } } },
        { id: 'performance', label: 'Performance', services: { web: { cpus: 1, memoryMb: 256 } } },
      ],
      files: [
        {
          key: 'nginx_conf',
          service: 'web',
          target: '/etc/nginx/conf.d/default.conf',
          mode: 292,
          content: 'server {\n  listen 80;\n  root /usr/share/nginx/html;\n  gzip {{inputs.enableGzip}};\n  location / {\n    add_header Cache-Control "public, max-age={{inputs.cacheMaxAgeSeconds}}";\n    try_files $uri $uri/ /index.html;\n  }\n}\n',
        },
        {
          key: 'index_html',
          service: 'web',
          target: '/usr/share/nginx/html/index.html',
          mode: 292,
          content: '<!doctype html><html><body data-theme="{{inputs.theme}}"><h1>{{inputs.siteTitle}}</h1><p>{{inputs.headline}}</p></body></html>\n',
        },
      ],
      volumes: [],
      networks: [{ name: 'app' }],
      services: [
        { name: 'web', image: 'nginx:1.27-alpine', expose: [80], networks: ['app'], resources: { cpus: 0.25, memoryMb: 64 } },
      ],
    },
    {
      schemaVersion: 'servus-blueprint/v1',
      id: 'planka',
      name: 'Planka',
      tagline: 'Realtime kanban board.',
      description: 'Standalone Planka test fixture blueprint.',
      category: 'project-management',
      tags: ['kanban'],
      version: '2026-12-03.1',
      publisher: 'Planka Fixture',
      icon: 'planka',
      setup: 'Open the board and log in.',
      inputs: [
        { key: 'adminEmail', label: 'Administrator email', type: 'email', required: true, default: 'admin@example.com' },
        { key: 'adminPassword', label: 'Administrator password', type: 'password', secret: true },
      ],
      secrets: [
        { key: 'secretKey', format: 'hex', bytes: 32 },
        { key: 'dbPassword', format: 'base64url', bytes: 32 },
        { key: 'generatedAdminPassword', format: 'alphanumeric', bytes: 20 },
      ],
      domains: [{ key: 'primary', label: 'Application domain', service: 'app', port: 1337, primary: true }],
      defaultProfile: 'compact',
      profiles: [
        { id: 'compact', label: 'Compact', services: { app: { cpus: 0.5, memoryMb: 512 }, postgres: { cpus: 0.5, memoryMb: 256 } } },
        { id: 'standard', label: 'Standard', services: { app: { cpus: 1, memoryMb: 1024 }, postgres: { cpus: 1, memoryMb: 512 } } },
      ],
      files: [],
      volumes: [{ name: 'pgdata' }],
      networks: [{ name: 'app' }, { name: 'internal', internal: true }],
      services: [
        {
          name: 'app',
          image: 'ghcr.io/plankanban/planka:1.24.3',
          expose: [1337],
          dependsOn: ['postgres'],
          networks: ['app', 'internal'],
          resources: { cpus: 0.5, memoryMb: 512 },
          environment: {
            BASE_URL: '{{domains.primary.url|http://localhost:1337}}',
            SECRET_KEY: '{{secrets.secretKey}}',
            DATABASE_URL: 'postgresql://planka:{{secrets.dbPassword}}@postgres:5432/planka',
            DEFAULT_ADMIN_EMAIL: '{{inputs.adminEmail}}',
            DEFAULT_ADMIN_PASSWORD: [
              { when: { inputTruthy: 'adminPassword' }, value: '{{inputs.adminPassword}}' },
              { value: '{{secrets.generatedAdminPassword}}' },
            ],
          },
        },
        {
          name: 'postgres',
          image: 'postgres:16-alpine',
          volumes: [{ volume: 'pgdata', target: '/var/lib/postgresql/data' }],
          networks: ['internal'],
          resources: { cpus: 0.5, memoryMb: 256 },
          environment: { POSTGRES_USER: 'planka', POSTGRES_DB: 'planka', POSTGRES_PASSWORD: '{{secrets.dbPassword}}' },
        },
      ],
    },
  ];
  return specs.map(spec => servusBlueprintSchema.parse(spec));
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function startCatalogServer(initialBlueprints: ServusBlueprintV1[]) {
  let blueprints = structuredClone(initialBlueprints);
  let mode: 'ok' | 'bad_sha' | 'offline' = 'ok';
  let requestCount = 0;

  const server = createServer((req, res) => {
    requestCount++;
    if (mode === 'offline') {
      res.statusCode = 503;
      res.end('unavailable');
      return;
    }
    if (req.url !== '/api/templates/catalog') {
      res.statusCode = 404;
      res.end();
      return;
    }
    const sha256 = mode === 'bad_sha' ? '0'.repeat(64) : computeCatalogSha256(blueprints);
    const etag = `"${sha256.slice(0, 24)}"`;
    if (req.headers['if-none-match'] === etag && mode === 'ok') {
      res.statusCode = 304;
      res.setHeader('ETag', etag);
      res.end();
      return;
    }
    const body = JSON.stringify({
      schemaVersion: 'servus-catalog/v1',
      catalogVersion: `2026-12-03.${sha256.slice(0, 8)}`,
      generatedAt: new Date().toISOString(),
      sha256,
      templates: blueprints,
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('ETag', etag);
    res.end(body);
  });

  await new Promise<void>(resolveReady => server.listen(0, '127.0.0.1', resolveReady));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind catalog test server');
  cleanup.push(() => new Promise<void>(resolveClose => server.close(() => resolveClose())));

  return {
    origin: `http://127.0.0.1:${address.port}`,
    getRequestCount: () => requestCount,
    setBlueprints: (next: ServusBlueprintV1[]) => {
      blueprints = structuredClone(next);
    },
    setMode: (next: 'ok' | 'bad_sha' | 'offline') => {
      mode = next;
    },
  };
}

async function createPanelFixture(options: { apiOrigin?: string; catalogUrl?: string; dataDir?: string } = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'servus-tpl-catalog-'));
  const store = new Store(dataDir);
  const actor = store.isSetup()
    ? (store.findUser('admin@example.test') as NonNullable<ReturnType<Store['findUser']>>)
    : store.setup('admin@example.test', 'fixture-hash');
  const project = store.listProjects()[0] ?? store.createProject('blueprints');
  const runtimeRequest = vi.fn(async (path: string, body?: { revision: number }) =>
    path === '/compose/apply' ? { state: 'running', revision: body!.revision, logs: '' } : {},
  );
  const templatesCatalogOpt = options.catalogUrl
    ? { dataDir, catalogUrl: options.catalogUrl, allowLocalHttp: true }
    : options.apiOrigin
      ? { dataDir, apiOrigin: options.apiOrigin, allowLocalHttp: true }
      : undefined;
  const app = await createApp({
    dataDir,
    store,
    agentRequest: runtimeRequest as unknown as typeof agentRequest,
    ...(templatesCatalogOpt ? { templatesCatalog: templatesCatalogOpt } : {}),
  });

  cleanup.push(async () => {
    await app.close();
    store.close();
    if (!options.dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  const session = store.createSession(actor.id);
  const headers = {
    cookie: `panel_session=${session.token}`,
    'x-csrf-token': session.csrfToken,
  };
  return { app, store, actor, project, headers, dataDir };
}

describe('servus-blueprint/v1 dynamic catalog, remote fixture blueprints, and Compose compilation', () => {
  it('syncs remote fixture blueprints over HTTP, caches on disk, honors ETag 304, and reloads updates', async () => {
    const remoteBlueprints = createRemoteFixtureBlueprints();
    expect(remoteBlueprints).toHaveLength(5);

    const dataDir = mkdtempSync(join(tmpdir(), 'servus-tpl-persist-'));
    cleanup.push(async () => rmSync(dataDir, { recursive: true, force: true }));

    const remote = await startCatalogServer(remoteBlueprints);
    const first = await createPanelFixture({ apiOrigin: remote.origin, dataDir });

    const listRes = await first.app.inject({ url: '/api/v1/templates', headers: first.headers });
    expect(listRes.statusCode).toBe(200);
    const listJson = listRes.json() as {
      templates: Array<{ id: string; source: string; inputs: unknown[]; profiles: unknown[]; files: unknown[] }>;
      catalog: { source: string; remoteConfigured: boolean; templateCount: number; remoteCount: number; sha256: string };
    };
    expect(listJson.catalog.source).toBe('remote');
    expect(listJson.catalog.remoteConfigured).toBe(true);
    expect(listJson.catalog.remoteCount).toBe(remoteBlueprints.length);
    expect(listJson.catalog.templateCount).toBe(10 + remoteBlueprints.length);
    expect(listJson.templates.filter(t => t.source === 'remote')).toHaveLength(remoteBlueprints.length);
    expect(listJson.templates.filter(t => t.source === 'bundled')).toHaveLength(10);
    expect(existsSync(join(dataDir, 'templates-catalog-cache.json'))).toBe(true);

    // Explicit sync with unchanged catalog hits ETag 304 and succeeds
    const syncUnchanged = await first.app.inject({
      method: 'POST',
      url: '/api/v1/templates/sync',
      headers: first.headers,
      payload: {},
    });
    expect(syncUnchanged.statusCode).toBe(200);
    expect(remote.getRequestCount()).toBe(2);

    // Update a remote blueprint version and sync
    const updated = remoteBlueprints.map(item =>
      item.id === 'meilisearch' ? { ...item, version: '2026-12-03.99' } : item,
    );
    remote.setBlueprints(updated);
    const syncUpdated = await first.app.inject({
      method: 'POST',
      url: '/api/v1/templates/sync',
      headers: first.headers,
      payload: {},
    });
    expect(syncUpdated.statusCode).toBe(200);
    expect(
      (syncUpdated.json() as { templates: Array<{ id: string; version: string }> }).templates.find(
        item => item.id === 'meilisearch',
      )?.version,
    ).toBe('2026-12-03.99');

    // Enforce admin + CSRF on sync endpoint
    expect((await first.app.inject({ method: 'POST', url: '/api/v1/templates/sync', payload: {} })).statusCode).toBe(401);
    const member = first.store.createUser('member@example.test', 'hash');
    const memberSession = first.store.createSession(member.id);
    expect(
      (
        await first.app.inject({
          method: 'POST',
          url: '/api/v1/templates/sync',
          headers: { cookie: `panel_session=${memberSession.token}`, 'x-csrf-token': memberSession.csrfToken },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    // Offline fallback uses validated disk cache across restarts without losing remote templates
    await first.app.close();
    first.store.close();
    remote.setMode('offline');

    const restarted = await createPanelFixture({ apiOrigin: remote.origin, dataDir });
    const offlineRes = await restarted.app.inject({ url: '/api/v1/templates', headers: restarted.headers });
    expect(offlineRes.statusCode).toBe(200);
    const offlineJson = offlineRes.json() as {
      templates: Array<{ id: string; source: string; version: string }>;
      catalog: { source: string; remoteCount: number; lastError?: string };
    };
    expect(offlineJson.catalog.source).toBe('cache');
    expect(offlineJson.catalog.remoteCount).toBe(remoteBlueprints.length);
    expect(offlineJson.catalog.lastError).toMatch(/HTTP 503/);
    expect(offlineJson.templates.find(item => item.id === 'meilisearch')?.version).toBe('2026-12-03.99');
  });

  it('rejects tampered SHA-256 and unsafe remote blueprints without poisoning bundled fallback', async () => {
    const remoteBlueprints = createRemoteFixtureBlueprints();
    const remote = await startCatalogServer(remoteBlueprints);
    remote.setMode('bad_sha');

    const { app, headers } = await createPanelFixture({ apiOrigin: remote.origin });
    const res = await app.inject({ url: '/api/v1/templates', headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      templates: Array<{ id: string; source: string }>;
      catalog: { source: string; remoteCount: number; lastError?: string };
    };
    expect(body.catalog.source).toBe('bundled');
    expect(body.catalog.remoteCount).toBe(0);
    expect(body.catalog.lastError).toMatch(/checksum/i);
    expect(body.templates).toHaveLength(10);

    // Also reject a blueprint containing :latest image tag even if checksum matches
    const unsafe = remoteBlueprints.map(item =>
      item.id === 'meilisearch'
        ? ({ ...item, services: [{ ...item.services[0]!, image: 'getmeili/meilisearch:latest' }] } as unknown as ServusBlueprintV1)
        : item,
    );
    remote.setMode('ok');
    remote.setBlueprints(unsafe);
    const syncFail = await app.inject({
      method: 'POST',
      url: '/api/v1/templates/sync',
      headers,
      payload: {},
    });
    expect(syncFail.statusCode).toBe(502);
  });

  it('deploys remote fixture blueprints into project services + managed databases and keeps Compose mode available', async () => {
    const remoteBlueprints = createRemoteFixtureBlueprints();
    const remote = await startCatalogServer(remoteBlueprints);
    const { app, store, project, headers } = await createPanelFixture({ apiOrigin: remote.origin });

    for (const blueprint of remoteBlueprints) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/templates/${blueprint.id}`,
        headers: { ...headers, 'idempotency-key': `deploy-${blueprint.id}` },
        payload: {
          name: `${blueprint.id}-inst`,
          hostname: `${blueprint.id}.example.test`,
          ...(blueprint.id === 'nginx-site' ? { domains: { preview: 'preview.nginx.example.test' }, profile: 'performance' } : {}),
        },
      });
      expect(res.statusCode).toBe(202);
      const body = res.json() as {
        mode: string;
        primaryServiceId: string;
        services: Array<{
          id: string;
          name: string;
          kind?: string;
          domains?: Array<{ hostname: string; port: number }>;
          mounts?: Array<{ type: string; target: string }>;
          environment?: Array<{ name: string; value?: string; secret?: boolean; secretRef?: string }>;
        }>;
      };
      expect(body.mode).toBe('services');
      const primary = body.services.find(s => s.id === body.primaryServiceId)!;
      expect(primary).toBeDefined();
      expect((primary.domains ?? []).length).toBe(blueprint.id === 'nginx-site' ? 2 : 1);

      for (const secretSpec of blueprint.secrets) {
        expect(secretSpec.key.length).toBeGreaterThan(0);
      }
      expect(res.body).not.toContain('yaml');
      expect(res.body).not.toContain('dbPassword');

      if (blueprint.id === 'planka') {
        const stored = store.getService(primary.id, true)!;
        const adminPassEnv = stored.environment!.find(e => e.name === 'DEFAULT_ADMIN_PASSWORD')!;
        expect(store.vault.getServiceSecret(adminPassEnv.secretRef!, stored.id, 'environment')).toMatch(/^[A-Za-z0-9]{20}$/);
      }
      if (blueprint.id === 'directus') {
        expect(primary.environment).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'DB_CLIENT', value: 'pg' }),
            expect.objectContaining({ name: 'DB_HOST', value: 'directus-inst-postgres' }),
            expect.objectContaining({ name: 'DB_PORT', value: '5432' }),
          ]),
        );
        const pgDb = body.services.find(s => s.name === 'directus-inst-postgres')!;
        expect(pgDb.kind).toBe('postgres');
      }
      if (blueprint.files.length > 0) {
        expect(primary.mounts?.some(m => m.type === 'file' && m.target === blueprint.files[0]!.target)).toBe(true);
      }
    }

    // Explicitly verify deployMode='compose' still compiles & passes real Docker Compose CLI
    const composeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/nginx-site`,
      headers: { ...headers, 'idempotency-key': 'deploy-compose-nginx' },
      payload: {
        name: 'nginx-compose',
        hostname: 'compose-nginx.example.test',
        domains: { preview: 'compose-preview.example.test' },
        deployMode: 'compose',
      },
    });
    expect(composeRes.statusCode).toBe(202);
    const composeRow = store.db
      .prepare('SELECT configuration FROM compose_workloads WHERE id=?')
      .get((composeRes.json() as { workload: { id: string } }).workload.id) as { configuration: string };
    const composeConfig = JSON.parse(store.vault.open(composeRow.configuration)) as { source: { yaml: string }; domains: Array<{ hostname: string; service: string; port: number }> };
    const validated = execFileSync('docker', ['compose', '--file', '-', 'config'], {
      input: JSON.stringify(
        compileComposeDefinition(
          parseComposeDefinition(composeConfig.source.yaml, 'inline'),
          { source: { type: 'inline', yaml: composeConfig.source.yaml }, domains: composeConfig.domains },
          (composeRes.json() as { workload: { id: string } }).workload.id,
          project.id,
        ).definition,
      ),
      encoding: 'utf8',
    });
    expect(validated).toContain('/etc/nginx/conf.d/default.conf');

    // Verify Planka explicit adminPassword override in services mode
    const plankaCustom = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/planka`,
      headers: { ...headers, 'idempotency-key': 'planka-custom-pass' },
      payload: {
        name: 'planka-custom',
        inputs: { adminPassword: 'CustomPass123!' },
      },
    });
    expect(plankaCustom.statusCode).toBe(202);
    const plankaCustomSvc = store.getService((plankaCustom.json() as { primaryServiceId: string }).primaryServiceId, true)!;
    const customPassEnv = plankaCustomSvc.environment!.find(e => e.name === 'DEFAULT_ADMIN_PASSWORD')!;
    expect(store.vault.getServiceSecret(customPassEnv.secretRef!, plankaCustomSvc.id, 'environment')).toBe('CustomPass123!');

    // Verify Directus conditional MariaDB + disabled cache variant in services mode
    const directusMaria = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/directus`,
      headers: { ...headers, 'idempotency-key': 'directus-maria' },
      payload: {
        name: 'directus-maria',
        profile: 'compact',
        inputs: {
          databaseEngine: 'mariadb',
          enableCache: false,
          adminEmail: 'cms@example.test',
        },
      },
    });
    expect(directusMaria.statusCode).toBe(202);
    const mariaBody = directusMaria.json() as {
      primaryServiceId: string;
      services: Array<{ id: string; name: string; kind?: string; resources?: { memoryMb?: number }; environment?: Array<{ name: string; value?: string }> }>;
    };
    expect(mariaBody.services.map(s => s.name).sort()).toEqual(['directus-maria', 'directus-maria-mariadb']);
    const mariaApp = mariaBody.services.find(s => s.id === mariaBody.primaryServiceId)!;
    const mariaDb = mariaBody.services.find(s => s.name === 'directus-maria-mariadb')!;
    expect(mariaDb.kind).toBe('mariadb');
    expect(mariaApp.resources?.memoryMb).toBe(512);
    expect(mariaApp.environment).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'ADMIN_EMAIL', value: 'cms@example.test' }),
        expect.objectContaining({ name: 'DB_CLIENT', value: 'mysql' }),
        expect.objectContaining({ name: 'DB_HOST', value: 'directus-maria-mariadb' }),
        expect.objectContaining({ name: 'DB_PORT', value: '3306' }),
      ]),
    );
    expect(mariaApp.environment!.find(e => e.name === 'REDIS')).toBeUndefined();
  });

  it('auto-generates HTTPS subdomains from ready HostDomainManager and rejects autoDomain when unavailable', async () => {
    const remoteBlueprints = createRemoteFixtureBlueprints();
    const remote = await startCatalogServer(remoteBlueprints);
    const { app, store, project, headers } = await createPanelFixture({ apiOrigin: remote.origin });

    const notReady = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/nginx-site`,
      headers: { ...headers, 'idempotency-key': 'auto-fail' },
      payload: { name: 'landing', autoDomain: true },
    });
    expect(notReady.statusCode).toBe(409);

    store.vault.setHostConnection({
      kind: 'servus-host-v1',
      machineId: '11111111-1111-4111-8111-111111111111',
      token: 'a'.repeat(43),
      apiOrigin: 'https://api.servus.run',
      enabled: true,
      ready: true,
      hostname: 'abc123.host.servus.run',
      dnsStatus: 'ready',
      certificateExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const autoRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/nginx-site`,
      headers: { ...headers, 'idempotency-key': 'auto-ok' },
      payload: {
        name: 'landing',
        autoDomain: true,
        inputs: {
          siteTitle: 'My Auto Site',
          headline: 'Live over HTTPS',
          theme: 'slate',
          enableGzip: 'off',
          cacheMaxAgeSeconds: 600,
        },
      },
    });
    expect(autoRes.statusCode).toBe(202);
    const primary = (autoRes.json() as { primaryServiceId: string; services: Array<{ id: string; domains: Array<{ hostname: string; port: number; https: boolean; primary?: boolean }> }> });
    const domains = primary.services.find(s => s.id === primary.primaryServiceId)!.domains;
    expect(domains).toEqual([
      { hostname: 'blueprints-landing.abc123.host.servus.run', port: 80, primary: true, https: true },
      { hostname: 'blueprints-landing-preview.abc123.host.servus.run', port: 80, primary: false, https: true },
    ]);
  });

  it('fetches static Variant B servus-catalog/v1 catalog.json over HTTP via catalogUrl and verifies SHA-256', async () => {
    const remoteBlueprints = createRemoteFixtureBlueprints();
    const expectedSha = computeCatalogSha256(remoteBlueprints);
    const rawCatalogText = JSON.stringify({
      schemaVersion: 'servus-catalog/v1',
      catalogVersion: `2026-12-03.${expectedSha.slice(0, 8)}`,
      generatedAt: new Date().toISOString(),
      sha256: expectedSha,
      templates: remoteBlueprints,
    });
    const parsedCatalog = JSON.parse(rawCatalogText) as { sha256: string; templates: Array<{ id: string }> };

    const server = createServer((req, res) => {
      if (req.url !== '/catalog.json') {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('ETag', `"${parsedCatalog.sha256.slice(0, 16)}"`);
      res.end(rawCatalogText);
    });
    await new Promise<void>(resolveReady => server.listen(0, '127.0.0.1', resolveReady));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to bind static catalog server');
    cleanup.push(() => new Promise<void>(resolveClose => server.close(() => resolveClose())));

    const catalogUrl = `http://127.0.0.1:${address.port}/catalog.json`;
    const { app, headers } = await createPanelFixture({ catalogUrl });
    const res = await app.inject({ url: '/api/v1/templates', headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      templates: Array<{ id: string; source: string }>;
      catalog: { source: string; catalogUrl?: string; sha256?: string; templateCount: number; remoteCount: number };
    };
    expect(body.catalog.source).toBe('remote');
    expect(body.catalog.catalogUrl).toBe(catalogUrl);
    expect(body.catalog.sha256).toBe(parsedCatalog.sha256);
    expect(body.catalog.remoteCount).toBe(remoteBlueprints.length);
    expect(body.catalog.templateCount).toBe(10 + remoteBlueprints.length);
    expect(body.templates.filter(t => t.source === 'remote').map(t => t.id).sort()).toEqual(
      parsedCatalog.templates.map(t => t.id).sort(),
    );
  });

  it('validates and deploys manually pasted JSON and YAML blueprints with strict security, idempotency, and RBAC guards', async () => {
    const { app, store, project, headers } = await createPanelFixture();

    store.vault.setHostConnection({
      kind: 'servus-host-v1',
      machineId: '22222222-2222-4222-8222-222222222222',
      token: 'b'.repeat(43),
      apiOrigin: 'https://api.servus.run',
      enabled: true,
      ready: true,
      hostname: 'xyz789.host.servus.run',
      dnsStatus: 'ready',
      certificateExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const sampleJsonObject = {
      $schema: 'https://blueprints.servus.run/schema/servus-blueprint-v1.schema.json',
      schemaVersion: 'servus-blueprint/v1',
      id: 'pasted-nginx',
      name: 'Pasted Nginx Stack',
      tagline: 'Static app from manual blueprint.',
      description: 'Validates inline config, secrets, inputs, and autoDomain from pasted JSON.',
      category: 'web',
      tags: ['nginx', 'custom'],
      version: '1.27-alpine',
      publisher: 'Manual Author',
      setup: 'Visit {{domains.primary.url|http://localhost}}',
      inputs: [
        { key: 'siteTitle', label: 'Site Title', type: 'text', required: true, default: 'Hello World' },
      ],
      secrets: [{ key: 'apiToken', format: 'hex', bytes: 24 }],
      domains: [{ key: 'primary', label: 'Application domain', service: 'web', port: 80, primary: true }],
      defaultProfile: 'compact',
      profiles: [{ id: 'compact', label: 'Compact', services: { web: { cpus: 0.25, memoryMb: 64 } } }],
      files: [
        {
          key: 'site_html',
          service: 'web',
          target: '/usr/share/nginx/html/index.html',
          mode: 292,
          content: '<h1>{{inputs.siteTitle}}</h1>',
        },
      ],
      volumes: [],
      networks: [{ name: 'app' }],
      services: [
        {
          name: 'web',
          image: 'nginx:1.27-alpine',
          environment: { APP_TITLE: '{{inputs.siteTitle}}', INTERNAL_TOKEN: '{{secrets.apiToken}}' },
          expose: [80],
          networks: ['app'],
          resources: { cpus: 0.25, memoryMb: 64 },
        },
      ],
    };
    const sampleJsonText = JSON.stringify(sampleJsonObject, null, 2);

    const sampleYamlText = `schemaVersion: servus-blueprint/v1
id: pasted-yaml-redis
name: Pasted Redis Cache
tagline: Pinned Redis instance from YAML.
description: Deploys Redis 7.4 Alpine from YAML text.
category: database
version: 7.4-alpine
publisher: Manual Author
setup: Connect internally on port 6379.
secrets:
  - key: redisPass
    format: alphanumeric
    bytes: 20
defaultProfile: compact
profiles:
  - id: compact
    label: Compact
    services:
      cache:
        cpus: 0.25
        memoryMb: 128
services:
  - name: cache
    image: redis:7.4-alpine
    command:
      - redis-server
      - --requirepass
      - "{{secrets.redisPass}}"
    expose:
      - 6379
    resources:
      cpus: 0.25
      memoryMb: 128
`;

    // Unauthenticated & missing CSRF checks
    expect((await app.inject({ method: 'POST', url: '/api/v1/templates/parse', payload: { content: sampleJsonText } })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/templates/parse',
          headers: { cookie: headers.cookie },
          payload: { content: sampleJsonText },
        })
      ).statusCode,
    ).toBe(403);

    // Valid JSON parse with $schema
    const parseJsonRes = await app.inject({
      method: 'POST',
      url: '/api/v1/templates/parse',
      headers,
      payload: { content: sampleJsonText },
    });
    expect(parseJsonRes.statusCode).toBe(200);
    const parsedSummary = (parseJsonRes.json() as { template: { id: string; source: string; digest: string; inputs: unknown[]; files: unknown[] } }).template;
    expect(parsedSummary.id).toBe('pasted-nginx');
    expect(parsedSummary.source).toBe('custom');
    expect(parsedSummary.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(parsedSummary.inputs).toHaveLength(1);
    expect(parsedSummary.files).toHaveLength(1);
    expect(parseJsonRes.body).not.toContain('apiToken');

    // Valid YAML parse
    const parseYamlRes = await app.inject({
      method: 'POST',
      url: '/api/v1/templates/parse',
      headers,
      payload: { content: sampleYamlText },
    });
    expect(parseYamlRes.statusCode).toBe(200);
    expect((parseYamlRes.json() as { template: { id: string; source: string } }).template).toMatchObject({
      id: 'pasted-yaml-redis',
      source: 'custom',
    });

    // Reject :latest tag, YAML alias expansion, and nested placeholder braces
    const badLatest = JSON.stringify({
      ...sampleJsonObject,
      services: [{ ...sampleJsonObject.services[0], image: 'nginx:latest' }],
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/templates/parse', headers, payload: { content: badLatest } })).statusCode,
    ).toBe(400);

    const badAliasYaml = `base: &ref\n  cpus: 0.5\nservices:\n  web:\n    <<: *ref\n`;
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/templates/parse', headers, payload: { content: badAliasYaml } })).statusCode,
    ).toBe(400);

    const badNestedBraces = JSON.stringify({
      ...sampleJsonObject,
      setup: 'Broken {{inputs.siteTitle {{workload.name}}}}',
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/templates/parse', headers, payload: { content: badNestedBraces } })).statusCode,
    ).toBe(400);

    // Deploy custom JSON blueprint with autoDomain into regular project services
    const customDeployPayload = {
      content: sampleJsonText,
      name: 'custom-web',
      autoDomain: true,
      inputs: { siteTitle: 'Custom Servus Page' },
    };
    const deployJsonRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: { ...headers, 'idempotency-key': 'custom-json-1' },
      payload: customDeployPayload,
    });
    expect(deployJsonRes.statusCode).toBe(202);
    const customBody = deployJsonRes.json() as {
      mode: string;
      primaryServiceId: string;
      services: Array<{ id: string; domains: Array<{ hostname: string; port: number; https: boolean; primary?: boolean }>; mounts?: Array<{ type: string; target: string }>; environment?: Array<{ name: string; value?: string; secret?: boolean; secretRef?: string }> }>;
    };
    expect(customBody.mode).toBe('services');
    const customPrimary = customBody.services.find(s => s.id === customBody.primaryServiceId)!;
    expect(customPrimary.domains).toEqual([
      { hostname: 'blueprints-custom-web.xyz789.host.servus.run', port: 80, primary: true, https: true },
    ]);
    const returnedTokenEnv = customPrimary.environment!.find(e => e.name === 'INTERNAL_TOKEN')!;
    expect(returnedTokenEnv).toMatchObject({ name: 'INTERNAL_TOKEN', secret: true, secretRef: expect.any(String) });
    expect(returnedTokenEnv.value).toBeUndefined();

    // Idempotent replay returns same primary service ID
    const replayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: { ...headers, 'idempotency-key': 'custom-json-1' },
      payload: customDeployPayload,
    });
    expect(replayRes.statusCode).toBe(202);
    expect((replayRes.json() as { primaryServiceId: string }).primaryServiceId).toBe(customBody.primaryServiceId);

    const savedCustom = store.getService(customBody.primaryServiceId, true)!;
    expect(savedCustom.environment?.find(e => e.name === 'APP_TITLE')?.value).toBe('Custom Servus Page');
    const tokenEnv = savedCustom.environment!.find(e => e.name === 'INTERNAL_TOKEN')!;
    expect(tokenEnv.secret).toBe(true);
    const sealedToken = store.vault.getServiceSecret(tokenEnv.secretRef!, savedCustom.id, 'environment');
    expect(sealedToken).toMatch(/^[a-f0-9]{48}$/);
    expect(deployJsonRes.body).not.toContain(sealedToken);
    expect(savedCustom.mounts?.some(m => m.type === 'file' && m.target === '/usr/share/nginx/html/index.html')).toBe(true);

    // Deploy custom YAML blueprint -> converts Redis cache to managed redis service
    const deployYamlRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: { ...headers, 'idempotency-key': 'custom-yaml-1' },
      payload: { content: sampleYamlText, name: 'custom-redis' },
    });
    expect(deployYamlRes.statusCode).toBe(202);
    const yamlBody = deployYamlRes.json() as {
      primaryServiceId: string;
      services: Array<{ id: string; kind?: string; image: string }>;
    };
    const redisSvc = yamlBody.services.find(s => s.id === yamlBody.primaryServiceId)!;
    expect(redisSvc.kind).toBe('redis');
    expect(redisSvc.image).toBe('redis:7.4-alpine');

    // Enforce CSRF (403) and project write access RBAC for read-only viewer member (404 per panel projectAccess)
    const missingCsrfRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: { cookie: headers.cookie, 'idempotency-key': 'csrf-custom-forbidden' },
      payload: customDeployPayload,
    });
    expect(missingCsrfRes.statusCode).toBe(403);

    const viewer = store.createUser('viewer@example.test', 'fixture-hash');
    store.addMember(project.id, viewer.id, 'viewer');
    const viewerSession = store.createSession(viewer.id);
    const forbiddenRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: {
        cookie: `panel_session=${viewerSession.token}`,
        'x-csrf-token': viewerSession.csrfToken,
        'idempotency-key': 'viewer-custom-forbidden',
      },
      payload: customDeployPayload,
    });
    expect(forbiddenRes.statusCode).toBe(404);
  });

  it('normalizes legacy blueprint metadata, skips incompatible future minPanelVersion entries, and rejects malformed v1 blueprints', async () => {
    const { createHash } = await import('node:crypto');
    const { canonicalJson } = await import('../../src/shared/template-blueprint.js');
    const { TemplateCatalogManager } = await import('../../src/server/templates-catalog.js');

    const normalizedLegacy = servusBlueprintSchema.parse({
      ...createRemoteFixtureBlueprints()[0]!,
      inputs: [
        { key: 'mode', label: 'Mode', type: 'text', default: 'fast', group: 'general' },
      ],
      files: [
        {
          key: 'conf',
          service: 'web',
          target: '/etc/nginx/conf.d/extra.conf',
          content: 'server {}',
          when: { domainAssigned: 'primary' },
        },
      ],
    });
    expect(normalizedLegacy.inputs[0]!.group).toBe('basic');
    expect(normalizedLegacy.files[0]!.when).toEqual({ domainPresent: 'primary' });

    const validRemote = createRemoteFixtureBlueprints()[4]!; // planka
    const futureUnsupported = {
      schemaVersion: 'servus-blueprint/v1',
      id: 'future-only-app',
      name: 'Future Only App',
      minPanelVersion: '0.2.0',
      futurePanelField: { unsupported: true },
    };

    let catalogTemplates: unknown[] = [validRemote, futureUnsupported];
    const customServer = createServer((req, res) => {
      if (req.url !== '/catalog.json') {
        res.statusCode = 404;
        res.end();
        return;
      }
      const sha256 = createHash('sha256').update(canonicalJson(catalogTemplates)).digest('hex');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          schemaVersion: 'servus-catalog/v1',
          catalogVersion: '2026-12-06.1',
          generatedAt: new Date().toISOString(),
          sha256,
          templates: catalogTemplates,
        }),
      );
    });
    await new Promise<void>(done => customServer.listen(0, '127.0.0.1', done));
    const addr = customServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind custom catalog server');
    cleanup.push(() => new Promise<void>(done => customServer.close(() => done())));

    const persistDir = mkdtempSync(join(tmpdir(), 'servus-tpl-future-'));
    cleanup.push(async () => rmSync(persistDir, { recursive: true, force: true }));
    const catalogUrl = `http://127.0.0.1:${addr.port}/catalog.json`;
    const fixture = await createPanelFixture({ catalogUrl, dataDir: persistDir });

    const res = await fixture.app.inject({ url: '/api/v1/templates', headers: fixture.headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      templates: Array<{ id: string; source: string }>;
      catalog: { source: string; remoteCount: number; lastError?: string };
    };
    expect(body.catalog.source).toBe('remote');
    expect(body.templates.some(t => t.id === validRemote.id && t.source === 'remote')).toBe(true);
    expect(body.templates.some(t => t.id === 'future-only-app')).toBe(false);
    expect(body.catalog.lastError).toContain('Skipped 1 incompatible remote blueprint(s): future-only-app (requires_panel_0.2.0)');

    // Reloading persisted disk cache offline must still pass integrity check via cachedTemplatesSha256
    const offlineManager = new TemplateCatalogManager({
      dataDir: persistDir,
      catalogUrl,
      allowLocalHttp: true,
      fetch: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    const reloaded = await offlineManager.getCatalog(false);
    expect(reloaded.status.source).toBe('cache');
    expect(reloaded.blueprints.some(b => b.id === validRemote.id)).toBe(true);

    // Malformed / unpinned :latest blueprint targeting current panel must still fail sync with 502
    catalogTemplates = [
      {
        ...validRemote,
        services: validRemote.services.map(s => (s.name === 'app' ? { ...s, image: 'nginx:latest' } : s)),
      },
    ];
    const badSync = await fixture.app.inject({
      method: 'POST',
      url: '/api/v1/templates/sync',
      headers: fixture.headers,
    });
    expect(badSync.statusCode).toBe(502);
  });
});
