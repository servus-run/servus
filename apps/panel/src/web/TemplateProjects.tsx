import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  ClipboardPaste,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  GitCompare,
  Globe,
  HardDrive,
  Layers,
  RefreshCw,
  Rocket,
  Search,
  X,
} from 'lucide-react';
import type { HostDomainStatus } from '../shared/host-domain.js';
import type {
  ApplicationTemplate,
  BlueprintDomainSlot,
  BlueprintInputField,
  TemplateCatalogStatus,
} from '../shared/templates.js';
import type { ComposeAction, ComposeWorkload } from '../shared/compose.js';
import type { Action, Service } from '../shared/types.js';
import {
  appendBlueprintStackMarker,
  canonicalImageRepository,
  compareBlueprintStackImages,
  parseBlueprintStackMeta,
  type BlueprintStackComparison,
  type BlueprintStackMeta,
} from '../shared/blueprint-stack.js';
import { api } from './api.js';
import { FeatureError, FeatureLoading } from './feature-ui.js';
import { ServiceBrandIcon } from './ServiceIcon.js';

type PublicTemplateItem = ApplicationTemplate & {
  volumesCount?: number;
  filesCount?: number;
  serviceSummaries?: Array<{ name: string; image: string; isDatabase?: boolean }>;
};

const DATABASE_REPOS = new Set(['postgres', 'postgresql', 'mariadb', 'mysql', 'mongo', 'mongodb', 'redis']);

function computePlannedResources(template: PublicTemplateItem, slots: BlueprintDomainSlot[]) {
  const summaries = Array.isArray(template.serviceSummaries) ? template.serviceSummaries : null;
  const totalServices = summaries
    ? summaries.length
    : typeof template.servicesCount === 'number' && template.servicesCount > 0
      ? template.servicesCount
      : template.images.length;
  const databasesCount = summaries
    ? summaries.filter(item => item.isDatabase).length
    : template.images.filter(img => DATABASE_REPOS.has(canonicalImageRepository(img))).length;
  const appServicesCount = Math.max(0, totalServices - databasesCount);
  const volumesCount = typeof template.volumesCount === 'number' ? template.volumesCount : 0;
  const domainsCount = slots.length;
  const filesCount = Array.isArray(template.files)
    ? template.files.length
    : typeof template.filesCount === 'number'
      ? template.filesCount
      : 0;
  return { totalServices, appServicesCount, databasesCount, volumesCount, domainsCount, filesCount };
}

