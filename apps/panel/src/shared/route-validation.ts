import { z } from 'zod';

function isValidIPv4(addr: string): boolean {
  const parts = addr.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^(?:0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
}

function isValidIPv6(addr: string): boolean {
  if (!addr || addr.includes(':::') || !/^[0-9a-fA-F:.]+$/.test(addr)) return false;
  const halves = addr.split('::');
  if (halves.length > 2) return false;
  const expand = (segment: string, allowV4Tail: boolean): number | null => {
    if (!segment) return 0;
    const parts = segment.split(':');
    let count = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (allowV4Tail && i === parts.length - 1 && part.includes('.')) {
        if (!isValidIPv4(part)) return null;
        count += 2;
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
        count += 1;
      }
    }
    return count;
  };
  if (halves.length === 1) {
    return expand(halves[0]!, true) === 8;
  }
  const left = expand(halves[0]!, false);
  const right = expand(halves[1]!, true);
  return left !== null && right !== null && left + right < 8;
}

function ipVersion(addr: string): 0 | 4 | 6 {
  if (isValidIPv4(addr)) return 4;
  if (isValidIPv6(addr)) return 6;
  return 0;
}

export const hostnameSchema = z
  .string()
  .min(1)
  .max(253)
  .toLowerCase()
  .refine(
    (value) => value.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    'Enter valid DNS labels without protocol or port',
  );

export const pathPrefixSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value === '/' ||
      (/^\/[A-Za-z0-9._~/-]*[A-Za-z0-9._~-]$/.test(value) &&
        !value.includes('//') &&
        !value.split('/').includes('..')),
    'Path prefix must start with / and contain no traversal or double slashes',
  );

export function validIpOrCidr(entry: string): boolean {
  const parts = entry.split('/');
  if (parts.length > 2) return false;
  const addr = parts[0]!;
  const version = ipVersion(addr);
  if (version === 0) return false;
  if (parts.length === 1) return true;
  if (!/^(?:0|[1-9][0-9]*)$/.test(parts[1]!)) return false;
  const prefix = Number(parts[1]);
  return version === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
}

export const ipAllowEntrySchema = z
  .string()
  .min(3)
  .max(64)
  .refine(validIpOrCidr, 'Enter a valid IPv4/IPv6 address or CIDR block');

export const htpasswdEntrySchema = z
  .string()
  .min(10)
  .max(200)
  .regex(
    /^[A-Za-z0-9._-]{1,64}:(?:\$(?:2[aby]|apr1)\$[A-Za-z0-9./$]{10,120}|\{SHA\}[A-Za-z0-9+/=]{20,64})$/,
    'Basic auth entries must use hashed htpasswd credentials (bcrypt, apr1 or {SHA})',
  );

export const digestAuthEntrySchema = z
  .string()
  .min(35)
  .max(200)
  .regex(
    /^[A-Za-z0-9._-]{1,64}:[A-Za-z0-9._ -]{1,64}:[a-f0-9]{32}$/,
    'Digest auth entries must follow user:realm:md5hex format (htdigest)',
  );

export const digestRealmSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._ -]+$/, 'Realm must contain only letters, numbers, spaces, dots, underscores, or hyphens');

export const redirectTargetSchema = z
  .string()
  .url()
  .max(500)
  .refine((value) => {
    if (value.includes('$') || value.includes('`') || /[\x00-\x20\x7f]/.test(value)) return false;
    try {
      const url = new URL(value);
      return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Redirect target must be an http(s) URL without credentials or regex variables');

export const trustedProxiesSchema = z
  .object({
    depth: z.number().int().min(1).max(10).optional(),
    excludedIps: z.array(ipAllowEntrySchema).min(1).max(32).optional(),
  })
  .strict()
  .refine(
    (value) => (value.depth !== undefined) !== (value.excludedIps !== undefined),
    'Trusted proxies must specify either a hop depth or excluded proxy IP/CIDR ranges, not both',
  );

export const certResolverSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Certificate resolver must use lowercase letters, numbers, hyphens, or underscores');

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'keep-alive',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-authenticate',
]);

export const customHeadersSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, 'Header names must use ASCII letters, numbers, and hyphens')
      .refine((name) => !FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase()), 'Hop-by-hop and host headers cannot be overridden'),
    z
      .string()
      .max(512)
      .refine((value) => !/[\x00-\x1f\x7f]/.test(value), 'Header values cannot contain control characters'),
  )
  .refine((headers) => Object.keys(headers).length >= 1 && Object.keys(headers).length <= 15, 'Configure between 1 and 15 custom headers');

export const rateLimitSchema = z
  .object({
    average: z.number().int().min(1).max(10000),
    burst: z.number().int().min(1).max(20000),
  })
  .strict();

export const redirectRegexSchema = z
  .string()
  .trim()
  .min(1, 'Redirect regex is required')
  .max(300)
  .refine((value) => !/[\x00-\x1f\x7f`]/.test(value), 'Redirect regex cannot contain control characters or backticks')
  .refine((value) => {
    try {
      new RegExp(value);
      return true;
    } catch {
      return false;
    }
  }, 'Enter a valid regular expression');

export const redirectReplacementSchema = z
  .string()
  .trim()
  .min(1, 'Redirect replacement is required')
  .max(500)
  .refine((value) => !/[\x00-\x1f\x7f`]/.test(value), 'Redirect replacement cannot contain control characters or backticks')
  .refine(
    (value) => /^https?:\/\//i.test(value) || value.startsWith('/'),
    'Replacement must start with http://, https://, or /',
  );

export const serviceRedirectRuleSchema = z
  .object({
    id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    enabled: z.boolean(),
    regex: redirectRegexSchema,
    replacement: redirectReplacementSchema,
    permanent: z.boolean(),
  })
  .strict();

/**
 * Validate and escape a literal value for Traefik v3 backtick-quoted matcher arguments.
 * Rejects control chars, backticks, quotes, and backslashes to prevent rule injection.
 */
export function escapeTraefikRuleValue(value: string, kind: 'host' | 'path'): string {
  if (/[\x00-\x1f\x7f`"'\\]/.test(value)) {
    throw new Error(`Unsafe Traefik ${kind} value.`);
  }
  if (kind === 'host') {
    return hostnameSchema.parse(value);
  }
  return pathPrefixSchema.parse(value);
}
