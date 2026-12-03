import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { collectHostStorage, normalizeDockerEvent } from '../../src/agent/host-admin.js';
import { createApp } from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth.js';
import { Store } from '../../src/server/store.js';
import type { AgentHostStorageResponse, DockerRuntimeEvent, MonitorStorageResponse } from '../../src/shared/host-admin.js';
import { snowflakeId } from '../../src/shared/snowflake.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('Monitor Docker events & per-service storage', () => {
  it('normalizes Docker events, classifies severity, filters attributes, and redacts secrets', () => {
    const secret = 'sk_live_secret_9911';
    const redact = (value: string) => value.replaceAll(secret, '[REDACTED]');

    const execStart = normalizeDockerEvent(
      {
        Type: 'container',
        Action: `exec_start: /bin/sh -c "curl -H 'Authorization: Bearer ${secret}' http://127.0.0.1:4000/healthz"`,
        timeNano: 1_760_000_000_123_000_000,
        Actor: {
          ID: 'a'.repeat(64),
          Attributes: {
            name: 'panel-app-123.1',
            image: 'node:22-alpine',
            execID: 'exec-1',
            'panel.owner': 'self-hosted-panel',
            'panel.service': '123',
            'panel.project': '456',
            customSecret: secret,
          },
        },
      },
      1,
      redact,
    );
    expect(execStart).not.toBeNull();
    expect(execStart!.actionName).toBe('exec_start');
    expect(execStart!.actionDetail).toContain('[REDACTED]');
    expect(execStart!.actionDetail).not.toContain(secret);
    expect(execStart!.severity).toBe('info');
    expect(execStart!.actorId).toBe('a'.repeat(12));
    expect(execStart!.serviceId).toBe('123');
    expect(execStart!.projectId).toBe('456');
    expect(execStart!.attributes).toEqual({
      image: 'node:22-alpine',
      name: 'panel-app-123.1',
      execID: 'exec-1',
    });

    const oom = normalizeDockerEvent(
      { Type: 'container', Action: 'oom', time: 1_760_000_001, Actor: { ID: 'b'.repeat(64), Attributes: {} } },
      2,
    );
    expect(oom?.severity).toBe('error');

    const dieFailed = normalizeDockerEvent(
      {
        Type: 'container',
        Action: 'die',
        time: 1_760_000_002,
        Actor: { ID: 'c'.repeat(64), Attributes: { exitCode: '137', 'panel.service': '999' } },
      },
      3,
    );
    expect(dieFailed?.severity).toBe('error');
    // Unowned containers must not expose panel serviceId
    expect(dieFailed?.serviceId).toBeUndefined();

    const dieGraceful = normalizeDockerEvent(
      {
        Type: 'container',
        Action: 'die',
        time: 1_760_000_003,
        Actor: { ID: 'c'.repeat(64), Attributes: { exitCode: '0' } },
      },
      4,
    );
    expect(dieGraceful?.severity).toBe('warning');

    const healthy = normalizeDockerEvent(
      { Type: 'container', Action: 'health_status: healthy', time: 1_760_000_004, Actor: { ID: 'd'.repeat(12), Attributes: {} } },
      5,
    );
    expect(healthy?.severity).toBe('success');

    const unhealthy = normalizeDockerEvent(
      { Type: 'container', Action: 'health_status: unhealthy', time: 1_760_000_005, Actor: { ID: 'd'.repeat(12), Attributes: {} } },
      6,
    );
    expect(unhealthy?.severity).toBe('error');
  });

  it('collects host storage with label + mount attribution and bounded managed bind measurement', async () => {
    const dir = tempDir('servus-bind-root-');
    const managedDir = join(dir, 'managed', 'uploads');
    const externalDir = join(dir, 'outside');
    mkdirSync(managedDir, { recursive: true });
    mkdirSync(externalDir, { recursive: true });
    writeFileSync(join(managedDir, 'blob.bin'), Buffer.alloc(1024));
    writeFileSync(join(externalDir, 'ignore.bin'), Buffer.alloc(4096));

    const fakeDocker = {
      df: vi.fn(async () => ({
        Images: [{ Id: 'sha256:' + '1'.repeat(64), RepoTags: ['postgres:17-alpine'], Size: 200_000, Containers: 1, Created: 1_760_000_000 }],
        Containers: [
          {
            Id: 'c1'.padEnd(64, '0'),
            Names: ['/panel-app-svc1.1'],
            State: 'running',
            SizeRw: 5_000,
            Labels: { 'panel.owner': 'self-hosted-panel', 'panel.service': 'svc1', 'panel.project': 'proj1' },
            Mounts: [
              { Type: 'volume', Name: 'vol-labeled', Destination: '/var/lib/postgresql/data' },
              { Type: 'volume', Name: 'vol-mounted-only', Destination: '/uploads' },
              { Type: 'bind', Source: managedDir, Destination: '/app/uploads' },
              { Type: 'bind', Source: externalDir, Destination: '/app/ext' },
            ],
          },
          {
            Id: 'c2'.padEnd(64, '0'),
            Names: ['/external-worker'],
            State: 'running',
            SizeRw: 2_500,
            Labels: {},
            Mounts: [{ Type: 'volume', Name: 'external-vol', Destination: '/data' }],
          },
        ],
        Volumes: [
          {
            Name: 'vol-labeled',
            Mountpoint: '/var/lib/docker/volumes/vol-labeled/_data',
            Labels: { 'panel.owner': 'self-hosted-panel', 'panel.service': 'svc1' },
            UsageData: { Size: 40_000, RefCount: 1 },
          },
          {
            Name: 'vol-mounted-only',
            Mountpoint: '/var/lib/docker/volumes/vol-mounted-only/_data',
            Labels: {},
            UsageData: { Size: 15_000, RefCount: 1 },
          },
          {
            Name: 'external-vol',
            Mountpoint: '/var/lib/docker/volumes/external-vol/_data',
            Labels: {},
            UsageData: { Size: 9_000, RefCount: 1 },
          },
        ],
        BuildCache: [{ Size: 1_000, InUse: false }],
      })),
    };

    const result = await collectHostStorage(fakeDocker as never, { managedBindRoot: join(dir, 'managed') });
    expect(result.usage.volumes.totalSizeBytes).toBe(64_000);
    expect(result.usage.containers.totalSizeBytes).toBe(7_500);

    const volMounted = result.volumes.find((v) => v.name === 'vol-mounted-only');
    expect(volMounted).toMatchObject({ serviceId: 'svc1', projectId: 'proj1', mountTarget: '/uploads', sizeBytes: 15_000 });

    const ownedContainer = result.containers.find((c) => c.serviceId === 'svc1');
    expect(ownedContainer?.bindMounts).toEqual([
      { source: managedDir, destination: '/app/uploads', sizeBytes: 1024 },
      { source: externalDir, destination: '/app/ext' },
    ]);
  });

  it('aggregates per-service, compose, and unmanaged storage on /api/v1/monitor/storage and restricts to admins', async () => {
    const dir = tempDir('servus-monitor-storage-');
    const store = new Store(dir);
    let mockAgentStorage: AgentHostStorageResponse | undefined;

    const app = await createApp({
      dataDir: dir,
      store,
      agentRequest: (async (path: string) => {
        if (path === '/host/docker/storage') return mockAgentStorage!;
        throw new Error(`Unexpected path ${path}`);
      }) as never,
    });
    cleanup.push(async () => {
      await app.close();
      store.close();
    });

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { email: 'admin@example.test', password: 'Password123!' },
    });
    const adminId = (setup.json() as { user: { id: string } }).user.id;
    const adminCookie = setup.headers['set-cookie'] as string;

    const project = store.createProject('billing-prod');
    const dbService = store.createService(
      project.id,
      {
        name: 'billing-postgres',
        kind: 'postgres',
        image: 'postgres:17-alpine',
        port: 5432,
        hostname: 'billing-postgres.internal',
        database: { database: 'billing', user: 'billing', password: 'billing-password-123' },
      },
      adminId,
    ).service;
    const appService = store.createService(
      project.id,
      {
        name: 'billing-api',
        image: 'node:22-alpine',
        port: 3000,
        hostname: 'billing-api.internal',
        domains: [],
      },
      adminId,
    ).service;
    const composeId = snowflakeId();
    const nowIso = new Date().toISOString();
    store.db
      .prepare('INSERT INTO compose_workloads (id, project_id, name, revision, deployed_revision, state, configuration, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(composeId, project.id, 'analytics-stack', 1, 1, 'running', '{}', nowIso, nowIso);

    mockAgentStorage = {
      usage: {
        sampledAt: nowIso,
        images: { count: 2, totalSizeBytes: 500_000, reclaimableBytes: 100_000, items: [] },
        containers: { count: 4, runningCount: 4, stoppedCount: 0, totalSizeBytes: 16_000, reclaimableBytes: 0 },
        volumes: { count: 3, activeCount: 3, totalSizeBytes: 245_000 },
        buildCache: { count: 1, totalSizeBytes: 50_000, reclaimableBytes: 50_000 },
        totalBytes: 811_000,
        totalReclaimableBytes: 150_000,
      },
      volumes: [
        {
          name: `panel-data-${dbService.id}-database`,
          mountpoint: `/var/lib/docker/volumes/panel-data-${dbService.id}-database/_data`,
          sizeBytes: 200_000,
          refCount: 1,
          serviceId: dbService.id,
          projectId: project.id,
          mountTarget: '/var/lib/postgresql/data',
        },
        {
          name: `panel-compose-${composeId}-data`,
          mountpoint: `/var/lib/docker/volumes/panel-compose-${composeId}-data/_data`,
          sizeBytes: 35_000,
          refCount: 1,
          workloadId: composeId,
          projectId: project.id,
          mountTarget: '/data',
        },
        {
          name: 'orphan-host-vol',
          mountpoint: '/var/lib/docker/volumes/orphan-host-vol/_data',
          sizeBytes: 10_000,
          refCount: 0,
        },
      ],
      containers: [
        {
          id: 'c1'.padEnd(12, '0'),
          name: `panel-app-${dbService.id}.1`,
          state: 'running',
          sizeRwBytes: 2_000,
          serviceId: dbService.id,
          projectId: project.id,
          volumeNames: [`panel-data-${dbService.id}-database`],
          bindMounts: [],
        },
        {
          id: 'c2'.padEnd(12, '0'),
          name: `panel-app-${appService.id}.1`,
          state: 'running',
          sizeRwBytes: 8_000,
          serviceId: appService.id,
          projectId: project.id,
          volumeNames: [],
          bindMounts: [{ source: '/var/lib/panel/mounts/app-assets', destination: '/assets', sizeBytes: 4_000 }],
        },
        {
          id: 'c3'.padEnd(12, '0'),
          name: 'panel-compose-analytics.1',
          state: 'running',
          sizeRwBytes: 5_000,
          workloadId: composeId,
          projectId: project.id,
          volumeNames: [`panel-compose-${composeId}-data`],
          bindMounts: [],
        },
        {
          id: 'c4'.padEnd(12, '0'),
          name: 'host-helper',
          state: 'running',
          sizeRwBytes: 1_000,
          volumeNames: [],
          bindMounts: [],
        },
      ],
    };

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/monitor/storage',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as MonitorStorageResponse;
    expect(body.services.map((s) => s.serviceName)).toEqual([
      'billing-postgres',
      'analytics-stack',
      'billing-api',
      'orphan-host-vol',
      'host-helper',
    ]);
    expect(body.services[0]).toMatchObject({
      kind: 'service',
      projectName: 'billing-prod',
      totalBytes: 202_000,
      volumesBytes: 200_000,
      containersBytes: 2_000,
      primaryPath: `/var/lib/docker/volumes/panel-data-${dbService.id}-database/_data`,
    });
    expect(body.services[1]).toMatchObject({
      kind: 'compose',
      serviceKind: 'compose',
      totalBytes: 40_000,
    });
    expect(body.services[2]).toMatchObject({
      totalBytes: 12_000,
      containersBytes: 8_000,
      bindBytes: 4_000,
    });
    expect(body.attributedBytes).toBe(254_000);
    expect(body.unattributedBytes).toBe(11_000);

    const member = store.createUser('member@example.test', await hashPassword('MemberPass123!'), 'member');
    const memberSession = store.createSession(member.id, false)!;
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/monitor/storage',
      headers: { cookie: `panel_session=${memberSession.token}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('streams enriched and redacted Docker events over SSE to admins and cleans up upstream on close', async () => {
    const dir = tempDir('servus-monitor-events-');
    const store = new Store(dir);

    const upstreamStream = new PassThrough();
    let abortedUpstream = false;
    const app = await createApp({
      dataDir: dir,
      store,
      agentStream: (async () => ({
        response: upstreamStream as unknown as IncomingMessage,
        abort: () => {
          abortedUpstream = true;
          upstreamStream.destroy();
        },
      })) as never,
    });
    cleanup.push(async () => {
      await app.close();
      store.close();
    });

    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as { port: number }).port;

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { email: 'admin@example.test', password: 'Password123!' },
    });
    const adminId = (setup.json() as { user: { id: string } }).user.id;
    const adminCookie = setup.headers['set-cookie'] as string;

    const project = store.createProject('core-api');
    const service = store.createService(
      project.id,
      {
        name: 'worker-node',
        image: 'node:22-alpine',
        port: 3000,
        hostname: 'worker-node.internal',
        domains: [],
        environment: [{ name: 'API_KEY', value: 'super_secret_token_777', secret: true }],
      },
      adminId,
    ).service;

    const member = store.createUser('viewer@example.test', await hashPassword('MemberPass123!'), 'member');
    const memberSession = store.createSession(member.id, false)!;
    const deniedRes = await fetch(`http://127.0.0.1:${port}/api/v1/host/docker/events/stream`, {
      headers: { cookie: `panel_session=${memberSession.token}` },
    });
    expect(deniedRes.status).toBe(403);
    await deniedRes.body?.cancel();

    const controller = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${port}/api/v1/host/docker/events/stream`, {
      headers: { cookie: adminCookie },
      signal: controller.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const ev: DockerRuntimeEvent = {
      id: `${Date.now()}-1`,
      time: new Date().toISOString(),
      timeMs: Date.now(),
      type: 'container',
      action: 'exec_start: /bin/sh -c "echo super_secret_token_777"',
      actionName: 'exec_start',
      actionDetail: '/bin/sh -c "echo super_secret_token_777"',
      severity: 'info',
      actorId: 'abc123456789',
      actorName: `panel-app-${service.id}.1`,
      serviceId: service.id,
      attributes: { image: 'node:22-alpine' },
    };
    upstreamStream.write(`id: ${Math.floor(ev.timeMs / 1000)}\ndata: ${JSON.stringify(ev)}\n\n`);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    while (!collected.includes('"serviceName":"worker-node"')) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
    }

    expect(collected).toContain('"projectName":"core-api"');
    expect(collected).toContain('"serviceName":"worker-node"');
    expect(collected).toContain('[REDACTED]');
    expect(collected).not.toContain('super_secret_token_777');

    controller.abort();
    await reader.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(abortedUpstream).toBe(true);
  });
});
