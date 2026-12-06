import type { ServiceKind } from './types.js';

export interface BlueprintStackMeta {
  blueprintId: string;
  blueprintName?: string;
  stackId: string;
  version?: string;
}

const MARKER_REGEX = /\[blueprint:([^\]]+)\]/g;
const MAX_NOTES_LENGTH = 4000;

function encodeMarker(meta: BlueprintStackMeta): string {
  const parts: string[] = [
    `id=${encodeURIComponent(meta.blueprintId)}`,
    `stack=${encodeURIComponent(meta.stackId)}`,
  ];
  if (meta.version) {
    parts.push(`ver=${encodeURIComponent(meta.version)}`);
  }
  if (meta.blueprintName) {
    parts.push(`name=${encodeURIComponent(meta.blueprintName)}`);
  }
  return `[blueprint:${parts.join('&')}]`;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function stripBlueprintStackMarker(notes: string | null | undefined): string {
  if (!notes) return '';
  return notes
    .replace(MARKER_REGEX, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseBlueprintStackMeta(notes: string | null | undefined): BlueprintStackMeta | null {
  if (!notes) return null;
  MARKER_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  let lastPayload: string | null = null;
  while ((match = MARKER_REGEX.exec(notes)) !== null) {
    if (match[1]) lastPayload = match[1];
  }
  if (!lastPayload) return null;

  const fields = new Map<string, string>();
  for (const segment of lastPayload.split('&')) {
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    const key = segment.slice(0, eq).trim();
    const val = safeDecode(segment.slice(eq + 1));
    if (val) fields.set(key, val);
  }

  const blueprintId = fields.get('id');
  const stackId = fields.get('stack');
  if (!blueprintId || !stackId) return null;

  const blueprintName = fields.get('name');
  const version = fields.get('ver');
  return {
    blueprintId,
    stackId,
    ...(blueprintName ? { blueprintName } : {}),
    ...(version ? { version } : {}),
  };
}

export function appendBlueprintStackMarker(
  notes: string | undefined,
  meta: BlueprintStackMeta,
): string {
  const marker = encodeMarker(meta);
  const cleanNotes = stripBlueprintStackMarker(notes);
  if (!cleanNotes) {
    return marker.slice(0, MAX_NOTES_LENGTH);
  }
  const separator = '\n';
  const maxBodyLength = Math.max(0, MAX_NOTES_LENGTH - marker.length - separator.length);
  const truncatedBody =
    cleanNotes.length > maxBodyLength ? cleanNotes.slice(0, maxBodyLength).trimEnd() : cleanNotes;
  if (!truncatedBody) return marker.slice(0, MAX_NOTES_LENGTH);
  return `${truncatedBody}${separator}${marker}`;
}

export function canonicalImageRepository(image: string): string {
  const noDigest = image.trim().toLowerCase().split('@')[0] ?? '';
  const colonIdx = noDigest.lastIndexOf(':');
  const slashIdx = noDigest.lastIndexOf('/');
  const repo = colonIdx > slashIdx ? noDigest.slice(0, colonIdx) : noDigest;
  return repo.replace(/^(?:docker\.io\/)?(?:library\/)?/, '');
}

export interface BlueprintStackServiceSnapshot {
  id: string;
  name: string;
  kind?: ServiceKind;
  image: string;
  revision: number;
  deployedRevision: number | null;
  notes?: string | null;
}

export interface BlueprintImageDiff {
  serviceId: string;
  serviceName: string;
  kind: ServiceKind;
  currentImage: string;
  targetImage: string;
  revision: number;
  isDatabase: boolean;
  changed: boolean;
  upgradeSupported: boolean;
}

export interface BlueprintStackComparison {
  blueprintId: string;
  blueprintName: string;
  stackId: string;
  deployedVersion: string | null;
  catalogVersion: string;
  versionChanged: boolean;
  diffs: BlueprintImageDiff[];
  hasImageChanges: boolean;
  hasUpgradableChanges: boolean;
}

export function compareBlueprintStackImages(
  stackServices: readonly BlueprintStackServiceSnapshot[],
  catalogTemplate: { id: string; name: string; version: string; images: readonly string[] },
  meta: BlueprintStackMeta,
): BlueprintStackComparison {
  const catalogByRepo = new Map<string, string[]>();
  for (const img of catalogTemplate.images) {
    const repo = canonicalImageRepository(img);
    if (!repo) continue;
    const list = catalogByRepo.get(repo) ?? [];
    list.push(img);
    catalogByRepo.set(repo, list);
  }

  const diffs: BlueprintImageDiff[] = [];
  for (const svc of stackServices) {
    const kind: ServiceKind = svc.kind ?? 'app';
    const isDatabase = kind !== 'app';
    const repo = canonicalImageRepository(svc.image);
    const candidates = catalogByRepo.get(repo);
    const targetImage = candidates?.[0] ?? svc.image;
    const changed = targetImage !== svc.image;
    const upgradeSupported = !isDatabase || svc.deployedRevision === null;
    diffs.push({
      serviceId: svc.id,
      serviceName: svc.name,
      kind,
      currentImage: svc.image,
      targetImage,
      revision: svc.revision,
      isDatabase,
      changed,
      upgradeSupported,
    });
  }

  const deployedVersion = meta.version ?? null;
  const versionChanged = Boolean(deployedVersion && deployedVersion !== catalogTemplate.version);
  const hasImageChanges = diffs.some((item) => item.changed);
  const hasUpgradableChanges = diffs.some((item) => item.changed && item.upgradeSupported);

  return {
    blueprintId: meta.blueprintId,
    blueprintName: meta.blueprintName ?? catalogTemplate.name,
    stackId: meta.stackId,
    deployedVersion,
    catalogVersion: catalogTemplate.version,
    versionChanged,
    diffs,
    hasImageChanges,
    hasUpgradableChanges,
  };
}
