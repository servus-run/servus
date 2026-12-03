import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentRequestError, agentStream as defaultAgentStream, type agentRequest } from '../agent/client.js';
import type {
  AgentHostStorageResponse,
  DockerDiskUsage,
  DockerPruneResult,
  DockerRuntimeEvent,
  HostAuditEvent,
  MonitorServiceStorageItem,
  MonitorStoragePath,
  MonitorStorageResponse,
} from '../shared/host-admin.js';
import type { User } from '../shared/types.js';
import { AppError } from './errors.js';
import type { MaintenanceGate } from './maintenance.js';
import type { Store } from './store.js';

interface HostAdminOptions {
  store: Store;
  administrator: (req: FastifyRequest, mutation?: boolean) => User;
  agentConnection?: { socketPath: string; token: string };
  runtimeRequest: typeof agentRequest;
  runtimeStream?: typeof defaultAgentStream;
  maintenance?: MaintenanceGate;
  onReadOnlyStream?: (req: FastifyRequest) => void;
}

const pruneBodySchema = z.object({
  danglingImages: z.boolean().optional(),
  unusedImages: z.boolean().optional(),
  buildCache: z.boolean().optional(),
  stoppedContainers: z.boolean().optional(),
}).strict().refine(
  (v) => Boolean(v.danglingImages || v.unusedImages || v.buildCache || v.stoppedContainers),
  'Select at least one Docker resource category to prune',
);

const sinceSchema = z.string().regex(/^\d{9,12}$/);

interface ComposeSummaryRow {
  id: string;
  project_id: string;
  name: string;
  state: string;
}

interface StorageBucket {
  item: MonitorServiceStorageItem;
  seenBindSources: Set<string>;
  containerNames: string[];
}

function loadComposeRows(store: Store): ComposeSummaryRow[] {
  try {
    return store.db
      .prepare('SELECT id, project_id, name, state FROM compose_workloads WHERE deleted_at IS NULL ORDER BY name ASC')
      .all() as ComposeSummaryRow[];
  } catch {
    return [];
  }
}

