import { randomBytes } from 'node:crypto';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type {
  DomainConfig,
  EnvironmentVariable,
  MountConfig,
  ServiceHealthcheckConfig,
  ServiceInput,
  ServiceKind,
} from '../shared/types.js';
import type { ComposeConfiguration } from '../shared/compose.js';
import { appendBlueprintStackMarker, type BlueprintStackMeta } from '../shared/blueprint-stack.js';
import {
  evaluateBlueprintCondition,
  servusBlueprintSchema,
  type ServusBlueprintV1,
} from '../shared/template-blueprint.js';
import { parseComposeDefinition, type ComposeDefinition } from '../agent/compose-configuration.js';
import { AppError } from './errors.js';
import { normalizeServiceInput } from './configuration.js';
import {
  BlueprintCompilationError,
  generateBlueprintSecrets,
  renderTemplateString,
  resolveDomains,
  resolveInputs,
  type BlueprintCompileContext,
  type BlueprintCompileRequest,
} from './blueprint-compiler.js';

type ManagedDatabaseKind = Exclude<ServiceKind, 'app'>;

export interface CompiledServiceNode {
  key: string;
  input: ServiceInput;
  dependsOnKeys: string[];
}

export interface CompiledServicesGraph {
  primaryKey: string;
  items: CompiledServiceNode[];
  setup: string;
}

interface RawServiceSpec {
  key: string;
  image: string;
  environment: Record<string, string>;
  rawEnvMeta?: Record<string, unknown>;
  mounts: MountConfig[];
  command?: string[];
  entrypoint?: string[];
  user?: string;
  workingDir?: string;
  readOnly?: boolean;
  cpus?: number;
  memoryMb?: number;
  restartPolicy?: 'always' | 'on-failure' | 'none';
  dependsOn: string[];
  exposePort?: number;
  healthcheck?: ServiceHealthcheckConfig;
}

const VALID_DB_IDENTIFIER = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const SECRET_KEY_PATTERN = /(PASS|PASSWORD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|AUTH|COOKIE|ENCRYPTION|JWT|SESSION|CIPHER|SALT|DATABASE_URL|REDIS_URL|NC_DB|^REDIS$)/i;

export function toServiceSlug(raw: string, fallback = 'service'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const trimmed = cleaned.slice(0, 63).replace(/-+$/g, '');
  return trimmed || fallback;
}

