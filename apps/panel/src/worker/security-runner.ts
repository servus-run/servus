import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentRequestError, agentRequest, type AgentRequestOptions } from '../agent/client.js';
import type { Store } from '../server/store.js';
import type { ClaimedSecurityScan, SecurityStore } from '../server/security-store.js';
import type { AgentSecurityDbRefreshResult, AgentSecurityScanResult } from '../shared/security.js';
import { isHostUnderPressure } from '../agent/host-resources.js';

const DB_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const OFFLINE_BACKOFF_MS = 5 * 60 * 1000;
const DIGEST_REUSE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const SCAN_REQUEST_TIMEOUT_MS = 210_000;
const SCAN_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export interface SecurityScanWorkerOptions {
  allowWork?: () => boolean;
  isHostPressured?: () => boolean;
  concurrency?: number;
  leaseMs?: number;
  pollMs?: number;
  refreshDb?: (signal?: AbortSignal) => Promise<AgentSecurityDbRefreshResult>;
  scanImage?: (
    input: {
      serviceId: string;
      image: string;
      imageDigest?: string | null;
      skipDbUpdate: boolean;
    },
    signal?: AbortSignal,
  ) => Promise<AgentSecurityScanResult>;
  wait?: (milliseconds: number) => Promise<void>;
  agentConnection?: AgentRequestOptions;
}

export class SecurityScanWorker {
  readonly id = randomUUID();
  stopping = false;
  private draining = false;
  private readonly concurrency: number;
  private readonly leaseMs: number;
  private readonly pollMs: number;
  private readonly allowWork: () => boolean;
  private readonly isHostPressured: () => boolean;
  private readonly refreshDbFn: (signal?: AbortSignal) => Promise<AgentSecurityDbRefreshResult>;
  private readonly scanImageFn: (
    input: {
      serviceId: string;
      image: string;
      imageDigest?: string | null;
      skipDbUpdate: boolean;
    },
    signal?: AbortSignal,
  ) => Promise<AgentSecurityScanResult>;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private readonly activeScans = new Set<Promise<boolean>>();
  private readonly activeControllers = new Set<AbortController>();
  private refreshPromise: Promise<void> | null = null;
  private offlineBackoffUntil = 0;

  constructor(
    readonly store: Store,
    readonly securityStore: SecurityStore,
    options: SecurityScanWorkerOptions = {},
  ) {
    const envConcurrency = Number(process.env.PANEL_SECURITY_SCAN_CONCURRENCY || 1);
    const desired = options.concurrency ?? (Number.isInteger(envConcurrency) ? envConcurrency : 1);
    this.concurrency = Math.min(2, Math.max(1, desired));
    this.leaseMs = options.leaseMs ?? 240_000;
    this.pollMs = options.pollMs ?? 800;
    this.allowWork = options.allowWork ?? (() => true);
    this.isHostPressured = options.isHostPressured ?? (() => isHostUnderPressure());
    this.wait = options.wait ?? delay;
    this.refreshDbFn = options.refreshDb ?? ((signal) =>
      agentRequest<AgentSecurityDbRefreshResult>('/security/refresh-db', {}, {
        ...options.agentConnection,
        timeoutMs: SCAN_REQUEST_TIMEOUT_MS,
        signal,
      }));
    this.scanImageFn = options.scanImage ?? ((input, signal) =>
      agentRequest<AgentSecurityScanResult>('/security/scan-image', input, {
        ...options.agentConnection,
        timeoutMs: SCAN_REQUEST_TIMEOUT_MS,
        maxResponseBytes: SCAN_MAX_RESPONSE_BYTES,
        signal,
      }));
  }

  abortActive() {
    for (const controller of this.activeControllers) {
      if (!controller.signal.aborted) controller.abort();
    }
  }

  private async ensureFreshDb(signal?: AbortSignal): Promise<void> {
    if (this.refreshPromise) return this.refreshPromise;
    if (Date.now() < this.offlineBackoffUntil) return;
    const settings = this.securityStore.getSettings();
    const lastRefreshedMs = settings.dbRefreshedAt ? Date.parse(settings.dbRefreshedAt) : Number.NaN;
    if (Number.isFinite(lastRefreshedMs) && Date.now() - lastRefreshedMs < DB_REFRESH_INTERVAL_MS && settings.dbUpdatedAt) {
      return;
    }
    const task = (async () => {
      try {
        const res = await this.refreshDbFn(signal);
        this.securityStore.recordScannerMeta({
          scannerVersion: res.scannerVersion,
          dbUpdatedAt: res.dbUpdatedAt,
          ...(res.updated ? { dbRefreshedAt: new Date().toISOString() } : {}),
        });
        if (!res.updated) {
          this.offlineBackoffUntil = Date.now() + OFFLINE_BACKOFF_MS;
        } else {
          this.offlineBackoffUntil = 0;
        }
      } catch {
        this.offlineBackoffUntil = Date.now() + OFFLINE_BACKOFF_MS;
      }
    })().finally(() => {
      this.refreshPromise = null;
    });
    this.refreshPromise = task;
    return task;
  }

