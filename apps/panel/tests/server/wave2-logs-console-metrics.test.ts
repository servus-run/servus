import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { WebSocket, WebSocketServer } from 'ws';
import { EventEmitter } from 'node:events';
import { createAgent } from '../../src/agent/app.js';
import type { agentRequest } from '../../src/agent/client.js';
import { createApp, type AppOptions } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth.js';
import { normalizeServiceInput } from '../../src/server/configuration.js';
import { LogsHistory } from '../../src/server/logs-history.js';
import { MetricsHistory } from '../../src/server/metrics-history.js';
import { Store } from '../../src/server/store.js';
import { classifyLogLevel } from '../../src/shared/logs.js';
import { snowflakeId } from '../../src/shared/snowflake.js';
import { extractLogReplica, parseLogLine } from '../../src/web/RuntimeLogsViewer.js';
import { parseConsoleCommand } from '../../src/web/ServiceConsole.js';
import { formatMetricBytes, formatMetricTimestamp } from '../../src/web/ServiceMetricsHistory.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.restoreAllMocks();
});

const CONTAINER_ID = 'a'.repeat(64);

const defaultAgent: typeof agentRequest = async <T>(path: string) => {
  if (path.includes('/containers')) return [{ id: CONTAINER_ID, name: 'web-1', state: 'running' }] as T;
  if (path.includes('/metrics')) {
    return {
      cpuPercent: 12.5,
      memoryBytes: 64 * 1024 * 1024,
      memoryLimitBytes: 512 * 1024 * 1024,
      networkRxBytes: 4096,
      networkTxBytes: 2048,
      containers: 1,
    } as T;
  }
  if (path.includes('/logs')) return { lines: ['2026-12-01T10:00:00.000Z INFO ok'] } as T;
  throw new Error(`Unexpected agent path: ${path}`);
};

function createRunningService(store: Store, projectId: string, actorId: string, name: string) {
  const { service } = store.createService(
    projectId,
    normalizeServiceInput({
      name,
      image: 'nginx:alpine',
      port: 80,
      hostname: `${name}.localhost`,
    }),
    actorId,
  );
  const job = store.claimNextJob('wave2-worker', 60_000)!;
  store.completeAction(job.actionId, 'wave2-worker', { state: 'running', deployedRevision: 1 });
  return store.getService(service.id)!;
}

async function setupPanelFixture(options: Partial<AppOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-panel-'));
  const store = new Store(dir);
  const app = await createApp({
    dataDir: dir,
    store,
    agentRequest: defaultAgent,
    logsCollector: { start: false },
    metricsCollector: { start: false },
    ...options,
  });
  cleanup.push(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { email: 'admin@example.test', password: 'wave2-testing-password' },
  });
  const auth = setup.json();
  const cookie = `panel_session=${setup.cookies.find(c => c.name === 'panel_session')!.value}`;
  const headers = { cookie, 'x-csrf-token': auth.csrfToken };
  const project = store.createProject('wave2-project');
  return { dir, store, app, auth, cookie, headers, project };
}

