import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import { parseComposeDefinition } from '../agent/compose-configuration.js';
import {
  BLUEPRINT_PLACEHOLDER_REGEX,
  canonicalJson,
  evaluateBlueprintCondition,
  formatMemoryLimit,
  servusBlueprintSchema,
  validateBlueprintIntegrity,
  type BlueprintDomainSlot,
  type ServusBlueprintV1,
} from '../shared/template-blueprint.js';

export function computeBlueprintDigest(blueprint: ServusBlueprintV1): string {
  return createHash('sha256').update(canonicalJson(blueprint)).digest('hex');
}

export function computeCatalogSha256(templates: ServusBlueprintV1[]): string {
  return createHash('sha256').update(canonicalJson(templates)).digest('hex');
}

const alphaChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function generateBlueprintSecrets(
  blueprint: ServusBlueprintV1,
  entropy: (size: number) => Buffer = randomBytes,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const spec of blueprint.secrets) {
    let raw: string;
    if (spec.format === 'base64url') {
      raw = entropy(spec.bytes).toString('base64url');
    } else if (spec.format === 'hex') {
      raw = entropy(spec.bytes).toString('hex');
    } else if (spec.format === 'uuid') {
      raw = randomUUID();
    } else {
      const buf = entropy(spec.bytes);
      let text = '';
      for (const byte of buf) text += alphaChars[byte % alphaChars.length];
      raw = text;
    }
    result[spec.key] = `${spec.prefix ?? ''}${raw}`;
  }
  return result;
}

export class BlueprintCompilationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface BlueprintCompileRequest {
  name: string;
  hostname?: string;
  apiHostname?: string;
  domains?: Record<string, string>;
  autoDomain?: boolean;
  profile?: string;
  inputs?: Record<string, string | number | boolean>;
}

export interface BlueprintCompileContext {
  projectName?: string;
  hostDomain?: {
    ready: boolean;
    hostname?: string;
  };
  generateHostname?: (projectName: string, workloadLabel: string, baseDomain: string) => string;
  entropy?: (size: number) => Buffer;
}

export interface CompiledBlueprintDomain {
  hostname: string;
  service: string;
  port: number;
  https: boolean;
}

export interface CompiledBlueprintOutput {
  definition: Record<string, unknown>;
  domains: CompiledBlueprintDomain[];
  setup: string;
  profile: string;
}

const emailValueSchema = z.string().email().max(254);

