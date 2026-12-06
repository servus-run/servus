import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { agentRequest as defaultAgentRequest, type AgentRequestOptions } from '../agent/client.js';
import { parseComposeDefinition } from '../agent/compose-configuration.js';
import { parseImageReference } from '../agent/registry-tags.js';
import { composeConfigSchema } from '../shared/compose.js';
import {
  sanitizeCsvCell,
  SECURITY_ADVISORY_SORT_FIELDS,
  SECURITY_OVERVIEW_FILTERS,
  SECURITY_SORT_DIRECTIONS,
  VULNERABILITY_SEVERITIES,
  type AgentSecurityScanResult,
  type CandidateTagScanResult,
  type ImageTagsResult,
  type SecurityAdvisorySortField,
  type SecurityOverviewFilter,
  type SecuritySortDirection,
  type VulnerabilitySeverity,
} from '../shared/security.js';
import { entityIdSchema } from '../shared/snowflake.js';
import type { Service, ServiceState, SessionResponse, User } from '../shared/types.js';
import { AppError } from './errors.js';
import { SecurityStore, summarizeFindings, type ComposeOverviewInput, type SecurityServiceContext } from './security-store.js';
import type { EntitlementChecker } from './servus-account.js';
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
  sortBy: z.enum(SECURITY_ADVISORY_SORT_FIELDS).optional(),
  sortDir: z.enum(SECURITY_SORT_DIRECTIONS).optional(),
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
  agentRequest?: typeof defaultAgentRequest;
  agentConnection?: AgentRequestOptions;
  prefix?: string;
  entitlements?: EntitlementChecker;
}

