import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createAgent } from '../../src/agent/app.js';
import { createApp } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth.js';
import { compileBlueprintToServices } from '../../src/server/blueprint-services.js';
import { Store } from '../../src/server/store.js';
import { BUNDLED_BLUEPRINTS } from '../../src/shared/templates.js';
import type { ServusBlueprintV1 } from '../../src/shared/template-blueprint.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  vi.restoreAllMocks();
});

async function fixture(options?: { withAgent?: boolean; exportExt?: string; exportBody?: string }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'servus-p0-ux-'));
  const store = new Store(dataDir);
  const socketPath = join(dataDir, 'agent.sock');
  const token = 'agent-test-token';
  let agent: Awaited<ReturnType<typeof createAgent>> | undefined;
  if (options?.withAgent) {
    const runtime = {
      status: async () => ({ online: true }),
      inspectService: async () => ({ state: 'unknown' as const }),
      apply: async () => ({ state: 'running' as const, deployedRevision: 1, messages: [] }),
    };
    agent = await createAgent(
      { dataDir, token, socketPath, dockerSocket: '/unused', ingressPort: 18080, ingressImage: 'unused' },
      runtime as never,
    );
    await agent.listen({ path: socketPath });
  }
  const payloadText = options?.exportBody ?? 'mongodb-archive-fixture-bytes';
  const databaseExport = vi.fn(async () =>
    Object.assign(Readable.from([payloadText]), {
      headers: {
        'content-length': String(Buffer.byteLength(payloadText)),
        'x-export-extension': options?.exportExt ?? 'archive',
      },
    }) as IncomingMessage,
  );
  const app = await createApp({
    dataDir,
    store,
    databaseExport,
    ...(options?.withAgent ? { agentConnection: { socketPath, token } } : {}),
  });
  cleanup.push(async () => {
    await app.close();
    if (agent) await agent.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { email: 'admin@example.test', password: 'testing-password' },
  });
  const headers = {
    cookie: `panel_session=${setup.cookies.find(c => c.name === 'panel_session')!.value}`,
    'x-csrf-token': setup.json().csrfToken as string,
  };
  const project = store.createProject('apps');
  return { dataDir, store, app, headers, project };
}