export function resolveInputs(
  blueprint: ServusBlueprintV1,
  submitted: Record<string, string | number | boolean> | undefined,
): Record<string, string | number | boolean> {
  const allowedKeys = new Set(blueprint.inputs.map(item => item.key));
  for (const key of Object.keys(submitted ?? {})) {
    if (!allowedKeys.has(key)) {
      throw new BlueprintCompilationError('TEMPLATE_FIELD', `Unknown template input "${key}".`, 400);
    }
  }
  const resolved: Record<string, string | number | boolean> = {};
  for (const field of blueprint.inputs) {
    const provided = submitted?.[field.key];
    const value = provided !== undefined ? provided : field.default;
    if (value === undefined || value === '') {
      if (field.required) {
        throw new BlueprintCompilationError('TEMPLATE_INPUT_REQUIRED', `Enter a value for "${field.label}".`, 400);
      }
      resolved[field.key] = field.type === 'boolean' ? false : '';
      continue;
    }
    if (field.type === 'boolean') {
      if (typeof value !== 'boolean') {
        throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be a boolean.`, 400);
      }
      resolved[field.key] = value;
      continue;
    }
    if (field.type === 'number') {
      const numeric = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(numeric)) {
        throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be a valid number.`, 400);
      }
      if (field.min !== undefined && numeric < field.min) {
        throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be at least ${field.min}.`, 400);
      }
      if (field.max !== undefined && numeric > field.max) {
        throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be at most ${field.max}.`, 400);
      }
      resolved[field.key] = numeric;
      continue;
    }
    const text = String(value);
    if (field.type === 'email' && !emailValueSchema.safeParse(text).success) {
      throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be a valid email address.`, 400);
    }
    if (field.type === 'select' && !field.options?.some(option => option.value === text)) {
      throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" has an unsupported option.`, 400);
    }
    if (field.pattern && !new RegExp(field.pattern).test(text)) {
      throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" does not match the expected format.`, 400);
    }
    if (field.min !== undefined && text.length < field.min) {
      throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be at least ${field.min} characters.`, 400);
    }
    if (field.max !== undefined && text.length > field.max) {
      throw new BlueprintCompilationError('TEMPLATE_INPUT_INVALID', `"${field.label}" must be at most ${field.max} characters.`, 400);
    }
    resolved[field.key] = text;
  }
  return resolved;
}

export interface DomainBinding {
  slot: BlueprintDomainSlot;
  hostname: string;
  https: boolean;
}

export function resolveDomains(
  blueprint: ServusBlueprintV1,
  request: BlueprintCompileRequest,
  context: BlueprintCompileContext,
): Map<string, DomainBinding> {
  const slotByKey = new Map(blueprint.domains.map(slot => [slot.key, slot]));
  const primarySlot = blueprint.domains.find(slot => slot.primary) ?? blueprint.domains[0];
  const apiSlot = slotByKey.get('api');

  if (request.apiHostname && !apiSlot) {
    throw new BlueprintCompilationError('TEMPLATE_FIELD', 'Only MinIO or templates with an API domain slot accept apiHostname.', 400);
  }
  for (const key of Object.keys(request.domains ?? {})) {
    if (!slotByKey.has(key)) {
      throw new BlueprintCompilationError('TEMPLATE_FIELD', `Unknown domain slot "${key}".`, 400);
    }
  }

  const assigned = new Map<string, DomainBinding>();
  const setSlot = (slot: BlueprintDomainSlot, hostname: string, https: boolean) => {
    assigned.set(slot.key, { slot, hostname, https });
  };

  if (request.hostname) {
    if (!primarySlot) {
      throw new BlueprintCompilationError('TEMPLATE_FIELD', 'This template does not expose an HTTP domain.', 400);
    }
    setSlot(primarySlot, request.hostname, false);
  }
  if (request.apiHostname && apiSlot) {
    setSlot(apiSlot, request.apiHostname, false);
  }
  for (const [key, hostname] of Object.entries(request.domains ?? {})) {
    const slot = slotByKey.get(key)!;
    setSlot(slot, hostname, false);
  }

  if (request.autoDomain) {
    if (!context.hostDomain?.ready || !context.hostDomain.hostname || !context.projectName || !context.generateHostname) {
      throw new BlueprintCompilationError('HOST_DOMAIN_NOT_READY', 'Automatic host domains are not ready on this panel.', 409);
    }
    for (const slot of blueprint.domains) {
      if (assigned.has(slot.key)) continue;
      const label = slot.subdomainPrefix ? `${request.name}-${slot.subdomainPrefix}` : request.name;
      const generated = context.generateHostname(context.projectName, label, context.hostDomain.hostname);
      setSlot(slot, generated, slot.httpsDefault ?? true);
    }
  }

  for (const slot of blueprint.domains) {
    if (slot.required && !assigned.has(slot.key)) {
      throw new BlueprintCompilationError('TEMPLATE_DOMAIN_REQUIRED', `Domain "${slot.label}" is required for this template.`, 400);
    }
  }

  const uniqueHosts = new Set<string>();
  for (const binding of assigned.values()) {
    if (uniqueHosts.has(binding.hostname)) {
      throw new BlueprintCompilationError('TEMPLATE_DOMAIN', 'The application and API need different hostnames.', 400);
    }
    uniqueHosts.add(binding.hostname);
  }

  return assigned;
}

function lookupTemplatePath(
  path: string,
  workloadName: string,
  projectName: string,
  inputs: Record<string, string | number | boolean>,
  secrets: Record<string, string>,
  domains: Map<string, DomainBinding>,
): string | undefined {
  if (path === 'workload.name') return workloadName;
  if (path === 'project.name') return projectName;
  const parts = path.split('.');
  if (parts[0] === 'inputs' && parts.length === 2) {
    const value = inputs[parts[1]!];
    return value === undefined ? undefined : String(value);
  }
  if (parts[0] === 'secrets' && parts.length === 2) {
    return secrets[parts[1]!];
  }
  if (parts[0] === 'domains' && parts.length === 3) {
    const binding = domains.get(parts[1]!);
    if (!binding) return undefined;
    const scheme = binding.https ? 'https' : 'http';
    if (parts[2] === 'host') return binding.hostname;
    if (parts[2] === 'scheme') return scheme;
    if (parts[2] === 'port') return String(binding.slot.port);
    if (parts[2] === 'url') return `${scheme}://${binding.hostname}`;
  }
  return undefined;
}

export function renderTemplateString(
  template: string,
  workloadName: string,
  projectName: string,
  inputs: Record<string, string | number | boolean>,
  secrets: Record<string, string>,
  domains: Map<string, DomainBinding>,
): string {
  return template.replace(BLUEPRINT_PLACEHOLDER_REGEX, (_, rawExpr: string) => {
    const divider = rawExpr.indexOf('|');
    const path = divider === -1 ? rawExpr : rawExpr.slice(0, divider);
    const fallback = divider === -1 ? '' : rawExpr.slice(divider + 1);
    const value = lookupTemplatePath(path, workloadName, projectName, inputs, secrets, domains);
    return value !== undefined && value !== '' ? value : fallback;
  });
}

