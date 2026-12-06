import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { connect as netConnect, isIP, type LookupFunction, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { Client as SshClient } from 'ssh2';
import { z } from 'zod';
import { validateBackupEndpoint } from '../agent/s3-storage.js';
import { validateRemoteBackupHost, validateRemoteDestination } from '../agent/remote-backup-providers.js';
import { entityIdSchema, snowflakeId } from '../shared/snowflake.js';
import {
  redactBackupDestination,
  remoteDestinationSchema,
  type BackupDestination,
  type BackupStorageProfile,
  type BackupStorageSelection,
  type RemoteBackupDestination,
} from '../shared/storage-target.js';
import { BACKUP_PROFILES_SCHEMA_SQL } from '../shared/backups.js';
import type { BackupOptions } from './backups.js';
import type { Store } from './store.js';
import { AppError } from './errors.js';

export { BACKUP_PROFILES_SCHEMA_SQL };

export interface BackupProfileUsage {
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  scope: 'database' | 'volume';
  mountTarget?: string;
}

export interface BackupStorageProfileWithUsage extends BackupStorageProfile {
  usageCount: number;
  usedByServices: BackupProfileUsage[];
}

export function loadBackupDestination(store: Store, serviceId: string, reference: string): RemoteBackupDestination {
  const record = JSON.parse(store.vault.getServiceSecret(reference, serviceId, 'backup-storage')) as unknown;
  const parsed = z.object({ kind: z.literal('backup-storage-v1'), serviceId: z.literal(serviceId), destination: remoteDestinationSchema }).strict().parse(record);
  return parsed.destination;
}

export function currentBackupDestination(store: Store, serviceId: string): BackupDestination {
  const setting = store.db.prepare('SELECT destination_ref FROM database_backup_settings WHERE service_id=?').get(serviceId) as { destination_ref: string | null } | undefined;
  return setting?.destination_ref ? redactBackupDestination(loadBackupDestination(store, serviceId, setting.destination_ref)) : { type: 'local' };
}

export interface ProfileRow { id: string; name: string; destination_ref: string | null; updated_at: string; active: number }

export function profileDestination(store: Store, row: ProfileRow): RemoteBackupDestination | null {
  if (!row.destination_ref) return null;
  return z.object({ kind: z.literal('backup-global-v1'), destination: remoteDestinationSchema }).strict().parse(JSON.parse(store.vault.get(row.destination_ref))).destination;
}

/** Resolve an active global profile destination dynamically; returns undefined if deleted/missing or null if local. */
export function resolveActiveProfileDestination(store: Store, profileId: string): RemoteBackupDestination | null | undefined {
  const row = store.db.prepare('SELECT * FROM backup_storage_profiles WHERE id=? AND active=1').get(profileId) as ProfileRow | undefined;
  if (!row) return undefined;
  return profileDestination(store, row);
}

function collectProfileUsage(store: Store): Map<string, BackupProfileUsage[]> {
  const map = new Map<string, BackupProfileUsage[]>();
  const push = (profileId: string, item: BackupProfileUsage) => {
    const list = map.get(profileId) ?? [];
    list.push(item);
    map.set(profileId, list);
  };
  const dbRows = store.db.prepare(`
    SELECT dbs.profile_id AS profileId, s.id AS serviceId, s.name AS serviceName, p.id AS projectId, p.name AS projectName
    FROM database_backup_settings dbs
    JOIN services s ON s.id = dbs.service_id
    JOIN projects p ON p.id = s.project_id
    WHERE dbs.profile_id IS NOT NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
  `).all() as Array<{ profileId: string; serviceId: string; serviceName: string; projectId: string; projectName: string }>;
  for (const row of dbRows) {
    push(row.profileId, {
      serviceId: row.serviceId,
      serviceName: row.serviceName,
      projectId: row.projectId,
      projectName: row.projectName,
      scope: 'database',
    });
  }
  const hasVolumeTable = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='volume_backup_settings'").get();
  if (hasVolumeTable) {
    const volRows = store.db.prepare(`
      SELECT vbs.profile_id AS profileId, vbs.mount_target AS mountTarget, s.id AS serviceId, s.name AS serviceName, p.id AS projectId, p.name AS projectName
      FROM volume_backup_settings vbs
      JOIN services s ON s.id = vbs.service_id
      JOIN projects p ON p.id = s.project_id
      WHERE vbs.profile_id IS NOT NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
    `).all() as Array<{ profileId: string; mountTarget: string; serviceId: string; serviceName: string; projectId: string; projectName: string }>;
    for (const row of volRows) {
      push(row.profileId, {
        serviceId: row.serviceId,
        serviceName: row.serviceName,
        projectId: row.projectId,
        projectName: row.projectName,
        scope: 'volume',
        mountTarget: row.mountTarget,
      });
    }
  }
  return map;
}

function publicProfile(store: Store, row: ProfileRow, usageMap?: Map<string, BackupProfileUsage[]>): BackupStorageProfileWithUsage {
  const destination = profileDestination(store, row);
  const usedByServices = usageMap?.get(row.id) ?? collectProfileUsage(store).get(row.id) ?? [];
  const usageCount = new Set(usedByServices.map((entry) => entry.serviceId)).size;
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at,
    destination: destination ? redactBackupDestination(destination) : { type: 'local' },
    usageCount,
    usedByServices,
  };
}

