import { z } from 'zod';

const blueprintIdRegex = /^[a-z0-9][a-z0-9-]{0,62}$/;
const composeNameRegex = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const keyNameRegex = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const slotKeyRegex = /^[a-z][a-z0-9_-]{0,31}$/;
const profileIdRegex = /^[a-z0-9][a-z0-9-]{0,31}$/;
const envNameRegex = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const unsafeTargetPrefixes = ['/proc', '/sys', '/dev', '/run', '/var/run'];

export function isSafeContainerTarget(value: string): boolean {
  return (
    value.length >= 2 &&
    value.length <= 255 &&
    value.startsWith('/') &&
    !/[\\\x00-\x1f]/.test(value) &&
    !value.split('/').includes('..') &&
    !unsafeTargetPrefixes.some(prefix => value === prefix || value.startsWith(`${prefix}/`))
  );
}

export const blueprintComposeNameSchema = z.string().regex(composeNameRegex);
export const blueprintSafeTargetSchema = z.string().refine(isSafeContainerTarget, 'Container target path is unsafe.');

export const pinnedImageSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/, 'Invalid Docker image reference.')
  .refine(
    value => (value.includes(':') || value.includes('@sha256:')) && !value.toLowerCase().endsWith(':latest'),
    'Images must use an explicit non-latest tag or digest.',
  );

export type BlueprintCondition =
  | { input: string; equals: string | number | boolean }
  | { input: string; notEquals: string | number | boolean }
  | { inputTruthy: string }
  | { inputFalsy: string }
  | { domainPresent: string }
  | { domainAbsent: string }
  | { all: BlueprintCondition[] }
  | { any: BlueprintCondition[] };

export const blueprintConditionSchema: z.ZodType<BlueprintCondition> = z.lazy(() =>
  z.preprocess(
    (raw) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'domainAssigned' in raw && !('domainPresent' in raw)) {
        const { domainAssigned, ...rest } = raw as Record<string, unknown>;
        return { ...rest, domainPresent: domainAssigned };
      }
      return raw;
    },
    z.union([
      z.object({ input: z.string().regex(keyNameRegex), equals: z.union([z.string(), z.number(), z.boolean()]) }).strict(),
      z.object({ input: z.string().regex(keyNameRegex), notEquals: z.union([z.string(), z.number(), z.boolean()]) }).strict(),
      z.object({ inputTruthy: z.string().regex(keyNameRegex) }).strict(),
      z.object({ inputFalsy: z.string().regex(keyNameRegex) }).strict(),
      z.object({ domainPresent: z.string().regex(slotKeyRegex) }).strict(),
      z.object({ domainAbsent: z.string().regex(slotKeyRegex) }).strict(),
      z.object({ all: z.array(blueprintConditionSchema).min(1).max(12) }).strict(),
      z.object({ any: z.array(blueprintConditionSchema).min(1).max(12) }).strict(),
    ]),
  ),
);

export const blueprintInputOptionSchema = z
  .object({
    value: z.string().min(1).max(128),
    label: z.string().min(1).max(120),
  })
  .strict();

export const blueprintInputSchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as { group?: unknown }).group === 'general') {
      return { ...(raw as Record<string, unknown>), group: 'basic' };
    }
    return raw;
  },
  z
    .object({
      key: z.string().regex(keyNameRegex),
      label: z.string().min(1).max(80),
      description: z.string().max(300).optional(),
      type: z.enum(['text', 'email', 'password', 'select', 'boolean', 'number']),
      required: z.boolean().optional(),
      default: z.union([z.string().max(2048), z.number().finite(), z.boolean()]).optional(),
      placeholder: z.string().max(200).optional(),
      secret: z.boolean().optional(),
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      pattern: z.string().max(256).optional(),
      options: z.array(blueprintInputOptionSchema).min(1).max(30).optional(),
      group: z.enum(['basic', 'advanced']).optional(),
    })
    .strict()
    .superRefine((item, ctx) => {
      if (item.type === 'select' && !item.options?.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Select input "${item.key}" requires options.` });
      }
      if (item.pattern) {
        try {
          new RegExp(item.pattern);
        } catch {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Input "${item.key}" has an invalid pattern.` });
        }
      }
    }),
);

