import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { z } from 'zod';
import {
  BUNDLED_BLUEPRINTS,
  type ApplicationTemplateId,
  type ServusBlueprintV1,
} from '../shared/templates.js';
import {
  toPublicTemplateSummary,
} from '../shared/template-blueprint.js';
import {
  BlueprintCompilationError,
  compileBlueprintToCompose,
  computeBlueprintDigest,
  parseBlueprintText,
  type BlueprintCompileContext,
} from './blueprint-compiler.js';
import {
  compileBlueprintToServices,
  detectManagedDatabaseKind,
} from './blueprint-services.js';
import { composeDomainSchema, composeName, type ComposeConfiguration } from '../shared/compose.js';
import type { User } from '../shared/types.js';
import type { registerCompose } from './compose.js';
import { AppError } from './errors.js';
import { parseComposeDefinition } from '../agent/compose-configuration.js';
import type { Store } from './store.js';
import {
  assertHostDomainOwnership,
  generatedApplicationHostname,
  type HostDomainManager,
} from './host-domain.js';
import { TemplateCatalogManager, type TemplateCatalogOptions } from './templates-catalog.js';

export const templateInputSchema = z
  .object({
    name: composeName,
    hostname: composeDomainSchema.shape.hostname.optional(),
    apiHostname: composeDomainSchema.shape.hostname.optional(),
    domains: z
      .record(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), composeDomainSchema.shape.hostname)
      .optional(),
    autoDomain: z.boolean().optional(),
    profile: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/).optional(),
    deployMode: z.enum(['services', 'compose']).optional(),
    inputs: z
      .record(
        z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/),
        z.union([z.string().max(4096), z.number().finite(), z.boolean()]),
      )
      .optional(),
  })
  .strict();

export type TemplateInput = z.infer<typeof templateInputSchema>;

const blueprintParseSchema = z
  .object({
    content: z.string().min(1).max(131072),
  })
  .strict();

const customTemplateInputSchema = templateInputSchema
  .extend({
    content: z.string().min(1).max(131072),
  })
  .strict();

function parseBlueprintOrThrow(rawContent: string): ServusBlueprintV1 {
  try {
    return parseBlueprintText(rawContent);
  } catch (error) {
    if (error instanceof BlueprintCompilationError) {
      throw new AppError(error.code, error.message, error.status);
    }
    throw error;
  }
}

function resolveBlueprintRef(idOrBlueprint: ApplicationTemplateId | string | ServusBlueprintV1): ServusBlueprintV1 {
  if (typeof idOrBlueprint !== 'string') return idOrBlueprint;
  const blueprint = BUNDLED_BLUEPRINTS.find(item => item.id === idOrBlueprint);
  if (!blueprint) throw new AppError('TEMPLATE_NOT_FOUND', 'Application template not found.', 404);
  return blueprint;
}

/** Build independently maintained Compose configuration from a blueprint; never return generated secrets. */
export function templateConfiguration(
  idOrBlueprint: ApplicationTemplateId | string | ServusBlueprintV1,
  input: TemplateInput,
  context: BlueprintCompileContext = {},
): ComposeConfiguration {
  const blueprint = resolveBlueprintRef(idOrBlueprint);
  let compiled;
  try {
    compiled = compileBlueprintToCompose(blueprint, input, context);
  } catch (error) {
    if (error instanceof BlueprintCompilationError) {
      throw new AppError(error.code, error.message, error.status);
    }
    throw error;
  }

  const yaml = stringify(compiled.definition);
  parseComposeDefinition(yaml);

  return {
    source: { type: 'inline', yaml },
    domains: compiled.domains.map(domain => ({
      hostname: domain.hostname,
      service: domain.service,
      port: domain.port,
      https: domain.https,
    })),
  };
}

interface TemplateOptions {
  session: (request: FastifyRequest, mutation?: boolean) => { user: User };
  administrator?: (request: FastifyRequest, mutation?: boolean) => User;
  projectAccess: (user: User, projectId: string, write?: boolean) => unknown;
  createWorkload: ReturnType<typeof registerCompose>['createWorkload'];
  store?: Store;
  hostDomains?: HostDomainManager;
  templatesCatalog?: TemplateCatalogOptions;
}

function toPublicTemplateWithResources(
  blueprint: ServusBlueprintV1,
  source: Parameters<typeof toPublicTemplateSummary>[1],
  digest?: string,
) {
  return {
    ...toPublicTemplateSummary(blueprint, source, digest),
    volumesCount: blueprint.volumes.length,
    serviceSummaries: blueprint.services.map(service => ({
      name: service.name,
      image: service.image,
      isDatabase: detectManagedDatabaseKind(service.image) !== null,
    })),
  };
}