describe('Wave 2 Track A - Logs Archive & Live Helpers', () => {
  it('supports multi-level levels=error,warn, legacy level param, and 400 validation on invalid levels', async () => {
    const requestedPaths: string[] = [];
    const nowMs = Date.now();
    const ts = (offsetMs: number) => new Date(nowMs - offsetMs).toISOString();
    const lines = [
      `${ts(40_000)} INFO startup complete`,
      `${ts(30_000)} \u001b[33mWARN\u001b[0m slow upstream`,
      `${ts(20_000)} \u001b[31mERROR\u001b[0m connection refused`,
      `${ts(10_000)} INFO health ok`,
    ];
    const { store, app, auth, headers, project } = await setupPanelFixture({
      agentRequest: (async <T>(path: string) => {
        requestedPaths.push(path);
        if (path.includes('/logs')) return { lines } as T;
        return defaultAgent<T>(path);
      }) as typeof agentRequest,
    });
    const service = createRunningService(store, project.id, auth.user.id, 'logs-levels');

    const logsHistory = new LogsHistory({
      store,
      serviceAccess: () => {
        throw new Error('Unused');
      },
      agentRequest: (async <T>(path: string) => {
        requestedPaths.push(path);
        return { lines } as T;
      }) as typeof agentRequest,
      now: () => new Date(nowMs),
      startCollector: false,
    });
    cleanup.push(async () => logsHistory.close());

    await logsHistory.tick();
    expect(requestedPaths[0]).toContain('tail=2000');
    expect(requestedPaths[0]).not.toContain('since=');

    const multi = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${service.id}/logs/history?window=1h&levels=error,warn`,
      headers,
    });
    expect(multi.statusCode).toBe(200);
    const body = multi.json();
    expect(body.level).toBe('all');
    expect(body.levels).toEqual(['error', 'warn']);
    expect(body.entries).toHaveLength(2);
    expect(body.entries.map((entry: { level: string }) => entry.level)).toEqual(['warn', 'error']);

    const single = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${service.id}/logs/history?window=1h&level=error`,
      headers,
    });
    expect(single.statusCode).toBe(200);
    expect(single.json().entries).toHaveLength(1);
    expect(single.json().level).toBe('error');

    const invalid = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${service.id}/logs/history?window=1h&levels=error,bogus`,
      headers,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('paginates archive logs cleanly via beforeId cursor and tracks 2s overlapping since watermark', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-watermark-'));
    const store = new Store(dir);
    const admin = store.setup('admin@example.test', 'hash');
    const project = store.createProject('watermark-proj');
    const service = createRunningService(store, project.id, admin.id, 'busy-api');

    let clock = new Date('2026-12-01T12:00:00.000Z');
    let batch = [
      '2026-12-01T11:59:10.000Z INFO line one',
      '2026-12-01T11:59:20.000Z WARN line two',
      '2026-12-01T11:59:30.000Z ERROR line three',
    ];
    const requestedUrls: string[] = [];
    const history = new LogsHistory({
      store,
      serviceAccess: () => {
        throw new Error('Unused');
      },
      agentRequest: (async <T>(path: string) => {
        requestedUrls.push(path);
        return { lines: batch } as T;
      }) as typeof agentRequest,
      now: () => clock,
      startCollector: false,
    });
    cleanup.push(async () => {
      await history.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await history.tick();
    expect(requestedUrls[0]).toBe(`/services/${service.id}/logs?tail=2000`);

    // Second tick overlaps last observed (11:59:30.000Z) minus 2000ms = 11:59:28.000Z
    clock = new Date('2026-12-01T12:01:00.000Z');
    batch = [
      '2026-12-01T11:59:30.000Z ERROR line three',
      '2026-12-01T12:00:15.000Z INFO line four',
      '2026-12-01T12:00:30.000Z ERROR line five',
    ];
    await history.tick();
    const secondUrl = new URL(`http://agent${requestedUrls[1]}`);
    expect(secondUrl.searchParams.get('since')).toBe('2026-12-01T11:59:28.000Z');
    expect(secondUrl.searchParams.get('tail')).toBe('2000');

    // Total unique ingested lines = 5 (line three deduplicated)
    const page1 = history.query(service, { window: '1h', limit: 2 });
    expect(page1.hasMore).toBe(true);
    expect(page1.entries.map(e => e.line.split(' ').slice(-2).join(' '))).toEqual(['line four', 'line five']);
    expect(page1.nextBeforeId).toBe(page1.entries[0]!.id);

    const page2 = history.query(service, { window: '1h', limit: 2, beforeId: page1.nextBeforeId! });
    expect(page2.hasMore).toBe(true);
    expect(page2.entries.map(e => e.line.split(' ').slice(-2).join(' '))).toEqual(['line two', 'line three']);
    expect(page2.nextBeforeId).toBe(page2.entries[0]!.id);

    const page3 = history.query(service, { window: '1h', limit: 2, beforeId: page2.nextBeforeId! });
    expect(page3.hasMore).toBe(false);
    expect(page3.nextBeforeId).toBeNull();
    expect(page3.entries.map(e => e.line.split(' ').slice(-2).join(' '))).toEqual(['line one']);
  });

  it('strips ANSI for classification and parses multi-replica log prefixes cleanly', () => {
    expect(classifyLogLevel('\u001b[1;31mERROR\u001b[0m database unreachable')).toBe('error');
    expect(classifyLogLevel('\u001b[33mWARN\u001b[0m queue lag')).toBe('warn');

    const pipeReplica = extractLogReplica('web-2 | GET /health 200');
    expect(pipeReplica).toEqual({
      replica: 'web-2',
      bodyMessage: 'GET /health 200',
      bodyAnsiMessage: 'GET /health 200',
    });

    const swarmReplica = extractLogReplica('panel-app-123.1.abcd1234 | Ready on :3000');
    expect(swarmReplica.replica).toBe('#1');
    expect(swarmReplica.bodyMessage).toBe('Ready on :3000');

    const bracketHttp = parseLogLine('2026-12-01T10:00:00.000Z [http] GET /health 200', 1);
    expect(bracketHttp.replica).toBeNull();
    expect(bracketHttp.stream).toBe('http');

    const jsonReplica = parseLogLine('{"ts":"2026-12-01T10:00:00.000Z","replica":"worker-3","msg":"ok"}', 2);
    expect(jsonReplica.replica).toBe('worker-3');
  });
});