export function currentBackupSelection(store: Store, serviceId: string): BackupStorageSelection {
  const setting = store.db.prepare('SELECT destination_ref,profile_id FROM database_backup_settings WHERE service_id=?').get(serviceId) as { destination_ref: string | null; profile_id: string | null } | undefined;
  const profile = setting?.profile_id ? store.db.prepare('SELECT name FROM backup_storage_profiles WHERE id=?').get(setting.profile_id) as { name: string } | undefined : undefined;
  return { destination: currentBackupDestination(store, serviceId), profileId: setting?.profile_id ?? null, profileName: profile?.name ?? null, legacy: !!setting?.destination_ref && !setting.profile_id };
}

async function validateDestination(destination: RemoteBackupDestination): Promise<void> {
  if (destination.type === 's3') {
    await validateBackupEndpoint(destination);
  } else {
    await validateRemoteDestination(destination);
  }
}

function mergeSavedCredentials(store: Store, profileId: string, rawDestination: unknown): unknown {
  if (!rawDestination || typeof rawDestination !== 'object' || !('type' in rawDestination)) {
    return rawDestination;
  }
  const previous = store.db.prepare('SELECT * FROM backup_storage_profiles WHERE id=? AND active=1').get(profileId) as ProfileRow | undefined;
  const saved = previous ? profileDestination(store, previous) : null;
  if (!saved) return rawDestination;
  const draft = rawDestination as Record<string, unknown>;
  if (saved.type === 's3' && draft.type === 's3') {
    const sameEndpoint = draft.endpoint === saved.endpoint && draft.provider === saved.provider;
    if (!sameEndpoint && (!draft.accessKeyId || !draft.secretAccessKey)) {
      throw new AppError('BACKUP_CREDENTIALS_REQUIRED', 'Enter both credentials when changing the endpoint or provider.', 400);
    }
    if (sameEndpoint) {
      return {
        ...draft,
        accessKeyId: draft.accessKeyId === undefined || draft.accessKeyId === '' ? saved.accessKeyId : draft.accessKeyId,
        secretAccessKey: draft.secretAccessKey === undefined || draft.secretAccessKey === '' ? saved.secretAccessKey : draft.secretAccessKey,
      };
    }
  } else if (saved.type === 'sftp' && draft.type === 'sftp' && draft.host === saved.host) {
    return {
      ...draft,
      ...(draft.password ? {} : saved.password ? { password: saved.password } : {}),
      ...(draft.privateKey ? {} : saved.privateKey ? { privateKey: saved.privateKey } : {}),
    };
  } else if (saved.type === 'ftp' && draft.type === 'ftp' && draft.host === saved.host && !draft.password) {
    return { ...draft, password: saved.password };
  } else if (saved.type === 'gdrive' && draft.type === 'gdrive') {
    const keepTokens = !draft.accessToken && !draft.refreshToken;
    return {
      ...draft,
      ...(keepTokens && saved.accessToken ? { accessToken: saved.accessToken } : {}),
      ...(keepTokens && saved.refreshToken ? { refreshToken: saved.refreshToken } : {}),
      ...(!draft.clientId && saved.clientId ? { clientId: saved.clientId } : {}),
      ...(!draft.clientSecret && saved.clientSecret ? { clientSecret: saved.clientSecret } : {}),
    };
  } else if (saved.type === 'dropbox' && draft.type === 'dropbox') {
    const keepTokens = !draft.accessToken && !draft.refreshToken;
    return {
      ...draft,
      ...(keepTokens && saved.accessToken ? { accessToken: saved.accessToken } : {}),
      ...(keepTokens && saved.refreshToken ? { refreshToken: saved.refreshToken } : {}),
      ...(!draft.appKey && saved.appKey ? { appKey: saved.appKey } : {}),
      ...(!draft.appSecret && saved.appSecret ? { appSecret: saved.appSecret } : {}),
    };
  }
  return rawDestination;
}

