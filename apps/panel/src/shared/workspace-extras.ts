export interface ProjectEnvVariable {
  name: string;
  value?: string;
  secret: boolean;
  hasValue: boolean;
  updatedAt: string;
}

export interface ProjectEnvInput {
  name: string;
  value?: string;
  secret?: boolean;
}

export interface ProjectScript {
  id: string;
  projectId: string;
  serviceId: string | null;
  name: string;
  description: string;
  command: string;
  cronExpression: string | null;
  scheduleEnabled: boolean;
  scheduleDescription: string | null;
  lastRunAt: string | null;
  lastExitCode: number | null;
  lastOutput: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScriptExecutionResult {
  exitCode: number;
  output: string;
  truncated: boolean;
  durationMs: number;
}

export interface BuildConcurrencySettings {
  maxConcurrentBuilds: number;
  activeJobs?: number;
  updatedAt: string | null;
}

export type WorkspaceOrderScope = 'projects' | 'services';

export interface WorkspaceOrdering {
  projects: string[];
  services: Record<string, string[]>;
}