export function compileBlueprintToCompose(
  blueprint: ServusBlueprintV1,
  request: BlueprintCompileRequest,
  context: BlueprintCompileContext = {},
): CompiledBlueprintOutput {
  const profileId = request.profile ?? blueprint.defaultProfile;
  const profile = blueprint.profiles.find(item => item.id === profileId);
  if (!profile) {
    throw new BlueprintCompilationError('TEMPLATE_PROFILE', `Unknown resource profile "${profileId}".`, 400);
  }

  const inputs = resolveInputs(blueprint, request.inputs);
  const domains = resolveDomains(blueprint, request, context);
  const secrets = generateBlueprintSecrets(blueprint, context.entropy);
  const projectName = context.projectName ?? 'servus';

  const render = (text: string) => renderTemplateString(text, request.name, projectName, inputs, secrets, domains);

  const activeServicesList = blueprint.services.filter(service => evaluateBlueprintCondition(service.when, inputs, domains));
  const activeServiceNames = new Set(activeServicesList.map(service => service.name));

  const activeVolumesList = blueprint.volumes.filter(volume => evaluateBlueprintCondition(volume.when, inputs, domains));
  const activeVolumeNames = new Set(activeVolumesList.map(volume => volume.name));

  const activeNetworksList = blueprint.networks.filter(network => evaluateBlueprintCondition(network.when, inputs, domains));
  const activeNetworkNames = new Set(activeNetworksList.map(network => network.name));

  const activeFiles = blueprint.files.filter(
    file => activeServiceNames.has(file.service) && evaluateBlueprintCondition(file.when, inputs, domains),
  );

  const servicesRecord: Record<string, Record<string, unknown>> = {};
  const usedVolumes = new Set<string>();
  const usedNetworks = new Set<string>();

  for (const service of activeServicesList) {
    const profileOverride = profile.services[service.name];
    const cpus = profileOverride?.cpus ?? service.resources.cpus;
    const memoryMb = profileOverride?.memoryMb ?? service.resources.memoryMb;

    const entry: Record<string, unknown> = {
      image: service.image,
      restart: service.restart ?? 'unless-stopped',
      cpus,
      mem_limit: formatMemoryLimit(memoryMb),
    };

    if (service.entrypoint !== undefined) {
      entry.entrypoint = Array.isArray(service.entrypoint)
        ? service.entrypoint.map(render)
        : render(service.entrypoint);
    }
    if (service.command !== undefined) {
      entry.command = Array.isArray(service.command)
        ? service.command.map(render)
        : render(service.command);
    }
    if (service.user) entry.user = service.user;
    if (service.workingDir) entry.working_dir = service.workingDir;
    if (service.init !== undefined) entry.init = service.init;
    if (service.readOnly !== undefined) entry.read_only = service.readOnly;

    if (service.environment) {
      const envMap: Record<string, string> = {};
      for (const [key, rawValue] of Object.entries(service.environment)) {
        if (typeof rawValue === 'string') {
          envMap[key] = render(rawValue);
        } else if (Array.isArray(rawValue)) {
          const matched = rawValue.find(entry => evaluateBlueprintCondition(entry.when, inputs, domains));
          if (matched) envMap[key] = render(matched.value);
        } else if (evaluateBlueprintCondition(rawValue.when, inputs, domains)) {
          envMap[key] = render(rawValue.value);
        }
      }
      if (Object.keys(envMap).length > 0) entry.environment = envMap;
    }

    const volumes = (service.volumes ?? [])
      .filter(vol => activeVolumeNames.has(vol.volume))
      .map(vol => {
        usedVolumes.add(vol.volume);
        return vol.readOnly ? `${vol.volume}:${vol.target}:ro` : `${vol.volume}:${vol.target}`;
      });
    if (volumes.length > 0) entry.volumes = volumes;

    const serviceFiles = activeFiles.filter(file => file.service === service.name);
    if (serviceFiles.length > 0) {
      entry.configs = serviceFiles.map(file => ({
        source: file.key,
        target: file.target,
        mode: file.mode ?? 0o444,
      }));
    }

    const networks = (service.networks ?? []).filter(net => activeNetworkNames.has(net));
    if (networks.length > 0) {
      networks.forEach(net => usedNetworks.add(net));
      entry.networks = networks;
    }

    const dependsOn = (service.dependsOn ?? []).filter(dep => activeServiceNames.has(dep));
    if (dependsOn.length > 0) entry.depends_on = dependsOn;

    if (service.expose?.length) entry.expose = service.expose;

    if (service.healthcheck) {
      entry.healthcheck = {
        test: service.healthcheck.test,
        ...(service.healthcheck.interval ? { interval: service.healthcheck.interval } : {}),
        ...(service.healthcheck.timeout ? { timeout: service.healthcheck.timeout } : {}),
        ...(service.healthcheck.startPeriod ? { start_period: service.healthcheck.startPeriod } : {}),
        ...(service.healthcheck.retries ? { retries: service.healthcheck.retries } : {}),
      };
    }

    servicesRecord[service.name] = entry;
  }

  const definition: Record<string, unknown> = { services: servicesRecord };

  if (usedVolumes.size > 0) {
    definition.volumes = Object.fromEntries(Array.from(usedVolumes).map(name => [name, {}]));
  }
  if (usedNetworks.size > 0) {
    definition.networks = Object.fromEntries(
      activeNetworksList
        .filter(net => usedNetworks.has(net.name))
        .map(net => [net.name, net.internal ? { internal: true } : {}]),
    );
  }
  if (activeFiles.length > 0) {
    definition.configs = Object.fromEntries(activeFiles.map(file => [file.key, { content: render(file.content) }]));
  }

  const compiledDomains: CompiledBlueprintDomain[] = [];
  for (const binding of domains.values()) {
    if (!activeServiceNames.has(binding.slot.service)) {
      throw new BlueprintCompilationError('TEMPLATE_DOMAIN', `Service "${binding.slot.service}" is disabled for the selected options.`, 400);
    }
    compiledDomains.push({
      hostname: binding.hostname,
      service: binding.slot.service,
      port: binding.slot.port,
      https: binding.https,
    });
  }

  return {
    definition,
    domains: compiledDomains,
    setup: render(blueprint.setup),
    profile: profile.id,
  };
}

