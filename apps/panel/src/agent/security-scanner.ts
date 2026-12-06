import { execFile as nodeExecFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type Docker from 'dockerode';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SecretVault } from '../shared/secrets.js';
import { entityIdSchema } from '../shared/snowflake.js';
import {
  buildFindingAdvisoryUrl,
  normalizeSeverity,
  SEVERITY_RANK,
  type AgentSecurityDbRefreshResult,
  type AgentSecurityScanFinding,
  type AgentSecurityScanResult,
} from '../shared/security.js';
import type { AgentMaintenanceGate } from './maintenance.js';
import { listNewerImageTags } from './registry-tags.js';
import { OWNER } from './runtime.js';
import { computeScannerLimits } from './host-resources.js';

const execFileAsync = promisify(nodeExecFile);
const IMAGE_TARGET_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,511}$/;
const PINNED_DIGEST_PATTERN = /^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9][a-zA-Z0-9._/:@-]*@sha256:[a-f0-9]{64})$/;
const MAX_CONCURRENT_SCANS = 2;
const MAX_FINDINGS_PER_SCAN = 20_000;
const SCAN_TIMEOUT_MS = 180_000;
const DB_REFRESH_TIMEOUT_MS = 180_000;
const MAX_TRIVY_OUTPUT_BYTES = 64 * 1024 * 1024;

export class SecurityScannerError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 422,
  ) {
    super(message);
    this.name = 'SecurityScannerError';
  }
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExecFile: ExecFileFn = async (file, args, options) => {
  const { stdout, stderr } = await execFileAsync(file, [...args], {
    timeout: options.timeout,
    maxBuffer: options.maxBuffer,
    env: options.env,
    signal: options.signal,
    encoding: 'utf8',
  });
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
};

export function validateImageTarget(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('-') || !IMAGE_TARGET_PATTERN.test(trimmed)) {
    throw new SecurityScannerError('INVALID_IMAGE_TARGET', 'Invalid Docker image target for security scan.', 400);
  }
  return trimmed;
}

export function readTrivyDbMetadata(cacheDir: string): { exists: boolean; dbUpdatedAt: string | null } {
  const dbPath = join(cacheDir, 'db', 'trivy.db');
  const metaPath = join(cacheDir, 'db', 'metadata.json');
  const exists = existsSync(dbPath);
  if (!existsSync(metaPath)) return { exists, dbUpdatedAt: null };
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as { UpdatedAt?: unknown };
    const updatedAt = typeof parsed.UpdatedAt === 'string' && !Number.isNaN(Date.parse(parsed.UpdatedAt))
      ? new Date(parsed.UpdatedAt).toISOString()
      : null;
    return { exists, dbUpdatedAt: updatedAt };
  } catch {
    return { exists, dbUpdatedAt: null };
  }
}