async function testSftpConnection(dest: Extract<RemoteBackupDestination, { type: 'sftp' }>): Promise<string> {
  await validateRemoteBackupHost(dest.host);
  return new Promise<string>((resolve, reject) => {
    const conn = new SshClient();
    let settled = false;
    const done = (err?: Error, msg?: string) => {
      if (settled) return;
      settled = true;
      conn.end();
      if (err) reject(err);
      else resolve(msg ?? `Connected to SFTP ${dest.host}:${dest.port}.`);
    };
    const timer = setTimeout(() => done(new Error('SFTP connection timed out.')), 10_000);
    timer.unref();
    conn.on('error', (err) => {
      clearTimeout(timer);
      done(err);
    });
    conn.on('ready', () => {
      conn.sftp((err, sftp) => {
        if (err) {
          clearTimeout(timer);
          done(err);
          return;
        }
        const target = dest.path || '.';
        sftp.stat(target, (statErr) => {
          if (!statErr) {
            clearTimeout(timer);
            done(undefined, `Connected to SFTP ${dest.host}:${dest.port} (${target}).`);
            return;
          }
          sftp.stat('.', (rootErr) => {
            clearTimeout(timer);
            if (rootErr) done(statErr);
            else done(undefined, `Authenticated to SFTP ${dest.host}:${dest.port} (folder "${target}" will be created on first backup).`);
          });
        });
      });
    });
    conn.connect({
      host: dest.host,
      port: dest.port,
      username: dest.username,
      ...(dest.password ? { password: dest.password } : {}),
      ...(dest.privateKey ? { privateKey: dest.privateKey } : {}),
      readyTimeout: 10_000,
    });
  });
}