export const blueprintSecretSchema = z
  .object({
    key: z.string().regex(keyNameRegex),
    format: z.enum(['base64url', 'hex', 'alphanumeric', 'uuid']),
    bytes: z.number().int().min(16).max(64).default(32),
    prefix: z.string().max(32).optional(),
  })
  .strict();

export const blueprintDomainSlotSchema = z
  .object({
    key: z.string().regex(slotKeyRegex),
    label: z.string().min(1).max(80),
    description: z.string().max(300).optional(),
    service: blueprintComposeNameSchema,
    port: z.number().int().min(1).max(65535),
    primary: z.boolean().optional(),
    required: z.boolean().optional(),
    subdomainPrefix: z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/).optional(),
    httpsDefault: z.boolean().optional(),
  })
  .strict();

export const blueprintServiceResourcesSchema = z
  .object({
    cpus: z.number().positive().max(64),
    memoryMb: z.number().int().min(64).max(131072),
  })
  .strict();

export const blueprintResourceProfileSchema = z
  .object({
    id: z.string().regex(profileIdRegex),
    label: z.string().min(1).max(60),
    description: z.string().max(200).optional(),
    services: z.record(blueprintComposeNameSchema, blueprintServiceResourcesSchema),
  })
  .strict();

export const blueprintConfigFileSchema = z
  .object({
    key: blueprintComposeNameSchema,
    service: blueprintComposeNameSchema,
    target: blueprintSafeTargetSchema,
    mode: z.number().int().min(0o400).max(0o777).default(0o444),
    content: z.string().max(65536),
    when: blueprintConditionSchema.optional(),
  })
  .strict();

export const blueprintEnvCaseSchema = z
  .object({
    value: z.string().max(16384),
    when: blueprintConditionSchema.optional(),
  })
  .strict();

export const blueprintEnvValueSchema = z.union([
  z.string().max(16384),
  blueprintEnvCaseSchema,
  z.array(blueprintEnvCaseSchema).min(1).max(10),
]);