function formatCategoryLabel(category: string): string {
  if (category === 'cms') return 'CMS';
  return category
    .split('-')
    .map(part => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

function previewGeneratedHost(projectName: string | undefined, workloadName: string, prefix: string | undefined, baseHost: string): string {
  const safeProject = (projectName || 'project').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'project';
  const safeWorkload = (workloadName || 'app').toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'app';
  const suffix = prefix ? `${safeWorkload}-${prefix}` : safeWorkload;
  const label = `${safeProject}-${suffix}`.slice(0, 63).replace(/-+$/, '');
  return `${label}.${baseHost}`;
}

function resolveDomainSlots(template: ApplicationTemplate | undefined): BlueprintDomainSlot[] {
  if (!template) return [];
  if (template.domains && template.domains.length > 0) return template.domains;
  const slots: BlueprintDomainSlot[] = [
    {
      key: 'primary',
      label: 'Application domain',
      service: 'app',
      port: 80,
      primary: true,
    },
  ];
  if (template.supportsApiDomain) {
    slots.push({
      key: 'api',
      label: 'S3 API domain',
      service: 'app',
      port: 9000,
      subdomainPrefix: 's3',
    });
  }
  return slots;
}

function domainSlotLabelText(slot: BlueprintDomainSlot): string {
  const base = slot.key === 'primary' ? 'Application domain' : slot.label;
  return slot.required ? base : `${base} (optional)`;
}

const SAMPLE_BLUEPRINT_JSON = JSON.stringify(
  {
    $schema: 'https://blueprints.servus.run/schema/servus-blueprint-v1.schema.json',
    schemaVersion: 'servus-blueprint/v1',
    id: 'custom-nginx',
    name: 'Custom Nginx Page',
    tagline: 'Pinned Nginx site rendered from an inline HTML config.',
    description: 'Deploys Nginx 1.27 Alpine serving a custom inline HTML page.',
    category: 'web',
    tags: ['nginx', 'static', 'custom'],
    version: '1.27-alpine',
    publisher: 'Custom Blueprint',
    setup: 'Visit the assigned domain to view {{inputs.siteTitle}}.',
    inputs: [
      {
        key: 'siteTitle',
        label: 'Page title',
        type: 'text',
        required: true,
        default: 'Custom Servus Site',
        min: 1,
        max: 80,
      },
    ],
    secrets: [],
    domains: [
      {
        key: 'primary',
        label: 'Application domain',
        service: 'web',
        port: 80,
        primary: true,
      },
    ],
    defaultProfile: 'compact',
    profiles: [
      {
        id: 'compact',
        label: 'Compact',
        services: { web: { cpus: 0.25, memoryMb: 64 } },
      },
      {
        id: 'standard',
        label: 'Standard',
        services: { web: { cpus: 0.5, memoryMb: 128 } },
      },
    ],
    files: [
      {
        key: 'landing_html',
        service: 'web',
        target: '/usr/share/nginx/html/index.html',
        mode: 292,
        content:
          '<!doctype html><html><head><meta charset="utf-8"><title>{{inputs.siteTitle}}</title></head><body><h1>{{inputs.siteTitle}}</h1><p>Workload: {{workload.name}}</p></body></html>\n',
      },
    ],
    volumes: [],
    networks: [{ name: 'app' }],
    services: [
      {
        name: 'web',
        image: 'nginx:1.27-alpine',
        expose: [80],
        networks: ['app'],
        resources: { cpus: 0.25, memoryMb: 64 },
        healthcheck: {
          test: ['CMD-SHELL', 'wget -q --spider http://127.0.0.1/ || exit 1'],
          interval: '30s',
          timeout: '5s',
          retries: 3,
        },
      },
    ],
  },
  null,
  2,
);

export function buildDefaultInputs(template: ApplicationTemplate | undefined): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {};
  for (const field of template?.inputs ?? []) {
    if (field.default !== undefined) {
      values[field.key] = field.default;
    } else if (field.type === 'boolean') {
      values[field.key] = false;
    } else if (field.type === 'select' && field.options?.length) {
      values[field.key] = field.options[0]!.value;
    } else {
      values[field.key] = '';
    }
  }
  return values;
}

export function buildTemplateInputsPayload(
  fields: readonly BlueprintInputField[] | undefined,
  inputValues: Record<string, string | number | boolean>,
  touchedInputs: ReadonlySet<string>,
): Record<string, string | number | boolean> {
  const payload: Record<string, string | number | boolean> = {};
  for (const field of fields ?? []) {
    const raw = inputValues[field.key];
    if (raw === undefined) continue;
    if (field.type !== 'boolean' && raw === '') continue;
    if (touchedInputs.has(field.key) || field.type === 'select' || Boolean(field.required)) {
      payload[field.key] = raw;
    }
  }
  return payload;
}

export type TemplateCreateResult =
  | { mode: 'services'; primaryServiceId: string; services: Service[]; actions: Action[] }
  | { mode?: 'compose'; workload: ComposeWorkload; action: ComposeAction };

export function TemplateProjects({
  projectId,
  projectName,
  canWrite = true,
  isAdmin = false,
  onCreated,
}: {
  projectId: string;
  projectName?: string;
  canWrite?: boolean;
  isAdmin?: boolean;
  onCreated?: (result: TemplateCreateResult) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [mode, setMode] = useState<'catalog' | 'paste'>('catalog');
  const [blueprintText, setBlueprintText] = useState('');
  const [parsedBlueprint, setParsedBlueprint] = useState<PublicTemplateItem | null>(null);
  const [parsedSource, setParsedSource] = useState('');
  const catalogTabRef = useRef<HTMLButtonElement>(null);
  const pasteTabRef = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<string>('wordpress');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [name, setName] = useState('');
  const [domainValues, setDomainValues] = useState<Record<string, string>>({});
  const [autoDomain, setAutoDomain] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState<string>('');
  const [inputValues, setInputValues] = useState<Record<string, string | number | boolean>>({});
  const [touchedInputs, setTouchedInputs] = useState<Set<string>>(() => new Set());
  const [revealedSecrets, setRevealedSecrets] = useState<Set<string>>(() => new Set());
  const [expandedCompareStack, setExpandedCompareStack] = useState<string | null>(null);
  const [stackUpgradeMessage, setStackUpgradeMessage] = useState<string | null>(null);
  const isPasteStale = Boolean(parsedBlueprint && blueprintText !== parsedSource);

  const catalog = useQuery({
    queryKey: ['application-templates'],
    queryFn: async () => {
      const result = await api<{ templates: PublicTemplateItem[]; catalog?: TemplateCatalogStatus }>('/templates');
      if (
        !Array.isArray(result?.templates) ||
        !result.templates.every(
          template =>
            template &&
            ['id', 'name', 'description', 'version', 'setup', 'publisher'].every(
              key => typeof template[key as keyof ApplicationTemplate] === 'string',
            ) &&
            Array.isArray(template.images) &&
            template.images.every(image => typeof image === 'string'),
        )
      ) {
        throw new Error('The application template catalog could not be loaded. Refresh the page to try again.');
      }
      return result;
    },
  });

  const projectServicesQuery = useQuery({
    queryKey: ['services', projectId],
    queryFn: async () => {
      try {
        return await api<Service[]>(`/projects/${encodeURIComponent(projectId)}/services`);
      } catch {
        return [] as Service[];
      }
    },
    enabled: Boolean(projectId),
  });

  const hostDomainQuery = useQuery({
    queryKey: ['host-domain-status'],
    queryFn: async () => {
      try {
        return await api<Partial<HostDomainStatus>>('/host-domain');
      } catch {
        return {} as Partial<HostDomainStatus>;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  const templates = catalog.data?.templates ?? [];
  const catalogMeta = catalog.data?.catalog;
  const hostDomainReady = Boolean(hostDomainQuery.data?.ready && hostDomainQuery.data?.hostname);
  const hostBaseDomain = hostDomainQuery.data?.hostname;

  const categories = useMemo(
    () => Array.from(new Set(templates.map(item => item.category).filter((v): v is NonNullable<typeof v> => Boolean(v)))),
    [templates],
  );

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter(item => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.tagline ?? '').toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.category ?? '').toLowerCase().includes(q) ||
        (item.tags ?? []).some(tag => tag.toLowerCase().includes(q))
      );
    });
  }, [templates, search, category]);

  const catalogTemplate = templates.find(item => item.id === selected) ?? filteredTemplates[0] ?? templates[0];
  const template = mode === 'paste' ? (parsedBlueprint ?? undefined) : catalogTemplate;
  const activeTemplateId = template?.id ?? selected;
  const domainSlots = useMemo(() => resolveDomainSlots(template), [template]);

  useEffect(() => {
    if (!template) return;
    setSelectedProfile(template.defaultProfile ?? template.profiles?.[0]?.id ?? '');
    setInputValues(buildDefaultInputs(template));
    setTouchedInputs(new Set());
    setDomainValues({});
    setAutoDomain(false);
    setRevealedSecrets(new Set());
  }, [template?.id, template?.version, template?.digest, mode]);

  const syncCatalog = useMutation({
    mutationFn: () =>
      api<{ templates: PublicTemplateItem[]; catalog?: TemplateCatalogStatus }>('/templates/sync', {
        method: 'POST',
        idempotent: true,
        body: {},
      }),
    onSuccess: data => {
      client.setQueryData(['application-templates'], data);
    },
  });

  const parseBlueprint = useMutation({
    mutationFn: (content: string) =>
      api<{ template: PublicTemplateItem }>('/templates/parse', {
        method: 'POST',
        body: { content },
      }),
    onSuccess: (data, content) => {
      setParsedBlueprint(data.template);
      setParsedSource(content);
      create.reset();
    },
  });

  const deployedStackComparisons = useMemo(() => {
    const projectServices = Array.isArray(projectServicesQuery.data) ? projectServicesQuery.data : [];
    if (!projectServices.length || !templates.length) return [];

    const byKey = new Map<string, { meta: BlueprintStackMeta; services: Service[] }>();
    for (const svc of projectServices) {
      const meta = parseBlueprintStackMeta(svc.notes);
      if (!meta) continue;
      const key = `${meta.blueprintId}::${meta.stackId}`;
      const existing = byKey.get(key);
      if (existing) existing.services.push(svc);
      else byKey.set(key, { meta, services: [svc] });
    }

    const templateById = new Map(templates.map(item => [item.id, item]));
    const items: Array<{ key: string; meta: BlueprintStackMeta; services: Service[]; comparison: BlueprintStackComparison }> = [];
    for (const [key, entry] of byKey) {
      const cat = templateById.get(entry.meta.blueprintId);
      if (!cat) continue;
      const catalogImages = cat.serviceSummaries?.length
        ? cat.serviceSummaries.map(s => s.image)
        : cat.images;
      const comparison = compareBlueprintStackImages(
        entry.services,
        { id: cat.id, name: cat.name, version: cat.version, images: catalogImages },
        entry.meta,
      );
      items.push({ key, meta: entry.meta, services: entry.services, comparison });
    }
    return items.sort((a, b) => {
      const aSel = a.meta.blueprintId === activeTemplateId ? 0 : 1;
      const bSel = b.meta.blueprintId === activeTemplateId ? 0 : 1;
      return aSel - bSel;
    });
  }, [projectServicesQuery.data, templates, activeTemplateId]);

  const upgradeStackMutation = useMutation({
    mutationFn: async (entry: { meta: BlueprintStackMeta; services: Service[]; comparison: BlueprintStackComparison }) => {
      const byId = new Map(entry.services.map(s => [s.id, s]));
      let updated = 0;
      for (const diff of entry.comparison.diffs) {
        const svc = byId.get(diff.serviceId);
        if (!svc) continue;
        const patchImage = diff.changed && diff.upgradeSupported;
        const patchVersion = entry.comparison.versionChanged;
        if (!patchImage && !patchVersion) continue;
        const nextNotes = appendBlueprintStackMarker(svc.notes ?? undefined, {
          ...entry.meta,
          blueprintName: entry.comparison.blueprintName,
          version: entry.comparison.catalogVersion,
        });
        await api<Service>(`/services/${encodeURIComponent(svc.id)}`, {
          method: 'PATCH',
          body: {
            expectedRevision: svc.revision,
            ...(patchImage ? { image: diff.targetImage } : {}),
            notes: nextNotes,
          },
        });
        updated += 1;
      }
      return { updated, stackId: entry.meta.stackId, version: entry.comparison.catalogVersion };
    },
    onSuccess: result => {
      setStackUpgradeMessage(
        result.updated > 0
          ? `Upgraded ${result.updated} service(s) in stack "${result.stackId}" to catalog v${result.version}. Deploy updated services to apply new images.`
          : `Stack "${result.stackId}" images are already up to date.`,
      );
      void client.invalidateQueries({ queryKey: ['services', projectId] });
      void client.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });

  const plannedResources = useMemo(
    () => (template ? computePlannedResources(template, domainSlots) : null),
    [template, domainSlots],
  );

  const create = useMutation({
    mutationFn: () => {
      if (mode === 'paste' && (!parsedBlueprint || blueprintText !== parsedSource)) {
        throw new Error('Validate the pasted blueprint before deploying.');
      }
      const primarySlot = domainSlots.find(slot => slot.primary) ?? domainSlots[0];
      const primaryHost = primarySlot ? (domainValues[primarySlot.key] ?? '').trim() : '';
      const apiHost = (domainValues.api ?? '').trim();

      const extraDomains: Record<string, string> = {};
      for (const slot of domainSlots) {
        if (slot.key === primarySlot?.key || slot.key === 'api') continue;
        const val = (domainValues[slot.key] ?? '').trim();
        if (val) extraDomains[slot.key] = val;
      }

      const inputsPayload = buildTemplateInputsPayload(template?.inputs, inputValues, touchedInputs);

      const body: Record<string, unknown> = { name };
      if (primaryHost) body.hostname = primaryHost;
      if (template?.supportsApiDomain && apiHost) body.apiHostname = apiHost;
      if (Object.keys(extraDomains).length > 0) body.domains = extraDomains;
      if (autoDomain && hostDomainReady) body.autoDomain = true;
      if (selectedProfile && template?.defaultProfile && selectedProfile !== template.defaultProfile) {
        body.profile = selectedProfile;
      }
      if (Object.keys(inputsPayload).length > 0) {
        body.inputs = inputsPayload;
      }
      if (mode === 'paste') {
        body.content = parsedSource;
      }

      const targetPath =
        mode === 'paste'
          ? `/projects/${encodeURIComponent(projectId)}/templates/custom`
          : `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(activeTemplateId)}`;

      return api<TemplateCreateResult>(targetPath, {
        method: 'POST',
        idempotent: true,
        body,
      });
    },
    onSuccess: result => {
      void client.invalidateQueries({ queryKey: ['compose-project', projectId] });
      void client.invalidateQueries({ queryKey: ['compose-workloads', projectId] });
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['services', projectId] });
      setName('');
      onCreated?.(result);
    },
  });

  const basicInputs = (template?.inputs ?? []).filter(field => field.group !== 'advanced');
  const advancedInputs = (template?.inputs ?? []).filter(field => field.group === 'advanced');

  const updateField = (field: BlueprintInputField, value: string | number | boolean) => {
    setInputValues(prev => ({ ...prev, [field.key]: value }));
    setTouchedInputs(prev => {
      const next = new Set(prev);
      next.add(field.key);
      return next;
    });
    create.reset();
  };

  const renderInputField = (field: BlueprintInputField) => {
    const fieldId = `${id}-input-${field.key}`;
    const value = inputValues[field.key];
    const disabled = !canWrite || create.isPending;

    if (field.type === 'boolean') {
      return (
        <div className="template-checkbox-field" key={field.key}>
          <label className="template-checkbox-label" htmlFor={fieldId}>
            <input
              id={fieldId}
              type="checkbox"
              checked={Boolean(value)}
              disabled={disabled}
              onChange={event => updateField(field, event.target.checked)}
            />
            <span>{field.label}</span>
          </label>
          {field.description ? <small className="template-field-help">{field.description}</small> : null}
        </div>
      );
    }

    if (field.type === 'select') {
      return (
        <div className="servus-field" key={field.key}>
          <label htmlFor={fieldId}>{field.label}</label>
          <select
            id={fieldId}
            className="servus-select"
            value={String(value ?? '')}
            required={field.required}
            disabled={disabled}
            onChange={event => updateField(field, event.target.value)}
          >
            {(field.options ?? []).map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          {field.description ? <small>{field.description}</small> : null}
        </div>
      );
    }

    if (field.type === 'password') {
      const revealed = revealedSecrets.has(field.key);
      return (
        <div className="servus-field" key={field.key}>
          <label htmlFor={fieldId}>{field.label}</label>
          <div className="template-secret-input-wrap">
            <input
              id={fieldId}
              type={revealed ? 'text' : 'password'}
              className="servus-input mono"
              value={String(value ?? '')}
              required={field.required}
              minLength={field.min}
              maxLength={field.max}
              placeholder={field.placeholder}
              disabled={disabled}
              autoComplete="new-password"
              onChange={event => updateField(field, event.target.value)}
            />
            <button
              type="button"
              className="template-secret-toggle"
              aria-label={revealed ? `Hide ${field.label}` : `Show ${field.label}`}
              onClick={() =>
                setRevealedSecrets(prev => {
                  const next = new Set(prev);
                  if (next.has(field.key)) next.delete(field.key);
                  else next.add(field.key);
                  return next;
                })
              }
            >
              {revealed ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
            </button>
          </div>
          {field.description ? <small>{field.description}</small> : null}
        </div>
      );
    }

    if (field.type === 'number') {
      return (
        <div className="servus-field" key={field.key}>
          <label htmlFor={fieldId}>{field.label}</label>
          <input
            id={fieldId}
            type="number"
            className="servus-input mono"
            value={value === '' || value === undefined ? '' : Number(value)}
            required={field.required}
            min={field.min}
            max={field.max}
            placeholder={field.placeholder}
            disabled={disabled}
            onChange={event => {
              const raw = event.target.value;
              updateField(field, raw === '' ? '' : Number(raw));
            }}
          />
          {field.description ? <small>{field.description}</small> : null}
        </div>
      );
    }

    return (
      <div className="servus-field" key={field.key}>
        <label htmlFor={fieldId}>{field.label}</label>
        <input
          id={fieldId}
          type={field.type === 'email' ? 'email' : 'text'}
          className="servus-input"
          value={String(value ?? '')}
          required={field.required}
          minLength={field.min}
          maxLength={field.max}
          pattern={field.pattern}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={event => updateField(field, event.target.value)}
        />
        {field.description ? <small>{field.description}</small> : null}
      </div>
    );
  };

  const catalogTabId = `${id}-tab-catalog`;
  const pasteTabId = `${id}-tab-paste`;
  const switchMode = (nextMode: 'catalog' | 'paste') => {
    setMode(nextMode);
    create.reset();
  };

  return (
    <section className="template-workspace" aria-labelledby={`${id}-title`}>
      <div className="surface template-catalog-card">
        <div className="settings-card-header" style={{ marginBlockEnd: 0 }}>
          <div className="settings-card-intro">
            <div className="card-heading">
              <Layers size={18} aria-hidden="true" />
              <h2 id={`${id}-title`}>Application templates</h2>
            </div>
            <p>
              Deploy a maintained, version-pinned application stack with persistent storage. Pick a template or paste a Servus blueprint.
            </p>
          </div>
          <div className="template-catalog-header-meta">
            {mode === 'catalog' && templates.length ? (
              <span className="subtle-count">{templates.length} templates</span>
            ) : null}
            {mode === 'catalog' && catalogMeta ? (
              <span className="template-choice-pill" title={`Catalog ${catalogMeta.catalogVersion}`}>
                {catalogMeta.source === 'remote' ? 'Remote API' : catalogMeta.source === 'cache' ? 'Cached' : 'Built-in'}
              </span>
            ) : null}
            {mode === 'catalog' && catalogMeta?.remoteConfigured && isAdmin ? (
              <button
                type="button"
                className="button button-secondary template-sync-btn"
                disabled={syncCatalog.isPending}
                onClick={() => syncCatalog.mutate()}
              >
                <RefreshCw size={13} aria-hidden="true" />
                {syncCatalog.isPending ? 'Syncing…' : 'Sync catalog'}
              </button>
            ) : null}
          </div>
        </div>

        <div
          className="template-mode-tabs"
          role="tablist"
          aria-label="Template source"
          onKeyDown={event => {
            if (event.key === 'ArrowRight' || event.key === 'End') {
              event.preventDefault();
              switchMode('paste');
              pasteTabRef.current?.focus();
            } else if (event.key === 'ArrowLeft' || event.key === 'Home') {
              event.preventDefault();
              switchMode('catalog');
              catalogTabRef.current?.focus();
            }
          }}
        >
          <button
            ref={catalogTabRef}
            id={catalogTabId}
            type="button"
            role="tab"
            className="template-mode-tab"
            aria-selected={mode === 'catalog'}
            tabIndex={mode === 'catalog' ? 0 : -1}
            onClick={() => switchMode('catalog')}
          >
            Catalog
          </button>
          <button
            ref={pasteTabRef}
            id={pasteTabId}
            type="button"
            role="tab"
            className="template-mode-tab"
            aria-selected={mode === 'paste'}
            tabIndex={mode === 'paste' ? 0 : -1}
            onClick={() => switchMode('paste')}
          >
            Paste Blueprint
          </button>
        </div>

        {mode === 'catalog' ? (
          <div role="tabpanel" aria-labelledby={catalogTabId}>
            <FeatureError error={syncCatalog.error} />
            {catalogMeta?.lastError && !syncCatalog.error ? (
              <p className="feature-helper" role="status">
                Using {catalogMeta.source === 'cache' ? 'cached' : 'built-in'} catalog ({catalogMeta.lastError}).
              </p>
            ) : null}

            {catalog.isPending ? <FeatureLoading label="Loading templates" /> : null}
            <FeatureError error={catalog.error} />

            {templates.length ? (
              <>
                <div className="sv-monitor-toolbar" style={{ marginTop: 4 }}>
                  <div className="sv-security-search-field" style={{ maxWidth: 280 }}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={search}
                      onChange={event => setSearch(event.target.value)}
                      placeholder="Search templates…"
                      aria-label="Search application templates"
                    />
                    {search ? (
                      <button
                        type="button"
                        className="sv-activity-clear-btn"
                        onClick={() => setSearch('')}
                        aria-label="Clear search"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  {categories.length > 1 ? (
                    <div className="sv-status-pills" role="group" aria-label="Filter templates by category">
                      <button
                        type="button"
                        className={`sv-status-pill ${category === 'all' ? 'is-active' : ''}`}
                        aria-pressed={category === 'all'}
                        onClick={() => setCategory('all')}
                      >
                        All
                      </button>
                      {categories.map(cat => (
                        <button
                          key={cat}
                          type="button"
                          className={`sv-status-pill ${category === cat ? 'is-active' : ''}`}
                          aria-pressed={category === cat}
                          onClick={() => setCategory(cat)}
                        >
                          {formatCategoryLabel(cat)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                {filteredTemplates.length ? (
                  <div className="template-catalog-grid" role="group" aria-label="Available templates">
                    {filteredTemplates.map(item => {
                      const isSelected = item.id === (template?.id ?? selected);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="template-choice-card"
                          aria-pressed={isSelected}
                          disabled={create.isPending}
                          onClick={() => {
                            setSelected(item.id);
                            create.reset();
                          }}
                        >
                          <div className="template-choice-head">
                            <span className="template-choice-title">
                              <ServiceBrandIcon
                                templateId={item.icon ?? item.id}
                                image={item.images[0]}
                                name={item.name}
                                size={16}
                              />
                              <strong>{item.name}</strong>
                            </span>
                            <span className="template-choice-pills">
                              {item.source === 'remote' ? (
                                <span className="template-choice-pill template-pill-remote">API</span>
                              ) : null}
                              <span className="template-choice-pill">{item.images.length} img</span>
                            </span>
                          </div>
                          <p className="template-choice-desc">{item.tagline ?? item.description}</p>
                          <span className="template-choice-meta mono" title={item.images.join(', ')}>
                            {item.images[0]}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="feature-helper">No templates match your filter.</p>
                )}
              </>
            ) : catalog.data ? (
              <p className="feature-helper">No application templates are available.</p>
            ) : null}
          </div>
        ) : (
          <div role="tabpanel" aria-labelledby={pasteTabId} className="template-paste-panel">
            <div className="servus-field">
              <label htmlFor={`${id}-blueprint-text`}>Blueprint JSON or YAML</label>
              <small id={`${id}-blueprint-help`}>
                Paste a servus-blueprint/v1 JSON or YAML document (up to 128 KiB). Secrets and container limits are verified server-side.
              </small>
              <textarea
                id={`${id}-blueprint-text`}
                className="servus-input mono template-blueprint-textarea"
                rows={14}
                spellCheck={false}
                autoCapitalize="none"
                aria-describedby={`${id}-blueprint-help`}
                aria-invalid={Boolean(parseBlueprint.error)}
                disabled={!canWrite || parseBlueprint.isPending || create.isPending}
                placeholder={'schemaVersion: servus-blueprint/v1\nid: my-app\nname: My App\n...'}
                value={blueprintText}
                onChange={event => {
                  setBlueprintText(event.target.value);
                  if (parseBlueprint.error) parseBlueprint.reset();
                  create.reset();
                }}
              />
            </div>

            <div className="template-paste-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={!canWrite || parseBlueprint.isPending || create.isPending}
                onClick={() => {
                  setBlueprintText(SAMPLE_BLUEPRINT_JSON);
                  setParsedBlueprint(null);
                  setParsedSource('');
                  parseBlueprint.reset();
                  create.reset();
                }}
              >
                <ClipboardPaste size={14} aria-hidden="true" />
                Load sample
              </button>
              <button
                type="button"
                className="button button-primary"
                disabled={!canWrite || !blueprintText.trim() || parseBlueprint.isPending || create.isPending}
                onClick={() => parseBlueprint.mutate(blueprintText)}
              >
                {parseBlueprint.isPending ? 'Validating...' : 'Validate blueprint'}
              </button>
              {blueprintText ? (
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={!canWrite || parseBlueprint.isPending || create.isPending}
                  onClick={() => {
                    setBlueprintText('');
                    setParsedBlueprint(null);
                    setParsedSource('');
                    parseBlueprint.reset();
                    create.reset();
                  }}
                >
                  Clear
                </button>
              ) : null}
            </div>

            <FeatureError error={parseBlueprint.error} />

            {parsedBlueprint && !isPasteStale && !parseBlueprint.error ? (
              <div className="template-paste-status success-notice" role="status">
                <span>
                  Validated <strong>{parsedBlueprint.name}</strong> ({parsedBlueprint.id}, {parsedBlueprint.version}) -{' '}
                  {parsedBlueprint.servicesCount ?? parsedBlueprint.images.length} service(s),{' '}
                  {(parsedBlueprint.inputs ?? []).length} input(s). Configure deployment options and submit.
                </span>
              </div>
            ) : null}

            {isPasteStale ? (
              <p className="feature-helper" role="status">
                Blueprint text changed after validation. Click Validate blueprint to refresh the form.
              </p>
            ) : null}
          </div>
        )}
      </div>

      {templates.length || mode === 'paste' ? (
        <div className="surface template-deploy-card">
          <div className="card-heading" style={{ marginBottom: 0 }}>
            <Rocket size={18} aria-hidden="true" />
            <h3>{mode === 'paste' && !template ? 'Custom blueprint deploy' : `Deploy ${template?.name ?? 'template'}`}</h3>
          </div>

          {mode === 'paste' && !template ? (
            <div className="template-paste-empty">
              <p className="feature-helper">
                Paste a Servus blueprint document on the left or click Load sample, then click Validate blueprint to unlock inputs, profiles, domains, and deployment.
              </p>
            </div>
          ) : (
            <form
              method="post"
              action={
                mode === 'paste'
                  ? `/api/v1/projects/${encodeURIComponent(projectId)}/templates/custom`
                  : `/api/v1/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(activeTemplateId)}`
              }
              aria-labelledby={`${id}-title`}
              onSubmit={event => {
                event.preventDefault();
                create.mutate();
              }}
            >
              {mode === 'catalog' ? (
                <div className="servus-field">
                  <label htmlFor={`${id}-template`}>Application</label>
                  <select
                    id={`${id}-template`}
                    name="template"
                    className="servus-select"
                    value={activeTemplateId}
                    disabled={!canWrite || create.isPending}
                    onChange={event => {
                      setSelected(event.target.value);
                      create.reset();
                    }}
                  >
                    {templates.map(item => (
                      <option value={item.id} key={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

            {template ? (
              <div className="template-selected-meta">
                <strong>{template.name}</strong>
                <span>{template.description}</span>
                {plannedResources ? (
                  <div
                    className="template-resources-preview"
                    aria-label="Resources to be created"
                    style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBlock: '4px' }}
                  >
                    <span style={{ fontWeight: 600, color: 'var(--sv-ink, inherit)' }}>
                      Resources to be created:
                    </span>
                    <span className="badge">
                      <Layers size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                      {plannedResources.totalServices} {plannedResources.totalServices === 1 ? 'service' : 'services'}
                    </span>
                    <span className="badge">
                      <Database size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                      {plannedResources.databasesCount} {plannedResources.databasesCount === 1 ? 'database' : 'databases'}
                    </span>
                    <span className="badge">
                      <HardDrive size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                      {plannedResources.volumesCount} {plannedResources.volumesCount === 1 ? 'volume' : 'volumes'}
                    </span>
                    <span className="badge">
                      <Globe size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                      {plannedResources.domainsCount} {plannedResources.domainsCount === 1 ? 'domain' : 'domains'}
                    </span>
                    {plannedResources.filesCount > 0 ? (
                      <span className="badge">
                        <FileCode2 size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                        {plannedResources.filesCount} {plannedResources.filesCount === 1 ? 'config file' : 'config files'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <span className="mono">Images: {template.images.join(', ')}</span>
                {template.files?.length ? (
                  <span className="template-files-meta">
                    <FileCode2 size={13} aria-hidden="true" />
                    Inline configs: {template.files.map(file => file.target).join(', ')}
                  </span>
                ) : null}
                <span>
                  Publisher: {template.publisher}. {template.setup}
                </span>
              </div>
            ) : null}

            <div className="servus-field">
              <label htmlFor={`${id}-name`}>Workload name</label>
              <input
                id={`${id}-name`}
                name="name"
                className="servus-input mono"
                required
                maxLength={63}
                pattern="[a-z0-9][a-z0-9_\-]*"
                value={name}
                disabled={!canWrite || create.isPending}
                onChange={event => {
                  setName(event.target.value);
                  create.reset();
                }}
                placeholder={template?.id ?? 'my-app'}
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby={`${id}-name-help`}
              />
              <small id={`${id}-name-help`}>Use lowercase letters, numbers, hyphens or underscores.</small>
            </div>

            {template?.profiles?.length ? (
              <div className="servus-field">
                <span className="template-group-label" id={`${id}-profile-label`}>
                  Resource profile
                </span>
                <div className="template-profile-grid" role="radiogroup" aria-labelledby={`${id}-profile-label`}>
                  {template.profiles.map(profile => {
                    const active = selectedProfile === profile.id;
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`template-profile-btn ${active ? 'is-active' : ''}`}
                        disabled={!canWrite || create.isPending}
                        onClick={() => {
                          setSelectedProfile(profile.id);
                          create.reset();
                        }}
                      >
                        <strong>{profile.label}</strong>
                        <span className="mono">
                          {profile.estimatedCpus} CPU · {profile.estimatedMemoryMb} MB
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {hostDomainReady && hostBaseDomain && domainSlots.length > 0 ? (
              <div className="template-autodomain-box">
                <label className="template-checkbox-label" htmlFor={`${id}-autodomain`}>
                  <input
                    id={`${id}-autodomain`}
                    type="checkbox"
                    checked={autoDomain}
                    disabled={!canWrite || create.isPending}
                    onChange={event => {
                      setAutoDomain(event.target.checked);
                      create.reset();
                    }}
                  />
                  <Globe size={14} aria-hidden="true" />
                  <span>Auto-generate HTTPS domain</span>
                </label>
                {autoDomain ? (
                  <small className="mono template-autodomain-preview">
                    {domainSlots
                      .map(
                        slot =>
                          `${slot.label}: https://${previewGeneratedHost(
                            projectName,
                            name || template?.id || 'app',
                            slot.subdomainPrefix,
                            hostBaseDomain,
                          )}`,
                      )
                      .join(' · ')}
                  </small>
                ) : (
                  <small className="template-field-help">
                    Automatically assigns *.{hostBaseDomain} with managed wildcard HTTPS.
                  </small>
                )}
              </div>
            ) : null}

            {domainSlots.map(slot => {
              const inputId =
                slot.key === 'primary'
                  ? `${id}-hostname`
                  : slot.key === 'api'
                    ? `${id}-api-domain`
                    : `${id}-domain-${slot.key}`;
              const inputName = slot.key === 'primary' ? 'hostname' : slot.key === 'api' ? 'apiHostname' : `domain-${slot.key}`;
              const generatedPlaceholder =
                autoDomain && hostBaseDomain
                  ? previewGeneratedHost(projectName, name || template?.id || 'app', slot.subdomainPrefix, hostBaseDomain)
                  : slot.key === 'api'
                    ? 's3.example.com'
                    : 'app.example.com';

              return (
                <div className="servus-field" key={slot.key}>
                  <label htmlFor={inputId}>{domainSlotLabelText(slot)}</label>
                  <input
                    id={inputId}
                    name={inputName}
                    className="servus-input mono"
                    value={domainValues[slot.key] ?? ''}
                    maxLength={253}
                    required={Boolean(slot.required && !autoDomain)}
                    disabled={!canWrite || create.isPending}
                    onChange={event => {
                      const val = event.target.value;
                      setDomainValues(prev => ({ ...prev, [slot.key]: val }));
                      create.reset();
                    }}
                    placeholder={generatedPlaceholder}
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-describedby={slot.key === 'primary' ? `${id}-domain-help` : undefined}
                  />
                  {slot.key === 'primary' ? (
                    <small id={`${id}-domain-help`}>
                      {slot.label !== 'Application domain' ? `${slot.label}. ` : ''}
                      Leave empty to keep the service private or configure HTTPS and managed database backups after deploy.
                    </small>
                  ) : slot.description ? (
                    <small>{slot.description}</small>
                  ) : null}
                </div>
              );
            })}

            {basicInputs.map(renderInputField)}

            {advancedInputs.length > 0 ? (
              <details
                className="template-advanced-fields"
                onInvalidCapture={event => {
                  event.currentTarget.open = true;
                }}
              >
                <summary>Advanced blueprint options ({advancedInputs.length})</summary>
                <div className="template-advanced-body">{advancedInputs.map(renderInputField)}</div>
              </details>
            ) : null}

            <FeatureError error={create.error} />

            {canWrite ? (
              <button
                className="button button-primary"
                type="submit"
                disabled={create.isPending || !template || isPasteStale}
              >
                {create.isPending ? 'Queuing deployment...' : 'Deploy template'}
              </button>
            ) : null}

            {create.isSuccess ? (
              <div className="success-notice" role="status" style={{ margin: 0 }}>
                Deployment queued as project services.
              </div>
            ) : null}
          </form>
          )}
        </div>
      ) : null}

      {deployedStackComparisons.length > 0 ? (
        <div className="template-deployed-stacks" style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--sv-border, var(--border))', display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13 }}>Deployed blueprint stacks in this project</strong>
          </div>
          <FeatureError error={upgradeStackMutation.error} />
          {stackUpgradeMessage ? (
            <div className="info-notice" role="status" style={{ margin: 0 }}>
              {stackUpgradeMessage}
            </div>
          ) : null}
          {deployedStackComparisons.map(entry => {
            const isExpanded = expandedCompareStack === entry.key;
            const { comparison } = entry;
            return (
              <div
                key={entry.key}
                className="template-selected-meta"
                style={{ gap: 8 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{comparison.blueprintName} ({comparison.stackId})</strong>
                    <span className="badge mono">
                      {comparison.deployedVersion ? `v${comparison.deployedVersion}` : 'custom'} -&gt; v{comparison.catalogVersion}
                    </span>
                    {comparison.hasImageChanges || comparison.versionChanged ? (
                      <span className="badge">Updates available</span>
                    ) : (
                      <span className="badge">Up to date</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => setExpandedCompareStack(isExpanded ? null : entry.key)}
                    >
                      <GitCompare size={13} aria-hidden="true" />
                      {isExpanded ? 'Hide comparison' : 'Compare blueprint version'}
                    </button>
                    {canWrite && (comparison.hasUpgradableChanges || comparison.versionChanged) ? (
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={upgradeStackMutation.isPending}
                        onClick={() => {
                          setStackUpgradeMessage(null);
                          upgradeStackMutation.mutate(entry);
                        }}
                      >
                        <ArrowUpCircle size={13} aria-hidden="true" />
                        {upgradeStackMutation.isPending ? 'Upgrading...' : 'Upgrade stack images'}
                      </button>
                    ) : null}
                  </div>
                </div>
                {isExpanded ? (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
                    {comparison.diffs.map(diff => (
                      <li key={diff.serviceId} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <strong className="mono">{diff.serviceName}</strong>
                        <span className="mono">{diff.currentImage}</span>
                        <span>-&gt;</span>
                        <span className="mono">{diff.targetImage}</span>
                        {!diff.changed ? (
                          <span className="badge">Unchanged</span>
                        ) : diff.upgradeSupported ? (
                          <span className="badge">Upgradable</span>
                        ) : (
                          <span className="badge">Database upgrade requires migration</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
