import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Globe2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Settings2,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import type { ComposeAction, ComposeCertificateStatus, ComposeConfiguration, ComposeContainerStatus, ComposeServiceKind, ComposeWorkload } from '../shared/compose.js';
import type { SecurityScanSummary } from '../shared/security.js';
import type { Action, Service, ServiceMetrics } from '../shared/types.js';
import { api } from './api.js';
import { composeDisplayMeta } from './compose-display.js';
import { FeatureError, FeatureLoading, FeatureModal } from './feature-ui.js';
import { SideDrawer } from './SideDrawer.js';
import { ServiceBrandIcon } from './ServiceIcon.js';

type ComposeBuildSecretDraft = NonNullable<ComposeConfiguration['buildSecrets']>[number];
type ComposeEditorDraft = ComposeConfiguration & { envText?: string };

function sanitizeDomainsForPayload(domains: ComposeConfiguration['domains']): ComposeConfiguration['domains'] {
  return domains.map((entry) => ({
    ...entry,
    hostname: entry.hostname.trim().toLowerCase(),
    service: entry.service.trim(),
    port: Number(entry.port) || 80,
    https: Boolean(entry.https),
    ...(entry.redirectHttps ? { redirectHttps: true } : {}),
  }));
}

function sanitizeBuildSecretsForPayload(
  secrets: ComposeBuildSecretDraft[] | undefined,
): ComposeBuildSecretDraft[] | undefined {
  if (secrets === undefined) return undefined;
  return secrets
    .filter((entry) => entry.id.trim().length > 0)
    .map((entry) => ({
      id: entry.id.trim(),
      ...(entry.value ? { value: entry.value } : {}),
    }));
}

function ComposeEnvSection({
  envText,
  onChange,
}: {
  envText: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      .env variables (optional)
      <textarea
        name="compose-env"
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        className="mono"
        rows={5}
        maxLength={65536}
        value={envText}
        placeholder={"APP_PORT=8080\nAPI_TOKEN=replace-with-token"}
        onChange={(event) => onChange(event.target.value)}
      />
      <small className="settings-form-note">
        KEY=value lines (comments and optional export prefix supported) substitute {'${VAR}'} placeholders in inline Compose YAML. Stored encrypted.
      </small>
    </label>
  );
}

function ComposeDomainsSection({
  domains,
  onChange,
  verified,
  allowRedirectToggle,
}: {
  domains: ComposeConfiguration['domains'];
  onChange: (next: ComposeConfiguration['domains']) => void;
  verified?: Record<string, boolean>;
  allowRedirectToggle?: boolean;
}) {
  return (
    <>
      <h3 style={{ fontSize: 14, margin: '6px 0 0' }}>Domains</h3>
      {domains.map((domain, index) => (
        <fieldset key={index} className="storage-credentials">
          <legend>Domain {index + 1}</legend>
          <div className="settings-form-fields">
            <label>
              Hostname
              <input
                className="mono"
                required
                placeholder="app.example.com"
                value={domain.hostname}
                onChange={(event) =>
                  onChange(domains.map((entry, i) => (i === index ? { ...entry, hostname: event.target.value } : entry)))
                }
              />
            </label>
            <div className="settings-form-pair">
              <label>
                Compose service
                <input
                  className="mono"
                  required
                  placeholder="web"
                  value={domain.service}
                  onChange={(event) =>
                    onChange(domains.map((entry, i) => (i === index ? { ...entry, service: event.target.value } : entry)))
                  }
                />
              </label>
              <label>
                Container port
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={domain.port}
                  onChange={(event) =>
                    onChange(domains.map((entry, i) => (i === index ? { ...entry, port: Number(event.target.value) } : entry)))
                  }
                />
              </label>
            </div>
            <label className="checkbox-label">
              <input
                type="checkbox"
                name={`compose-https-${index}`}
                checked={domain.https}
                onChange={(event) =>
                  onChange(
                    domains.map((entry, i) =>
                      i === index ? { ...entry, https: event.target.checked, redirectHttps: false } : entry,
                    ),
                  )
                }
              />
              Automatic HTTPS (ACME HTTP-01)
            </label>
            {domain.https ? (
              <>
                <p className="settings-form-note">
                  Point this public domain at the server and deploy with HTTP available.{allowRedirectToggle ? ' Verify the certificate before enabling HTTPS redirect.' : ''}
                </p>
                {allowRedirectToggle ? (
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      name={`compose-redirect-${index}`}
                      disabled={!domain.redirectHttps && !(verified?.[domain.hostname])}
                      checked={Boolean(domain.redirectHttps)}
                      onChange={(event) =>
                        onChange(
                          domains.map((entry, i) => (i === index ? { ...entry, redirectHttps: event.target.checked } : entry)),
                        )
                      }
                    />
                    Redirect HTTP to HTTPS after verification
                  </label>
                ) : null}
              </>
            ) : null}
            <div>
              <button
                type="button"
                className="button button-small"
                onClick={() => onChange(domains.filter((_, i) => i !== index))}
              >
                Remove domain
              </button>
            </div>
          </div>
        </fieldset>
      ))}
      <div>
        <button
          type="button"
          className="button button-small"
          onClick={() => onChange([...domains, { hostname: '', service: 'web', port: 80, https: false }])}
        >
          <Plus size={14} aria-hidden="true" />
          Add domain
        </button>
      </div>
    </>
  );
}

