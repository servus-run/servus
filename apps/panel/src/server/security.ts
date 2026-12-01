import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  sanitizeCsvCell,
  SECURITY_OVERVIEW_FILTERS,
  VULNERABILITY_SEVERITIES,
  type SecurityOverviewFilter,
  type VulnerabilitySeverity,
} from '../shared/security.js';
import { entityIdSchema } from '../shared/snowflake.js';
import type { Service, SessionResponse, User } from '../shared/types.js';
import { AppError } from './errors.js';
import { SecurityStore, type SecurityServiceContext } from './security-store.js';
import type { Store } from './store.js';

const overviewQuerySchema = z.object({
  filter: z.enum(SECURITY_OVERVIEW_FILTERS).optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(64).optional(),
});

const findingsQuerySchema = z.object({
  severity: z.enum(VULNERABILITY_SEVERITIES).optional(),
  fixableOnly: z.enum(['1', 'true', '0', 'false']).optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(120).optional(),
});

const exportQuerySchema = z.object({
  severity: z.enum(VULNERABILITY_SEVERITIES).optional(),
  fixableOnly: z.enum(['1', 'true', '0', 'false']).optional(),
  q: z.string().max(200).optional(),
});

const settingsPatchSchema = z.object({
  autoScanAfterDeploy: z.boolean(),
}).strict();

export interface SecurityRoutesOptions {
  store: Store;
  securityStore?: SecurityStore;
  session: (req: FastifyRequest, mutation?: boolean) => SessionResponse;
  administrator: (req: FastifyRequest, mutation?: boolean) => User;
  serviceAccess: (req: FastifyRequest, id: string, write?: boolean) => { auth: SessionResponse; service: Service };
  prefix?: string;
}

function visibleServicesForUser(store: Store, user: User): SecurityServiceContext[] {
  const projects = store.listProjects(user);
  const projectMap = new Map(projects.map((project) => [project.id, project.name]));
  if (projectMap.size === 0) return [];
  const allServices = store.listServices();
  const visible: SecurityServiceContext[] = [];
  for (const service of allServices) {
    const projectName = projectMap.get(service.projectId);
    if (!projectName) continue;
    visible.push({
      ...service,
      projectName,
      canWrite: store.canAccess(user, service.projectId, true),
    });
  }
  return visible;
}

