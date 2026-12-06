import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const at = '2026-11-16T08:00:00.000Z';
export function dashboardFixture() {
  const projects = [['production', 'Production'], ['staging', 'Staging'], ['internal', 'Internal tools']].map(([id, name]) => ({ id, name, description: '', serviceCount: id === 'production' ? 4 : id === 'staging' ? 3 : 2, canWrite: true, createdAt: at }));
  const services = [
    ['api', 'production', 'api', 'app', 'failed'],
    ['website', 'production', 'website', 'app', 'running'],
    ['postgres', 'production', 'postgres', 'postgres', 'running'],
    ['redis', 'production', 'redis', 'redis', 'running'],
    ['staging-api', 'staging', 'api-staging', 'app', 'deploying'],
    ['staging-db', 'staging', 'postgres-staging', 'postgres', 'running'],
    ['worker', 'staging', 'background-worker-staging', 'app', 'stopped'],
    ['docs', 'internal', 'documentation', 'app', 'running'],
    ['workflows', 'internal', 'automation-workflows', 'app', 'running'],
  ].map(([id, projectId, name, kind, state]) => ({ id, projectId, name, kind, state,
    image: kind === 'postgres' ? 'postgres:17' : kind === 'redis' ? 'redis:7' : 'nginx:alpine',
    port: kind === 'postgres' ? 5432 : kind === 'redis' ? 6379 : 80,
    hostname: id === 'website' ? 'website.example.test' : '',
    domains: id === 'website' ? [{ hostname: 'website.example.test', port: 80, primary: true }] : [],
    source: id === 'website'
      ? { type: 'git', repository: 'https://github.com/example/website.git', branch: 'main', context: '.', dockerfile: 'Dockerfile' }
      : { type: 'image' },
    replicas: 1, revision: id === 'website' ? 3 : 2, deployedRevision: 2, environment: [], mounts: [], resources: { cpu: 1, memoryMb: 512 },
    createdAt: at, updatedAt: at, lastError: state === 'failed' ? 'Database connection refused. Container exited with code 1.' : null,
  }));
  return { projects, services, unavailableProject: null, member: false };
}