describe('P0 point 1: blueprint generated credentials reveal & setup notes', () => {
  it('enforces auth, CSRF, origin, and project write access on environment secret reveal', async () => {
    const { app, store, project, headers } = await fixture();
    const deployed = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/grafana`,
      headers: { ...headers, 'idempotency-key': 'grafana-1' },
      payload: { name: 'grafana' },
    });
    expect(deployed.statusCode).toBe(202);
    const body = deployed.json() as { primaryServiceId: string };
    const svcId = body.primaryServiceId;
    const service = store.getService(svcId, true)!;
    const passEnv = service.environment?.find(e => e.name === 'GF_SECURITY_ADMIN_PASSWORD')!;
    const expectedSecret = store.vault.getServiceSecret(passEnv.secretRef!, svcId, 'environment');

    // Catalog and deploy responses still never leak secret names or plaintext passwords
    const catalogRes = await app.inject({ url: '/api/v1/templates', headers });
    expect(catalogRes.statusCode).toBe(200);
    expect(catalogRes.payload).not.toContain('GF_SECURITY_ADMIN_PASSWORD');
    expect(catalogRes.payload).not.toContain('yaml');
    expect(deployed.payload).not.toContain(expectedSecret);

    const revealUrl = `/api/v1/services/${svcId}/environment/reveal`;
    expect((await app.inject({ method: 'POST', url: revealUrl, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: revealUrl, headers: { cookie: headers.cookie }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: revealUrl, headers: { ...headers, origin: 'https://evil.example' }, payload: {} })).statusCode).toBe(403);

    const viewer = store.createUser('viewer@example.test', await hashPassword('testing-password'));
    store.addMember(project.id, viewer.id, 'viewer');
    const viewerSession = store.createSession(viewer.id);
    const viewerHeaders = {
      cookie: `panel_session=${viewerSession.token}`,
      'x-csrf-token': viewerSession.csrfToken,
    };
    expect((await app.inject({ method: 'POST', url: revealUrl, headers: viewerHeaders, payload: {} })).statusCode).toBe(404);

    const editor = store.createUser('editor@example.test', await hashPassword('testing-password'));
    store.addMember(project.id, editor.id, 'editor');
    const editorSession = store.createSession(editor.id);
    const editorHeaders = {
      cookie: `panel_session=${editorSession.token}`,
      'x-csrf-token': editorSession.csrfToken,
    };

    const allRes = await app.inject({ method: 'POST', url: revealUrl, headers: editorHeaders, payload: {} });
    expect(allRes.statusCode).toBe(200);
    expect(allRes.json()).toEqual({ secrets: { GF_SECURITY_ADMIN_PASSWORD: expectedSecret } });

    const singleRes = await app.inject({
      method: 'POST',
      url: revealUrl,
      headers,
      payload: { name: 'GF_SECURITY_ADMIN_PASSWORD' },
    });
    expect(singleRes.statusCode).toBe(200);
    expect(singleRes.json()).toEqual({ secrets: { GF_SECURITY_ADMIN_PASSWORD: expectedSecret } });

    expect((await app.inject({ method: 'POST', url: revealUrl, headers, payload: { name: 'NO_SUCH_VAR' } })).statusCode).toBe(404);

    const auditOps = (
      store.db.prepare('SELECT operation FROM audit_events WHERE resource_id = ?').all(svcId) as Array<{ operation: string }>
    ).map(r => r.operation);
    expect(auditOps).toContain('environment.secrets.reveal');
  });

  it('includes safe blueprint setup in primary service notes while omitting setups referencing secrets', () => {
    const grafana = BUNDLED_BLUEPRINTS.find(b => b.id === 'grafana')!;
    const compiled = compileBlueprintToServices(grafana, { name: 'dash' });
    expect(compiled.items[0]!.input.notes).toContain('Setup: The administrator username is admin.');

    const secretSetupBp: ServusBlueprintV1 = {
      ...grafana,
      id: 'secret-setup-app',
      name: 'Secret Setup App',
      setup: 'Login with {{secrets.adminPassword}}',
    };
    const secretCompiled = compileBlueprintToServices(secretSetupBp, { name: 'secretapp' });
    expect(secretCompiled.items[0]!.input.notes).not.toContain('Setup:');
  });
});

describe('P0 point 2: direct database restore staging from backup history', () => {
  it('stages encrypted MongoDB backup directly to reserved phase through agent and rejects concurrent restores', async () => {
    const { app, store, project, headers } = await fixture({
      withAgent: true,
      exportExt: 'archive',
      exportBody: 'mongo-dump-binary-fixture',
    });

    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/services`,
      headers: { ...headers, 'idempotency-key': 'create-mongo' },
      payload: { name: 'mongo', kind: 'mongodb', database: { database: 'app', user: 'app' } },
    });
    expect(created.statusCode).toBe(202);
    const serviceId = created.json().service.id as string;
    const job = store.claimNextJob('worker', 60_000)!;
    store.completeAction(job.actionId, 'worker', { state: 'running', deployedRevision: job.snapshot.revision });

    const settingsRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/services/${serviceId}/backup-settings`,
      headers,
      payload: { enabled: false, cron: '0 2 * * *', retention: 7, encrypted: true },
    });
    expect(settingsRes.statusCode).toBe(200);

    const backupCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${serviceId}/backups`,
      headers: { ...headers, 'idempotency-key': 'mongo-backup-1' },
      payload: { name: 'before-migration' },
    });
    expect(backupCreate.statusCode).toBe(202);
    const backupId = backupCreate.json().backup.id as string;

    await vi.waitFor(async () => {
      const listRes = await app.inject({ url: `/api/v1/services/${serviceId}/backups`, headers });
      expect(listRes.json().backups[0].status).toBe('succeeded');
    });

    const restoreUrl = `/api/v1/services/${serviceId}/backups/${backupId}/restore`;
    expect((await app.inject({ method: 'POST', url: restoreUrl, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: restoreUrl, headers: { cookie: headers.cookie }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: restoreUrl, headers: { ...headers, origin: 'https://evil.example' }, payload: {} })).statusCode).toBe(403);

    const viewer = store.createUser('db-viewer@example.test', await hashPassword('testing-password'));
    store.addMember(project.id, viewer.id, 'viewer');
    const viewerSession = store.createSession(viewer.id);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: restoreUrl,
          headers: { cookie: `panel_session=${viewerSession.token}`, 'x-csrf-token': viewerSession.csrfToken },
          payload: {},
        })
      ).statusCode,
    ).toBe(404);

    const staged = await app.inject({
      method: 'POST',
      url: restoreUrl,
      headers,
      payload: {},
    });
    expect(staged.statusCode).toBe(200);
    expect(staged.json()).toMatchObject({
      backupId,
      size: Buffer.byteLength('mongo-dump-binary-fixture'),
      phase: 'reserved',
    });

    const statusRes = await app.inject({ url: `/api/v1/services/${serviceId}/database-restore`, headers });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toMatchObject({
      operation: {
        operationId: staged.json().operationId,
        phase: 'reserved',
        kind: 'mongodb',
      },
    });

    // Attempting a second concurrent restore while reserved returns 409 RESTORE_BUSY cleanly
    const second = await app.inject({
      method: 'POST',
      url: restoreUrl,
      headers,
      payload: { operationId: randomBytes(16).toString('hex') },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('RESTORE_BUSY');

    const auditOps = (
      store.db.prepare('SELECT operation FROM audit_events WHERE resource_id = ?').all(serviceId) as Array<{ operation: string }>
    ).map(r => r.operation);
    expect(auditOps).toEqual(expect.arrayContaining(['database.restore.backup.started', 'database.restore.upload.staged']));
  });
});