function allocateServiceName(baseSlug: string, suffixSlug: string | null, used: Set<string>): string {
  const buildCandidate = (stem: string, extra?: string) => {
    const tail = extra ? `-${extra}` : '';
    const maxStem = Math.max(1, 63 - tail.length);
    const trimmedStem = stem.slice(0, maxStem).replace(/-+$/g, '') || 'svc';
    return `${trimmedStem}${tail}`;
  };
  const desiredStem = suffixSlug
    ? `${baseSlug.slice(0, Math.max(1, 62 - suffixSlug.length)).replace(/-+$/g, '')}-${suffixSlug}`
    : baseSlug;
  let candidate = buildCandidate(desiredStem);
  let counter = 2;
  while (used.has(candidate)) {
    candidate = buildCandidate(desiredStem, String(counter));
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

function parseDurationSeconds(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toLowerCase();
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/);
  if (!match) return undefined;
  const num = Number(match[1]);
  const unit = match[2] ?? 's';
  if (unit === 'ms') return Math.max(1, Math.round(num / 1000));
  if (unit === 'm') return Math.round(num * 60);
  if (unit === 'h') return Math.round(num * 3600);
  return Math.round(num);
}

function clamp(num: number | undefined, min: number, max: number, fallback: number): number {
  if (num === undefined || !Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function convertHealthcheck(hc: {
  test?: unknown;
  interval?: unknown;
  timeout?: unknown;
  startPeriod?: unknown;
  start_period?: unknown;
  retries?: unknown;
} | undefined): ServiceHealthcheckConfig | undefined {
  if (!hc || hc.test === undefined || hc.test === null) return undefined;
  let command: string[] | undefined;
  if (typeof hc.test === 'string') {
    command = ['sh', '-c', hc.test];
  } else if (Array.isArray(hc.test) && hc.test.length > 0) {
    const items = hc.test.map(String);
    if (items[0] === 'NONE') return undefined;
    if (items[0] === 'CMD-SHELL' && items.length >= 2) {
      command = ['sh', '-c', items.slice(1).join(' ')];
    } else if (items[0] === 'CMD' && items.length >= 2) {
      command = items.slice(1);
    } else if (items[0] !== 'CMD' && items[0] !== 'CMD-SHELL') {
      command = items;
    }
  }
  if (!command || command.length === 0 || command.length > 16) return undefined;
  return {
    command: command.map(part => part.slice(0, 256)),
    intervalSeconds: clamp(parseDurationSeconds(hc.interval), 5, 300, 30),
    timeoutSeconds: clamp(parseDurationSeconds(hc.timeout), 1, 60, 5),
    retries: clamp(typeof hc.retries === 'number' ? hc.retries : Number(hc.retries), 1, 20, 3),
    startPeriodSeconds: clamp(parseDurationSeconds(hc.startPeriod ?? hc.start_period), 0, 300, 0),
  };
}

function parseMemoryMb(limit: unknown): number | undefined {
  if (typeof limit === 'number' && Number.isFinite(limit)) return Math.round(limit);
  if (typeof limit !== 'string') return undefined;
  const match = limit.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([kmg]?b?)?$/);
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = (match[2] ?? 'm')[0];
  if (unit === 'g') return Math.round(value * 1024);
  if (unit === 'k') return Math.max(32, Math.round(value / 1024));
  return Math.round(value);
}

function normalizeRestartPolicy(raw: unknown): 'always' | 'on-failure' | 'none' {
  if (raw === 'no' || raw === 'none') return 'none';
  if (raw === 'on-failure') return 'on-failure';
  return 'always';
}

function officialImageRepo(image: string): string {
  const noDigest = image.toLowerCase().split('@')[0]!;
  const colonIdx = noDigest.lastIndexOf(':');
  const slashIdx = noDigest.lastIndexOf('/');
  const repo = colonIdx > slashIdx ? noDigest.slice(0, colonIdx) : noDigest;
  return repo.replace(/^(?:docker\.io\/)?(?:library\/)?/, '');
}

export function detectManagedDatabaseKind(image: string): ManagedDatabaseKind | null {
  const repo = officialImageRepo(image);
  if (repo === 'postgres') return 'postgres';
  if (repo === 'mariadb') return 'mariadb';
  if (repo === 'mysql') return 'mysql';
  if (repo === 'redis') return 'redis';
  if (repo === 'mongo') return 'mongodb';
  return null;
}

const STANDARD_DB_DATA_TARGETS: Record<ManagedDatabaseKind, string> = {
  postgres: '/var/lib/postgresql/data',
  mariadb: '/var/lib/mysql',
  mysql: '/var/lib/mysql',
  redis: '/data',
  mongodb: '/data/db',
};

const DB_RESERVED_PREFIX: Record<ManagedDatabaseKind, RegExp> = {
  postgres: /^POSTGRES_/,
  mariadb: /^(MARIADB_|MYSQL_)/,
  mysql: /^(MYSQL_|MARIADB_)/,
  redis: /^REDIS_/,
  mongodb: /^MONGO_/,
};

function extractRedisPassword(command: string[] | undefined, env: Record<string, string>): { password?: string; clean: boolean } {
  if (env.REDIS_PASSWORD && env.REDIS_PASSWORD.length >= 12 && env.REDIS_PASSWORD.length <= 128 && (!command || !command.length)) {
    return { password: env.REDIS_PASSWORD, clean: true };
  }
  if (!command || command.length === 0) return { clean: true };
  if (command[0] !== 'redis-server') return { clean: false };
  let password: string | undefined;
  for (let i = 1; i < command.length; i += 1) {
    const token = command[i]!;
    if (token === '--requirepass') {
      const next = command[i + 1];
      if (!next) return { clean: false };
      password = next;
      i += 1;
      continue;
    }
    if (token.startsWith('--requirepass=')) {
      password = token.slice('--requirepass='.length);
      continue;
    }
    if (token === '--appendonly') {
      i += 1;
      continue;
    }
    return { clean: false };
  }
  return { password, clean: true };
}

interface ManagedDbMatch {
  kind: ManagedDatabaseKind;
  image: string;
  database: { database: string; user: string; password?: string };
  mounts: MountConfig[];
  environment: Record<string, string>;
}

function imageTagOf(image: string): string {
  const noDigest = image.split('@')[0]!;
  const colonIdx = noDigest.lastIndexOf(':');
  const slashIdx = noDigest.lastIndexOf('/');
  return colonIdx > slashIdx ? noDigest.slice(colonIdx + 1) : '';
}

function tryConvertToManagedDatabase(spec: RawServiceSpec, soleService: boolean): ManagedDbMatch | null {
  const kind = detectManagedDatabaseKind(spec.image);
  if (!kind) return null;

  // Managed Postgres enforces exact supported alpine images in agent/runtime.ts.
  let managedImage = spec.image;
  if (kind === 'postgres') {
    if (spec.image === 'postgres:17-alpine' || spec.image === 'postgres:18-alpine') {
      managedImage = spec.image;
    } else {
      const tag = imageTagOf(spec.image);
      if (/^18(?:[.-]|$)/.test(tag)) {
        managedImage = 'postgres:18-alpine';
      } else if (/^(?:14|15|16|17)(?:[.-]|$)/.test(tag)) {
        managedImage = 'postgres:17-alpine';
      } else {
        return null;
      }
    }
  }
  if (spec.entrypoint?.length || spec.user || spec.workingDir || spec.readOnly) {
    return null;
  }
  if (kind !== 'redis' && spec.command?.length) {
    return null;
  }
  if (spec.mounts.some(mount => mount.type === 'file' || mount.type === 'bind')) {
    return null;
  }

  const expectedTarget = STANDARD_DB_DATA_TARGETS[kind];
  const extraMounts = spec.mounts.filter(mount => mount.target !== expectedTarget);
  if (extraMounts.length > 0) return null;

  // Protected Postgres creation insists on clean default mount + no PGDATA env.
  if (kind === 'postgres' && spec.environment.PGDATA !== undefined) {
    return null;
  }

  const filteredEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.environment)) {
    if (!DB_RESERVED_PREFIX[kind].test(k)) {
      filteredEnv[k] = v;
    }
  }
  // Managed databases cannot carry arbitrary leftover custom env unless ignored/clean.
  if (Object.keys(filteredEnv).length > 0) {
    return null;
  }

  let database = 'app';
  let user = kind === 'redis' ? 'default' : 'app';
  let password: string | undefined;

  if (kind === 'postgres') {
    database = spec.environment.POSTGRES_DB?.trim() || 'app';
    user = spec.environment.POSTGRES_USER?.trim() || 'app';
    password = spec.environment.POSTGRES_PASSWORD;
  } else if (kind === 'mariadb') {
    database = spec.environment.MARIADB_DATABASE?.trim() || spec.environment.MYSQL_DATABASE?.trim() || 'app';
    user = spec.environment.MARIADB_USER?.trim() || spec.environment.MYSQL_USER?.trim() || 'app';
    password = spec.environment.MARIADB_PASSWORD ?? spec.environment.MYSQL_PASSWORD;
  } else if (kind === 'mysql') {
    database = spec.environment.MYSQL_DATABASE?.trim() || 'app';
    user = spec.environment.MYSQL_USER?.trim() || 'app';
    password = spec.environment.MYSQL_PASSWORD;
  } else if (kind === 'mongodb') {
    database = spec.environment.MONGO_INITDB_DATABASE?.trim() || 'app';
    user = spec.environment.MONGO_INITDB_ROOT_USERNAME?.trim() || 'app';
    password = spec.environment.MONGO_INITDB_ROOT_PASSWORD;
  } else if (kind === 'redis') {
    const parsedRedis = extractRedisPassword(spec.command, spec.environment);
    if (!parsedRedis.clean) return null;
    if (parsedRedis.password !== undefined) {
      password = parsedRedis.password;
    } else if (soleService) {
      password = randomBytes(24).toString('base64url');
    } else {
      // Companion app expects unauthenticated redis if no --requirepass was configured.
      return null;
    }
    database = 'app';
    user = 'default';
  }

  if (!VALID_DB_IDENTIFIER.test(database) || database.length > 63) return null;
  if (!VALID_DB_IDENTIFIER.test(user) || user.length > 63) return null;
  if (password !== undefined && (password.length < 12 || password.length > 128)) return null;

  return {
    kind,
    image: managedImage,
    database: { database, user, ...(password !== undefined ? { password } : {}) },
    mounts: [],
    environment: {},
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function rewriteServiceHostReferences(
  text: string,
  hostMap: Map<string, string>,
  options: { allowBareMatch?: boolean } = {},
): string {
  let result = text;
  for (const [oldHost, newHost] of hostMap) {
    if (!oldHost || oldHost === newHost) continue;
    const escaped = escapeRegex(oldHost);
    if (options.allowBareMatch && result.trim() === oldHost) {
      return newHost;
    }
    // Rewrite URL authorities (`://host`, `@host`, `//host`), config `host = "old"`, and `host:port`.
    result = result.replace(
      new RegExp(`((?:://|@|//|\\bhost\\s*[:=]\\s*["']?))${escaped}(?=(?:[:/?#"'\`\\s]|$))`, 'gi'),
      `$1${newHost}`,
    );
    result = result.replace(
      new RegExp(`(^|[\\s,'"=])${escaped}(?=:\\d{1,5}(?:[/?#,\\s'"\`]|$))`, 'g'),
      `$1${newHost}`,
    );
  }
  return result;
}

function isSensitiveEnvVar(key: string, rawTemplateValue?: unknown): boolean {
  if (typeof rawTemplateValue === 'string' && rawTemplateValue.includes('{{secrets.')) {
    return true;
  }
  if (typeof rawTemplateValue === 'object' && rawTemplateValue !== null) {
    const serialized = JSON.stringify(rawTemplateValue);
    if (serialized.includes('{{secrets.')) return true;
  }
  return SECRET_KEY_PATTERN.test(key);
}

function topologicalOrder(services: RawServiceSpec[]): RawServiceSpec[] {
  const byKey = new Map(services.map(item => [item.key, item]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: RawServiceSpec[] = [];

  const visit = (node: RawServiceSpec) => {
    if (visited.has(node.key)) return;
    if (visiting.has(node.key)) {
      throw new BlueprintCompilationError('TEMPLATE_CYCLE', `Circular service dependency involving "${node.key}".`, 400);
    }
    visiting.add(node.key);
    for (const depKey of node.dependsOn) {
      const dep = byKey.get(depKey);
      if (dep) visit(dep);
    }
    visiting.delete(node.key);
    visited.add(node.key);
    ordered.push(node);
  };

  for (const node of services) visit(node);
  return ordered;
}

function withOptionalBlueprintMeta(notes: string, meta?: BlueprintStackMeta): string {
  const truncated = notes.slice(0, 2000);
  return meta ? appendBlueprintStackMarker(truncated, meta) : truncated;
}

function compileRawGraphToServices(params: {
  baseName: string;
  rawServices: RawServiceSpec[];
  domainsByServiceKey: Map<string, DomainConfig[]>;
  primaryKey: string;
  setup: string;
  safeSetup?: string;
  templateLabel?: string;
  blueprintMeta?: BlueprintStackMeta;
}): CompiledServicesGraph {
  const ordered = topologicalOrder(params.rawServices);
  const usedNames = new Set<string>();
  const hostMap = new Map<string, string>();

  // Assign primary service the clean requested base name first so no companion steals it.
  const primarySpec = ordered.find(item => item.key === params.primaryKey) ?? ordered[0]!;
  const baseSlug = toServiceSlug(params.baseName, 'app');
  const assignedPrimaryName = allocateServiceName(baseSlug, null, usedNames);
  hostMap.set(primarySpec.key, assignedPrimaryName);

  for (const svc of ordered) {
    if (svc.key === primarySpec.key) continue;
    const svcSlug = toServiceSlug(svc.key, 'svc');
    hostMap.set(svc.key, allocateServiceName(baseSlug, svcSlug, usedNames));
  }

  const stackSummary = ordered.map(svc => hostMap.get(svc.key)!).join(', ');
  const soleService = ordered.length === 1;
  const items: CompiledServiceNode[] = [];

  for (const svc of ordered) {
    const finalName = hostMap.get(svc.key)!;
    const serviceDomains = params.domainsByServiceKey.get(svc.key) ?? [];
    const managedDb = serviceDomains.length === 0 ? tryConvertToManagedDatabase(svc, soleService) : null;

    const rewrittenMounts: MountConfig[] = [];
    const usedMountNames = new Set<string>();
    const targetMounts = managedDb ? managedDb.mounts : svc.mounts;
    for (const mount of targetMounts) {
      const baseMountSlug = toServiceSlug(mount.name, 'mount');
      let mountName = baseMountSlug;
      let idx = 2;
      while (usedMountNames.has(mountName)) {
        mountName = `${baseMountSlug.slice(0, Math.max(1, 61 - String(idx).length))}-${idx}`;
        idx += 1;
      }
      usedMountNames.add(mountName);

      if (mount.type === 'file') {
        rewrittenMounts.push({
          ...mount,
          name: mountName,
          readOnly: true,
          content: rewriteServiceHostReferences(mount.content ?? '', hostMap),
        });
      } else {
        rewrittenMounts.push({
          ...mount,
          name: mountName,
        });
      }
    }

    const resources =
      svc.cpus !== undefined || svc.memoryMb !== undefined
        ? {
            ...(svc.cpus !== undefined ? { cpu: svc.cpus } : {}),
            ...(svc.memoryMb !== undefined ? { memoryMb: svc.memoryMb } : {}),
          }
        : undefined;

    if (managedDb) {
      const dbInput = normalizeServiceInput({
        name: finalName,
        kind: managedDb.kind,
        image: managedDb.image,
        replicas: 1,
        domains: [],
        mounts: rewrittenMounts,
        ...(resources ? { resources } : {}),
        restartPolicy: svc.restartPolicy ?? 'always',
        database: managedDb.database,
        notes: withOptionalBlueprintMeta(
          params.templateLabel
            ? `Managed ${managedDb.kind} database for ${params.templateLabel} (${assignedPrimaryName}). Stack services: ${stackSummary}.`
            : `Managed ${managedDb.kind} database imported alongside ${assignedPrimaryName}.`,
          params.blueprintMeta,
        ),
      });
      items.push({
        key: svc.key,
        input: dbInput,
        dependsOnKeys: svc.dependsOn.filter(dep => ordered.some(candidate => candidate.key === dep)),
      });
      continue;
    }

    const envList: EnvironmentVariable[] = [];
    for (const [envKey, envValue] of Object.entries(svc.environment)) {
      const rewrittenValue = rewriteServiceHostReferences(envValue, hostMap, {
        allowBareMatch: /(^|_)host$/i.test(envKey) || /^host$/i.test(envKey),
      });
      const secret = isSensitiveEnvVar(envKey, svc.rawEnvMeta?.[envKey]);
      envList.push({
        name: envKey,
        value: rewrittenValue,
        secret,
      });
    }

    const rewrittenCommand = svc.command?.map(arg => rewriteServiceHostReferences(arg, hostMap));
    const rewrittenEntrypoint = svc.entrypoint?.map(arg => rewriteServiceHostReferences(arg, hostMap));
    const baseNotes = params.templateLabel
      ? `${params.templateLabel} (${assignedPrimaryName}). Stack services: ${stackSummary}.`
      : `Imported service stack: ${stackSummary}.`;
    const rawServiceNotes =
      svc.key === primarySpec.key && params.templateLabel && params.safeSetup
        ? `${baseNotes} Setup: ${params.safeSetup}`
        : baseNotes;
    const serviceNotes = withOptionalBlueprintMeta(rawServiceNotes, params.blueprintMeta);

    const appInput = normalizeServiceInput({
      name: finalName,
      kind: 'app',
      image: svc.image,
      replicas: 1,
      port: serviceDomains[0]?.port ?? svc.exposePort ?? 80,
      domains: serviceDomains,
      environment: envList,
      mounts: rewrittenMounts,
      ...(resources ? { resources } : {}),
      ...(rewrittenCommand?.length ? { command: rewrittenCommand } : {}),
      ...(rewrittenEntrypoint?.length ? { entrypoint: rewrittenEntrypoint } : {}),
      ...(svc.user ? { user: svc.user } : {}),
      ...(svc.workingDir ? { workingDir: svc.workingDir } : {}),
      ...(svc.readOnly ? { readOnly: true } : {}),
      ...(svc.healthcheck ? { healthcheck: svc.healthcheck } : {}),
      restartPolicy: svc.restartPolicy ?? 'always',
      notes: serviceNotes,
    });

    items.push({
      key: svc.key,
      input: appInput,
      dependsOnKeys: svc.dependsOn.filter(dep => ordered.some(candidate => candidate.key === dep)),
    });
  }

  return {
    primaryKey: primarySpec.key,
    items,
    setup: params.setup,
  };
}

function asArrayCommand(value: string | string[] | undefined, render: (s: string) => string): string[] | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return value.map(render);
  return ['sh', '-c', render(value)];
}

export function compileBlueprintToServices(
  blueprint: ServusBlueprintV1,
  request: BlueprintCompileRequest,
  context: BlueprintCompileContext = {},
): CompiledServicesGraph {
  const validBlueprint = servusBlueprintSchema.parse(blueprint);
  const profileId = request.profile ?? validBlueprint.defaultProfile;
  const profile = validBlueprint.profiles.find(item => item.id === profileId);
  if (!profile) {
    throw new BlueprintCompilationError('TEMPLATE_PROFILE', `Unknown resource profile "${profileId}".`, 400);
  }

  const inputs = resolveInputs(validBlueprint, request.inputs);
  const domains = resolveDomains(validBlueprint, request, context);
  const secrets = generateBlueprintSecrets(validBlueprint, context.entropy);
  const projectName = context.projectName ?? 'servus';

  const render = (text: string) => renderTemplateString(text, request.name, projectName, inputs, secrets, domains);

  const activeServicesList = validBlueprint.services.filter(service => evaluateBlueprintCondition(service.when, inputs, domains));
  const activeServiceNames = new Set(activeServicesList.map(service => service.name));
  const activeVolumeNames = new Set(
    validBlueprint.volumes.filter(v => evaluateBlueprintCondition(v.when, inputs, domains)).map(v => v.name),
  );
  const activeFiles = validBlueprint.files.filter(
    file => activeServiceNames.has(file.service) && evaluateBlueprintCondition(file.when, inputs, domains),
  );

  const domainsByServiceKey = new Map<string, DomainConfig[]>();
  const primarySlot = validBlueprint.domains.find(slot => slot.primary) ?? validBlueprint.domains[0];
  let primaryKey = primarySlot && activeServiceNames.has(primarySlot.service) ? primarySlot.service : '';

  for (const binding of domains.values()) {
    if (!activeServiceNames.has(binding.slot.service)) {
      throw new BlueprintCompilationError('TEMPLATE_DOMAIN', `Service "${binding.slot.service}" is disabled for the selected options.`, 400);
    }
    const list = domainsByServiceKey.get(binding.slot.service) ?? [];
    list.push({
      hostname: binding.hostname,
      port: binding.slot.port,
      primary: binding.slot.key === primarySlot?.key,
      https: binding.https,
    });
    domainsByServiceKey.set(binding.slot.service, list);
  }

  if (!primaryKey) {
    const firstApp = activeServicesList.find(svc => !detectManagedDatabaseKind(svc.image));
    primaryKey = firstApp?.name ?? activeServicesList[0]!.name;
  }

  const rawServices: RawServiceSpec[] = activeServicesList.map(service => {
    const profileOverride = profile.services[service.name];
    const cpus = profileOverride?.cpus ?? service.resources.cpus;
    const memoryMb = profileOverride?.memoryMb ?? service.resources.memoryMb;

    const envMap: Record<string, string> = {};
    const rawEnvMeta: Record<string, unknown> = {};
    for (const [key, rawValue] of Object.entries(service.environment ?? {})) {
      if (typeof rawValue === 'string') {
        envMap[key] = render(rawValue);
        rawEnvMeta[key] = rawValue;
      } else if (Array.isArray(rawValue)) {
        const matched = rawValue.find(entry => evaluateBlueprintCondition(entry.when, inputs, domains));
        if (matched) {
          envMap[key] = render(matched.value);
          rawEnvMeta[key] = matched.value;
        }
      } else if (evaluateBlueprintCondition(rawValue.when, inputs, domains)) {
        envMap[key] = render(rawValue.value);
        rawEnvMeta[key] = rawValue.value;
      }
    }

    const mounts: MountConfig[] = [];
    for (const vol of service.volumes ?? []) {
      if (!activeVolumeNames.has(vol.volume)) continue;
      mounts.push({
        type: 'volume',
        name: toServiceSlug(vol.volume, 'vol'),
        target: vol.target,
        ...(vol.readOnly ? { readOnly: true } : {}),
      });
    }
    for (const file of activeFiles.filter(item => item.service === service.name)) {
      mounts.push({
        type: 'file',
        name: toServiceSlug(file.key, 'file'),
        target: file.target,
        readOnly: true,
        content: render(file.content),
      });
    }

    return {
      key: service.name,
      image: service.image,
      environment: envMap,
      rawEnvMeta,
      mounts,
      command: asArrayCommand(service.command, render),
      entrypoint: asArrayCommand(service.entrypoint, render),
      user: service.user,
      workingDir: service.workingDir,
      readOnly: service.readOnly,
      cpus,
      memoryMb,
      restartPolicy: normalizeRestartPolicy(service.restart),
      dependsOn: (service.dependsOn ?? []).filter(dep => activeServiceNames.has(dep)),
      exposePort: service.expose?.[0],
      healthcheck: convertHealthcheck(service.healthcheck),
    };
  });

  const renderedSetup = render(validBlueprint.setup);
  const hasSecretInput = validBlueprint.inputs.some(
    input => (input.secret || input.type === 'password') && validBlueprint.setup.includes(`{{inputs.${input.key}`),
  );
  const hasSecretInSetup =
    hasSecretInput ||
    validBlueprint.setup.includes('{{secrets.') ||
    Object.values(secrets).some(value => value.length > 0 && renderedSetup.includes(value));
  const safeSetup = hasSecretInSetup ? '' : renderedSetup.trim();

  return compileRawGraphToServices({
    baseName: request.name,
    rawServices,
    domainsByServiceKey,
    primaryKey,
    setup: renderedSetup,
    safeSetup,
    templateLabel: `${validBlueprint.name} template`,
    blueprintMeta: {
      blueprintId: validBlueprint.id,
      blueprintName: validBlueprint.name,
      stackId: toServiceSlug(request.name, 'app'),
      version: validBlueprint.version,
    },
  });
}

function unquoteEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const endIdx = trimmed.lastIndexOf(quote);
    const inner = endIdx > 0 ? trimmed.slice(1, endIdx) : trimmed.slice(1);
    if (quote === "'") return inner;
    return inner
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  const commentIdx = trimmed.search(/\s+#/);
  return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

export function parseComposeDotEnv(envText: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of envText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.replace(/^export\s+/, '');
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    env[key] = unquoteEnvValue(withoutExport.slice(eq + 1));
  }
  return env;
}

function substituteComposeVars(input: string, envMap: Record<string, string>): string {
  return input.replace(
    /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}/g,
    (full, name?: string, sep?: string, fallback?: string) => {
      if (full === '$$') return '$$';
      if (!name) return full;
      const hasVal = Object.hasOwn(envMap, name);
      const val = hasVal ? envMap[name]! : '';
      if (sep === ':-') return hasVal && val !== '' ? val : (fallback ?? '');
      if (sep === '-') return hasVal ? val : (fallback ?? '');
      return hasVal ? val : full;
    },
  );
}

function walkAndSubstituteYaml(node: unknown, envMap: Record<string, string>): unknown {
  if (typeof node === 'string') return substituteComposeVars(node, envMap);
  if (Array.isArray(node)) return node.map(item => walkAndSubstituteYaml(item, envMap));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = walkAndSubstituteYaml(v, envMap);
    }
    return out;
  }
  return node;
}

