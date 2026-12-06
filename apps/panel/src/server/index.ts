import { resolve } from 'node:path';
import { createApp } from './app.js';
import { runtimeStatus } from '../agent/client.js';
import { loadTrustedProxySecret } from './proxy-address.js';
import { MaintenanceGate } from './maintenance.js';
import { startSupervisorControl, supervisorConfig } from '../shared/supervisor-entrypoint.js';
import { lifecycleAllowsWork } from '../shared/lifecycle-gate.js';
import { hostDomainOptions } from './host-domain-config.js';
import { resolveTemplatesCatalogUrl } from './templates-catalog.js';
import { peerPublicKeysSchema } from '../shared/licensing.js';

const DEFAULT_PUBLIC_TEMPLATES_CATALOG_URL = 'https://blueprints.servus.run/catalog.json';
const controlConfig = supervisorConfig(process.env);
const maintenance = controlConfig ? new MaintenanceGate(lifecycleAllowsWork) : undefined;
const dataDir = resolve(process.env.PANEL_DATA_DIR ?? '.data');
const hostDomains = hostDomainOptions(process.env, Boolean(controlConfig));
const allowLocalTemplatesHttp = process.env.NODE_ENV !== 'production';
const rawTemplatesCatalog = process.env.PANEL_TEMPLATES_CATALOG_URL?.trim() || process.env.PANEL_TEMPLATES_API_URL?.trim();
const templatesCatalogUrl =
  rawTemplatesCatalog && ['off', 'disabled', 'none'].includes(rawTemplatesCatalog.toLowerCase())
    ? undefined
    : rawTemplatesCatalog || DEFAULT_PUBLIC_TEMPLATES_CATALOG_URL;

const requireServusAccount =
  process.env.PANEL_SERVUS_ACCOUNT_REQUIRED === 'true' ||
  (process.env.NODE_ENV === 'production' && process.env.PANEL_SERVUS_ACCOUNT_REQUIRED !== 'false');
const servusApiOrigin =
  process.env.PANEL_SERVUS_API_URL?.trim() ||
  process.env.PANEL_HOST_DOMAINS_API_URL?.trim() ||
  hostDomains?.apiOrigin ||
  'https://api.servus.run';
const servusAppOrigin = process.env.PANEL_SERVUS_APP_URL?.trim() || 'https://app.servus.run';
const pinnedApiPublicKeys = process.env.PANEL_SERVUS_API_PQ_PUBLIC_KEYS?.trim()
  ? peerPublicKeysSchema.parse(JSON.parse(process.env.PANEL_SERVUS_API_PQ_PUBLIC_KEYS.trim()))
  : undefined;

const app = await createApp({
  dataDir,
  webDir: resolve(process.env.PANEL_WEB_DIR || resolve(import.meta.dirname, '../../dist/web')),
  runtimeStatus,
  logger: true,
  allowedOrigins: process.env.PANEL_ALLOWED_ORIGINS?.split(',').map((value) => value.trim()).filter(Boolean),
  allowDefaultPortIpOrigins: process.env.PANEL_INGRESS_PORT === '80',
  secureCookies: process.env.PANEL_SECURE_COOKIES === 'true',
  trustedProxySecret: loadTrustedProxySecret(process.env),
  maintenance,
  updaterSocketPath: process.env.PANEL_UPDATER_SOCKET,
  updaterApplyEnabled: process.env.PANEL_UPDATER_APPLY_ENABLED === 'true',
  installationBackupApprovalSecretPath: controlConfig?.secretPath,
  hostDomains,
  servusAccount: requireServusAccount
    ? {
        apiOrigin: servusApiOrigin,
        appOrigin: servusAppOrigin,
        ...(pinnedApiPublicKeys ? { pinnedApiPublicKeys } : {}),
        ...(process.env.NODE_ENV !== 'production' ? { allowHttpApi: true } : {}),
      }
    : undefined,
  templatesCatalog: templatesCatalogUrl
    ? {
        dataDir,
        catalogUrl: resolveTemplatesCatalogUrl(templatesCatalogUrl, allowLocalTemplatesHttp),
        allowLocalHttp: allowLocalTemplatesHttp,
      }
    : undefined,
});

await app.listen({ host: process.env.PANEL_HOST ?? '127.0.0.1', port: Number(process.env.PANEL_PORT ?? 4180) });
const control = startSupervisorControl(controlConfig, 'api', async (timeout) => {
  const result = await maintenance!.drain(timeout);
  if (result.status === 'uncertain') app.log.warn({ sources: maintenance!.uncertaintySources() }, 'API drain is uncertain');
  return result;
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    control?.abort();
    void app.close().then(() => process.exit(process.exitCode || 0));
  });
}