export function registerTemplates(app: FastifyInstance, options: TemplateOptions) {
  const catalogManager = new TemplateCatalogManager(options.templatesCatalog);

  app.get('/api/v1/templates', async request => {
    options.session(request);
    const resolved = await catalogManager.getCatalog(false);
    return {
      templates: resolved.blueprints.map(blueprint =>
        toPublicTemplateWithResources(blueprint, resolved.sources.get(blueprint.id) ?? 'bundled'),
      ),
      catalog: resolved.status,
    };
  });

  app.post('/api/v1/templates/sync', async request => {
    if (options.administrator) {
      options.administrator(request, true);
    } else {
      const { user } = options.session(request, true);
      if (user.role !== 'admin') throw new AppError('FORBIDDEN', 'Administrator access required', 403);
    }
    z.object({}).strict().parse(request.body ?? {});
    if (!catalogManager.remoteConfigured) {
      throw new AppError('TEMPLATE_CATALOG_UNCONFIGURED', 'Remote templates catalog API is not configured.', 400);
    }
    try {
      const resolved = await catalogManager.getCatalog(true);
      return {
        templates: resolved.blueprints.map(blueprint =>
          toPublicTemplateWithResources(blueprint, resolved.sources.get(blueprint.id) ?? 'bundled'),
        ),
        catalog: resolved.status,
      };
    } catch (error) {
      throw new AppError(
        'TEMPLATE_CATALOG_SYNC_FAILED',
        error instanceof Error ? error.message : 'Unable to sync remote templates catalog.',
        502,
      );
    }
  });

  function deployBlueprintWorkload(
    projectId: string,
    user: User,
    blueprint: ServusBlueprintV1,
    input: TemplateInput,
    key: string,
    operation: 'template.create' | 'template.custom_create',
  ) {
    const project = options.store?.getProject(projectId);
    const hostStatus = options.hostDomains?.status();
    const compileContext: BlueprintCompileContext = {
      projectName: project?.name,
      hostDomain: hostStatus ? { ready: hostStatus.ready, hostname: hostStatus.hostname } : undefined,
      generateHostname: generatedApplicationHostname,
    };

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          operation,
          projectId,
          templateId: blueprint.id,
          templateVersion: blueprint.version,
          templateDigest: computeBlueprintDigest(blueprint),
          input,
        }),
      )
      .digest('hex');

    if (input.deployMode !== 'compose' && options.store) {
      let compiled;
      try {
        compiled = compileBlueprintToServices(blueprint, input, compileContext);
      } catch (error) {
        if (error instanceof BlueprintCompilationError) {
          throw new AppError(error.code, error.message, error.status);
        }
        throw error;
      }

      for (const item of compiled.items) {
        const itemDomains = item.input.domains ?? [];
        if (itemDomains.length > 0) {
          assertHostDomainOwnership(options.store, {
            hostname: itemDomains[0]!.hostname,
            domains: itemDomains,
          });
        }
      }

      return options.store.createServiceStack(projectId, compiled.items, user.id, {
        idempotencyKey: key,
        requestHash,
        primaryKey: compiled.primaryKey,
        auditOperation: operation,
      });
    }

    const configuration = templateConfiguration(blueprint, input, compileContext);

    if (options.store && configuration.domains.length > 0) {
      assertHostDomainOwnership(options.store, {
        hostname: configuration.domains[0]!.hostname,
        domains: configuration.domains.map(domain => ({ hostname: domain.hostname, port: domain.port })),
      });
    }

    return {
      mode: 'compose' as const,
      ...options.createWorkload({
        projectId,
        user,
        name: input.name,
        configuration,
        key,
        requestHash,
      }),
    };
  }

  app.post('/api/v1/templates/parse', async request => {
    options.session(request, true);
    const { content } = blueprintParseSchema.parse(request.body);
    const blueprint = parseBlueprintOrThrow(content);
    return {
      template: toPublicTemplateWithResources(blueprint, 'custom', computeBlueprintDigest(blueprint)),
    };
  });

  app.post<{ Params: { id: string } }>(
    '/api/v1/projects/:id/templates/custom',
    async (request, reply) => {
      const { user } = options.session(request, true);
      options.projectAccess(user, request.params.id, true);
      const { content, ...input } = customTemplateInputSchema.parse(request.body);
      const key = z.string().min(1).max(128).parse(request.headers['idempotency-key']);
      const blueprint = parseBlueprintOrThrow(content);
      const result = deployBlueprintWorkload(request.params.id, user, blueprint, input, key, 'template.custom_create');
      return reply.code(202).send(result);
    },
  );

  app.post<{ Params: { id: string; templateId: string } }>(
    '/api/v1/projects/:id/templates/:templateId',
    async (request, reply) => {
      const { user } = options.session(request, true);
      options.projectAccess(user, request.params.id, true);
      const blueprint = await catalogManager.getBlueprint(request.params.templateId);
      if (!blueprint) throw new AppError('TEMPLATE_NOT_FOUND', 'Application template not found.', 404);
      const input = templateInputSchema.parse(request.body);
      const key = z.string().min(1).max(128).parse(request.headers['idempotency-key']);
      const result = deployBlueprintWorkload(request.params.id, user, blueprint, input, key, 'template.create');
      return reply.code(202).send(result);
    },
  );
}