function ComposeBuildOptionsSection({
  buildSecrets,
  sshForwarding,
  onBuildSecretsChange,
  onSshForwardingChange,
  isEdit = false,
}: {
  buildSecrets: ComposeBuildSecretDraft[];
  sshForwarding: boolean;
  onBuildSecretsChange: (next: ComposeBuildSecretDraft[]) => void;
  onSshForwardingChange: (next: boolean) => void;
  isEdit?: boolean;
}) {
  return (
    <details className="compose-build-options" open={buildSecrets.length > 0 || sshForwarding}>
      <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
        BuildKit secrets &amp; SSH forwarding ({buildSecrets.length} {buildSecrets.length === 1 ? 'secret' : 'secrets'})
      </summary>
      <div className="settings-form-fields" style={{ marginTop: 10 }}>
        {buildSecrets.map((secret, index) => (
          <div key={index} className="settings-form-pair" style={{ alignItems: 'end' }}>
            <label>
              Secret ID
              <input
                className="mono"
                required
                pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
                placeholder="npm_token"
                value={secret.id}
                onChange={(event) =>
                  onBuildSecretsChange(
                    buildSecrets.map((entry, i) => (i === index ? { ...entry, id: event.target.value } : entry)),
                  )
                }
              />
            </label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
              <label style={{ flex: 1 }}>
                Secret value
                <input
                  type="password"
                  autoComplete="new-password"
                  required={!isEdit || !secret.hasValue}
                  placeholder={isEdit && secret.hasValue ? 'Saved secret present (leave blank to keep)' : 'Enter build secret'}
                  value={secret.value ?? ''}
                  onChange={(event) =>
                    onBuildSecretsChange(
                      buildSecrets.map((entry, i) => (i === index ? { ...entry, value: event.target.value } : entry)),
                    )
                  }
                />
              </label>
              <button
                type="button"
                className="button button-small"
                aria-label={`Remove build secret ${secret.id || index + 1}`}
                onClick={() => onBuildSecretsChange(buildSecrets.filter((_, i) => i !== index))}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className="button button-small"
            onClick={() => onBuildSecretsChange([...buildSecrets, { id: '', value: '' }])}
          >
            <Plus size={14} aria-hidden="true" />
            Add build secret
          </button>
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={sshForwarding}
            onChange={(event) => onSshForwardingChange(event.target.checked)}
          />
          Enable BuildKit SSH agent forwarding (admin only)
        </label>
        <p className="settings-form-note">
          Expose mounted build secrets via <code>build.secrets</code> or SSH agent via <code>build.ssh: [&quot;default&quot;]</code> in Compose YAML.
        </p>
      </div>
    </details>
  );
}

const initial = 'services:\n  web:\n    image: nginx:alpine\n    restart: unless-stopped\n';

type ComposeCreateResult =
  | { mode: 'services'; primaryServiceId: string; services: Service[]; actions: Action[] }
  | { mode?: 'compose'; workload: ComposeWorkload; action: ComposeAction };

export function ComposeProjects({
  projectId,
  canWrite,
  selectedWorkloadId,
  onImportedServices,
}: {
  projectId: string;
  canWrite: boolean;
  selectedWorkloadId?: string;
  onImportedServices?: (serviceId: string) => void;
}) {
  const buildHelpId = useId();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [source, setSource] = useState<'inline' | 'git'>('inline');
  const [importMode, setImportMode] = useState<'services' | 'compose'>('services');
  const [yaml, setYaml] = useState(initial);
  const [envText, setEnvText] = useState('');
  const [domains, setDomains] = useState<ComposeConfiguration['domains']>([]);
  const [buildSecrets, setBuildSecrets] = useState<ComposeBuildSecretDraft[]>([]);
  const [sshForwarding, setSshForwarding] = useState(false);
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('main');
  const [path, setPath] = useState('compose.yaml');
  const [sharedGithub, setSharedGithub] = useState(false);
  const [gitUsername, setGitUsername] = useState('');
  const [gitToken, setGitToken] = useState('');

  const query = useQuery({
    queryKey: ['compose-project', projectId],
    queryFn: ({ signal }) => api<ComposeWorkload[]>(`/projects/${projectId}/compose`, { signal }),
    refetchInterval: 3000,
  });

  const create = useMutation({
    mutationFn: () => {
      const cleanedDomains = sanitizeDomainsForPayload(domains);
      if (source === 'inline' && importMode === 'services') {
        return api<ComposeCreateResult>(`/projects/${projectId}/compose/import-services`, {
          method: 'POST',
          idempotent: true,
          body: {
            name,
            yaml,
            domains: cleanedDomains,
            ...(envText.trim() ? { envText } : {}),
          },
        });
      }
      const cleanedSecrets = sanitizeBuildSecretsForPayload(buildSecrets);
      return api<ComposeCreateResult>(`/projects/${projectId}/compose`, {
        method: 'POST',
        idempotent: true,
        body: {
          name,
          source:
            source === 'inline'
              ? { type: 'inline', yaml }
              : {
                  type: 'git',
                  repository,
                  branch,
                  path,
                  ...(sharedGithub
                    ? { sharedGithub: true }
                    : gitToken.trim()
                      ? { credential: { username: gitUsername.trim() || 'git', token: gitToken.trim() } }
                      : {}),
                },
          domains: cleanedDomains,
          ...(cleanedSecrets?.length ? { buildSecrets: cleanedSecrets } : {}),
          ...(sshForwarding ? { sshForwarding: true } : {}),
          ...(source === 'inline' && envText.trim() ? { envText } : {}),
        },
      });
    },
    onSuccess: (result) => {
      setOpen(false);
      setName('');
      setEnvText('');
      setDomains([]);
      setBuildSecrets([]);
      setSshForwarding(false);
      setSharedGithub(false);
      setGitUsername('');
      setGitToken('');
      void client.invalidateQueries({ queryKey: ['compose-project', projectId] });
      void client.invalidateQueries({ queryKey: ['services', projectId] });
      void client.invalidateQueries({ queryKey: ['projects'] });
      if ('primaryServiceId' in result && result.primaryServiceId) {
        onImportedServices?.(result.primaryServiceId);
      }
    },
  });

  return (
    <section className="surface details-card">
      <div className="compose-section-header">
        <div className="compose-section-intro">
          <div className="card-heading">
            <Layers size={18} aria-hidden="true" />
            <h2>Compose workloads</h2>
          </div>
          <p>
            Deploy multi-container stacks from inline YAML or a public/private Git repository. Supports named volumes, BuildKit build secrets, additional build contexts, and unprivileged published ports (1024-65535).
          </p>
        </div>
        {canWrite ? (
          <button className="button button-primary button-small" type="button" onClick={() => setOpen(true)}>
            <Plus size={15} aria-hidden="true" />
            New Compose workload
          </button>
        ) : null}
      </div>

      <FeatureError error={query.error} />
      {query.isPending ? (
        <FeatureLoading label="Loading Compose workloads" />
      ) : query.data?.length ? (
        <div className="compose-card-list">
          {query.data.map((item) => (
            <ComposeItem key={item.id} workload={item} canWrite={canWrite} highlighted={selectedWorkloadId === item.id} />
          ))}
        </div>
      ) : (
        <div className="settings-empty">
          <Layers size={18} aria-hidden="true" />
          <div>
            <strong>No Compose workloads yet</strong>
            <p>Create a multi-service Docker Compose stack or launch a pinned application template.</p>
          </div>
        </div>
      )}

      {open ? (
        <SideDrawer
          size="lg"
          icon={<Layers size={17} />}
          title="New Compose workload"
          description="Configuration is stored encrypted. Creating a workload queues its build and deployment."
          dismissible={!create.isPending}
          onClose={() => setOpen(false)}
        >
          <form
            className="sv-side-drawer-form"
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate();
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={create.isPending}>
                <legend className="sr-only">Compose configuration</legend>
                <label>
                  Name
                  <input name="compose-name" className="mono" autoFocus value={name} required pattern="[a-z0-9][a-z0-9_\-]*" maxLength={63} placeholder="my-stack" onChange={(event) => setName(event.target.value)} />
                </label>

                <div className="servus-field">
                  <span className="servus-field-label">Source</span>
                  <div className="compose-radio-row">
                    <label>
                      <input type="radio" name="compose-source" checked={source === 'inline'} onChange={() => setSource('inline')} />
                      Inline YAML
                    </label>
                    <label>
                      <input type="radio" name="compose-source" checked={source === 'git'} onChange={() => setSource('git')} />
                      Git repository
                    </label>
                  </div>
                </div>

                {source === 'inline' ? (
                  <>
                    <div className="servus-field">
                      <span className="servus-field-label">Deploy target</span>
                      <div className="compose-radio-row">
                        <label>
                          <input
                            type="radio"
                            name="compose-import-mode"
                            checked={importMode === 'services'}
                            onChange={() => setImportMode('services')}
                          />
                          Project services (Recommended)
                        </label>
                        <label>
                          <input
                            type="radio"
                            name="compose-import-mode"
                            checked={importMode === 'compose'}
                            onChange={() => setImportMode('compose')}
                          />
                          Docker Compose stack
                        </label>
                      </div>
                    </div>
                    <label>
                      Compose YAML
                      <textarea
                        name="compose-yaml"
                        aria-describedby={buildHelpId}
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        className="mono"
                        rows={10}
                        value={yaml}
                        required
                        maxLength={262144}
                        onChange={(event) => setYaml(event.target.value)}
                      />
                    </label>
                    <ComposeEnvSection envText={envText} onChange={setEnvText} />
                  </>
                ) : (
                  <>
                    <label>
                      Repository URL
                      <input name="compose-repository" type="url" required value={repository} placeholder="https://github.com/org/repo.git" onChange={(event) => setRepository(event.target.value)} />
                    </label>
                    <div className="settings-form-pair">
                      <label>
                        Branch
                        <input name="compose-branch" className="mono" required value={branch} onChange={(event) => setBranch(event.target.value)} />
                      </label>
                      <label>
                        Compose file path
                        <input name="compose-path" className="mono" required value={path} onChange={(event) => setPath(event.target.value)} />
                      </label>
                    </div>
                    <label className="checkbox-label">
                      <input type="checkbox" checked={sharedGithub} onChange={(event) => setSharedGithub(event.target.checked)} />
                      Use shared GitHub credential (github.com)
                    </label>
                    {!sharedGithub ? (
                      <div className="settings-form-pair">
                        <label>
                          Git username (optional)
                          <input name="compose-git-user" value={gitUsername} placeholder="x-access-token" onChange={(event) => setGitUsername(event.target.value)} />
                        </label>
                        <label>
                          Git access token (optional)
                          <input name="compose-git-token" type="password" value={gitToken} onChange={(event) => setGitToken(event.target.value)} />
                        </label>
                      </div>
                    ) : null}
                  </>
                )}
                <ComposeDomainsSection domains={domains} onChange={setDomains} />
                {source === 'git' || importMode === 'compose' ? (
                  <ComposeBuildOptionsSection
                    buildSecrets={buildSecrets}
                    sshForwarding={sshForwarding}
                    onBuildSecretsChange={setBuildSecrets}
                    onSshForwardingChange={setSshForwarding}
                  />
                ) : null}
                <ComposeBuildHelp sourceType={source} id={buildHelpId} />
                <FeatureError error={create.error} />
              </fieldset>
            </div>

            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button type="button" className="button" disabled={create.isPending} onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className="button button-primary" disabled={create.isPending}>
                  {create.isPending ? 'Queuing...' : 'Create and deploy'}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}
    </section>
  );
}

function inferContainerKind(service: string, image: string): ComposeServiceKind {
  const haystack = `${image} ${service}`.toLowerCase();
  if (/(^|[\s/:_-])(postgres|postgresql|postgis|timescaledb|pgvector)([\s:/._-]|$)/.test(haystack)) return 'postgres';
  if (/(^|[\s/:_-])mariadb([\s:/._-]|$)/.test(haystack)) return 'mariadb';
  if (/(^|[\s/:_-])mysql([\s:/._-]|$)/.test(haystack)) return 'mysql';
  if (/(^|[\s/:_-])(redis|valkey|keydb|dragonfly)([\s:/._-]|$)/.test(haystack)) return 'redis';
  if (/(^|[\s/:_-])(mongo|mongodb)([\s:/._-]|$)/.test(haystack)) return 'mongodb';
  if (/^(db|database|sql)$/i.test(service)) return 'database';
  return 'app';
}

function ComposeItem({ workload, canWrite, highlighted = false }: { workload: ComposeWorkload; canWrite: boolean; highlighted?: boolean }) {
  const buildHelpId = useId();
  const client = useQueryClient();
  const cardRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(highlighted);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ComposeEditorDraft | null>(null);
  const [expectedRevision, setExpectedRevision] = useState(workload.revision);
  const containers = useQuery({
    queryKey: ['compose-containers', workload.id],
    queryFn: ({ signal }) => api<{ containers: ComposeContainerStatus[] }>(`/compose/${workload.id}/containers`, { signal }),
    enabled: expanded && workload.deployedRevision !== null,
    refetchInterval: expanded ? 5000 : false,
    retry: false,
  });
  const actions = useQuery({
    queryKey: ['compose-actions', workload.id],
    queryFn: ({ signal }) => api<ComposeAction[]>(`/compose/${workload.id}/actions`, { signal }),
    enabled: expanded,
    refetchInterval: expanded ? 2000 : false,
  });
  const logs = useQuery({
    queryKey: ['compose-logs', workload.id],
    queryFn: ({ signal }) => api<{ logs: string }>(`/compose/${workload.id}/logs`, { signal }),
    enabled: expanded && workload.deployedRevision !== null,
    refetchInterval: expanded ? 5000 : false,
  });
  const metrics = useQuery({
    queryKey: ['compose-metrics', workload.id],
    queryFn: ({ signal }) => api<ServiceMetrics>(`/compose/${workload.id}/metrics`, { signal }),
    enabled: expanded && workload.deployedRevision !== null,
    refetchInterval: expanded ? 5000 : false,
  });
  const security = useQuery({
    queryKey: ['compose-security', workload.id],
    queryFn: ({ signal }) =>
      api<{ workloadId: string; images: string[]; latestScan: SecurityScanSummary | null; canWrite: boolean }>(
        `/compose/${workload.id}/security`,
        { signal },
      ),
    staleTime: 30_000,
    retry: false,
  });
  const scanSecurity = useMutation({
    mutationFn: () =>
      api<{ workloadId: string; latestScan: SecurityScanSummary | null }>(`/compose/${workload.id}/security/scan`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['compose-security', workload.id] });
    },
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['compose-project', workload.projectId] });
    void client.invalidateQueries({ queryKey: ['compose-actions', workload.id] });
    void client.invalidateQueries({ queryKey: ['compose-containers', workload.id] });
    void client.invalidateQueries({ queryKey: ['projects'] });
  };
  const operation = useMutation({
    mutationFn: (type: string) =>
      api(`/compose/${workload.id}/${type}`, {
        method: 'POST',
        idempotent: true,
        ...(type === 'destroy' ? { body: { confirm: true } } : {}),
      }),
    onSuccess: refresh,
  });
  const load = useMutation({
    mutationFn: () => api<ComposeEditorDraft>(`/compose/${workload.id}/configuration`),
    onSuccess: (value) => {
      setDraft(value);
      setExpectedRevision(workload.revision);
      setEditing(true);
    },
  });
  const save = useMutation({
    mutationFn: () => {
      if (!draft) throw new Error('Missing configuration draft.');
      const cleanedSecrets = sanitizeBuildSecretsForPayload(draft.buildSecrets);
      return api(`/compose/${workload.id}`, {
        method: 'PATCH',
        body: {
          source: draft.source,
          domains: sanitizeDomainsForPayload(draft.domains),
          ...(cleanedSecrets !== undefined ? { buildSecrets: cleanedSecrets } : {}),
          ...(draft.sshForwarding !== undefined ? { sshForwarding: Boolean(draft.sshForwarding) } : {}),
          ...(draft.source.type === 'inline' && draft.envText?.trim() ? { envText: draft.envText } : {}),
          expectedRevision,
        },
      });
    },
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
  });
  const busy = operation.isPending || actions.data?.some((item) => item.status === 'queued' || item.status === 'running');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [verified, setVerified] = useState<Record<string, boolean>>({});
  const logsPreRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (highlighted) {
      setExpanded(true);
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [highlighted]);
  useEffect(() => {
    if (expanded && logsPreRef.current && logs.data?.logs) {
      logsPreRef.current.scrollTop = logsPreRef.current.scrollHeight;
    }
  }, [expanded, logs.data?.logs]);

  const meta = composeDisplayMeta(workload);
  const serviceStatus = meta.status;
  const serviceSummaries = workload.services ?? [];
  const serviceKindByName = new Map(serviceSummaries.map((item) => [item.name, item.kind]));

  return (
    <article
      ref={cardRef}
      id={`compose-workload-${workload.id}`}
      className={highlighted ? 'compose-workload-card compose-workload-highlighted' : 'compose-workload-card'}
    >
      <div className="compose-workload-head">
        <div className="compose-workload-identity">
          <span className="compose-workload-icon">
            <ServiceBrandIcon
              kind={meta.iconKind}
              image={meta.iconImage}
              name={workload.name}
              status={serviceStatus}
              size={20}
            />
          </span>
          <div className="compose-workload-title-group">
            <h3>
              <span>{workload.name}</span>
              <span className={`badge status-${workload.state}`}>{workload.state}</span>
              {security.data?.latestScan ? (
                <span
                  className={`badge ${security.data.latestScan.criticalCount > 0 || security.data.latestScan.highCount > 0 || security.data.latestScan.osEosl ? 'status-failed' : 'status-running'}`}
                  title={`Last scanned ${security.data.latestScan.finishedAt ? new Date(security.data.latestScan.finishedAt).toLocaleString() : ''}`}
                >
                  {security.data.latestScan.totalCount === 0 && !security.data.latestScan.osEosl
                    ? '0 CVEs'
                    : `${security.data.latestScan.criticalCount}C / ${security.data.latestScan.highCount}H · ${security.data.latestScan.totalCount} CVEs${security.data.latestScan.osEosl ? ' · EOL' : ''}`}
                </span>
              ) : null}
            </h3>
            <span className="compose-workload-meta mono">
              Rev {workload.revision} · Deployed {workload.deployedRevision ?? 'none'}
            </span>
          </div>
        </div>

        {workload.domains.length ? (
          <div className="compose-domains-row">
            {workload.domains.map((domain) => (
              <a
                key={domain.hostname}
                className="compose-domain-link"
                href={`${domain.https ? 'https' : 'http'}://${domain.hostname}`}
                target="_blank"
                rel="noreferrer"
              >
                <Globe2 size={13} aria-hidden="true" />
                <span className="mono compose-domain-host">{domain.hostname}</span>
                <span className="mono compose-domain-target">
                  → {domain.service}:{domain.port}
                </span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            ))}
          </div>
        ) : null}
      </div>

      {serviceSummaries.length ? (
        <div className="compose-services-strip" aria-label={`Services in ${workload.name}`}>
          {serviceSummaries.map((item) => {
            const isDb = item.kind !== 'app';
            return (
              <span key={item.name} className="compose-service-pill" data-kind={isDb ? 'database' : 'app'}>
                <ServiceBrandIcon
                  kind={item.kind}
                  image={item.image ?? undefined}
                  name={item.name}
                  status={serviceStatus}
                  size={14}
                />
                <span className="mono compose-service-pill-name">{item.name}</span>
                {isDb ? (
                  <span className="compose-service-pill-tag">{item.kind === 'database' ? 'Database' : `DB · ${item.kind}`}</span>
                ) : null}
                {item.image ? <span className="compose-service-pill-image mono">{item.image}</span> : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {canWrite
        ? workload.domains
            .filter((domain) => domain.https)
            .map((domain) => (
              <ComposeCertificate
                key={`${domain.hostname}:${workload.deployedRevision}`}
                workloadId={workload.id}
                hostname={domain.hostname}
                busy={Boolean(busy)}
                onVerified={(value) => setVerified((previous) => ({ ...previous, [domain.hostname]: value }))}
                onQueued={refresh}
              />
            ))
        : null}

      <div className="compose-actions-bar">
        <div className="compose-actions-main">
          <button
            type="button"
            className={expanded ? 'button button-small compose-details-toggle is-active' : 'button button-small compose-details-toggle'}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            {expanded ? 'Hide details' : 'Details and logs'}
          </button>
          {canWrite ? (
            <>
              <button type="button" className="button button-small" disabled={load.isPending} onClick={() => load.mutate()}>
                <Settings2 size={13} aria-hidden="true" />
                Edit configuration
              </button>
              {(['deploy', 'start', 'stop', 'restart'] as const).map((type) => {
                const Icon =
                  type === 'deploy'
                    ? Rocket
                    : type === 'start'
                      ? Play
                      : type === 'stop'
                        ? Square
                        : RefreshCw;
                return (
                  <button
                    className="button button-small"
                    key={type}
                    type="button"
                    disabled={busy || (type !== 'deploy' && workload.deployedRevision === null)}
                    onClick={() => {
                      if (type === 'stop') {
                        operation.reset();
                        setConfirmStop(true);
                      } else {
                        operation.mutate(type);
                      }
                    }}
                  >
                    <Icon size={13} aria-hidden="true" />
                    {type[0]!.toUpperCase() + type.slice(1)}
                  </button>
                );
              })}
            </>
          ) : null}
        </div>
        {canWrite ? (
          <div className="compose-actions-secondary">
            {(security.data?.images?.length ?? 0) > 0 ? (
              <button
                type="button"
                className="button button-small"
                disabled={scanSecurity.isPending}
                onClick={() => scanSecurity.mutate()}
              >
                <ShieldCheck size={13} aria-hidden="true" />
                {scanSecurity.isPending ? 'Scanning CVEs...' : 'Scan CVEs'}
              </button>
            ) : null}
            <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
              <Trash2 size={13} aria-hidden="true" />
              Remove
            </button>
          </div>
        ) : null}
      </div>

      <FeatureError error={operation.error || load.error || scanSecurity.error} />
      {workload.lastError ? <div className="error-notice" role="alert" style={{ margin: 0 }}>{workload.lastError}</div> : null}

      {expanded ? (
        <div className="servus-subpanel compose-details-panel">
          <FeatureError error={actions.error} />
          <div className="compose-section-block">
            <h4 className="compose-sub-heading">
              <span>Containers &amp; databases</span>
              {containers.data?.containers?.length ? (
                <span className="compose-sub-count">{containers.data.containers.length}</span>
              ) : null}
            </h4>
            {workload.deployedRevision === null ? (
              <p className="servus-help">Deploy this stack to inspect running containers and databases.</p>
            ) : containers.data?.containers?.length ? (
              <div className="compose-containers-grid" aria-label={`Containers for ${workload.name}`}>
                {containers.data.containers.map((container) => {
                  const kind = serviceKindByName.get(container.service) ?? inferContainerKind(container.service, container.image);
                  const isDb = kind !== 'app';
                  const cStatus =
                    container.state === 'running'
                      ? 'running'
                      : container.state === 'exited' || container.state === 'dead'
                        ? 'failed'
                        : 'stopped';
                  return (
                    <div key={container.id || container.service} className="compose-container-item">
                      <div className="compose-container-head">
                        <span className="compose-container-title">
                          <ServiceBrandIcon
                            kind={kind}
                            image={container.image || undefined}
                            name={container.service}
                            status={cStatus}
                            size={16}
                          />
                          <strong className="mono">{container.service}</strong>
                          {isDb ? <span className="compose-service-pill-tag">{kind === 'database' ? 'Database' : `DB · ${kind}`}</span> : null}
                        </span>
                        <span className={`badge status-${container.state}`}>{container.state}</span>
                      </div>
                      <div className="compose-container-meta mono">
                        {container.image ? <span>{container.image}</span> : null}
                        {container.health ? <span>health: {container.health}</span> : null}
                        {container.id ? <span>{container.id.slice(0, 12)}</span> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="servus-help">{containers.isPending ? 'Loading container status...' : 'No containers reported yet.'}</p>
            )}
          </div>

          <div className="compose-section-block">
            <h4 className="compose-sub-heading">Runtime metrics</h4>
            {metrics.data && typeof metrics.data.cpuPercent === 'number' ? (
              <dl className="host-storage-kpis" aria-label={`Metrics for ${workload.name}`}>
                <div className="host-storage-kpi"><dt><span>CPU</span></dt><dd><strong className="mono">{metrics.data.cpuPercent.toFixed(1)}%</strong></dd></div>
                <div className="host-storage-kpi"><dt><span>Memory</span></dt><dd><strong className="mono">{(metrics.data.memoryBytes / 1048576).toFixed(1)} MiB</strong></dd></div>
                <div className="host-storage-kpi"><dt><span>Containers</span></dt><dd><strong className="mono">{metrics.data.containers}</strong></dd></div>
                <div className="host-storage-kpi"><dt><span>Network RX / TX</span></dt><dd><strong className="mono">{(metrics.data.networkRxBytes / 1048576).toFixed(2)} / {(metrics.data.networkTxBytes / 1048576).toFixed(2)} MiB</strong></dd></div>
              </dl>
            ) : (
              <p className="servus-help">{metrics.isPending ? 'Loading runtime metrics...' : 'Runtime metrics unavailable.'}</p>
            )}
          </div>

          {actions.data?.length ? (
            <div className="compose-section-block">
              <h4 className="compose-sub-heading">
                <span>Deploy history</span>
                <span className="compose-sub-count">{actions.data.length}</span>
              </h4>
              {actions.data.map((item) => (
                <details key={item.id} className="compose-action-disclosure">
                  <summary className="mono">
                    <span>{item.type}</span>
                    <span className={`badge status-${item.status === 'succeeded' ? 'running' : item.status === 'failed' ? 'failed' : 'deploying'}`}>
                      {item.status}
                    </span>
                  </summary>
                  {item.error ? <p role="alert">{item.error}</p> : null}
                  <div className="servus-terminal-box">
                    <pre className="servus-terminal-pre">{item.logs || 'No action output.'}</pre>
                  </div>
                </details>
              ))}
            </div>
          ) : null}

          <div className="compose-section-block">
            <h4 className="compose-sub-heading">Runtime logs</h4>
            <FeatureError error={logs.error} />
            <div className="servus-terminal-box">
              <div className="servus-terminal-head">
                <span>Container output</span>
                <span className="mono">tail 500</span>
              </div>
              <pre ref={logsPreRef} className="servus-terminal-pre">{logs.data?.logs ?? 'No runtime logs available.'}</pre>
            </div>
          </div>
        </div>
      ) : null}

      {confirmStop ? (
        <FeatureModal
          title={`Stop ${workload.name}?`}
          description="Stopping this Compose workload will stop all of its containers until you start it again."
          onClose={() => {
            operation.reset();
            setConfirmStop(false);
          }}
          dismissible={!operation.isPending}
        >
          <div style={{ padding: '16px 24px 0' }}><FeatureError error={operation.error} /></div>
          <div className="sv-confirm-actions">
            <button
              type="button"
              className="button"
              autoFocus
              disabled={operation.isPending}
              onClick={() => {
                operation.reset();
                setConfirmStop(false);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={operation.isPending}
              onClick={() => operation.mutate('stop', { onSuccess: () => setConfirmStop(false) })}
            >
              Stop workload
            </button>
          </div>
        </FeatureModal>
      ) : null}

      {confirmDelete ? (
        <FeatureModal
          title="Remove Compose workload?"
          description="Containers and private networks will be removed. Named volumes are retained; this operation does not delete application data."
          onClose={() => setConfirmDelete(false)}
        >
          <div style={{ padding: '16px 24px 0' }}><FeatureError error={operation.error} /></div>
          <div className="settings-modal-actions" style={{ padding: '16px 24px' }}>
            <button type="button" className="button" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button
              type="button"
              className="button button-danger"
              disabled={operation.isPending}
              onClick={() => operation.mutate('destroy', { onSuccess: () => setConfirmDelete(false) })}
            >
              Remove workload and retain volumes
            </button>
          </div>
        </FeatureModal>
      ) : null}

      {editing && draft ? (
        <SideDrawer
          size="lg"
          icon={<Layers size={17} />}
          title="Edit Compose configuration"
          description="Save records the next configuration. Deploy applies it to running containers."
          dismissible={!save.isPending}
          onClose={() => setEditing(false)}
        >
          <form
            className="sv-side-drawer-form"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={save.isPending}>
                <legend className="sr-only">Compose settings</legend>
                {draft.source.type === 'inline' ? (
                  <>
                    <label>
                      Compose YAML
                      <textarea
                        name="compose-yaml"
                        aria-describedby={buildHelpId}
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        className="mono"
                        autoFocus
                        rows={10}
                        required
                        maxLength={262144}
                        value={draft.source.yaml}
                        onChange={(event) => setDraft({ ...draft, source: { type: 'inline', yaml: event.target.value } })}
                      />
                    </label>
                    <ComposeEnvSection
                      envText={draft.envText ?? ''}
                      onChange={(value) => setDraft({ ...draft, envText: value })}
                    />
                  </>
                ) : (
                  <>
                    <label>
                      Repository URL
                      <input
                        type="url"
                        autoFocus
                        required
                        value={draft.source.repository}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            source: { ...(draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>), repository: event.target.value },
                          })
                        }
                      />
                    </label>
                    <div className="settings-form-pair">
                      <label>
                        Branch
                        <input
                          className="mono"
                          required
                          value={draft.source.branch}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              source: { ...(draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>), branch: event.target.value },
                            })
                          }
                        />
                      </label>
                      <label>
                        Compose file path
                        <input
                          className="mono"
                          required
                          value={draft.source.path}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              source: { ...(draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>), path: event.target.value },
                            })
                          }
                        />
                      </label>
                    </div>
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.source.sharedGithub)}
                        onChange={(event) => {
                          const git = draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>;
                          setDraft({
                            ...draft,
                            source: { ...git, sharedGithub: event.target.checked, credential: event.target.checked ? undefined : git.credential },
                          });
                        }}
                      />
                      Use shared GitHub credential (github.com)
                    </label>
                    {!draft.source.sharedGithub ? (
                      <div className="settings-form-pair">
                        <label>
                          Git username (optional)
                          <input
                            value={draft.source.credential?.username ?? ''}
                            placeholder="x-access-token"
                            onChange={(event) => {
                              const git = draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>;
                              setDraft({
                                ...draft,
                                source: { ...git, credential: event.target.value || git.credential?.token ? { username: event.target.value, token: git.credential?.token } : undefined },
                              });
                            }}
                          />
                        </label>
                        <label>
                          Git access token
                          <input
                            type="password"
                            value={draft.source.credential?.token ?? ''}
                            placeholder={(draft.source.credential as { hasToken?: boolean } | undefined)?.hasToken ? 'Saved token present' : ''}
                            onChange={(event) => {
                              const git = draft.source as Extract<ComposeConfiguration['source'], { type: 'git' }>;
                              setDraft({
                                ...draft,
                                source: {
                                  ...git,
                                  credential:
                                    event.target.value || git.credential?.username
                                      ? { username: git.credential?.username || 'git', token: event.target.value || undefined }
                                      : undefined,
                                },
                              });
                            }}
                          />
                        </label>
                      </div>
                    ) : null}
                  </>
                )}

                <ComposeBuildHelp sourceType={draft.source.type} id={buildHelpId} />

                <ComposeDomainsSection
                  domains={draft.domains}
                  onChange={(domainsNext) => setDraft({ ...draft, domains: domainsNext })}
                  verified={verified}
                  allowRedirectToggle
                />

                <ComposeBuildOptionsSection
                  isEdit
                  buildSecrets={draft.buildSecrets ?? []}
                  sshForwarding={Boolean(draft.sshForwarding)}
                  onBuildSecretsChange={(secretsNext) => setDraft({ ...draft, buildSecrets: secretsNext })}
                  onSshForwardingChange={(next) => setDraft({ ...draft, sshForwarding: next })}
                />
                <FeatureError error={save.error} />
              </fieldset>
            </div>

            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button type="button" className="button" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</button>
                <button type="submit" className="button button-primary" disabled={save.isPending}>
                  {save.isPending ? 'Saving...' : 'Save configuration'}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}
    </article>
  );
}

function ComposeCertificate({
  workloadId,
  hostname,
  busy,
  onVerified,
  onQueued,
}: {
  workloadId: string;
  hostname: string;
  busy: boolean;
  onVerified: (value: boolean) => void;
  onQueued: () => void;
}) {
  const check = useMutation({
    mutationFn: () => api<ComposeCertificateStatus>(`/compose/${workloadId}/check-managed-certificate`, { method: 'POST', body: { hostname } }),
    onSuccess: (value) => onVerified(value.status === 'active' && value.publicVerified),
    onError: () => onVerified(false),
  });
  const retry = useMutation({
    mutationFn: () => api(`/compose/${workloadId}/retry-certificate`, { method: 'POST', idempotent: true, body: { hostname } }),
    onSuccess: () => {
      check.reset();
      onVerified(false);
      onQueued();
    },
  });
  const status = check.data;
  return (
    <section className="compose-cert-bar" aria-label={`HTTPS certificate for ${hostname}`}>
      <div className="compose-cert-info">
        <div className="compose-cert-head">
          <ShieldCheck size={14} aria-hidden="true" />
          <strong className="mono">HTTPS: {hostname}</strong>
        </div>
        <div role="status" className="compose-cert-status">
          {check.isPending
            ? 'Checking certificate and public route…'
            : status
              ? status.status === 'not_found'
                ? 'Certificate not issued yet.'
                : status.status === 'active'
                  ? status.publicVerified
                    ? 'Certificate active; public HTTPS verified.'
                    : 'Certificate active; public HTTPS could not be verified.'
                  : status.status === 'expired'
                    ? 'Certificate expired.'
                    : 'Certificate is not valid yet.'
              : 'Check validates the deployed route, certificate and public HTTPS response.'}
        </div>
        <FeatureError error={check.error || retry.error} />
        {retry.isSuccess ? <p role="status" className="servus-help">Certificate retry queued. Check status after the action finishes.</p> : null}
      </div>
      <div className="compose-cert-actions">
        <button
          type="button"
          className="button button-small"
          disabled={busy || check.isPending || retry.isPending}
          onClick={() => {
            retry.reset();
            check.mutate();
          }}
        >
          Check HTTPS certificate
        </button>
        {status?.status === 'not_found' ? (
          <button
            type="button"
            className="button button-small"
            disabled={busy || check.isPending || retry.isPending}
            onClick={() => retry.mutate()}
          >
            Retry certificate issuance
          </button>
        ) : null}
      </div>
    </section>
  );
}

function ComposeBuildHelp({ sourceType, id }: { sourceType: 'inline' | 'git'; id: string }) {
  return (
    <p id={id} className="settings-form-note">
      {sourceType === 'inline'
        ? 'Use an image or build.dockerfile_inline. Supports BuildKit build secrets and unprivileged published ports (1024-65535).'
        : 'Build paths are relative to the Compose file inside the repository checkout. Supports args, target, additional_contexts, build secrets, and opt-in SSH forwarding.'}
    </p>
  );
}
