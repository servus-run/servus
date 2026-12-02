import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, expandPublicIpOrigins } from '../../src/server/app.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('public IP default-port origin expansion', () => {
  it('adds port-80 origin for public IPv4 HTTP origins without loosening loopback, multicast, invalid ports, or HTTPS origins', () => {
    const expanded = expandPublicIpOrigins([
      'http://132.243.242.194:4180',
      'http://10.0.0.5:4180',
      'http://203.0.113.55:0',
      'http://203.0.113.56:99999',
      'http://224.0.0.1:4180',
      'http://localhost:4180',
      'http://127.0.0.1:4180',
      'http://0.0.0.0:4180',
      'http://169.254.1.10:4180',
      'https://panel.example.test',
      'https://132.243.242.194:8443',
      'http://panel.example.test:4180',
    ]);
    expect(expanded.has('http://132.243.242.194')).toBe(true);
    expect(expanded.has('http://132.243.242.194:4180')).toBe(true);
    expect(expanded.has('http://10.0.0.5')).toBe(true);
    expect(expanded.has('http://203.0.113.55')).toBe(false);
    expect(expanded.has('http://203.0.113.56')).toBe(false);
    expect(expanded.has('http://224.0.0.1')).toBe(false);
    expect(expanded.has('http://127.0.0.1')).toBe(false);
    expect(expanded.has('http://0.0.0.0')).toBe(false);
    expect(expanded.has('http://169.254.1.10')).toBe(false);
    expect(expanded.has('http://localhost')).toBe(false);
    expect(expanded.has('http://panel.example.test')).toBe(false);
    expect(expanded.has('https://132.243.242.194')).toBe(false);
  });

  it('allows API mutations from port-80 server IP origin when enabled and emits the panel marker header', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-ip-origin-'));
    tempDirs.push(dir);
    const app = await createApp({
      dataDir: dir,
      allowedOrigins: ['http://132.243.242.194:4180', 'http://localhost:4180', 'http://127.0.0.1:4180'],
      allowDefaultPortIpOrigins: true,
    });
    try {
      const allowed = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'http://132.243.242.194' },
        payload: { email: 'admin@example.test', password: 'wrong-password' },
      });
      expect(allowed.statusCode).toBe(401);
      expect(allowed.headers['x-servus-panel']).toBe('1');

      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'http://evil.example.test' },
        payload: { email: 'admin@example.test', password: 'wrong-password' },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('ORIGIN_DENIED');
    } finally {
      await app.close();
    }
  });

  it('rejects port-80 server IP origin when default-port IP expansion is not enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-ip-origin-disabled-'));
    tempDirs.push(dir);
    const app = await createApp({
      dataDir: dir,
      allowedOrigins: ['http://132.243.242.194:4180', 'http://localhost:4180'],
      allowDefaultPortIpOrigins: false,
    });
    try {
      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'http://132.243.242.194' },
        payload: { email: 'admin@example.test', password: 'wrong-password' },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('ORIGIN_DENIED');

      const explicitPort = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'http://132.243.242.194:4180' },
        payload: { email: 'admin@example.test', password: 'wrong-password' },
      });
      expect(explicitPort.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
