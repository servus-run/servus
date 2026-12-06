import { describe, expect, it } from 'vitest';
import { parseAnsiSpans } from '../../src/web/ansi.js';
import {
  combineEnvironment,
  formatEnvironment,
  parseEnvironment,
} from '../../src/web/environment.js';
import { formatShellArgs, splitShellArgs } from '../../src/web/feature-ui.js';
import { encodeQrCode } from '../../src/web/qrcode-svg.js';
import {
  appendBlueprintStackMarker,
  canonicalImageRepository,
  compareBlueprintStackImages,
  parseBlueprintStackMeta,
  stripBlueprintStackMarker,
} from '../../src/shared/blueprint-stack.js';
import {
  applyDotEnvToYaml,
  parseComposeDotEnv,
} from '../../src/server/blueprint-services.js';

describe('Wave 2 Track C: environment & shell arg helpers', () => {
  it('strips optional leading export prefix while preserving quoting rules', () => {
    const parsed = parseEnvironment(
      [
        '# database settings',
        'export APP_ENV=production',
        'export   API_URL="https://example.test/api"',
        "export RAW_TOKEN='single\\nliteral'",
        'QUOTED_ESCAPES="line1\\nline2"',
      ].join('\n'),
    );

    expect(parsed).toEqual([
      { name: 'APP_ENV', value: 'production', secret: false },
      { name: 'API_URL', value: 'https://example.test/api', secret: false },
      { name: 'RAW_TOKEN', value: 'single\\nliteral', secret: false },
      { name: 'QUOTED_ESCAPES', value: 'line1\nline2', secret: false },
    ]);
  });

  it('rejects non-lowercase EXPORT prefixes and duplicate keys after export stripping', () => {
    expect(() => parseEnvironment('EXPORT FOO=bar')).toThrow('Line 1');
    expect(() => parseEnvironment('export FOO=1\nFOO=2')).toThrow('Line 2');
    expect(() => parseEnvironment('export FOO="unclosed')).toThrow('Line 1');
  });

  it('round-trips combineEnvironment and formatEnvironment with export input', () => {
    const combined = combineEnvironment('export HOST=localhost\nPORT=3000', [
      { name: 'SECRET_KEY', secret: true, value: 'top-secret' },
    ]);
    expect(combined).toEqual([
      { name: 'HOST', value: 'localhost', secret: false },
      { name: 'PORT', value: '3000', secret: false },
      { name: 'SECRET_KEY', value: 'top-secret', secret: true },
    ]);
    const formatted = formatEnvironment(combined);
    expect(formatted).toBe('HOST=localhost\nPORT=3000');
  });

  it('splits and formats shell command arguments preserving quoted tokens', () => {
    const args = splitShellArgs(`sh -c "echo 'hello world' && exec node" --flag='a b'`);
    expect(args).toEqual(['sh', '-c', "echo 'hello world' && exec node", '--flag=a b']);
    const roundTripped = splitShellArgs(formatShellArgs(args));
    expect(roundTripped).toEqual(args);
  });
});

describe('Wave 2 Track C: Compose .env interpolation', () => {
  it('parses .env files with export and substitutes Compose YAML placeholders safely', () => {
    const envText = [
      'export WEB_TAG=1.27-alpine',
      'APP_MODE="staging"',
      'CUSTOM_USER=appuser',
    ].join('\n');

    expect(parseComposeDotEnv(envText)).toEqual({
      WEB_TAG: '1.27-alpine',
      APP_MODE: 'staging',
      CUSTOM_USER: 'appuser',
    });

    const yaml = [
      'services:',
      '  web:',
      '    image: nginx:${WEB_TAG:-latest}',
      '    user: ${CUSTOM_USER}',
      '    environment:',
      '      NODE_ENV: ${APP_MODE:-production}',
      '      FALLBACK_ONLY: ${MISSING_VAR:-default-val}',
      '      LITERAL: $$KEEP_ME',
    ].join('\n');

    const resolved = applyDotEnvToYaml(yaml, envText);
    expect(resolved).toContain('image: nginx:1.27-alpine');
    expect(resolved).toContain('user: appuser');
    expect(resolved).toContain('NODE_ENV: staging');
    expect(resolved).toContain('FALLBACK_ONLY: default-val');
    expect(resolved).toContain('LITERAL: $$KEEP_ME');
  });
});