const MAX_BLUEPRINT_TEXT_BYTES = 131072;

function syntheticValidationInputs(blueprint: ServusBlueprintV1): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const field of blueprint.inputs) {
    if (field.default !== undefined) {
      result[field.key] = field.default;
      continue;
    }
    if (!field.required) continue;
    if (field.type === 'email') result[field.key] = 'admin@example.com';
    else if (field.type === 'boolean') result[field.key] = true;
    else if (field.type === 'number') result[field.key] = field.min ?? 1;
    else if (field.type === 'select') result[field.key] = field.options![0]!.value;
    else result[field.key] = 'x'.repeat(Math.max(1, field.min ?? 8));
  }
  return result;
}

/** Validates blueprint integrity and confirms a dry-run compile produces valid compose YAML. */
export function verifyBlueprintCompilesSafely(blueprint: ServusBlueprintV1): void {
  validateBlueprintIntegrity(blueprint);
  const domains: Record<string, string> = {};
  blueprint.domains.forEach((slot, idx) => {
    if (slot.required) domains[slot.key] = `verify-${idx}.example.test`;
  });
  const compiled = compileBlueprintToCompose(blueprint, {
    name: 'catalog-verify',
    inputs: syntheticValidationInputs(blueprint),
    ...(Object.keys(domains).length > 0 ? { domains } : {}),
  });
  parseComposeDefinition(stringify(compiled.definition), 'inline');
}

function formatBlueprintValidationError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    if (issue) {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return 'Invalid blueprint document.';
}

/** Parses JSON or YAML blueprint text strictly and validates schema, integrity, and compose compilation. */
export function parseBlueprintText(rawText: string): ServusBlueprintV1 {
  if (typeof rawText !== 'string' || Buffer.byteLength(rawText, 'utf8') > MAX_BLUEPRINT_TEXT_BYTES) {
    throw new BlueprintCompilationError('INVALID_BLUEPRINT', 'Blueprint text must be 128 KiB or smaller.', 400);
  }
  if (!rawText.trim()) {
    throw new BlueprintCompilationError('INVALID_BLUEPRINT', 'Paste a JSON or YAML Servus blueprint before validating or deploying.', 400);
  }

  let parsedRaw: unknown;
  try {
    const doc = parseDocument(rawText, {
      strict: true,
      uniqueKeys: true,
      merge: false,
      prettyErrors: false,
    });
    if (doc.errors.length > 0) {
      throw new BlueprintCompilationError('INVALID_BLUEPRINT', doc.errors[0]!.message, 400);
    }
    parsedRaw = doc.toJS({ maxAliasCount: 0 });
  } catch (err) {
    if (err instanceof BlueprintCompilationError) throw err;
    throw new BlueprintCompilationError('INVALID_BLUEPRINT', formatBlueprintValidationError(err), 400);
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new BlueprintCompilationError('INVALID_BLUEPRINT', 'Blueprint text must parse to a JSON or YAML object.', 400);
  }

  try {
    const blueprint = servusBlueprintSchema.parse(parsedRaw);
    verifyBlueprintCompilesSafely(blueprint);
    return blueprint;
  } catch (err) {
    if (err instanceof BlueprintCompilationError) throw err;
    throw new BlueprintCompilationError('INVALID_BLUEPRINT', formatBlueprintValidationError(err), 400);
  }
}
