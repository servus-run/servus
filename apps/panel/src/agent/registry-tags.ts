import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isPrivateAddress } from '../shared/network-address.js';

const MAX_REGISTRY_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface ParsedImageRef {
  registry: string;
  apiHost: string;
  repository: string;
  displayRepo: string;
  tag: string;
}

export interface ParsedSemverTag {
  raw: string;
  prefix: string;
  major: number;
  minor: number;
  patch: number;
  suffix: string;
}

const TAG_REGEX = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export function parseImageReference(image: string): ParsedImageRef | null {
  const trimmed = image.trim();
  if (!trimmed || trimmed.includes(' ')) return null;
  const withoutDigest = trimmed.split('@')[0] ?? trimmed;
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  const hasTag = lastColon > lastSlash;
  const repoPart = hasTag ? withoutDigest.slice(0, lastColon) : withoutDigest;
  const tag = hasTag ? withoutDigest.slice(lastColon + 1) : 'latest';
  if (!repoPart || !TAG_REGEX.test(tag)) return null;

  const segments = repoPart.split('/');
  let registry = 'docker.io';
  let repoSegments = segments;
  if (
    segments.length > 1 &&
    (segments[0]!.includes('.') || segments[0]!.includes(':') || segments[0] === 'localhost')
  ) {
    registry = segments[0]!.toLowerCase();
    repoSegments = segments.slice(1);
  }
  const normalizedRegistry = registry === 'index.docker.io' || registry === 'registry-1.docker.io' ? 'docker.io' : registry;
  const apiHost = normalizedRegistry === 'docker.io' ? 'registry-1.docker.io' : normalizedRegistry;
  const repository =
    normalizedRegistry === 'docker.io' && repoSegments.length === 1
      ? `library/${repoSegments[0]}`
      : repoSegments.join('/');
  if (!/^[a-z0-9][a-z0-9._/-]{0,254}$/i.test(repository)) return null;

  return {
    registry: normalizedRegistry,
    apiHost,
    repository,
    displayRepo: repoPart,
    tag,
  };
}

export function parseSemverTag(tag: string): ParsedSemverTag | null {
  const match = /^(v?)(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:(-[A-Za-z0-9._-]+))?$/.exec(tag);
  if (!match) return null;
  const suffix = match[5] ?? '';
  // Skip obvious pre-release tags unless the user is already on a pre-release suffix.
  return {
    raw: tag,
    prefix: match[1] ?? '',
    major: Number(match[2]),
    minor: match[3] !== undefined ? Number(match[3]) : -1,
    patch: match[4] !== undefined ? Number(match[4]) : -1,
    suffix,
  };
}

function isPreRelease(suffix: string): boolean {
  return /^-(?:alpha|beta|rc|dev|nightly|canary|pre|preview|snapshot)/i.test(suffix);
}

export function compareSemverTags(a: ParsedSemverTag, b: ParsedSemverTag): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  return a.raw.localeCompare(b.raw);
}

export function filterNewerTags(currentTag: string, allTags: string[], limit = 8): string[] {
  const current = parseSemverTag(currentTag);
  const unique = Array.from(new Set(allTags.filter((t) => TAG_REGEX.test(t) && t !== currentTag)));

  if (!current) {
    // Non-semver current tag (e.g. 'latest' or 'alpine'): return newest semver-looking tags matching suffix if any.
    const parsed = unique
      .map((t) => parseSemverTag(t))
      .filter((p): p is ParsedSemverTag => p !== null && !isPreRelease(p.suffix));
    parsed.sort((a, b) => compareSemverTags(b, a));
    return parsed.slice(0, limit).map((p) => p.raw);
  }

  const currentIsPre = isPreRelease(current.suffix);
  const currentSpecificity = current.patch >= 0 ? 3 : current.minor >= 0 ? 2 : 1;

  const candidates = unique
    .map((t) => parseSemverTag(t))
    .filter((p): p is ParsedSemverTag => {
      if (!p) return false;
      if (p.prefix !== current.prefix) return false;
      if (p.suffix !== current.suffix) return false;
      if (!currentIsPre && isPreRelease(p.suffix)) return false;
      const spec = p.patch >= 0 ? 3 : p.minor >= 0 ? 2 : 1;
      // Match precision level (e.g. 17-alpine -> 18-alpine, or 1.25.1 -> 1.27.3)
      if (spec !== currentSpecificity) return false;
      return compareSemverTags(p, current) > 0;
    });

  candidates.sort((a, b) => compareSemverTags(b, a));
  return candidates.slice(0, limit).map((p) => p.raw);
}