async function testFtpConnection(dest: Extract<RemoteBackupDestination, { type: 'ftp' }>): Promise<string> {
  await validateRemoteBackupHost(dest.host);
  const socket: Socket = dest.tls
    ? tlsConnect({ host: dest.host, port: dest.port, servername: dest.host, timeout: 10_000 })
    : netConnect({ host: dest.host, port: dest.port, timeout: 10_000 });
  let buf = '';
  const readResp = (): Promise<{ code: number; text: string }> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off('data', onData);
        socket.off('error', onError);
        reject(new Error('FTP response timed out.'));
      }, 10_000);
      timer.unref();
      const onError = (err: Error) => {
        clearTimeout(timer);
        socket.off('data', onData);
        reject(err);
      };
      const onData = (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        for (let i = 0; i < lines.length - 1; i++) {
          const m = /^(\d{3}) (.*)$/.exec(lines[i]!);
          if (m) {
            clearTimeout(timer);
            buf = lines.slice(i + 1).join('\n');
            socket.off('data', onData);
            socket.off('error', onError);
            resolve({ code: Number(m[1]), text: m[2]! });
            return;
          }
        }
      };
      socket.on('data', onData);
      socket.once('error', onError);
    });
  const cmd = async (line: string) => {
    socket.write(`${line}\r\n`);
    return readResp();
  };
  try {
    const greet = await readResp();
    if (greet.code >= 400) throw new Error(`FTP greeting failed (${greet.code}).`);
    const userRes = await cmd(`USER ${dest.username}`);
    if (userRes.code >= 400) throw new Error(`FTP USER rejected (${userRes.code}).`);
    const passRes = await cmd(`PASS ${dest.password}`);
    if (passRes.code >= 400) throw new Error(`FTP authentication failed (${passRes.code}).`);
    if (dest.tls) {
      await cmd('PBSZ 0');
      await cmd('PROT P');
    }
    await cmd('NOOP');
    await cmd('QUIT').catch(() => {});
    return `Authenticated to ${dest.tls ? 'FTPS' : 'FTP'} server ${dest.host}:${dest.port}.`;
  } finally {
    socket.destroy();
  }
}

