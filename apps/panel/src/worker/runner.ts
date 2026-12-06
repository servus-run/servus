import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store.js';
import type { SecurityStore } from '../server/security-store.js';
import { AlertsManager } from '../server/alerts.js';
import { reportGithubCommitStatus, type GithubCommitStatusState } from '../server/github-repositories.js';
import { readBuildConcurrency } from '../server/workspace-extras.js';
import { AgentRequestError, agentRequest, applyService, type ApplyResult } from '../agent/client.js';
import { isHostUnderPressure } from '../agent/host-resources.js';
import type { ActionType, Service, ServiceState } from '../shared/types.js';

export interface WorkerOptions {
  allowWork?: () => boolean;
  isHostPressured?: () => boolean;
  apply?: (operationId: string, service: Service, type: ActionType) => Promise<ApplyResult>;
  readState?: (serviceId: string) => Promise<{state:ServiceState;deployedRevision?:number}>;
  wait?: (milliseconds: number) => Promise<void>;
  retryDelayMs?: number;
  maxConcurrency?: () => number;
  securityStore?: SecurityStore;
  onDeployFailed?: (event: { projectId: string; serviceId: string; serviceName: string; actionId: string; error: string }) => Promise<void> | void;
  reportCommitStatus?: (input: { service: Service; commitSha: string | null | undefined; state: GithubCommitStatusState; description: string; targetUrl?: string }) => Promise<boolean> | void;
}
export type WorkerDrainResult = {status:'drained'|'uncertain'|'timeout'|'stopped'};
function freezeSnapshot<T extends object>(value:T):T {
  for(const child of Object.values(value))if(child&&typeof child==='object')freezeSnapshot(child);
  return Object.freeze(value);
}

export class Worker {
  readonly id = randomUUID();
  stopping = false;
  private readonly apply;
  private readonly readState;
  private readonly wait;
  private readonly retryDelayMs;
  private readonly allowWork;
  private readonly isHostPressured;
  private readonly maxConcurrency;
  private readonly securityStore?: SecurityStore;
  private readonly onDeployFailed;
  private readonly reportCommitStatus;
  private draining = false;
  private readonly activeJobs = new Set<Promise<boolean>>();
  private readonly uncertainActions = new Set<string>();
  private claimUncertain = false;
  constructor(readonly store: Store, readonly leaseMs = 60000, options: WorkerOptions = {}) {
    this.apply = options.apply ?? applyService;
    this.readState = options.readState ?? ((serviceId: string) => agentRequest<{state:ServiceState;deployedRevision?:number}>(`/services/${serviceId}/state`));
    this.wait = options.wait ?? delay;
    this.retryDelayMs = options.retryDelayMs ?? 1000;
    this.allowWork = options.allowWork ?? (() => true);
    this.isHostPressured = options.isHostPressured ?? (() => isHostUnderPressure());
    this.maxConcurrency = options.maxConcurrency ?? (() => readBuildConcurrency(store.dataDir));
    this.securityStore = options.securityStore;
    this.onDeployFailed = options.onDeployFailed ?? (async (event) => {
      const alerts = new AlertsManager({ store, startEvaluator: false });
      try {
        await alerts.notifyDeployFailure({ kind: 'app', ...event });
      } finally {
        await alerts.close().catch(() => {});
      }
    });
    this.reportCommitStatus = options.reportCommitStatus ?? ((input) => reportGithubCommitStatus({ store, ...input }));
  }

  private concurrencyLimit(): number {
    if (this.isHostPressured()) return 1;
    const raw = this.maxConcurrency();
    return Number.isInteger(raw) ? Math.min(8, Math.max(1, raw)) : 1;
  }

  once(): Promise<boolean> {
    if(this.activeJobs.size >= this.concurrencyLimit()) {
      return this.activeJobs.values().next().value ?? Promise.resolve(false);
    }
    if(this.stopping || this.draining) return Promise.resolve(false);
    const active = Promise.resolve().then(() => this.processOne());
    this.activeJobs.add(active);
    void active.then(() => { this.activeJobs.delete(active); }, () => { this.activeJobs.delete(active); });
    return active;
  }

