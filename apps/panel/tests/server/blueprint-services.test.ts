import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../../src/server/app.js';
import { Store } from '../../src/server/store.js';
import { BUNDLED_BLUEPRINTS } from '../../src/shared/templates.js';
import type { ServusBlueprintV1 } from '../../src/shared/template-blueprint.js';
import { compileBlueprintToServices } from '../../src/server/blueprint-services.js';
import { compileConfiguration } from '../../src/agent/configuration.js';
import type { agentRequest } from '../../src/agent/client.js';
import type Docker from 'dockerode';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'servus-bp-services-'));
  const store = new Store(dataDir);
  const actor = store.setup('admin@example.test', 'fixture-hash');
  const project = store.createProject('apps');
  const runtimeRequest = vi.fn(async () => ({ ok: true }));
  const app = await createApp({
    dataDir,
    store,
    agentRequest: runtimeRequest as unknown as typeof agentRequest,
  });
  cleanup.push(async () => {
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const session = store.createSession(actor.id);
  const headers = {
    cookie: `panel_session=${session.token}`,
    'x-csrf-token': session.csrfToken,
    'idempotency-key': 'stack-key',
  };
  return { dataDir, store, actor, project, app, headers };
}

describe('blueprint and inline compose compilation to regular project services', () => {
  it.each(BUNDLED_BLUEPRINTS)(
    'compiles bundled template $id into normalized project services without errors',
    template => {
      const compiled = compileBlueprintToServices(template, { name: template.id });
      expect(compiled.items.length).toBeGreaterThanOrEqual(1);
      for (const item of compiled.items) {
        expect(item.input.name).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
      }
    },
  );

  it('deploys WordPress as app + managed MariaDB supporting DB backups and volume backups', async () => {
    const { app, store, project, headers } = await fixture();
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/wordpress`,
      headers,
      payload: { name: 'blog', hostname: 'blog.example.test' },
    });
    expect(res.statusCode).toBe(202);
    const body = res.json() as {
      mode: string;
      primaryServiceId: string;
      services: Array<{ id: string; name: string; kind?: string; image: string; database?: { database: string; user: string; passwordSecretRef?: string }; domains?: Array<{ hostname: string; port: number }>; mounts?: Array<{ type: string; target: string }>; environment?: Array<{ name: string; value?: string; secret?: boolean; secretRef?: string }> }>;
      actions: Array<{ id: string; serviceId: string; status: string }>;
    };
    expect(body.mode).toBe('services');
    expect(body.services).toHaveLength(2);

    const dbSvc = body.services.find(s => s.name === 'blog-database');
    const appSvc = body.services.find(s => s.name === 'blog');
    expect(dbSvc).toBeDefined();
    expect(appSvc).toBeDefined();
    expect(body.primaryServiceId).toBe(appSvc!.id);
    expect(dbSvc!.kind).toBe('mariadb');
    expect(dbSvc!.image).toMatch(/^mariadb:/);
    expect(dbSvc!.database).toMatchObject({ database: 'wordpress', user: 'wordpress' });
    expect(dbSvc!.database?.passwordSecretRef).toBeTruthy();
    expect(dbSvc!.mounts).toEqual([]);
    expect(dbSvc!.environment).toEqual([]);

    expect(appSvc!.kind).toBe('app');
    expect(appSvc!.domains).toEqual([{ hostname: 'blog.example.test', port: 80, primary: true, https: false }]);
    expect(appSvc!.mounts?.some(m => m.type === 'volume' && m.target === '/var/www/html')).toBe(true);
    expect(appSvc!.mounts?.some(m => m.type === 'file' && m.target === '/usr/local/etc/php/conf.d/servus-uploads.ini')).toBe(true);
    const dbHostEnv = appSvc!.environment?.find(e => e.name === 'WORDPRESS_DB_HOST');
    expect(dbHostEnv?.value).toBe('blog-database:3306');
    const dbPassEnv = appSvc!.environment?.find(e => e.name === 'WORDPRESS_DB_PASSWORD');
    expect(dbPassEnv?.secret).toBe(true);
    expect(dbPassEnv?.value).toBeUndefined();
    expect(dbPassEnv?.secretRef).toBeTruthy();
    const dbSecret = store.vault.getServiceSecret(dbSvc!.database!.passwordSecretRef!, dbSvc!.id, 'database');
    const appSecret = store.vault.getServiceSecret(dbPassEnv!.secretRef!, appSvc!.id, 'environment');
    expect(dbSecret.length).toBeGreaterThanOrEqual(16);
    expect(appSecret).toBe(dbSecret);
    expect(res.payload).not.toContain(dbSecret);

    // Complete ordered deploy jobs so both services are running and idle for backups
    const job1 = store.claimNextJob('test-worker', 60_000)!;
    expect(job1.serviceId).toBe(dbSvc!.id);
    expect(store.completeAction(job1.actionId, 'test-worker', { state: 'running', deployedRevision: 1 })).toBe(true);
    const job2 = store.claimNextJob('test-worker', 60_000)!;
    expect(job2.serviceId).toBe(appSvc!.id);
    expect(store.completeAction(job2.actionId, 'test-worker', { state: 'running', deployedRevision: 1 })).toBe(true);

    const dbBackupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${dbSvc!.id}/backups`,
      headers: { ...headers, 'idempotency-key': 'wp-db-backup-1' },
      payload: { name: 'pre-upgrade' },
    });
    expect(dbBackupRes.statusCode).toBe(202);
    expect(dbBackupRes.json().backup).toMatchObject({ serviceId: dbSvc!.id, name: 'pre-upgrade', trigger: 'manual' });

    const dbSettingsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${dbSvc!.id}/backup-settings`,
      headers,
    });
    expect(dbSettingsRes.statusCode).toBe(200);

    const volBackupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${appSvc!.id}/volume-backups`,
      headers: { ...headers, 'idempotency-key': 'wp-vol-backup-1' },
      payload: { mountTarget: '/var/www/html', name: 'wp-files' },
    });
    expect(volBackupRes.statusCode).toBe(202);
    expect(volBackupRes.json().backup).toMatchObject({ serviceId: appSvc!.id, mountTarget: '/var/www/html' });
  });

  it('orders worker execution by service dependencies and cascades failure to dependent apps', async () => {
    const { app, store, project, headers } = await fixture();
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/wordpress`,
      headers: { ...headers, 'idempotency-key': 'dep-order-1' },
      payload: { name: 'shop' },
    });
    expect(res.statusCode).toBe(202);
    const body = res.json() as {
      services: Array<{ id: string; name: string }>;
      actions: Array<{ id: string; serviceId: string }>;
    };
    const dbService = body.services.find(s => s.name === 'shop-database')!;
    const appService = body.services.find(s => s.name === 'shop')!;

    // First claim must always be the database, never the dependent app
    const firstJob = store.claimNextJob('worker-1', 60_000);
    expect(firstJob).not.toBeNull();
    expect(firstJob!.serviceId).toBe(dbService.id);

    // While DB is still running, app cannot be claimed by another worker
    expect(store.claimNextJob('worker-2', 60_000)).toBeNull();

    // Once DB finishes, app becomes claimable
    expect(store.completeAction(firstJob!.actionId, 'worker-1', { state: 'running', deployedRevision: 1 })).toBe(true);
    const secondJob = store.claimNextJob('worker-1', 60_000);
    expect(secondJob).not.toBeNull();
    expect(secondJob!.serviceId).toBe(appService.id);

    // Failure cascade test in second WordPress install
    const res2 = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/wordpress`,
      headers: { ...headers, 'idempotency-key': 'dep-fail-1' },
      payload: { name: 'broken' },
    });
    expect(res2.statusCode).toBe(202);
    const body2 = res2.json() as {
      services: Array<{ id: string; name: string }>;
      actions: Array<{ id: string; serviceId: string }>;
    };
    const db2 = body2.services.find(s => s.name === 'broken-database')!;
    const app2 = body2.services.find(s => s.name === 'broken')!;

    const dbJob2 = store.claimNextJob('worker-1', 60_000);
    expect(dbJob2!.serviceId).toBe(db2.id);
    expect(store.failAction(dbJob2!.actionId, 'worker-1', 'Database pull failed')).toBe(true);

    const updatedApp2 = store.getService(app2.id)!;
    expect(updatedApp2.state).toBe('failed');
    expect(updatedApp2.lastError).toContain('Dependency deployment failed');
  });

  it('rewrites config file hostnames for listmonk and maps MinIO command args to Swarm args', async () => {
    const listmonkBp: ServusBlueprintV1 = {
      schemaVersion: 'servus-blueprint/v1',
      id: 'listmonk',
      name: 'Listmonk',
      tagline: 'Newsletter manager',
      description: 'Listmonk with Postgres',
      category: 'cms',
      tags: [],
      version: '1.0.0',
      publisher: 'Test',
      setup: 'Login',
      inputs: [],
      secrets: [{ key: 'dbPassword', format: 'base64url', bytes: 24 }],
      domains: [{ key: 'primary', label: 'Domain', service: 'app', port: 9000, primary: true }],
      defaultProfile: 'compact',
      profiles: [{ id: 'compact', label: 'Compact', services: { app: { cpus: 0.5, memoryMb: 256 }, database: { cpus: 0.5, memoryMb: 256 } } }],
      files: [
        {
          key: 'cfg',
          service: 'app',
          target: '/listmonk/config.toml',
          mode: 0o444,
          content: '[db]\nhost = "database"\nport = 5432\n',
        },
      ],
      volumes: [{ name: 'pgdata' }],
      networks: [{ name: 'private', internal: true }],
      services: [
        {
          name: 'app',
          image: 'listmonk/listmonk:v4.1.0',
          command: ['sh', '-c', './listmonk --config /listmonk/config.toml'],
          dependsOn: ['database'],
          resources: { cpus: 0.5, memoryMb: 256 },
          environment: { LISTMONK_db__password: '{{secrets.dbPassword}}' },
        },
        {
          name: 'database',
          image: 'postgres:17-alpine',
          volumes: [{ volume: 'pgdata', target: '/var/lib/postgresql/data' }],
          resources: { cpus: 0.5, memoryMb: 256 },
          environment: { POSTGRES_DB: 'listmonk', POSTGRES_USER: 'listmonk', POSTGRES_PASSWORD: '{{secrets.dbPassword}}' },
        },
      ],
    };

    const compiled = compileBlueprintToServices(listmonkBp, { name: 'mail', hostname: 'mail.example.test' });
    const dbItem = compiled.items.find(i => i.key === 'database')!;
    const appItem = compiled.items.find(i => i.key === 'app')!;
    expect(dbItem.input.kind).toBe('postgres');
    expect(dbItem.input.name).toBe('mail-database');
    expect(appItem.input.mounts?.find(m => m.type === 'file')?.content).toContain('host = "mail-database"');
    expect(appItem.input.command).toEqual(['sh', '-c', './listmonk --config /listmonk/config.toml']);

    // Verify agent compileConfiguration maps command -> Swarm args cleanly
    const { dataDir, store } = await fixture();
    const minioMin = compileBlueprintToServices(
      BUNDLED_BLUEPRINTS.find(t => t.id === 'minio')!,
      { name: 'store', hostname: 'console.example.test', apiHostname: 's3.example.test' },
    );
    const minioSvc = store.createServiceStack(store.createProject('minio').id, minioMin.items, store.findUser('admin@example.test')!.id).services[0]!;
    expect(minioSvc.command).toEqual(['server', '/data', '--console-address', ':9001']);
    const fakeDocker = {
      getVolume: vi.fn(() => ({ inspect: async () => ({ Labels: { 'panel.owner': 'self-hosted-panel', 'panel.service': minioSvc.id } }) })),
    } as unknown as Docker;
    const compiledRuntime = await compileConfiguration(fakeDocker, minioSvc, store.vault, dataDir);
    expect(compiledRuntime.args).toEqual(['server', '/data', '--console-address', ':9001']);
    expect(compiledRuntime.command).toBeUndefined();
  });

  it('imports inline Compose YAML into project services and managed databases, rejecting build blocks', async () => {
    const { app, project, headers } = await fixture();
    const yaml = [
      'services:',
      '  web:',
      '    image: ghost:5.110.2-alpine',
      '    environment:',
      '      database__connection__host: db',
      '      database__connection__password: super-secret-password-123',
      '    volumes:',
      '      - ghost_content:/var/lib/ghost/content',
      '    depends_on:',
      '      - db',
      '  db:',
      '    image: mariadb:11.4.13',
      '    environment:',
      '      MARIADB_DATABASE: ghost',
      '      MARIADB_USER: ghost',
      '      MARIADB_PASSWORD: super-secret-password-123',
      '      MARIADB_ROOT_PASSWORD: root-secret-password-456',
      '    volumes:',
      '      - db_data:/var/lib/mysql',
      'volumes:',
      '  ghost_content: {}',
      '  db_data: {}',
    ].join('\n');

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/compose/import-services`,
      headers: { ...headers, 'idempotency-key': 'import-compose-1' },
      payload: {
        name: 'myblog',
        yaml,
        domains: [{ hostname: 'myblog.example.test', service: 'web', port: 2368, https: true }],
      },
    });
    expect(res.statusCode).toBe(202);
    const body = res.json() as {
      mode: string;
      primaryServiceId: string;
      services: Array<{ id: string; name: string; kind?: string; environment?: Array<{ name: string; value?: string; secret?: boolean }> }>;
    };
    expect(body.mode).toBe('services');
    expect(body.services).toHaveLength(2);
    expect(res.payload).not.toContain('super-secret-password-123');

    const dbSvc = body.services.find(s => s.name === 'myblog-db')!;
    const webSvc = body.services.find(s => s.name === 'myblog')!;
    expect(dbSvc.kind).toBe('mariadb');
    expect(webSvc.kind).toBe('app');
    expect(webSvc.environment?.find(e => e.name === 'database__connection__host')?.value).toBe('myblog-db');

    const buildRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/compose/import-services`,
      headers: { ...headers, 'idempotency-key': 'import-compose-build' },
      payload: {
        name: 'custombuild',
        yaml: 'services:\n  app:\n    build:\n      dockerfile_inline: |\n        FROM alpine:3.21\n',
      },
    });
    expect(buildRes.statusCode).toBe(400);
  });
});
