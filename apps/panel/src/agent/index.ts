import { existsSync, unlinkSync, chmodSync } from 'node:fs';
import { createAgent, ensureAgentDefaultIngress } from './app.js';
import { agentConfig } from './config.js';
import { AgentMaintenanceGate } from './maintenance.js';
import { DockerRuntime } from './runtime.js';
import { startSupervisorControl, supervisorConfig } from '../shared/supervisor-entrypoint.js';
import { lifecycleAllowsWork } from '../shared/lifecycle-gate.js';

const controlConfig = supervisorConfig(process.env);
const maintenance = controlConfig ? new AgentMaintenanceGate(lifecycleAllowsWork) : undefined;
const config = agentConfig();
if (existsSync(config.socketPath)) {
  const { connect } = await import('node:net');
  const live = await new Promise<boolean>(resolve => {
    const connection = connect(config.socketPath);
    connection.on('connect', () => { connection.destroy(); resolve(true); });
    connection.on('error', () => resolve(false));
  });
  if (live) throw new Error('A local agent is already listening.');
  unlinkSync(config.socketPath);
}
const runtime = new DockerRuntime(config.dockerSocket, config.ingressPort, config.ingressImage, config.dataDir);
const app = await createAgent(config, runtime, maintenance);
await app.listen({ path: config.socketPath });
chmodSync(config.socketPath, 0o600);
const control = startSupervisorControl(controlConfig, 'agent', timeout => maintenance!.drain(timeout), (timeout,id,serviceId)=>maintenance!.drainForLegacyUpload(timeout,id,serviceId));
let bootIngressTimer: ReturnType<typeof setTimeout> | undefined;
let stopping = false;
const stopBootIngress = () => {
  stopping = true;
  if (bootIngressTimer) { clearTimeout(bootIngressTimer); bootIngressTimer = undefined; }
};
const unregisterBootIngress = maintenance?.registerCloser(stopBootIngress);
{
  const delays = [500, 1500, 3000, 5000, 10000, 20000, 30000];
  let attempt = 0;
  let lastError: unknown;
  const scheduleNext = () => {
    if (!stopping && attempt < delays.length) {
      bootIngressTimer = setTimeout(() => { void run(); }, delays[attempt++]!);
      bootIngressTimer.unref();
      return;
    }
    if (!stopping && lastError) {
      const detail = lastError instanceof Error ? lastError.message : String(lastError);
      console.warn(`Default panel ingress bootstrap did not complete: ${runtime.vault.redact(detail)}`);
    }
    unregisterBootIngress?.();
  };
  const run = async () => {
    if (stopping) return;
    const release = maintenance?.admit();
    if (maintenance && !release) {
      scheduleNext();
      return;
    }
    let outcome: 'done' | 'retry' = 'retry';
    try {
      outcome = await ensureAgentDefaultIngress(app);
      lastError = undefined;
    } catch (error) {
      lastError = error;
    } finally {
      release?.();
    }
    if (outcome === 'done') { unregisterBootIngress?.(); return; }
    scheduleNext();
  };
  bootIngressTimer = setTimeout(() => { void run(); }, delays[attempt++]!);
  bootIngressTimer.unref();
}
console.log(`Local agent listening on ${config.socketPath}`);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { stopBootIngress(); unregisterBootIngress?.(); control?.abort(); await app.close(); process.exit(process.exitCode || 0); });