  // This reports only this worker's drain; callers must also verify durable jobs and other writers.
  async drain(timeoutMs: number): Promise<WorkerDrainResult> {
    if(!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)throw new Error('Invalid drain timeout');
    this.draining = true;
    const running = [...this.activeJobs];
    if(running.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'timeout'>(resolve => {timer=setTimeout(()=>resolve('timeout'),timeoutMs);});
      const result = await Promise.race([Promise.allSettled(running).then(()=> 'finished' as const),timeout]);
      if(timer)clearTimeout(timer);
      if(result==='timeout')return {status:'timeout'};
    }
    if(this.claimUncertain || this.uncertainActions.size)return {status:'uncertain'};
    if(this.stopping)return {status:'stopped'};
    return {status:'drained'};
  }

  private async processOne(): Promise<boolean> {
    if(this.stopping || this.draining || !this.allowWork()) return false;
    let job: ReturnType<Store['claimNextJob']>;
    try { job = this.store.claimNextJob(this.id,this.leaseMs); }
    catch(error) { this.claimUncertain=true; throw error; }
    if(!job) return false;
    return this.executeClaimed(job);
  }

  private async executeClaimed(job: NonNullable<ReturnType<Store['claimNextJob']>>): Promise<boolean> {
    this.uncertainActions.add(job.actionId);
    const snapshot = freezeSnapshot(job.snapshot);
    let ownsLease = true;
    const renew = () => {
      if(!ownsLease) return false;
      try { ownsLease = this.store.renewJob(job.id,this.id,this.leaseMs); }
      catch { ownsLease = false; }
      return ownsLease;
    };
    const heartbeat = setInterval(renew,Math.max(10,this.leaseMs/4));
    const event = (level: 'info' | 'warn' | 'error', message: string) => this.store.appendOwnedEvent(job.actionId,this.id,level,message);
    try {
      if(!renew()) return true;
      event(job.recovered ? 'warn' : 'info',job.recovered ? 'Recovered an interrupted action. The agent will reconcile its durable operation journal.' : 'Worker claimed the durable deployment job.');
      if(!this.store.setActionPhase(job.actionId,this.id,'applying')) return true;
      event('info',`Applying ${job.type} for ${snapshot.image}; the configuration snapshot is revision ${snapshot.revision}.`);
      const panelHost = this.store.vault.hostConnection()?.hostname;
      const statusTargetUrl = panelHost ? `https://${panelHost}/services/${snapshot.id}?tab=deployments&action=${job.actionId}` : undefined;
      const pendingCommitSha = snapshot.deploymentOptions?.commitSha;
      if (job.type === 'deploy' && pendingCommitSha) {
        void Promise.resolve(this.reportCommitStatus({
          service: snapshot,
          commitSha: pendingCommitSha,
          state: 'pending',
          description: `Deploying revision ${snapshot.revision}`,
          targetUrl: statusTargetUrl,
        })).catch(() => {});
      }
      let uncertainAttempts = 0;
      while(!this.stopping && renew()) {
        try {
          const result = await this.apply(job.actionId,snapshot,job.type);
          if(!renew()) return true;
          if(!this.store.setActionPhase(job.actionId,this.id,'checking')) return true;
          for(const line of result.messages) if(!event('info',line)) return true;
          if(this.store.completeAction(job.actionId,this.id,{...result,lastError:null})) {
            this.uncertainActions.delete(job.actionId);
            if (job.type === 'deploy') {
              const finalCommitSha = result.sourceCommit ?? pendingCommitSha;
              if (finalCommitSha) {
                void Promise.resolve(this.reportCommitStatus({
                  service: snapshot,
                  commitSha: finalCommitSha,
                  state: 'success',
                  description: `Deployed revision ${result.deployedRevision ?? snapshot.revision}`,
                  targetUrl: statusTargetUrl,
                })).catch(() => {});
              }
            }
            if (job.type === 'deploy' && this.securityStore?.isAutoScanAfterDeployEnabled()) {
              try {
                const updatedService = this.store.getService(job.serviceId);
                if (updatedService && !updatedService.deletedAt) {
                  this.securityStore.enqueueScan(updatedService, null, { reuseCache: false });
                }
              } catch { /* Never fail or delay a completed deployment because of security scan scheduling. */ }
            }
          }
          return true;
        } catch(error) {
          if(!renew()) return true;
          if(error instanceof AgentRequestError && error.certainty === 'definitive') {
            const accepted = error.code === 'BUILD_CANCELLED'
              ? this.store.cancelRunningAction(job.actionId,this.id,error.message)
              : this.store.failAction(job.actionId,this.id,error.message);
            if(accepted) {
              this.uncertainActions.delete(job.actionId);
              if (job.type === 'deploy' && error.code !== 'BUILD_CANCELLED') {
                if (pendingCommitSha) {
                  void Promise.resolve(this.reportCommitStatus({
                    service: snapshot,
                    commitSha: pendingCommitSha,
                    state: 'failure',
                    description: `Deployment failed: ${error.message}`.slice(0, 140),
                    targetUrl: statusTargetUrl,
                  })).catch(() => {});
                }
                try {
                  await this.onDeployFailed({
                    projectId: snapshot.projectId,
                    serviceId: snapshot.id,
                    serviceName: snapshot.name,
                    actionId: job.actionId,
                    error: error.message,
                  });
                } catch { /* Never let notification errors disrupt worker failure handling. */ }
              }
              try {
                const observed = await this.readState(job.serviceId);
                this.store.updateServiceRuntime(job.serviceId,{...observed,lastError:error.code === 'BUILD_CANCELLED' ? null : error.message},job.actionId);
              } catch { /* Preserve the recorded terminal failure if runtime observation is unavailable. */ }
            }
            return true;
          }
          if(!this.store.setActionPhase(job.actionId,this.id,'reconciling')) return true;
          uncertainAttempts += 1;
          if(uncertainAttempts === 1 || uncertainAttempts % 30 === 0) {
            const detail = error instanceof AgentRequestError ? error.message : 'An agent outcome could not be confirmed.';
            if(!event('warn',`${detail} Retaining the service lock and retrying the same operation identity.`)) return true;
          }
          if(this.stopping) return true;
          await this.wait(this.retryDelayMs);
        }
      }
      return true;
    } finally {
      clearInterval(heartbeat);
      // An uncertain operation keeps its running job. Another worker reconciles it after lease expiry.
    }
  }

  async run() {
    while(!this.stopping) {
      try {
        const limit = this.concurrencyLimit();
        if (limit <= 1) {
          if (!await this.once()) await delay(500);
          continue;
        }
        while (!this.stopping && !this.draining && this.activeJobs.size < limit) {
          if (!this.allowWork()) break;
          let job: ReturnType<Store['claimNextJob']>;
          try { job = this.store.claimNextJob(this.id, this.leaseMs); }
          catch (error) { this.claimUncertain = true; throw error; }
          if (!job) break;
          const slot = Promise.resolve().then(() => this.executeClaimed(job));
          this.activeJobs.add(slot);
          void slot.then(() => { this.activeJobs.delete(slot); }, () => { this.activeJobs.delete(slot); });
        }
        if (this.activeJobs.size >= limit) {
          await Promise.race([...this.activeJobs]);
        } else if (this.activeJobs.size > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const poll = new Promise<void>(resolve => { timer = setTimeout(resolve, 500); timer.unref?.(); });
          await Promise.race([...this.activeJobs, poll]);
          if (timer) clearTimeout(timer);
        } else {
          await delay(500);
        }
      }
      catch(error) { console.error(error instanceof Error ? error.message : 'Worker loop failed'); await delay(1000); }
    }
  }
}
