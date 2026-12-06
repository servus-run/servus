import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { brandingCapabilities } from '../shared/licensing.js';
import {
  DEFAULT_BRANDING,
  LEGACY_DEFAULT_ACCENT_COLORS,
  type PlatformBrandingSettings,
} from '../shared/platform-settings.js';
import type { User } from '../shared/types.js';
import { AppError } from './errors.js';
import type { EntitlementChecker } from './servus-account.js';
import type { Store } from './store.js';

const MAX_LOGO_BYTES = 512 * 1024;
const LOCAL_LOGO_URL_RE = /^\/api\/v1\/platform\/logo(?:\?v=[a-f0-9]{12})?$/;
const HTTPS_LOGO_URL_RE = /^https:\/\/[^\s<>"'`]+$/;

const brandingUpdateSchema = z.object({
  brandName: z.string().trim().min(1).max(60).refine((v) => !/[<>&"'`\x00-\x1f]/.test(v), 'Invalid brand name'),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #235d67'),
  logoUrl: z
    .string()
    .trim()
    .max(512)
    .refine(
      (v) => HTTPS_LOGO_URL_RE.test(v) || LOCAL_LOGO_URL_RE.test(v),
      'Logo URL must be a valid https:// URL or an uploaded panel logo',
    )
    .nullable()
    .optional(),
  defaultLocale: z.enum(['en', 'pl', 'zh-CN']).default('en'),
  maintenanceMode: z.boolean().default(false),
  maintenanceTitle: z.string().trim().min(1).max(120),
  maintenanceMessage: z.string().trim().min(1).max(1000),
  customErrorTitle: z.string().trim().min(1).max(120),
  customErrorMessage: z.string().trim().min(1).max(1000),
}).strict();

interface StoredBrandLogo {
  mimeType: string;
  dataBase64: string;
  sha256: string;
  bytes: number;
}

const storedBrandLogoSchema = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']),
  dataBase64: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive().max(MAX_LOGO_BYTES),
}).strict();

function detectAndValidateLogoImage(buffer: Buffer): { mimeType: StoredBrandLogo['mimeType']; data: Buffer } {
  if (buffer.length === 0) {
    throw new AppError('INVALID_LOGO', 'Logo file is empty.', 400);
  }
  if (buffer.length > MAX_LOGO_BYTES) {
    throw new AppError('LOGO_TOO_LARGE', 'Logo file must be 512 KiB or smaller.', 413);
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', data: buffer };
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', data: buffer };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', data: buffer };
  }

  // GIF: GIF87a or GIF89a
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') {
      return { mimeType: 'image/gif', data: buffer };
    }
  }

  // SVG: UTF-8 XML text containing <svg root and zero active script/event vectors
  if (!buffer.includes(0)) {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
    const looksLikeSvg =
      /^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg[\s>]/i.test(text) &&
      /<\/svg>\s*$/i.test(text);
    if (looksLikeSvg) {
      const dangerous =
        /<\s*(?:script|foreignObject|iframe|object|embed|applet|meta|link|base)\b/i.test(text) ||
        /\bon[a-z]+\s*=/i.test(text) ||
        /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i.test(text) ||
        /<!ENTITY\b/i.test(text);
      if (dangerous) {
        throw new AppError(
          'UNSAFE_SVG',
          'SVG logos cannot contain scripts, event handlers, external embeds, or XML entities.',
          400,
        );
      }
      return { mimeType: 'image/svg+xml', data: Buffer.from(text, 'utf8') };
    }
  }

  throw new AppError(
    'UNSUPPORTED_LOGO_FORMAT',
    'Unsupported image format. Upload a PNG, SVG, WebP, JPEG, or GIF file.',
    400,
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function openExtrasDb(dataDir: string): Database.Database {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dataDir, 'workspace-extras.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 3000');
  db.exec(`CREATE TABLE IF NOT EXISTS instance_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);`);
  return db;
}

export function readPlatformBranding(dataDir: string | undefined): PlatformBrandingSettings {
  if (!dataDir) return { ...DEFAULT_BRANDING };
  const path = join(dataDir, 'workspace-extras.sqlite');
  if (!existsSync(path)) return { ...DEFAULT_BRANDING };
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='instance_settings'").get();
    if (!exists) return { ...DEFAULT_BRANDING };
    const row = db.prepare("SELECT value_json, updated_at FROM instance_settings WHERE key='platform_branding'").get() as { value_json: string; updated_at: string } | undefined;
    if (!row) return { ...DEFAULT_BRANDING };
    const parsed = brandingUpdateSchema.safeParse(JSON.parse(row.value_json));
    if (!parsed.success) return { ...DEFAULT_BRANDING };
    return {
      ...DEFAULT_BRANDING,
      ...parsed.data,
      logoUrl: parsed.data.logoUrl ?? null,
      updatedAt: row.updated_at,
    };
  } catch {
    return { ...DEFAULT_BRANDING };
  } finally {
    db?.close();
  }
}

