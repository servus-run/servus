import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  servusCatalogSchema,
  type ServusBlueprintV1,
  type TemplateCatalogStatus,
} from '../shared/template-blueprint.js';
import { BUNDLED_BLUEPRINTS } from '../shared/templates.js';
import { computeCatalogSha256, verifyBlueprintCompilesSafely } from './blueprint-compiler.js';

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
      if (cachedUrl !== this.catalogUrl || typeof raw.syncedAt !== 'string') return;
      const parsed = servusCatalogSchema.parse({
        schemaVersion: 'servus-catalog/v1',
        catalogVersion: raw.catalogVersion,
        generatedAt: raw.syncedAt,
        sha256: raw.sha256,
        templates: raw.templates,
      });
      if (computeCatalogSha256(parsed.templates) !== parsed.sha256) return;
      for (const blueprint of parsed.templates) verifyBlueprintCompilesSafely(blueprint);
      this.cache = {
        ...(this.apiOrigin ? { apiOrigin: this.apiOrigin } : {}),
        catalogUrl: this.catalogUrl,
        ...(typeof raw.etag === 'string' ? { etag: raw.etag } : {}),
        catalogVersion: parsed.catalogVersion,
        sha256: parsed.sha256,
        syncedAt: raw.syncedAt,
        templates: parsed.templates,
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

    const parsed = servusCatalogSchema.parse(JSON.parse(bodyText));
    const expectedSha = computeCatalogSha256(parsed.templates);
    if (expectedSha !== parsed.sha256) {
      throw new Error('Remote templates catalog checksum mismatch.');
    }
    if (new Set(parsed.templates.map(item => item.id)).size !== parsed.templates.length) {
      throw new Error('Remote templates catalog contains duplicate blueprint IDs.');
    }
    for (const blueprint of parsed.templates) {
      verifyBlueprintCompilesSafely(blueprint);
    }

    const etag = response.headers.get('etag') ?? undefined;
    const syncedAt = new Date(this.now()).toISOString();
    const nextCache: PersistedTemplateCache = {
      ...(this.apiOrigin ? { apiOrigin: this.apiOrigin } : {}),
      ...(this.catalogUrl ? { catalogUrl: this.catalogUrl } : {}),
      ...(etag ? { etag } : {}),
      catalogVersion: parsed.catalogVersion,
      sha256: parsed.sha256,
      syncedAt,
      templates: parsed.templates,
    };
    this.cache = nextCache;
    this.persistDiskCache(nextCache);
    this.lastCheckedAt = this.now();
    this.lastError = undefined;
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
