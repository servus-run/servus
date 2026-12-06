export type ServiceState = 'pending' | 'running' | 'stopped' | 'deploying' | 'failed' | 'unknown';
export type ActionType = 'deploy' | 'start' | 'stop' | 'restart' | 'destroy';
export type ActionStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export type LayoutViewMode = 'grid' | 'list';
export interface UserPreferences {
  dashboardView?: LayoutViewMode;
  projectServicesView?: LayoutViewMode;
}
export interface User { id: string; email: string; role: 'admin' | 'member'; createdAt: string; preferences?: UserPreferences }
export interface SessionResponse { user: User; csrfToken: string }
export interface Project { id: string; name: string; description: string; createdAt: string; serviceCount: number; canWrite?: boolean }
export type ServiceKind = 'app' | 'postgres' | 'redis' | 'mariadb' | 'mysql' | 'mongodb';
export interface GitCredential { username: string; token?: string; secretRef?: string }
export type {RegistryCredential,GitSshCredential} from './source-credentials.js';
export interface DeploymentOptions { forceRebuild?: boolean; commitSha?: string }
export interface BuildResourceConfig { cpuQuotaPercent?: number; memoryMb?: number; timeoutSeconds?: number }
export type SourceBuilder = 'dockerfile' | 'auto' | 'railpack' | 'nixpacks' | 'buildpacks';
export type SourceConfig =
  | { type: 'image' }
  | { type: 'git'; repository: string; branch: string; context: string; dockerfile: string; builder?: SourceBuilder; envFile?: string; buildResources?: BuildResourceConfig; credential?: GitCredential; sharedGithub?: boolean; githubCommitStatus?: boolean; ssh?: import('./source-credentials.js').GitSshCredential }
  | { type: 'dockerfile'; dockerfileContent: string; envFile?: string; buildResources?: BuildResourceConfig }
  | { type: 'upload'; uploadId: string; filename?: string; sha256?: string; context?: string; dockerfile?: string; builder?: SourceBuilder; envFile?: string; buildResources?: BuildResourceConfig };