describe('Wave 2 Track C: blueprint-stack metadata and upgrade comparison', () => {
  it('appends, parses, strips, and replaces [blueprint:...] markers cleanly', () => {
    const meta = {
      blueprintId: 'wordpress',
      blueprintName: 'WordPress & MariaDB',
      stackId: 'blog',
      version: '6.7.1',
    };
    const marked = appendBlueprintStackMarker(
      'WordPress template (blog). Setup: Open the admin wizard.',
      meta,
    );
    expect(marked).toContain('Setup: Open the admin wizard.');
    expect(stripBlueprintStackMarker(marked)).toBe(
      'WordPress template (blog). Setup: Open the admin wizard.',
    );
    expect(parseBlueprintStackMeta(marked)).toEqual(meta);

    // Updating notes preserves single trailing marker without duplication
    const editedNotes = `${stripBlueprintStackMarker(marked)}\nCustom team runbook`;
    const updated = appendBlueprintStackMarker(editedNotes, {
      ...meta,
      version: '6.8.0',
    });
    expect(updated.match(/\[blueprint:/g)).toHaveLength(1);
    expect(stripBlueprintStackMarker(updated)).toBe(
      'WordPress template (blog). Setup: Open the admin wizard.\nCustom team runbook',
    );
    expect(parseBlueprintStackMeta(updated)?.version).toBe('6.8.0');
  });

  it('bounds marker-appended notes at 4000 characters', () => {
    const longNotes = 'x'.repeat(4200);
    const result = appendBlueprintStackMarker(longNotes, {
      blueprintId: 'ghost',
      stackId: 'pub',
      version: '5.90',
    });
    expect(result.length).toBeLessThanOrEqual(4000);
    expect(parseBlueprintStackMeta(result)).toEqual({
      blueprintId: 'ghost',
      stackId: 'pub',
      version: '5.90',
    });
  });

  it('compares deployed stack images against catalog and gates deployed database upgrades', () => {
    expect(canonicalImageRepository('docker.io/library/postgres:16-alpine')).toBe('postgres');
    expect(canonicalImageRepository('ghcr.io/immich-app/immich-server:v1.120.0')).toBe(
      'ghcr.io/immich-app/immich-server',
    );

    const comparison = compareBlueprintStackImages(
      [
        {
          id: 'svc-app',
          name: 'app',
          kind: 'app',
          image: 'nginx:1.25-alpine',
          revision: 2,
          deployedRevision: 2,
        },
        {
          id: 'svc-db',
          name: 'app-db',
          kind: 'postgres',
          image: 'postgres:15-alpine',
          revision: 1,
          deployedRevision: 1,
        },
      ],
      {
        id: 'web-stack',
        name: 'Web Stack',
        version: '2.0.0',
        images: ['nginx:1.27-alpine', 'postgres:17-alpine'],
      },
      {
        blueprintId: 'web-stack',
        blueprintName: 'Web Stack',
        stackId: 'app',
        version: '1.0.0',
      },
    );

    expect(comparison.versionChanged).toBe(true);
    expect(comparison.hasImageChanges).toBe(true);
    expect(comparison.hasUpgradableChanges).toBe(true);
    expect(comparison.diffs[0]).toMatchObject({
      serviceId: 'svc-app',
      currentImage: 'nginx:1.25-alpine',
      targetImage: 'nginx:1.27-alpine',
      changed: true,
      upgradeSupported: true,
    });
    expect(comparison.diffs[1]).toMatchObject({
      serviceId: 'svc-db',
      currentImage: 'postgres:15-alpine',
      targetImage: 'postgres:17-alpine',
      changed: true,
      isDatabase: true,
      upgradeSupported: false,
    });
  });
});

describe('Wave 2 Track C: QR code encoder & ANSI log parser', () => {
  it('encodes QR matrices with finder patterns, timing tracks, dark module, and valid SVG path', () => {
    const qr = encodeQrCode('otpauth://totp/Servus:admin@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Servus');
    expect(qr.version).toBeGreaterThanOrEqual(4);
    expect(qr.size).toBe(17 + qr.version * 4);
    expect(qr.modules).toHaveLength(qr.size);

    // Check 7x7 finder patterns at top-left, top-right, bottom-left
    const assertFinderAt = (row0: number, col0: number) => {
      for (let dr = 0; dr < 7; dr++) {
        for (let dc = 0; dc < 7; dc++) {
          const onOuterBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          const expected = onOuterBorder || inCenter;
          expect(qr.modules[row0 + dr]![col0 + dc]).toBe(expected);
        }
      }
    };
    assertFinderAt(0, 0);
    assertFinderAt(0, qr.size - 7);
    assertFinderAt(qr.size - 7, 0);

    // Timing patterns along row 6 and column 6 between separators
    for (let i = 8; i < qr.size - 8; i++) {
      expect(qr.modules[6]![i]).toBe(i % 2 === 0);
      expect(qr.modules[i]![6]).toBe(i % 2 === 0);
    }

    // Finder separators at row/col 7 are white around all 3 corners
    for (let i = 0; i < 8; i++) {
      expect(qr.modules[7]![i]).toBe(false);
      expect(qr.modules[i]![7]).toBe(false);
    }

    // SVG path consists strictly of valid module rects
    expect(qr.svgPath).toMatch(/^(M\d+,\d+h1v1h-1z)+$/);
  });

  it('parses SGR ANSI spans and strips OSC titles, cursor controls, and carriage returns', () => {
    const input =
      '\x1b]0;Hidden Title\x07\x1b[2K\x1b[1;31mERROR\x1b[0m: \x1b[2mretry\x1b[22m \x1b[92mok\x1b[39m\r\n';
    const spans = parseAnsiSpans(input);
    expect(spans).toEqual([
      { text: 'ERROR', bold: true, fgClass: 'sv-ansi-fg-red' },
      { text: ': ' },
      { text: 'retry', dim: true },
      { text: ' ' },
      { text: 'ok', fgClass: 'sv-ansi-fg-green' },
      { text: '\n' },
    ]);
  });
});
