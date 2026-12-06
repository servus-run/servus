import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { agentRequest } from '../../src/agent/client.js';
import * as s3Storage from '../../src/agent/s3-storage.js';
import { AlertsManager } from '../../src/server/alerts.js';
import { createApp } from '../../src/server/app.js';
import { normalizeServiceInput } from '../../src/server/configuration.js';
import { Store } from '../../src/server/store.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  delete process.env.PANEL_ALERT_ALLOW_HOSTS;
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
  vi.restoreAllMocks();
});

async function startMockS3Server() {
  const requests: Array<{ method: string; url: string }> = [];
  let bucketStatus = 200;

  const server = createServer((req, res) => {
    requests.push({ method: req.method ?? 'GET', url: req.url ?? '/' });
    if (req.url?.startsWith('/denied-bucket')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    res.statusCode = bucketStatus;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP port on mock S3 server');

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  return {
    port: address.port,
    requests,
    setStatus: (code: number) => {
      bucketStatus = code;
    },
  };
}

async function createTestAppFixture(options?: {
  agentRequest?: typeof agentRequest;
  alertsFetch?: typeof fetch;
}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'servus-wave2-b-'));
  const store = new Store(dataDir);
  const admin = store.setup('admin@example.test', 'fixture-hash');
  const member = store.createUser('member@example.test', 'fixture-hash');
  const project = store.createProject('wave2-project');

  const { service: dbService } = store.createService(
    project.id,
    normalizeServiceInput({ name: 'primary-pg', kind: 'postgres' }),
    admin.id,
  );
  const dbJob = store.claimNextJob('wave2-worker', 60_000)!;
  store.completeAction(dbJob.actionId, 'wave2-worker', { state: 'running', deployedRevision: 1 });

  const { service: volumeService } = store.createService(
    project.id,
    normalizeServiceInput({
      name: 'media-app',
      image: 'nginx:alpine',
      domains: [],
      mounts: [{ name: 'uploads', type: 'volume', target: '/data' }],
    }),
    admin.id,
  );
  const volJob = store.claimNextJob('wave2-worker', 60_000)!;
  store.completeAction(volJob.actionId, 'wave2-worker', { state: 'running', deployedRevision: 1 });

  const databaseExport = vi.fn(
    async () =>
      Object.assign(Readable.from(['pg-dump-payload']), {
        headers: { 'content-length': '15', 'x-export-extension': 'dump' },
      }) as IncomingMessage,
  );

  const app = await createApp({
    dataDir,
    store,
    databaseExport,
    agentRequest: options?.agentRequest,
    metricsCollector: { start: false },
    logsCollector: { start: false },
    alertsEvaluator: { start: false, ...(options?.alertsFetch ? { fetch: options.alertsFetch } : {}) },
  });

  cleanups.push(async () => {
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const adminSession = store.createSession(admin.id);
  const adminHeaders = {
    cookie: `panel_session=${adminSession.token}`,
    'x-csrf-token': adminSession.csrfToken,
  };
  const memberSession = store.createSession(member.id);
  const memberHeaders = {
    cookie: `panel_session=${memberSession.token}`,
    'x-csrf-token': memberSession.csrfToken,
  };

  return {
    dataDir,
    store,
    admin,
    member,
    project,
    dbService: store.getService(dbService.id)!,
    volumeService: store.getService(volumeService.id)!,
    app,
    adminHeaders,
    memberHeaders,
    databaseExport,
  };
}

describe('wave 2 track B: backups test/propagation, db admin reload, alerts multi-channel, api tokens', () => {
  it('tests ad-hoc and saved backup destinations using vault credentials without leaking secrets', async () => {
    const mockS3 = await startMockS3Server();
    const { app, adminHeaders, memberHeaders } = await createTestAppFixture();

    // Unauthenticated & unauthorized checks
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/settings/backup-destinations/test', payload: { type: 'local' } }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/settings/backup-destinations/test',
          headers: memberHeaders,
          payload: { type: 'local' },
        })
      ).statusCode,
    ).toBe(403);

    // Ad-hoc local test on both route prefixes
    for (const url of ['/api/v1/settings/backup-destinations/test', '/api/v1/backup-storage/test']) {
      const localRes = await app.inject({
        method: 'POST',
        url,
        headers: adminHeaders,
        payload: { type: 'local' },
      });
      expect(localRes.statusCode).toBe(200);
      expect(localRes.json()).toMatchObject({
        ok: true,
        latencyMs: expect.any(Number),
        message: expect.stringContaining('Local server'),
      });
    }

    // SSRF rejection for private IP endpoint
    const ssrfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/backup-destinations/test',
      headers: adminHeaders,
      payload: {
        type: 's3',
        provider: 's3',
        endpoint: 'https://127.0.0.1:9000',
        region: 'us-east-1',
        bucket: 'ok-bucket',
        prefix: 'backups',
        storageClass: 'STANDARD',
        accessKeyId: 'SSRF-KEY',
        secretAccessKey: 'SSRF-SECRET-MUST-NOT-LEAK',
      },
    });
    expect(ssrfRes.statusCode).toBe(400);
    expect(ssrfRes.payload).not.toContain('SSRF-SECRET-MUST-NOT-LEAK');

    // Mock DNS/SSRF resolver for synthetic test host to hit local S3 mock server
    vi.spyOn(s3Storage, 'validateBackupEndpoint').mockImplementation(async (dest) => ({
      endpoint: new URL(`http://127.0.0.1:${mockS3.port}`),
      addresses: [{ address: '127.0.0.1', family: 4 }],
      ...(dest ? {} : {}),
    }) as never);

    // Ad-hoc S3 connection test
    const adHocS3 = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/backup-destinations/test',
      headers: adminHeaders,
      payload: {
        type: 's3',
        provider: 'r2',
        endpoint: 'https://s3.example.test',
        region: 'auto',
        bucket: 'ok-bucket',
        prefix: 'nightly',
        storageClass: 'STANDARD',
        accessKeyId: 'ADHOC-KEY-123',
        secretAccessKey: 'ADHOC-SECRET-456',
      },
    });
    expect(adHocS3.statusCode).toBe(200);
    expect(adHocS3.json()).toMatchObject({
      ok: true,
      latencyMs: expect.any(Number),
      message: expect.stringContaining('ok-bucket'),
    });

    // Save S3 profile and test saved profile without resending credentials
    const secretVal = 'SAVED-S3-SECRET-VALUE-999';
    const createdProfile = await app.inject({
      method: 'POST',
      url: '/api/v1/backup-storage',
      headers: adminHeaders,
      payload: {
        name: 'Primary R2',
        destination: {
          type: 's3',
          provider: 'r2',
          endpoint: 'https://s3.example.test',
          region: 'auto',
          bucket: 'ok-bucket',
          prefix: 'v1',
          storageClass: 'STANDARD',
          accessKeyId: 'SAVED-ACCESS-KEY-888',
          secretAccessKey: secretVal,
        },
      },
    });
    expect(createdProfile.statusCode).toBe(201);
    const profileId = createdProfile.json().profile.id as string;

    for (const url of [
      `/api/v1/settings/backup-destinations/${profileId}/test`,
      `/api/v1/backup-storage/${profileId}/test`,
    ]) {
      const savedTest = await app.inject({
        method: 'POST',
        url,
        headers: adminHeaders,
        payload: {},
      });
      expect(savedTest.statusCode).toBe(200);
      expect(savedTest.json()).toMatchObject({
        ok: true,
        latencyMs: expect.any(Number),
        message: expect.stringContaining('ok-bucket'),
      });
      expect(savedTest.payload).not.toContain(secretVal);
    }

    // Failing S3 bucket returns 502 and never leaks credentials
    const deniedSecret = 'DENIED-SECRET-KEY-SHOULD-REDACT';
    const deniedProfile = await app.inject({
      method: 'POST',
      url: '/api/v1/backup-storage',
      headers: adminHeaders,
      payload: {
        name: 'Denied Bucket',
        destination: {
          type: 's3',
          provider: 's3',
          endpoint: 'https://s3.example.test',
          region: 'us-east-1',
          bucket: 'denied-bucket',
          prefix: 'fail',
          storageClass: 'STANDARD',
          accessKeyId: 'DENIED-KEY',
          secretAccessKey: deniedSecret,
        },
      },
    });
    expect(deniedProfile.statusCode).toBe(201);
    const deniedId = deniedProfile.json().profile.id as string;
    const failedTest = await app.inject({
      method: 'POST',
      url: `/api/v1/settings/backup-destinations/${deniedId}/test`,
      headers: adminHeaders,
      payload: {},
    });
    expect(failedTest.statusCode).toBe(502);
    expect(failedTest.json().error.code).toBe('BACKUP_TEST_FAILED');
    expect(failedTest.payload).not.toContain(deniedSecret);
  });

  it('tracks profile usageCount across DB & volumes and resolves/propagates updated profiles', async () => {
    const { app, store, adminHeaders, dbService, volumeService } = await createTestAppFixture();

    vi.spyOn(s3Storage, 'validateBackupEndpoint').mockResolvedValue({
      endpoint: new URL('https://s3.example.test'),
      addresses: [{ address: '8.8.8.8', family: 4 }],
    });
    const uploadedDestinations: Array<{ prefix?: string; secretAccessKey?: string }> = [];
    vi.spyOn(s3Storage, 'uploadS3Backup').mockImplementation(async (dest) => {
      if (dest.type === 's3') {
        uploadedDestinations.push({ prefix: dest.prefix, secretAccessKey: dest.secretAccessKey });
      }
      return { size: 15, sha256: 'a'.repeat(64) } as never;
    });

    const profileRes = await app.inject({
      method: 'POST',
      url: '/api/v1/backup-storage',
      headers: adminHeaders,
      payload: {
        name: 'Shared S3 Vault',
        destination: {
          type: 's3',
          provider: 's3',
          endpoint: 'https://s3.example.test',
          region: 'us-east-1',
          bucket: 'shared-bucket',
          prefix: 'v1',
          storageClass: 'STANDARD',
          accessKeyId: 'SHARED-ACCESS-KEY',
          secretAccessKey: 'SHARED-SECRET-KEY-1',
        },
      },
    });
    expect(profileRes.statusCode).toBe(201);
    const profileId = profileRes.json().profile.id as string;

    // Link both database service and volume mount to this profile
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/services/${dbService.id}/backup-destination`,
          headers: adminHeaders,
          payload: { profileId },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/v1/services/${volumeService.id}/volume-backup-destination`,
          headers: adminHeaders,
          payload: { mountTarget: '/data', profileId },
        })
      ).statusCode,
    ).toBe(200);

    // GET /api/v1/backup-storage reports usageCount & usedByServices
    const listBefore = await app.inject({ url: '/api/v1/backup-storage', headers: adminHeaders });
    expect(listBefore.statusCode).toBe(200);
    const listedProfile = listBefore.json().profiles.find((p: { id: string }) => p.id === profileId);
    expect(listedProfile.usageCount).toBe(2);
    expect(listedProfile.usedByServices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'database', serviceId: dbService.id, serviceName: dbService.name }),
        expect.objectContaining({
          scope: 'volume',
          serviceId: volumeService.id,
          serviceName: volumeService.name,
          mountTarget: '/data',
        }),
      ]),
    );

    // Update global profile prefix from v1 -> v2 while omitting secrets (kept from vault)
    const updatedRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/backup-storage/${profileId}`,
      headers: adminHeaders,
      payload: {
        name: 'Shared S3 Vault',
        destination: {
          type: 's3',
          provider: 's3',
          endpoint: 'https://s3.example.test',
          region: 'us-east-1',
          bucket: 'shared-bucket',
          prefix: 'v2',
          storageClass: 'STANDARD',
        },
      },
    });
    expect(updatedRes.statusCode).toBe(200);
    expect(updatedRes.json().profile.destination.prefix).toBe('v2');
    expect(updatedRes.json().profile.destination.credentialsConfigured).toBe(true);

    // Linked volume_backup_settings row received propagated v2 destination_ref + preserved secret
    const volRow = store.db
      .prepare('SELECT destination_ref FROM volume_backup_settings WHERE service_id=? AND mount_target=?')
      .get(volumeService.id, '/data') as { destination_ref: string };
    const decodedVolDest = store.vault.getServiceSecret(volRow.destination_ref, volumeService.id, 'backup-storage');
    expect(decodedVolDest).toContain('"prefix":"v2"');
    expect(decodedVolDest).toContain('SHARED-SECRET-KEY-1');

    // Triggering database backup dynamically resolves updated profile (v2 + preserved secret)
    const triggered = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${dbService.id}/backups`,
      headers: { ...adminHeaders, 'idempotency-key': 'dynamic-profile-backup-1' },
      payload: { name: 'Dynamic resolution check' },
    });
    expect(triggered.statusCode).toBe(202);
    await vi.waitFor(async () => {
      const history = await app.inject({ url: `/api/v1/services/${dbService.id}/backups`, headers: adminHeaders });
      expect(history.json().backups[0].status).toBe('succeeded');
    });
    expect(uploadedDestinations).toContainEqual({
      prefix: 'v2',
      secretAccessKey: 'SHARED-SECRET-KEY-1',
    });
  });

  it('preserves sealed ephemeral DB admin credentials across GET reloads and clears on stop or expiry', async () => {
    let sessionState: {
      active: boolean;
      startedAt: string;
      expiresAt: string;
      ttlMinutes: number;
    } | null = null;

    const agentMock = vi.fn(async (path: string, body?: unknown) => {
      const serviceId = path.split('/')[2]!;
      if (path.endsWith('/database/admin-tool') && body === undefined) {
        if (!sessionState || !sessionState.active) return { active: false, serviceId };
        // Agent GET intentionally omits password; panel restores from sealed session store
        return {
          active: true,
          serviceId,
          tool: 'adminer',
          hostname: 'dbadmin-reload.localhost',
          url: 'https://dbadmin-reload.localhost/',
          username: 'servus-admin',
          startedAt: sessionState.startedAt,
          expiresAt: sessionState.expiresAt,
          ttlMinutes: sessionState.ttlMinutes,
        };
      }
      if (path.endsWith('/database/admin-tool') && body) {
        const input = body as { ttlMinutes: number };
        const startedAt = new Date().toISOString();
        const expiresAt = new Date(Date.now() + input.ttlMinutes * 60_000).toISOString();
        sessionState = { active: true, startedAt, expiresAt, ttlMinutes: input.ttlMinutes };
        return {
          active: true,
          serviceId,
          tool: 'adminer',
          hostname: 'dbadmin-reload.localhost',
          url: 'https://dbadmin-reload.localhost/',
          username: 'servus-admin',
          password: 'ephemeral-basic-auth-secret',
          startedAt,
          expiresAt,
          ttlMinutes: input.ttlMinutes,
        };
      }
      if (path.endsWith('/database/admin-tool/stop')) {
        sessionState = null;
        return { active: false, stopped: true, serviceId };
      }
      throw new Error(`Unexpected agent call: ${path}`);
    });

    const { app, adminHeaders, dbService } = await createTestAppFixture({
      agentRequest: agentMock as unknown as typeof agentRequest,
    });

    const started = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
      payload: { ttlMinutes: 15 },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      active: true,
      username: 'servus-admin',
      password: 'ephemeral-basic-auth-secret',
    });

    // Reloading status via GET must retain username and sealed password while session is active
    const reloaded = await app.inject({
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
    });
    expect(reloaded.statusCode).toBe(200);
    expect(reloaded.json()).toMatchObject({
      active: true,
      username: 'servus-admin',
      password: 'ephemeral-basic-auth-secret',
    });

    // Stopping clears sealed credentials even if an upstream still claims active
    const stopped = await app.inject({
      method: 'DELETE',
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
    });
    expect(stopped.statusCode).toBe(200);
    sessionState = {
      active: true,
      startedAt: '2026-12-06T10:00:00.000Z',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ttlMinutes: 15,
    };
    const afterStop = await app.inject({
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
    });
    expect(afterStop.statusCode).toBe(200);
    expect(afterStop.json().password).toBeUndefined();

    // Start again then simulate expiry -> GET returns active: false and drops credentials
    const restarted = await app.inject({
      method: 'POST',
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
      payload: { ttlMinutes: 15 },
    });
    expect(restarted.statusCode).toBe(200);
    sessionState!.expiresAt = new Date(Date.now() - 5_000).toISOString();
    const expired = await app.inject({
      url: `/api/v1/services/${dbService.id}/database/admin-tool`,
      headers: adminHeaders,
    });
    expect(expired.statusCode).toBe(200);
    expect(expired.json()).toMatchObject({ active: false, serviceId: dbService.id });
    expect(expired.json().password).toBeUndefined();
  });

  it('supports alert channel edit/lastTestResult and rule enabled toggle/edit/multi-channel delivery', async () => {
    process.env.PANEL_ALERT_ALLOW_HOSTS = 'hooks.example.test';
    const received: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let hookTwoStatus = 500;

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/hook-two')) {
        if (hookTwoStatus >= 400) {
          return new Response('upstream error', { status: hookTwoStatus });
        }
      }
      received.push({
        url: target,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      return new Response('accepted', { status: 202 });
    });

    const { app, store, admin, adminHeaders } = await createTestAppFixture({
      alertsFetch: mockFetch as unknown as typeof fetch,
    });

    // Create two webhook channels over HTTP API
    const ch1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts/channels',
      headers: adminHeaders,
      payload: {
        type: 'webhook',
        name: 'Primary Hook',
        url: 'https://hooks.example.test/hook-one',
        secret: 'webhook-signing-secret-1',
      },
    });
    expect(ch1Res.statusCode).toBe(201);
    const ch1Id = ch1Res.json().channel.id as string;

    const ch2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts/channels',
      headers: adminHeaders,
      payload: {
        type: 'webhook',
        name: 'Secondary Hook',
        url: 'https://hooks.example.test/hook-two',
      },
    });
    expect(ch2Res.statusCode).toBe(201);
    const ch2Id = ch2Res.json().channel.id as string;

    // PATCH channel updates name & url while preserving existing HMAC secret
    const patchedCh1 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/alerts/channels/${ch1Id}`,
      headers: adminHeaders,
      payload: { name: 'Renamed Hook', url: 'https://hooks.example.test/hook-one-v2' },
    });
    expect(patchedCh1.statusCode).toBe(200);
    expect(patchedCh1.json().channel).toMatchObject({
      id: ch1Id,
      name: 'Renamed Hook',
      hasSecret: true,
    });

    // Test channel 1 -> 202 stored in lastTestResult + signed with preserved secret
    const testOk = await app.inject({
      method: 'POST',
      url: `/api/v1/alerts/channels/${ch1Id}/test`,
      headers: adminHeaders,
      payload: {},
    });
    expect(testOk.statusCode).toBe(200);
    expect(testOk.json().lastTestResult).toMatchObject({
      ok: true,
      status: 'sent',
      httpStatus: 202,
      error: null,
      attempts: 1,
    });
    const lastSent = received.at(-1)!;
    expect(lastSent.url).toBe('https://hooks.example.test/hook-one-v2');
    expect(lastSent.headers['X-Servus-Signature-256']).toBe(
      `sha256=${createHmac('sha256', 'webhook-signing-secret-1').update(lastSent.body).digest('hex')}`,
    );

    // Test channel 2 while returning HTTP 500 -> persisted failed lastTestResult
    const manager = new AlertsManager({
      store,
      administrator: () => admin,
      fetch: mockFetch as unknown as typeof fetch,
      retryDelayMs: 1,
      startEvaluator: false,
    });
    cleanups.push(() => manager.close());

    const testFail = await manager.testChannel(ch2Id, admin.id);
    expect(testFail.lastTestResult).toMatchObject({
      ok: false,
      status: 'failed',
      httpStatus: 500,
      error: 'HTTP 500',
      attempts: 3,
    });

    const channelsList = await app.inject({ url: '/api/v1/alerts/channels', headers: adminHeaders });
    expect(channelsList.statusCode).toBe(200);
    const ch1Listed = channelsList.json().channels.find((c: { id: string }) => c.id === ch1Id);
    const ch2Listed = channelsList.json().channels.find((c: { id: string }) => c.id === ch2Id);
    expect(ch1Listed.lastTestResult).toMatchObject({ ok: true, httpStatus: 202 });
    expect(ch2Listed.lastTestResult).toMatchObject({ ok: false, httpStatus: 500, error: 'HTTP 500' });

    // Create rule with 1 channel, then edit threshold, multi-channel channelIds & enabled=false
    const createdRule = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts/rules',
      headers: adminHeaders,
      payload: {
        name: 'Host disk high',
        metric: 'host_disk_percent',
        serviceId: null,
        threshold: 90,
        cooldownMinutes: 15,
        maxPerHour: 10,
        channelIds: [ch1Id],
      },
    });
    expect(createdRule.statusCode).toBe(201);
    const ruleId = createdRule.json().rule.id as string;

    const mutedRule = await app.inject({
      method: 'PATCH',
      url: `/api/v1/alerts/rules/${ruleId}`,
      headers: adminHeaders,
      payload: {
        name: 'Host disk warning',
        enabled: false,
        threshold: 75,
        cooldownMinutes: 5,
        channelIds: [ch1Id, ch2Id],
      },
    });
    expect(mutedRule.statusCode).toBe(200);
    expect(mutedRule.json().rule).toMatchObject({
      id: ruleId,
      name: 'Host disk warning',
      enabled: false,
      threshold: 75,
      cooldownMinutes: 5,
      channelIds: [ch1Id, ch2Id],
    });

    // Evaluate while muted -> no delivery sent
    hookTwoStatus = 202;
    received.length = 0;
    await manager.evaluate({
      cpuPercent: 10,
      memoryUsedBytes: 100,
      memoryTotalBytes: 1000,
      diskUsedBytes: 850,
      diskTotalBytes: 1000,
      uptimeSeconds: 60,
      load1: 0.1,
    });
    expect(received).toHaveLength(0);

    // Re-enable via PATCH enabled=true -> dispatches to BOTH ch1 and ch2
    const unmuted = await app.inject({
      method: 'PATCH',
      url: `/api/v1/alerts/rules/${ruleId}`,
      headers: adminHeaders,
      payload: { enabled: true },
    });
    expect(unmuted.statusCode).toBe(200);
    expect(unmuted.json().rule.enabled).toBe(true);

    await manager.evaluate({
      cpuPercent: 10,
      memoryUsedBytes: 100,
      memoryTotalBytes: 1000,
      diskUsedBytes: 850,
      diskTotalBytes: 1000,
      uptimeSeconds: 60,
      load1: 0.1,
    });
    expect(received.map((item) => item.url)).toEqual([
      'https://hooks.example.test/hook-one-v2',
      'https://hooks.example.test/hook-two',
    ]);
  });

  it('persists API token expiresInDays options and tracks lastUsedAt across Bearer requests', async () => {
    const { app, project, adminHeaders } = await createTestAppFixture();

    const nowMs = Date.now();
    const shortRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/api-tokens',
      headers: adminHeaders,
      payload: { projectId: project.id, name: 'Short lived', scope: 'read', expiresInDays: 7 },
    });
    expect(shortRes.statusCode).toBe(201);
    const shortToken = shortRes.json() as {
      id: string;
      token: string;
      expiresAt: string;
      lastUsedAt: string | null;
    };
    expect(shortToken.lastUsedAt).toBeNull();
    const shortDays = (Date.parse(shortToken.expiresAt) - nowMs) / 86_400_000;
    expect(shortDays).toBeGreaterThan(6.9);
    expect(shortDays).toBeLessThan(7.1);

    const longRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/api-tokens',
      headers: adminHeaders,
      payload: { projectId: project.id, name: 'Long lived', scope: 'deploy', expiresInDays: 365 },
    });
    expect(longRes.statusCode).toBe(201);
    const longToken = longRes.json() as {
      id: string;
      token: string;
      expiresAt: string;
      lastUsedAt: string | null;
    };
    expect(longToken.lastUsedAt).toBeNull();
    const longDays = (Date.parse(longToken.expiresAt) - nowMs) / 86_400_000;
    expect(longDays).toBeGreaterThan(364.9);
    expect(longDays).toBeLessThan(365.1);

    // Use short token once -> updates lastUsedAt in GET listing while keeping long token untouched
    const bearerRes = await app.inject({
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${shortToken.token}` },
    });
    expect(bearerRes.statusCode).toBe(200);

    const listRes = await app.inject({ url: '/api/v1/auth/api-tokens', headers: adminHeaders });
    expect(listRes.statusCode).toBe(200);
    const tokens = listRes.json().tokens as Array<{ id: string; lastUsedAt: string | null }>;
    const shortListed = tokens.find((t) => t.id === shortToken.id)!;
    const longListed = tokens.find((t) => t.id === longToken.id)!;
    expect(typeof shortListed.lastUsedAt).toBe('string');
    expect(Number.isNaN(Date.parse(shortListed.lastUsedAt!))).toBe(false);
    expect(longListed.lastUsedAt).toBeNull();
  });
});
