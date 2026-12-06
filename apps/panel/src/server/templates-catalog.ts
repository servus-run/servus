import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  canonicalJson,
  servusBlueprintSchema,
  servusCatalogSchema,
  validateBlueprintIntegrity,
  type ServusBlueprintV1,
  type TemplateCatalogStatus,
} from '../shared/template-blueprint.js';
import { BUNDLED_BLUEPRINTS } from '../shared/templates.js';
import { computeCatalogSha256, verifyBlueprintCompilesSafely } from './blueprint-compiler.js';
import { BUILD_INFO } from './generated-build-info.js';

const rawCatalogEnvelopeSchema = z
  .object({
    schemaVersion: z.literal('servus-catalog/v1'),
    catalogVersion: z.string().min(1).max(64),
    generatedAt: z.string().datetime(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    templates: z.array(z.unknown()).min(1).max(200),
  })
  .strict();

function compareSemverTriple(a: string, b: string): number {
  const parse = (raw: string) =>
    raw
      .split('-', 1)[0]!
      .split('.')
      .slice(0, 3)
      .map(part => Number.parseInt(part, 10) || 0);
  const [aMaj = 0, aMin = 0, aPat = 0] = parse(a);
  const [bMaj = 0, bMin = 0, bPat = 0] = parse(b);
  if (aMaj !== bMaj) return aMaj < bMaj ? -1 : 1;
  if (aMin !== bMin) return aMin < bMin ? -1 : 1;
  if (aPat !== bPat) return aPat < bPat ? -1 : 1;
  return 0;
}

function parseCatalogWithTolerance(rawJson: unknown): {
  catalogVersion: string;
  sha256: string;
  cachedTemplatesSha256: string;
  templates: ServusBlueprintV1[];
  skipped: Array<{ id: string; reason: string }>;
} {
  const envelope = rawCatalogEnvelopeSchema.parse(rawJson);
  const rawSha = createHash('sha256').update(canonicalJson(envelope.templates)).digest('hex');

  const validTemplates: ServusBlueprintV1[] = [];
  const seenIds = new Set<string>();
  const skipped: Array<{ id: string; reason: string }> = [];

  for (let i = 0; i < envelope.templates.length; i++) {
    const rawItem = envelope.templates[i];
    const hintId =
      rawItem && typeof rawItem === 'object' && typeof (rawItem as { id?: unknown }).id === 'string'
        ? (rawItem as { id: string }).id
        : `#${i}`;

    const minPanelVersion =
      rawItem && typeof rawItem === 'object' && typeof (rawItem as { minPanelVersion?: unknown }).minPanelVersion === 'string'
        ? (rawItem as { minPanelVersion: string }).minPanelVersion
        : undefined;
    if (
      minPanelVersion &&
      /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(minPanelVersion) &&
      compareSemverTriple(BUILD_INFO.version, minPanelVersion) < 0
    ) {
      if (seenIds.has(hintId)) {
        throw new Error('Remote templates catalog contains duplicate blueprint IDs.');
      }
      seenIds.add(hintId);
      skipped.push({ id: hintId, reason: `requires_panel_${minPanelVersion}` });
      continue;
    }

    const blueprint = servusBlueprintSchema.parse(rawItem);
    if (seenIds.has(blueprint.id)) {
      throw new Error('Remote templates catalog contains duplicate blueprint IDs.');
    }
    validateBlueprintIntegrity(blueprint);
    verifyBlueprintCompilesSafely(blueprint);
    seenIds.add(blueprint.id);
    validTemplates.push(blueprint);
  }

  const normalizedSha =
    validTemplates.length > 0 && skipped.length === 0 ? computeCatalogSha256(validTemplates) : null;
  if (rawSha !== envelope.sha256 && normalizedSha !== envelope.sha256) {
    throw new Error('Remote templates catalog checksum mismatch.');
  }

  return {
    catalogVersion: envelope.catalogVersion,
    sha256: envelope.sha256,
    cachedTemplatesSha256: computeCatalogSha256(validTemplates),
    templates: validTemplates,
    skipped,
  };
}

export interface TemplateCatalogOptions {
  dataDir?: string;
  apiOrigin?: string;
  catalogUrl?: string;
  fetch?: typeof fetch;
  ttlMs?: number;
  allowLocalHttp?: boolean;
  now?: () => number;
}

interface PersistedTemplateCache {
  apiOrigin?: string;
  catalogUrl?: string;
  etag?: string;
  catalogVersion: string;
  sha256: string;
  cachedTemplatesSha256?: string;
  syncedAt: string;
  templates: ServusBlueprintV1[];
}

export interface ResolvedTemplateCatalog {
  blueprints: ServusBlueprintV1[];
  sources: Map<string, 'bundled' | 'remote' | 'cache'>;
  status: TemplateCatalogStatus;
}

const DEFAULT_TTL_MS = 15 * 60_000;
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

export function validateTemplatesApiOrigin(input: string, allowLocalHttp = false): string {
  const url = new URL(input);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The templates catalog API URL must be a bare origin.');
  }
  const localHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol === 'https:') return url.origin;
  if (allowLocalHttp && url.protocol === 'http:' && localHost) return url.origin;
  throw new Error('The templates catalog API must use HTTPS.');
}

