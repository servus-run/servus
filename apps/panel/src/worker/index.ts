import { resolve } from 'node:path';
import { Store } from '../server/store.js';
import { SecurityStore } from '../server/security-store.js';
import { Worker } from './runner.js';
import { SecurityScanWorker } from './security-runner.js';
import { startSupervisorControl, supervisorConfig } from '../shared/supervisor-entrypoint.js';
import { lifecycleAllowsWork } from '../shared/lifecycle-gate.js';

const controlConfig = supervisorConfig(process.env);
const dataDir = resolve(process.env.PANEL_DATA_DIR || '.data');
const store = new Store(dataDir);
const securityStore = new SecurityStore(dataDir);
const allowWork = controlConfig ? lifecycleAllowsWork : undefined;
const worker = new Worker(store, 60000, { allowWork, securityStore });
const securityWorker = new SecurityScanWorker(store, securityStore, { allowWork });
const control = startSupervisorControl(controlConfig, 'worker', async (timeout) => {
  const [deployDrain, scanDrain] = await Promise.all([
    worker.drain(timeout),
    securityWorker.drain(timeout),
  ]);
  if (deployDrain.status === 'drained' && scanDrain === 'timeout') {
    return { status: 'timeout' };
  }
  return deployDrain;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    control?.abort();
    worker.stopping = true;
    securityWorker.stopping = true;
    securityWorker.abortActive();
  });
}
console.log('Deployment and security scan worker started.');
await Promise.allSettled([worker.run(), securityWorker.run()]);
securityStore.close();
store.close();
