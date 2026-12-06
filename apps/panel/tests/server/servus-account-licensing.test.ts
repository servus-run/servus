import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generateLocalIdentityKeys,
  openE2eEnvelope,
  publicKeysFromIdentity,
  sealE2eEnvelope,
  signLicenseLease,
  type PeerPublicKeys,
} from '../../src/shared/pq-e2e.js';
import type { EffectiveLicenseState, LicenseFeature, LicenseTier } from '../../src/shared/licensing.js';
import { DEFAULT_BRANDING } from '../../src/shared/platform-settings.js';
import { createApp } from '../../src/server/app.js';
import type { EntitlementChecker } from '../../src/server/servus-account.js';
import { Store } from '../../src/server/store.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function featuresForTier(tier: LicenseTier): LicenseFeature[] {
  const base: LicenseFeature[] = [
    'unlimited_projects',
    'host_domains',
    'remote_backups',
    'alerts',
    'cve_scanner',
    'db_migration_wizard',
    'db_admin_tools',
    'project_transfer',
    'cron_scripts',
    'remote_mcp_deploy',
    'multi_user_rbac',
  ];
  if (tier === 'pro') return [...base, 'branding_basic'];
  if (tier === 'business') return [...base, 'branding_basic', 'white_label'];
  return base;
}

function createMockServusApi() {
  const apiKeys = generateLocalIdentityKeys('mock-api-pq-v1');
  const apiOrigin = 'http://127.0.0.1:49999';
  const appOrigin = 'https://app.servus.run';
  let currentTier: LicenseTier = 'free';
  let ownerEmail = 'owner@example.test';
  let ownerUserId = 'usr_owner_1';
  let activeActor = { id: 'usr_owner_1', email: 'owner@example.test' };
  let failRefresh = false;
  let refreshCalls = 0;
  const registerCalls: string[] = [];
  const flows = new Map<
    string,
    {
      flowId: string;
      mode: 'setup' | 'login';
      machineId: string;
      codeChallenge: string;
      panelKeys: PeerPublicKeys;
      approved: boolean;
      actor: { id: string; email: string } | null;
    }
  >();

  const buildLease = (machineId: string) => {
    const now = Date.now();
    return signLicenseLease(
      {
        v: 1,
        leaseId: randomUUID(),
        machineId,
        ownerUserId,
        ownerEmail,
        tier: currentTier,
        status: currentTier === 'free' ? 'free' : 'active',
        features: featuresForTier(currentTier),
        limits: { maxProjects: null, maxUsers: null },
        issuedAt: new Date(now).toISOString(),
        refreshAfter: new Date(now + 86_400_000).toISOString(),
        leaseExpiresAt: new Date(now + 14 * 86_400_000).toISOString(),
        graceUntil: null,
        subscriptionExpiresAt: null,
      },
      apiKeys.sign,
    );
  };

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/hosts/register') {
      registerCalls.push(url.pathname);
      return Response.json({ error: 'ACCOUNT_LINK_REQUIRED' }, { status: 403 });
    }
    if (url.pathname === '/api/crypto/public-keys') {
      return Response.json({
        issuer: 'servus-api',
        appOrigin,
        ...publicKeysFromIdentity(apiKeys),
      });
    }
    if (url.pathname === '/api/connect/start') {
      const opened = openE2eEnvelope<{
        machineId: string;
        mode: 'setup' | 'login';
        codeChallenge: string;
        returnOrigin: string;
      }>({
        envelope: JSON.parse(String(init?.body ?? '{}')),
        expectedEndpoint: '/api/connect/start',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        allowEmbeddedSenderKeys: true,
      });
      const panelKeys = opened.embeddedSenderKeys!;
      const flowId = randomBytes(32).toString('base64url');
      flows.set(flowId, {
        flowId,
        mode: opened.payload.mode,
        machineId: opened.payload.machineId,
        codeChallenge: opened.payload.codeChallenge,
        panelKeys,
        approved: false,
        actor: null,
      });
      const resEnv = sealE2eEnvelope({
        endpoint: '/api/connect/start',
        dir: 'res',
        senderId: 'servus-api',
        recipientId: opened.senderId,
        payload: {
          flowId,
          userCode: 'ABCD-2345',
          authorizeUrl: `${appOrigin}/connect/${flowId}`,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
        senderSignKeys: apiKeys.sign,
        recipientKemPub: panelKeys.kem,
      });
      return Response.json(resEnv, { status: 201 });
    }
    if (url.pathname === '/api/connect/exchange') {
      const headers = new Headers(init?.headers);
      const headerFlowId = headers.get('x-servus-flow-id') ?? '';
      const flow = flows.get(headerFlowId);
      if (!flow) return Response.json({ error: 'INVALID_FLOW' }, { status: 400 });
      const opened = openE2eEnvelope<{ flowId: string; verifier: string }>({
        envelope: JSON.parse(String(init?.body ?? '{}')),
        expectedEndpoint: '/api/connect/exchange',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        senderSignPub: flow.panelKeys.sign,
      });
      const challenge = createHash('sha256').update(opened.payload.verifier).digest('base64url');
      if (challenge !== flow.codeChallenge) {
        return Response.json({ error: 'INVALID_FLOW' }, { status: 400 });
      }
      if (!flow.approved) {
        const pendingEnv = sealE2eEnvelope({
          endpoint: '/api/connect/exchange',
          dir: 'res',
          senderId: 'servus-api',
          recipientId: flow.machineId,
          payload: { status: 'pending' },
          senderSignKeys: apiKeys.sign,
          recipientKemPub: flow.panelKeys.kem,
        });
        return Response.json(pendingEnv, { status: 202 });
      }
      const actor = flow.actor ?? activeActor;
      const body =
        flow.mode === 'setup'
          ? {
              status: 'approved',
              mode: 'setup',
              user: actor,
              hostToken: randomBytes(32).toString('base64url'),
              hostname: 'ab12cd.host.servus.run',
              dnsStatus: 'ready',
              serverName: 'eu-vps-1',
              lease: buildLease(flow.machineId),
            }
          : {
              status: 'approved',
              mode: 'login',
              user: actor,
              hostname: 'ab12cd.host.servus.run',
              serverName: 'eu-vps-1',
              lease: buildLease(flow.machineId),
            };
      const doneEnv = sealE2eEnvelope({
        endpoint: '/api/connect/exchange',
        dir: 'res',
        senderId: 'servus-api',
        recipientId: flow.machineId,
        payload: body,
        senderSignKeys: apiKeys.sign,
        recipientKemPub: flow.panelKeys.kem,
      });
      return Response.json(doneEnv, { status: 200 });
    }
    if (url.pathname === '/api/licenses/refresh') {
      refreshCalls += 1;
      if (failRefresh) {
        return Response.json({ error: 'UPSTREAM_UNAVAILABLE' }, { status: 503 });
      }
      const raw = JSON.parse(String(init?.body ?? '{}')) as { header?: { senderId?: string } };
      const machineId = raw.header?.senderId ?? '';
      const flow = [...flows.values()].find((f) => f.machineId === machineId);
      if (!flow) return Response.json({ error: 'INVALID_HOST_CREDENTIALS' }, { status: 403 });
      const opened = openE2eEnvelope<{ machineId: string; token: string }>({
        envelope: raw,
        expectedEndpoint: '/api/licenses/refresh',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        senderSignPub: flow.panelKeys.sign,
      });
      const lease = buildLease(opened.payload.machineId);
      const resEnv = sealE2eEnvelope({
        endpoint: '/api/licenses/refresh',
        dir: 'res',
        senderId: 'servus-api',
        recipientId: opened.payload.machineId,
        payload: {
          lease,
          hostname: 'ab12cd.host.servus.run',
          serverName: 'eu-vps-1',
          tier: currentTier,
          dnsStatus: 'ready',
        },
        senderSignKeys: apiKeys.sign,
        recipientKemPub: flow.panelKeys.kem,
      });
      return Response.json(resEnv, { status: 200 });
    }
    return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
  }) as typeof fetch;

  return {
    apiOrigin,
    appOrigin,
    mockFetch,
    registerCalls,
    getRefreshCalls: () => refreshCalls,
    setRefreshError(flag: boolean) {
      failRefresh = flag;
    },
    approveFlow(flowId: string, actor?: { id: string; email: string }) {
      const flow = flows.get(flowId);
      if (!flow) throw new Error(`Unknown flowId ${flowId}`);
      flow.approved = true;
      flow.actor = actor ?? activeActor;
    },
    setTier(tier: LicenseTier) {
      currentTier = tier;
    },
    setOwner(user: { id: string; email: string }) {
      ownerUserId = user.id;
      ownerEmail = user.email;
      activeActor = user;
    },
  };
}