export function applyDotEnvToYaml(yamlText: string, envText?: string): string {
  if (!envText || !envText.trim()) return yamlText;
  const envMap = parseComposeDotEnv(envText);
  if (Object.keys(envMap).length === 0) return yamlText;
  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch {
    return yamlText;
  }
  if (!parsed || typeof parsed !== 'object') return yamlText;
  return stringifyYaml(walkAndSubstituteYaml(parsed, envMap));
}

function parseComposeEnv(env: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (Array.isArray(env)) {
    for (const entry of env) {
      if (typeof entry !== 'string') continue;
      const idx = entry.indexOf('=');
      if (idx > 0) result[entry.slice(0, idx)] = entry.slice(idx + 1);
    }
    return result;
  }
  if (env && typeof env === 'object') {
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined && v !== null) result[k] = String(v);
    }
  }
  return result;
}

export function compileInlineComposeToServices(input: {
  name: string;
  yaml: string;
  domains?: ComposeConfiguration['domains'];
  envText?: string;
}): CompiledServicesGraph {
  let parsed: ComposeDefinition;
  try {
    const resolvedYaml = applyDotEnvToYaml(input.yaml, input.envText);
    parsed = parseComposeDefinition(resolvedYaml, 'inline', {
      allowSsh: false,
      allowPublishedPorts: false,
    });
  } catch (err) {
    throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', err instanceof Error ? err.message : 'Invalid Compose YAML.', 400);
  }

  const entries = Object.entries(parsed.services);
  if (!entries.length) {
    throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', 'Compose YAML must define at least one service.', 400);
  }

  const sharedVolumes = new Map<string, number>();
  const rawServices: RawServiceSpec[] = [];

  for (const [svcName, def] of entries) {
    const raw = def as Record<string, unknown>;
    if (raw.build !== undefined) {
      throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" uses image builds, which require Docker Compose stack mode.`, 400);
    }
    if (typeof raw.image !== 'string' || !raw.image.trim()) {
      throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" needs a Docker image to import as a project service.`, 400);
    }
    if (Array.isArray(raw.ports) && raw.ports.length > 0) {
      throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" publishes raw host ports. Use Compose stack mode or route traffic through domains.`, 400);
    }
    if (Array.isArray(raw.configs) && raw.configs.length > 0) {
      throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" references top-level configs; use Compose stack mode or file mounts on a project service.`, 400);
    }

    const mounts: MountConfig[] = [];
    for (const vol of (Array.isArray(raw.volumes) ? raw.volumes : []) as Array<Record<string, unknown> | string>) {
      if (typeof vol === 'string') {
        const parts = vol.split(':');
        if (parts.length < 2 || !parts[0] || !parts[1]) continue;
        if (parts[0].startsWith('/')) {
          throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" uses host bind mount "${parts[0]}", which requires Compose stack mode.`, 400);
        }
        sharedVolumes.set(parts[0], (sharedVolumes.get(parts[0]) ?? 0) + 1);
        mounts.push({
          type: 'volume',
          name: toServiceSlug(parts[0], 'vol'),
          target: parts[1],
          ...(parts[2] === 'ro' ? { readOnly: true } : {}),
        });
      } else if (vol && typeof vol === 'object') {
        if (vol.type === 'bind' || (typeof vol.source === 'string' && vol.source.startsWith('/'))) {
          throw new AppError('COMPOSE_IMPORT_UNSUPPORTED', `Service "${svcName}" uses host bind mounts, which require Compose stack mode.`, 400);
        }
        const source = typeof vol.source === 'string' ? vol.source : svcName;
        const target = typeof vol.target === 'string' ? vol.target : '';
        if (!target) continue;
        sharedVolumes.set(source, (sharedVolumes.get(source) ?? 0) + 1);
        mounts.push({
          type: 'volume',
          name: toServiceSlug(source, 'vol'),
          target,
          ...(vol.read_only ? { readOnly: true } : {}),
        });
      }
    }

    const dependsOn = Array.isArray(raw.depends_on)
      ? raw.depends_on.map(String)
      : raw.depends_on && typeof raw.depends_on === 'object'
        ? Object.keys(raw.depends_on as Record<string, unknown>)
        : [];
    const expose = Array.isArray(raw.expose) ? raw.expose.map(v => Number(v)).find(n => Number.isInteger(n) && n > 0) : undefined;
    const identity = <T>(x: T) => x;

    rawServices.push({
      key: svcName,
      image: raw.image.trim(),
      environment: parseComposeEnv(raw.environment),
      mounts,
      command: asArrayCommand(raw.command as string | string[] | undefined, identity),
      entrypoint: asArrayCommand(raw.entrypoint as string | string[] | undefined, identity),
      user: typeof raw.user === 'string' ? raw.user : undefined,
      workingDir: typeof raw.working_dir === 'string' ? raw.working_dir : undefined,
      readOnly: Boolean(raw.read_only),
      cpus: typeof raw.cpus === 'number' ? raw.cpus : undefined,
      memoryMb: parseMemoryMb(raw.mem_limit),
      restartPolicy: normalizeRestartPolicy(raw.restart),
      dependsOn,
      exposePort: expose,
      healthcheck: convertHealthcheck(raw.healthcheck as Record<string, unknown> | undefined),
    });
  }

  for (const [volName, count] of sharedVolumes) {
    if (count > 1) {
      throw new AppError(
        'COMPOSE_IMPORT_UNSUPPORTED',
        `Named volume "${volName}" is shared by multiple services. Use Docker Compose stack mode for shared-volume workloads.`,
        400,
      );
    }
  }

  const domainsByServiceKey = new Map<string, DomainConfig[]>();
  for (const [idx, domain] of (input.domains ?? []).entries()) {
    const list = domainsByServiceKey.get(domain.service) ?? [];
    list.push({
      hostname: domain.hostname,
      port: domain.port,
      primary: idx === 0 || list.length === 0,
      https: Boolean(domain.https),
      ...(domain.redirectHttps ? { redirectHttps: true } : {}),
    });
    domainsByServiceKey.set(domain.service, list);
  }

  const primaryDomainService = input.domains?.[0]?.service;
  const firstApp = rawServices.find(svc => !detectManagedDatabaseKind(svc.image));
  const primaryKey =
    (primaryDomainService && rawServices.some(s => s.key === primaryDomainService) ? primaryDomainService : undefined) ??
    firstApp?.key ??
    rawServices[0]!.key;

  return compileRawGraphToServices({
    baseName: input.name,
    rawServices,
    domainsByServiceKey,
    primaryKey,
    setup: 'Services imported from Compose YAML into the project.',
  });
}
