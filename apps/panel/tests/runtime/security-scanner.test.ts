import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseTrivyReport,
  SecurityScanner,
  SecurityScannerError,
  validateImageTarget,
} from '../../src/agent/security-scanner.js';
import { OWNER } from '../../src/agent/runtime.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'servus-sec-scanner-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('security scanner parsing & validation', () => {
  it('parses Trivy JSON report with EOSL, CVSS, dedupe, and safe advisory URLs', () => {
    const raw = JSON.stringify({
      ArtifactName: 'panel-build-app:rev1',
      Metadata: {
        ImageID: 'sha256:' + 'a'.repeat(64),
        RepoDigests: ['ghcr.io/org/app@sha256:' + 'b'.repeat(64)],
        OS: { Family: 'debian', Name: '10.13', EOSL: true },
      },
      Results: [
        {
          Target: 'app/package-lock.json',
          Type: 'npm',
          Vulnerabilities: [
            {
              VulnerabilityID: 'CVE-2026-27739',
              PkgName: '@angular/ssr',
              InstalledVersion: '21.1.1',
              FixedVersion: '21.1.5, 20.3.17',
              Severity: 'CRITICAL',
              Title: 'SSR cache poisoning',
              PrimaryURL: 'https://avd.aquasec.com/nvd/cve-2026-27739',
              CVSS: { nvd: { V3Score: 9.8, V2Score: 7.5 } },
            },
            // Duplicate of the same CVE + package + version + target should be deduplicated
            {
              VulnerabilityID: 'CVE-2026-27739',
              PkgName: '@angular/ssr',
              InstalledVersion: '21.1.1',
              FixedVersion: '21.1.5, 20.3.17',
              Severity: 'CRITICAL',
            },
            {
              VulnerabilityID: 'CVE-2025-53014',
              PkgName: 'imagemagick',
              InstalledVersion: '8:6.9.11',
              FixedVersion: '',
              Severity: 'weird-level',
              PrimaryURL: 'javascript:alert(1)',
            },
          ],
        },
        {
          Target: 'debian 10.13',
          Type: 'debian',
          Vulnerabilities: [
            {
              VulnerabilityID: 'GHSA-abcd-1234-efgh',
              PkgName: 'openssl',
              InstalledVersion: '1.1.1n',
              FixedVersion: '1.1.1w',
              Severity: 'high',
              CVSS: { redhat: { V3Score: 8.2 } },
            },
          ],
        },
      ],
    });

    const parsed = parseTrivyReport(raw, {
      imageRef: 'ghcr.io/org/app:latest',
      imageDigest: null,
      scannedRunningImage: true,
      scannerVersion: '0.76.2',
      dbUpdatedAt: '2026-11-30T10:00:00.000Z',
    });

    expect(parsed.osFamily).toBe('debian');
    expect(parsed.osName).toBe('10.13');
    expect(parsed.osEosl).toBe(true);
    expect(parsed.imageDigest).toBe('ghcr.io/org/app@sha256:' + 'b'.repeat(64));
    expect(parsed.findings).toHaveLength(3);

    expect(parsed.findings[0]).toMatchObject({
      severity: 'CRITICAL',
      vulnId: 'CVE-2026-27739',
      pkgName: '@angular/ssr',
      pkgType: 'npm',
      hasFix: true,
      cvssScore: 9.8,
      primaryUrl: 'https://avd.aquasec.com/nvd/cve-2026-27739',
    });

    // Unsafe javascript: URL falls back to NVD https URL, unknown severity normalizes to UNKNOWN
    expect(parsed.findings[1]).toMatchObject({
      severity: 'UNKNOWN',
      vulnId: 'CVE-2025-53014',
      hasFix: false,
      fixedVersion: null,
      primaryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2025-53014',
    });

    expect(parsed.findings[2]).toMatchObject({
      severity: 'HIGH',
      vulnId: 'GHSA-abcd-1234-efgh',
      primaryUrl: 'https://github.com/advisories/GHSA-abcd-1234-efgh',
      cvssScore: 8.2,
    });
  });

  it('rejects flag injection and shell characters in image targets', () => {
    expect(validateImageTarget('postgres:18-alpine')).toBe('postgres:18-alpine');
    expect(validateImageTarget('sha256:' + 'f'.repeat(64))).toBe('sha256:' + 'f'.repeat(64));
    expect(() => validateImageTarget('--help')).toThrow(SecurityScannerError);
    expect(() => validateImageTarget('-f')).toThrow(SecurityScannerError);
    expect(() => validateImageTarget('nginx:latest; rm -rf /')).toThrow(SecurityScannerError);
    expect(() => validateImageTarget('nginx:latest $(id)')).toThrow(SecurityScannerError);
  });

  it('deduplicates concurrent DB refreshes and falls back to cached DB when offline', async () => {
    const dir = tempDir();
    const dbDir = join(dir, 'trivy-cache', 'db');
    mkdirSync(dbDir, { recursive: true });
    writeFileSync(join(dbDir, 'trivy.db'), 'cached-db');
    writeFileSync(join(dbDir, 'metadata.json'), JSON.stringify({ UpdatedAt: '2026-11-29T06:00:00Z' }));

    let downloadCalls = 0;
    const execFile = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args.includes('--version')) {
        return { stdout: JSON.stringify({ Version: '0.76.2' }), stderr: '' };
      }
      if (args.includes('--download-db-only')) {
        downloadCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        throw Object.assign(new Error('network unreachable'), { stderr: 'dial tcp: network is unreachable' });
      }
      return { stdout: JSON.stringify({ Results: [] }), stderr: '' };
    });

    const scanner = new SecurityScanner({ dataDir: dir, dockerSocket: '/var/run/docker.sock', execFile });
    const [r1, r2] = await Promise.all([scanner.refreshDb(), scanner.refreshDb()]);
    expect(downloadCalls).toBe(1);
    expect(r1.offlineFallback).toBe(true);
    expect(r1.updated).toBe(false);
    expect(r1.dbUpdatedAt).toBe('2026-11-29T06:00:00.000Z');
    expect(r2).toEqual(r1);
  });

  it('prefers the running Swarm container image ID and returns 503 if trivy binary is missing', async () => {
    const dir = tempDir();
    const dbDir = join(dir, 'trivy-cache', 'db');
    mkdirSync(dbDir, { recursive: true });
    writeFileSync(join(dbDir, 'trivy.db'), 'db');

    const localSha = 'sha256:' + '1'.repeat(64);
    const fakeDocker = {
      getService: () => ({
        inspect: async () => ({
          Spec: {
            Labels: { 'panel.owner': OWNER, 'panel.service': '1234567890123456' },
            TaskTemplate: { ContainerSpec: { Image: 'panel-build-app:rev4' } },
          },
        }),
      }),
      listTasks: async () => [{ Status: { State: 'running', ContainerStatus: { ContainerID: 'cid-123' } } }],
      getContainer: () => ({ inspect: async () => ({ Image: localSha }) }),
    };

    const capturedArgs: string[][] = [];
    const execFile = vi.fn(async (_file: string, args: readonly string[]) => {
      capturedArgs.push([...args]);
      if (args.includes('--version')) return { stdout: JSON.stringify({ Version: '0.76.2' }), stderr: '' };
      return {
        stdout: JSON.stringify({
          Metadata: { OS: { Family: 'alpine', Name: '3.21.3', EOSL: false } },
          Results: [],
        }),
        stderr: '',
      };
    });

    const scanner = new SecurityScanner({
      dataDir: dir,
      dockerSocket: '/var/run/docker.sock',
      execFile,
      getDocker: () => fakeDocker as never,
    });

    const res = await scanner.scanImage({
      serviceId: '1234567890123456',
      image: 'panel-build-app:rev4',
      skipDbUpdate: true,
    });
    expect(res.scannedRunningImage).toBe(true);
    expect(res.osFamily).toBe('alpine');
    const scanArgs = capturedArgs.find((a) => a[0] === 'image')!;
    expect(scanArgs).toContain('--image-src');
    expect(scanArgs).toContain('docker');
    expect(scanArgs).toContain('--skip-db-update');
    expect(scanArgs[scanArgs.length - 2]).toBe('--');
    expect(scanArgs[scanArgs.length - 1]).toBe(localSha);

    // Undeployed service with no verified Swarm container and no pinned digest is rejected (blocks cross-tenant IDOR/SSRF)
    const undeployedScanner = new SecurityScanner({
      dataDir: dir,
      dockerSocket: '/var/run/docker.sock',
      execFile,
    });
    await expect(
      undeployedScanner.scanImage({ serviceId: '1234567890123456', image: '127.0.0.1:4180/secret:latest', skipDbUpdate: true }),
    ).rejects.toMatchObject({ code: 'IMAGE_NOT_DEPLOYED', statusCode: 422 });

    const missingScanner = new SecurityScanner({
      dataDir: dir,
      dockerSocket: '/var/run/docker.sock',
      execFile: async () => {
        const err = Object.assign(new Error('spawn trivy ENOENT'), { code: 'ENOENT' });
        throw err;
      },
    });
    await expect(
      missingScanner.scanImage({
        serviceId: '1234567890123456',
        image: 'alpine:3.21',
        imageDigest: 'alpine:3.21@sha256:' + '2'.repeat(64),
        skipDbUpdate: true,
      }),
    ).rejects.toMatchObject({ code: 'SCANNER_UNAVAILABLE', statusCode: 503 });
  });

  it('preserves server-recorded fallback imageDigest instead of overwriting with RepoDigests[0]', () => {
    const pinned = 'registry.local/app@sha256:' + '9'.repeat(64);
    const parsed = parseTrivyReport(
      JSON.stringify({
        Metadata: {
          RepoDigests: ['other.mirror/app@sha256:' + '8'.repeat(64)],
          OS: { Family: 'alpine', Name: '3.21.3', EOSL: false },
        },
        Results: [],
      }),
      {
        imageRef: 'registry.local/app:latest',
        imageDigest: pinned,
        scannedRunningImage: true,
        scannerVersion: '0.76.2',
        dbUpdatedAt: '2026-11-30T10:00:00.000Z',
      },
    );
    expect(parsed.imageDigest).toBe(pinned);
  });
});
