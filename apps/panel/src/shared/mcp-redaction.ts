const REDACTED = '[REDACTED]';

const SENSITIVE_TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED],
  [/(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqp|amqps|sftp|ftps?):\/\/[^:\s/]+:)([^@\s]+)(@)/gi, `$1${REDACTED}$3`],
  [/(\bBearer\s+)([A-Za-z0-9._~+/-]{12,}=*)/gi, `$1${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\b(?:xox[baprs]-[A-Za-z0-9-]{16,})\b/g, REDACTED],
  [/((?:^|[\s"'`])(?:[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|DATABASE_URL|DSN|COOKIE|SESSION))[A-Z0-9_]*\s*[:=]\s*)([^\s"'`,;]+)/gim, `$1${REDACTED}`],
];

export function redactSecretPatterns(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function redactObject(value: unknown, parentKey?: string): unknown {
  if (typeof value === 'string') {
    return redactSecretPatterns(value);
  }
  if (Array.isArray(value)) {
    if (parentKey === 'environment' || parentKey === 'variables') {
      return value.map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entry = { ...(item as Record<string, unknown>) };
          if ('value' in entry && entry.value !== undefined) {
            entry.value = REDACTED;
          }
          return entry;
        }
        return redactObject(item);
      });
    }
    if (parentKey === 'mounts') {
      return value.map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entry = { ...(item as Record<string, unknown>) };
          if ('content' in entry && entry.content !== undefined) {
            entry.content = REDACTED;
          }
          return redactObject(entry);
        }
        return redactObject(item);
      });
    }
    if (parentKey === 'users') {
      return value.map(() => REDACTED);
    }
    return value.map((item) => redactObject(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'basicAuth' || key === 'digestAuth') {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const auth = { ...(entry as Record<string, unknown>) };
          if (Array.isArray(auth.users)) {
            auth.users = auth.users.map(() => REDACTED);
          }
          out[key] = auth;
          continue;
        }
      }
      if (key === 'dockerfileContent' && typeof entry === 'string') {
        out[key] = redactSecretPatterns(entry);
        continue;
      }
      if (
        (key === 'password' || key === 'secret' || key === 'token' || key === 'privateKey' || key === 'accessKeyId' || key === 'secretAccessKey' || key === 'clientSecret' || key === 'refreshToken') &&
        typeof entry === 'string' &&
        entry.length > 0
      ) {
        out[key] = REDACTED;
        continue;
      }
      out[key] = redactObject(entry, key);
    }
    return out;
  }
  return value;
}

/**
 * Redacts environment variable values, file mount contents, auth hashes,
 * and common credential patterns from MCP tool responses by default.
 */
export function redactMcpPayload(rawText: string, extraRedact?: (input: string) => string): string {
  try {
    const parsed: unknown = JSON.parse(rawText);
    const serialized = JSON.stringify(redactObject(parsed));
    return extraRedact ? extraRedact(serialized) : serialized;
  } catch {
    const scrubbed = redactSecretPatterns(rawText);
    return extraRedact ? extraRedact(scrubbed) : scrubbed;
  }
}
