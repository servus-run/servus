import Database from 'better-sqlite3';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ALL_LICENSE_FEATURES,
  FREE_FALLBACK_FEATURES,
  requiredTierForFeature,
  type EffectiveLicenseState,
  type LicenseFeature,
  type PeerPublicKeys,
  type SignedLicenseLease,
} from '../shared/licensing.js';
import {
  E2E_CONTENT_TYPE,
  e2eEnvelopeSchema,
  generateLocalIdentityKeys,
  openE2eEnvelope,
  peerPublicKeysSchema,
  PqE2eError,
  publicKeysFromIdentity,
  ReplayGuard,
  sealE2eEnvelope,
  verifyLicenseLease,
} from '../shared/pq-e2e.js';
import type { ServusAccountIdentity } from '../shared/secrets.js';
import { snowflakeId } from '../shared/snowflake.js';
import type { User } from '../shared/types.js';
import { AppError } from './errors.js';
import { BUILD_INFO } from './generated-build-info.js';
import type { Store } from './store.js';

export interface ServusAccountOptions {
  apiOrigin: string;
  appOrigin: string;
  pinnedApiPublicKeys?: PeerPublicKeys;
  fetch?: typeof fetch;
  allowHttpApi?: boolean;
  onHostLinked?: () => void;
  onDemandRefreshCooldownMs?: number;
}

const BACKGROUND_SYNC_INTERVAL_MS = 5 * 60_000;
const DEFAULT_ON_DEMAND_COOLDOWN_MS = 5_000;
const FAILURE_BACKOFF_MS = 60_000;
const ON_DEMAND_TIMEOUT_MS = 4_000;

export interface EntitlementChecker {
  state(): EffectiveLicenseState;
  hasFeature(feature: LicenseFeature): boolean;
  requireFeature(feature: LicenseFeature, message?: string): void;
  checkProjectQuota(currentProjectCount: number): void;
  checkUserQuota(currentUserCount: number): void;
}

export function permissiveEntitlements(appOrigin = 'https://app.servus.run'): EntitlementChecker {
  const staticState: EffectiveLicenseState = {
    enforced: false,
    linked: false,
    tier: 'business',
    status: 'free',
    features: [...ALL_LICENSE_FEATURES],
    limits: { maxProjects: null, maxUsers: null },
    ownerEmail: null,
    machineId: null,
    hostname: null,
    serverName: null,
    pqVerified: false,
    e2eActive: false,
    issuedAt: null,
    refreshAfter: null,
    leaseExpiresAt: null,
    graceUntil: null,
    subscriptionExpiresAt: null,
    appOrigin,
    upgradeUrl: `${appOrigin}/billing`,
    lastRefreshedAt: null,
    lastRefreshError: null,
  };
  return {
    state: () => staticState,
    hasFeature: () => true,
    requireFeature: () => {},
    checkProjectQuota: () => {},
    checkUserQuota: () => {},
  };
}

interface StoredLicenseRecord {
  lease: SignedLicenseLease;
  lastRefreshedAt: string;
  lastRefreshError?: string | null;
}

interface PendingFlowRow {
  flow_id: string;
  mode: 'setup' | 'login';
  verifier_enc: string;
  user_code: string;
  authorize_url: string;
  expires_at: string;
}

function validateOrigin(raw: string, label: string, allowHttp: boolean): string {
  const url = new URL(raw);
  const protocolOk = url.protocol === 'https:' || (allowHttp && url.protocol === 'http:');
  if (!protocolOk || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${label} must be a clean ${allowHttp ? 'http(s)' : 'https'} origin.`);
  }
  return url.origin;
}

function openLicenseDb(dataDir: string): Database.Database {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dataDir, 'workspace-extras.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 3000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS instance_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS servus_pending_flows (
      flow_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK(mode IN ('setup', 'login')),
      verifier_enc TEXT NOT NULL,
      user_code TEXT NOT NULL,
      authorize_url TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS break_glass_tokens (
      token_hash TEXT PRIMARY KEY,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );
  `);
  return db;
}

const connectStartResponseSchema = z.object({
  flowId: z.string().min(10).max(128),
  userCode: z.string().min(4).max(32),
  authorizeUrl: z.string().url(),
  expiresAt: z.string().datetime(),
}).strict();

const connectExchangePendingSchema = z.object({
  status: z.literal('pending'),
}).strict();

const connectExchangeApprovedSchema = z.object({
  status: z.literal('approved'),
  mode: z.enum(['setup', 'login']),
  user: z.object({
    id: z.string().min(1).max(128),
    email: z.string().email().max(254),
    name: z.string().max(120).optional(),
  }).strict(),
  hostToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  hostname: z.string().min(1).max(255).optional(),
  dnsStatus: z.enum(['pending', 'ready']).optional(),
  serverName: z.string().max(120).nullable().optional(),
  lease: z.unknown(),
}).strict();

