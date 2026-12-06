import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { normalizeServiceInput } from '../../src/server/configuration.js';
import { Store } from '../../src/server/store.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('Wave 2 coordinator operations: Saved vs Deployed diffs and SSE build-log streaming', () => {
  it('computes field-level configuration diffs while masking secret environment values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-w2-diff-'));
    const store = new Store(dir);
    cleanups.push(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const admin = store.setup('admin@example.test', 'hash');
    const project = store.createProject('diff-proj');
    const { service } = store.createService(
      project.id,
      normalizeServiceInput({
        name: 'api',
        image: 'node:22-alpine',
        hostname: 'api.localhost',
        port: 3000,
        environment: [
          { name: 'NODE_ENV', value: 'production' },
          { name: 'API_KEY', value: 'super-secret-value-1', secret: true },
        ],
      }),
      admin.id,
    );

    const job = store.claimNextJob('w', 60_000)!;
    store.completeAction(job.actionId, 'w', { state: 'running', deployedRevision: 1 });

    store.updateService(
      service.id,
      {
        expectedRevision: 1,
        image: 'node:24-alpine',
        resources: { cpu: 2, memoryMb: 1024 },
        environment: [
          { name: 'NODE_ENV', value: 'staging' },
          { name: 'API_KEY', value: 'super-secret-value-2', secret: true },
          { name: 'NEW_SECRET', value: 'super-secret-value-3', secret: true },
        ],
      },
      admin.id,
    );

    const summary = store.configurationChanges(service.id);
    expect(summary.status).toBe('available');
    expect(summary.sections).toEqual(expect.arrayContaining(['Source', 'Environment', 'Resources']));
    expect(JSON.stringify(summary)).not.toContain('super-secret-value');
    expect(JSON.stringify(summary)).not.toContain('node:24-alpine');

    const changes = store.configurationDiffs(service.id);
    expect(changes.status).toBe('available');
    const diffs = changes.diffs ?? [];
    expect(diffs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ section: 'Source', field: 'Image', deployed: 'node:22-alpine', saved: 'node:24-alpine' }),
        expect.objectContaining({ section: 'Environment', field: 'NODE_ENV', deployed: 'production', saved: 'staging' }),
        expect.objectContaining({ section: 'Environment', field: 'API_KEY', deployed: '[secret]', saved: '[updated secret]' }),
        expect.objectContaining({ section: 'Environment', field: 'NEW_SECRET', deployed: '(not set)', saved: '[secret]' }),
        expect.objectContaining({ section: 'Resources', field: 'CPU limit', deployed: '(unlimited)', saved: '2 vCPU' }),
      ]),
    );
    expect(JSON.stringify(changes)).not.toContain('super-secret-value');
  });

  it('streams redacted build logs over SSE and enforces project access boundaries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-w2-sse-'));
    const store = new Store(dir);
    cleanups.push(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const admin = store.setup('admin@example.test', 'hash');
    const project = store.createProject('sse-proj');
    const { service, action } = store.createService(
      project.id,
      normalizeServiceInput({ name: 'web', image: 'nginx:alpine', hostname: 'web.localhost', port: 80 }),
      admin.id,
    );
    const job = store.claimNextJob('w', 60_000)!;
    store.completeAction(job.actionId, 'w', { state: 'running', deployedRevision: 1 });

    const outsider = store.createUser('outsider@example.test', 'hash');
    const outsiderSess = store.createSession(outsider.id);
    const adminSess = store.createSession(admin.id);

    const app = await createApp({
      dataDir: dir,
      store,
      agentRequest: (async (path: string) => {
        if (path === `/services/${service.id}/build-log/${action.id}`) {
          return { available: true, text: 'Step 1/2: building\nDone', truncated: false };
        }
        return {};
      }) as typeof import('../../src/agent/client.js').agentRequest,
    });
    cleanups.push(() => app.close());

    const denied = await app.inject({
      url: `/api/v1/actions/${action.id}/build-log/stream`,
      headers: { cookie: `panel_session=${outsiderSess.token}` },
    });
    expect(denied.statusCode).toBe(404);

    const allowed = await app.inject({
      url: `/api/v1/actions/${action.id}/build-log/stream`,
      headers: { cookie: `panel_session=${adminSess.token}` },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.headers['content-type']).toContain('text/event-stream');
    expect(allowed.body).toContain('Step 1/2: building');
    expect(allowed.body).toContain('event: done');
  });
});