function parseBoolFlag(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

export function registerSecurity(app: FastifyInstance, options: SecurityRoutesOptions): SecurityStore {
  const prefix = options.prefix ?? '/api/v1';
  const securityStore = options.securityStore ?? new SecurityStore(options.store.dataDir);
  if (!options.securityStore) {
    app.addHook('onClose', async () => securityStore.close());
  }

  app.get(`${prefix}/security/overview`, async (req) => {
    const { user } = options.session(req);
    const query = overviewQuerySchema.parse(req.query ?? {});
    const services = visibleServicesForUser(options.store, user);
    return securityStore.listOverview(services, {
      filter: query.filter as SecurityOverviewFilter | undefined,
      q: query.q,
      limit: query.limit,
      cursor: query.cursor,
    });
  });

  app.get(`${prefix}/security/settings`, async (req) => {
    options.session(req);
    return securityStore.getSettings();
  });

  app.patch(
    `${prefix}/security/settings`,
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const actor = options.administrator(req, true);
      const input = settingsPatchSchema.parse(req.body ?? {});
      const settings = securityStore.setAutoScanAfterDeploy(input.autoScanAfterDeploy);
      options.store.recordAudit(actor.id, 'security.settings.update', `auto_scan_after_deploy=${input.autoScanAfterDeploy ? '1' : '0'}`);
      return settings;
    },
  );

  app.post(
    `${prefix}/security/scan-all`,
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const { user } = options.session(req, true);
      z.object({}).strict().parse(req.body ?? {});
      const writableServices = visibleServicesForUser(options.store, user).filter((svc) => svc.canWrite);
      if (writableServices.length === 0) {
        return { queued: 0, alreadyActive: 0, totalTargets: 0 };
      }
      const result = securityStore.enqueueScanMany(writableServices, user.id, { reuseCache: true });
      options.store.recordAudit(user.id, 'security.scan_all', `queued=${result.queued}`);
      return {
        queued: result.queued,
        alreadyActive: result.alreadyActive,
        totalTargets: writableServices.length,
      };
    },
  );

  app.post(
    `${prefix}/security/cancel-all`,
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const { user } = options.session(req, true);
      z.object({}).strict().parse(req.body ?? {});
      const allowedServiceIds = user.role === 'admin'
        ? undefined
        : new Set(visibleServicesForUser(options.store, user).filter((svc) => svc.canWrite).map((svc) => svc.id));
      const result = securityStore.cancelPendingScans(allowedServiceIds);
      options.store.recordAudit(user.id, 'security.cancel_all', `cancelled=${result.cancelled}`);
      return result;
    },
  );

  app.get<{ Params: { id: string } }>(`${prefix}/services/:id/security`, async (req) => {
    const id = entityIdSchema.parse(req.params.id);
    const { auth, service } = options.serviceAccess(req, id);
    const canWrite = options.store.canAccess(auth.user, service.projectId, true);
    return securityStore.getServiceSecurity(service, canWrite);
  });

  app.get<{ Params: { id: string } }>(`${prefix}/services/:id/security/findings`, async (req) => {
    const id = entityIdSchema.parse(req.params.id);
    const { service } = options.serviceAccess(req, id);
    const query = findingsQuerySchema.parse(req.query ?? {});
    return securityStore.listFindingsPage(service.id, {
      severity: query.severity as VulnerabilitySeverity | undefined,
      fixableOnly: parseBoolFlag(query.fixableOnly),
      q: query.q,
      limit: query.limit,
      cursor: query.cursor,
    });
  });

  app.post<{ Params: { id: string } }>(
    `${prefix}/services/:id/security/scan`,
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const id = entityIdSchema.parse(req.params.id);
      const { auth, service } = options.serviceAccess(req, id, true);
      z.object({}).strict().parse(req.body ?? {});
      const { scan, alreadyActive } = securityStore.enqueueScan(service, auth.user.id, { reuseCache: false });
      options.store.recordAudit(auth.user.id, 'security.scan.service', service.id);
      return reply.code(alreadyActive ? 200 : 202).send({ scan, alreadyActive });
    },
  );

  app.get<{ Params: { id: string } }>(
    `${prefix}/services/:id/security/export.csv`,
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const id = entityIdSchema.parse(req.params.id);
      const { service } = options.serviceAccess(req, id);
      const query = exportQuerySchema.parse(req.query ?? {});
      const scan = securityStore.getLatestCompletedScan(service.id);
      if (!scan) {
        throw new AppError('NOT_FOUND', 'No completed vulnerability scan exists for this service', 404);
      }

      const safeSlug = service.name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || service.id;
      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="servus-cve-${safeSlug}.csv"`)
        .header('X-Content-Type-Options', 'nosniff');

      const scanId = scan.id;
      const severity = query.severity as VulnerabilitySeverity | undefined;
      const fixableOnly = parseBoolFlag(query.fixableOnly);
      const q = query.q;

      // Keyset-batched generator keeps zero better-sqlite3 iterators open
      // between async stream chunks so concurrent writes never fail.
      function* generateCsvChunks(): Generator<string> {
        yield 'Severity,CVE ID,Package,Type,Installed,Fixed In,CVSS,Title,URL\r\n';
        let cursor: string | undefined;
        for (;;) {
          const { items, nextCursor } = securityStore.listFindingsBatch(scanId, {
            severity,
            fixableOnly,
            q,
            cursor,
            limit: 250,
          });
          if (items.length === 0) break;
          let batch = '';
          for (const finding of items) {
            const line = [
              sanitizeCsvCell(finding.severity),
              sanitizeCsvCell(finding.vulnId),
              sanitizeCsvCell(finding.pkgName),
              sanitizeCsvCell(finding.pkgType),
              sanitizeCsvCell(finding.installedVersion),
              sanitizeCsvCell(finding.fixedVersion ?? ''),
              sanitizeCsvCell(finding.cvssScore !== null ? finding.cvssScore.toFixed(1) : ''),
              sanitizeCsvCell(finding.title ?? ''),
              sanitizeCsvCell(finding.primaryUrl ?? ''),
            ].join(',');
            batch += `${line}\r\n`;
          }
          yield batch;
          if (!nextCursor) break;
          cursor = nextCursor;
        }
      }

      return reply.send(Readable.from(generateCsvChunks()));
    },
  );

  return securityStore;
}
