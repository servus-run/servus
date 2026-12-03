export interface DockerImageSummary {
  id: string;
  tags: string[];
  sizeBytes: number;
  inUse: boolean;
  createdAt: string;
}

export interface DockerDiskUsage {
  sampledAt: string;
  images: {
    count: number;
    totalSizeBytes: number;
    reclaimableBytes: number;
    items: DockerImageSummary[];
  };
  containers: {
    count: number;
    runningCount: number;
    stoppedCount: number;
    totalSizeBytes: number;
    reclaimableBytes: number;
  };
  volumes: {
    count: number;
    activeCount: number;
    totalSizeBytes: number;
  };
  buildCache: {
    count: number;
    totalSizeBytes: number;
    reclaimableBytes: number;
  };
  totalBytes: number;
  totalReclaimableBytes: number;
}

export interface DockerPruneRequest {
  danglingImages?: boolean;
  unusedImages?: boolean;
  buildCache?: boolean;
  stoppedContainers?: boolean;
}

export interface DockerPruneResult {
  imagesDeleted: number;
  containersDeleted: number;
  buildCacheReclaimedBytes: number;
  totalReclaimedBytes: number;
  completedAt: string;
}

export interface HostAuditEvent {
  id: string;
  operation: string;
  resourceId: string;
  actorId: string;
  actorEmail: string | null;
  createdAt: string;
}

export interface SourceUploadRecord {
  id: string;
  projectId: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export type DockerEventSeverity = 'info' | 'success' | 'warning' | 'error';

export interface DockerRuntimeEvent {
  id: string;
  time: string;
  timeMs: number;
  type: string;
  action: string;
  actionName: string;
  actionDetail?: string;
  severity: DockerEventSeverity;
  actorId: string;
  actorName?: string;
  projectId?: string;
  projectName?: string;
  serviceId?: string;
  serviceName?: string;
  serviceKind?: string;
  workloadId?: string;
  workloadKind?: 'service' | 'compose';
  attributes: Record<string, string>;
}

export interface AgentStorageVolume {
  name: string;
  mountpoint: string;
  sizeBytes: number;
  refCount: number;
  serviceId?: string;
  workloadId?: string;
  projectId?: string;
  mountTarget?: string;
}

export interface AgentStorageContainer {
  id: string;
  name: string;
  state: string;
  sizeRwBytes: number;
  serviceId?: string;
  workloadId?: string;
  projectId?: string;
  volumeNames: string[];
  bindMounts: Array<{ source: string; destination: string; sizeBytes?: number }>;
}

export interface AgentHostStorageResponse {
  usage: DockerDiskUsage;
  volumes: AgentStorageVolume[];
  containers: AgentStorageContainer[];
}

export interface MonitorStoragePath {
  kind: 'volume' | 'bind' | 'container';
  path: string;
  target?: string;
  volumeName?: string;
  sizeBytes: number;
}

export interface MonitorServiceStorageItem {
  id: string;
  kind: 'service' | 'compose' | 'unmanaged';
  serviceKind: string;
  image?: string;
  projectId: string | null;
  projectName: string;
  serviceName: string;
  state: string;
  totalBytes: number;
  volumesBytes: number;
  containersBytes: number;
  bindBytes: number;
  volumeCount: number;
  containerCount: number;
  primaryPath: string;
  paths: MonitorStoragePath[];
}

export interface MonitorStorageResponse {
  sampledAt: string;
  usage: DockerDiskUsage;
  services: MonitorServiceStorageItem[];
  attributedBytes: number;
  unattributedBytes: number;
}
