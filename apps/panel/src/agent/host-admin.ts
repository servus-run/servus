import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type Docker from 'dockerode';
import { z } from 'zod';
import type {
  AgentHostStorageResponse,
  AgentStorageContainer,
  AgentStorageVolume,
  DockerDiskUsage,
  DockerEventSeverity,
  DockerPruneRequest,
  DockerPruneResult,
  DockerRuntimeEvent,
} from '../shared/host-admin.js';
import type { SecretVault } from '../shared/secrets.js';
import type { AgentMaintenanceGate } from './maintenance.js';

const OWNER = 'self-hosted-panel';
const MAX_ACTIVE_EVENT_STREAMS = 20;
const MAX_EVENT_LINE_BYTES = 65_536;
const BIND_MEASURE_MAX_ENTRIES = 5_000;
const BIND_MEASURE_BUDGET_MS = 2_000;
const EVENT_ATTR_ALLOWLIST = [
  'image',
  'name',
  'exitCode',
  'signal',
  'execID',
  'execDuration',
  'type',
  'driver',
  'scope',
  'container',
  'com.docker.swarm.service.name',
  'com.docker.swarm.task.name',
  'panel.compose.service',
] as const;

const pruneSchema = z.object({
  danglingImages: z.boolean().optional(),
  unusedImages: z.boolean().optional(),
  buildCache: z.boolean().optional(),
  stoppedContainers: z.boolean().optional(),
}).strict().refine(
  (v) => Boolean(v.danglingImages || v.unusedImages || v.buildCache || v.stoppedContainers),
  'Select at least one Docker resource category to prune',
);

interface RawDockerDfMount {
  Type?: string;
  Name?: string;
  Source?: string;
  Destination?: string;
}

interface RawDockerDf {
  Images?: Array<{ Id?: string; RepoTags?: string[] | null; Size?: number; Containers?: number; Created?: number }>;
  Containers?: Array<{
    Id?: string;
    Names?: string[];
    State?: string;
    SizeRw?: number;
    Labels?: Record<string, string> | null;
    Mounts?: RawDockerDfMount[] | null;
  }>;
  Volumes?: Array<{
    Name?: string;
    Mountpoint?: string;
    Labels?: Record<string, string> | null;
    UsageData?: { Size?: number; RefCount?: number } | null;
  }>;
  BuildCache?: Array<{ Size?: number; InUse?: boolean }>;
}

function buildDockerDiskUsage(df: RawDockerDf): DockerDiskUsage {
  const rawImages = df.Images ?? [];
  let imagesTotal = 0;
  let imagesReclaimable = 0;
  const items = rawImages
    .map((img) => {
      const sizeBytes = Math.max(0, Number(img.Size ?? 0));
      const inUse = Number(img.Containers ?? 0) > 0;
      imagesTotal += sizeBytes;
      if (!inUse) imagesReclaimable += sizeBytes;
      const createdSec = Number(img.Created ?? 0);
      return {
        id: String(img.Id ?? '').replace(/^sha256:/, '').slice(0, 12),
        tags: (img.RepoTags ?? []).filter((t) => t && t !== '<none>:<none>'),
        sizeBytes,
        inUse,
        createdAt: createdSec > 0 ? new Date(createdSec * 1000).toISOString() : new Date().toISOString(),
      };
    })
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .slice(0, 25);

  const rawContainers = df.Containers ?? [];
  let runningCount = 0;
  let stoppedCount = 0;
  let containersTotal = 0;
  let containersReclaimable = 0;
  for (const c of rawContainers) {
    const size = Math.max(0, Number(c.SizeRw ?? 0));
    containersTotal += size;
    if (c.State === 'running') runningCount++;
    else {
      stoppedCount++;
      containersReclaimable += size;
    }
  }

  const rawVolumes = df.Volumes ?? [];
  let activeVolumes = 0;
  let volumesTotal = 0;
  for (const v of rawVolumes) {
    const size = Math.max(0, Number(v.UsageData?.Size ?? 0));
    volumesTotal += size;
    if (Number(v.UsageData?.RefCount ?? 0) > 0) activeVolumes++;
  }

  const rawCache = df.BuildCache ?? [];
  let cacheTotal = 0;
  let cacheReclaimable = 0;
  for (const b of rawCache) {
    const size = Math.max(0, Number(b.Size ?? 0));
    cacheTotal += size;
    if (!b.InUse) cacheReclaimable += size;
  }

  return {
    sampledAt: new Date().toISOString(),
    images: { count: rawImages.length, totalSizeBytes: imagesTotal, reclaimableBytes: imagesReclaimable, items },
    containers: { count: rawContainers.length, runningCount, stoppedCount, totalSizeBytes: containersTotal, reclaimableBytes: containersReclaimable },
    volumes: { count: rawVolumes.length, activeCount: activeVolumes, totalSizeBytes: volumesTotal },
    buildCache: { count: rawCache.length, totalSizeBytes: cacheTotal, reclaimableBytes: cacheReclaimable },
    totalBytes: imagesTotal + containersTotal + volumesTotal + cacheTotal,
    totalReclaimableBytes: imagesReclaimable + containersReclaimable + cacheReclaimable,
  };
}