  async once(): Promise<boolean> {
    if (this.stopping || this.draining || !this.allowWork() || this.isHostPressured()) return false;
    if (this.activeScans.size >= this.concurrency) return false;
    const claimed = this.securityStore.claimNextScan(this.id, this.leaseMs);
    if (!claimed) return false;
    const task = this.executeClaimed(claimed);
    this.activeScans.add(task);
    void task.finally(() => { this.activeScans.delete(task); });
    return task;
  }

  private async executeClaimed(claimed: ClaimedSecurityScan): Promise<boolean> {
    const controller = new AbortController();
    this.activeControllers.add(controller);
    let ownsLease = true;
    const renew = () => {
      if (!ownsLease) return false;
      try {
        ownsLease = this.securityStore.renewScanLease(claimed.id, this.id, this.leaseMs);
      } catch {
        ownsLease = false;
      }
      return ownsLease;
    };
    const heartbeat = setInterval(renew, Math.max(1000, Math.floor(this.leaseMs / 4)));
    heartbeat.unref?.();

    const requeueIfAborted = () => {
      if (this.stopping || this.draining || controller.signal.aborted) {
        try { this.securityStore.requeueAbortedScan(claimed.id, this.id); } catch { /* ignore on shutdown */ }
        return true;
      }
      return false;
    };

    try {
      if (!renew() || requeueIfAborted()) return true;
      const service = this.store.getService(claimed.serviceId);
      if (!service || service.deletedAt) {
        this.securityStore.failScan(claimed.id, this.id, 'Service no longer exists.');
        return true;
      }

      await this.ensureFreshDb(controller.signal);
      if (requeueIfAborted() || !renew()) return true;

      const settings = this.securityStore.getSettings();
      const targetDigest = service.imageDigest ?? claimed.imageDigest;
      if (claimed.reuseCache && targetDigest && settings.dbUpdatedAt) {
        const reusable = this.securityStore.findReusableCompletedScan(
          targetDigest,
          DIGEST_REUSE_MAX_AGE_MS,
          settings.dbUpdatedAt,
        );
        if (reusable) {
          const completed = this.securityStore.completeScanFromReuse(claimed.id, this.id, reusable.id, {
            imageRef: service.image,
            scannedRunningImage: service.state === 'running',
          });
          if (completed) return true;
        }
      }

      let busyRetries = 0;
      while (!this.stopping && !this.draining && !controller.signal.aborted && renew()) {
        try {
          const result = await this.scanImageFn({
            serviceId: service.id,
            image: service.image,
            imageDigest: targetDigest ?? null,
            skipDbUpdate: true,
          }, controller.signal);
          if (requeueIfAborted() || !renew()) return true;
          this.securityStore.completeScan(claimed.id, this.id, result);
          return true;
        } catch (error) {
          if (requeueIfAborted() || !renew()) return true;
          if (error instanceof AgentRequestError && (error.code === 'ABORTED' || error.code === 'SCAN_ABORTED' || error.code === 'MAINTENANCE')) {
            try { this.securityStore.requeueAbortedScan(claimed.id, this.id); } catch { /* ignore */ }
            return true;
          }
          if (error instanceof AgentRequestError && error.code === 'SCANNER_BUSY' && busyRetries < 10) {
            busyRetries += 1;
            await this.wait(2500);
            continue;
          }
          const rawMessage = error instanceof Error ? error.message : 'Vulnerability scan failed.';
          this.securityStore.failScan(claimed.id, this.id, this.store.vault.redact(rawMessage));
          return true;
        }
      }
      requeueIfAborted();
      return true;
    } finally {
      clearInterval(heartbeat);
      this.activeControllers.delete(controller);
    }
  }

  async drain(timeoutMs: number): Promise<'drained' | 'timeout'> {
    this.draining = true;
    this.abortActive();
    const running = [...this.activeScans];
    if (!running.length) return 'drained';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const outcome = await Promise.race([
      Promise.allSettled(running).then(() => 'drained' as const),
      timeout,
    ]);
    if (timer) clearTimeout(timer);
    return outcome;
  }

  async run(): Promise<void> {
    try {
      while (!this.stopping) {
        try {
          while (!this.stopping && !this.draining && this.activeScans.size < this.concurrency) {
            if (!this.allowWork() || this.isHostPressured()) break;
            const claimed = this.securityStore.claimNextScan(this.id, this.leaseMs);
            if (!claimed) break;
            const slot = this.executeClaimed(claimed);
            this.activeScans.add(slot);
            void slot.finally(() => { this.activeScans.delete(slot); });
          }
          if (this.activeScans.size >= this.concurrency) {
            await Promise.race([...this.activeScans]);
          } else if (this.activeScans.size > 0) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const poll = new Promise<void>((resolve) => {
              timer = setTimeout(resolve, this.pollMs);
              timer.unref?.();
            });
            await Promise.race([...this.activeScans, poll]);
            if (timer) clearTimeout(timer);
          } else {
            await this.wait(this.pollMs);
          }
        } catch (error) {
          console.error(error instanceof Error ? error.message : 'Security scan worker loop failed');
          await this.wait(1500);
        }
      }
    } finally {
      this.abortActive();
      if (this.activeScans.size > 0) {
        await Promise.allSettled([...this.activeScans]);
      }
    }
  }
}