describe('Wave 2 Track A - Service Console Command & Host Terminal', () => {
  it('parses custom commands accurately and rejects malformed shell quoting', () => {
    expect(parseConsoleCommand('')).toEqual([]);
    expect(parseConsoleCommand('   psql -U postgres -c "SELECT 1"  ')).toEqual([
      'psql',
      '-U',
      'postgres',
      '-c',
      'SELECT 1',
    ]);
    expect(parseConsoleCommand("redis-cli -n 2 'ping'")).toEqual(['redis-cli', '-n', '2', 'ping']);
    expect(() => parseConsoleCommand('psql -c "unclosed')).toThrow(/unclosed quote/i);
    expect(() => parseConsoleCommand('echo foo\\')).toThrow(/incomplete escape/i);
    expect(() => parseConsoleCommand('echo\nhi')).toThrow(/printable/i);
  });

  it('validates custom console commands on panel ticket creation and bridges them upstream', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-up-'));
    const socketPath = join(dir, 'agent.sock');
    const server = createServer();
    const wss = new WebSocketServer({ noServer: true });
    let capturedUrl = '';
    server.on('upgrade', (req, socket, head) => {
      capturedUrl = req.url ?? '';
      wss.handleUpgrade(req, socket, head, ws => {
        ws.send(Buffer.from('cmd-ready'));
      });
    });
    await new Promise<void>(resolve => server.listen(socketPath, resolve));
    cleanup.push(async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });

    const { store, app, auth, headers, project } = await setupPanelFixture({
      agentConnection: { socketPath, token: 'agent-secret' },
    });
    const service = createRunningService(store, project.id, auth.user.id, 'console-cmd');

    const invalidEmpty = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${service.id}/console-ticket`,
      headers,
      payload: { containerId: CONTAINER_ID, shell: '/bin/sh', command: [] },
    });
    expect(invalidEmpty.statusCode).toBe(400);

    const invalidCtrl = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${service.id}/console-ticket`,
      headers,
      payload: { containerId: CONTAINER_ID, shell: '/bin/sh', command: ['sh', 'echo\nbad'] },
    });
    expect(invalidCtrl.statusCode).toBe(400);

    const validRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${service.id}/console-ticket`,
      headers,
      payload: { containerId: CONTAINER_ID, shell: '/bin/ash', command: ['psql', '-U', 'postgres'] },
    });
    expect(validRes.statusCode).toBe(200);
    const { ticket } = validRes.json();

    const chunks: string[] = [];
    const ws = await app.injectWS(
      `/api/v1/services/${service.id}/console`,
      { headers: { cookie: headers.cookie, origin: 'http://localhost:4180' } },
      { onInit: s => s.on('message', d => chunks.push(d.toString())) },
    );
    ws.send(JSON.stringify({ type: 'authenticate', ticket }));
    await vi.waitFor(() => expect(chunks).toContain('cmd-ready'));

    const parsed = new URL(`http://agent${capturedUrl}`);
    expect(parsed.searchParams.get('shell')).toBe('/bin/ash');
    expect(JSON.parse(parsed.searchParams.get('command')!)).toEqual(['psql', '-U', 'postgres']);
    ws.close();
  });

  it('enforces strict admin auth, origin, CSRF, audit logging, single-use tickets, and demotion cutoff on host terminal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-host-up-'));
    const socketPath = join(dir, 'agent.sock');
    const server = createServer();
    const wss = new WebSocketServer({ noServer: true });
    const receivedInputs: string[] = [];
    let upstreamUrl = '';
    server.on('upgrade', (req, socket, head) => {
      upstreamUrl = req.url ?? '';
      wss.handleUpgrade(req, socket, head, ws => {
        ws.send(Buffer.from('host-prompt# '));
        ws.on('message', data => receivedInputs.push(data.toString()));
      });
    });
    await new Promise<void>(resolve => server.listen(socketPath, resolve));
    cleanup.push(async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });

    const { store, app, headers } = await setupPanelFixture({
      agentConnection: { socketPath, token: 'agent-secret' },
    });

    // Unauthenticated rejected
    expect((await app.inject({ method: 'POST', url: '/api/v1/host/console-ticket', payload: {} })).statusCode).toBe(401);

    // Non-admin member rejected
    const member = store.createUser('member@example.test', await hashPassword('member-testing-password'), 'member');
    const memberSession = store.createSession(member.id);
    const memberHeaders = {
      cookie: `panel_session=${memberSession.token}`,
      'x-csrf-token': memberSession.csrfToken,
    };
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/host/console-ticket', headers: memberHeaders, payload: {} })).statusCode,
    ).toBe(403);

    // Second admin for live role-demotion test
    const admin2 = store.createUser('admin2@example.test', await hashPassword('admin2-testing-password'), 'admin');
    const admin2Session = store.createSession(admin2.id);
    const admin2Headers = {
      cookie: `panel_session=${admin2Session.token}`,
      'x-csrf-token': admin2Session.csrfToken,
    };

    // Missing CSRF rejected
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/host/console-ticket', headers: { cookie: headers.cookie }, payload: {} })).statusCode,
    ).toBe(403);

    // API token bearer rejected
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/host/console-ticket',
          headers: { ...headers, authorization: 'Bearer sp_fake_token' },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    // Bad origin rejected
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/host/console-ticket',
          headers: { ...headers, origin: 'https://evil.example' },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    // Valid grant succeeds and records host.console.grant audit event
    const ticketRes = await app.inject({
      method: 'POST',
      url: '/api/v1/host/console-ticket',
      headers: admin2Headers,
      payload: { shell: '/bin/bash' },
    });
    expect(ticketRes.statusCode).toBe(200);
    const { ticket } = ticketRes.json();
    expect(ticket).toMatch(/^[a-f0-9]{64}$/);
    const auditRow = store.db
      .prepare("SELECT actor_id, operation, resource_id FROM audit_events WHERE operation = 'host.console.grant' ORDER BY created_at DESC LIMIT 1")
      .get() as { actor_id: string; operation: string; resource_id: string } | undefined;
    expect(auditRow).toEqual({ actor_id: admin2.id, operation: 'host.console.grant', resource_id: 'host' });

    // WS rejects bad origin & query params
    await expect(
      app.injectWS('/api/v1/host/console', { headers: { cookie: admin2Headers.cookie, origin: 'https://evil.example' } }),
    ).rejects.toThrow();
    await expect(
      app.injectWS(`/api/v1/host/console?ticket=${ticket}`, {
        headers: { cookie: admin2Headers.cookie, origin: 'http://localhost:4180' },
      }),
    ).rejects.toThrow();

    // WS connects & authenticates once
    const chunks: string[] = [];
    const ws = await app.injectWS(
      '/api/v1/host/console',
      { headers: { cookie: admin2Headers.cookie, origin: 'http://localhost:4180' } },
      { onInit: s => s.on('message', d => chunks.push(d.toString())) },
    );
    ws.send(JSON.stringify({ type: 'authenticate', ticket }));
    await vi.waitFor(() => expect(chunks).toContain(JSON.stringify({ type: 'ready' })));
    await vi.waitFor(() => expect(chunks).toContain('host-prompt# '));
    expect(upstreamUrl).toBe('/host/console?shell=%2Fbin%2Fbash');

    ws.send(JSON.stringify({ type: 'input', data: 'uname -a\r' }));
    await vi.waitFor(() => expect(receivedInputs).toContain(JSON.stringify({ type: 'input', data: 'uname -a\r' })));

    // Single-use ticket replay fails
    const replay = await app.injectWS('/api/v1/host/console', {
      headers: { cookie: admin2Headers.cookie, origin: 'http://localhost:4180' },
    });
    replay.send(JSON.stringify({ type: 'authenticate', ticket }));
    await vi.waitFor(() => expect(replay.readyState).toBe(WebSocket.CLOSED));

    // Live demotion from admin -> member closes active host terminal within ~1s
    store.db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(admin2.id);
    await vi.waitFor(() => expect(ws.readyState).toBe(WebSocket.CLOSED), { timeout: 3000 });
  });

  it('executes custom command in agent /services/:id/console and handles I/O in agent /host/console', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-agent-console-'));
    const execCalls: Array<string[]> = [];
    const execId = 'b'.repeat(64);

    class FakeProc extends EventEmitter {
      stdin = new PassThrough();
      stdout = new PassThrough();
      stderr = new PassThrough();
      killed: Array<string | number | undefined> = [];
      resized: Array<{ cols: number; rows: number }> = [];
      kill(sig?: NodeJS.Signals | number) {
        this.killed.push(sig);
        queueMicrotask(() => this.emit('close', 0));
        return true;
      }
      resize(cols: number, rows: number) {
        this.resized.push({ cols, rows });
      }
    }
    let spawnedProc: FakeProc | undefined;
    const hostShells: string[] = [];

    const agent = await createAgent(
      {
        dataDir: dir,
        token: 'agent-test-token',
        socketPath: join(dir, 'agent.sock'),
        dockerSocket: join(dir, 'unused-docker.sock'),
        ingressPort: 18080,
        ingressImage: 'traefik:3.7.13',
      },
      {
        status: async () => ({ docker: 'ok' }) as never,
        inspectService: async () => ({ containers: 1 }) as never,
        apply: async () => ({ ok: true }) as never,
        consoleContainer: async (_serviceId, _cid) =>
          ({
            id: CONTAINER_ID,
            exec: async (opts: { Cmd: string[] }) => {
              execCalls.push(opts.Cmd);
              const stream = new PassThrough();
              return {
                id: execId,
                start: async () => {
                  setTimeout(() => stream.write('psql-output\r\n'), 15);
                  return stream;
                },
                resize: async () => {},
                inspect: async () => ({
                  ID: execId,
                  ContainerID: CONTAINER_ID,
                  Running: false,
                  Pid: 42,
                  ExitCode: 0,
                }),
              };
            },
          }) as never,
        hostConsole: (shell: string) => {
          hostShells.push(shell);
          spawnedProc = new FakeProc();
          spawnedProc.stdin.on('data', chunk => {
            spawnedProc?.stdout.write(`echo:${chunk.toString()}`);
          });
          return spawnedProc;
        },
      },
    );
    cleanup.push(async () => {
      await agent.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await agent.ready();

    const serviceId = snowflakeId();
    const cmdJson = encodeURIComponent(JSON.stringify(['psql', '-U', 'postgres']));
    const svcChunks: string[] = [];
    const svcWs = await agent.injectWS(
      `/services/${serviceId}/console?containerId=${CONTAINER_ID}&shell=%2Fbin%2Fash&command=${cmdJson}`,
      { headers: { authorization: 'Bearer agent-test-token' } },
      { onInit: s => s.on('message', d => svcChunks.push(Buffer.isBuffer(d) ? d.toString() : String(d))) },
    );
    await vi.waitFor(() => expect(svcChunks.join('')).toContain('psql-output'));
    expect(execCalls).toEqual([['psql', '-U', 'postgres']]);
    svcWs.close();
    await vi.waitFor(() => expect(svcWs.readyState).toBe(WebSocket.CLOSED));

    // Invalid host shell rejected at preValidation
    await expect(
      agent.injectWS('/host/console?shell=%2Fusr%2Fbin%2Fevil', {
        headers: { authorization: 'Bearer agent-test-token' },
      }),
    ).rejects.toThrow();

    // Valid host shell over real WebSocket streams I/O + resize + terminates process on close
    await agent.listen({ host: '127.0.0.1', port: 0 });
    const addr = agent.server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port for agent test server');
    const hostChunks: string[] = [];
    const hostWs = new WebSocket(`ws://127.0.0.1:${addr.port}/host/console?shell=%2Fbin%2Fsh`, {
      headers: { authorization: 'Bearer agent-test-token' },
    });
    hostWs.on('message', d => hostChunks.push(Buffer.isBuffer(d) ? d.toString() : String(d)));
    await new Promise<void>((resolve, reject) => {
      hostWs.once('open', () => resolve());
      hostWs.once('error', reject);
    });
    hostWs.send(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
    hostWs.send(JSON.stringify({ type: 'input', data: 'id\n' }));
    await vi.waitFor(() => expect(hostChunks.join('')).toContain('echo:id\n'));
    expect(hostShells).toEqual([existsSync('/bin/sh') ? '/bin/sh' : '/bin/sh']);
    expect(spawnedProc?.resized).toEqual([{ cols: 120, rows: 40 }]);
    hostWs.close();
    await vi.waitFor(() => expect(spawnedProc?.killed).toContain('SIGTERM'));
  });
});

