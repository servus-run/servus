import type Docker from 'dockerode';
import { existsSync, readFileSync } from 'node:fs';
import { cpus as osCpus, freemem, loadavg, setPriority, totalmem } from 'node:os';
import type { BuildResourceConfig, Service } from '../shared/types.js';

export interface HostCapacity {
  cpus: number;
  memoryBytes: number;
}

export interface BuildGuardrails {
  cpuShares: number;
  cpuPeriod: number;
  cpuQuota: number;
  memoryMb: number;
  cgroupParent?: string;
}

export interface HostPressureSample {
  load1m: number;
  cpus: number;
  availableBytes: number;
  totalBytes: number;
}

const DB_KINDS = new Set(['postgres', 'mariadb', 'mysql', 'mongodb', 'redis']);
const CGROUP_PARENT_PATTERN = /^[a-zA-Z0-9._/@:-]{1,128}$/;

/** Resolve host vCPU count and physical memory from Docker info with OS fallbacks. */
export function readHostCapacity(info?: { NCPU?: number; MemTotal?: number }): HostCapacity {
  const cpus = Math.max(1, info?.NCPU && info.NCPU > 0 ? info.NCPU : osCpus().length || 1);
  const memoryBytes = Math.max(
    256 * 1024 * 1024,
    info?.MemTotal && info.MemTotal > 0 ? info.MemTotal : totalmem() || 2 * 1024 ** 3,
  );
  return { cpus, memoryBytes };
}