export const blueprintHealthcheckSchema = z
  .object({
    test: z.union([z.string().min(1).max(4096), z.array(z.string().min(1).max(4096)).min(1).max(30)]),
    interval: z.string().regex(/^\d+(ms|s|m|h)$/).optional(),
    timeout: z.string().regex(/^\d+(ms|s|m|h)$/).optional(),
    startPeriod: z.string().regex(/^\d+(ms|s|m|h)$/).optional(),
    retries: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const blueprintServiceVolumeSchema = z
  .object({
    volume: blueprintComposeNameSchema,
    target: blueprintSafeTargetSchema,
    readOnly: z.boolean().optional(),
  })
  .strict();

export const blueprintServiceSchema = z
  .object({
    name: blueprintComposeNameSchema,
    image: pinnedImageSchema,
    command: z.union([z.string().max(8192), z.array(z.string().max(8192)).max(100)]).optional(),
    entrypoint: z.union([z.string().max(8192), z.array(z.string().max(8192)).max(100)]).optional(),
    environment: z.record(z.string().regex(envNameRegex), blueprintEnvValueSchema).optional(),
    volumes: z.array(blueprintServiceVolumeSchema).max(20).optional(),
    networks: z.array(blueprintComposeNameSchema).max(20).optional(),
    dependsOn: z.array(blueprintComposeNameSchema).max(20).optional(),
    expose: z.array(z.number().int().min(1).max(65535)).max(20).optional(),
    healthcheck: blueprintHealthcheckSchema.optional(),
    user: z.string().max(128).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
    workingDir: blueprintSafeTargetSchema.optional(),
    init: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    restart: z.enum(['no', 'always', 'on-failure', 'unless-stopped']).optional(),
    resources: blueprintServiceResourcesSchema,
    when: blueprintConditionSchema.optional(),
  })
  .strict();

export const blueprintVolumeSchema = z
  .object({
    name: blueprintComposeNameSchema,
    when: blueprintConditionSchema.optional(),
  })
  .strict();

export const blueprintNetworkSchema = z
  .object({
    name: blueprintComposeNameSchema,
    internal: z.boolean().optional(),
    when: blueprintConditionSchema.optional(),
  })
  .strict();

export const APPLICATION_TEMPLATE_CATEGORIES = [
  'cms',
  'automation',
  'monitoring',
  'storage',
  'analytics',
  'backend',
  'security',
  'developer',
  'project-management',
  'collaboration',
  'database',
  'communication',
  'search',
  'web',
] as const;

export const blueprintCategorySchema = z.enum(APPLICATION_TEMPLATE_CATEGORIES);

export const servusBlueprintSchema = z
  .object({
    $schema: z.string().max(300).optional(),
    schemaVersion: z.literal('servus-blueprint/v1'),
    id: z.string().regex(blueprintIdRegex),
    name: z.string().min(1).max(80),
    tagline: z.string().min(1).max(160),
    description: z.string().min(1).max(2000),
    category: blueprintCategorySchema,
    tags: z.array(z.string().min(1).max(40)).max(20).default([]),
    version: z.string().min(1).max(64),
    publisher: z.string().min(1).max(120),
    icon: z.string().min(1).max(80).optional(),
    homepage: z.string().url().max(300).optional(),
    docsUrl: z.string().url().max(300).optional(),
    sourceUrl: z.string().url().max(300).optional(),
    license: z.string().min(1).max(80).optional(),
    minPanelVersion: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/).max(40).optional(),
    setup: z.string().min(1).max(2000),
    inputs: z.array(blueprintInputSchema).max(30).default([]),
    secrets: z.array(blueprintSecretSchema).max(20).default([]),
    domains: z.array(blueprintDomainSlotSchema).max(10).default([]),
    profiles: z.array(blueprintResourceProfileSchema).min(1).max(6),
    defaultProfile: z.string().regex(profileIdRegex),
    files: z.array(blueprintConfigFileSchema).max(20).default([]),
    volumes: z.array(blueprintVolumeSchema).max(20).default([]),
    networks: z.array(blueprintNetworkSchema).max(10).default([]),
    services: z.array(blueprintServiceSchema).min(1).max(20),
  })
  .strict();

export const servusCatalogSchema = z
  .object({
    schemaVersion: z.literal('servus-catalog/v1'),
    catalogVersion: z.string().min(1).max(64),
    generatedAt: z.string().datetime(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    templates: z.array(servusBlueprintSchema).min(1).max(200),
  })
  .strict();

export type ServusBlueprintV1 = z.infer<typeof servusBlueprintSchema>;
export type ServusTemplateCatalogV1 = z.infer<typeof servusCatalogSchema>;
export type BlueprintInputField = z.infer<typeof blueprintInputSchema>;
export type BlueprintDomainSlot = z.infer<typeof blueprintDomainSlotSchema>;
export type BlueprintResourceProfile = z.infer<typeof blueprintResourceProfileSchema>;
export type ApplicationTemplateCategory = (typeof APPLICATION_TEMPLATE_CATEGORIES)[number];

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const BLUEPRINT_PLACEHOLDER_REGEX = /\{\{([^{}]+)\}\}/g;
const allowedPlaceholderRegex = /^(?:workload\.name|project\.name|inputs\.[a-z][a-zA-Z0-9_]{0,63}|secrets\.[a-z][a-zA-Z0-9_]{0,63}|domains\.[a-z][a-z0-9_-]{0,31}\.(?:host|scheme|url|port))(?:\|[^{}]*)?$/;

function collectPlaceholders(value: string, found: Set<string>) {
  const stripped = value.replace(BLUEPRINT_PLACEHOLDER_REGEX, (_, expr: string) => {
    found.add(expr);
    return '';
  });
  if (stripped.includes('{{') || stripped.includes('}}')) {
    throw new Error('Blueprint contains nested or malformed placeholder braces.');
  }
}

export function evaluateBlueprintCondition(
  condition: BlueprintCondition | undefined,
  inputs: Record<string, string | number | boolean>,
  presentDomains: { has(key: string): boolean },
): boolean {
  if (!condition) return true;
  if ('input' in condition) {
    if ('equals' in condition) return inputs[condition.input] === condition.equals;
    return inputs[condition.input] !== condition.notEquals;
  }
  if ('inputTruthy' in condition) return Boolean(inputs[condition.inputTruthy]);
  if ('inputFalsy' in condition) return !inputs[condition.inputFalsy];
  if ('domainPresent' in condition) return presentDomains.has(condition.domainPresent);
  if ('domainAbsent' in condition) return !presentDomains.has(condition.domainAbsent);
  if ('all' in condition) return condition.all.every(item => evaluateBlueprintCondition(item, inputs, presentDomains));
  return condition.any.some(item => evaluateBlueprintCondition(item, inputs, presentDomains));
}

function assertUniqueKeys(items: string[], label: string) {
  if (new Set(items).size !== items.length) {
    throw new Error(`${label} must have unique identifiers.`);
  }
}

function validateConditionRefs(
  condition: BlueprintCondition | undefined,
  inputKeys: Set<string>,
  domainKeys: Set<string>,
  depth = 0,
) {
  if (!condition) return;
  if (depth > 8) throw new Error('Blueprint condition nesting exceeds maximum depth.');
  if ('input' in condition) {
    if (!inputKeys.has(condition.input)) throw new Error(`Condition references unknown input "${condition.input}".`);
    return;
  }
  if ('inputTruthy' in condition) {
    if (!inputKeys.has(condition.inputTruthy)) throw new Error(`Condition references unknown input "${condition.inputTruthy}".`);
    return;
  }
  if ('inputFalsy' in condition) {
    if (!inputKeys.has(condition.inputFalsy)) throw new Error(`Condition references unknown input "${condition.inputFalsy}".`);
    return;
  }
  if ('domainPresent' in condition) {
    if (!domainKeys.has(condition.domainPresent)) throw new Error(`Condition references unknown domain "${condition.domainPresent}".`);
    return;
  }
  if ('domainAbsent' in condition) {
    if (!domainKeys.has(condition.domainAbsent)) throw new Error(`Condition references unknown domain "${condition.domainAbsent}".`);
    return;
  }
  if ('all' in condition) {
    for (const child of condition.all) validateConditionRefs(child, inputKeys, domainKeys, depth + 1);
    return;
  }
  if ('any' in condition) {
    for (const child of condition.any) validateConditionRefs(child, inputKeys, domainKeys, depth + 1);
  }
}

export function validateBlueprintIntegrity(blueprint: ServusBlueprintV1): void {
  assertUniqueKeys(blueprint.inputs.map(item => item.key), 'Blueprint inputs');
  assertUniqueKeys(blueprint.secrets.map(item => item.key), 'Blueprint secrets');
  assertUniqueKeys(blueprint.domains.map(item => item.key), 'Blueprint domains');
  assertUniqueKeys(blueprint.profiles.map(item => item.id), 'Blueprint profiles');
  assertUniqueKeys(blueprint.files.map(item => item.key), 'Blueprint files');
  assertUniqueKeys(blueprint.volumes.map(item => item.name), 'Blueprint volumes');
  assertUniqueKeys(blueprint.networks.map(item => item.name), 'Blueprint networks');
  assertUniqueKeys(blueprint.services.map(item => item.name), 'Blueprint services');

  const inputKeys = new Set(blueprint.inputs.map(item => item.key));
  const secretKeys = new Set(blueprint.secrets.map(item => item.key));
  const domainKeys = new Set(blueprint.domains.map(item => item.key));
  const volumeNames = new Set(blueprint.volumes.map(item => item.name));
  const networkNames = new Set(blueprint.networks.map(item => item.name));
  const serviceNames = new Set(blueprint.services.map(item => item.name));
  const profileIds = new Set(blueprint.profiles.map(item => item.id));

  if (!profileIds.has(blueprint.defaultProfile)) {
    throw new Error(`Blueprint "${blueprint.id}" defaultProfile "${blueprint.defaultProfile}" does not exist.`);
  }
  if (blueprint.domains.filter(item => item.primary).length > 1) {
    throw new Error(`Blueprint "${blueprint.id}" defines multiple primary domains.`);
  }

  for (const domain of blueprint.domains) {
    if (!serviceNames.has(domain.service)) {
      throw new Error(`Domain slot "${domain.key}" targets unknown service "${domain.service}".`);
    }
  }
  for (const profile of blueprint.profiles) {
    for (const svcName of Object.keys(profile.services)) {
      if (!serviceNames.has(svcName)) {
        throw new Error(`Profile "${profile.id}" targets unknown service "${svcName}".`);
      }
    }
  }
  for (const file of blueprint.files) {
    if (!serviceNames.has(file.service)) {
      throw new Error(`Config file "${file.key}" targets unknown service "${file.service}".`);
    }
    validateConditionRefs(file.when, inputKeys, domainKeys);
  }
  for (const volume of blueprint.volumes) {
    validateConditionRefs(volume.when, inputKeys, domainKeys);
  }
  for (const network of blueprint.networks) {
    validateConditionRefs(network.when, inputKeys, domainKeys);
  }

  const placeholders = new Set<string>();
  collectPlaceholders(blueprint.setup, placeholders);
  for (const file of blueprint.files) collectPlaceholders(file.content, placeholders);

  for (const service of blueprint.services) {
    validateConditionRefs(service.when, inputKeys, domainKeys);
    for (const vol of service.volumes ?? []) {
      if (!volumeNames.has(vol.volume)) {
        throw new Error(`Service "${service.name}" mounts undeclared volume "${vol.volume}".`);
      }
    }
    for (const net of service.networks ?? []) {
      if (!networkNames.has(net)) {
        throw new Error(`Service "${service.name}" uses undeclared network "${net}".`);
      }
    }
    for (const dep of service.dependsOn ?? []) {
      if (!serviceNames.has(dep)) {
        throw new Error(`Service "${service.name}" depends on unknown service "${dep}".`);
      }
    }
    if (typeof service.command === 'string') collectPlaceholders(service.command, placeholders);
    else if (Array.isArray(service.command)) service.command.forEach(entry => collectPlaceholders(entry, placeholders));
    if (typeof service.entrypoint === 'string') collectPlaceholders(service.entrypoint, placeholders);
    else if (Array.isArray(service.entrypoint)) service.entrypoint.forEach(entry => collectPlaceholders(entry, placeholders));
    for (const envEntry of Object.values(service.environment ?? {})) {
      if (typeof envEntry === 'string') {
        collectPlaceholders(envEntry, placeholders);
      } else if (Array.isArray(envEntry)) {
        for (const item of envEntry) {
          validateConditionRefs(item.when, inputKeys, domainKeys);
          collectPlaceholders(item.value, placeholders);
        }
      } else {
        validateConditionRefs(envEntry.when, inputKeys, domainKeys);
        collectPlaceholders(envEntry.value, placeholders);
      }
    }
  }

  for (const rawExpr of placeholders) {
    if (!allowedPlaceholderRegex.test(rawExpr)) {
      throw new Error(`Blueprint "${blueprint.id}" contains unsupported placeholder "{{${rawExpr}}}".`);
    }
    const path = rawExpr.split('|', 1)[0]!;
    const [root, key] = path.split('.');
    if (root === 'inputs' && !inputKeys.has(key!)) {
      throw new Error(`Placeholder "{{${rawExpr}}}" references unknown input "${key}".`);
    }
    if (root === 'secrets' && !secretKeys.has(key!)) {
      throw new Error(`Placeholder "{{${rawExpr}}}" references unknown secret "${key}".`);
    }
    if (root === 'domains' && !domainKeys.has(key!)) {
      throw new Error(`Placeholder "{{${rawExpr}}}" references unknown domain "${key}".`);
    }
  }
}

export function formatMemoryLimit(memoryMb: number): string {
  if (memoryMb >= 1024 && memoryMb % 1024 === 0) {
    return `${memoryMb / 1024}g`;
  }
  return `${memoryMb}m`;
}

export interface TemplateProfileSummary {
  id: string;
  label: string;
  description?: string;
  estimatedMemoryMb: number;
  estimatedCpus: number;
}

export interface TemplateFileSummary {
  key: string;
  service: string;
  target: string;
}

export interface ApplicationTemplate {
  id: string;
  schemaVersion: 'servus-blueprint/v1';
  name: string;
  tagline: string;
  category: ApplicationTemplateCategory;
  tags: string[];
  description: string;
  version: string;
  images: string[];
  setup: string;
  publisher: string;
  icon?: string;
  homepage?: string;
  docsUrl?: string;
  sourceUrl?: string;
  license?: string;
  supportsApiDomain?: boolean;
  inputs: BlueprintInputField[];
  domains: BlueprintDomainSlot[];
  profiles: TemplateProfileSummary[];
  defaultProfile: string;
  files: TemplateFileSummary[];
  servicesCount: number;
  digest: string;
  source: 'bundled' | 'remote' | 'cache' | 'custom';
}

export interface TemplateCatalogStatus {
  source: 'bundled' | 'remote' | 'cache';
  remoteConfigured: boolean;
  apiOrigin?: string;
  catalogUrl?: string;
  catalogVersion: string;
  sha256?: string;
  syncedAt: string | null;
  templateCount: number;
  remoteCount: number;
  lastError?: string;
}

export function toPublicTemplateSummary(
  blueprint: ServusBlueprintV1,
  source: 'bundled' | 'remote' | 'cache' | 'custom' = 'bundled',
  digest?: string,
): ApplicationTemplate {
  const defaultInputs: Record<string, string | number | boolean> = {};
  for (const field of blueprint.inputs) {
    if (field.default !== undefined) defaultInputs[field.key] = field.default;
    else if (field.type === 'boolean') defaultInputs[field.key] = false;
    else defaultInputs[field.key] = '';
  }
  const emptyDomains = new Set<string>();
  const defaultServices = blueprint.services.filter(svc =>
    evaluateBlueprintCondition(svc.when, defaultInputs, emptyDomains),
  );
  const summaryServices = defaultServices.length > 0 ? defaultServices : blueprint.services;

  const profiles: TemplateProfileSummary[] = blueprint.profiles.map(profile => {
    let estimatedMemoryMb = 0;
    let estimatedCpus = 0;
    for (const svc of summaryServices) {
      const override = profile.services[svc.name];
      estimatedMemoryMb += override?.memoryMb ?? svc.resources.memoryMb;
      estimatedCpus += override?.cpus ?? svc.resources.cpus;
    }
    return {
      id: profile.id,
      label: profile.label,
      ...(profile.description ? { description: profile.description } : {}),
      estimatedMemoryMb,
      estimatedCpus: Math.round(estimatedCpus * 100) / 100,
    };
  });

  return {
    id: blueprint.id,
    schemaVersion: blueprint.schemaVersion,
    name: blueprint.name,
    tagline: blueprint.tagline,
    category: blueprint.category,
    tags: blueprint.tags,
    description: blueprint.description,
    version: blueprint.version,
    images: summaryServices.map(service => service.image),
    setup: blueprint.setup,
    publisher: blueprint.publisher,
    ...(blueprint.icon ? { icon: blueprint.icon } : {}),
    ...(blueprint.homepage ? { homepage: blueprint.homepage } : {}),
    ...(blueprint.docsUrl ? { docsUrl: blueprint.docsUrl } : {}),
    ...(blueprint.sourceUrl ? { sourceUrl: blueprint.sourceUrl } : {}),
    ...(blueprint.license ? { license: blueprint.license } : {}),
    ...(blueprint.domains.some(domain => domain.key === 'api') ? { supportsApiDomain: true } : {}),
    inputs: blueprint.inputs,
    domains: blueprint.domains,
    profiles,
    defaultProfile: blueprint.defaultProfile,
    files: blueprint.files.map(file => ({ key: file.key, service: file.service, target: file.target })),
    servicesCount: summaryServices.length,
    digest: digest ?? `${blueprint.id}@${blueprint.version}`,
    source,
  };
}