function extractCvssScore(cvss: unknown): number | null {
  if (!cvss || typeof cvss !== 'object') return null;
  let best: number | null = null;
  for (const entry of Object.values(cvss as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { V3Score?: unknown; V2Score?: unknown };
    const candidate = typeof record.V3Score === 'number'
      ? record.V3Score
      : typeof record.V2Score === 'number'
        ? record.V2Score
        : null;
    if (candidate !== null && Number.isFinite(candidate) && candidate >= 0 && candidate <= 10) {
      if (best === null || candidate > best) best = candidate;
    }
  }
  return best;
}

interface RawTrivyVulnerability {
  VulnerabilityID?: unknown;
  PkgName?: unknown;
  InstalledVersion?: unknown;
  FixedVersion?: unknown;
  Severity?: unknown;
  Title?: unknown;
  PrimaryURL?: unknown;
  CVSS?: unknown;
}

interface RawTrivyResult {
  Target?: unknown;
  Type?: unknown;
  Vulnerabilities?: RawTrivyVulnerability[] | null;
}

interface RawTrivyReport {
  ArtifactName?: unknown;
  Metadata?: {
    ImageID?: unknown;
    RepoDigests?: unknown;
    OS?: {
      Family?: unknown;
      Name?: unknown;
      EOSL?: unknown;
    };
  };
  Results?: RawTrivyResult[] | null;
}

export function parseTrivyReport(
  rawJson: string,
  fallback: {
    imageRef: string;
    imageDigest: string | null;
    scannedRunningImage: boolean;
    scannerVersion: string | null;
    dbUpdatedAt: string | null;
  },
): AgentSecurityScanResult {
  let report: RawTrivyReport;
  try {
    report = JSON.parse(rawJson) as RawTrivyReport;
  } catch {
    throw new SecurityScannerError('SCAN_PARSE_FAILED', 'Trivy returned an unreadable vulnerability report.', 502);
  }
  if (!report || typeof report !== 'object') {
    throw new SecurityScannerError('SCAN_PARSE_FAILED', 'Trivy returned an empty vulnerability report.', 502);
  }

  const osMeta = report.Metadata?.OS;
  const osFamily = typeof osMeta?.Family === 'string' && osMeta.Family.trim() ? osMeta.Family.trim() : null;
  const osName = typeof osMeta?.Name === 'string' && osMeta.Name.trim() ? osMeta.Name.trim() : null;
  const osEosl = osMeta?.EOSL === true;

  let resolvedDigest = fallback.imageDigest;
  if (!resolvedDigest) {
    const repoDigests = Array.isArray(report.Metadata?.RepoDigests) ? report.Metadata.RepoDigests : [];
    const firstRepoDigest = repoDigests.find((entry): entry is string => typeof entry === 'string' && entry.includes('@sha256:'));
    if (firstRepoDigest) {
      resolvedDigest = firstRepoDigest;
    } else if (typeof report.Metadata?.ImageID === 'string' && /^sha256:[a-f0-9]{64}$/i.test(report.Metadata.ImageID.trim())) {
      resolvedDigest = report.Metadata.ImageID.trim();
    }
  }

  const findings: AgentSecurityScanFinding[] = [];
  const seen = new Set<string>();
  const results = Array.isArray(report.Results) ? report.Results : [];

  for (const result of results) {
    if (!result || !Array.isArray(result.Vulnerabilities)) continue;
    const target = typeof result.Target === 'string' && result.Target.trim() ? result.Target.trim() : null;
    const pkgType = typeof result.Type === 'string' && result.Type.trim() ? result.Type.trim() : 'os';

    for (const vuln of result.Vulnerabilities) {
      if (!vuln || typeof vuln !== 'object') continue;
      const vulnId = typeof vuln.VulnerabilityID === 'string' ? vuln.VulnerabilityID.trim() : '';
      const pkgName = typeof vuln.PkgName === 'string' ? vuln.PkgName.trim() : '';
      if (!vulnId || !pkgName) continue;
      const installedVersion = typeof vuln.InstalledVersion === 'string' ? vuln.InstalledVersion.trim() : '';
      const fixedVersionRaw = typeof vuln.FixedVersion === 'string' ? vuln.FixedVersion.trim() : '';
      const fixedVersion = fixedVersionRaw.length > 0 ? fixedVersionRaw : null;
      const dedupeKey = `${vulnId}\0${pkgName}\0${installedVersion}\0${target ?? ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const primaryUrl = buildFindingAdvisoryUrl(
        vulnId,
        typeof vuln.PrimaryURL === 'string' ? vuln.PrimaryURL : null,
      );
      findings.push({
        severity: normalizeSeverity(vuln.Severity),
        vulnId,
        pkgName,
        pkgType,
        installedVersion,
        fixedVersion,
        hasFix: Boolean(fixedVersion),
        title: typeof vuln.Title === 'string' && vuln.Title.trim() ? vuln.Title.trim() : null,
        primaryUrl,
        target,
        cvssScore: extractCvssScore(vuln.CVSS),
      });
    }
  }

  let boundedFindings = findings;
  if (boundedFindings.length > MAX_FINDINGS_PER_SCAN) {
    boundedFindings = [...boundedFindings]
      .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
      .slice(0, MAX_FINDINGS_PER_SCAN);
  }

  return {
    imageRef: fallback.imageRef,
    imageDigest: resolvedDigest,
    scannedRunningImage: fallback.scannedRunningImage,
    osFamily,
    osName,
    osEosl,
    scannerVersion: fallback.scannerVersion,
    dbUpdatedAt: fallback.dbUpdatedAt,
    findings: boundedFindings,
  };
}

export interface SecurityScannerOptions {
  dataDir: string;
  dockerSocket: string;
  trivyBin?: string;
  execFile?: ExecFileFn;
  getDocker?: () => Docker | undefined;
}

export class SecurityScanner {
  private readonly trivyBin: string;
  private readonly cacheDir: string;
  private readonly execFile: ExecFileFn;
  private readonly dockerSocket: string;
  private readonly getDocker: () => Docker | undefined;
  private cachedVersion: string | null | undefined;
  private activeScans = 0;
  private dbRefreshInFlight: Promise<AgentSecurityDbRefreshResult> | null = null;
  private readonly shutdownController = new AbortController();

  constructor(options: SecurityScannerOptions) {
    this.trivyBin = options.trivyBin ?? process.env.PANEL_TRIVY_BIN ?? 'trivy';
    this.cacheDir = join(options.dataDir, 'trivy-cache');
    this.execFile = options.execFile ?? defaultExecFile;
    this.dockerSocket = options.dockerSocket;
    this.getDocker = options.getDocker ?? (() => undefined);
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
  }

  abortAll() {
    if (!this.shutdownController.signal.aborted) {
      this.shutdownController.abort();
    }
  }

  private commandEnv(): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: this.cacheDir,
      DOCKER_HOST: `unix://${this.dockerSocket}`,
      TRIVY_NO_PROGRESS: 'true',
      TRIVY_DISABLE_TELEMETRY: 'true',
      ...computeScannerLimits(),
    };
  }

  private translateExecError(error: unknown, fallbackMessage: string): SecurityScannerError {
    const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean; signal?: string; name?: string };
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      return new SecurityScannerError(
        'SCAN_ABORTED',
        'Vulnerability scan was interrupted during maintenance or shutdown.',
        503,
      );
    }
    if (err?.code === 'ENOENT') {
      return new SecurityScannerError(
        'SCANNER_UNAVAILABLE',
        'Trivy vulnerability scanner is not installed in the agent runtime.',
        503,
      );
    }
    if (err?.killed || err?.signal === 'SIGTERM') {
      return new SecurityScannerError(
        'SCAN_TIMEOUT',
        'Vulnerability scan timed out before completion.',
        504,
      );
    }
    const detail = typeof err?.stderr === 'string' && err.stderr.trim()
      ? err.stderr.trim().split('\n').slice(-4).join(' ').slice(0, 600)
      : err instanceof Error && err.message
        ? err.message.slice(0, 600)
        : fallbackMessage;
    return new SecurityScannerError('SCAN_FAILED', detail, 422);
  }

  async getScannerVersion(): Promise<string | null> {
    if (this.cachedVersion !== undefined) return this.cachedVersion;
    try {
      const { stdout } = await this.execFile(
        this.trivyBin,
        ['--version', '--format', 'json'],
        { timeout: 10_000, maxBuffer: 256 * 1024, env: this.commandEnv() },
      );
      const parsed = JSON.parse(stdout) as { Version?: unknown };
      this.cachedVersion = typeof parsed.Version === 'string' && parsed.Version.trim()
        ? parsed.Version.trim()
        : null;
      return this.cachedVersion;
    } catch {
      return null;
    }
  }

  async refreshDb(signal?: AbortSignal): Promise<AgentSecurityDbRefreshResult> {
    if (this.dbRefreshInFlight) return this.dbRefreshInFlight;
    const combinedSignal = signal
      ? AbortSignal.any([this.shutdownController.signal, signal])
      : this.shutdownController.signal;
    const task = this.runRefreshDb(combinedSignal).finally(() => {
      this.dbRefreshInFlight = null;
    });
    this.dbRefreshInFlight = task;
    return task;
  }

  private async runRefreshDb(signal: AbortSignal): Promise<AgentSecurityDbRefreshResult> {
    const version = await this.getScannerVersion();
    try {
      await this.execFile(
        this.trivyBin,
        ['image', '--download-db-only', '--cache-dir', this.cacheDir, '--quiet'],
        { timeout: DB_REFRESH_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: this.commandEnv(), signal },
      );
      const meta = readTrivyDbMetadata(this.cacheDir);
      return {
        updated: true,
        offlineFallback: false,
        scannerVersion: version,
        dbUpdatedAt: meta.dbUpdatedAt,
      };
    } catch (error) {
      const translated = this.translateExecError(error, 'Failed to download Trivy vulnerability database.');
      if (translated.code === 'SCAN_ABORTED') throw translated;
      const meta = readTrivyDbMetadata(this.cacheDir);
      if (meta.exists) {
        return {
          updated: false,
          offlineFallback: true,
          scannerVersion: version,
          dbUpdatedAt: meta.dbUpdatedAt,
        };
      }
      throw translated;
    }
  }

  async resolveTargetImage(input: {
    serviceId: string;
    image: string;
    imageDigest?: string | null;
  }): Promise<{ target: string; imageRef: string; imageDigest: string | null; scannedRunningImage: boolean }> {
    const docker = this.getDocker();
    const fallbackRef = input.image;
    const fallbackDigest = input.imageDigest ?? null;

    if (docker) {
      const swarmName = `panel-app-${input.serviceId}`;
      try {
        const inspected = await docker.getService(swarmName).inspect();
        const labels = inspected.Spec?.Labels ?? {};
        if (labels['panel.owner'] === OWNER && labels['panel.service'] === input.serviceId) {
          const specImage = inspected.Spec?.TaskTemplate?.ContainerSpec?.Image;
          // Prefer inspecting the actual running container's local image ID so
          // images built from source or re-tagged locally are scanned accurately.
          try {
            const tasks = await docker.listTasks({ filters: { service: [swarmName], 'desired-state': ['running'] } }) as Array<{
              Status?: { State?: string; ContainerStatus?: { ContainerID?: string } };
            }>;
            const runningContainerId = tasks.find((task) => task.Status?.State === 'running')?.Status?.ContainerStatus?.ContainerID;
            if (runningContainerId) {
              const containerInfo = await docker.getContainer(runningContainerId).inspect();
              if (typeof containerInfo.Image === 'string' && /^sha256:[a-f0-9]{64}$/i.test(containerInfo.Image)) {
                return {
                  target: validateImageTarget(containerInfo.Image),
                  imageRef: fallbackRef,
                  imageDigest: specImage && specImage.includes('@sha256:') ? specImage : (fallbackDigest ?? containerInfo.Image),
                  scannedRunningImage: true,
                };
              }
            }
          } catch {
            // Fall through to service ContainerSpec.Image
          }
          if (typeof specImage === 'string' && specImage.trim()) {
            return {
              target: validateImageTarget(specImage),
              imageRef: fallbackRef,
              imageDigest: specImage.includes('@sha256:') ? specImage : fallbackDigest,
              scannedRunningImage: true,
            };
          }
        }
      } catch {
        // Service may be stopped or not deployed yet; fall back to configured digest/image.
      }
    }

    if (fallbackDigest && PINNED_DIGEST_PATTERN.test(fallbackDigest.trim())) {
      return {
        target: validateImageTarget(fallbackDigest),
        imageRef: fallbackRef,
        imageDigest: fallbackDigest.trim(),
        scannedRunningImage: false,
      };
    }

    throw new SecurityScannerError(
      'IMAGE_NOT_DEPLOYED',
      'Deploy this service before scanning its container image.',
      422,
    );
  }

  async scanImage(
    input: {
      serviceId: string;
      image: string;
      imageDigest?: string | null;
      skipDbUpdate?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<AgentSecurityScanResult> {
    if (this.activeScans >= MAX_CONCURRENT_SCANS) {
      throw new SecurityScannerError('SCANNER_BUSY', 'Too many vulnerability scans are running on this host.', 429);
    }
    this.activeScans += 1;
    const combinedSignal = signal
      ? AbortSignal.any([this.shutdownController.signal, signal])
      : this.shutdownController.signal;
    try {
      const resolved = await this.resolveTargetImage(input);
      let dbMeta = readTrivyDbMetadata(this.cacheDir);
      if (!dbMeta.exists) {
        await this.refreshDb(combinedSignal);
        dbMeta = readTrivyDbMetadata(this.cacheDir);
      }

      const runTrivy = async (skipDb: boolean) => {
        const args = [
          'image',
          '--image-src', 'docker',
          '--format', 'json',
          '--scanners', 'vuln',
          '--cache-dir', this.cacheDir,
          '--quiet',
          ...(skipDb ? ['--skip-db-update'] : []),
          '--',
          resolved.target,
        ];
        return this.execFile(this.trivyBin, args, {
          timeout: SCAN_TIMEOUT_MS,
          maxBuffer: MAX_TRIVY_OUTPUT_BYTES,
          env: this.commandEnv(),
          signal: combinedSignal,
        });
      };

      const preferSkipDb = Boolean(input.skipDbUpdate && dbMeta.exists);
      let stdout: string;
      try {
        ({ stdout } = await runTrivy(preferSkipDb));
      } catch (error) {
        const translated = this.translateExecError(error, `Vulnerability scan failed for ${resolved.imageRef}.`);
        const currentMeta = readTrivyDbMetadata(this.cacheDir);
        const canRetryOffline =
          !preferSkipDb &&
          currentMeta.exists &&
          translated.code !== 'SCAN_TIMEOUT' &&
          translated.code !== 'SCANNER_UNAVAILABLE' &&
          translated.code !== 'SCAN_ABORTED';
        if (canRetryOffline) {
          try {
            ({ stdout } = await runTrivy(true));
          } catch (retryError) {
            throw this.translateExecError(retryError, `Vulnerability scan failed for ${resolved.imageRef}.`);
          }
        } else {
          throw translated;
        }
      }

      const finalMeta = readTrivyDbMetadata(this.cacheDir);
      const scannerVersion = await this.getScannerVersion();
      return parseTrivyReport(stdout, {
        imageRef: resolved.imageRef,
        imageDigest: resolved.imageDigest,
        scannedRunningImage: resolved.scannedRunningImage,
        scannerVersion,
        dbUpdatedAt: finalMeta.dbUpdatedAt,
      });
    } finally {
      this.activeScans -= 1;
    }
  }

  async scanCandidateImage(
    input: { image: string; auth?: { username: string; password: string }; skipDbUpdate?: boolean },
    signal?: AbortSignal,
  ): Promise<AgentSecurityScanResult> {
    if (this.activeScans >= MAX_CONCURRENT_SCANS) {
      throw new SecurityScannerError('SCANNER_BUSY', 'Another vulnerability scan is currently running on the agent.', 409);
    }
    if (!IMAGE_TARGET_PATTERN.test(input.image) || input.image.startsWith('-')) {
      throw new SecurityScannerError('INVALID_IMAGE_TARGET', 'Image reference is invalid.', 400);
    }
    this.activeScans += 1;
    const combinedSignal = signal
      ? AbortSignal.any([this.shutdownController.signal, signal])
      : this.shutdownController.signal;
    try {
      let dbMeta = readTrivyDbMetadata(this.cacheDir);
      if (!dbMeta.exists) {
        await this.refreshDb(combinedSignal);
        dbMeta = readTrivyDbMetadata(this.cacheDir);
      }
      const env: NodeJS.ProcessEnv = {
        ...this.commandEnv(),
        ...(input.auth ? { TRIVY_USERNAME: input.auth.username, TRIVY_PASSWORD: input.auth.password } : {}),
      };
      const args = [
        'image',
        '--format', 'json',
        '--scanners', 'vuln',
        '--cache-dir', this.cacheDir,
        '--quiet',
        ...(input.skipDbUpdate && dbMeta.exists ? ['--skip-db-update'] : []),
        '--',
        input.image,
      ];
      let stdout: string;
      try {
        ({ stdout } = await this.execFile(this.trivyBin, args, {
          timeout: SCAN_TIMEOUT_MS,
          maxBuffer: MAX_TRIVY_OUTPUT_BYTES,
          env,
          signal: combinedSignal,
        }));
      } catch (error) {
        throw this.translateExecError(error, `Vulnerability scan failed for ${input.image}.`);
      }
      const finalMeta = readTrivyDbMetadata(this.cacheDir);
      const scannerVersion = await this.getScannerVersion();
      return parseTrivyReport(stdout, {
        imageRef: input.image,
        imageDigest: null,
        scannedRunningImage: false,
        scannerVersion,
        dbUpdatedAt: finalMeta.dbUpdatedAt,
      });
    } finally {
      this.activeScans -= 1;
    }
  }
}

const scanRequestSchema = z.object({
  serviceId: entityIdSchema,
  image: z.string().min(1).max(300).regex(IMAGE_TARGET_PATTERN),
  imageDigest: z.string().max(512).regex(IMAGE_TARGET_PATTERN).nullable().optional(),
  skipDbUpdate: z.boolean().optional(),
}).strict();

const imageTagsRequestSchema = z.object({
  serviceId: entityIdSchema.optional(),
  image: z.string().min(1).max(300).regex(IMAGE_TARGET_PATTERN),
  registrySecretRef: z.string().uuid().optional(),
}).strict();

const candidateScanRequestSchema = z.object({
  serviceId: entityIdSchema.optional(),
  image: z.string().min(1).max(300).regex(IMAGE_TARGET_PATTERN),
  registrySecretRef: z.string().uuid().optional(),
  skipDbUpdate: z.boolean().optional(),
}).strict();

export function registerSecurityScannerAgent(
  app: FastifyInstance,
  options: {
    getDocker: () => Docker | undefined;
    dockerSocket: string;
    dataDir: string;
    vault: SecretVault;
    maintenance?: AgentMaintenanceGate;
    scanner?: SecurityScanner;
  },
) {
  const scanner = options.scanner ?? new SecurityScanner({
    dataDir: options.dataDir,
    dockerSocket: options.dockerSocket,
    getDocker: options.getDocker,
  });
  app.addHook('onClose', async () => {
    scanner.abortAll();
  });

  app.post('/security/refresh-db', async (req, reply) => {
    if (!z.object({}).strict().safeParse(req.body ?? {}).success) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid security database refresh request.' } });
    }
    const release = options.maintenance?.admit();
    if (options.maintenance && !release) {
      return reply.code(503).send({ error: { code: 'MAINTENANCE', message: 'Agent is draining.' } });
    }
    const controller = new AbortController();
    const unregisterCloser = options.maintenance?.registerCloser(() => controller.abort());
    const onAbort = () => controller.abort();
    req.raw.once('aborted', onAbort);
    try {
      return await scanner.refreshDb(controller.signal);
    } catch (error) {
      if (error instanceof SecurityScannerError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: options.vault.redact(error.message) } });
      }
      return reply.code(422).send({ error: { code: 'SCAN_DB_FAILED', message: options.vault.redact(error instanceof Error ? error.message : 'Failed to refresh vulnerability database.') } });
    } finally {
      req.raw.off('aborted', onAbort);
      unregisterCloser?.();
      release?.();
    }
  });

  app.post('/security/scan-image', async (req, reply) => {
    const parsed = scanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid security scan request.' } });
    }
    const release = options.maintenance?.admit();
    if (options.maintenance && !release) {
      return reply.code(503).send({ error: { code: 'MAINTENANCE', message: 'Agent is draining.' } });
    }
    const controller = new AbortController();
    const unregisterCloser = options.maintenance?.registerCloser(() => controller.abort());
    const onAbort = () => controller.abort();
    req.raw.once('aborted', onAbort);
    try {
      return await scanner.scanImage(parsed.data, controller.signal);
    } catch (error) {
      if (error instanceof SecurityScannerError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: options.vault.redact(error.message) } });
      }
      return reply.code(422).send({ error: { code: 'SCAN_FAILED', message: options.vault.redact(error instanceof Error ? error.message : 'Vulnerability scan failed.') } });
    } finally {
      req.raw.off('aborted', onAbort);
      unregisterCloser?.();
      release?.();
    }
  });

  const resolveAuth = (serviceId?: string, secretRef?: string): { username: string; password: string } | undefined => {
    if (!serviceId || !secretRef) return undefined;
    try {
      const record = JSON.parse(options.vault.getServiceSecret(secretRef, serviceId, 'registry')) as { username?: unknown; password?: unknown };
      if (typeof record.username === 'string' && typeof record.password === 'string') {
        return { username: record.username, password: record.password };
      }
    } catch { /* ignore invalid ref */ }
    return undefined;
  };

  app.post('/security/image-tags', async (req, reply) => {
    const parsed = imageTagsRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid image tags request.' } });
    }
    try {
      const auth = resolveAuth(parsed.data.serviceId, parsed.data.registrySecretRef);
      return await listNewerImageTags({ image: parsed.data.image, auth });
    } catch (error) {
      return reply.code(422).send({ error: { code: 'TAG_CHECK_FAILED', message: options.vault.redact(error instanceof Error ? error.message : 'Failed to list newer image tags.') } });
    }
  });

  app.post('/security/scan-candidate', async (req, reply) => {
    const parsed = candidateScanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid candidate image scan request.' } });
    }
    const release = options.maintenance?.admit();
    if (options.maintenance && !release) {
      return reply.code(503).send({ error: { code: 'MAINTENANCE', message: 'Agent is draining.' } });
    }
    const controller = new AbortController();
    const unregisterCloser = options.maintenance?.registerCloser(() => controller.abort());
    const onAbort = () => controller.abort();
    req.raw.once('aborted', onAbort);
    try {
      const auth = resolveAuth(parsed.data.serviceId, parsed.data.registrySecretRef);
      return await scanner.scanCandidateImage({ image: parsed.data.image, auth, skipDbUpdate: parsed.data.skipDbUpdate }, controller.signal);
    } catch (error) {
      if (error instanceof SecurityScannerError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: options.vault.redact(error.message) } });
      }
      return reply.code(422).send({ error: { code: 'SCAN_FAILED', message: options.vault.redact(error instanceof Error ? error.message : 'Candidate image scan failed.') } });
    } finally {
      req.raw.off('aborted', onAbort);
      unregisterCloser?.();
      release?.();
    }
  });
}