describe('P0 point 3: custom blueprint deployment with required select without explicit default', () => {
  it('accepts required select input when submitted from default first option', async () => {
    const { app, project, headers } = await fixture();
    const customBlueprint = {
      schemaVersion: 'servus-blueprint/v1',
      id: 'edition-select-app',
      name: 'Edition Select App',
      tagline: 'Blueprint with required select lacking explicit default',
      description: 'Tests required select input without default.',
      category: 'web',
      tags: ['test'],
      version: '1.0.0',
      publisher: 'Test',
      setup: 'Selected {{inputs.edition}}',
      inputs: [
        {
          key: 'edition',
          label: 'Edition',
          type: 'select',
          required: true,
          options: [
            { value: 'ce', label: 'Community' },
            { value: 'ee', label: 'Enterprise' },
          ],
        },
      ],
      secrets: [],
      domains: [{ key: 'primary', label: 'Application domain', service: 'web', port: 80, primary: true }],
      defaultProfile: 'compact',
      profiles: [{ id: 'compact', label: 'Compact', services: { web: { cpus: 0.25, memoryMb: 64 } } }],
      files: [],
      volumes: [],
      networks: [],
      services: [
        {
          name: 'web',
          image: 'nginx:1.27-alpine',
          expose: [80],
          resources: { cpus: 0.25, memoryMb: 64 },
          environment: { APP_EDITION: '{{inputs.edition}}' },
        },
      ],
    };

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/templates/custom`,
      headers: { ...headers, 'idempotency-key': 'custom-select-1' },
      payload: {
        name: 'editionapp',
        content: JSON.stringify(customBlueprint),
        inputs: { edition: 'ce' },
      },
    });
    expect(res.statusCode).toBe(202);
    const created = res.json() as { services: Array<{ environment?: Array<{ name: string; value?: string }> }> };
    expect(created.services[0]?.environment?.find(e => e.name === 'APP_EDITION')?.value).toBe('ce');
  });
});