describe('Servus account authentication, PQ licensing, branding tiers, and root break-glass CLI', () => {
  it('blocks anonymous local setup/host allocation, enforces PQ E2E account setup & login, and supports root break-glass CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-servus-acc-'));
    const store = new Store(dir);
    const mockApi = createMockServusApi();
    const breakGlassScript = resolve(import.meta.dirname, '../../../../scripts/break-glass-login.mjs');

    const app = await createApp({
      dataDir: dir,
      store,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      servusAccount: {
        apiOrigin: mockApi.apiOrigin,
        appOrigin: mockApi.appOrigin,
        allowHttpApi: true,
        fetch: mockApi.mockFetch,
      },
      hostDomains: {
        apiOrigin: mockApi.apiOrigin,
        automatic: true,
        fetch: mockApi.mockFetch,
      },
    });
    cleanups.push(async () => {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // 1. Setup gate & anonymous subdomain prevention
    const setupCheck = await app.inject({ url: '/api/v1/setup' });
    expect(setupCheck.statusCode).toBe(200);
    expect(setupCheck.json()).toEqual({
      required: true,
      mode: 'servus-account',
      appOrigin: mockApi.appOrigin,
      breakGlassAvailable: false,
    });

    const localSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      headers: { origin: 'https://panel.example.test' },
      payload: { email: 'admin@example.test', password: 'local-password-1234' },
    });
    expect(localSetup.statusCode).toBe(403);
    expect(localSetup.json().error.code).toBe('SERVUS_ACCOUNT_REQUIRED');

    const localLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://panel.example.test' },
      payload: { email: 'admin@example.test', password: 'local-password-1234' },
    });
    expect(localLogin.statusCode).toBe(403);
    expect(localLogin.json().error.code).toBe('SERVUS_ACCOUNT_REQUIRED');
    expect(mockApi.registerCalls).toEqual([]);

    // Pre-setup break-glass CLI refuses to run
    const preSetupCli = spawnSync(process.execPath, [breakGlassScript, '--data-dir', dir, '--allow-non-root'], {
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8',
    });
    expect(preSetupCli.status).not.toBe(0);

    // 2. Antigravity external setup handshake over PQ E2E channel
    const startSetup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    expect(startSetup.statusCode).toBe(200);
    const setupFlow = startSetup.json() as { flowId: string; userCode: string; authorizeUrl: string };
    expect(setupFlow.userCode).toBe('ABCD-2345');
    expect(setupFlow.authorizeUrl).toBe(`${mockApi.appOrigin}/connect/${setupFlow.flowId}`);

    const pendingStatus = await app.inject({ url: `/api/v1/auth/servus/status/${setupFlow.flowId}` });
    expect(pendingStatus.statusCode).toBe(200);
    expect(pendingStatus.json()).toEqual({ status: 'pending' });

    mockApi.approveFlow(setupFlow.flowId);
    const approvedStatus = await app.inject({ url: `/api/v1/auth/servus/status/${setupFlow.flowId}` });
    expect(approvedStatus.statusCode).toBe(200);
    const approvedBody = approvedStatus.json();
    expect(approvedBody.status).toBe('approved');
    expect(approvedBody.user.email).toBe('owner@example.test');
    expect(approvedBody.user.role).toBe('admin');

    // No local password hash or local credentials created
    expect(store.db.prepare('SELECT 1 FROM local_credentials WHERE user_id=?').get(approvedBody.user.id)).toBeUndefined();
    expect(store.vault.hostConnection()?.hostname).toBe('ab12cd.host.servus.run');
    expect(mockApi.registerCalls).toEqual([]);

    const ownerCookie = `panel_session=${approvedStatus.cookies[0]!.value}`;
    const ownerHeaders = {
      origin: 'https://panel.example.test',
      cookie: ownerCookie,
      'x-csrf-token': approvedBody.csrfToken as string,
    };

    // Setup status now reports linked & break-glass available
    expect((await app.inject({ url: '/api/v1/setup' })).json()).toMatchObject({
      required: false,
      mode: 'servus-account',
      breakGlassAvailable: true,
    });

    // Logout owner and verify subsequent login permissions
    await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: ownerHeaders });

    // Unauthorized third-party Servus user is rejected
    const rogueStart = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    const rogueFlowId = rogueStart.json().flowId as string;
    mockApi.approveFlow(rogueFlowId, { id: 'usr_stranger', email: 'stranger@evil.test' });
    const rogueComplete = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      headers: { origin: 'https://panel.example.test' },
      payload: { flowId: rogueFlowId },
    });
    expect(rogueComplete.statusCode).toBe(403);
    expect(rogueComplete.json().error.code).toBe('ACCOUNT_NOT_AUTHORIZED');

    // Invited panel member succeeds via Servus login
    store.createUser('member@example.test', 'unused-external');
    const memberStart = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    const memberFlowId = memberStart.json().flowId as string;
    mockApi.approveFlow(memberFlowId, { id: 'usr_member_srv', email: 'member@example.test' });
    const memberComplete = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      headers: { origin: 'https://panel.example.test' },
      payload: { flowId: memberFlowId },
    });
    expect(memberComplete.statusCode).toBe(200);
    expect(memberComplete.json().user.email).toBe('member@example.test');
    expect(memberComplete.json().user.role).toBe('member');

    // 3. Real SSH root break-glass CLI login & single-use enforcement
    const cliOutput = execFileSync(process.execPath, [breakGlassScript, '--data-dir', dir, '--allow-non-root'], {
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8',
    });
    const tokenLine = cliOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('sbg_'));
    expect(tokenLine).toBeTruthy();

    const badBg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/break-glass',
      headers: { origin: 'https://panel.example.test' },
      payload: { token: 'sbg_invalid_recovery_token_123456' },
    });
    expect(badBg.statusCode).toBe(401);

    const bgLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/break-glass',
      headers: { origin: 'https://panel.example.test' },
      payload: { token: tokenLine },
    });
    expect(bgLogin.statusCode).toBe(200);
    expect(bgLogin.json().user.email).toBe('owner@example.test');
    expect(bgLogin.json().user.role).toBe('admin');

    // Replay of single-use token must fail
    const bgReplay = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/break-glass',
      headers: { origin: 'https://panel.example.test' },
      payload: { token: tokenLine },
    });
    expect(bgReplay.statusCode).toBe(401);
  });

  it('enforces Free, Pro, and Business branding tiers non-destructively across lease refreshes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-servus-tiers-'));
    const store = new Store(dir);
    const mockApi = createMockServusApi();
    const app = await createApp({
      dataDir: dir,
      store,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      servusAccount: {
        apiOrigin: mockApi.apiOrigin,
        appOrigin: mockApi.appOrigin,
        allowHttpApi: true,
        fetch: mockApi.mockFetch,
      },
    });
    cleanups.push(async () => {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const start = await app.inject({ method: 'POST', url: '/api/v1/auth/servus/start', headers: { origin: 'https://panel.example.test' }, payload: {} });
    const flowId = start.json().flowId as string;
    mockApi.approveFlow(flowId);
    const done = await app.inject({ method: 'POST', url: '/api/v1/auth/servus/complete', headers: { origin: 'https://panel.example.test' }, payload: { flowId } });
    const headers = {
      origin: 'https://panel.example.test',
      cookie: `panel_session=${done.cookies[0]!.value}`,
      'x-csrf-token': done.json().csrfToken as string,
    };

    const { updatedAt: _unused, ...baseBranding } = DEFAULT_BRANDING;

    // Free tier: locale editable; branding_basic and white_label blocked with 402 LICENSE_REQUIRED
    const localeRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/branding',
      headers,
      payload: { ...baseBranding, defaultLocale: 'pl' },
    });
    expect(localeRes.statusCode).toBe(200);
    expect(localeRes.json().defaultLocale).toBe('pl');

    const freeNameRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/branding',
      headers,
      payload: { ...baseBranding, brandName: 'Agency Cloud' },
    });
    expect(freeNameRes.statusCode).toBe(402);
    expect(freeNameRes.json().error.code).toBe('LICENSE_REQUIRED');
    expect(freeNameRes.json().error.feature).toBe('branding_basic');

    const freeLogoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/branding/logo',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: PNG_1X1,
    });
    expect(freeLogoRes.statusCode).toBe(402);
    expect(freeLogoRes.json().error.feature).toBe('white_label');

    // Upgrade to Pro: name + accent unlocked, logo still locked
    mockApi.setTier('pro');
    const proRefresh = await app.inject({ method: 'POST', url: '/api/v1/license/refresh', headers, payload: {} });
    expect(proRefresh.statusCode).toBe(200);
    expect(proRefresh.json().tier).toBe('pro');

    const proSave = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/branding',
      headers,
      payload: { ...baseBranding, brandName: 'Studio Panel', accentColor: '#1d4ed8', defaultLocale: 'pl' },
    });
    expect(proSave.statusCode).toBe(200);
    expect(proSave.json().brandName).toBe('Studio Panel');
    expect(proSave.json().accentColor).toBe('#1d4ed8');

    const proLogoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/branding/logo',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: PNG_1X1,
    });
    expect(proLogoRes.statusCode).toBe(402);
    expect(proLogoRes.json().error.feature).toBe('white_label');

    // Upgrade to Business: logo upload + custom maintenance text unlocked
    mockApi.setTier('business');
    await app.inject({ method: 'POST', url: '/api/v1/license/refresh', headers, payload: {} });
    const bizLogoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/settings/branding/logo',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: PNG_1X1,
    });
    expect(bizLogoRes.statusCode).toBe(200);
    expect(bizLogoRes.json().logoUrl).toMatch(/^\/api\/v1\/platform\/logo/);
    expect((await app.inject({ url: '/api/v1/platform/logo' })).statusCode).toBe(200);

    // Non-destructive downgrade to Free: defaults masked on public reads without deleting stored logo/name
    mockApi.setTier('free');
    await app.inject({ method: 'POST', url: '/api/v1/license/refresh', headers, payload: {} });
    const maskedBranding = (await app.inject({ url: '/api/v1/platform/branding' })).json();
    expect(maskedBranding.brandName).toBe('Servus');
    expect(maskedBranding.logoUrl).toBeNull();
    expect(maskedBranding.defaultLocale).toBe('pl');
    expect((await app.inject({ url: '/api/v1/platform/logo' })).statusCode).toBe(404);

    // Re-upgrade restores stored branding intact
    mockApi.setTier('business');
    await app.inject({ method: 'POST', url: '/api/v1/license/refresh', headers, payload: {} });
    const restored = (await app.inject({ url: '/api/v1/platform/branding' })).json();
    expect(restored.brandName).toBe('Studio Panel');
    expect(restored.logoUrl).toMatch(/^\/api\/v1\/platform\/logo/);
  });

  it('supports central entitlement limits while preserving exports and existing workloads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-servus-ent-'));
    const store = new Store(dir);
    const customState: EffectiveLicenseState = {
      enforced: true,
      linked: true,
      tier: 'free',
      status: 'free',
      features: ['host_domains'],
      limits: { maxProjects: 1, maxUsers: 1 },
      ownerEmail: 'owner@example.test',
      machineId: randomUUID(),
      hostname: 'ab12cd.host.servus.run',
      serverName: 'vps',
      pqVerified: true,
      e2eActive: true,
      issuedAt: null,
      refreshAfter: null,
      leaseExpiresAt: null,
      graceUntil: null,
      subscriptionExpiresAt: null,
      appOrigin: 'https://app.servus.run',
      upgradeUrl: 'https://app.servus.run/billing',
      lastRefreshedAt: null,
      lastRefreshError: null,
    };

    const { AppError } = await import('../../src/server/errors.js');
    const customChecker: EntitlementChecker = {
      state: () => customState,
      hasFeature: (feature) => customState.features.includes(feature),
      requireFeature: (feature) => {
        if (!customState.features.includes(feature)) {
          throw new AppError('LICENSE_REQUIRED', `Feature ${feature} disabled`, 402, { feature });
        }
      },
      checkProjectQuota: (count) => {
        if (customState.limits.maxProjects !== null && count >= customState.limits.maxProjects) {
          throw new AppError('LICENSE_REQUIRED', 'Project quota exceeded', 402, { feature: 'unlimited_projects' });
        }
      },
      checkUserQuota: () => {},
    };

    const app = await createApp({
      dataDir: dir,
      store,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      entitlements: customChecker,
    });
    cleanups.push(async () => {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      headers: { origin: 'https://panel.example.test' },
      payload: { email: 'admin@example.test', password: 'local-password-1234' },
    });
    const headers = {
      origin: 'https://panel.example.test',
      cookie: `panel_session=${setup.cookies[0]!.value}`,
      'x-csrf-token': setup.json().csrfToken as string,
    };

    // Project #1 allowed; Project #2 blocked by maxProjects = 1
    const p1 = await app.inject({ method: 'POST', url: '/api/v1/projects', headers, payload: { name: 'alpha' } });
    expect(p1.statusCode).toBe(201);
    const p2 = await app.inject({ method: 'POST', url: '/api/v1/projects', headers, payload: { name: 'beta' } });
    expect(p2.statusCode).toBe(402);
    expect(p2.json().error.code).toBe('LICENSE_REQUIRED');

    // Gated mutations return 402 while project export stays accessible (lock-in protection)
    const alertRes = await app.inject({
      method: 'POST',
      url: '/api/v1/alerts/channels',
      headers,
      payload: { name: 'ops', kind: 'webhook', url: 'https://hooks.example.test/1' },
    });
    expect(alertRes.statusCode).toBe(402);

    const importRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/import',
      headers,
      payload: {},
    });
    expect(importRes.statusCode).toBe(402);

    const exportRes = await app.inject({
      url: `/api/v1/projects/${p1.json().id}/export`,
      headers,
    });
    expect(exportRes.statusCode).toBe(200);
  });

  it('rejects pre-existing sessions and API tokens until an upgraded unlinked instance completes Servus account linking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-servus-upgrade-'));
    const mockApi = createMockServusApi();
    const legacyStore = new Store(dir);
    legacyStore.vault.setHostConnection({
      kind: 'servus-host-v1',
      machineId: randomUUID(),
      token: randomBytes(32).toString('base64url'),
      apiOrigin: mockApi.apiOrigin,
      hostname: '54b3d6.host.servus.run',
      enabled: true,
      ready: true,
    });

    const legacyApp = await createApp({
      dataDir: dir,
      store: legacyStore,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
    });

    const legacySetup = await legacyApp.inject({
      method: 'POST',
      url: '/api/v1/setup',
      headers: { origin: 'https://panel.example.test' },
      payload: { email: 'test-admin@servus.local', password: 'local-password-1234' },
    });
    expect(legacySetup.statusCode).toBe(200);
    const legacyCookie = legacySetup.cookies[0]!.value;
    const legacyCsrf = legacySetup.json().csrfToken as string;
    const adminId = legacySetup.json().user.id as string;
    const legacyHeaders = {
      origin: 'https://panel.example.test',
      cookie: `panel_session=${legacyCookie}`,
      'x-csrf-token': legacyCsrf,
    };

    const legacyProj = await legacyApp.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: legacyHeaders,
      payload: { name: 'legacy-proj' },
    });
    expect(legacyProj.statusCode).toBe(201);

    const tokenRes = await legacyApp.inject({
      method: 'POST',
      url: '/api/v1/auth/api-tokens',
      headers: legacyHeaders,
      payload: { projectId: legacyProj.json().id as string, name: 'mcp-read', scope: 'read' },
    });
    expect(tokenRes.statusCode).toBe(201);
    const apiToken = tokenRes.json().token as string;

    await legacyApp.close();
    legacyStore.close();

    const store = new Store(dir);
    const app = await createApp({
      dataDir: dir,
      store,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      servusAccount: {
        apiOrigin: mockApi.apiOrigin,
        appOrigin: mockApi.appOrigin,
        allowHttpApi: true,
        fetch: mockApi.mockFetch,
      },
      hostDomains: {
        apiOrigin: mockApi.apiOrigin,
        automatic: true,
        fetch: mockApi.mockFetch,
      },
    });
    cleanups.push(async () => {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // Upgrading an unlinked VPS does not trigger background host sync despite legacy hostConnection
    expect(mockApi.registerCalls).toEqual([]);

    const setupGate = await app.inject({ url: '/api/v1/setup' });
    expect(setupGate.statusCode).toBe(200);
    expect(setupGate.json()).toEqual({
      required: true,
      mode: 'servus-account',
      appOrigin: mockApi.appOrigin,
      breakGlassAvailable: false,
    });

    // Pre-existing cookie and API token cannot access panel routes or remote MCP while unlinked
    for (const req of [
      { url: '/api/v1/projects', headers: { cookie: `panel_session=${legacyCookie}` } },
      { url: '/api/v1/license', headers: { cookie: `panel_session=${legacyCookie}` } },
      { url: '/api/v1/projects', headers: { authorization: `Bearer ${apiToken}` } },
    ]) {
      const blocked = await app.inject(req);
      expect(blocked.statusCode).toBe(401);
      expect(blocked.json().error.code).toBe('ACCOUNT_LINK_REQUIRED');
    }

    const blockedMcp = await app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${apiToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(blockedMcp.statusCode).toBe(401);
    expect(blockedMcp.json().error.code).toBe('ACCOUNT_LINK_REQUIRED');

    // /auth/session rejects and clears the stale panel_session cookie
    const blockedSession = await app.inject({
      url: '/api/v1/auth/session',
      headers: { cookie: `panel_session=${legacyCookie}` },
    });
    expect(blockedSession.statusCode).toBe(401);
    expect(blockedSession.json().error.code).toBe('ACCOUNT_LINK_REQUIRED');
    expect(blockedSession.cookies.find((c) => c.name === 'panel_session')?.value).toBe('');
    expect(store.getSession(legacyCookie)).toBeNull();

    // Claim the upgraded instance via Servus account linking
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    const { flowId } = start.json() as { flowId: string };
    mockApi.approveFlow(flowId);

    const approved = await app.inject({ url: `/api/v1/auth/servus/status/${flowId}` });
    expect(approved.statusCode).toBe(200);
    const approvedBody = approved.json();
    expect(approvedBody.status).toBe('approved');
    expect(approvedBody.user.id).toBe(adminId);
    expect(approvedBody.user.email).toBe('owner@example.test');
    expect(
      (store.db.prepare('SELECT email FROM users WHERE id = ?').get(adminId) as { email: string }).email,
    ).toBe('owner@example.test');

    const newCookie = approved.cookies[0]!.value;
    expect((await app.inject({ url: '/api/v1/setup' })).json()).toMatchObject({
      required: false,
      mode: 'servus-account',
      breakGlassAvailable: true,
    });
    expect(
      (await app.inject({ url: '/api/v1/auth/session', headers: { cookie: `panel_session=${newCookie}` } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: '/api/v1/projects', headers: { cookie: `panel_session=${newCookie}` } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: '/api/v1/projects', headers: { authorization: `Bearer ${apiToken}` } })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/mcp',
          headers: {
            authorization: `Bearer ${apiToken}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('refreshes stale licenses on GET /api/v1/license, honors cooldown, and fails open offline', async () => {
    const mockApi = createMockServusApi();

    // 1. Cooldown = 0: GET /api/v1/license picks up tier changes immediately without manual POST /refresh
    const dirZero = mkdtempSync(join(tmpdir(), 'panel-servus-instant-'));
    const storeZero = new Store(dirZero);
    const appZero = await createApp({
      dataDir: dirZero,
      store: storeZero,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      servusAccount: {
        apiOrigin: mockApi.apiOrigin,
        appOrigin: mockApi.appOrigin,
        allowHttpApi: true,
        fetch: mockApi.mockFetch,
        onDemandRefreshCooldownMs: 0,
      },
    });
    cleanups.push(async () => {
      await appZero.close();
      storeZero.close();
      rmSync(dirZero, { recursive: true, force: true });
    });

    const startZero = await appZero.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    const flowZero = startZero.json().flowId as string;
    mockApi.approveFlow(flowZero);
    const doneZero = await appZero.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      headers: { origin: 'https://panel.example.test' },
      payload: { flowId: flowZero },
    });
    const cookieZero = `panel_session=${doneZero.cookies[0]!.value}`;
    expect((await appZero.inject({ url: '/api/v1/license', headers: { cookie: cookieZero } })).json().tier).toBe('free');

    mockApi.setTier('pro');
    const instantRes = await appZero.inject({ url: '/api/v1/license', headers: { cookie: cookieZero } });
    expect(instantRes.statusCode).toBe(200);
    expect(instantRes.json().tier).toBe('pro');
    expect(instantRes.json().pqVerified).toBe(true);
    expect(mockApi.getRefreshCalls()).toBe(2);

    // 2. Transient upstream failure returns cached Pro lease cleanly (fail-open HTTP 200)
    mockApi.setRefreshError(true);
    const offlineRes = await appZero.inject({ url: '/api/v1/license', headers: { cookie: cookieZero } });
    expect(offlineRes.statusCode).toBe(200);
    expect(offlineRes.json().tier).toBe('pro');
    expect(offlineRes.json().lastRefreshError).toContain('UPSTREAM_UNAVAILABLE');

    // 3. Default 5s cooldown prevents redundant upstream refreshes on consecutive GET /api/v1/license reads
    mockApi.setRefreshError(false);
    mockApi.setTier('free');
    const beforeCooldownCalls = mockApi.getRefreshCalls();
    const dirCooldown = mkdtempSync(join(tmpdir(), 'panel-servus-cooldown-'));
    const storeCooldown = new Store(dirCooldown);
    const appCooldown = await createApp({
      dataDir: dirCooldown,
      store: storeCooldown,
      allowedOrigins: ['https://panel.example.test'],
      secureCookies: true,
      servusAccount: {
        apiOrigin: mockApi.apiOrigin,
        appOrigin: mockApi.appOrigin,
        allowHttpApi: true,
        fetch: mockApi.mockFetch,
        onDemandRefreshCooldownMs: 5_000,
      },
    });
    cleanups.push(async () => {
      await appCooldown.close();
      storeCooldown.close();
      rmSync(dirCooldown, { recursive: true, force: true });
    });

    const startCd = await appCooldown.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    const flowCd = startCd.json().flowId as string;
    mockApi.approveFlow(flowCd);
    const doneCd = await appCooldown.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      headers: { origin: 'https://panel.example.test' },
      payload: { flowId: flowCd },
    });
    const cookieCd = `panel_session=${doneCd.cookies[0]!.value}`;

    // Within 5s of setup exchange, tier change is skipped until cooldown elapses
    mockApi.setTier('business');
    const cachedRes = await appCooldown.inject({ url: '/api/v1/license', headers: { cookie: cookieCd } });
    expect(cachedRes.statusCode).toBe(200);
    expect(cachedRes.json().tier).toBe('free');
    expect(mockApi.getRefreshCalls()).toBe(beforeCooldownCalls);
  });
});

describe('Wave 1 hardening: idempotent exchange, HOST_REVOKED, server billing URL, and break-glass resolution', () => {
  const wave1Cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of wave1Cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('dedupes concurrent pollOrCompleteFlow calls, resets paid lease on HOST_REVOKED with owner-only reconnect, preserves ?server= in upgradeUrl, and resolves break-glass data dirs', async () => {
    const { execFileSync } = await import('node:child_process');
    const { randomUUID } = await import('node:crypto');
    const { existsSync, mkdirSync, mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { dirname, join, resolve } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { createApp } = await import('../../src/server/app.js');
    const { Store } = await import('../../src/server/store.js');
    const { ALL_LICENSE_FEATURES } = await import('../../src/shared/licensing.js');
    const {
      E2E_CONTENT_TYPE,
      generateLocalIdentityKeys,
      openE2eEnvelope,
      publicKeysFromIdentity,
      ReplayGuard,
      sealE2eEnvelope,
      signLicenseLease,
    } = await import('../../src/shared/pq-e2e.js');

    const apiIdentity = generateLocalIdentityKeys();
    const apiPub = publicKeysFromIdentity(apiIdentity);
    const replayGuard = new ReplayGuard(300_000, 10_000);
    const approvedUser = { id: 'usr_owner_1', email: 'owner@example.test', name: 'Owner' };
    let nextExchangeUser = approvedUser;
    let exchangeCount = 0;
    let revokeHost = false;
    let machinePub: ReturnType<typeof publicKeysFromIdentity> | undefined;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/crypto/public-keys')) {
        return new Response(JSON.stringify(apiPub), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const endpoint = new URL(url).pathname;
      const reqEnv = JSON.parse(String(init?.body ?? '{}'));
      const opened = openE2eEnvelope<Record<string, unknown>>({
        envelope: reqEnv,
        expectedEndpoint: endpoint,
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiIdentity.kem,
        senderSignPub: machinePub?.sign,
        allowEmbeddedSenderKeys: true,
        replayGuard,
      });
      if (opened.embeddedSenderKeys) machinePub = opened.embeddedSenderKeys;
      const machineId = opened.senderId;

      if (revokeHost && endpoint === '/api/licenses/refresh') {
        return new Response(
          JSON.stringify({ error: 'HOST_REVOKED', message: 'Host disconnected in Servus Portal.' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }

      let resPayload: unknown;
      if (endpoint === '/api/connect/start') {
        resPayload = {
          flowId: `flow_${randomUUID()}`,
          userCode: 'ABCD-EFGH',
          authorizeUrl: 'https://app.servus.run/connect/test',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        };
      } else if (endpoint === '/api/connect/exchange') {
        exchangeCount++;
        const now = Date.now();
        const lease = signLicenseLease(
          {
            v: 1,
            leaseId: randomUUID(),
            machineId,
            ownerUserId: nextExchangeUser.id,
            ownerEmail: nextExchangeUser.email,
            tier: 'pro',
            status: 'active',
            features: [...ALL_LICENSE_FEATURES],
            limits: { maxProjects: 20, maxUsers: 5 },
            issuedAt: new Date(now).toISOString(),
            refreshAfter: new Date(now + 60_000).toISOString(),
            leaseExpiresAt: new Date(now + 3_600_000).toISOString(),
            graceUntil: null,
            subscriptionExpiresAt: null,
          },
          apiIdentity.sign,
        );
        resPayload = {
          status: 'approved',
          mode: 'setup',
          user: nextExchangeUser,
          hostToken: 'a'.repeat(43),
          hostname: 'abc123.host.servus.run',
          dnsStatus: 'ready',
          serverName: 'Test Node',
          lease,
        };
      } else if (endpoint === '/api/licenses/refresh') {
        const now = Date.now();
        const lease = signLicenseLease(
          {
            v: 1,
            leaseId: randomUUID(),
            machineId,
            ownerUserId: nextExchangeUser.id,
            ownerEmail: nextExchangeUser.email,
            tier: 'pro',
            status: 'active',
            features: [...ALL_LICENSE_FEATURES],
            limits: { maxProjects: 20, maxUsers: 5 },
            issuedAt: new Date(now).toISOString(),
            refreshAfter: new Date(now + 60_000).toISOString(),
            leaseExpiresAt: new Date(now + 3_600_000).toISOString(),
            graceUntil: null,
            subscriptionExpiresAt: null,
          },
          apiIdentity.sign,
        );
        resPayload = { lease, serverName: 'Test Node' };
      } else {
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }

      const sealed = sealE2eEnvelope({
        endpoint,
        dir: 'res',
        senderId: 'servus-api',
        recipientId: machineId,
        payload: resPayload,
        senderSignKeys: apiIdentity.sign,
        recipientKemPub: machinePub!.kem,
      });
      return new Response(JSON.stringify(sealed), { status: 200, headers: { 'content-type': E2E_CONTENT_TYPE } });
    }) as typeof fetch;

    const dataDir = mkdtempSync(join(tmpdir(), 'servus-wave1-'));
    wave1Cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const store = new Store(dataDir);
    const app = await createApp({
      dataDir,
      store,
      allowedOrigins: ['https://panel.example.test'],
      servusAccount: {
        apiOrigin: 'https://api.servus.run',
        appOrigin: 'https://app.servus.run',
        pinnedApiPublicKeys: apiPub,
        fetch: mockFetch,
        onDemandRefreshCooldownMs: 0,
      },
    });
    wave1Cleanups.push(async () => {
      await app.close();
      store.close();
    });

    // 1. Concurrent complete calls must only exchange once and all return approved
    const start1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    expect(start1.statusCode).toBe(200);
    const flow1 = start1.json() as { flowId: string };
    const [c1, c2] = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/auth/servus/complete', payload: { flowId: flow1.flowId } }),
      app.inject({ method: 'POST', url: '/api/v1/auth/servus/complete', payload: { flowId: flow1.flowId } }),
    ]);
    const c3 = await app.inject({ method: 'POST', url: '/api/v1/auth/servus/complete', payload: { flowId: flow1.flowId } });
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c2.statusCode, c2.body).toBe(200);
    expect(c3.statusCode, c3.body).toBe(200);
    expect(exchangeCount).toBe(1);
    const ownerCookie = `panel_session=${c1.cookies[0]!.value}`;

    // 2. upgradeUrl includes ?server=<machineId> when linked
    const lic1Res = await app.inject({ url: '/api/v1/license', headers: { cookie: ownerCookie } });
    expect(lic1Res.statusCode).toBe(200);
    const linkedState = lic1Res.json() as { tier: string; machineId: string; upgradeUrl: string };
    expect(linkedState.tier).toBe('pro');
    expect(linkedState.machineId).toBeTruthy();
    expect(linkedState.upgradeUrl).toBe(`https://app.servus.run/billing?server=${encodeURIComponent(linkedState.machineId)}`);

    // 3. HOST_REVOKED drops Pro lease to free, marks status='revoked', preserves ?server=, and exposes revoked setup state
    revokeHost = true;
    const revokedLicRes = await app.inject({ url: '/api/v1/license', headers: { cookie: ownerCookie } });
    expect(revokedLicRes.statusCode).toBe(200);
    const revokedState = revokedLicRes.json() as { tier: string; status: string; linked: boolean; machineId: string; upgradeUrl: string };
    expect(revokedState.linked).toBe(false);
    expect(revokedState.tier).toBe('free');
    expect(revokedState.status).toBe('revoked');
    expect(revokedState.upgradeUrl).toBe(`https://app.servus.run/billing?server=${encodeURIComponent(revokedState.machineId)}`);

    const setupRevokedRes = await app.inject({ url: '/api/v1/setup' });
    expect(setupRevokedRes.statusCode).toBe(200);
    expect(setupRevokedRes.json()).toEqual({
      required: true,
      mode: 'servus-account',
      appOrigin: 'https://app.servus.run',
      breakGlassAvailable: true,
      revoked: true,
    });

    // 4. Break-glass recovery works while revoked, and break-glass-login.mjs defaults to /var/lib/servus and detects .data
    const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../scripts/break-glass-login.mjs');
    const parentDir = mkdtempSync(join(tmpdir(), 'servus-bg-cwd-'));
    wave1Cleanups.push(() => rmSync(parentDir, { recursive: true, force: true }));

    if (!existsSync('/var/lib/servus/panel.sqlite')) {
      let emptyErr = '';
      try {
        execFileSync('node', [scriptPath, '--allow-non-root'], {
          cwd: parentDir,
          env: { ...process.env, NODE_ENV: 'test', PANEL_DATA_DIR: '' },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        emptyErr = String((err as { stderr?: unknown }).stderr ?? err);
      }
      expect(emptyErr).toContain('/var/lib/servus/panel.sqlite');

      const dotDataDir = join(parentDir, '.data');
      mkdirSync(dotDataDir, { recursive: true });
      const bgStore = new Store(dotDataDir);
      bgStore.setup('owner@example.test', 'hash');
      bgStore.close();
      const autoOut = execFileSync('node', [scriptPath, '--allow-non-root'], {
        cwd: parentDir,
        env: { ...process.env, NODE_ENV: 'test', PANEL_DATA_DIR: '' },
        encoding: 'utf8',
      });
      expect(autoOut).toContain('sbg_');
    }

    const tokenOut = execFileSync('node', [scriptPath, '--allow-non-root', '--data-dir', dataDir], {
      env: { ...process.env, NODE_ENV: 'test' },
      encoding: 'utf8',
    });
    const bgTokenMatch = tokenOut.match(/sbg_[A-Za-z0-9_-]+/);
    expect(bgTokenMatch).toBeTruthy();
    const bgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/break-glass',
      payload: { token: bgTokenMatch![0] },
    });
    expect(bgRes.statusCode).toBe(200);

    // 5. Reconnect after revoke blocks stranger account and succeeds for original owner
    revokeHost = false;
    nextExchangeUser = { id: 'usr_stranger', email: 'stranger@example.test', name: 'Stranger' };
    const startStranger = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    expect(startStranger.statusCode).toBe(200);
    const strangerFlowId = (startStranger.json() as { flowId: string }).flowId;
    const strangerComplete = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      payload: { flowId: strangerFlowId },
    });
    expect(strangerComplete.statusCode).toBe(403);
    expect(strangerComplete.json()).toMatchObject({ error: { code: 'ACCOUNT_NOT_AUTHORIZED' } });

    nextExchangeUser = approvedUser;
    const startOwner = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/start',
      headers: { origin: 'https://panel.example.test' },
      payload: {},
    });
    expect(startOwner.statusCode).toBe(200);
    const ownerFlowId = (startOwner.json() as { flowId: string }).flowId;
    const ownerComplete = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/servus/complete',
      payload: { flowId: ownerFlowId },
    });
    expect(ownerComplete.statusCode).toBe(200);

    const setupRestoredRes = await app.inject({ url: '/api/v1/setup' });
    expect(setupRestoredRes.statusCode).toBe(200);
    expect(setupRestoredRes.json()).toEqual({
      required: false,
      mode: 'servus-account',
      appOrigin: 'https://app.servus.run',
      breakGlassAvailable: true,
    });
  });
});