const refreshResponseSchema = z.object({
  lease: z.unknown(),
  hostname: z.string().min(1).max(255).optional(),
  serverName: z.string().max(120).nullable().optional(),
  tier: z.enum(['free', 'pro', 'business']).optional(),
  dnsStatus: z.enum(['pending', 'ready']).optional(),
}).strict();

export class ServusAccountManager implements EntitlementChecker {
  readonly apiOrigin: string;
  readonly appOrigin: string;
  private readonly transport: typeof fetch;
  private readonly pinnedApiPublicKeys?: PeerPublicKeys;
  private readonly replayGuard = new ReplayGuard(300_000, 20_000);
  private readonly onDemandCooldownMs: number;
  private readonly completedFlows = new Map<string, { result: { status: 'approved'; user: User }; expiresAt: number }>();
  private readonly inflightFlows = new Map<string, Promise<{ status: 'pending' } | { status: 'approved'; user: User }>>();
  private readonly allowTransferFlows = new Set<string>();
  private refreshPromise: Promise<void> | undefined;
  private lastRefreshAttemptAt = 0;
  private lastRefreshFailed = false;
  private onHostLinked?: () => void;

  constructor(
    private readonly dataDir: string,
    private readonly store: Store,
    private readonly options: ServusAccountOptions,
  ) {
    const allowHttp = Boolean(options.allowHttpApi);
    this.apiOrigin = validateOrigin(options.apiOrigin, 'Servus API origin', allowHttp);
    this.appOrigin = validateOrigin(options.appOrigin, 'Servus App origin', allowHttp);
    this.transport = options.fetch ?? fetch;
    this.pinnedApiPublicKeys = options.pinnedApiPublicKeys;
    this.onHostLinked = options.onHostLinked;
    this.onDemandCooldownMs = options.onDemandRefreshCooldownMs ?? DEFAULT_ON_DEMAND_COOLDOWN_MS;
  }

  setOnHostLinked(cb: () => void) {
    this.onHostLinked = cb;
  }

  isLinked(): boolean {
    const saved = this.store.vault.servusAccount();
    return Boolean(saved?.linkedAt && saved?.ownerUserId && this.store.vault.hostConnection());
  }

  ensureIdentity(): ServusAccountIdentity {
    const existing = this.store.vault.servusAccount();
    if (existing) {
      if (!existing.linkedAt && existing.apiOrigin !== this.apiOrigin) {
        const updated = {
          ...existing,
          apiOrigin: this.apiOrigin,
          appOrigin: this.appOrigin,
          apiPublicKeys: this.pinnedApiPublicKeys,
        };
        this.store.vault.setServusAccount(updated);
        return updated;
      }
      if (this.pinnedApiPublicKeys && !existing.apiPublicKeys) {
        const updated = { ...existing, apiPublicKeys: this.pinnedApiPublicKeys };
        this.store.vault.setServusAccount(updated);
        return updated;
      }
      return existing;
    }

    const hostConn = this.store.vault.hostConnection();
    const fresh = {
      kind: 'servus-account-v1' as const,
      machineId: hostConn?.machineId ?? randomUUID(),
      identityKeys: generateLocalIdentityKeys('pq-v1'),
      apiOrigin: this.apiOrigin,
      appOrigin: this.appOrigin,
      ...(this.pinnedApiPublicKeys ? { apiPublicKeys: this.pinnedApiPublicKeys } : {}),
    };
    this.store.vault.setServusAccount(fresh);
    return fresh;
  }

