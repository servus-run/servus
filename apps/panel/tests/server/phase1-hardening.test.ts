import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/server/app.js';
import { Store } from '../../src/server/store.js';
import { AlertsManager } from '../../src/server/alerts.js';
import { compileDomainRule } from '../../src/agent/route-labels.js';
import { httpsRouteLabels } from '../../src/agent/https-routing.js';
import { redactMcpPayload } from '../../src/shared/mcp-redaction.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setupPanel(agentRequest?: Parameters<typeof createApp>[0]['agentRequest']) {
  const dir = mkdtempSync(join(tmpdir(), 'servus-p1-'));
  const store = new Store(dir);
  const app = await createApp({ dataDir: dir, store, agentRequest });
  cleanup.push(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { email: 'admin@example.test', password: 'fixture-password-123' },
  });
  const adminHeaders = {
    cookie: `panel_session=${setup.cookies[0]!.value}`,
    'x-csrf-token': setup.json().csrfToken as string,
  };
  const project = store.createProject('p1-hardening');
  const member = store.createUser('editor@example.test', 'fixture-only');
  const memberSession = store.createSession(member.id);
  const editorHeaders = {
    cookie: `panel_session=${memberSession.token}`,
    'x-csrf-token': memberSession.csrfToken,
  };
  store.addMember(project.id, member.id, 'editor');
  const viewer = store.createUser('viewer@example.test', 'fixture-only');
  const viewerSession = store.createSession(viewer.id);
  const viewerHeaders = {
    cookie: `panel_session=${viewerSession.token}`,
    'x-csrf-token': viewerSession.csrfToken,
  };
  store.addMember(project.id, viewer.id, 'viewer');
  return { dir, store, app, project, adminHeaders, editorHeaders, viewerHeaders };
}

