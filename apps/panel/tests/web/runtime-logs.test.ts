import { describe, expect, it } from 'vitest';
import {
  buildSearchMatcher,
  detectLogLevel,
  detectLogStream,
  parseLogLine,
  stripAnsi,
} from '../../src/web/RuntimeLogsViewer.js';

describe('RuntimeLogsViewer helpers', () => {
  it('strips ANSI CSI escape codes cleanly', () => {
    expect(stripAnsi('\u001b[32mINFO\u001b[0m server started')).toBe('INFO server started');
    expect(stripAnsi('\u001b[1;31mERROR\u001b[0m failed')).toBe('ERROR failed');
  });

  it('parses ISO timestamps, levels, and stream categories', () => {
    const httpOk = parseLogLine('2026-12-02T21:35:23.891Z [http] GET /health 200 1.4ms', 1);
    expect(httpOk.timestamp).toBe('2026-12-02T21:35:23.891Z');
    expect(httpOk.timeShort).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(httpOk.stream).toBe('http');
    expect(httpOk.level).toBe('info');
    expect(httpOk.message).toBe('[http] GET /health 200 1.4ms');

    const http500 = parseLogLine('2026-12-02T21:35:24.000Z [http] POST /checkout 502 42ms', 2);
    expect(http500.stream).toBe('http');
    expect(http500.level).toBe('error');

    const http404 = parseLogLine('2026-12-02T21:35:24.100Z [http] GET /missing 404 2ms', 3);
    expect(http404.stream).toBe('http');
    expect(http404.level).toBe('warn');

    const buildLine = parseLogLine('#3 [stage-1 2/4] RUN npm ci --omit=dev', 4);
    expect(buildLine.stream).toBe('build');
    expect(buildLine.level).toBe('info');

    expect(detectLogLevel('{"level":"debug","msg":"cache hit"}')).toBe('debug');
    expect(detectLogStream('stderr: database connection refused')).toBe('stderr');
    expect(detectLogLevel('Unhandled exception in worker')).toBe('error');
  });

  it('supports plain, case-sensitive, regex, and invalid regex search matching', () => {
    const e1 = parseLogLine('2026-12-02T21:35:23.891Z [http] GET /Health 200 1.4ms', 1);
    const e2 = parseLogLine('2026-12-02T21:35:24.000Z [info] Worker ready', 2);

    const insensitive = buildSearchMatcher('health', false, false);
    expect(insensitive.error).toBeNull();
    expect(insensitive.test(e1)).toBe(true);
    expect(insensitive.test(e2)).toBe(false);

    const sensitive = buildSearchMatcher('health', false, true);
    expect(sensitive.test(e1)).toBe(false);
    expect(buildSearchMatcher('Health', false, true).test(e1)).toBe(true);

    const regex = buildSearchMatcher('GET\\s+/Health\\s+2\\d\\d', true, true);
    expect(regex.error).toBeNull();
    expect(regex.test(e1)).toBe(true);
    expect(regex.test(e2)).toBe(false);

    const invalid = buildSearchMatcher('[unclosed', true, false);
    expect(invalid.active).toBe(true);
    expect(invalid.error).toBeTruthy();
  });
});