function isInsideManagedBindRoot(sourcePath: string, managedRoot: string): string | null {
  const resolved = resolve(sourcePath);
  const rel = relative(managedRoot, resolved);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return resolved;
}

async function measureManagedBindDir(
  sourcePath: string,
  managedRoot: string,
  budget: { deadlineMs: number; remainingEntries: number },
): Promise<number | undefined> {
  const safePath = isInsideManagedBindRoot(sourcePath, managedRoot);
  if (!safePath) return undefined;
  if (Date.now() > budget.deadlineMs || budget.remainingEntries <= 0) return undefined;

  let total = 0;
  const queue: string[] = [safePath];
  try {
    while (queue.length > 0) {
      if (Date.now() > budget.deadlineMs || budget.remainingEntries <= 0) return undefined;
      const current = queue.pop()!;
      budget.remainingEntries--;
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) continue;
      if (stat.isFile()) {
        total += stat.size;
        continue;
      }
      if (!stat.isDirectory()) continue;
      const entries = await readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        if (Date.now() > budget.deadlineMs || budget.remainingEntries <= 0) return undefined;
        if (entry.isSymbolicLink()) continue;
        const childPath = join(current, entry.name);
        if (entry.isDirectory()) {
          queue.push(childPath);
        } else if (entry.isFile()) {
          budget.remainingEntries--;
          const childStat = await lstat(childPath);
          if (!childStat.isSymbolicLink() && childStat.isFile()) {
            total += childStat.size;
          }
        }
      }
    }
    return total;
  } catch {
    return undefined;
  }
}

function extractOwnerMetadata(labels: Record<string, string> | null | undefined): {
  serviceId?: string;
  workloadId?: string;
  projectId?: string;
} {
  if (!labels || labels['panel.owner'] !== OWNER) return {};
  const swarmName = labels['com.docker.swarm.service.name'];
  const swarmServiceId =
    typeof swarmName === 'string' && swarmName.startsWith('panel-app-')
      ? swarmName.slice('panel-app-'.length)
      : undefined;
  const serviceId = labels['panel.service'] || labels['panel.restore.service'] || swarmServiceId || undefined;
  const workloadId = labels['panel.workload'] || undefined;
  const projectId = labels['panel.project'] || undefined;
  return {
    ...(serviceId ? { serviceId } : {}),
    ...(workloadId ? { workloadId } : {}),
    ...(projectId ? { projectId } : {}),
  };
}

export async function collectDockerDiskUsage(docker: Docker): Promise<DockerDiskUsage> {
  const df = (await docker.df()) as RawDockerDf;
  return buildDockerDiskUsage(df);
}