/** Detect the dedicated low-priority cgroup slice for Docker builds when present on Linux hosts. */
export function detectBuildCgroupParent(
  env: NodeJS.ProcessEnv = process.env,
  existsFn: (path: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const override = env.PANEL_BUILD_CGROUP_PARENT;
  if (override !== undefined) {
    const trimmed = override.trim();
    if (!trimmed || trimmed === 'none') return undefined;
    return CGROUP_PARENT_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  if (platform === 'linux' && existsFn('/sys/fs/cgroup/servus-builds.slice')) {
    return 'servus-builds.slice';
  }
  return undefined;
}

/** Reserve and bound Swarm ingress (Traefik) CPU, memory, and PIDs so routing survives host spikes. */
export function computeIngressResources(cpus: number, memoryBytes: number): Docker.ResourceRequirements {
  const safeCpus = Math.max(1, cpus);
  const limitNanoCpus = Math.min(2_000_000_000, Math.max(500_000_000, Math.round(safeCpus * 0.5 * 1e9)));
  const limitMemoryBytes = memoryBytes >= 4 * 1024 ** 3 ? 512 * 1024 * 1024 : 256 * 1024 * 1024;
  return {
    Reservations: {
      NanoCPUs: 100_000_000,
      MemoryBytes: 64 * 1024 * 1024,
    },
    Limits: {
      NanoCPUs: limitNanoCpus,
      MemoryBytes: limitMemoryBytes,
      Pids: 256,
    },
  };
}

/** Compute Swarm service CPU, memory, and PID limits, ensuring CPU is always bounded even on memory-only edits. */
export function computeServiceResourceLimits(
  service: Pick<Service, 'kind' | 'resources'>,
  hostCpus: number,
): Docker.ResourceLimits {
  const isDb = DB_KINDS.has(service.kind ?? '');
  const defaultMemoryMb = service.kind === 'mysql' || service.kind === 'mongodb' ? 512 : 256;
  const defaultNanoCpus = hostCpus <= 1 ? 750_000_000 : 1_000_000_000;
  const pids = isDb ? 512 : 256;

  const nanoCpus =
    service.resources?.cpu !== undefined ? Math.round(service.resources.cpu * 1e9) : defaultNanoCpus;
  const memoryBytes =
    service.resources?.memoryMb !== undefined
      ? service.resources.memoryMb * 1024 * 1024
      : !service.resources
        ? defaultMemoryMb * 1024 * 1024
        : undefined;

  return {
    ...(memoryBytes !== undefined ? { MemoryBytes: memoryBytes } : {}),
    NanoCPUs: nanoCpus,
    Pids: pids,
  };
}

/** Compute conservative CPU, memory, and cgroup guardrails for Docker/BuildKit image builds. */
export function computeBuildGuardrails(
  explicit?: BuildResourceConfig,
  hostCpus?: number,
  hostMemoryBytes?: number,
  cgroupParent?: string,
): BuildGuardrails {
  const capacity = readHostCapacity();
  const cpus = Math.max(1, Math.floor(hostCpus ?? capacity.cpus));
  const memBytes = Math.max(256 * 1024 * 1024, hostMemoryBytes ?? capacity.memoryBytes);
  const hostMemMb = Math.floor(memBytes / (1024 * 1024));

  const cpuShares = 256;
  const cpuPeriod = 100_000;
  const defaultCpuQuotaPercent =
    cpus <= 1
      ? 60
      : cpus === 2
        ? 100
        : Math.round((cpus - Math.max(1, Math.ceil(cpus * 0.25))) * 100);
  const cpuQuotaPercent = explicit?.cpuQuotaPercent ?? defaultCpuQuotaPercent;

  const defaultMemoryMb =
    hostMemMb <= 2560
      ? Math.min(1024, Math.max(512, Math.floor(hostMemMb * 0.5)))
      : Math.min(8192, Math.max(1024, Math.floor(hostMemMb * 0.65)));
  const memoryMb = explicit?.memoryMb ?? defaultMemoryMb;

  const resolvedCgroupParent =
    cgroupParent !== undefined ? (cgroupParent || undefined) : detectBuildCgroupParent();

  return {
    cpuShares,
    cpuPeriod,
    cpuQuota: cpuQuotaPercent * 1000,
    memoryMb,
    ...(resolvedCgroupParent ? { cgroupParent: resolvedCgroupParent } : {}),
  };
}

/** Format `docker buildx build` CLI flags for the computed build guardrails. */
export function buildxResourceArgs(guardrails: BuildGuardrails): string[] {
  const args = [
    '--cpu-shares',
    String(guardrails.cpuShares),
    '--cpu-period',
    String(guardrails.cpuPeriod),
    '--cpu-quota',
    String(guardrails.cpuQuota),
    '--memory',
    `${guardrails.memoryMb}m`,
  ];
  if (guardrails.cgroupParent) {
    args.push('--cgroup-parent', guardrails.cgroupParent);
  }
  return args;
}

/** Bound Trivy Go runtime parallelism and heap usage to keep CVE scans lightweight. */
export function computeScannerLimits(hostMemoryBytes?: number): {
  GOMAXPROCS: string;
  GOMEMLIMIT: string;
} {
  const memBytes = Math.max(256 * 1024 * 1024, hostMemoryBytes ?? readHostCapacity().memoryBytes);
  const hostMemMb = Math.floor(memBytes / (1024 * 1024));
  const goMemLimitMb = hostMemMb <= 2560 ? 384 : hostMemMb <= 8192 ? 512 : 1024;
  return {
    GOMAXPROCS: '1',
    GOMEMLIMIT: `${goMemLimitMb}MiB`,
  };
}

function readLinuxAvailableMemoryBytes(): number {
  let available = freemem();
  try {
    const meminfo = readFileSync('/proc/meminfo', 'utf8');
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
    if (match) available = Number(match[1]) * 1024;
  } catch {
    // Fall back to os.freemem() when /proc/meminfo is unavailable.
  }
  return available;
}

/** Detect sustained host CPU load or memory scarcity to throttle background worker pressure. */
export function isHostUnderPressure(sample?: HostPressureSample): boolean {
  if (!sample) {
    if (process.platform !== 'linux' || process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
      return false;
    }
    sample = {
      load1m: loadavg()[0] ?? 0,
      cpus: Math.max(1, osCpus().length || 1),
      availableBytes: readLinuxAvailableMemoryBytes(),
      totalBytes: totalmem(),
    };
  }
  const normalizedLoad = sample.load1m / Math.max(1, sample.cpus);
  if (normalizedLoad >= 1.5) return true;
  if (sample.availableBytes < 160 * 1024 * 1024) return true;
  if (sample.totalBytes > 0 && sample.availableBytes / sample.totalBytes < 0.1) return true;
  return false;
}

/** Best-effort niceness lowering so child builds and clones yield CPU to the control plane and apps. */
export function lowerChildPriority(pid?: number): void {
  if (pid && process.platform !== 'win32') {
    try {
      setPriority(pid, 15);
    } catch {
      // Ignore permission or already-exited errors on child processes.
    }
  }
}