  async resolveApiPublicKeys(): Promise<PeerPublicKeys> {
    if (this.pinnedApiPublicKeys) return this.pinnedApiPublicKeys;
    const identity = this.ensureIdentity();
    if (identity.apiPublicKeys) return identity.apiPublicKeys;

    const response = await this.transport(`${this.apiOrigin}/api/crypto/public-keys`, {
      method: 'GET',
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    if (!response.ok) {
      throw new AppError('SERVUS_API_UNAVAILABLE', 'Could not fetch Servus API post-quantum keys.', 503);
    }
    const raw = (await response.json()) as { sign?: unknown; kem?: unknown };
    const parsed = peerPublicKeysSchema.parse({ sign: raw.sign, kem: raw.kem });
    this.store.vault.setServusAccount({ ...identity, apiPublicKeys: parsed });
    return parsed;
  }

  async sendE2e<TReq, TRes>(
    endpoint: string,
    payload: TReq,
    opts: { includeSenderKeys?: boolean; headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<{ status: number; body: TRes }> {
    const identity = this.ensureIdentity();
    const apiKeys = await this.resolveApiPublicKeys();
    const envelope = sealE2eEnvelope({
      endpoint,
      dir: 'req',
      senderId: identity.machineId,
      recipientId: 'servus-api',
      payload,
      senderSignKeys: identity.identityKeys.sign,
      recipientKemPub: apiKeys.kem,
      ...(opts.includeSenderKeys ? { senderPublicKeys: publicKeysFromIdentity(identity.identityKeys) } : {}),
    });

    let response: Response;
    try {
      response = await this.transport(`${this.apiOrigin}${endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': E2E_CONTENT_TYPE,
          ...(opts.headers ?? {}),
        },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
        redirect: 'error',
      });
    } catch {
      throw new AppError('SERVUS_API_UNAVAILABLE', 'Could not reach servus.run securely.', 503);
    }

    const text = await response.text();
    let parsedJson: unknown;
    try {
      parsedJson = text ? JSON.parse(text) : {};
    } catch {
      throw new AppError('SERVUS_API_INVALID_RESPONSE', 'Received an invalid response from servus.run.', 502);
    }

    if (!response.ok && response.status !== 202) {
      const errObj = parsedJson as { error?: unknown; message?: unknown };
      const code = typeof errObj.error === 'string' ? errObj.error : 'SERVUS_API_ERROR';
      const msg = typeof errObj.message === 'string' ? errObj.message : `Servus API error: ${code}`;
      const status = response.status >= 400 && response.status < 500 ? response.status : 503;
      throw new AppError(code, msg, status);
    }

    if (!e2eEnvelopeSchema.safeParse(parsedJson).success) {
      throw new AppError('SERVUS_API_INSECURE_RESPONSE', 'Expected post-quantum E2E encrypted response from servus.run.', 502);
    }

    try {
      const opened = openE2eEnvelope<TRes>({
        envelope: parsedJson,
        expectedEndpoint: endpoint,
        expectedDir: 'res',
        expectedRecipientId: identity.machineId,
        recipientKemKeys: identity.identityKeys.kem,
        senderSignPub: apiKeys.sign,
        replayGuard: this.replayGuard,
      });
      return { status: response.status, body: opened.payload };
    } catch (error) {
      const reason = error instanceof PqE2eError ? error.message : 'E2E envelope verification failed.';
      throw new AppError('E2E_VERIFICATION_FAILED', reason, 502);
    }
  }

  async startConnectFlow(
    mode: 'setup' | 'login',
    returnOrigin: string,
    opts?: { allowOwnerTransfer?: boolean },
  ) {
    if (mode === 'setup' && this.isLinked()) {
      throw new AppError('SETUP_COMPLETE', 'This server is already linked to a Servus account.', 409);
    }
    if (mode === 'login' && (!this.isLinked() || !this.store.isSetup())) {
      throw new AppError('ACCOUNT_LINK_REQUIRED', 'Complete initial Servus account setup first.', 403);
    }

    const identity = this.ensureIdentity();
    const verifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');

    let res: { status: number; body: unknown };
    try {
      res = await this.sendE2e<unknown, unknown>(
        '/api/connect/start',
        {
          machineId: identity.machineId,
          mode,
          codeChallenge,
          returnOrigin,
          panelVersion: BUILD_INFO.version,
          ...(identity.serverName ? { serverName: identity.serverName } : {}),
        },
        { includeSenderKeys: true },
      );
    } catch (error) {
      if (error instanceof AppError && error.code === 'HOST_REVOKED') {
        this.handleHostRevoked();
        throw new AppError(
          'HOST_REVOKED',
          'This server was disconnected in Servus Portal. Click Connect with Servus again to reconnect your owner account.',
          403,
        );
      }
      throw error;
    }

    const parsed = connectStartResponseSchema.parse(res.body);
    if (opts?.allowOwnerTransfer) {
      this.allowTransferFlows.add(parsed.flowId);
    }
    const db = openLicenseDb(this.dataDir);
    try {
      const nowIso = new Date().toISOString();
      db.prepare('DELETE FROM servus_pending_flows WHERE expires_at <= ?').run(nowIso);
      db.prepare(
        `INSERT INTO servus_pending_flows(flow_id, mode, verifier_enc, user_code, authorize_url, expires_at, created_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(
        parsed.flowId,
        mode,
        this.store.vault.seal(verifier),
        parsed.userCode,
        parsed.authorizeUrl,
        parsed.expiresAt,
        nowIso,
      );
    } finally {
      db.close();
    }

    return parsed;
  }

  private getCachedCompletedFlow(flowId: string): { status: 'approved'; user: User } | undefined {
    const now = Date.now();
    for (const [id, entry] of this.completedFlows) {
      if (entry.expiresAt <= now) this.completedFlows.delete(id);
    }
    return this.completedFlows.get(flowId)?.result;
  }

  async pollOrCompleteFlow(flowId: string): Promise<{ status: 'pending' } | { status: 'approved'; user: User }> {
    const cached = this.getCachedCompletedFlow(flowId);
    if (cached) return cached;

    const existingInflight = this.inflightFlows.get(flowId);
    if (existingInflight) return existingInflight;

    const task = this.executePollOrCompleteFlow(flowId).finally(() => {
      this.inflightFlows.delete(flowId);
    });
    this.inflightFlows.set(flowId, task);
    return task;
  }

  private async executePollOrCompleteFlow(flowId: string): Promise<{ status: 'pending' } | { status: 'approved'; user: User }> {
    const db = openLicenseDb(this.dataDir);
    let flow: PendingFlowRow | undefined;
    try {
      flow = db
        .prepare('SELECT flow_id, mode, verifier_enc, user_code, authorize_url, expires_at FROM servus_pending_flows WHERE flow_id=? AND expires_at > ?')
        .get(flowId, new Date().toISOString()) as PendingFlowRow | undefined;
    } finally {
      db.close();
    }
    if (!flow) {
      const postCache = this.getCachedCompletedFlow(flowId);
      if (postCache) return postCache;
      throw new AppError('INVALID_FLOW', 'Sign-in flow expired or was not found. Start again.', 400);
    }

    const verifier = this.store.vault.open(flow.verifier_enc);
    const exchange = await this.sendE2e<unknown, unknown>(
      '/api/connect/exchange',
      { flowId, verifier },
      { headers: { 'x-servus-flow-id': flowId } },
    );

    if (exchange.status === 202 || connectExchangePendingSchema.safeParse(exchange.body).success) {
      return { status: 'pending' };
    }

    const approved = connectExchangeApprovedSchema.parse(exchange.body);
    const identity = this.ensureIdentity();
    const apiKeys = await this.resolveApiPublicKeys();
    const signedLease = approved.lease as SignedLicenseLease;
    const verifiedLease = verifyLicenseLease(signedLease, [apiKeys.sign]);
    if (!verifiedLease || verifiedLease.machineId !== identity.machineId) {
      throw new AppError('INVALID_LICENSE_SIGNATURE', 'License lease failed post-quantum verification.', 502);
    }

    if (
      flow.mode === 'setup' &&
      this.store.isSetup() &&
      identity.ownerUserId &&
      !this.allowTransferFlows.has(flowId) &&
      approved.user.id !== identity.ownerUserId
    ) {
      throw new AppError(
        'ACCOUNT_NOT_AUTHORIZED',
        'Use the original Servus owner account to reconnect this disconnected server.',
        403,
      );
    }
    this.allowTransferFlows.delete(flowId);

    const dbCleanup = openLicenseDb(this.dataDir);
    try {
      dbCleanup.prepare('DELETE FROM servus_pending_flows WHERE flow_id=?').run(flowId);
    } finally {
      dbCleanup.close();
    }

    if (flow.mode === 'setup') {
      if (!approved.hostToken || !approved.hostname) {
        throw new AppError('SERVUS_API_INVALID_RESPONSE', 'Host credentials were missing from setup response.', 502);
      }
      const user = this.provisionOwnerAdmin(approved.user.id, approved.user.email);
      const nowIso = new Date().toISOString();
      this.store.vault.setServusAccount({
        ...identity,
        apiPublicKeys: apiKeys,
        ownerUserId: approved.user.id,
        ownerEmail: approved.user.email.toLowerCase(),
        serverName: approved.serverName ?? approved.hostname,
        linkedAt: nowIso,
      });
      const existingHostConn = this.store.vault.hostConnection();
      const sameHostname = existingHostConn?.hostname === approved.hostname;
      this.store.vault.setHostConnection({
        ...(sameHostname ? existingHostConn : {}),
        kind: 'servus-host-v1',
        machineId: identity.machineId,
        token: approved.hostToken,
        apiOrigin: this.apiOrigin,
        enabled: true,
        ready: sameHostname ? Boolean(existingHostConn?.ready) : false,
        hostname: approved.hostname,
        dnsStatus: approved.dnsStatus ?? (sameHostname ? existingHostConn?.dnsStatus : 'pending') ?? 'pending',
        lastSyncAt: nowIso,
      });
      this.store.removeLegacyBootstrapToken();
      this.clearHostRevokedFlag();
      this.saveLicenseRecord({ lease: signedLease, lastRefreshedAt: nowIso, lastRefreshError: null });
      this.store.recordAudit(user.id, 'account.servus.setup', `${approved.user.email}:${approved.hostname}`);
      this.onHostLinked?.();
      const result = { status: 'approved' as const, user };
      this.completedFlows.set(flowId, { result, expiresAt: Date.now() + 30_000 });
      return result;
    }

    const authorizedUser = this.authorizeLoginUser(approved.user.id, approved.user.email);
    const nowIso = new Date().toISOString();
    this.saveLicenseRecord({ lease: signedLease, lastRefreshedAt: nowIso, lastRefreshError: null });
    this.store.recordAudit(authorizedUser.id, 'account.servus.login', approved.user.email);
    const result = { status: 'approved' as const, user: authorizedUser };
    this.completedFlows.set(flowId, { result, expiresAt: Date.now() + 30_000 });
    return result;
  }

  private provisionOwnerAdmin(servusUserId: string, email: string): User {
    const normalizedEmail = email.toLowerCase();
    return this.store.db.transaction(() => {
      if (this.store.isSetup()) {
        const existingAdmin = this.store.db
          .prepare("SELECT id, email, role, created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at LIMIT 1")
          .get() as User | undefined;
        if (!existingAdmin) throw new AppError('SETUP_COMPLETE', 'Setup is already complete.', 409);
        let syncedAdmin = existingAdmin;
        if (existingAdmin.email !== normalizedEmail) {
          const emailConflict = this.store.db
            .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
            .get(normalizedEmail, existingAdmin.id);
          if (!emailConflict) {
            this.store.db.prepare('UPDATE users SET email = ? WHERE id = ?').run(normalizedEmail, existingAdmin.id);
            syncedAdmin = { ...existingAdmin, email: normalizedEmail };
          }
        }
        this.store.db
          .prepare('INSERT INTO external_identities(issuer, subject, user_id) VALUES(?,?,?) ON CONFLICT(issuer, subject) DO NOTHING')
          .run(this.apiOrigin, servusUserId, existingAdmin.id);
        return syncedAdmin;
      }

      const user: User = {
        id: snowflakeId(),
        email: normalizedEmail,
        role: 'admin',
        createdAt: new Date().toISOString(),
      };
      this.store.db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run(user.id, user.email, 'external-credentials', user.role, user.createdAt);
      this.store.db
        .prepare('INSERT INTO external_identities(issuer, subject, user_id) VALUES(?,?,?)')
        .run(this.apiOrigin, servusUserId, user.id);
      return user;
    }).immediate();
  }

  private authorizeLoginUser(servusUserId: string, email: string): User {
    const normalizedEmail = email.toLowerCase();
    const mapped = this.store.db
      .prepare(
        `SELECT u.id, u.email, u.role, u.created_at AS createdAt
           FROM external_identities ei
           JOIN users u ON u.id = ei.user_id
          WHERE ei.issuer = ? AND ei.subject = ?`,
      )
      .get(this.apiOrigin, servusUserId) as User | undefined;
    if (mapped) return mapped;

    const byEmail = this.store.db
      .prepare('SELECT id, email, role, created_at AS createdAt FROM users WHERE lower(email) = ?')
      .get(normalizedEmail) as User | undefined;
    if (byEmail) {
      const boundOther = this.store.db
        .prepare('SELECT subject FROM external_identities WHERE issuer = ? AND user_id = ?')
        .get(this.apiOrigin, byEmail.id) as { subject: string } | undefined;
      if (boundOther && boundOther.subject !== servusUserId) {
        throw new AppError('ACCOUNT_NOT_AUTHORIZED', 'This email is bound to another Servus account.', 403);
      }
      this.store.db
        .prepare('INSERT INTO external_identities(issuer, subject, user_id) VALUES(?,?,?) ON CONFLICT(issuer, subject) DO NOTHING')
        .run(this.apiOrigin, servusUserId, byEmail.id);
      return byEmail;
    }

    throw new AppError('ACCOUNT_NOT_AUTHORIZED', 'This Servus account does not have access to this server.', 403);
  }

  async refreshLicense(opts?: { timeoutMs?: number }): Promise<EffectiveLicenseState> {
    if (this.refreshPromise) {
      await this.refreshPromise;
      return this.state();
    }
    this.refreshPromise = (async () => {
      const identity = this.store.vault.servusAccount();
      const hostConn = this.store.vault.hostConnection();
      if (!identity?.linkedAt || !hostConn) {
        throw new AppError('ACCOUNT_LINK_REQUIRED', 'Link this server to a Servus account first.', 403);
      }
      this.lastRefreshAttemptAt = Date.now();
      try {
        const apiKeys = await this.resolveApiPublicKeys();
        const res = await this.sendE2e<unknown, unknown>(
          '/api/licenses/refresh',
          {
            machineId: identity.machineId,
            token: hostConn.token,
          },
          opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {},
        );
        const parsed = refreshResponseSchema.parse(res.body);
        const lease = parsed.lease as SignedLicenseLease;
        const verified = verifyLicenseLease(lease, [apiKeys.sign]);
        if (!verified || verified.machineId !== identity.machineId) {
          throw new AppError('INVALID_LICENSE_SIGNATURE', 'License lease failed post-quantum verification.', 502);
        }
        const nowIso = new Date().toISOString();
        if (parsed.serverName !== undefined && parsed.serverName !== identity.serverName) {
          this.store.vault.setServusAccount({ ...identity, serverName: parsed.serverName ?? undefined });
        }
        this.saveLicenseRecord({ lease, lastRefreshedAt: nowIso, lastRefreshError: null });
        this.lastRefreshAttemptAt = Date.now();
        this.lastRefreshFailed = false;
      } catch (error) {
        this.lastRefreshAttemptAt = Date.now();
        this.lastRefreshFailed = true;
        if (error instanceof AppError && (error.code === 'HOST_REVOKED' || error.code === 'INVALID_HOST_CREDENTIALS')) {
          this.handleHostRevoked();
        } else {
          const msg = error instanceof Error ? error.message : 'Failed to refresh license';
          this.recordRefreshError(msg);
        }
        throw error;
      }
    })().finally(() => {
      this.refreshPromise = undefined;
    });
    await this.refreshPromise;
    return this.state();
  }

  /**
   * Refreshes the PQ license lease on demand if the stored record or last attempt is older than maxAgeMs.
   * Always fails open to the cached offline PQ lease on transient upstream errors.
   */
  async refreshIfStale(
    maxAgeMs = this.onDemandCooldownMs,
    timeoutMs = ON_DEMAND_TIMEOUT_MS,
  ): Promise<EffectiveLicenseState> {
    if (!this.isLinked()) return this.state();
    if (this.refreshPromise) {
      await this.refreshPromise.catch(() => {});
      return this.state();
    }
    const record = this.readLicenseRecord();
    const recordRefreshedAt = record?.lastRefreshedAt ? Date.parse(record.lastRefreshedAt) : 0;
    const lastSyncedAt = Math.max(
      this.lastRefreshAttemptAt,
      Number.isFinite(recordRefreshedAt) ? recordRefreshedAt : 0,
    );
    const effectiveCooldown = this.lastRefreshFailed ? Math.max(maxAgeMs, FAILURE_BACKOFF_MS) : maxAgeMs;
    if (effectiveCooldown > 0 && lastSyncedAt > 0 && Date.now() - lastSyncedAt < effectiveCooldown) {
      return this.state();
    }
    try {
      await this.refreshLicense({ timeoutMs });
    } catch {
      // Preserve verified offline PQ lease if upstream is unreachable.
    }
    return this.state();
  }

  async tick(): Promise<void> {
    if (!this.isLinked()) return;
    const record = this.readLicenseRecord();
    if (record) {
      const refreshAt = Date.parse(record.lease.payload.refreshAfter);
      const lastRefreshedAt = Date.parse(record.lastRefreshedAt);
      const now = Date.now();
      const withinRefreshAfter = Number.isFinite(refreshAt) && now < refreshAt;
      const withinBackgroundInterval = Number.isFinite(lastRefreshedAt) && now - lastRefreshedAt < BACKGROUND_SYNC_INTERVAL_MS;
      if (withinRefreshAfter && withinBackgroundInterval && !record.lastRefreshError) return;
    }
    try {
      await this.refreshLicense();
    } catch {
      // Preserve offline grace period on transient errors.
    }
  }

  private readLicenseRecord(): StoredLicenseRecord | null {
    const path = join(this.dataDir, 'workspace-extras.sqlite');
    if (!existsSync(path)) return null;
    let db: Database.Database | undefined;
    try {
      db = new Database(path, { readonly: true, fileMustExist: true });
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='instance_settings'").get();
      if (!exists) return null;
      const row = db.prepare("SELECT value_json FROM instance_settings WHERE key='servus_license_lease'").get() as { value_json: string } | undefined;
      if (!row) return null;
      return JSON.parse(row.value_json) as StoredLicenseRecord;
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }

  private saveLicenseRecord(record: StoredLicenseRecord) {
    const db = openLicenseDb(this.dataDir);
    try {
      db.prepare(
        `INSERT INTO instance_settings(key, value_json, updated_at) VALUES('servus_license_lease', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
      ).run(JSON.stringify(record), new Date().toISOString());
    } finally {
      db.close();
    }
  }

  isRevoked(): boolean {
    const path = join(this.dataDir, 'workspace-extras.sqlite');
    if (!existsSync(path)) return false;
    let db: Database.Database | undefined;
    try {
      db = new Database(path, { readonly: true, fileMustExist: true });
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='instance_settings'").get();
      if (!exists) return false;
      const row = db.prepare("SELECT value_json FROM instance_settings WHERE key='servus_host_revoked'").get() as { value_json: string } | undefined;
      return Boolean(row && JSON.parse(row.value_json)?.revoked);
    } catch {
      return false;
    } finally {
      db?.close();
    }
  }

  private clearHostRevokedFlag(): void {
    const db = openLicenseDb(this.dataDir);
    try {
      db.prepare("DELETE FROM instance_settings WHERE key='servus_host_revoked'").run();
    } finally {
      db.close();
    }
  }

  handleHostRevoked(): void {
    const existing = this.store.vault.servusAccount();
    if (existing?.linkedAt) {
      const { linkedAt: _dropped, ...rest } = existing;
      this.store.vault.setServusAccount(rest);
    }
    const hostConn = this.store.vault.hostConnection();
    if (hostConn) {
      this.store.vault.setHostConnection({
        ...hostConn,
        enabled: false,
        ready: false,
        lastError: 'Server was disconnected in Servus Portal. Reconnect your Servus account.',
      });
    }
    const db = openLicenseDb(this.dataDir);
    try {
      const nowIso = new Date().toISOString();
      db.prepare("DELETE FROM instance_settings WHERE key='servus_license_lease'").run();
      db.prepare(
        `INSERT INTO instance_settings(key, value_json, updated_at) VALUES('servus_host_revoked', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
      ).run(JSON.stringify({ revoked: true, at: nowIso }), nowIso);
    } finally {
      db.close();
    }
  }

  private recordRefreshError(message: string) {
    const existing = this.readLicenseRecord();
    if (!existing) return;
    this.saveLicenseRecord({ ...existing, lastRefreshError: message.slice(0, 300) });
  }

  state(): EffectiveLicenseState {
    const identity = this.store.vault.servusAccount();
    const hostConn = this.store.vault.hostConnection();
    const record = this.readLicenseRecord();
    const trustedSignKeys = [
      ...(this.pinnedApiPublicKeys ? [this.pinnedApiPublicKeys.sign] : []),
      ...(identity?.apiPublicKeys ? [identity.apiPublicKeys.sign] : []),
    ];

    const verified =
      record && trustedSignKeys.length > 0 ? verifyLicenseLease(record.lease, trustedSignKeys) : null;
    const machineMatch = Boolean(verified && identity && verified.machineId === identity.machineId);
    const leaseValidTime = Boolean(verified && Date.parse(verified.leaseExpiresAt) > Date.now());
    const linked = Boolean(identity?.linkedAt && identity?.ownerUserId && hostConn);
    const resolvedMachineId = identity?.machineId ?? verified?.machineId ?? null;
    const billingUrl = resolvedMachineId
      ? `${this.appOrigin}/billing?server=${encodeURIComponent(resolvedMachineId)}`
      : `${this.appOrigin}/billing`;

    if (verified && machineMatch && leaseValidTime && linked) {
      return {
        enforced: true,
        linked,
        tier: verified.tier,
        status: verified.status,
        features: verified.features,
        limits: verified.limits,
        ownerEmail: identity?.ownerEmail ?? verified.ownerEmail,
        machineId: resolvedMachineId,
        hostname: hostConn?.hostname ?? null,
        serverName: identity?.serverName ?? null,
        pqVerified: true,
        e2eActive: true,
        issuedAt: verified.issuedAt,
        refreshAfter: verified.refreshAfter,
        leaseExpiresAt: verified.leaseExpiresAt,
        graceUntil: verified.graceUntil,
        subscriptionExpiresAt: verified.subscriptionExpiresAt,
        appOrigin: this.appOrigin,
        upgradeUrl: billingUrl,
        lastRefreshedAt: record?.lastRefreshedAt ?? null,
        lastRefreshError: record?.lastRefreshError ?? null,
      };
    }

    const revoked = !linked && this.isRevoked();
    return {
      enforced: true,
      linked,
      tier: 'free',
      status: revoked ? 'revoked' : verified && machineMatch && !leaseValidTime ? 'expired' : 'free',
      features: [...FREE_FALLBACK_FEATURES],
      limits: { maxProjects: null, maxUsers: null },
      ownerEmail: identity?.ownerEmail ?? null,
      machineId: resolvedMachineId,
      hostname: hostConn?.hostname ?? null,
      serverName: identity?.serverName ?? null,
      pqVerified: false,
      e2eActive: Boolean(identity?.apiPublicKeys || this.pinnedApiPublicKeys),
      issuedAt: verified?.issuedAt ?? null,
      refreshAfter: verified?.refreshAfter ?? null,
      leaseExpiresAt: verified?.leaseExpiresAt ?? null,
      graceUntil: verified?.graceUntil ?? null,
      subscriptionExpiresAt: verified?.subscriptionExpiresAt ?? null,
      appOrigin: this.appOrigin,
      upgradeUrl: billingUrl,
      lastRefreshedAt: record?.lastRefreshedAt ?? null,
      lastRefreshError:
        record?.lastRefreshError ??
        (revoked
          ? 'Server was disconnected in Servus Portal. Reconnect your Servus account to restore license sync.'
          : null),
    };
  }

  hasFeature(feature: LicenseFeature): boolean {
    return this.state().features.includes(feature);
  }

  requireFeature(feature: LicenseFeature, message?: string): void {
    const current = this.state();
    if (current.features.includes(feature)) return;
    const requiredTier = requiredTierForFeature(feature);
    throw new AppError(
      'LICENSE_REQUIRED',
      message ?? `This feature requires a Servus ${requiredTier === 'business' ? 'Business' : 'Pro'} license for this server.`,
      402,
      {
        feature,
        requiredTier,
        currentTier: current.tier,
        upgradeUrl: current.upgradeUrl,
      },
    );
  }

  checkProjectQuota(currentProjectCount: number): void {
    const current = this.state();
    if (current.limits.maxProjects !== null && currentProjectCount >= current.limits.maxProjects) {
      throw new AppError(
        'LICENSE_REQUIRED',
        `Your current server plan allows up to ${current.limits.maxProjects} project(s). Upgrade at ${current.upgradeUrl}.`,
        402,
        {
          feature: 'unlimited_projects',
          requiredTier: 'pro',
          currentTier: current.tier,
          limit: current.limits.maxProjects,
          upgradeUrl: current.upgradeUrl,
        },
      );
    }
  }

  checkUserQuota(currentUserCount: number): void {
    const current = this.state();
    if (current.limits.maxUsers !== null && currentUserCount >= current.limits.maxUsers) {
      throw new AppError(
        'LICENSE_REQUIRED',
        `Your current server plan allows up to ${current.limits.maxUsers} user(s). Upgrade at ${current.upgradeUrl}.`,
        402,
        {
          feature: 'multi_user_rbac',
          requiredTier: 'pro',
          currentTier: current.tier,
          limit: current.limits.maxUsers,
          upgradeUrl: current.upgradeUrl,
        },
      );
    }
  }

  redeemBreakGlassToken(rawToken: string): User {
    if (!this.store.isSetup() || (!this.isLinked() && !this.isRevoked())) {
      throw new AppError('ACCOUNT_LINK_REQUIRED', 'Complete initial Servus account linking before using emergency SSH recovery.', 403);
    }
    const tokenHash = createHash('sha256').update(rawToken.trim()).digest('hex');
    const nowIso = new Date().toISOString();
    const db = openLicenseDb(this.dataDir);
    let createdBy: string | undefined;
    try {
      db.transaction(() => {
        const row = db
          .prepare('SELECT token_hash, created_by FROM break_glass_tokens WHERE token_hash=? AND used_at IS NULL AND expires_at > ?')
          .get(tokenHash, nowIso) as { token_hash: string; created_by: string } | undefined;
        if (!row) return;
        const updated = db
          .prepare('UPDATE break_glass_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL')
          .run(nowIso, tokenHash);
        if (updated.changes === 1) createdBy = row.created_by;
      })();
    } finally {
      db.close();
    }
    if (!createdBy) {
      throw new AppError('INVALID_CREDENTIALS', 'Break-glass token is invalid, expired, or already used.', 401);
    }
    const admin = this.store.db
      .prepare("SELECT id, email, role, created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at LIMIT 1")
      .get() as User | undefined;
    if (!admin) {
      throw new AppError('INTERNAL_ERROR', 'Instance administrator not found.', 500);
    }
    this.store.recordAudit(admin.id, 'auth.break_glass.login', createdBy);
    return admin;
  }
}