describe('Phase 1 security and stability hardening', () => {
  it('blocks non-admin editors from Compose sharedGithub, sshForwarding, and published host ports', async () => {
    const f = await setupPanel();
    f.store.vault.setGithubConnection('x-access-token', 'ghp_shared_admin_secret_12345678901234567890');

    const sharedRes = await f.app.inject({
      method: 'POST',
      url: `/api/v1/projects/${f.project.id}/compose`,
      headers: { ...f.editorHeaders, 'idempotency-key': randomUUID() },
      payload: {
        name: 'shared-gh',
        source: { type: 'git', repository: 'https://github.com/org/private.git', branch: 'main', path: 'compose.yaml', sharedGithub: true },
        domains: [],
      },
    });
    expect(sharedRes.statusCode).toBe(403);

    const sshRes = await f.app.inject({
      method: 'POST',
      url: `/api/v1/projects/${f.project.id}/compose`,
      headers: { ...f.editorHeaders, 'idempotency-key': randomUUID() },
      payload: {
        name: 'ssh-fwd',
        source: { type: 'inline', yaml: 'services:\n  web:\n    image: nginx:alpine\n' },
        sshForwarding: true,
        domains: [],
      },
    });
    expect(sshRes.statusCode).toBe(403);

    const portsRes = await f.app.inject({
      method: 'POST',
      url: `/api/v1/projects/${f.project.id}/compose`,
      headers: { ...f.editorHeaders, 'idempotency-key': randomUUID() },
      payload: {
        name: 'host-port',
        source: { type: 'inline', yaml: 'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - "8099:80"\n' },
        domains: [],
      },
    });
    expect(portsRes.statusCode).toBe(403);

    // Viewer receives empty list (no storage metadata leak), while editor and admin can list profiles
    const viewerStorage = await f.app.inject({ method: 'GET', url: '/api/v1/backup-storage', headers: f.viewerHeaders });
    expect(viewerStorage.statusCode).toBe(200);
    expect(viewerStorage.json()).toEqual({ profiles: [] });
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/backup-storage', headers: f.editorHeaders })).statusCode).toBe(200);
    expect((await f.app.inject({ method: 'GET', url: '/api/v1/backup-storage', headers: f.adminHeaders })).statusCode).toBe(200);
  });

  it('redacts MCP responses by default and scrubs shared project secrets from logs and vault', async () => {
    const f = await setupPanel(async (path) => {
      if (path.endsWith('/logs')) {
        return { lines: ['booting with SUPER_SHARED_PROJECT_SECRET_VALUE_999 and Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'] } as never;
      }
      return {} as never;
    });

    const saveEnv = await f.app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${f.project.id}/env`,
      headers: f.adminHeaders,
      payload: {
        variables: [
          { name: 'SHARED_SECRET', value: 'SUPER_SHARED_PROJECT_SECRET_VALUE_999', secret: true },
          { name: 'PUBLIC_URL', value: 'https://example.test', secret: false },
        ],
      },
    });
    expect(saveEnv.statusCode).toBe(200);
    expect(f.store.vault.redact('leak SUPER_SHARED_PROJECT_SECRET_VALUE_999 here')).not.toContain('SUPER_SHARED_PROJECT_SECRET_VALUE_999');

    const adminId = (f.store.db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id;
    const svc = f.store.createService(f.project.id, {
      name: 'api',
      image: 'nginx:alpine',
      hostname: 'api.localhost',
      port: 80,
      environment: [{ name: 'DATABASE_URL', value: 'postgres://user:my_db_pass@db:5432/app' }],
      mounts: [{ type: 'file', name: 'tls-cfg', target: '/etc/app/key.pem', content: 'PRIVATE_FILE_CONTENT_123' }],
    }, adminId);
    expect(svc.service.id).toBeTruthy();

    const readTok = (await f.app.inject({
      method: 'POST',
      url: '/api/v1/auth/api-tokens',
      headers: f.adminHeaders,
      payload: { projectId: f.project.id, name: 'mcp-read', scope: 'read' },
    })).json() as { token: string };

    const inspectRes = await f.app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${readTok.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'inspect_service', arguments: { serviceId: svc.service.id } } },
    });
    expect(inspectRes.statusCode).toBe(200);
    const inspectText = (inspectRes.json() as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(inspectText).not.toContain('my_db_pass');
    expect(inspectText).not.toContain('PRIVATE_FILE_CONTENT_123');
    expect(inspectText).toContain('[REDACTED]');

    const envRes = await f.app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${readTok.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_project_env', arguments: { projectId: f.project.id } } },
    });
    const envText = (envRes.json() as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(envText).not.toContain('https://example.test');
    expect(envText).not.toContain('SUPER_SHARED_PROJECT_SECRET_VALUE_999');

    const logsRes = await f.app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { authorization: `Bearer ${readTok.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_logs', arguments: { serviceId: svc.service.id } } },
    });
    const logsText = (logsRes.json() as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(logsText).not.toContain('SUPER_SHARED_PROJECT_SECRET_VALUE_999');
    expect(logsText).not.toContain('eyJhbGciOiJIUzI1NiJ9');

    expect(redactMcpPayload('{"token":"ghp_123456789012345678901234567890"}')).not.toContain('ghp_123456789012345678901234567890');
  });

  it('prevents corrupt alert channels and abrupt SMTP EOF from crashing or wedging AlertsManager', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-alert-resilience-'));
    const store = new Store(dir);
    // Spin up a local TCP server that immediately closes the connection (peer EOF)
    const smtpServer = createServer((socket) => {
      socket.end();
    });
    await new Promise<void>((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const port = (smtpServer.address() as { port: number }).port;
    const prevAllow = process.env.PANEL_ALERT_ALLOW_HOSTS;
    process.env.PANEL_ALERT_ALLOW_HOSTS = '127.0.0.1';

    const alerts = new AlertsManager({ store, startEvaluator: false, retryDelayMs: 0 });
    cleanup.push(async () => {
      await alerts.close();
      await new Promise<void>((resolve) => smtpServer.close(() => resolve()));
      if (prevAllow === undefined) delete process.env.PANEL_ALERT_ALLOW_HOSTS;
      else process.env.PANEL_ALERT_ALLOW_HOSTS = prevAllow;
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const user = store.createUser('a@example.test', 'hash', 'admin');
    const smtpChannel = await alerts.createChannel({
      type: 'smtp',
      name: 'eof-smtp',
      host: '127.0.0.1',
      port,
      secure: false,
      from: 'alerts@example.test',
      to: 'ops@example.test',
    }, user.id);

    // Peer EOF must fail quickly rather than hanging forever
    const delivery = await alerts.testChannel(smtpChannel.id, user.id);
    expect(delivery.status).toBe('failed');
    expect(delivery.error).toContain('closed');

    // Corrupt a channel's sealed config directly in SQLite and create a rule pointing to it
    alerts.db.prepare('UPDATE alert_channels SET config_sealed=? WHERE id=?').run('corrupted-not-enc', smtpChannel.id);
    alerts.createRule({
      name: 'disk-high',
      metric: 'host_disk_percent',
      threshold: 10,
      cooldownMinutes: 1,
      maxPerHour: 10,
      channelIds: [smtpChannel.id],
    }, user.id);

    // Must resolve without throwing an unhandled rejection
    await expect(alerts.evaluate({
      sampledAt: new Date().toISOString(),
      hostname: 'test',
      platform: 'linux',
      uptimeSeconds: 100,
      cpuCount: 2,
      loadAvg1m: 0.2,
      cpuPercent: 10,
      memoryTotalBytes: 1000,
      memoryUsedBytes: 500,
      diskTotalBytes: 1000,
      diskUsedBytes: 950,
    })).resolves.toBeUndefined();
  });

  it('rejects unsafe Traefik host/path values on the agent boundary and supports requireSignature on deploy webhooks', async () => {
    expect(() => compileDomainRule({ hostname: 'bad`host.test' })).toThrow();
    expect(() => compileDomainRule({ hostname: 'ok.test', pathPrefix: '/api`) || PathPrefix(`/' })).toThrow();
    expect(() => httpsRouteLabels('1234567890123456', 0, 'ok.test', 80, false, '/bad`path')).toThrow();

    const f = await setupPanel();
    const adminId = (f.store.db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() as { id: string }).id;
    const { service } = f.store.createService(f.project.id, {
      name: 'git-web',
      image: 'pending',
      hostname: 'gitweb.localhost',
      port: 80,
      source: { type: 'git', repository: 'https://github.com/example/repo.git', branch: 'main', context: '.', dockerfile: 'Dockerfile' },
    }, adminId);
    const job = f.store.claimNextJob('w', 60_000)!;
    f.store.completeAction(job.actionId, 'w', { state: 'running', deployedRevision: 1 });

    const created = await f.app.inject({
      method: 'POST',
      url: `/api/v1/services/${service.id}/deploy-webhook`,
      headers: f.adminHeaders,
      payload: { requireSignature: true },
    });
    expect(created.statusCode).toBe(200);
    const hook = created.json() as { path: string; requireSignature: boolean };
    expect(hook.requireSignature).toBe(true);

    // Unsigned CI trigger must be blocked when requireSignature is enabled
    const unsigned = await f.app.inject({
      method: 'POST',
      url: hook.path,
      headers: { 'content-type': 'application/json', 'idempotency-key': 'bypass-attempt' },
      payload: '{}',
    });
    expect(unsigned.statusCode).toBe(401);
  });
});