export async function createDashboardPreviewServer({ port = 0, fixture = dashboardFixture(), banner = false } = {}) {
  const root = fileURLToPath(new URL('../../apps/panel', import.meta.url));
  const openStreams = new Set();
  const server = await createServer({ root, server: { host: '127.0.0.1', port, strictPort: port !== 0 }, plugins: [{
    name: 'read-only-dashboard-preview',
    transformIndexHtml() {
      return banner ? [{ tag: 'div', attrs: { role: 'note', style: 'position:fixed;bottom:10px;left:50%;translate:-50% 0;z-index:90;white-space:nowrap;background:#272c29;color:#fff;padding:7px 14px;border-radius:999px;font:11px system-ui;box-shadow:0 2px 12px #0002;pointer-events:none' }, children: 'Sample data · Read-only preview', injectTo: 'body' }] : [];
    },
    configureServer(vite) {
      vite.httpServer?.once('close', () => {
        for (const close of [...openStreams]) close();
      });
      vite.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        const url = new URL(req.url, 'http://localhost');
        const path = url.pathname.replace('/api/v1', '');

        if (req.method === 'GET' && path === '/host/docker/events/stream') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(': connected\n\n');
          const projectMap = new Map(fixture.projects.map(p => [p.id, p]));
          const byId = new Map(fixture.services.map(s => [s.id, s]));
          const makeEv = (seq, timeMs, spec) => {
            const svc = spec.serviceId ? byId.get(spec.serviceId) : undefined;
            const proj = svc ? projectMap.get(svc.projectId) : undefined;
            return {
              id: `${timeMs}-${seq}`,
              time: new Date(timeMs).toISOString(),
              timeMs,
              type: spec.type,
              action: spec.action,
              actionName: spec.actionName,
              ...(spec.actionDetail ? { actionDetail: spec.actionDetail } : {}),
              severity: spec.severity,
              actorId: spec.actorId,
              actorName: spec.actorName,
              ...(proj ? { projectId: proj.id, projectName: proj.name } : {}),
              ...(svc ? { serviceId: svc.id, serviceName: svc.name, serviceKind: svc.kind, workloadKind: 'service' } : {}),
              attributes: spec.attributes ?? {},
            };
          };
          const now = Date.now();
          const initialSpecs = [
            { type: 'container', action: 'exec_die', actionName: 'exec_die', severity: 'info', actorId: 'c101aabbccdd', actorName: 'panel-app-api.1', serviceId: 'api', attributes: { exitCode: '0', image: 'nginx:alpine' } },
            { type: 'container', action: 'exec_start: /bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"', actionName: 'exec_start', actionDetail: '/bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"', severity: 'info', actorId: 'c202aabbccdd', actorName: 'panel-app-website.1', serviceId: 'website', attributes: { image: 'nginx:alpine', execID: 'e9001122aabb' } },
            { type: 'container', action: 'exec_create: /bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"', actionName: 'exec_create', actionDetail: '/bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"', severity: 'info', actorId: 'c202aabbccdd', actorName: 'panel-app-website.1', serviceId: 'website', attributes: { image: 'nginx:alpine', execID: 'e9001122aabb' } },
            { type: 'container', action: 'start', actionName: 'start', severity: 'success', actorId: 'c303aabbccdd', actorName: 'panel-app-postgres.1', serviceId: 'postgres', attributes: { image: 'postgres:17' } },
            { type: 'network', action: 'connect', actionName: 'connect', severity: 'success', actorId: 'net9911aabb', actorName: 'panel-project-production', serviceId: 'postgres', attributes: { type: 'overlay', container: 'panel-app-postgres.1' } },
            { type: 'volume', action: 'mount', actionName: 'mount', severity: 'success', actorId: 'panel-data-postgres-database', actorName: 'panel-data-postgres-database', serviceId: 'postgres', attributes: { driver: 'local' } },
            { type: 'image', action: 'pull', actionName: 'pull', severity: 'success', actorId: 'redis:7', actorName: 'redis:7', serviceId: 'redis', attributes: { name: 'redis:7' } },
            { type: 'container', action: 'die', actionName: 'die', severity: 'error', actorId: 'c101aabbccdd', actorName: 'panel-app-api.1', serviceId: 'api', attributes: { exitCode: '137', signal: '9', image: 'nginx:alpine' } },
          ];
          initialSpecs.forEach((spec, idx) => {
            const ev = makeEv(idx + 1, now - (initialSpecs.length - idx) * 1500, spec);
            res.write(`id: ${Math.floor(ev.timeMs / 1000)}\ndata: ${JSON.stringify(ev)}\n\n`);
          });
          let liveSeq = 100;
          const timer = setInterval(() => {
            if (res.destroyed || res.writableEnded) return;
            const picked = initialSpecs[liveSeq % 5];
            const ev = makeEv(liveSeq++, Date.now(), picked);
            res.write(`id: ${Math.floor(ev.timeMs / 1000)}\ndata: ${JSON.stringify(ev)}\n\n`);
          }, 500);
          timer.unref();
          const close = () => {
            clearInterval(timer);
            openStreams.delete(close);
            if (!res.destroyed && !res.writableEnded) res.end();
          };
          openStreams.add(close);
          req.on('close', close);
          res.on('close', close);
          return;
        }

        const logStreamMatch = path.match(/^\/services\/([^/]+)\/logs\/stream$/);
        if (req.method === 'GET' && logStreamMatch) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          const cursor = new Date().toISOString();
          res.write(`id: ${cursor}\ndata: ${JSON.stringify({ lines: [`${cursor} [info] Service ${logStreamMatch[1]} ready and listening`] })}\n\n`);
          const close = () => {
            openStreams.delete(close);
            if (!res.destroyed && !res.writableEnded) res.end();
          };
          openStreams.add(close);
          req.on('close', close);
          res.on('close', close);
          return;
        }

        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        const send = (value, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
        if (req.method !== 'GET') return send({ error: { code: 'READ_ONLY_PREVIEW', message: 'This preview is read-only. No service changes were made.' } }, 403);
        if (path === '/auth/session') return send({ user: { id: 'preview', email: 'demo@example.test', role: fixture.member ? 'member' : 'admin', createdAt: at }, csrfToken: 'sample-data-preview' });
        if (path === '/setup') return send({ required: false, mode: 'local' });
        if (path === '/platform/branding') return send({ brandName: 'Servus', logoUrl: '', accentColor: '', defaultLocale: 'en', hidePoweredBy: false });
        if (path === '/ordering') return send({ projects: [], services: {} });
        if (path === '/host-domain') return send({ enabled: false, hostname: '', ready: false });
        if (path === '/updates/discovery') return send({ discovery: { status: 'current' } });
        if (path === '/projects') return send(fixture.projects);
        if (path === '/updates') return send({ applyAvailable: false });
        if (path === '/runtime') return send({ online: true, cpus: 4, memoryBytes: 8589934592, swarmState: 'active', ingressPort: 18080 });
        if (path === '/host/metrics') {
          const memTotal = 8 * 1024 ** 3;
          const memUsed = Math.round(memTotal * 0.44);
          const diskTotal = 64 * 1024 ** 3;
          const diskUsed = Math.round(18.2 * 1024 ** 3);
          return send({
            sampledAt: new Date().toISOString(),
            cpuCount: 4,
            loadAverage1m: 0.86,
            loadAverage5m: 0.78,
            loadAverage15m: 0.72,
            memoryTotalBytes: memTotal,
            memoryUsedBytes: memUsed,
            memoryFreeBytes: memTotal - memUsed,
            diskTotalBytes: diskTotal,
            diskUsedBytes: diskUsed,
            diskAvailableBytes: diskTotal - diskUsed,
            uptimeSeconds: 864000,
          });
        }
        if (path === '/monitor/workloads') {
          const projectMap = new Map(fixture.projects.map(p => [p.id, p]));
          const groups = fixture.projects.map(p => ({ id: p.id, name: p.name, totalMemoryBytes: 0, totalCpuPercent: 0, workloads: [] }));
          const groupMap = new Map(groups.map(g => [g.id, g]));
          fixture.services.forEach((svc, idx) => {
            const g = groupMap.get(svc.projectId);
            if (!g || !projectMap.has(svc.projectId)) return;
            const mem = svc.state === 'running' ? (96 + idx * 32) * 1024 * 1024 : 0;
            const cpu = svc.state === 'running' ? Number((1.4 + idx * 0.7).toFixed(1)) : 0;
            g.totalMemoryBytes += mem;
            g.totalCpuPercent += cpu;
            g.workloads.push({
              id: svc.id,
              kind: 'service',
              serviceKind: svc.kind,
              projectId: svc.projectId,
              projectName: projectMap.get(svc.projectId).name,
              name: svc.name,
              state: svc.state,
              containers: svc.state === 'running' ? 1 : 0,
              cpuPercent: cpu,
              memoryBytes: mem,
              memoryLimitBytes: 512 * 1024 * 1024,
              memoryPercent: svc.state === 'running' ? Number(((mem / (512 * 1024 * 1024)) * 100).toFixed(1)) : 0,
              networkRxBytes: (12 + idx * 5) * 1024 * 1024,
              networkTxBytes: (8 + idx * 3) * 1024 * 1024,
            });
          });
          return send({ sampledAt: new Date().toISOString(), projects: groups });
        }
        if (path === '/monitor/storage') {
          const projectMap = new Map(fixture.projects.map(p => [p.id, p]));
          const sizes = {
            postgres: { vol: 11_100_000_000, wal: 412_000_000, rw: 24_000_000 },
            'staging-db': { vol: 4_100_000_000, wal: 0, rw: 18_000_000 },
            website: { vol: 1_800_000_000, wal: 0, rw: 42_000_000 },
            workflows: { vol: 713_900_000, wal: 0, rw: 16_000_000 },
            api: { vol: 536_600_000, wal: 0, rw: 28_000_000 },
            redis: { vol: 348_600_000, wal: 0, rw: 8_000_000 },
            docs: { vol: 287_700_000, wal: 0, rw: 6_000_000 },
            'staging-api': { vol: 140_000_000, wal: 0, rw: 12_000_000 },
            worker: { vol: 0, wal: 0, rw: 0 },
          };
          const items = fixture.services.map(svc => {
            const spec = sizes[svc.id] ?? { vol: 0, wal: 0, rw: 0 };
            const paths = [];
            if (spec.vol > 0) {
              paths.push({
                kind: 'volume',
                path: `/var/lib/docker/volumes/panel-data-${svc.id}-database/_data`,
                target: svc.kind === 'postgres' ? '/var/lib/postgresql/data' : '/data',
                volumeName: `panel-data-${svc.id}-database`,
                sizeBytes: spec.vol,
              });
            }
            if (spec.wal > 0) {
              paths.push({
                kind: 'volume',
                path: `/var/lib/docker/volumes/panel-data-${svc.id}-wal/_data`,
                target: '/var/lib/postgresql/wal',
                volumeName: `panel-data-${svc.id}-wal`,
                sizeBytes: spec.wal,
              });
            }
            if (spec.rw > 0) {
              paths.push({
                kind: 'container',
                path: `panel-app-${svc.id}.1`,
                sizeBytes: spec.rw,
              });
            }
            const volumesBytes = spec.vol + spec.wal;
            const totalBytes = volumesBytes + spec.rw;
            return {
              id: svc.id,
              kind: 'service',
              serviceKind: svc.kind,
              image: svc.image,
              projectId: svc.projectId,
              projectName: projectMap.get(svc.projectId)?.name ?? 'Project',
              serviceName: svc.name,
              state: svc.state,
              totalBytes,
              volumesBytes,
              containersBytes: spec.rw,
              bindBytes: 0,
              volumeCount: (spec.vol > 0 ? 1 : 0) + (spec.wal > 0 ? 1 : 0),
              containerCount: spec.rw > 0 ? 1 : 0,
              primaryPath: paths.find(p => p.kind !== 'container')?.path ?? paths[0]?.path ?? '—',
              paths,
            };
          });
          items.push({
            id: 'unmanaged:vol:panel-ingress-certs',
            kind: 'unmanaged',
            serviceKind: 'volume',
            projectId: null,
            projectName: 'Host / external',
            serviceName: 'panel-ingress-certs',
            state: 'running',
            totalBytes: 42_000_000,
            volumesBytes: 42_000_000,
            containersBytes: 0,
            bindBytes: 0,
            volumeCount: 1,
            containerCount: 0,
            primaryPath: '/var/lib/docker/volumes/panel-ingress-certs/_data',
            paths: [{ kind: 'volume', path: '/var/lib/docker/volumes/panel-ingress-certs/_data', volumeName: 'panel-ingress-certs', sizeBytes: 42_000_000 }],
          });
          items.sort((a, b) => b.totalBytes - a.totalBytes);
          const volumesTotal = items.reduce((sum, item) => sum + item.volumesBytes, 0);
          const containersTotal = items.reduce((sum, item) => sum + item.containersBytes, 0);
          const attributedBytes = items.filter(i => i.kind !== 'unmanaged').reduce((sum, i) => sum + i.totalBytes, 0);
          const unattributedBytes = items.filter(i => i.kind === 'unmanaged').reduce((sum, i) => sum + i.totalBytes, 0);
          return send({
            sampledAt: new Date().toISOString(),
            usage: {
              sampledAt: new Date().toISOString(),
              images: { count: 4, totalSizeBytes: 1_280_000_000, reclaimableBytes: 195_000_000, items: [] },
              containers: { count: 8, runningCount: 7, stoppedCount: 1, totalSizeBytes: containersTotal, reclaimableBytes: 12_000_000 },
              volumes: { count: 10, activeCount: 9, totalSizeBytes: volumesTotal },
              buildCache: { count: 12, totalSizeBytes: 340_000_000, reclaimableBytes: 210_000_000 },
              totalBytes: 1_280_000_000 + containersTotal + volumesTotal + 340_000_000,
              totalReclaimableBytes: 195_000_000 + 12_000_000 + 210_000_000,
            },
            services: items,
            attributedBytes,
            unattributedBytes,
          });
        }
        if (path === '/actions' || path.endsWith('/actions')) return send([]);
        const composeProjectId = path.match(/^\/projects\/([^/]+)\/compose$/)?.[1];
        if (composeProjectId) return composeProjectId === fixture.unavailableProject ? send({ error: { code: 'SAMPLE_UNAVAILABLE', message: 'Service data unavailable.' } }, 503) : send((fixture.composeWorkloads ?? []).filter(workload => workload.projectId === composeProjectId));
        const projectId = path.match(/^\/projects\/([^/]+)\/services$/)?.[1];
        if (projectId) return projectId === fixture.unavailableProject ? send({ error: { code: 'SAMPLE_UNAVAILABLE', message: 'Service data unavailable.' } }, 503) : send(fixture.services.filter(service => service.projectId === projectId));
        const match = path.match(/^\/services\/([^/]+)(.*)$/);
        if (match) {
          const service = fixture.services.find(item => item.id === match[1]);
          if (!service) return send({ error: { code: 'NOT_FOUND', message: 'Sample service not found.' } }, 404);
          if (!match[2]) return send(service);
          if (match[2] === '/logs') return send({ lines: service.state === 'failed' ? ['[08:00:01] Starting application', '[08:00:02] Database connection refused', '[08:00:02] Container exited with code 1'] : ['[08:00:01] Service ready'] });
          if (match[2] === '/metrics') return send({ cpuPercent: service.state === 'running' ? 6.0 : 0, memoryBytes: service.state === 'running' ? 189792256 : 0, memoryLimitBytes: 536870912, networkRxBytes: 53477376, networkTxBytes: 35651584, containers: service.state === 'running' ? 1 : 0 });
          if (match[2] === '/metrics/history') return send({ samples: [] });
          if (match[2] === '/security') return send({ serviceId: service.id, latestScan: null, scans: [] });
          if (match[2] === '/configuration-changes') return send({ status: 'available', sections: ['Environment'], deployedPrimaryDomain: null });
          if (match[2] === '/configuration-diffs') return send({ status: 'available', diffs: [] });
          if (match[2] === '/containers') return send([]);
        }
        return send({ error: { code: 'PREVIEW_UNAVAILABLE', message: 'This section is unavailable in the dashboard preview.' } }, 404);
      });
    },
  }] });
  await server.listen();
  return server;
}
