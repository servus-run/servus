import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  buildxResourceArgs,
  computeBuildGuardrails,
  computeIngressResources,
  computeScannerLimits,
  computeServiceResourceLimits,
  detectBuildCgroupParent,
  isHostUnderPressure,
} from '../../src/agent/host-resources.js';
import { compileComposeDefinition, parseComposeDefinition } from '../../src/agent/compose-configuration.js';
import { Store } from '../../src/server/store.js';
import { SecurityStore } from '../../src/server/security-store.js';
import { Worker } from '../../src/worker/runner.js';
import { SecurityScanWorker } from '../../src/worker/security-runner.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function createTempStores() {
  const dir = mkdtempSync(join(tmpdir(), 'servus-host-res-'));
  const store = new Store(dir);
  const securityStore = new SecurityStore(dir);
  cleanups.push(() => {
    securityStore.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, securityStore };
}

describe('host resource guardrails and pressure backpressure', () => {
  it('computes bounded ingress reservations and limits across CPU and RAM tiers', () => {
    expect(computeIngressResources(1, 2 * 1024 ** 3)).toEqual({
      Reservations: { NanoCPUs: 100_000_000, MemoryBytes: 64 * 1024 * 1024 },
      Limits: { NanoCPUs: 500_000_000, MemoryBytes: 256 * 1024 * 1024, Pids: 256 },
    });
    expect(computeIngressResources(2, 2 * 1024 ** 3)).toEqual({
      Reservations: { NanoCPUs: 100_000_000, MemoryBytes: 64 * 1024 * 1024 },
      Limits: { NanoCPUs: 1_000_000_000, MemoryBytes: 256 * 1024 * 1024, Pids: 256 },
    });
    expect(computeIngressResources(4, 8 * 1024 ** 3)).toEqual({
      Reservations: { NanoCPUs: 100_000_000, MemoryBytes: 64 * 1024 * 1024 },
      Limits: { NanoCPUs: 2_000_000_000, MemoryBytes: 512 * 1024 * 1024, Pids: 256 },
    });
    expect(computeIngressResources(8, 8 * 1024 ** 3)).toEqual({
      Reservations: { NanoCPUs: 100_000_000, MemoryBytes: 64 * 1024 * 1024 },
      Limits: { NanoCPUs: 2_000_000_000, MemoryBytes: 512 * 1024 * 1024, Pids: 256 },
    });
  });

  it('bounds Swarm service CPU and PIDs even when only memoryMb is configured', () => {
    expect(computeServiceResourceLimits({ kind: 'app' }, 1)).toEqual({
      MemoryBytes: 256 * 1024 * 1024,
      NanoCPUs: 750_000_000,
      Pids: 256,
    });
    expect(computeServiceResourceLimits({ kind: 'postgres' }, 2)).toEqual({
      MemoryBytes: 256 * 1024 * 1024,
      NanoCPUs: 1_000_000_000,
      Pids: 512,
    });
    expect(computeServiceResourceLimits({ kind: 'mariadb', resources: { memoryMb: 768 } }, 2)).toEqual({
      MemoryBytes: 768 * 1024 * 1024,
      NanoCPUs: 1_000_000_000,
      Pids: 512,
    });
    expect(computeServiceResourceLimits({ kind: 'app', resources: { cpu: 1.5 } }, 2)).toEqual({
      NanoCPUs: 1_500_000_000,
      Pids: 256,
    });
    expect(computeServiceResourceLimits({ kind: 'app', resources: { cpu: 0.5, memoryMb: 512 } }, 2)).toEqual({
      MemoryBytes: 512 * 1024 * 1024,
      NanoCPUs: 500_000_000,
      Pids: 256,
    });
  });

  it('computes safe build guardrails and CLI flags with optional cgroup slice', () => {
    const oneCpu = computeBuildGuardrails(undefined, 1, 1024 * 1024 ** 2, '');
    expect(oneCpu).toEqual({
      cpuShares: 256,
      cpuPeriod: 100_000,
      cpuQuota: 60_000,
      memoryMb: 512,
    });

    const twoCpu = computeBuildGuardrails(undefined, 2, 1895 * 1024 ** 2, 'servus-builds.slice');
    expect(twoCpu).toEqual({
      cpuShares: 256,
      cpuPeriod: 100_000,
      cpuQuota: 100_000,
      memoryMb: 947,
      cgroupParent: 'servus-builds.slice',
    });
    expect(buildxResourceArgs(twoCpu)).toEqual([
      '--cpu-shares', '256',
      '--cpu-period', '100000',
      '--cpu-quota', '100000',
      '--memory', '947m',
      '--cgroup-parent', 'servus-builds.slice',
    ]);

    const fourCpu = computeBuildGuardrails(undefined, 4, 8192 * 1024 ** 2, '');
    expect(fourCpu).toEqual({
      cpuShares: 256,
      cpuPeriod: 100_000,
      cpuQuota: 300_000,
      memoryMb: 5324,
    });

    const eightCpu = computeBuildGuardrails({ cpuQuotaPercent: 250, memoryMb: 2048 }, 8, 16384 * 1024 ** 2, '');
    expect(eightCpu).toEqual({
      cpuShares: 256,
      cpuPeriod: 100_000,
      cpuQuota: 250_000,
      memoryMb: 2048,
    });

    expect(detectBuildCgroupParent({}, (p) => p === '/sys/fs/cgroup/servus-builds.slice', 'linux')).toBe('servus-builds.slice');
    expect(detectBuildCgroupParent({ PANEL_BUILD_CGROUP_PARENT: 'none' }, () => true, 'linux')).toBeUndefined();
    expect(detectBuildCgroupParent({ PANEL_BUILD_CGROUP_PARENT: 'custom.slice' }, () => false, 'darwin')).toBe('custom.slice');
  });

  it('bounds Trivy scanner memory and parallelism across host RAM sizes', () => {
    expect(computeScannerLimits(1895 * 1024 ** 2)).toEqual({ GOMAXPROCS: '1', GOMEMLIMIT: '384MiB' });
    expect(computeScannerLimits(4096 * 1024 ** 2)).toEqual({ GOMAXPROCS: '1', GOMEMLIMIT: '512MiB' });
    expect(computeScannerLimits(16384 * 1024 ** 2)).toEqual({ GOMAXPROCS: '1', GOMEMLIMIT: '1024MiB' });
  });

  it('enforces CPU, share, PID, and OOM defaults in compiled Compose definitions', () => {
    const yaml = [
      'services:',
      '  memonly:',
      '    image: postgres:17-alpine',
      '    mem_limit: 768m',
      '  cpuonly:',
      '    image: nginx:alpine',
      '    cpus: 0.75',
      '  bare:',
      '    image: redis:7-alpine',
    ].join('\n');
    const compiled = compileComposeDefinition(
      parseComposeDefinition(yaml),
      { source: { type: 'inline', yaml }, domains: [] },
      randomUUID(),
      randomUUID(),
    );
    expect(compiled.definition.services.memonly).toMatchObject({
      cpus: 1,
      mem_limit: '768m',
      cpu_shares: 512,
      pids_limit: 256,
      oom_score_adj: 200,
    });
    expect(compiled.definition.services.cpuonly.cpus).toBe(0.75);
    expect(compiled.definition.services.cpuonly.mem_limit).toBeUndefined();
    expect(compiled.definition.services.cpuonly).toMatchObject({
      cpu_shares: 512,
      pids_limit: 256,
      oom_score_adj: 200,
    });
    expect(compiled.definition.services.bare).toMatchObject({
      cpus: 1,
      mem_limit: '512m',
      cpu_shares: 512,
      pids_limit: 256,
      oom_score_adj: 200,
    });
  });

  it('detects host CPU and memory pressure accurately from telemetry samples', () => {
    expect(isHostUnderPressure({ load1m: 1.2, cpus: 2, availableBytes: 512 * 1024 ** 2, totalBytes: 2 * 1024 ** 3 })).toBe(false);
    expect(isHostUnderPressure({ load1m: 3.1, cpus: 2, availableBytes: 512 * 1024 ** 2, totalBytes: 2 * 1024 ** 3 })).toBe(true);
    expect(isHostUnderPressure({ load1m: 0.2, cpus: 2, availableBytes: 120 * 1024 ** 2, totalBytes: 2 * 1024 ** 3 })).toBe(true);
    expect(isHostUnderPressure({ load1m: 0.2, cpus: 2, availableBytes: 300 * 1024 ** 2, totalBytes: 4 * 1024 ** 3 })).toBe(true);
  });

  it('clamps Worker concurrency to 1 and pauses SecurityScanWorker under host pressure', async () => {
    const { store, securityStore } = createTempStores();
    const actor = store.createUser('ops@example.test', 'unused-hash', 'admin');
    const project = store.createProject('pressure-proj', '', actor.id);

    const svc1 = store.createService(project.id, { name: 'app-one', image: 'nginx:alpine', port: 80, hostname: 'one.localhost' }, actor.id);
    const svc2 = store.createService(project.id, { name: 'app-two', image: 'nginx:alpine', port: 80, hostname: 'two.localhost' }, actor.id);

    let activeCount = 0;
    let peakActive = 0;
    const worker = new Worker(store, 60_000, {
      maxConcurrency: () => 4,
      isHostPressured: () => true,
      apply: async () => {
        activeCount += 1;
        peakActive = Math.max(peakActive, activeCount);
        await new Promise((r) => setTimeout(r, 15));
        activeCount -= 1;
        return { state: 'running', deployedRevision: 1, messages: ['ok'] };
      },
    });
    await worker.once();
    // Second call while pressured must wait on existing active job rather than launching a second concurrent job
    await worker.once();
    expect(peakActive).toBe(1);
    expect(store.getService(svc1.service.id)?.state).toBe('running');
    expect(store.getService(svc2.service.id)?.state).toBe('running');

    // SecurityScanWorker defers claims while host is under pressure and runs cleanly once pressure clears
    securityStore.enqueueScan(store.getService(svc1.service.id)!, actor.id);
    let pressured = true;
    const scanSpy = vi.fn(async () => ({
      imageRef: 'nginx:alpine',
      imageDigest: null,
      scannedRunningImage: true,
      osFamily: 'alpine',
      osName: '3.21',
      osEosl: false,
      scannerVersion: '0.76.2',
      dbUpdatedAt: '2026-12-04T00:00:00Z',
      findings: [],
    }));
    const scanWorker = new SecurityScanWorker(store, securityStore, {
      isHostPressured: () => pressured,
      refreshDb: async () => ({
        updated: true,
        offlineFallback: false,
        scannerVersion: '0.76.2',
        dbUpdatedAt: '2026-12-04T00:00:00Z',
      }),
      scanImage: scanSpy,
    });

    expect(await scanWorker.once()).toBe(false);
    expect(scanSpy).not.toHaveBeenCalled();

    pressured = false;
    expect(await scanWorker.once()).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
  });
});