/** Resolves either a bare Servus API origin or a full static catalog JSON URL. */
export function resolveTemplatesCatalogUrl(input: string, allowLocalHttp = false): string {
  const url = new URL(input);
  if (url.username || url.password || url.search || url.hash || url.pathname.includes('..') || url.pathname.includes('\\')) {
    throw new Error('The templates catalog URL must not include credentials, query strings, or traversal.');
  }
  const localHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(allowLocalHttp && url.protocol === 'http:' && localHost)) {
    throw new Error('The templates catalog URL must use HTTPS.');
  }
  if (url.pathname === '/' || url.pathname === '') {
    return `${url.origin}/api/templates/catalog`;
  }
  return `${url.origin}${url.pathname}`;
}

export class TemplateCatalogManager {
  private readonly apiOrigin: string | undefined;
  private readonly catalogUrl: string | undefined;
  private readonly transport: typeof fetch;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cachePath: string | undefined;
  private cache: PersistedTemplateCache | undefined;
  private lastCheckedAt = 0;
  private lastError: string | undefined;
  private inflight: Promise<ResolvedTemplateCatalog> | undefined;

  constructor(options: TemplateCatalogOptions = {}) {
    const rawTarget = options.catalogUrl ?? options.apiOrigin;
    this.catalogUrl = rawTarget ? resolveTemplatesCatalogUrl(rawTarget, options.allowLocalHttp) : undefined;
    this.apiOrigin = this.catalogUrl ? new URL(this.catalogUrl).origin : undefined;
    this.transport = options.fetch ?? fetch;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? Date.now;
    this.cachePath = options.dataDir ? join(options.dataDir, 'templates-catalog-cache.json') : undefined;
    this.loadDiskCache();
  }

  get remoteConfigured(): boolean {
    return Boolean(this.catalogUrl);
  }