export function registerHostAdmin(app: FastifyInstance, options: HostAdminOptions) {
  const { store, administrator, runtimeRequest } = options;
  const runtimeStream = options.runtimeStream ?? defaultAgentStream;
  const activeEventStreams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of [...activeEventStreams]) close();
  });

  app.get('/api/v1/host/docker/usage', async (req) => {
    administrator(req);
    return runtimeRequest<DockerDiskUsage>('/host/docker/usage', undefined, { ...options.agentConnection, timeoutMs: 20_000 });
  });

  app.get('/api/v1/monitor/storage', async (req): Promise<MonitorStorageResponse> => {
    const actor = administrator(req);
    let storage: AgentHostStorageResponse;
    try {
      storage = await runtimeRequest<AgentHostStorageResponse>('/host/docker/storage', undefined, {
        ...options.agentConnection,
        timeoutMs: 25_000,
      });
    } catch (error) {
      if (error instanceof AgentRequestError && (error.statusCode === 404 || error.statusCode === 405 || error.statusCode === 501)) {
        const usage = await runtimeRequest<DockerDiskUsage>('/host/docker/usage', undefined, {
          ...options.agentConnection,
          timeoutMs: 20_000,
        });
        storage = { usage, volumes: [], containers: [] };
      } else {
        throw error;
      }
    }

    const projects = store.listProjects(actor);
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const visibleServices = store.listServices().filter((s) => projectMap.has(s.projectId));
    const visibleCompose = loadComposeRows(store).filter((c) => projectMap.has(c.project_id));

    const buckets = new Map<string, StorageBucket>();
    const createUnmanagedBucket = (
      id: string,
      serviceKind: 'volume' | 'container',
      serviceName: string,
      state: string,
    ): StorageBucket => {
      const bucket: StorageBucket = {
        item: {
          id,
          kind: 'unmanaged',
          serviceKind,
          projectId: null,
          projectName: 'Host / external',
          serviceName,
          state,
          totalBytes: 0,
          volumesBytes: 0,
          containersBytes: 0,
          bindBytes: 0,
          volumeCount: 0,
          containerCount: 0,
          primaryPath: '—',
          paths: [],
        },
        seenBindSources: new Set(),
        containerNames: [],
      };
      buckets.set(id, bucket);
      return bucket;
    };

    for (const svc of visibleServices) {
      const project = projectMap.get(svc.projectId)!;
      buckets.set(`service:${svc.id}`, {
        item: {
          id: svc.id,
          kind: 'service',
          serviceKind: svc.kind ?? 'app',
          image: svc.image,
          projectId: svc.projectId,
          projectName: project.name,
          serviceName: svc.name,
          state: svc.state,
          totalBytes: 0,
          volumesBytes: 0,
          containersBytes: 0,
          bindBytes: 0,
          volumeCount: 0,
          containerCount: 0,
          primaryPath: '—',
          paths: [],
        },
        seenBindSources: new Set(),
        containerNames: [],
      });
    }

    for (const comp of visibleCompose) {
      const project = projectMap.get(comp.project_id)!;
      buckets.set(`compose:${comp.id}`, {
        item: {
          id: comp.id,
          kind: 'compose',
          serviceKind: 'compose',
          projectId: comp.project_id,
          projectName: project.name,
          serviceName: comp.name,
          state: comp.state,
          totalBytes: 0,
          volumesBytes: 0,
          containersBytes: 0,
          bindBytes: 0,
          volumeCount: 0,
          containerCount: 0,
          primaryPath: '—',
          paths: [],
        },
        seenBindSources: new Set(),
        containerNames: [],
      });
    }

    const resolveBucket = (serviceId?: string, workloadId?: string): StorageBucket | undefined => {
      if (serviceId) {
        const b = buckets.get(`service:${serviceId}`);
        if (b) return b;
      }
      if (workloadId) {
        const b = buckets.get(`compose:${workloadId}`);
        if (b) return b;
      }
      return undefined;
    };

    const attributedVolumeNames = new Set<string>();
    for (const vol of storage.volumes) {
      if (!vol.name || attributedVolumeNames.has(vol.name)) continue;
      let bucket = resolveBucket(vol.serviceId, vol.workloadId);
      if (!bucket && vol.sizeBytes > 0) {
        bucket = createUnmanagedBucket(
          `unmanaged:vol:${vol.name}`,
          'volume',
          vol.name,
          vol.refCount > 0 ? 'running' : 'stopped',
        );
      }
      if (!bucket) continue;

      attributedVolumeNames.add(vol.name);
      const sizeBytes = Math.max(0, vol.sizeBytes);
      bucket.item.volumeCount++;
      bucket.item.volumesBytes += sizeBytes;
      bucket.item.paths.push({
        kind: 'volume',
        path: vol.mountpoint || vol.name,
        ...(vol.mountTarget ? { target: vol.mountTarget } : {}),
        volumeName: vol.name,
        sizeBytes,
      });
    }

    for (const cont of storage.containers) {
      let bucket = resolveBucket(cont.serviceId, cont.workloadId);
      if (!bucket && cont.sizeRwBytes > 0) {
        bucket = createUnmanagedBucket(
          `unmanaged:container:${cont.id}`,
          'container',
          cont.name,
          cont.state || 'unknown',
        );
      }
      if (!bucket) continue;

      bucket.item.containerCount++;
      bucket.containerNames.push(cont.name);
      const rwSize = Math.max(0, cont.sizeRwBytes);
      bucket.item.containersBytes += rwSize;
      if (rwSize > 0) {
        bucket.item.paths.push({
          kind: 'container',
          path: cont.name,
          sizeBytes: rwSize,
        });
      }

      for (const bind of cont.bindMounts) {
        if (!bind.source || bucket.seenBindSources.has(bind.source)) continue;
        bucket.seenBindSources.add(bind.source);
        const bindSize = Math.max(0, bind.sizeBytes ?? 0);
        bucket.item.bindBytes += bindSize;
        bucket.item.paths.push({
          kind: 'bind',
          path: bind.source,
          target: bind.destination,
          sizeBytes: bindSize,
        });
      }
    }

    const kindOrder: Record<MonitorStoragePath['kind'], number> = { volume: 0, bind: 1, container: 2 };
    const services: MonitorServiceStorageItem[] = [];
    let attributedBytes = 0;
    let unattributedBytes = 0;

    for (const bucket of buckets.values()) {
      const item = bucket.item;
      item.totalBytes = item.volumesBytes + item.containersBytes + item.bindBytes;
      item.paths.sort((a, b) => b.sizeBytes - a.sizeBytes || kindOrder[a.kind] - kindOrder[b.kind] || a.path.localeCompare(b.path));
      const primaryFs = item.paths.find((p) => p.kind !== 'container');
      item.primaryPath = primaryFs?.path ?? item.paths[0]?.path ?? bucket.containerNames[0] ?? '—';

      if (item.kind === 'unmanaged') {
        unattributedBytes += item.totalBytes;
      } else {
        attributedBytes += item.totalBytes;
      }
      services.push(item);
    }

    services.sort(
      (a, b) =>
        b.totalBytes - a.totalBytes ||
        a.projectName.localeCompare(b.projectName) ||
        a.serviceName.localeCompare(b.serviceName),
    );

    return {
      sampledAt: storage.usage.sampledAt,
      usage: storage.usage,
      services,
      attributedBytes,
      unattributedBytes,
    };
  });

  app.get<{ Querystring: { since?: string } }>('/api/v1/host/docker/events/stream', async (req, reply) => {
    if (options.maintenance?.isDraining) {
      throw new AppError('MAINTENANCE', 'Service is temporarily unavailable', 503);
    }
    const actor = administrator(req);
    const rawSince =
      typeof req.query.since === 'string'
        ? req.query.since
        : typeof req.headers['last-event-id'] === 'string'
          ? req.headers['last-event-id']
          : undefined;
    const since = rawSince ? sinceSchema.parse(rawSince) : undefined;

    options.onReadOnlyStream?.(req);
    reply.hijack();
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');
    reply.raw.flushHeaders();
    reply.raw.write(': connected\n\n');

    let closed = false;
    let upstreamAbort: (() => void) | undefined;
    const controller = new AbortController();

    let projectMap = new Map(store.listProjects(actor).map((p) => [p.id, p]));
    let serviceMap = new Map(store.listServices().map((s) => [s.id, s]));
    let composeMap = new Map(loadComposeRows(store).map((c) => [c.id, c]));
    let lastLookupRefresh = Date.now();

    const refreshLookupsIfNeeded = (ev: DockerRuntimeEvent) => {
      const missingService = Boolean(ev.serviceId && !serviceMap.has(ev.serviceId));
      const missingCompose = Boolean(ev.workloadId && !composeMap.has(ev.workloadId));
      const missingProject = Boolean(ev.projectId && !projectMap.has(ev.projectId));
      if (!missingService && !missingCompose && !missingProject) return;
      if (Date.now() - lastLookupRefresh < 2_000) return;
      lastLookupRefresh = Date.now();
      projectMap = new Map(store.listProjects(actor).map((p) => [p.id, p]));
      serviceMap = new Map(store.listServices().map((s) => [s.id, s]));
      composeMap = new Map(loadComposeRows(store).map((c) => [c.id, c]));
    };

    const enrichAndRedactEvent = (ev: DockerRuntimeEvent): DockerRuntimeEvent => {
      refreshLookupsIfNeeded(ev);
      const svc = ev.serviceId ? serviceMap.get(ev.serviceId) : undefined;
      const comp = !svc && ev.workloadId ? composeMap.get(ev.workloadId) : undefined;
      const projectId = svc?.projectId ?? comp?.project_id ?? ev.projectId;
      const project = projectId ? projectMap.get(projectId) : undefined;

      const redactStr = (value: string | undefined) => (value !== undefined ? store.vault.redact(value) : undefined);
      const redactedAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(ev.attributes ?? {})) {
        redactedAttrs[k] = store.vault.redact(v);
      }

      return {
        ...ev,
        action: store.vault.redact(ev.action),
        actionName: store.vault.redact(ev.actionName),
        ...(ev.actionDetail !== undefined ? { actionDetail: redactStr(ev.actionDetail) } : {}),
        ...(ev.actorName !== undefined ? { actorName: redactStr(ev.actorName) } : {}),
        ...(projectId ? { projectId } : {}),
        ...(project ? { projectName: project.name } : {}),
        ...(svc
          ? { serviceName: svc.name, serviceKind: svc.kind ?? 'app', workloadKind: 'service' as const }
          : comp
            ? { serviceName: comp.name, serviceKind: 'compose', workloadKind: 'compose' as const }
            : {}),
        attributes: redactedAttrs,
      };
    };

    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearInterval(sessionCheck);
      unregisterDrain?.();
      activeEventStreams.delete(close);
      controller.abort();
      upstreamAbort?.();
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        try { reply.raw.end(); } catch { /* ignore */ }
      }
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

    const sessionCheck = setInterval(() => {
      if (closed) return;
      try {
        administrator(req);
      } catch {
        close();
      }
    }, 5_000);
    sessionCheck.unref();

    req.raw.on('close', close);
    reply.raw.on('close', close);

    const streamPath = `/host/docker/events/stream${since ? `?since=${encodeURIComponent(since)}` : ''}`;
    try {
      const upstream = await runtimeStream(streamPath, {
        ...options.agentConnection,
        timeoutMs: 10_000,
        signal: controller.signal,
      });
      if (closed) {
        upstream.abort();
        return;
      }
      upstreamAbort = upstream.abort;

      let buffer = '';
      const sendUnavailable = (message: string) => {
        if (closed || reply.raw.destroyed || reply.raw.writableEnded) return;
        try {
          reply.raw.write(`event: unavailable\ndata: ${JSON.stringify({ message })}\n\n`);
        } catch {
          /* ignore */
        }
      };

      upstream.response.on('data', (chunk: Buffer | string) => {
        if (closed) return;
        buffer += (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)).replaceAll('\r\n', '\n');
        if (buffer.length > 131_072) {
          const splitAt = buffer.lastIndexOf('\n\n');
          buffer = splitAt >= 0 ? buffer.slice(splitAt + 2) : '';
        }

        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (!frame.trim()) continue;

          let eventName = '';
          let eventId: string | undefined;
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('id:')) eventId = line.slice(3).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
          }
          if (!dataLines.length) continue;
          const rawData = dataLines.join('\n');

          if (eventName === 'unavailable') {
            sendUnavailable('Docker event stream is unavailable');
            close();
            return;
          }

          try {
            const parsed = JSON.parse(rawData) as DockerRuntimeEvent;
            const enriched = enrichAndRedactEvent(parsed);
            if (!closed && !reply.raw.destroyed && !reply.raw.writableEnded) {
              const outId = eventId || String(Math.floor(enriched.timeMs / 1000));
              reply.raw.write(`id: ${outId}\ndata: ${JSON.stringify(enriched)}\n\n`);
            }
          } catch {
            /* skip invalid upstream frame */
          }
        }
      });

      upstream.response.on('end', () => {
        if (!closed) {
          sendUnavailable('Docker event stream ended');
          close();
        }
      });
      upstream.response.on('error', () => {
        if (!closed) {
          sendUnavailable('Docker event stream is unavailable');
          close();
        }
      });
    } catch {
      if (!closed && !reply.raw.destroyed && !reply.raw.writableEnded) {
        try {
          reply.raw.write(`event: unavailable\ndata: ${JSON.stringify({ message: 'Docker event stream is unavailable' })}\n\n`);
        } catch {
          /* ignore */
        }
      }
      close();
    }
  });

  app.post('/api/v1/host/docker/prune', async (req) => {
    const actor = administrator(req, true);
    const input = pruneBodySchema.parse(req.body ?? {});
    const result = await runtimeRequest<DockerPruneResult>('/host/docker/prune', input, { ...options.agentConnection, timeoutMs: 120_000 });
    store.recordAudit(actor.id, 'host.docker.prune', 'host');
    return result;
  });

  app.get<{ Querystring: { limit?: string; q?: string } }>('/api/v1/host/events', async (req) => {
    administrator(req);
    const limit = z.coerce.number().int().min(1).max(250).default(100).parse(req.query.limit);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120).toLowerCase() : '';
    const rows = store.db.prepare(`
      SELECT e.id, e.operation, e.resource_id AS resourceId, e.actor_id AS actorId, u.email AS actorEmail, e.created_at AS createdAt
      FROM audit_events e
      LEFT JOIN users u ON u.id = e.actor_id
      ORDER BY e.created_at DESC
      LIMIT ?
    `).all(q ? 500 : limit) as HostAuditEvent[];
    const filtered = q
      ? rows.filter((r) =>
          r.operation.toLowerCase().includes(q) ||
          r.resourceId.toLowerCase().includes(q) ||
          (r.actorEmail ?? '').toLowerCase().includes(q),
        ).slice(0, limit)
      : rows;
    return { events: filtered };
  });
}