async function testBackupDestination(
  store: Store,
  destination: RemoteBackupDestination | { type: 'local' },
): Promise<{ ok: true; latencyMs: number; message: string }> {
  const started = performance.now();
  if (destination.type === 'local') {
    await access(store.dataDir, constants.R_OK | constants.W_OK);
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      message: 'Local server backup directory is accessible.',
    };
  }
  try {
    await validateDestination(destination);
  } catch (error) {
    throw new AppError(
      'BACKUP_ENDPOINT',
      store.vault.redact(error instanceof Error ? error.message : 'Invalid backup storage destination.'),
      400,
    );
  }
  try {
    if (destination.type === 's3') {
      const { endpoint, addresses } = await validateBackupEndpoint(destination);
      const pinned = ((hostname, opts, callback) => {
        if (hostname !== endpoint.hostname.replace(/^\[|\]$/g, '')) {
          callback(new Error('Unexpected backup endpoint host.'), '', 0);
          return;
        }
        if (opts.all) (callback as unknown as (error: null, addrs: { address: string; family: number }[]) => void)(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      }) as LookupFunction;
      const client = new S3Client({
        region: destination.region,
        endpoint: endpoint.href,
        forcePathStyle: true,
        followRegionRedirects: false,
        maxAttempts: 1,
        credentials: { accessKeyId: destination.accessKeyId, secretAccessKey: destination.secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        requestHandler: {
          httpAgent: new HttpAgent({ lookup: pinned, maxSockets: 2 }),
          httpsAgent: new HttpsAgent({ lookup: pinned, maxSockets: 2 }),
          connectionTimeout: 8_000,
          requestTimeout: 10_000,
          throwOnRequestTimeout: true,
        },
      });
      try {
        await client.send(new HeadBucketCommand({ Bucket: destination.bucket }));
      } finally {
        client.destroy();
      }
      return {
        ok: true,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        message: `Connected to ${destination.provider === 'r2' ? 'Cloudflare R2' : 'S3'} bucket "${destination.bucket}".`,
      };
    }
    if (destination.type === 'sftp') {
      const message = await testSftpConnection(destination);
      return { ok: true, latencyMs: Math.max(0, Math.round(performance.now() - started)), message };
    }
    if (destination.type === 'ftp') {
      const message = await testFtpConnection(destination);
      return { ok: true, latencyMs: Math.max(0, Math.round(performance.now() - started)), message };
    }
    if (destination.type === 'gdrive') {
      let token = destination.accessToken;
      if (!token) {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: destination.refreshToken!,
            client_id: destination.clientId!,
            client_secret: destination.clientSecret!,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!tokenRes.ok) throw new Error(`Google Drive OAuth refresh failed (HTTP ${tokenRes.status}).`);
        const json = (await tokenRes.json()) as { access_token?: string };
        if (!json.access_token) throw new Error('Google Drive OAuth response missing access_token.');
        token = json.access_token;
      }
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(destination.folderId)}?fields=id,name,mimeType`,
        {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) throw new Error(`Google Drive folder check failed (HTTP ${res.status}).`);
      const folder = (await res.json()) as { id?: string; name?: string };
      return {
        ok: true,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        message: `Connected to Google Drive folder "${folder.name ?? destination.folderId}".`,
      };
    }
    // Dropbox
    let token = destination.accessToken;
    if (!token) {
      const basic = Buffer.from(`${destination.appKey}:${destination.appSecret}`).toString('base64');
      const tokenRes = await fetch('https://api.dropboxapi.com/oauth2/token', {
        method: 'POST',
        headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: destination.refreshToken! }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!tokenRes.ok) throw new Error(`Dropbox OAuth refresh failed (HTTP ${tokenRes.status}).`);
      const json = (await tokenRes.json()) as { access_token?: string };
      if (!json.access_token) throw new Error('Dropbox OAuth response missing access_token.');
      token = json.access_token;
    }
    const cleanPath = destination.path.replace(/^\/+|\/+$/g, '');
    const res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path: cleanPath ? `/${cleanPath}` : '', limit: 1 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 409) {
      return {
        ok: true,
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        message: `Dropbox token verified (folder "/${cleanPath}" will be created on first backup).`,
      };
    }
    if (!res.ok) throw new Error(`Dropbox API check failed (HTTP ${res.status}).`);
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      message: `Connected to Dropbox path "/${cleanPath}".`,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    const raw = error instanceof Error ? error.message : 'Backup storage connection test failed.';
    throw new AppError('BACKUP_TEST_FAILED', store.vault.redact(raw).slice(0, 300), 502);
  }
}

export function registerBackupProviders(app: FastifyInstance, options: BackupOptions) {
  const prefix = '/api/v1/services/:id/backup-destination';
  const authenticate = (req: Parameters<BackupOptions['serviceAccess']>[0], write = false) => {
    if (!options.session) throw new AppError('UNAUTHORIZED', 'Sign in to continue', 401);
    const auth = options.session(req, write);
    if (write && auth.user.role !== 'admin') throw new AppError('FORBIDDEN', 'Only administrators can manage backup storage profiles.', 403);
    return auth;
  };
  const canReadProfiles = (req: FastifyRequest, mutation = false) => {
    if (!options.session) throw new AppError('UNAUTHORIZED', 'Sign in to continue', 401);
    const auth = options.session(req, mutation);
    if (auth.user.role === 'admin') return { auth, isEditorOrAdmin: true };
    const writable = options.store.db.prepare(
      "SELECT 1 FROM memberships m JOIN projects p ON p.id = m.project_id WHERE m.user_id=? AND m.role='editor' AND p.deleted_at IS NULL LIMIT 1",
    ).get(auth.user.id);
    return { auth, isEditorOrAdmin: Boolean(writable) };
  };

  app.get('/api/v1/backup-storage', async (req) => {
    const { isEditorOrAdmin } = canReadProfiles(req, false);
    if (!isEditorOrAdmin) return { profiles: [] };
    const usageMap = collectProfileUsage(options.store);
    return {
      profiles: (options.store.db.prepare('SELECT * FROM backup_storage_profiles WHERE active=1 ORDER BY name,id').all() as ProfileRow[]).map((row) => publicProfile(options.store, row, usageMap)),
    };
  });

  const destinationUnion = z.union([z.object({ type: z.literal('local') }).strict(), remoteDestinationSchema]);
  const profileSchema = z.object({ name: z.string().trim().min(1).max(80), destination: destinationUnion }).strict();

  const saveProfile = async (req: FastifyRequest, id: string, create: boolean) => {
    const { store } = options;
    const auth = authenticate(req, true);
    let body = req.body;
    if (!create && body && typeof body === 'object' && 'destination' in body) {
      body = { ...body, destination: mergeSavedCredentials(store, id, (body as { destination: unknown }).destination) };
    }

    const input = profileSchema.parse(body);
    if (!create && !store.db.prepare('SELECT 1 FROM backup_storage_profiles WHERE id=? AND active=1').get(id)) throw new AppError('NOT_FOUND', 'Backup storage profile not found.', 404);
    authenticate(req, true);
    if (input.destination.type !== 'local') {
      options.entitlements?.requireFeature('remote_backups');
      try {
        await validateDestination(input.destination);
      } catch (error) {
        throw new AppError('BACKUP_ENDPOINT', error instanceof Error ? error.message : 'Invalid backup storage destination.', 400);
      }
    }
    if (!create && !store.db.prepare('SELECT 1 FROM backup_storage_profiles WHERE id=? AND active=1').get(id)) throw new AppError('NOT_FOUND', 'Backup storage profile not found.', 404);
    return store.db.transaction(() => {
      const now = new Date().toISOString();
      const reference = input.destination.type !== 'local' ? store.vault.put(JSON.stringify({ kind: 'backup-global-v1', destination: input.destination })) : null;
      store.db.prepare('INSERT INTO backup_storage_profiles(id,name,destination_ref,updated_at,active) VALUES (?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET name=excluded.name,destination_ref=excluded.destination_ref,updated_at=excluded.updated_at').run(id, input.name, reference, now);

      // Propagate updated profile destination/credentials to linked volume schedules
      // (database backup schedules resolve active profiles dynamically on enqueue).
      if (!create) {
        const hasVolumeTable = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='volume_backup_settings'").get();
        if (hasVolumeTable) {
          const linkedVolumes = store.db.prepare('SELECT service_id, mount_target FROM volume_backup_settings WHERE profile_id=?').all(id) as Array<{ service_id: string; mount_target: string }>;
          for (const vol of linkedVolumes) {
            const volRef = input.destination.type === 'local'
              ? null
              : store.putBackupDestinationSecret(vol.service_id, JSON.stringify({ kind: 'backup-storage-v1', serviceId: vol.service_id, destination: input.destination }));
            store.db.prepare('UPDATE volume_backup_settings SET destination_ref=?, updated_at=? WHERE service_id=? AND mount_target=?').run(volRef, now, vol.service_id, vol.mount_target);
          }
        }
      }

      store.recordAudit(auth.user.id, 'backup.storage.saved', id);
      return { profile: publicProfile(store, store.db.prepare('SELECT * FROM backup_storage_profiles WHERE id=?').get(id) as ProfileRow) };
    }).immediate();
  };

  app.post('/api/v1/backup-storage', async (req, reply) => reply.code(201).send(await saveProfile(req, snowflakeId(), true)));
  app.put<{ Params: { profileId: string } }>('/api/v1/backup-storage/:profileId', async (req) => saveProfile(req, entityIdSchema.parse(req.params.profileId), false));
  app.delete<{ Params: { profileId: string } }>('/api/v1/backup-storage/:profileId', async (req) => {
    const auth = authenticate(req, true);
    const id = entityIdSchema.parse(req.params.profileId);
    options.store.db.transaction(() => {
      options.store.db.prepare('UPDATE backup_storage_profiles SET active=0 WHERE id=?').run(id);
      options.store.recordAudit(auth.user.id, 'backup.storage.removed', id);
    }).immediate();
    return { success: true };
  });

  const handleAdHocTest = async (req: FastifyRequest) => {
    authenticate(req, true);
    const body = req.body;
    let rawDestination: unknown = body;
    let profileId: string | undefined;
    if (body && typeof body === 'object' && 'destination' in body) {
      const wrapped = z.object({ destination: z.unknown(), profileId: entityIdSchema.optional() }).strict().parse(body);
      rawDestination = wrapped.destination;
      profileId = wrapped.profileId;
    }
    if (profileId) {
      rawDestination = mergeSavedCredentials(options.store, profileId, rawDestination);
    }
    const destination = destinationUnion.parse(rawDestination);
    return testBackupDestination(options.store, destination);
  };

  const handleSavedProfileTest = async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const { auth, isEditorOrAdmin } = canReadProfiles(req, true);
    if (!isEditorOrAdmin) {
      throw new AppError('FORBIDDEN', 'You do not have permission to test backup destinations.', 403);
    }
    const id = entityIdSchema.parse(req.params.id);
    const row = options.store.db.prepare('SELECT * FROM backup_storage_profiles WHERE id=? AND active=1').get(id) as ProfileRow | undefined;
    if (!row) throw new AppError('NOT_FOUND', 'Backup storage profile not found.', 404);
    let destination: RemoteBackupDestination | { type: 'local' } = profileDestination(options.store, row) ?? { type: 'local' };
    if (req.body && typeof req.body === 'object' && 'destination' in req.body) {
      if (auth.user.role !== 'admin') {
        throw new AppError('FORBIDDEN', 'Only administrators can test modified profile destinations.', 403);
      }
      const wrapped = z.object({ destination: z.unknown() }).strict().parse(req.body);
      destination = destinationUnion.parse(mergeSavedCredentials(options.store, id, wrapped.destination));
    }
    return testBackupDestination(options.store, destination);
  };

  for (const base of ['/api/v1/backup-storage', '/api/v1/settings/backup-destinations'] as const) {
    app.post(`${base}/test`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, handleAdHocTest);
    app.post<{ Params: { id: string } }>(`${base}/:id/test`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, handleSavedProfileTest);
  }

  app.post<{ Params: { id: string } }>(`${prefix}/test`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { service } = options.serviceAccess(req, req.params.id, true);
    const body = z.object({ profileId: entityIdSchema.nullable().optional() }).strict().parse(req.body ?? {});
    let destination: RemoteBackupDestination | { type: 'local' } = { type: 'local' };
    if (body.profileId !== undefined) {
      if (body.profileId !== null) {
        const resolved = resolveActiveProfileDestination(options.store, body.profileId);
        if (resolved === undefined) throw new AppError('BACKUP_PROFILE_NOT_FOUND', 'Choose an available backup storage profile.', 400);
        destination = resolved ?? { type: 'local' };
      }
    } else {
      const setting = options.store.db.prepare('SELECT destination_ref, profile_id FROM database_backup_settings WHERE service_id=?').get(service.id) as { destination_ref: string | null; profile_id: string | null } | undefined;
      const activeDest = setting?.profile_id ? resolveActiveProfileDestination(options.store, setting.profile_id) : undefined;
      if (activeDest !== undefined) destination = activeDest ?? { type: 'local' };
      else if (setting?.destination_ref) destination = loadBackupDestination(options.store, service.id, setting.destination_ref);
    }
    return testBackupDestination(options.store, destination);
  });

  app.post<{ Params: { id: string } }>('/api/v1/services/:id/volume-backup-destination/test', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { service } = options.serviceAccess(req, req.params.id, true);
    const body = z.object({
      mountTarget: z.string().min(2).max(255).startsWith('/'),
      profileId: entityIdSchema.nullable().optional(),
    }).strict().parse(req.body ?? {});
    let destination: RemoteBackupDestination | { type: 'local' } = { type: 'local' };
    if (body.profileId !== undefined) {
      if (body.profileId !== null) {
        const resolved = resolveActiveProfileDestination(options.store, body.profileId);
        if (resolved === undefined) throw new AppError('BACKUP_PROFILE_NOT_FOUND', 'Choose an available backup storage profile.', 400);
        destination = resolved ?? { type: 'local' };
      }
    } else {
      const hasVolumeTable = options.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='volume_backup_settings'").get();
      if (hasVolumeTable) {
        const setting = options.store.db.prepare('SELECT destination_ref, profile_id FROM volume_backup_settings WHERE service_id=? AND mount_target=?').get(service.id, body.mountTarget) as { destination_ref: string | null; profile_id: string | null } | undefined;
        const activeDest = setting?.profile_id ? resolveActiveProfileDestination(options.store, setting.profile_id) : undefined;
        if (activeDest !== undefined) destination = activeDest ?? { type: 'local' };
        else if (setting?.destination_ref) destination = loadBackupDestination(options.store, service.id, setting.destination_ref);
      }
    }
    return testBackupDestination(options.store, destination);
  });

  app.get<{ Params: { id: string } }>(prefix, async (req) => {
    const { service } = options.serviceAccess(req, req.params.id);
    return currentBackupSelection(options.store, service.id);
  });

  app.put<{ Params: { id: string } }>(prefix, async (req) => {
    const { service, auth } = options.serviceAccess(req, req.params.id, true);
    const { store } = options;
    if (!['postgres', 'mariadb', 'redis', 'mysql', 'mongodb'].includes(service.kind ?? '')) throw new AppError('BACKUP_DATABASE_REQUIRED', 'Backup storage is available for managed databases.', 400);
    if (req.body && typeof req.body === 'object' && 'profileId' in req.body) {
      const { profileId } = z.object({ profileId: entityIdSchema.nullable() }).strict().parse(req.body);
      const profile = profileId ? store.db.prepare('SELECT * FROM backup_storage_profiles WHERE id=? AND active=1').get(profileId) as ProfileRow | undefined : undefined;
      if (profileId && !profile) throw new AppError('BACKUP_PROFILE_NOT_FOUND', 'Choose an available backup storage profile.', 400);
      const destination = profile ? profileDestination(store, profile) : null;
      store.db.transaction(() => {
        const now = new Date().toISOString();
        const reference = destination ? store.putBackupDestinationSecret(service.id, JSON.stringify({ kind: 'backup-storage-v1', serviceId: service.id, destination })) : null;
        store.db.prepare(`INSERT INTO database_backup_settings (service_id,actor_id,enabled,cron,retention,last_tick,updated_at,destination_ref,profile_id) VALUES (?,?,0,'0 2 * * *',7,?,?,?,?) ON CONFLICT(service_id) DO UPDATE SET destination_ref=excluded.destination_ref,profile_id=excluded.profile_id,updated_at=excluded.updated_at`).run(service.id, auth.user.id, now.slice(0, 16), now, reference, profileId);
        store.recordAudit(auth.user.id, 'database.backup.destination', service.id);
      }).immediate();
      return currentBackupSelection(store, service.id);
    }
    const destination = destinationUnion.parse(req.body);
    if (destination.type !== 'local') {
      try {
        await validateDestination(destination);
      } catch (error) {
        throw new AppError('BACKUP_ENDPOINT', error instanceof Error ? error.message : 'Invalid backup endpoint.', 400);
      }
    }
    options.serviceAccess(req, req.params.id, true);
    store.db.transaction(() => {
      const now = new Date().toISOString();
      const reference = destination.type === 'local' ? null : store.putBackupDestinationSecret(service.id, JSON.stringify({ kind: 'backup-storage-v1', serviceId: service.id, destination }));
      store.db.prepare(`INSERT INTO database_backup_settings (service_id,actor_id,enabled,cron,retention,last_tick,updated_at,destination_ref) VALUES (?,?,0,'0 2 * * *',7,?,?,?) ON CONFLICT(service_id) DO UPDATE SET destination_ref=excluded.destination_ref,profile_id=NULL,updated_at=excluded.updated_at`).run(service.id, auth.user.id, now.slice(0, 16), now, reference);
      store.recordAudit(auth.user.id, 'database.backup.destination', service.id);
    }).immediate();
    return { destination: currentBackupDestination(store, service.id) };
  });
}