  private loadDiskCache(): void {
    if (!this.cachePath || !this.catalogUrl) return;
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<PersistedTemplateCache>;
      const cachedUrl =
        typeof raw.catalogUrl === 'string'
          ? raw.catalogUrl
          : typeof raw.apiOrigin === 'string'
            ? `${raw.apiOrigin}/api/templates/catalog`
            : undefined;
      if (cachedUrl !== this.catalogUrl || typeof raw.syncedAt !== 'string' || typeof raw.sha256 !== 'string' || typeof raw.catalogVersion !== 'string') return;
      const templates = z.array(servusBlueprintSchema).parse(raw.templates);
      const expectedLocalSha = raw.cachedTemplatesSha256 ?? raw.sha256;
      if (computeCatalogSha256(templates) !== expectedLocalSha) return;
      for (const blueprint of templates) verifyBlueprintCompilesSafely(blueprint);
      this.cache = {
        ...(this.apiOrigin ? { apiOrigin: this.apiOrigin } : {}),
        catalogUrl: this.catalogUrl,
        ...(typeof raw.etag === 'string' ? { etag: raw.etag } : {}),
        catalogVersion: raw.catalogVersion,
        sha256: raw.sha256,
        ...(typeof raw.cachedTemplatesSha256 === 'string'
          ? { cachedTemplatesSha256: raw.cachedTemplatesSha256 }
          : {}),
        syncedAt: raw.syncedAt,
        templates,
      };
    } catch {
      this.cache = undefined;
    }
  }

  private persistDiskCache(entry: PersistedTemplateCache): void {
    if (!this.cachePath) return;
    mkdirSync(dirname(this.cachePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.cachePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
    renameSync(tmp, this.cachePath);
  }

  private mergeBlueprints(
    remoteTemplates: ServusBlueprintV1[] | undefined,
    remoteSource: 'remote' | 'cache',
  ): ResolvedTemplateCatalog {
    const byId = new Map<string, ServusBlueprintV1>();
    const sources = new Map<string, 'bundled' | 'remote' | 'cache'>();

    for (const bundled of BUNDLED_BLUEPRINTS) {
      byId.set(bundled.id, bundled);
      sources.set(bundled.id, 'bundled');
    }

    let remoteCount = 0;
    if (remoteTemplates) {
      for (const blueprint of remoteTemplates) {
        byId.set(blueprint.id, blueprint);
        sources.set(blueprint.id, remoteSource);
        remoteCount++;
      }
    }

    const blueprints = Array.from(byId.values());
    const source: TemplateCatalogStatus['source'] = remoteCount > 0 ? remoteSource : 'bundled';
    return {
      blueprints,
      sources,
      status: {
        source,
        remoteConfigured: Boolean(this.catalogUrl),
        ...(this.apiOrigin ? { apiOrigin: this.apiOrigin } : {}),
        ...(this.catalogUrl ? { catalogUrl: this.catalogUrl } : {}),
        catalogVersion: this.cache?.catalogVersion ?? 'bundled',
        ...(this.cache?.sha256 ? { sha256: this.cache.sha256 } : {}),
        syncedAt: this.cache?.syncedAt ?? null,
        templateCount: blueprints.length,
        remoteCount,
        ...(this.lastError ? { lastError: this.lastError } : {}),
      },
    };
  }

  private async fetchRemoteCatalog(): Promise<'updated' | 'not_modified'> {
    if (!this.catalogUrl) throw new Error('Remote templates catalog is not configured.');

    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.cache?.etag) {
      headers['if-none-match'] = this.cache.etag;
    }

    const response = await this.transport(this.catalogUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 304 && this.cache) {
      this.cache = { ...this.cache, syncedAt: new Date(this.now()).toISOString() };
      this.persistDiskCache(this.cache);
      this.lastCheckedAt = this.now();
      this.lastError = undefined;
      return 'not_modified';
    }

    if (!response.ok) {
      throw new Error(`Templates API responded with HTTP ${response.status}.`);
    }

    const bodyText = await response.text();
    if (Buffer.byteLength(bodyText) > MAX_CATALOG_BYTES) {
      throw new Error('Remote templates catalog exceeds maximum allowed size.');
    }

    const parsed = parseCatalogWithTolerance(JSON.parse(bodyText));

    const etag = response.headers.get('etag') ?? undefined;
    const syncedAt = new Date(this.now()).toISOString();
    const nextCache: PersistedTemplateCache = {
      ...(this.apiOrigin ? { apiOrigin: this.apiOrigin } : {}),
      ...(this.catalogUrl ? { catalogUrl: this.catalogUrl } : {}),
      ...(etag ? { etag } : {}),
      catalogVersion: parsed.catalogVersion,
      sha256: parsed.sha256,
      cachedTemplatesSha256: parsed.cachedTemplatesSha256,
      syncedAt,
      templates: parsed.templates,
    };
    this.cache = nextCache;
    this.persistDiskCache(nextCache);
    this.lastCheckedAt = this.now();
    this.lastError =
      parsed.skipped.length > 0
        ? `Skipped ${parsed.skipped.length} incompatible remote blueprint(s): ${parsed.skipped
            .slice(0, 5)
            .map(item => `${item.id} (${item.reason})`)
            .join(', ')}`
        : undefined;
    return 'updated';
  }

  async getCatalog(forceRefresh = false): Promise<ResolvedTemplateCatalog> {
    if (!this.catalogUrl) {
      return this.mergeBlueprints(undefined, 'remote');
    }

    const cacheFresh = Boolean(this.cache && this.now() - this.lastCheckedAt < this.ttlMs);
    if (!forceRefresh && cacheFresh) {
      return this.mergeBlueprints(this.cache?.templates, 'remote');
    }

    if (!this.inflight) {
      this.inflight = (async () => {
        try {
          await this.fetchRemoteCatalog();
          return this.mergeBlueprints(this.cache?.templates, 'remote');
        } catch (error) {
          this.lastError = error instanceof Error ? error.message.slice(0, 240) : 'Unable to sync remote templates catalog.';
          if (forceRefresh) throw error;
          return this.mergeBlueprints(this.cache?.templates, 'cache');
        } finally {
          this.inflight = undefined;
        }
      })();
    }

    return this.inflight;
  }

  async getBlueprint(id: string): Promise<ServusBlueprintV1 | undefined> {
    const resolved = await this.getCatalog(false);
    return resolved.blueprints.find(item => item.id === id);
  }
}