function readStoredLogo(dataDir: string | undefined): StoredBrandLogo | null {
  if (!dataDir) return null;
  const path = join(dataDir, 'workspace-extras.sqlite');
  if (!existsSync(path)) return null;
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='instance_settings'").get();
    if (!exists) return null;
    const row = db.prepare("SELECT value_json FROM instance_settings WHERE key='platform_branding_logo'").get() as { value_json: string } | undefined;
    if (!row) return null;
    const parsed = storedBrandLogoSchema.safeParse(JSON.parse(row.value_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function writePlatformBranding(dataDir: string, branding: Omit<PlatformBrandingSettings, 'updatedAt'>): PlatformBrandingSettings {
  const now = new Date().toISOString();
  const db = openExtrasDb(dataDir);
  try {
    db.prepare(
      `INSERT INTO instance_settings (key, value_json, updated_at) VALUES ('platform_branding', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
    ).run(JSON.stringify(branding), now);
  } finally {
    db.close();
  }
  return { ...branding, logoUrl: branding.logoUrl ?? null, updatedAt: now };
}

const PRESET_DARK_STATUS_ACCENTS: Record<string, string> = {
  '#235d67': '#6eb6b2',
  '#2563eb': '#60a5fa',
  '#0f7a55': '#2ecda7',
  '#c24825': '#f07449',
  '#6644ff': '#7455ff',
  '#172940': '#f0f6fc',
};

export function renderStatusHtml(branding: PlatformBrandingSettings, mode: 'maintenance' | 'error'): string {
  const title = mode === 'maintenance' ? branding.maintenanceTitle : branding.customErrorTitle;
  const message = mode === 'maintenance' ? branding.maintenanceMessage : branding.customErrorMessage;
  const code = mode === 'maintenance' ? '503' : '502';
  const rawAccent = branding.accentColor.toLowerCase();
  const isDefault =
    rawAccent === DEFAULT_BRANDING.accentColor.toLowerCase() ||
    LEGACY_DEFAULT_ACCENT_COLORS.includes(rawAccent);
  const displayAccent = isDefault ? '#6eb6b2' : (PRESET_DARK_STATUS_ACCENTS[rawAccent] ?? branding.accentColor);
  const badgeText = isDefault ? '#6eb6b2' : `color-mix(in oklab, ${displayAccent} 68%, #f0f6fc)`;
  const barStart = isDefault ? '#173c4a' : `color-mix(in oklab, ${displayAccent} 46%, #0d1117)`;
  const logoHtml = branding.logoUrl
    ? `<img class="brand-logo" src="${escapeHtml(branding.logoUrl)}" alt="" />`
    : '';
  return `<!doctype html>
<html lang="${branding.defaultLocale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} - ${escapeHtml(branding.brandName)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: radial-gradient(ellipse 65% 48% at 22% 14%, color-mix(in oklab, ${displayAccent} 14%, transparent), transparent 70%), #0d1117; color: #f0f6fc; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    main { position: relative; max-width: 520px; width: 100%; background: #161b22; border: 1px solid #303844; border-radius: 18px; padding: 32px; box-shadow: 0 20px 50px rgba(1,4,9,0.52); overflow: hidden; isolation: isolate; }
    main::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 4px; background: linear-gradient(90deg, ${barStart}, ${displayAccent}); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .brand-logo { width: 28px; height: 28px; object-fit: contain; border-radius: 6px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: color-mix(in oklab, ${displayAccent} 16%, transparent); color: ${badgeText}; border: 1px solid color-mix(in oklab, ${displayAccent} 36%, transparent); }
    h1 { margin: 16px 0 8px; font-size: 24px; color: #f0f6fc; letter-spacing: -0.02em; }
    p { margin: 0; line-height: 1.6; color: #c9d1d9; }
    footer { margin-top: 24px; font-size: 12px; color: #8b949e; }
  </style>
</head>
<body>
  <main>
    <div class="head"><span class="badge">HTTP ${code}</span>${logoHtml}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <footer>${escapeHtml(branding.brandName)}</footer>
  </main>
</body>
</html>`;
}

function maskBrandingByEntitlements(
  branding: PlatformBrandingSettings,
  entitlements?: EntitlementChecker,
): PlatformBrandingSettings {
  if (!entitlements) return branding;
  const { canEditNameAndColor, canWhiteLabel } = brandingCapabilities(entitlements.state());
  return {
    ...branding,
    brandName: canEditNameAndColor ? branding.brandName : DEFAULT_BRANDING.brandName,
    accentColor: canEditNameAndColor ? branding.accentColor : DEFAULT_BRANDING.accentColor,
    logoUrl: canWhiteLabel ? branding.logoUrl : null,
    maintenanceMode: canWhiteLabel ? branding.maintenanceMode : DEFAULT_BRANDING.maintenanceMode,
    maintenanceTitle: canWhiteLabel ? branding.maintenanceTitle : DEFAULT_BRANDING.maintenanceTitle,
    maintenanceMessage: canWhiteLabel ? branding.maintenanceMessage : DEFAULT_BRANDING.maintenanceMessage,
    customErrorTitle: canWhiteLabel ? branding.customErrorTitle : DEFAULT_BRANDING.customErrorTitle,
    customErrorMessage: canWhiteLabel ? branding.customErrorMessage : DEFAULT_BRANDING.customErrorMessage,
  };
}

export function registerPlatformSettings(
  app: FastifyInstance,
  options: {
    dataDir: string;
    store: Store;
    administrator: (req: FastifyRequest, mutation?: boolean) => User;
    entitlements?: EntitlementChecker;
  },
) {
  app.get('/api/v1/platform/branding', async () =>
    maskBrandingByEntitlements(readPlatformBranding(options.dataDir), options.entitlements),
  );

  app.get<{ Querystring: { v?: string } }>('/api/v1/platform/logo', async (req, reply) => {
    if (options.entitlements && !brandingCapabilities(options.entitlements.state()).canWhiteLabel) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No custom logo uploaded.' } });
    }
    const stored = readStoredLogo(options.dataDir);
    if (!stored) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No custom logo uploaded.' } });
    }
    const versionTag = stored.sha256.slice(0, 12);
    const immutable = req.query.v === versionTag;
    return reply
      .header('Content-Type', stored.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header('ETag', `"${versionTag}"`)
      .header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      .send(Buffer.from(stored.dataBase64, 'base64'));
  });

  app.put('/api/v1/settings/branding', async (req) => {
    const actor = options.administrator(req, true);
    const input = brandingUpdateSchema.parse(req.body ?? {});
    const existing = readPlatformBranding(options.dataDir);
    const normalizedAccent = input.accentColor.toLowerCase();
    const wantsBasicBranding =
      input.brandName !== DEFAULT_BRANDING.brandName ||
      normalizedAccent !== DEFAULT_BRANDING.accentColor.toLowerCase();
    const wantsWhiteLabel =
      Boolean(input.logoUrl) ||
      input.maintenanceMode !== DEFAULT_BRANDING.maintenanceMode ||
      input.maintenanceTitle !== DEFAULT_BRANDING.maintenanceTitle ||
      input.maintenanceMessage !== DEFAULT_BRANDING.maintenanceMessage ||
      input.customErrorTitle !== DEFAULT_BRANDING.customErrorTitle ||
      input.customErrorMessage !== DEFAULT_BRANDING.customErrorMessage;

    if (wantsBasicBranding) {
      options.entitlements?.requireFeature(
        'branding_basic',
        'Custom brand name and accent color require a Pro or Business license for this server.',
      );
    }
    if (wantsWhiteLabel) {
      options.entitlements?.requireFeature(
        'white_label',
        'Custom logo and custom 502/503 status pages require a Business license for this server.',
      );
    }

    const canEditNameAndColor = !options.entitlements || brandingCapabilities(options.entitlements.state()).canEditNameAndColor;
    const canWhiteLabel = !options.entitlements || brandingCapabilities(options.entitlements.state()).canWhiteLabel;
    const toPersist = {
      brandName: canEditNameAndColor ? input.brandName : existing.brandName,
      accentColor: canEditNameAndColor ? input.accentColor : existing.accentColor,
      logoUrl: canWhiteLabel ? (input.logoUrl ?? null) : existing.logoUrl,
      defaultLocale: input.defaultLocale,
      maintenanceMode: canWhiteLabel ? input.maintenanceMode : existing.maintenanceMode,
      maintenanceTitle: canWhiteLabel ? input.maintenanceTitle : existing.maintenanceTitle,
      maintenanceMessage: canWhiteLabel ? input.maintenanceMessage : existing.maintenanceMessage,
      customErrorTitle: canWhiteLabel ? input.customErrorTitle : existing.customErrorTitle,
      customErrorMessage: canWhiteLabel ? input.customErrorMessage : existing.customErrorMessage,
    };

    const updated = writePlatformBranding(options.dataDir, toPersist);
    options.store.recordAudit(actor.id, 'settings.branding.update', 'platform');
    return maskBrandingByEntitlements(updated, options.entitlements);
  });

  app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: MAX_LOGO_BYTES + 1 },
      (_req, payload, done) => done(null, payload),
    );

    scope.post('/api/v1/settings/branding/logo', async (req) => {
      const actor = options.administrator(req, true);
      options.entitlements?.requireFeature(
        'white_label',
        'Uploading a custom logo requires a Business license for this server.',
      );
      if (!Buffer.isBuffer(req.body)) {
        throw new AppError('INVALID_LOGO', 'Upload logo image bytes as application/octet-stream.', 400);
      }
      const { mimeType, data } = detectAndValidateLogoImage(req.body);
      const sha256 = createHash('sha256').update(data).digest('hex');
      const stored: StoredBrandLogo = {
        mimeType,
        dataBase64: data.toString('base64'),
        sha256,
        bytes: data.length,
      };
      const now = new Date().toISOString();
      const current = readPlatformBranding(options.dataDir);
      const nextLogoUrl = `/api/v1/platform/logo?v=${sha256.slice(0, 12)}`;
      const nextBranding = {
        brandName: current.brandName,
        accentColor: current.accentColor,
        logoUrl: nextLogoUrl,
        defaultLocale: current.defaultLocale,
        maintenanceMode: current.maintenanceMode,
        maintenanceTitle: current.maintenanceTitle,
        maintenanceMessage: current.maintenanceMessage,
        customErrorTitle: current.customErrorTitle,
        customErrorMessage: current.customErrorMessage,
      };

      const db = openExtrasDb(options.dataDir);
      try {
        db.transaction(() => {
          db.prepare(
            `INSERT INTO instance_settings (key, value_json, updated_at) VALUES ('platform_branding_logo', ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
          ).run(JSON.stringify(stored), now);
          db.prepare(
            `INSERT INTO instance_settings (key, value_json, updated_at) VALUES ('platform_branding', ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
          ).run(JSON.stringify(nextBranding), now);
        })();
      } finally {
        db.close();
      }

      options.store.recordAudit(actor.id, 'settings.branding.logo.upload', 'platform');
      return { ...nextBranding, updatedAt: now } satisfies PlatformBrandingSettings;
    });
  });

  app.delete('/api/v1/settings/branding/logo', async (req) => {
    const actor = options.administrator(req, true);
    options.entitlements?.requireFeature(
      'white_label',
      'White-label logo management requires a Business license for this server.',
    );
    const current = readPlatformBranding(options.dataDir);
    const now = new Date().toISOString();
    const nextBranding = {
      brandName: current.brandName,
      accentColor: current.accentColor,
      logoUrl: current.logoUrl && LOCAL_LOGO_URL_RE.test(current.logoUrl) ? null : current.logoUrl,
      defaultLocale: current.defaultLocale,
      maintenanceMode: current.maintenanceMode,
      maintenanceTitle: current.maintenanceTitle,
      maintenanceMessage: current.maintenanceMessage,
      customErrorTitle: current.customErrorTitle,
      customErrorMessage: current.customErrorMessage,
    };
    const db = openExtrasDb(options.dataDir);
    try {
      db.transaction(() => {
        db.prepare("DELETE FROM instance_settings WHERE key='platform_branding_logo'").run();
        db.prepare(
          `INSERT INTO instance_settings (key, value_json, updated_at) VALUES ('platform_branding', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
        ).run(JSON.stringify(nextBranding), now);
      })();
    } finally {
      db.close();
    }
    options.store.recordAudit(actor.id, 'settings.branding.logo.delete', 'platform');
    return { ...nextBranding, updatedAt: now } satisfies PlatformBrandingSettings;
  });

  app.get<{ Querystring: { mode?: string } }>('/api/v1/platform/status-page', async (req, reply) => {
    const branding = maskBrandingByEntitlements(readPlatformBranding(options.dataDir), options.entitlements);
    const mode = req.query.mode === 'error' ? 'error' : 'maintenance';
    const status = mode === 'maintenance' ? 503 : 502;
    return reply.code(status).type('text/html; charset=utf-8').send(renderStatusHtml(branding, mode));
  });
}