/** Collect Docker disk usage alongside volume/container ownership attribution for Monitor storage breakdown. */
export async function collectHostStorage(
  docker: Docker,
  options?: { managedBindRoot?: string },
): Promise<AgentHostStorageResponse> {
  const df = (await docker.df()) as RawDockerDf;
  const usage = buildDockerDiskUsage(df);
  const managedRoot = resolve(options?.managedBindRoot ?? process.env.PANEL_MANAGED_BIND_ROOT ?? '/var/lib/panel/mounts');
  const budget = { deadlineMs: Date.now() + BIND_MEASURE_BUDGET_MS, remainingEntries: BIND_MEASURE_MAX_ENTRIES };

  const volumeMountMeta = new Map<
    string,
    { serviceId?: string; workloadId?: string; projectId?: string; mountTarget?: string }
  >();

  const containers: AgentStorageContainer[] = [];
  for (const c of df.Containers ?? []) {
    const id = String(c.Id ?? '').replace(/^sha256:/, '').slice(0, 12);
    const rawName = c.Names?.[0]?.replace(/^\//, '');
    const name = rawName || id || 'container';
    const ownerMeta = extractOwnerMetadata(c.Labels);
    const volumeNames: string[] = [];
    const bindMounts: Array<{ source: string; destination: string; sizeBytes?: number }> = [];

    for (const mount of c.Mounts ?? []) {
      if (mount.Type === 'volume' && mount.Name) {
        volumeNames.push(mount.Name);
        if ((ownerMeta.serviceId || ownerMeta.workloadId) && !volumeMountMeta.has(mount.Name)) {
          volumeMountMeta.set(mount.Name, {
            ...ownerMeta,
            ...(mount.Destination ? { mountTarget: mount.Destination } : {}),
          });
        }
      } else if (mount.Type === 'bind' && mount.Source && mount.Destination) {
        const sizeBytes = await measureManagedBindDir(mount.Source, managedRoot, budget);
        bindMounts.push({
          source: mount.Source,
          destination: mount.Destination,
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        });
      }
    }

    containers.push({
      id,
      name,
      state: String(c.State ?? 'unknown'),
      sizeRwBytes: Math.max(0, Number(c.SizeRw ?? 0)),
      ...ownerMeta,
      volumeNames,
      bindMounts,
    });
  }

  const volumes: AgentStorageVolume[] = (df.Volumes ?? []).map((v) => {
    const name = String(v.Name ?? '');
    const labelMeta = extractOwnerMetadata(v.Labels);
    const mountMeta = volumeMountMeta.get(name);
    const serviceId = labelMeta.serviceId ?? mountMeta?.serviceId;
    const workloadId = labelMeta.workloadId ?? mountMeta?.workloadId;
    const projectId = labelMeta.projectId ?? mountMeta?.projectId;
    const mountTarget = mountMeta?.mountTarget;

    return {
      name,
      mountpoint: String(v.Mountpoint ?? (name ? `/var/lib/docker/volumes/${name}/_data` : '')),
      sizeBytes: Math.max(0, Number(v.UsageData?.Size ?? 0)),
      refCount: Math.max(0, Number(v.UsageData?.RefCount ?? 0)),
      ...(serviceId ? { serviceId } : {}),
      ...(workloadId ? { workloadId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(mountTarget ? { mountTarget } : {}),
    };
  });

  return { usage, volumes, containers };
}

function classifyDockerEventSeverity(actionName: string, actionDetail: string, exitCode?: string): DockerEventSeverity {
  const lower = actionName.toLowerCase();
  const detailLower = actionDetail.toLowerCase();
  if (
    lower === 'oom' ||
    lower === 'kill' ||
    (lower === 'die' && exitCode !== undefined && exitCode !== '' && exitCode !== '0') ||
    (lower === 'health_status' && detailLower.includes('unhealthy'))
  ) {
    return 'error';
  }
  if (
    lower === 'stop' ||
    lower === 'die' ||
    lower === 'pause' ||
    lower === 'disconnect' ||
    lower === 'destroy' ||
    lower === 'delete' ||
    lower === 'remove' ||
    lower === 'prune' ||
    lower === 'unmount' ||
    lower === 'restart'
  ) {
    return 'warning';
  }
  if (
    lower === 'start' ||
    lower === 'create' ||
    lower === 'unpause' ||
    lower === 'connect' ||
    lower === 'mount' ||
    lower === 'pull' ||
    (lower === 'health_status' && detailLower.includes('healthy'))
  ) {
    return 'success';
  }
  return 'info';
}

/** Normalize and redact a raw Docker Engine event payload into a stable DockerRuntimeEvent. */
export function normalizeDockerEvent(
  raw: Record<string, unknown>,
  seq: number,
  redact?: (text: string) => string,
): DockerRuntimeEvent | null {
  const safeRedact = (value: string) => (redact ? redact(value) : value);
  const rawAction =
    typeof raw.Action === 'string'
      ? raw.Action.trim()
      : typeof raw.status === 'string'
        ? raw.status.trim()
        : '';
  const type = typeof raw.Type === 'string' && raw.Type.trim() ? raw.Type.trim() : rawAction ? 'container' : '';
  if (!type || !rawAction) return null;

  let timeMs: number;
  if (typeof raw.timeNano === 'number' && Number.isFinite(raw.timeNano) && raw.timeNano > 0) {
    timeMs = Math.floor(raw.timeNano / 1e6);
  } else if (typeof raw.time === 'number' && Number.isFinite(raw.time) && raw.time > 0) {
    timeMs = Math.floor(raw.time * 1000);
  } else {
    timeMs = Date.now();
  }

  const colonIdx = rawAction.indexOf(':');
  const rawActionName = (colonIdx >= 0 ? rawAction.slice(0, colonIdx) : rawAction).trim();
  const rawActionDetail = colonIdx >= 0 ? rawAction.slice(colonIdx + 1).trim() : '';

  const actorObj =
    raw.Actor && typeof raw.Actor === 'object' ? (raw.Actor as { ID?: unknown; Attributes?: unknown }) : undefined;
  const rawAttrs =
    actorObj?.Attributes && typeof actorObj.Attributes === 'object'
      ? (actorObj.Attributes as Record<string, unknown>)
      : {};

  const attrStr = (key: string): string | undefined => {
    const val = rawAttrs[key];
    if (typeof val === 'string') return val;
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    return undefined;
  };

  const rawActorId = typeof actorObj?.ID === 'string' ? actorObj.ID : typeof raw.id === 'string' ? raw.id : '';
  const actorId = /^[a-f0-9]{64}$/i.test(rawActorId) ? rawActorId.slice(0, 12) : rawActorId.slice(0, 64);

  const rawActorName =
    attrStr('name') ||
    attrStr('com.docker.swarm.service.name') ||
    (typeof raw.from === 'string' ? raw.from : undefined) ||
    attrStr('image');

  const exitCode = attrStr('exitCode');
  const severity = classifyDockerEventSeverity(rawActionName, rawActionDetail, exitCode);

  const owned = attrStr('panel.owner') === OWNER;
  const swarmName = attrStr('com.docker.swarm.service.name');
  const swarmServiceId =
    swarmName && swarmName.startsWith('panel-app-') ? swarmName.slice('panel-app-'.length) : undefined;
  const serviceId = owned
    ? attrStr('panel.service') || attrStr('panel.restore.service') || swarmServiceId || undefined
    : undefined;
  const workloadId = owned ? attrStr('panel.workload') || undefined : undefined;
  const projectId = owned ? attrStr('panel.project') || undefined : undefined;

  const attributes: Record<string, string> = {};
  for (const key of EVENT_ATTR_ALLOWLIST) {
    const val = attrStr(key);
    if (val !== undefined && val !== '') {
      attributes[key] = safeRedact(val).slice(0, 400);
    }
  }

  const redactedAction = safeRedact(rawAction);
  const redactedActionName = safeRedact(rawActionName);
  const redactedActionDetail = rawActionDetail ? safeRedact(rawActionDetail) : undefined;
  const redactedActorName = rawActorName ? safeRedact(rawActorName) : undefined;

  return {
    id: `${timeMs}-${seq}`,
    time: new Date(timeMs).toISOString(),
    timeMs,
    type,
    action: redactedAction,
    actionName: redactedActionName,
    ...(redactedActionDetail ? { actionDetail: redactedActionDetail } : {}),
    severity,
    actorId,
    ...(redactedActorName ? { actorName: redactedActorName } : {}),
    ...(projectId ? { projectId } : {}),
    ...(serviceId ? { serviceId } : {}),
    ...(workloadId ? { workloadId } : {}),
    attributes,
  };
}

export async function pruneDockerResources(docker: Docker, options: DockerPruneRequest): Promise<DockerPruneResult> {
  let imagesDeleted = 0;
  let containersDeleted = 0;
  let buildCacheReclaimedBytes = 0;
  let totalReclaimedBytes = 0;

  if (options.stoppedContainers) {
    const res = (await docker.pruneContainers()) as { ContainersDeleted?: string[] | null; SpaceReclaimed?: number };
    containersDeleted += res.ContainersDeleted?.length ?? 0;
    totalReclaimedBytes += Math.max(0, Number(res.SpaceReclaimed ?? 0));
  }

  if (options.unusedImages || options.danglingImages) {
    // dangling=false prunes all unused images; dangling=true prunes only untagged dangling layers
    const filters = options.unusedImages ? { dangling: ['false'] } : { dangling: ['true'] };
    const res = (await docker.pruneImages({ filters })) as { ImagesDeleted?: Array<{ Deleted?: string; Untagged?: string }> | null; SpaceReclaimed?: number };
    imagesDeleted += res.ImagesDeleted?.length ?? 0;
    totalReclaimedBytes += Math.max(0, Number(res.SpaceReclaimed ?? 0));
  }

  if (options.buildCache) {
    const res = (await docker.pruneBuilder()) as { SpaceReclaimed?: number };
    const reclaimed = Math.max(0, Number(res.SpaceReclaimed ?? 0));
    buildCacheReclaimedBytes += reclaimed;
    totalReclaimedBytes += reclaimed;
  }

  return {
    imagesDeleted,
    containersDeleted,
    buildCacheReclaimedBytes,
    totalReclaimedBytes,
    completedAt: new Date().toISOString(),
  };
}

export function registerHostAdminAgent(
  app: FastifyInstance,
  options: {
    getDocker: () => Docker | undefined;
    vault?: SecretVault;
    maintenance?: AgentMaintenanceGate;
  },
) {
  const activeEventStreams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of [...activeEventStreams]) close();
  });

  app.get('/host/docker/usage', async (_req, reply) => {
    const docker = options.getDocker();
    if (!docker) return reply.code(503).send({ error: { code: 'RUNTIME_UNAVAILABLE', message: 'Docker runtime is unavailable.' } });
    return collectDockerDiskUsage(docker);
  });

  app.get('/host/docker/storage', async (_req, reply) => {
    const docker = options.getDocker();
    if (!docker) return reply.code(503).send({ error: { code: 'RUNTIME_UNAVAILABLE', message: 'Docker runtime is unavailable.' } });
    return collectHostStorage(docker);
  });

  app.get<{ Querystring: { since?: string } }>('/host/docker/events/stream', async (req, reply) => {
    const docker = options.getDocker();
    if (!docker) {
      return reply.code(503).send({ error: { code: 'RUNTIME_UNAVAILABLE', message: 'Docker runtime is unavailable.' } });
    }
    const release = options.maintenance?.admit();
    if (options.maintenance && !release) {
      return reply.code(503).send({ error: { code: 'MAINTENANCE', message: 'Agent is draining.' } });
    }
    if (activeEventStreams.size >= MAX_ACTIVE_EVENT_STREAMS) {
      release?.();
      return reply.code(429).send({ error: { code: 'TOO_MANY_STREAMS', message: 'Too many active Docker event streams.' } });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let since = nowSec - 300;
    if (req.query.since !== undefined) {
      if (!/^\d{9,12}$/.test(req.query.since)) {
        release?.();
        return reply.code(400).send({ error: { code: 'INVALID_SINCE', message: 'Invalid Docker events cursor.' } });
      }
      since = Math.max(nowSec - 3600, Math.min(nowSec, Number(req.query.since)));
    }

    let dockerStream: NodeJS.ReadableStream;
    try {
      dockerStream = await docker.getEvents({ since });
    } catch {
      release?.();
      return reply.code(503).send({ error: { code: 'RUNTIME_UNAVAILABLE', message: 'Unable to subscribe to Docker events.' } });
    }

    reply.hijack();
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');
    reply.raw.flushHeaders();
    reply.raw.write(': connected\n\n');

    let closed = false;
    let seq = 0;
    let buffer = '';
    const redact = options.vault ? (text: string) => options.vault!.redact(text) : undefined;

    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      activeEventStreams.delete(close);
      unregisterDrain?.();
      const destroyable = dockerStream as { destroy?: () => void };
      if (typeof destroyable.destroy === 'function') {
        try { destroyable.destroy(); } catch { /* ignore */ }
      }
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        try { reply.raw.end(); } catch { /* ignore */ }
      }
      release?.();
    };

    const unregisterDrain = options.maintenance?.registerCloser(close);
    activeEventStreams.add(close);

    const heartbeat = setInterval(() => {
      if (closed || reply.raw.destroyed || reply.raw.writableEnded) {
        close();
        return;
      }
      try {
        reply.raw.write(': heartbeat\n\n');
      } catch {
        close();
      }
    }, 15_000);
    heartbeat.unref();

    dockerStream.on('data', (chunk: Buffer | string) => {
      if (closed) return;
      buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (buffer.length > MAX_EVENT_LINE_BYTES) {
        const lastNewline = buffer.lastIndexOf('\n');
        buffer = lastNewline >= 0 ? buffer.slice(lastNewline + 1) : '';
      }
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          const event = normalizeDockerEvent(parsed as Record<string, unknown>, ++seq, redact);
          if (!event || closed || reply.raw.destroyed || reply.raw.writableEnded) continue;
          reply.raw.write(`id: ${Math.floor(event.timeMs / 1000)}\ndata: ${JSON.stringify(event)}\n\n`);
        } catch {
          /* skip malformed event frame */
        }
      }
    });

    dockerStream.on('end', close);
    dockerStream.on('error', () => {
      if (!closed && !reply.raw.destroyed && !reply.raw.writableEnded) {
        try {
          reply.raw.write('event: unavailable\ndata: {"message":"Docker event stream interrupted"}\n\n');
        } catch {
          /* ignore */
        }
      }
      close();
    });
    req.raw.on('close', close);
    reply.raw.on('close', close);
  });

  app.post('/host/docker/prune', async (req, reply) => {
    const parsed = pruneSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_PRUNE', message: 'Select at least one Docker resource category to prune.' } });
    const docker = options.getDocker();
    if (!docker) return reply.code(503).send({ error: { code: 'RUNTIME_UNAVAILABLE', message: 'Docker runtime is unavailable.' } });
    const release = options.maintenance?.admit();
    if (options.maintenance && !release) return reply.code(503).send({ error: { code: 'MAINTENANCE', message: 'Agent is draining.' } });
    try {
      return await pruneDockerResources(docker, parsed.data);
    } finally {
      release?.();
    }
  });
}