const tagBodySchema = z.object({
  tag: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/, 'Invalid image tag'),
}).strict();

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

  interface ComposeOverviewRow {
    id: string;
    project_id: string;
    name: string;
    configuration: string;
    state: string;
  }

  const normalizeComposeState = (raw: string): ServiceState => {
    if (raw === 'running' || raw === 'deploying' || raw === 'failed' || raw === 'stopped') return raw;
    return 'unknown';
  };

  const visibleComposeWorkloadsForUser = (user: User): ComposeOverviewInput[] => {
    const projects = options.store.listProjects(user);
    const projectMap = new Map(projects.map((project) => [project.id, project.name]));
    if (projectMap.size === 0) return [];
    const rows = options.store.db
      .prepare('SELECT id, project_id, name, configuration, state FROM compose_workloads WHERE deleted_at IS NULL')
      .all() as ComposeOverviewRow[];
    const list: ComposeOverviewInput[] = [];
    for (const row of rows) {
      const projectName = projectMap.get(row.project_id);
      if (!projectName) continue;
      let images: string[] = [];
      try {
        const cfg = composeConfigSchema.parse(JSON.parse(options.store.vault.open(row.configuration)));
        if (cfg.source.type === 'inline') {
          const def = parseComposeDefinition(cfg.source.yaml, 'inline', { allowSsh: Boolean(cfg.sshForwarding) });
          images = Array.from(
            new Set(
              Object.values(def.services)
                .map((svc) => svc.image)
                .filter((img): img is string => typeof img === 'string' && img.length > 0),
            ),
          );
        }
      } catch {
        images = [];
      }
      list.push({
        id: row.id,
        projectId: row.project_id,
        projectName,
        name: row.name,
        state: normalizeComposeState(row.state),
        images,
        canWrite: options.store.canAccess(user, row.project_id, true),
      });
    }
    return list;
  };

  app.get(`${prefix}/security/overview`, async (req) => {
    const { user } = options.session(req);
    const query = overviewQuerySchema.parse(req.query ?? {});
    const services = visibleServicesForUser(options.store, user);
    const composeWorkloads = visibleComposeWorkloadsForUser(user);
    return securityStore.listOverview(services, {
      filter: query.filter as SecurityOverviewFilter | undefined,
      q: query.q,
      limit: query.limit,
      cursor: query.cursor,
      composeWorkloads,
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
      if (input.autoScanAfterDeploy) options.entitlements?.requireFeature('cve_scanner');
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
      options.entitlements?.requireFeature('cve_scanner');
      z.object({}).strict().parse(req.body ?? {});
      const writableServices = visibleServicesForUser(options.store, user).filter(
        (svc) => svc.canWrite && (svc.deployedRevision !== null || Boolean(svc.imageDigest)),
      );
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

  app.get<{ Params: { id: string } }>(`${prefix}/services/:id/security/advisories`, async (req) => {
    const id = entityIdSchema.parse(req.params.id);
    const { service } = options.serviceAccess(req, id);
    const query = findingsQuerySchema.parse(req.query ?? {});
    return securityStore.listAdvisoriesPage(service.id, {
      severity: query.severity as VulnerabilitySeverity | undefined,
      fixableOnly: parseBoolFlag(query.fixableOnly),
      q: query.q,
      sortBy: query.sortBy as SecurityAdvisorySortField | undefined,
      sortDir: query.sortDir as SecuritySortDirection | undefined,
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
      options.entitlements?.requireFeature('cve_scanner');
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

  const callAgent = options.agentRequest ?? defaultAgentRequest;

  app.get<{ Params: { id: string } }>(
    `${prefix}/services/:id/security/image-tags`,
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const id = entityIdSchema.parse(req.params.id);
      const { service } = options.serviceAccess(req, id);
      if (service.source && service.source.type !== 'image') {
        throw new AppError('IMAGE_SOURCE_REQUIRED', 'Newer tag checks are only available for image-based services.', 400);
      }
      return callAgent<ImageTagsResult>(
        '/security/image-tags',
        {
          serviceId: service.id,
          image: service.image,
          ...(service.registry?.secretRef ? { registrySecretRef: service.registry.secretRef } : {}),
        },
        { ...options.agentConnection, timeoutMs: 15_000 },
      );
    },
  );

  app.post<{ Params: { id: string } }>(
    `${prefix}/services/:id/security/scan-tag`,
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const id = entityIdSchema.parse(req.params.id);
      const { auth, service } = options.serviceAccess(req, id, true);
      options.entitlements?.requireFeature('cve_scanner');
      if (service.source && service.source.type !== 'image') {
        throw new AppError('IMAGE_SOURCE_REQUIRED', 'Tag scanning is only available for image-based services.', 400);
      }
      const { tag } = tagBodySchema.parse(req.body ?? {});
      const parsed = parseImageReference(service.image);
      if (!parsed) throw new AppError('INVALID_IMAGE', 'Service image cannot be parsed for tag updates.', 400);
      const candidateImage = `${parsed.displayRepo}:${tag}`;
      const result = await callAgent<AgentSecurityScanResult>(
        '/security/scan-candidate',
        {
          serviceId: service.id,
          image: candidateImage,
          ...(service.registry?.secretRef ? { registrySecretRef: service.registry.secretRef } : {}),
          skipDbUpdate: true,
        },
        { ...options.agentConnection, timeoutMs: 240_000 },
      );
      const counts = summarizeFindings(result.findings);
      options.store.recordAudit(auth.user.id, 'security.scan_tag', `${service.id}:${tag}`);
      const summary: CandidateTagScanResult = {
        tag,
        image: candidateImage,
        osFamily: result.osFamily,
        osName: result.osName,
        osEosl: result.osEosl,
        criticalCount: counts.critical,
        highCount: counts.high,
        mediumCount: counts.medium,
        lowCount: counts.low,
        unknownCount: counts.unknown,
        fixableCount: counts.fixable,
        totalCount: counts.total,
        scannedAt: new Date().toISOString(),
      };
      return summary;
    },
  );

  app.post<{ Params: { id: string } }>(
    `${prefix}/services/:id/security/switch-tag`,
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const id = entityIdSchema.parse(req.params.id);
      const { auth, service } = options.serviceAccess(req, id, true);
      if (service.source && service.source.type !== 'image') {
        throw new AppError('IMAGE_SOURCE_REQUIRED', 'Tag switching is only available for image-based services.', 400);
      }
      const { tag } = tagBodySchema.parse(req.body ?? {});
      const parsed = parseImageReference(service.image);
      if (!parsed) throw new AppError('INVALID_IMAGE', 'Service image cannot be parsed for tag updates.', 400);
      const nextImage = `${parsed.displayRepo}:${tag}`;
      const { updated, action } = options.store.db.transaction(() => {
        if (options.store.db.prepare("SELECT id FROM jobs WHERE service_id=? AND status IN ('queued','running')").get(service.id)) {
          throw new AppError('SERVICE_BUSY', 'Another operation is already queued or running for this service', 409);
        }
        const nextSvc = options.store.updateService(service.id, {
          expectedRevision: service.revision,
          image: nextImage,
        }, auth.user.id);
        const key = `switch-tag:${createHash('sha256').update(`${service.id}:${nextSvc.revision}:${nextImage}`).digest('hex').slice(0, 32)}`;
        const act = options.store.createAction(service.id, 'deploy', auth.user.id, key);
        return { updated: nextSvc, action: act };
      }).immediate();
      options.store.recordAudit(auth.user.id, 'security.switch_tag', `${service.id}:${tag}`);
      return reply.code(202).send({ service: updated, action });
    },
  );

  // Compose workload vulnerability scanning
  interface ComposeRow { id: string; project_id: string; name: string; configuration: string; state: string; deleted_at: string | null }
  const loadComposeImages = (row: ComposeRow): string[] => {
    const cfg = composeConfigSchema.parse(JSON.parse(options.store.vault.open(row.configuration)));
    if (cfg.source.type !== 'inline') return [];
    const def = parseComposeDefinition(cfg.source.yaml, 'inline', { allowSsh: Boolean(cfg.sshForwarding) });
    return Array.from(new Set(
      Object.values(def.services)
        .map((svc) => svc.image)
        .filter((img): img is string => typeof img === 'string' && img.length > 0),
    ));
  };

  app.get<{ Params: { id: string } }>(`${prefix}/compose/:id/security`, async (req) => {
    const { user } = options.session(req);
    const id = entityIdSchema.parse(req.params.id);
    const row = options.store.db.prepare('SELECT id, project_id, name, configuration, state, deleted_at FROM compose_workloads WHERE id=? AND deleted_at IS NULL').get(id) as ComposeRow | undefined;
    if (!row || !options.store.canAccess(user, row.project_id)) throw new AppError('NOT_FOUND', 'Compose workload not found', 404);
    const scan = securityStore.getLatestCompletedScan(row.id);
    return {
      workloadId: row.id,
      images: loadComposeImages(row),
      latestScan: scan,
      canWrite: options.store.canAccess(user, row.project_id, true),
    };
  });

  app.post<{ Params: { id: string } }>(
    `${prefix}/compose/:id/security/scan`,
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const { user } = options.session(req, true);
      options.entitlements?.requireFeature('cve_scanner');
      const id = entityIdSchema.parse(req.params.id);
      const row = options.store.db.prepare('SELECT id, project_id, name, configuration, state, deleted_at FROM compose_workloads WHERE id=? AND deleted_at IS NULL').get(id) as ComposeRow | undefined;
      if (!row || !options.store.canAccess(user, row.project_id, true)) throw new AppError('NOT_FOUND', 'Compose workload not found', 404);
      const images = loadComposeImages(row);
      if (images.length === 0) {
        throw new AppError('NO_SCAN_IMAGES', 'Compose workload has no image-based services to scan.', 400);
      }
      const perImage: Array<{ image: string; critical: number; high: number; medium: number; low: number; unknown: number; fixable: number; total: number; osFamily: string | null; osName: string | null; osEosl: boolean }> = [];
      let anyEosl = false;
      let osFamily: string | null = null;
      let osName: string | null = null;
      let scannerVersion: string | null = null;
      let dbUpdatedAt: string | null = null;
      const mergedFindings: AgentSecurityScanResult['findings'] = [];
      for (const img of images) {
        const res = await callAgent<AgentSecurityScanResult>(
          '/security/scan-candidate',
          { image: img, skipDbUpdate: true },
          { ...options.agentConnection, timeoutMs: 240_000 },
        );
        const counts = summarizeFindings(res.findings);
        if (res.osEosl) anyEosl = true;
        if (!osFamily && res.osFamily) { osFamily = res.osFamily; osName = res.osName; }
        if (res.scannerVersion) scannerVersion = res.scannerVersion;
        if (res.dbUpdatedAt) dbUpdatedAt = res.dbUpdatedAt;
        for (const f of res.findings) {
          if (mergedFindings.length < 20_000) mergedFindings.push({ ...f, target: `${img}${f.target ? ` (${f.target})` : ''}` });
        }
        perImage.push({
          image: img,
          critical: counts.critical,
          high: counts.high,
          medium: counts.medium,
          low: counts.low,
          unknown: counts.unknown,
          fixable: counts.fixable,
          total: counts.total,
          osFamily: res.osFamily,
          osName: res.osName,
          osEosl: res.osEosl,
        });
      }
      const latestScan = securityStore.recordDirectCompletedScan(row.id, row.project_id, user.id, {
        imageRef: images.join(', ').slice(0, 300),
        imageDigest: null,
        scannedRunningImage: false,
        osFamily,
        osName,
        osEosl: anyEosl,
        scannerVersion,
        dbUpdatedAt,
        findings: mergedFindings,
      });
      options.store.recordAudit(user.id, 'security.scan.compose', row.id);
      return {
        workloadId: row.id,
        images: perImage,
        latestScan,
      };
    },
  );

  return securityStore;
}
