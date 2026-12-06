export type LogLevel = 'error' | 'warn' | 'info';
export type LogWindow = '1h' | '6h' | '24h' | '7d';

export interface ArchivedLogEntry {
  id: number;
  observedAt: string;
  level: LogLevel;
  line: string;
}

export interface ServiceLogHistory {
  serviceId: string;
  window: LogWindow;
  query: string;
  level: LogLevel | 'all';
  levels?: LogLevel[];
  retentionDays: number;
  earliestAvailableAt: string | null;
  truncated: boolean;
  nextBeforeId?: number | null;
  hasMore?: boolean;
  entries: ArchivedLogEntry[];
}

export const LOG_WINDOW_MS: Record<LogWindow, number> = {
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
};

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;

export function classifyLogLevel(line: string): LogLevel {
  const plain = line.replace(ANSI_ESCAPE_RE, '');
  if (/\b(?:error|err|fatal|panic|exception|crit|critical|emerg|traceback|unhandled)\b/i.test(plain)) {
    return 'error';
  }
  if (/\b(?:warn|warning|deprecated)\b/i.test(plain)) {
    return 'warn';
  }
  return 'info';
}