async function resolveSafeRegistryAddresses(url: URL): Promise<{ hostname: string; addresses: Array<{ address: string; family: number }> }> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const allowed = (process.env.PANEL_REGISTRY_ALLOW_HOSTS ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const explicitlyAllowed = allowed.includes(hostname);
  if (!explicitlyAllowed && (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === 'metadata.google.internal')) {
    throw new Error('Private registry hosts require an explicit allowlist.');
  }
  const ipFamily = isIP(hostname);
  if (ipFamily !== 0) {
    if (!explicitlyAllowed && isPrivateAddress(hostname)) {
      throw new Error('Private registry IP addresses are blocked.');
    }
    return { hostname, addresses: [{ address: hostname, family: ipFamily }] };
  }
  if (explicitlyAllowed) {
    return { hostname, addresses: [] };
  }
  const records = await lookup(hostname, { all: true });
  if (!records.length || records.some((r) => isPrivateAddress(r.address))) {
    throw new Error('Registry host resolves to a private network address.');
  }
  return { hostname, addresses: records.map((r) => ({ address: r.address, family: r.family })) };
}

interface RegistryHttpResponse {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  bodyText: string;
}

async function readBoundedFetchBody(response: Response, maxBytes = MAX_REGISTRY_RESPONSE_BYTES): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes)) {
    await response.body?.cancel();
    throw new Error('Registry response exceeded size limit.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Registry response exceeded size limit.');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function registryGet(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<RegistryHttpResponse> {
  if (url.protocol !== 'https:') {
    throw new Error('Registry endpoints must use HTTPS.');
  }
  const { hostname, addresses } = await resolveSafeRegistryAddresses(url);

  if (fetchImpl) {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers,
    });
    const bodyText = response.ok ? await readBoundedFetchBody(response) : '';
    if (!response.ok) await response.body?.cancel();
    return {
      status: response.status,
      ok: response.ok,
      headers: { get: (name) => response.headers.get(name) },
      bodyText,
    };
  }

  // Pin validated DNS resolution directly on the TLS connection to defeat DNS rebinding SSRF.
  const pinnedLookup: LookupFunction | undefined = addresses.length
    ? ((reqHost, opts, cb) => {
        if (reqHost.toLowerCase() !== hostname) {
          cb(new Error('Unexpected registry hostname during TLS connection.'), '', 0);
          return;
        }
        if (opts.all) {
          (cb as unknown as (err: null, list: Array<{ address: string; family: number }>) => void)(null, addresses);
        } else {
          cb(null, addresses[0]!.address, addresses[0]!.family);
        }
      })
    : undefined;

  return new Promise<RegistryHttpResponse>((resolve, reject) => {
    const req = httpsRequest(
      {
        protocol: 'https:',
        hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
        servername: isIP(hostname) === 0 ? hostname : undefined,
        rejectUnauthorized: true,
        ...(pinnedLookup ? { lookup: pinnedLookup } : {}),
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const ok = status >= 200 && status < 300;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new Error('Registry redirects are not permitted.'));
          return;
        }
        const getHeader = (name: string): string | null => {
          const val = res.headers[name.toLowerCase()];
          if (Array.isArray(val)) return val.join(', ');
          return typeof val === 'string' ? val : null;
        };
        if (!ok) {
          res.resume();
          resolve({ status, ok: false, headers: { get: getHeader }, bodyText: '' });
          return;
        }
        const len = getHeader('content-length');
        if (len && (!/^\d+$/.test(len) || Number(len) > MAX_REGISTRY_RESPONSE_BYTES)) {
          res.destroy();
          reject(new Error('Registry response exceeded size limit.'));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_REGISTRY_RESPONSE_BYTES) {
            res.destroy(new Error('Registry response exceeded size limit.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status,
            ok: true,
            headers: { get: getHeader },
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function parseBearerChallenge(header: string): { realm: string; service?: string; scope?: string } | null {
  if (!/^Bearer\s+/i.test(header)) return null;
  const params: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(header)) !== null) {
    params[match[1]!.toLowerCase()] = match[2]!;
  }
  if (!params.realm) return null;
  return { realm: params.realm, service: params.service, scope: params.scope };
}

export async function listNewerImageTags(options: {
  image: string;
  auth?: { username: string; password: string };
  fetch?: typeof fetch;
  timeoutMs?: number;
  limit?: number;
}): Promise<{
  image: string;
  repository: string;
  currentTag: string;
  newerTags: Array<{ tag: string; image: string }>;
}> {
  const parsed = parseImageReference(options.image);
  if (!parsed) {
    throw new Error('Image reference cannot be checked for newer tags.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  timer.unref();

  try {
    const tagsUrl = new URL(`https://${parsed.apiHost}/v2/${parsed.repository}/tags/list?n=500`);
    const basicHeader = options.auth
      ? `Basic ${Buffer.from(`${options.auth.username}:${options.auth.password}`).toString('base64')}`
      : undefined;

    let response = await registryGet(
      tagsUrl,
      {
        accept: 'application/json',
        'user-agent': 'Servus',
        ...(basicHeader ? { authorization: basicHeader } : {}),
      },
      controller.signal,
      options.fetch,
    );

    if (response.status === 401) {
      const challengeHeader = response.headers.get('www-authenticate') ?? '';
      const challenge = parseBearerChallenge(challengeHeader);
      if (!challenge) {
        throw new Error('Registry requires authentication to list image tags.');
      }
      const tokenUrl = new URL(challenge.realm);
      if (tokenUrl.protocol !== 'https:') throw new Error('Registry auth realm must use HTTPS.');
      if (challenge.service) tokenUrl.searchParams.set('service', challenge.service);
      if (challenge.scope) tokenUrl.searchParams.set('scope', challenge.scope);

      const tokenRes = await registryGet(
        tokenUrl,
        {
          accept: 'application/json',
          'user-agent': 'Servus',
          ...(basicHeader ? { authorization: basicHeader } : {}),
        },
        controller.signal,
        options.fetch,
      );
      if (!tokenRes.ok) {
        throw new Error('Failed to obtain registry bearer token.');
      }
      const tokenPayload = JSON.parse(tokenRes.bodyText || '{}') as { token?: string; access_token?: string };
      const bearer = tokenPayload.token ?? tokenPayload.access_token;
      if (!bearer) throw new Error('Registry did not return an auth token.');

      response = await registryGet(
        tagsUrl,
        {
          accept: 'application/json',
          'user-agent': 'Servus',
          authorization: `Bearer ${bearer}`,
        },
        controller.signal,
        options.fetch,
      );
    }

    if (!response.ok) {
      throw new Error(`Registry returned HTTP ${response.status} when listing tags.`);
    }
    const payload = JSON.parse(response.bodyText || '{}') as { tags?: unknown };
    const tags = Array.isArray(payload.tags) ? payload.tags.filter((item): item is string => typeof item === 'string') : [];
    const newer = filterNewerTags(parsed.tag, tags, options.limit ?? 8);
    return {
      image: options.image,
      repository: parsed.displayRepo,
      currentTag: parsed.tag,
      newerTags: newer.map((tag) => ({ tag, image: `${parsed.displayRepo}:${tag}` })),
    };
  } finally {
    clearTimeout(timer);
  }
}
