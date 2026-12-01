import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeServiceInput } from '../../src/server/configuration.js';
import { describeBackupCron } from '../../src/shared/backups.js';
import { applicationUrl } from '../../src/web/application-url.js';
import { DockerRuntime } from '../../src/agent/runtime.js';
import { planHttpsIngressMigration } from '../../src/agent/https-routing.js';
import { compileComposeDefinition, parseComposeDefinition } from '../../src/agent/compose-configuration.js';
import { Store } from '../../src/server/store.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
});

describe('Phase 2 reliability, runtime, and UX improvements', () => {
  it('accepts CPU-only resource limits and restart policies in service config and Compose', () => {
    const cpuOnly = normalizeServiceInput({
      name: 'cpu-worker',
      image: 'nginx:alpine',
      hostname: 'cpu.localhost',
      port: 80,
      resources: { cpu: 1.5 },
      restartPolicy: 'always',
    });
    expect(cpuOnly.resources).toEqual({ cpu: 1.5 });
    expect(cpuOnly.restartPolicy).toBe('always');

    const memOnly = normalizeServiceInput({
      name: 'mem-worker',
      image: 'nginx:alpine',
      hostname: 'mem.localhost',
      port: 80,
      resources: { memoryMb: 512 },
      restartPolicy: 'on-failure',
    });
    expect(memOnly.resources).toEqual({ memoryMb: 512 });

    expect(() => normalizeServiceInput({
      name: 'empty-res',
      image: 'nginx:alpine',
      hostname: 'empty.localhost',
      port: 80,
      resources: {},
    })).toThrow();

    const yaml = 'services:\n  web:\n    image: nginx:alpine\n    cpus: 0.75\n';
    const compiled = compileComposeDefinition(
      parseComposeDefinition(yaml),
      { source: { type: 'inline', yaml }, domains: [] },
      '1234567890123456',
      '1234567890123457',
    );
    expect(compiled.definition.services.web.cpus).toBe(0.75);
    expect(compiled.definition.services.web.mem_limit).toBeUndefined();
  });

  it('configures Traefik Swarm 2s refresh interval while remaining compatible with HTTPS migration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'servus-p2-rt-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const runtime = new DockerRuntime('/unused', 80, 'traefik:3', dir);
    const docker = runtime.docker as unknown as Record<string, ReturnType<typeof vi.fn>>;
    docker.info = vi.fn().mockResolvedValue({ Swarm: { LocalNodeState: 'active', ControlAvailable: true, NodeID: 'a'.repeat(25) } });
    docker.getNetwork = vi.fn().mockReturnValue({ inspect: async () => ({ Labels: { 'panel.owner': 'self-hosted-panel' } }) });
    docker.getService = vi.fn().mockReturnValue({ inspect: async () => { throw { statusCode: 404 }; } });
    docker.createService = vi.fn().mockResolvedValue({});
    vi.spyOn(runtime, 'pull').mockResolvedValue('traefik@sha256:digest');

    await runtime.ensureInfrastructure();
    const spec = docker.createService.mock.calls[0]![0];
    expect(spec.TaskTemplate.ContainerSpec.Args).toContain('--providers.swarm.refreshSeconds=2');

    // HTTPS migration plan still accepts HTTP ingress with refreshSeconds=2
    const baseline = {
      Labels: { 'panel.owner': 'self-hosted-panel' },
      Mode: { Replicated: { Replicas: 1 } },
      TaskTemplate: {
        Placement: { Constraints: ['node.role==manager'] },
        ContainerSpec: {
          Image: 'traefik:3',
          Args: [
            '--providers.swarm.endpoint=unix:///var/run/docker.sock',
            '--providers.swarm.exposedbydefault=false',
            '--providers.swarm.refreshSeconds=2',
            '--providers.swarm.network=panel-ingress',
            '--entrypoints.web.address=:8080',
            '--api.dashboard=false',
            '--log.level=WARN',
          ],
          Mounts: [{ Type: 'bind', Source: '/var/run/docker.sock', Target: '/var/run/docker.sock', ReadOnly: true }],
        },
      },
      EndpointSpec: { Ports: [{ Protocol: 'tcp', PublishedPort: 80, TargetPort: 8080, PublishMode: 'host' }] },
    } as import('dockerode').ServiceSpec;
    const migrated = planHttpsIngressMigration(baseline, 'a'.repeat(25), { email: 'ops@example.com', staging: true });
    expect(migrated.TaskTemplate?.ContainerSpec?.Args).toContain('--providers.swarm.refreshSeconds=2');
  });

  it('formats hourly, multi-hour, daily, weekly, and monthly cron expressions cleanly', () => {
    expect(describeBackupCron('* * * * *')).toBe('Every minute (UTC)');
    expect(describeBackupCron('0 * * * *')).toBe('Every hour on the hour (UTC)');
    expect(describeBackupCron('15 */6 * * *')).toBe('Every 6 hours at :15 (UTC)');
    expect(describeBackupCron('30 3 * * *')).toBe('Every day at 03:30 UTC');
    expect(describeBackupCron('0 4 * * 0')).toBe('Every Sunday at 04:00 UTC');
    expect(describeBackupCron('0 2 15 * *')).toBe('Monthly on day 15 at 02:00 UTC');
  });

  it('includes pathPrefix in applicationUrl and exposes deployedDomains in configurationChanges', () => {
    expect(applicationUrl({ hostname: 'app.example.com', port: 3000, https: true, pathPrefix: '/api' }, 80)).toBe('https://app.example.com/api');
    expect(applicationUrl({ hostname: 'app.example.com', port: 3000, https: false, pathPrefix: '/' }, 18080)).toBe('http://app.example.com:18080');

    const dir = mkdtempSync(join(tmpdir(), 'servus-p2-store-'));
    const store = new Store(dir);
    cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
    const admin = store.setup('admin@example.test', 'hash');
    const project = store.createProject('domains-proj');
    const { service } = store.createService(project.id, normalizeServiceInput({
      name: 'web',
      image: 'nginx:alpine',
      hostname: 'a.localhost',
      port: 80,
      domains: [
        { hostname: 'a.localhost', port: 80, primary: true },
        { hostname: 'b.localhost', port: 80 },
      ],
    }), admin.id);
    const job = store.claimNextJob('w', 60_000)!;
    store.completeAction(job.actionId, 'w', { state: 'running', deployedRevision: 1 });

    // Promote b.localhost to primary without redeploying yet
    store.updateService(service.id, {
      expectedRevision: 1,
      hostname: 'b.localhost',
      port: 80,
      domains: [
        { hostname: 'a.localhost', port: 80 },
        { hostname: 'b.localhost', port: 80, primary: true },
      ],
    }, admin.id);

    const diff = store.configurationChanges(service.id);
    expect(diff.status).toBe('available');
    expect(diff.deployedDomains?.map(d => d.hostname)).toEqual(['a.localhost', 'b.localhost']);
  });
});