export interface EnvironmentVariable { name: string; value?: string; secret?: boolean; secretRef?: string }
export interface DomainBasicAuth { users: string[] }
export interface DomainDigestAuth { users: string[]; realm?: string }
export interface DomainTrustedProxies { depth?: number; excludedIps?: string[] }
export interface DomainRateLimit { average: number; burst: number }
export interface ServiceRedirectRule {
  id: string;
  enabled: boolean;
  regex: string;
  replacement: string;
  permanent: boolean;
}
export interface DomainConfig {
  hostname: string;
  port: number;
  primary?: boolean;
  https?: boolean;
  redirectHttps?: boolean;
  pathPrefix?: string;
  stripPrefix?: boolean;
  targetProtocol?: 'http' | 'https';
  targetPath?: string;
  ipAllowList?: string[];
  trustedProxies?: DomainTrustedProxies;
  basicAuth?: DomainBasicAuth;
  digestAuth?: DomainDigestAuth;
  redirectTarget?: string;
  redirectPermanent?: boolean;
  customHeaders?: Record<string, string>;
  rateLimit?: DomainRateLimit;
  compress?: boolean;
  maxBodyMb?: number;
  certResolver?: string;
  wildcard?: boolean;
}
export interface MountConfig { type: 'volume' | 'file' | 'bind'; name: string; target: string; readOnly?: boolean; content?: string; source?: string }
export interface ResourceConfig { cpu?: number; memoryMb?: number }
export type RestartPolicy = 'always' | 'on-failure' | 'none';
export interface ServicePortConfig { publishedPort: number; targetPort: number; protocol?: 'tcp' | 'udp' }
export interface ServiceHealthcheckConfig { command: string[]; intervalSeconds?: number; timeoutSeconds?: number; retries?: number; startPeriodSeconds?: number }
export interface DeploymentStrategyConfig { order?: 'start-first' | 'stop-first'; parallelism?: number; failureAction?: 'rollback' | 'pause' | 'continue'; monitorSeconds?: number }
export interface DatabaseConfig { database: string; user: string; password?: string; passwordSecretRef?: string }
export interface ServiceConfiguration {
  kind?: ServiceKind; source?: SourceConfig; environment?: EnvironmentVariable[];
  domains?: DomainConfig[]; redirects?: ServiceRedirectRule[]; mounts?: MountConfig[]; resources?: ResourceConfig; database?: DatabaseConfig;
  databaseAccess?: import('./database-access.js').DatabaseAccess;
  registry?:import('./source-credentials.js').RegistryCredential|null;
  command?: string[];
  entrypoint?: string[];
  user?: string;
  workingDir?: string;
  readOnly?: boolean;
  ports?: ServicePortConfig[];
  endpointMode?: 'vip' | 'dnsrr';
  healthcheck?: ServiceHealthcheckConfig;
  deploymentStrategy?: DeploymentStrategyConfig;
  restartPolicy?: RestartPolicy;
  notes?: string;
}
export interface Service extends ServiceConfiguration {
  id: string; projectId: string; name: string; image: string; port: number; hostname: string;
  replicas: number; revision: number; deployedRevision: number | null; state: ServiceState;
  createdAt: string; updatedAt: string; lastError: string | null;
  deletedAt?: string | null;
  sourceCommit?: string | null; imageDigest?: string | null;
  rollbackImage?: string; rollbackCommit?: string;
  deploymentOptions?: DeploymentOptions;
}
export interface Action {
  id: string; projectId: string; serviceId: string; type: ActionType; status: ActionStatus;
  phase: string; error: string | null; createdAt: string; updatedAt: string; finishedAt: string | null;
  serviceName?: string; serviceImage?: string; serviceKind?: ServiceKind; serviceDeleted?: boolean;
  projectName?: string;
}
export interface ActionPageCounts {
  all: number;
  active: number;
  failed: number;
  succeeded: number;
  cancelled: number;
}
export interface ActionPageResponse {
  items: Action[];
  nextCursor: string | null;
  total: number;
  counts: ActionPageCounts;
  projects: Array<{ id: string; name: string }>;
}
export interface ActionEvent {
  id: string; actionId: string; sequence: number; level: 'info' | 'warn' | 'error'; message: string; createdAt: string;
}
export interface RuntimeStatus {
  online: boolean; engineVersion?: string; cpus?: number; memoryBytes?: number; swarmState?: string;
  ingressPort?: number; httpsConfigured?: boolean; httpsAccess?: 'direct'|'external'; ingressRecoveryRequired?: boolean; ingressBusy?: boolean; error?: string;
}
export interface ActionDetail { action: Action; events: ActionEvent[] }
export interface ApiError { error: { code: string; message: string } }
export interface ServiceInput extends ServiceConfiguration { name: string; image: string; port: number; hostname: string; replicas?: number }
export interface ServicePatch extends Omit<ServiceConfiguration, 'resources'> { expectedRevision: number; image?: string; port?: number; hostname?: string; replicas?: number; resources?: ResourceConfig | null }
export interface ContainerInfo { id: string; name: string; state: string }
export interface ServiceMetrics { cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; networkRxBytes: number; networkTxBytes: number; containers: number; sampledAt?: string; generation?: string | null }
export type { HostMetrics, MetricsWindow, ServiceMetricPoint, ServiceMetricsHistory } from './metrics.js';
export type { ArchivedLogEntry, LogLevel, LogWindow, ServiceLogHistory } from './logs.js';
export type {
  AgentSecurityDbRefreshResult,
  AgentSecurityScanFinding,
  AgentSecurityScanResult,
  SecurityActiveScan,
  SecurityFailedScan,
  SecurityFinding,
  SecurityFindingsPageResponse,
  SecurityOverviewFilter,
  SecurityOverviewItem,
  SecurityOverviewResponse,
  SecurityScanStatus,
  SecurityScanSummary,
  SecuritySettings,
  ServiceSecurityResponse,
  VulnerabilitySeverity,
} from './security.js';
export interface ServiceLogs { lines: string[] }
export interface ConnectionInfo {
  host: string; port: number; database: string; user: string; password?: string;
  legacyHost?: string; deployedRevision?: number; runtimeVerified?: boolean;
  externalAccess?: { saved: import('./database-access.js').DatabaseAccess; deployed: import('./database-access.js').DatabaseAccess; pendingChanges: boolean; host: string | null };
}
export interface ClaimedJob {
  id: string; actionId: string; serviceId: string; type: ActionType; snapshot: Service;
  attempts: number; recovered: boolean; workerId: string; leaseUntil: string;
}