describe('Wave 2 Track A - Metrics 7d Retention, I/O Migration & Chart Formatters', () => {
  it('migrates legacy metrics.sqlite missing I/O columns and persists 7d window with Net & Block I/O', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-wave2-metrics-'));
    const store = new Store(dir);
    const admin = store.setup('admin@example.test', 'hash');
    const project = store.createProject('metrics-7d');
    const service = createRunningService(store, project.id, admin.id, 'metrics-app');

    // Create a legacy SQLite DB lacking net_rx_bytes / net_tx_bytes / block_read_bytes / block_write_bytes
    const legacyDb = new Database(join(dir, 'metrics.sqlite'));
    legacyDb.exec(`
      CREATE TABLE service_metrics_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        sampled_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ok', 'gap')),
        cpu_percent REAL,
        memory_bytes INTEGER,
        memory_limit_bytes INTEGER,
        containers INTEGER,
        generation TEXT,
        deployed_revision INTEGER
      );
      CREATE TABLE metrics_cache_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    const sixDaysAgo = Date.parse('2026-11-25T10:00:00.000Z');
    const eightDaysAgo = Date.parse('2026-11-23T09:00:00.000Z');
    legacyDb
      .prepare(
        `INSERT INTO service_metrics_samples
         (service_id, project_id, sampled_at, status, cpu_percent, memory_bytes, memory_limit_bytes, containers, generation, deployed_revision)
         VALUES (?, ?, ?, 'ok', ?, ?, ?, ?, ?, 1)`,
      )
      .run(service.id, service.projectId, eightDaysAgo, 10, 1024, 2048, 1, 'oldgen');
    legacyDb
      .prepare(
        `INSERT INTO service_metrics_samples
         (service_id, project_id, sampled_at, status, cpu_percent, memory_bytes, memory_limit_bytes, containers, generation, deployed_revision)
         VALUES (?, ?, ?, 'ok', ?, ?, ?, ?, ?, 1)`,
      )
      .run(service.id, service.projectId, sixDaysAgo, 25, 2048, 4096, 1, 'legacylive');
    legacyDb.close();

    const clock = new Date('2026-12-01T10:00:00.000Z');
    const history = new MetricsHistory({
      store,
      serviceAccess: () => {
        throw new Error('Unused');
      },
      agentRequest: (async <T>() =>
        ({
          cpuPercent: 55.2,
          memoryBytes: 128 * 1024 * 1024,
          memoryLimitBytes: 512 * 1024 * 1024,
          networkRxBytes: 1_500_000,
          networkTxBytes: 750_000,
          blockReadBytes: 4_096_000,
          blockWriteBytes: 1_024_000,
          containers: 2,
          generation: 'newgen',
        }) as T) as typeof agentRequest,
      now: () => clock,
      startCollector: false,
    });
    cleanup.push(async () => {
      await history.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await history.tick();

    const res7d = history.query(service, '7d');
    expect(res7d.window).toBe('7d');
    expect(res7d.retentionHours).toBe(168);
    // 8-day-old sample pruned, 6-day-old legacy sample + live I/O sample retained
    expect(res7d.samples).toHaveLength(2);
    expect(res7d.samples[0]).toMatchObject({
      cpuPercent: 25,
      networkRxBytes: null,
      networkTxBytes: null,
      blockReadBytes: null,
      blockWriteBytes: null,
      generation: 'legacylive',
    });
    expect(res7d.samples[1]).toMatchObject({
      cpuPercent: 55.2,
      networkRxBytes: 1_500_000,
      networkTxBytes: 750_000,
      blockReadBytes: 4_096_000,
      blockWriteBytes: 1_024_000,
      generation: 'newgen',
    });
  });

  it('serves 7d window on HTTP route and formats timestamps/bytes accurately', async () => {
    const clock = new Date('2026-12-01T09:57:00.000Z');
    const { store, app, auth, headers, project } = await setupPanelFixture({
      now: () => clock,
    });
    const service = createRunningService(store, project.id, auth.user.id, 'metrics-http');

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/services/${service.id}/metrics/history?window=7d`,
      headers,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().window).toBe('7d');
    expect(res.json().retentionHours).toBe(168);

    expect(formatMetricTimestamp('2026-12-01T09:57:00.000Z', 'utc')).toBe('09:57 UTC');
    expect(formatMetricTimestamp('2026-12-01T09:57:00.000Z', 'utc', true)).toBe('12-01 09:57 UTC');
    expect(formatMetricBytes(0)).toBe('0 B');
    expect(formatMetricBytes(5 * 1024 * 1024)).toBe('5.0 MiB');
  });
});
