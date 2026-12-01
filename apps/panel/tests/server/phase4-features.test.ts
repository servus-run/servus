import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { Store } from '../../src/server/store.js';
import { WorkspaceExtras } from '../../src/server/workspace-extras.js';
import { normalizeServiceInput } from '../../src/server/configuration.js';
import { compileDomainLabels } from '../../src/agent/route-labels.js';
import { compileComposeDefinition, parseComposeDefinition } from '../../src/agent/compose-configuration.js';
import { composeConfigSchema } from '../../src/shared/compose.js';
import { APPLICATION_TEMPLATES } from '../../src/shared/templates.js';
import { applySavedOrder } from '../../src/web/useReorderableList.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.restoreAllMocks();
});

describe('Phase 4 cron scripts, ordering, i18n zh-CN, digest auth, and templates', () => {
  it('validates, persists, executes, and deduplicates scheduled cron scripts for apps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p4-cron-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new Store(dir);
    cleanups.push(() => store.close());

    const admin = store.createUser('admin@example.com', 'fixture-hash', 'admin');
    const project = store.createProject('CronProject');
    const { service } = store.createService(project.id, {
      name: 'worker-app',
      image: 'node:22-alpine',
      hostname: 'worker.localhost',
      port: 3000,
    }, admin.id);
    store.db.prepare("UPDATE services SET state = 'running', deployed_revision = 1 WHERE id = ?").run(service.id);

    const extras = new WorkspaceExtras(store);
    cleanups.push(() => extras.close());

    // Store a project secret to verify cron output redaction
    extras.saveProjectEnv(project.id, admin.id, {
      variables: [{ name: 'CRON_SECRET_TOKEN', value: 'super-secret-cron-token-999', secret: true }],
    });

    // Reject invalid cron expression
    expect(() => extras.createScript(project.id, admin.id, {
      name: 'Bad cron',
      command: 'echo hi',
      serviceId: service.id,
      cronExpression: 'invalid cron',
      scheduleEnabled: true,
    })).toThrow();

    // Reject enabled schedule without serviceId
    expect(() => extras.createScript(project.id, admin.id, {
      name: 'No target',
      command: 'echo hi',
      serviceId: null,
      cronExpression: '15 3 * * *',
      scheduleEnabled: true,
    })).toThrow(/target a specific service/i);

    const created = extras.createScript(project.id, admin.id, {
      name: 'Nightly cleanup',
      description: 'Purge temp files',
      command: 'echo running cleanup',
      serviceId: service.id,
      cronExpression: '15 3 * * *',
      scheduleEnabled: true,
    });
    expect(created.cronExpression).toBe('15 3 * * *');
    expect(created.scheduleEnabled).toBe(true);
    expect(created.scheduleDescription).toBe('Every day at 03:15 UTC');

    const execCalls: Array<{ path: string; command: string }> = [];
    const mockAgent = vi.fn(async (path: string, body?: unknown) => {
      execCalls.push({ path, command: (body as { command: string }).command });
      return {
        exitCode: 0,
        output: 'Cleaned using super-secret-cron-token-999 ok',
        truncated: false,
        durationMs: 42,
      };
    });

    // Non-matching UTC time: should not run
    const nonMatch = new Date('2026-12-01T03:14:00Z');
    expect(await extras.runDueScheduledScripts(mockAgent as never, undefined, nonMatch)).toBe(0);
    expect(execCalls).toHaveLength(0);

    // Matching UTC time: runs once and redacts secret
    const matchTime = new Date('2026-12-01T03:15:12Z');
    expect(await extras.runDueScheduledScripts(mockAgent as never, undefined, matchTime)).toBe(1);
    expect(execCalls).toEqual([{ path: `/services/${service.id}/exec`, command: 'echo running cleanup' }]);

    // Same UTC minute again: deduplicated via last_tick
    const sameMinute = new Date('2026-12-01T03:15:45Z');
    expect(await extras.runDueScheduledScripts(mockAgent as never, undefined, sameMinute)).toBe(0);
    expect(execCalls).toHaveLength(1);

    const updated = extras.getScript(project.id, created.id);
    expect(updated.lastExitCode).toBe(0);
    expect(updated.lastRunAt).toBe(matchTime.toISOString());
    expect(updated.lastOutput).not.toContain('super-secret-cron-token-999');
    expect(updated.lastOutput).toContain('[REDACTED]');

    // Service scripts listing includes both bound and project-wide scripts
    extras.createScript(project.id, admin.id, { name: 'Shared manual', command: 'ls', serviceId: null });
    expect(extras.listServiceScripts(project.id, service.id).map(s => s.name)).toEqual([
      'Nightly cleanup',
      'Shared manual',
    ]);
  });

  it('persists workspace project & service ordering with RBAC and exposes zh-CN branding + service scripts API', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p4-api-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new Store(dir);
    cleanups.push(() => store.close());

    const admin = store.createUser('admin@example.com', 'fixture-hash', 'admin');
    const editor = store.createUser('editor@example.com', 'fixture-hash', 'member');
    const viewer = store.createUser('viewer@example.com', 'fixture-hash', 'member');

    const p1 = store.createProject('First');
    const p2 = store.createProject('Second');
    const p3 = store.createProject('Hidden');
    store.addMember(p1.id, editor.id, 'editor');
    store.addMember(p1.id, viewer.id, 'viewer');

    const { service: s1 } = store.createService(p1.id, { name: 'svc-a', image: 'nginx:alpine', hostname: 'a.localhost', port: 80 }, admin.id);
    const { service: s2 } = store.createService(p1.id, { name: 'svc-b', image: 'nginx:alpine', hostname: 'b.localhost', port: 80 }, admin.id);
    const { service: s3 } = store.createService(p3.id, { name: 'svc-c', image: 'nginx:alpine', hostname: 'c.localhost', port: 80 }, admin.id);

    const app = await createApp({ dataDir: dir, store });
    cleanups.push(() => app.close());

    const headersFor = (userId: string) => {
      const s = store.createSession(userId);
      return { cookie: `panel_session=${s.token}`, 'x-csrf-token': s.csrfToken };
    };
    const adminHeaders = headersFor(admin.id);
    const editorHeaders = headersFor(editor.id);
    const viewerHeaders = headersFor(viewer.id);

    // Editor cannot reorder projects
    const editorProjReorder = await app.inject({
      method: 'PUT',
      url: '/api/v1/ordering',
      headers: editorHeaders,
      payload: { scope: 'projects', orderedIds: [p2.id, p1.id] },
    });
    expect(editorProjReorder.statusCode).toBe(403);

    // Admin reorders projects
    const adminProjReorder = await app.inject({
      method: 'PUT',
      url: '/api/v1/ordering',
      headers: adminHeaders,
      payload: { scope: 'projects', orderedIds: [p3.id, p2.id, p1.id] },
    });
    expect(adminProjReorder.statusCode).toBe(200);

    // Viewer cannot reorder services (denied by projectAccess write check)
    const viewerSvcReorder = await app.inject({
      method: 'PUT',
      url: '/api/v1/ordering',
      headers: viewerHeaders,
      payload: { scope: 'services', parentId: p1.id, orderedIds: [s2.id, s1.id] },
    });
    expect([403, 404]).toContain(viewerSvcReorder.statusCode);

    // Editor reorders services inside p1 (cross-project s3 is ignored/filtered out)
    const editorSvcReorder = await app.inject({
      method: 'PUT',
      url: '/api/v1/ordering',
      headers: editorHeaders,
      payload: { scope: 'services', parentId: p1.id, orderedIds: [s2.id, s3.id, s1.id] },
    });
    expect(editorSvcReorder.statusCode).toBe(200);
    expect(editorSvcReorder.json().orderedIds).toEqual([s2.id, s1.id]);

    // Editor only sees ordering for visible projects (p1, NOT p2/p3)
    const editorGetOrder = await app.inject({ method: 'GET', url: '/api/v1/ordering', headers: editorHeaders });
    expect(editorGetOrder.statusCode).toBe(200);
    expect(editorGetOrder.json()).toEqual({
      projects: [p1.id],
      services: { [p1.id]: [s2.id, s1.id] },
    });

    // applySavedOrder places ordered items first and appends newly created items
    expect(applySavedOrder([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['b', 'a']).map(x => x.id)).toEqual(['b', 'a', 'c']);

    // GET /api/v1/services/:id/scripts
    const scriptsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${s1.id}/scripts`,
      headers: viewerHeaders,
    });
    expect(scriptsRes.statusCode).toBe(200);
    expect(scriptsRes.json().canWrite).toBe(false);
    expect(scriptsRes.json().scripts).toEqual([]);

    // Simplified Chinese (zh-CN) platform branding
    const brandPut = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/branding',
      headers: adminHeaders,
      payload: {
        brandName: 'Servus 中文',
        accentColor: '#0e7490',
        logoUrl: null,
        defaultLocale: 'zh-CN',
        maintenanceMode: false,
        maintenanceTitle: '维护中',
        maintenanceMessage: '系统维护中',
        customErrorTitle: '服务不可用',
        customErrorMessage: '请稍后重试',
      },
    });
    expect(brandPut.statusCode).toBe(200);
    expect(brandPut.json().defaultLocale).toBe('zh-CN');

    const statusPage = await app.inject({ method: 'GET', url: '/api/v1/platform/status-page?mode=maintenance' });
    expect(statusPage.statusCode).toBe(503);
    expect(statusPage.body).toContain('<html lang="zh-CN">');

    // Compose domain basicAuth / digestAuth hashes must NOT leak to viewer-accessible workload summary
    const compRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${p1.id}/compose`,
      headers: { ...adminHeaders, 'idempotency-key': 'p4-comp-auth-1' },
      payload: {
        name: 'auth-stack',
        source: { type: 'inline', yaml: 'services:\n  web:\n    image: nginx:alpine\n' },
        domains: [{
          hostname: 'auth-comp.localhost',
          service: 'web',
          port: 80,
          https: false,
          digestAuth: { users: ['admin:Restricted:5d41402abc4b2a76b9719d911017c592'], realm: 'Restricted' },
        }],
      },
    });
    expect(compRes.statusCode).toBe(202);
    const compId = compRes.json().workload.id as string;
    const viewerComp = await app.inject({ method: 'GET', url: `/api/v1/compose/${compId}`, headers: viewerHeaders });
    expect(viewerComp.statusCode).toBe(200);
    expect(viewerComp.json().domains[0].digestAuth).toBeUndefined();
    expect(JSON.stringify(viewerComp.json())).not.toContain('5d41402abc4b2a76b9719d911017c592');
  });

  it('validates and compiles Traefik Digest Auth middlewares for Apps and Compose domains', () => {
    const validEntry = 'admin:Restricted:5d41402abc4b2a76b9719d911017c592';
    const normalized = normalizeServiceInput({
      name: 'digest-app',
      image: 'nginx:alpine',
      hostname: 'digest.example.com',
      port: 80,
      domains: [
        {
          hostname: 'digest.example.com',
          port: 80,
          primary: true,
          https: true,
          digestAuth: {
            users: [validEntry],
            realm: 'Restricted',
          },
        },
      ],
    });
    const labels = compileDomainLabels('1111111111111111', 0, normalized.domains![0]!);
    expect(labels['traefik.http.middlewares.1111111111111111-0-digestauth.digestauth.users']).toBe(validEntry);
    expect(labels['traefik.http.middlewares.1111111111111111-0-digestauth.digestauth.realm']).toBe('Restricted');
    expect(labels['traefik.http.routers.1111111111111111-0.middlewares']).toBe('1111111111111111-0-digestauth');
    expect(labels['traefik.http.routers.1111111111111111-0-https.middlewares']).toBe('1111111111111111-0-digestauth');

    // Reject plaintext/invalid digest entry
    expect(() => normalizeServiceInput({
      name: 'bad-digest',
      image: 'nginx:alpine',
      hostname: 'bad.example.com',
      port: 80,
      domains: [{ hostname: 'bad.example.com', port: 80, digestAuth: { users: ['admin:Restricted:not-an-md5'] } }],
    })).toThrow();

    // Compose domain with both Basic Auth (escaped $) and Digest Auth
    const yaml = 'services:\n  web:\n    image: nginx:alpine\n';
    const parsedConfig = composeConfigSchema.parse({
      source: { type: 'inline', yaml },
      domains: [
        {
          hostname: 'comp.example.com',
          service: 'web',
          port: 80,
          https: true,
          basicAuth: { users: ['admin:$2y$10$abcdefghijklmnopqrstuv123456789012345678901234567890'] },
          digestAuth: { users: [validEntry], realm: 'Restricted' },
        },
      ],
    });
    const compiled = compileComposeDefinition(parseComposeDefinition(yaml), parsedConfig, '2222222222222222', '3333333333333333');
    const webLabels = compiled.definition.services.web.labels as Record<string, string>;
    expect(webLabels['traefik.http.middlewares.compose-2222222222222222-0-digestauth.digestauth.users']).toBe(validEntry);
    expect(webLabels['traefik.http.middlewares.compose-2222222222222222-0-digestauth.digestauth.realm']).toBe('Restricted');
    // Basic auth $ signs are escaped to $$ for Docker Compose interpolation safety
    expect(webLabels['traefik.http.middlewares.compose-2222222222222222-0-basicauth.basicauth.users']).toContain('$$2y$$10$$');
    expect(webLabels['traefik.http.routers.compose-2222222222222222-0.middlewares']).toBe(
      'compose-2222222222222222-0-basicauth,compose-2222222222222222-0-digestauth',
    );
    expect(webLabels['traefik.http.routers.compose-2222222222222222-0-https.middlewares']).toBe(
      'compose-2222222222222222-0-basicauth,compose-2222222222222222-0-digestauth',
    );
  });

  it('includes category metadata on all 10 pinned application templates', () => {
    expect(APPLICATION_TEMPLATES).toHaveLength(10);
    for (const tpl of APPLICATION_TEMPLATES) {
      expect(typeof tpl.category).toBe('string');
      expect(tpl.category.length).toBeGreaterThan(0);
      expect(tpl.images.every(img => img.includes(':') && !img.endsWith(':latest'))).toBe(true);
    }
  });
});
