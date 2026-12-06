import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import { Icon, ServusMark, type IconName } from './icons';
import { WorkspaceShowcase } from './WorkspaceShowcase';

const INSTALL_COMMAND = 'curl -fsSL https://servus.run/install.sh | sudo bash';
const REPO_URL = 'https://github.com/servus-run/servus';
const RELEASE_URL = 'https://github.com/servus-run/servus/releases/tag/v0.1.0';
const APP_ORIGIN = 'https://app.servus.run';
const BLUEPRINTS_ORIGIN = 'https://blueprints.servus.run';
const THEME_STORAGE_KEY = 'servus.website.theme';

type WebsiteRoute = 'home' | 'docs' | 'not-found';
type ThemeScheme = 'light' | 'dark';

function resolveRoute(pathname: string): WebsiteRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/index.html') return 'home';
  if (clean === '/docs') return 'docs';
  return 'not-found';
}

function getInitialTheme(): ThemeScheme {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore storage errors */
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyThemeToRoot(scheme: ThemeScheme) {
  document.documentElement.dataset.theme = scheme;
  document.documentElement.style.colorScheme = scheme;
}

interface FeatureItem {
  icon: IconName;
  eyebrow: string;
  title: string;
  description: string;
  tags: string[];
}

const PIPELINE_STEPS = [
  {
    step: '01',
    title: 'Connect your source',
    description:
      'Pull Docker images, build repos with Railpack, Nixpacks, Buildpacks, or a Dockerfile, upload .tar.gz archives, or deploy 20 blueprints and Compose YAML.',
    detail: 'Railpack · Dockerfile · 20 blueprints',
  },
  {
    step: '02',
    title: 'Build and scan safely',
    description:
      'Cap build CPU and memory, stream live build output, run Trivy CVE vulnerability audits after every deploy, and keep draft changes separate from live traffic.',
    detail: 'CPU/RAM caps · Trivy CVE · Diff view',
  },
  {
    step: '03',
    title: 'Roll out without guesswork',
    description:
      'Run custom container healthchecks, switch start-first or stop-first deployment modes, and revert cleanly to the previous digest if verification fails.',
    detail: 'Healthcheck · Start-first · Rollback',
  },
  {
    step: '04',
    title: 'Route edge traffic',
    description:
      'Issue automatic ACME HTTPS certificates, configure redirects, path prefixes, IP allow-lists, Basic Auth, Trusted Proxies, and TCP/UDP ports.',
    detail: 'Auto TLS · Redirects · Middleware',
  },
];

const FEATURES: FeatureItem[] = [
  {
    icon: 'layers',
    eyebrow: 'WORKLOADS',
    title: 'Zero-Dockerfile builders & Compose',
    description:
      'Deploy from Git with Railpack, Nixpacks, Buildpacks, or a Dockerfile, upload a .tar.gz bundle, launch 20 starter blueprints, or manage full Docker Compose stacks.',
    tags: ['Railpack & Nixpacks', '20 blueprints', 'Compose YAML', 'Archive upload'],
  },
  {
    icon: 'database',
    eyebrow: 'DATA',
    title: 'Managed private databases',
    description:
      'Run PostgreSQL 17/18, MariaDB 11.4, MySQL 8.4, MongoDB 7, and Redis 7 on isolated project networks with browser admin tools, password rotation, and PG 18 upgrades.',
    tags: ['PostgreSQL 17/18', 'MySQL & MariaDB', 'DB Admin Tools', 'PG18 upgrade wizard'],
  },
  {
    icon: 'shield',
    eyebrow: 'SECURITY & EDGE',
    title: 'Trivy CVE scans & Traefik routing',
    description:
      'Scan deployed containers with Trivy, compare candidate image tags before upgrading, export CSV findings, and enforce ACME TLS, IP allow-lists, and Basic Auth.',
    tags: ['Trivy CVE scanner', 'Candidate tag scan', 'Auto HTTPS', 'Trusted Proxies'],
  },
  {
    icon: 'hard-drive',
    eyebrow: 'RECOVERY',
    title: 'Encrypted S3/R2 backups & snapshots',
    description:
      'Schedule database and named volume backups to local storage, S3, or Cloudflare R2 with AES-256-GCM encryption, GFS retention, and downloadable host snapshots.',
    tags: ['S3 & Cloudflare R2', 'AES-256-GCM', 'GFS retention', 'Snapshot verify'],
  },
  {
    icon: 'activity',
    eyebrow: 'OBSERVABILITY',
    title: '7-day telemetry, logs & alerts',
    description:
      'Track 7-day CPU, RAM, Network, and Block I/O history alongside real-time Docker Swarm events, browser terminal access, and a 7-day redacted log archive.',
    tags: ['7d metrics history', '7d log search', 'Browser shell', '5 alert channels'],
  },
  {
    icon: 'key',
    eyebrow: 'AUTOMATION & PORTABILITY',
    title: 'Remote HTTP MCP, CLI, API & migration',
    description:
      'Require TOTP MFA, assign project roles, connect AI tools over Remote Streamable HTTP MCP or local stdio MCP, and export or import full projects across servers.',
    tags: ['Remote HTTP MCP', 'stdio & OpenAPI', 'Project export', 'Cron scripts'],
  },
];

const QUICKSTART_STEPS = [
  {
    step: '01 / INSTALL',
    title: 'Bootstrap your Linux VPS',
    description:
      'Run install.sh as root on Ubuntu or Debian (amd64 or arm64). The script verifies signed GitHub releases, configures Docker Swarm, and prints your panel URL.',
  },
  {
    step: '02 / CONNECT',
    title: 'Link via app.servus.run',
    description:
      'Open the panel IP address and approve the server in app.servus.run. Servus binds your owner account, assigns a *.host.servus.run HTTPS hostname, and issues a post-quantum lease.',
  },
  {
    step: '03 / SHIP',
    title: 'Deploy a blueprint or app',
    description:
      'Switch to your new HTTPS domain, launch one of 20 ready blueprints or connect a repo with Railpack, wire a database, and configure S3 or R2 backups.',
  },
];

const DOC_SECTIONS = [
  {
    id: 'install',
    category: 'Setup',
    title: 'Install on Ubuntu or Debian (amd64 & arm64)',
    body: [
      'Servus supports clean Ubuntu 22.04/24.04 and Debian 12+ servers on both linux/amd64 and linux/arm64 with root access.',
      'The installer installs Docker Engine if absent, initializes single-node Swarm, verifies release attestations, sets up systemd supervision, and starts Traefik on ports 80/443.',
    ],
    code: 'curl -fsSL https://servus.run/install.sh | sudo bash',
  },
  {
    id: 'first-boot',
    category: 'Onboarding',
    title: 'Connect via app.servus.run & SSH Break-Glass Recovery',
    body: [
      'Production installs use app.servus.run for identity, automatic *.host.servus.run DNS + wildcard TLS, and post-quantum signed leases (Ed25519 + ML-DSA-65). Once wildcard TLS finishes (~15s), a banner offers one-click switch to HTTPS.',
      'If app.servus.run is ever unreachable during an emergency, SSH to the host as root and mint a single-use recovery token directly inside the API container.',
    ],
    code: 'docker ps -qf "label=com.docker.compose.service=api" | head -n 1 | xargs -r -I {} sudo docker exec -u 0 {} node scripts/break-glass-login.mjs',
  },
  {
    id: 'builders',
    category: 'Workloads',
    title: 'Dockerfiles, Railpack, Nixpacks, Buildpacks & Uploads',
    body: [
      'Pick Docker images, Git repositories with Dockerfiles, zero-Dockerfile auto-builders (Railpack, Nixpacks, Cloud Native Buildpacks), inline Dockerfiles, or direct .tar.gz source uploads.',
      'Draft changes increment service revision without disrupting running traffic until you inspect the pending diff and click Deploy. Active builds can be cancelled cleanly.',
    ],
  },
  {
    id: 'blueprints',
    category: 'Catalog',
    title: '20 Starter Blueprints & Compose Stacks',
    body: [
      'Ten offline blueprints ship bundled inside the panel (WordPress, n8n, Uptime Kuma, Grafana, MinIO, Umami, PocketBase, Vaultwarden, Gitea, Metabase).',
      'Ten additional remote blueprints sync from https://blueprints.servus.run/catalog.json (Directus, Docmost, Forgejo, Ghost, Listmonk, Meilisearch, Nginx Site, NocoDB, Planka, Vikunja), or paste custom servus-blueprint/v1 JSON/YAML.',
    ],
  },
  {
    id: 'security',
    category: 'Security',
    title: 'Trivy CVE Auditing, Edge Rules & RBAC',
    body: [
      'Enable automatic post-deploy Trivy scans, run fleet-wide scans, check candidate image tags for patch counts before upgrading, and export CSV reports.',
      'Protect services with Traefik IPv4/IPv6 allow-lists, Trusted Proxies, htpasswd Basic Auth, HTTP redirects, project roles (admin, editor, viewer), and TOTP MFA.',
    ],
  },
  {
    id: 'automation',
    category: 'Automation',
    title: 'Remote HTTP MCP, stdio MCP, CLI & OpenAPI 3.1',
    body: [
      'Issue project-scoped or operator tokens in Settings to drive Servus from CI, CLI, or AI coding clients using either local stdio MCP or the authenticated Streamable HTTP endpoint at /mcp.',
    ],
  },
  {
    id: 'licensing',
    category: 'Licensing',
    title: 'PolyForm Noncommercial vs Per-Server Commercial Plans',
    body: [
      'The Free tier uses PolyForm Noncommercial License 1.0.0 for personal, hobby, or noncommercial deployments.',
      'Commercial use on a server requires an active Pro ($9.99/mo yearly, -33%, or $14.99/mo) or Business ($29.99/mo yearly, -14.3%, or $34.99/mo) license purchased per server in app.servus.run and reassignable anytime.',
    ],
  },
];

function CopyCommand({ variant = 'hero' }: { variant?: 'hero' | 'terminal' }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'select'>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(INSTALL_COMMAND);
      setStatus('copied');
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      setStatus('select');
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setStatus('idle'), 3200);
  }

  return (
    <div className={`command-box command-${variant}`}>
      <div className="command-row">
        <span className="command-prompt" aria-hidden="true">
          $
        </span>
        <input
          ref={inputRef}
          className="command-input"
          aria-label="Servus installation command"
          value={INSTALL_COMMAND}
          readOnly
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          className="copy-button"
          onClick={() => void handleCopy()}
          aria-label={status === 'copied' ? 'Command copied' : 'Copy installation command'}
        >
          <Icon name={status === 'copied' ? 'check' : 'copy'} size={15} />
          <span>{status === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <span className="command-feedback" role="status" aria-live="polite">
        {status === 'copied'
          ? 'Copied installation command to clipboard.'
          : status === 'select'
            ? 'Selected command. Press Ctrl+C or Command+C to copy.'
            : ''}
      </span>
    </div>
  );
}

function SiteHeader({
  route,
  onNavigate,
  theme,
  onToggleTheme,
}: {
  route: WebsiteRoute;
  onNavigate: (path: string, hash?: string) => void;
  theme: ThemeScheme;
  onToggleTheme: () => void;
}) {
  const headerRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isWide, setIsWide] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);

  const supportsPopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  useEffect(() => {
    const header = headerRef.current;
    const inner = innerRef.current;
    const menu = menuRef.current;
    if (!header || !inner || !menu) return;

    let rafId = 0;

    function syncLayout() {
      if (!header || !inner || !menu) return;
      const wasOpen = supportsPopover && menu.matches(':popover-open');

      header.classList.add('is-measuring', 'is-wide');
      menu.removeAttribute('popover');

      const fits = inner.scrollWidth <= inner.clientWidth + 1;
      setIsWide(fits);

      if (fits) {
        header.classList.add('is-wide');
        menu.removeAttribute('popover');
        setMenuOpen(false);
      } else {
        header.classList.remove('is-wide');
        if (supportsPopover) {
          menu.setAttribute('popover', 'auto');
          if (wasOpen) {
            try {
              menu.showPopover();
            } catch {
              /* ignore during resize */
            }
          }
        }
      }

      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        header.classList.remove('is-measuring');
      });
    }

    syncLayout();

    const observer = new ResizeObserver(() => syncLayout());
    observer.observe(header);
    observer.observe(menu);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [supportsPopover]);

  useEffect(() => {
    if (supportsPopover || !menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        !menuRef.current?.contains(event.target as Node) &&
        !buttonRef.current?.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [supportsPopover, menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    const menu = menuRef.current;
    if (!menu) return;
    if (supportsPopover && menu.matches(':popover-open')) {
      try {
        menu.hidePopover();
      } catch {
        /* ignore */
      }
    }
  }

  function handleMenuButtonClick() {
    if (supportsPopover) {
      const menu = menuRef.current;
      if (!menu) return;
      try {
        if (menu.matches(':popover-open')) menu.hidePopover();
        else menu.showPopover();
      } catch {
        setMenuOpen((prev) => !prev);
      }
      return;
    }
    setMenuOpen((prev) => !prev);
  }

  function goSection(event: React.MouseEvent<HTMLAnchorElement>, targetHash: string) {
    event.preventDefault();
    closeMenu();
    onNavigate('/', targetHash);
  }

  return (
    <header
      ref={headerRef}
      className={`site-header${isWide ? ' is-wide' : ''}`}
      data-menu-open={menuOpen ? 'true' : 'false'}
    >
      <div ref={innerRef} className="shell header-inner">
        <a
          className="brand-link"
          href="/"
          aria-label="Servus home"
          onClick={(event) => {
            event.preventDefault();
            closeMenu();
            onNavigate('/');
          }}
        >
          <ServusMark size={24} />
          <span>Servus</span>
        </a>

        <nav className="site-nav" aria-label="Primary">
          <button
            ref={buttonRef}
            className="menu-button"
            type="button"
            aria-controls="site-menu"
            aria-expanded={!isWide ? menuOpen : undefined}
            onClick={handleMenuButtonClick}
          >
            <Icon name="menu" size={18} />
            <span>Menu</span>
          </button>

          <ul
            ref={menuRef}
            id="site-menu"
            className="site-menu"
            onToggle={(event) => {
              const nextOpen = (event.currentTarget as HTMLElement).matches(':popover-open');
              setMenuOpen(nextOpen);
            }}
          >
            <li>
              <a href="/#workspace" onClick={(e) => goSection(e, '#workspace')}>
                Workspace
              </a>
            </li>
            <li>
              <a href="/#features" onClick={(e) => goSection(e, '#features')}>
                Features
              </a>
            </li>
            <li>
              <a href={BLUEPRINTS_ORIGIN} target="_blank" rel="noreferrer" onClick={closeMenu}>
                Blueprints
              </a>
            </li>
            <li>
              <a
                href="/docs"
                aria-current={route === 'docs' ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  closeMenu();
                  onNavigate('/docs');
                }}
              >
                Docs
              </a>
            </li>
            <li>
              <a href="/#pricing" onClick={(e) => goSection(e, '#pricing')}>
                Pricing
              </a>
            </li>
            <li>
              <a href={APP_ORIGIN} target="_blank" rel="noreferrer" onClick={closeMenu}>
                Sign in
              </a>
            </li>
            <li>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="nav-external" onClick={closeMenu}>
                <Icon name="github" size={15} />
                <span>GitHub</span>
              </a>
            </li>
            <li>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={onToggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
              </button>
            </li>
            <li className="nav-cta-item">
              <a
                className="button button-primary button-sm"
                href="/#install"
                onClick={(e) => goSection(e, '#install')}
              >
                <span>Install Servus</span>
                <Icon name="arrow" size={15} />
              </a>
            </li>
          </ul>
        </nav>
      </div>
    </header>
  );
}

function ArchitectureDiagram() {
  return (
    <div className="arch-diagram" aria-label="Servus process isolation architecture">
      <div className="arch-tier">
        <span className="arch-tier-label">CONTROL SURFACES</span>
        <div className="arch-row arch-row-3">
          <div className="arch-node">
            <strong>Web Panel</strong>
            <small>React UI, Console &amp; Diff</small>
          </div>
          <div className="arch-node">
            <strong>CLI &amp; OpenAPI</strong>
            <small>Scoped deploy tokens</small>
          </div>
          <div className="arch-node">
            <strong>Remote &amp; stdio MCP</strong>
            <small>Streamable HTTP + CLI</small>
          </div>
        </div>
      </div>

      <div className="arch-connector" aria-hidden="true">
        <span />
      </div>

      <div className="arch-tier">
        <span className="arch-tier-label">EDGE &amp; API BOUNDARY</span>
        <div className="arch-row arch-row-2">
          <div className="arch-node arch-node-accent">
            <strong>Traefik Ingress</strong>
            <small>ACME HTTPS · Redirects · IP Allow-list · Basic Auth</small>
          </div>
          <div className="arch-node arch-node-accent">
            <strong>Servus API</strong>
            <small>TOTP MFA · Project RBAC · AES-256-GCM secrets</small>
          </div>
        </div>
      </div>

      <div className="arch-connector" aria-hidden="true">
        <span />
      </div>

      <div className="arch-tier">
        <span className="arch-tier-label">ISOLATED EXECUTION &amp; HOST LIFECYCLE</span>
        <div className="arch-row arch-row-3">
          <div className="arch-node">
            <strong>Worker</strong>
            <small>Railpack · Trivy · S3/R2 backups</small>
          </div>
          <div className="arch-node">
            <strong>Docker Agent</strong>
            <small>Swarm services · Logs · Metrics</small>
          </div>
          <div className="arch-node">
            <strong>systemd Supervisor</strong>
            <small>Attested updates · Recovery</small>
          </div>
        </div>
      </div>
    </div>
  );
}

function PricingSection() {
  const [cycle, setCycle] = useState<'yearly' | 'monthly'>('yearly');

  const plans = [
    {
      id: 'free',
      eyebrow: 'NONCOMMERCIAL FREE TIER',
      name: 'Free',
      subtitle: 'PolyForm Noncommercial 1.0.0 license for personal and noncommercial servers.',
      price: '$0',
      unit: '/ server',
      note: 'Free account via app.servus.run · Noncommercial use only',
      href: `${APP_ORIGIN}/sign-up`,
      cta: 'Create free account',
      highlighted: false,
      features: [
        'Unlimited projects and databases per VPS',
        'Docker Swarm, Railpack, Compose, and 20 blueprints',
        '*.host.servus.run domain with automatic HTTPS',
        'S3/R2 backups, alerts, and Trivy CVE audits',
        'Post-quantum E2E link with app.servus.run',
      ],
    },
    {
      id: 'pro',
      eyebrow: 'COMMERCIAL · PER SERVER',
      name: 'Pro',
      subtitle: 'Commercial license for revenue-generating apps and custom panel branding.',
      price: cycle === 'yearly' ? '$9.99' : '$14.99',
      unit: '/ mo per server',
      note:
        cycle === 'yearly'
          ? 'Billed $119.88 / yr per server (-33% vs monthly)'
          : 'Billed $14.99 monthly per server license',
      href: `${APP_ORIGIN}/billing?interval=${cycle}`,
      cta: 'Get Pro license',
      highlighted: true,
      features: [
        'Full commercial usage rights on one server',
        'Everything in Free with priority plan benefits',
        'Custom panel brand name across workspace & auth',
        'Custom system accent color in Light & Dark modes',
        'Offline Ed25519 + ML-DSA-65 lease, reassignable anytime',
      ],
    },
    {
      id: 'business',
      eyebrow: 'COMMERCIAL · WHITE-LABEL',
      name: 'Business',
      subtitle: 'Commercial white-label rights with custom logo and error pages.',
      price: cycle === 'yearly' ? '$29.99' : '$34.99',
      unit: '/ mo per server',
      note:
        cycle === 'yearly'
          ? 'Billed $359.88 / yr per server (-14.3% vs monthly)'
          : 'Billed $34.99 monthly per server license',
      href: `${APP_ORIGIN}/billing?interval=${cycle}`,
      cta: 'Get Business license',
      highlighted: false,
      features: [
        'Everything in Pro + full commercial rights',
        'Custom logo upload or HTTPS logo URL',
        'Custom 502 and 503 maintenance and error pages',
        'White-label login and workspace chrome',
        'Purchased one subscription per server; add more anytime',
      ],
    },
  ];

  return (
    <section className="pricing-section shell" id="pricing">
      <div className="pricing-toggle-row">
        <div className="section-intro">
          <span className="eyebrow">PER-SERVER LICENSING</span>
          <h2>Free for noncommercial servers. Simple commercial licenses per VPS.</h2>
          <p>
            One Pro or Business subscription unlocks commercial rights for one server at a time and can be reassigned between servers inside app.servus.run.
          </p>
        </div>

        <div className="pricing-cycle" role="group" aria-label="Billing interval">
          <button
            type="button"
            aria-pressed={cycle === 'yearly'}
            onClick={() => setCycle('yearly')}
          >
            Yearly (up to -33%)
          </button>
          <button
            type="button"
            aria-pressed={cycle === 'monthly'}
            onClick={() => setCycle('monthly')}
          >
            Monthly
          </button>
        </div>
      </div>

      <div className="pricing-grid">
        {plans.map((plan) => (
          <article
            key={plan.id}
            className={`pricing-card${plan.highlighted ? ' is-highlighted' : ''}`}
          >
            <div className="pricing-card-head">
              <span className="feature-eyebrow">{plan.eyebrow}</span>
              <h3>{plan.name}</h3>
              <p>{plan.subtitle}</p>
            </div>

            <div>
              <div className="pricing-price">
                <strong>{plan.price}</strong>
                <span>{plan.unit}</span>
              </div>
              <p className="pricing-note">{plan.note}</p>
            </div>

            <ul className="pricing-features">
              {plan.features.map((item) => (
                <li key={item}>
                  <Icon name="check" size={15} />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <a
              className={`button ${plan.highlighted ? 'button-primary' : 'button-secondary'}`}
              href={plan.href}
              target="_blank"
              rel="noreferrer"
            >
              <span>{plan.cta}</span>
              <Icon name="arrow-up-right" size={15} />
            </a>
          </article>
        ))}
      </div>
    </section>
  );
}

function DocsPage({ onNavigate }: { onNavigate: (path: string, hash?: string) => void }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return DOC_SECTIONS;
    return DOC_SECTIONS.filter(
      (sec) =>
        sec.title.toLowerCase().includes(q) ||
        sec.category.toLowerCase().includes(q) ||
        sec.body.some((p) => p.toLowerCase().includes(q)),
    );
  }, [query]);

  return (
    <main id="main" className="docs-page shell">
      <div className="docs-hero">
        <span className="eyebrow">OPERATOR DOCUMENTATION</span>
        <h1>Servus Reference Guide</h1>
        <p>
          Setup steps, builders, 20 blueprints, Trivy scanning, Remote HTTP MCP automation, and commercial licensing rules for your Linux server.
        </p>
        <div className="docs-toolbar">
          <div className="docs-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              aria-label="Search documentation"
              placeholder="Filter docs (Railpack, arm64, Trivy, MCP, license)..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <a className="button button-secondary button-sm" href={BLUEPRINTS_ORIGIN} target="_blank" rel="noreferrer">
            <span>Browse Blueprints</span>
            <Icon name="arrow-up-right" size={14} />
          </a>
          <button
            type="button"
            className="button button-secondary button-sm"
            onClick={() => onNavigate('/')}
          >
            Back to overview
          </button>
        </div>
      </div>

      <div className="docs-grid">
        {filtered.map((section) => (
          <article className="docs-card" id={section.id} key={section.id}>
            <span className="feature-eyebrow">{section.category}</span>
            <h2>{section.title}</h2>
            {section.body.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {section.code ? (
              <pre className="docs-code">
                <code>{section.code}</code>
              </pre>
            ) : null}
          </article>
        ))}
        {filtered.length === 0 ? (
          <article className="docs-card">
            <h2>No documentation sections matched</h2>
            <p>Clear your search query to see all operator reference topics.</p>
          </article>
        ) : null}
      </div>
    </main>
  );
}

function NotFoundPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <main id="main" className="docs-page shell">
      <div className="closing-card">
        <span className="eyebrow">404</span>
        <h2>Page not found</h2>
        <p>This path does not match any page on servus.run.</p>
        <div className="hero-actions">
          <button type="button" className="button button-primary" onClick={() => onNavigate('/')}>
            <span>Back to servus.run</span>
            <Icon name="arrow" size={15} />
          </button>
          <button type="button" className="button button-secondary" onClick={() => onNavigate('/docs')}>
            <Icon name="book" size={15} />
            <span>Open documentation</span>
          </button>
        </div>
      </div>
    </main>
  );
}

function HomePage({ onNavigate }: { onNavigate: (path: string, hash?: string) => void }) {
  return (
    <main id="main">
      <section className="hero-section" id="top">
        <div className="hero-grid-bg" aria-hidden="true" />
        <div className="shell hero-inner">
          <a className="release-pill" href={RELEASE_URL} target="_blank" rel="noreferrer">
            <span className="pill-tag">v0.1.0</span>
            <span className="pill-copy">
              Signed linux/amd64 &amp; linux/arm64 releases
              <Icon name="arrow-up-right" size={14} />
            </span>
          </a>

          <h1>
            Deploy apps and databases
            <br />
            <span>on your own Linux server.</span>
          </h1>

          <p className="hero-subtitle">
            Servus runs directly on your single Linux VPS. Ship code via Git, Railpack, Nixpacks,
            Buildpacks, Dockerfile, Compose, or 20 starter blueprints while keeping Trivy CVE scans,
            encrypted S3/R2 backups, and private databases under one roof.
          </p>

          <div className="hero-actions">
            <a className="button button-primary" href="#install">
              <span>Install on your VPS</span>
              <Icon name="arrow" size={16} />
            </a>
            <a className="button button-secondary" href={BLUEPRINTS_ORIGIN} target="_blank" rel="noreferrer">
              <Icon name="layers" size={16} />
              <span>Explore 20 Blueprints</span>
            </a>
          </div>

          <div className="hero-command">
            <CopyCommand variant="hero" />
            <div className="hero-command-meta">
              <span>Ubuntu &amp; Debian Linux (amd64 &amp; arm64) · Root access required</span>
              <a href="/install.sh">
                <span>Inspect install.sh</span>
                <Icon name="arrow-up-right" size={14} />
              </a>
            </div>
          </div>

          <ul className="fact-strip" aria-label="Core capabilities">
            <li>
              <Icon name="server" size={15} />
              <span>Docker Swarm &amp; Railpack</span>
            </li>
            <li>
              <Icon name="globe" size={15} />
              <span>Automatic Traefik HTTPS</span>
            </li>
            <li>
              <Icon name="shield" size={15} />
              <span>Trivy CVE &amp; Encrypted R2 Backups</span>
            </li>
            <li>
              <Icon name="terminal" size={15} />
              <span>OpenAPI, CLI &amp; Remote HTTP MCP</span>
            </li>
          </ul>
        </div>
      </section>

      <section className="showcase-section shell" id="workspace">
        <div className="section-intro section-intro-split">
          <div>
            <span className="eyebrow">THE CONTROL PLANE</span>
            <h2>One workspace for shipping, auditing, and backups.</h2>
          </div>
          <p>
            Move across services, Trivy CVE scans, 7-day telemetry, encrypted R2 backups, and redacted log streams without leaving your project.
          </p>
        </div>

        <WorkspaceShowcase />

        <div className="stack-strip">
          <span className="stack-strip-label">Builders &amp; runtimes included</span>
          <ul className="stack-pills">
            <li>Railpack &amp; Nixpacks</li>
            <li>Dockerfiles &amp; Compose</li>
            <li>20 Blueprints</li>
            <li>PostgreSQL 17 / 18</li>
            <li>MariaDB 11.4</li>
            <li>Redis 7</li>
            <li>Trivy CVE Scanner</li>
            <li>Remote HTTP MCP</li>
          </ul>
        </div>
      </section>

      <section className="pipeline-section" id="workflow">
        <div className="shell">
          <div className="section-intro">
            <span className="eyebrow">DEPLOYMENT PIPELINE</span>
            <h2>From repo or blueprint to verified container.</h2>
            <p>
              Each deployment keeps staged changes isolated until you confirm, logs every step, and scans images before live cutover.
            </p>
          </div>

          <ol className="pipeline-grid">
            {PIPELINE_STEPS.map((item) => (
              <li className="pipeline-card" key={item.step}>
                <span className="pipeline-step">{item.step}</span>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
                <code>{item.detail}</code>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="features-section shell" id="features">
        <div className="section-intro">
          <span className="eyebrow">CAPABILITIES</span>
          <h2>Full server control in one clean stack.</h2>
          <p>
            Builds, databases, backups, and secrets execute on your VPS, while app.servus.run manages account login, *.host.servus.run TLS domains, and per-server commercial licenses.
          </p>
        </div>

        <div className="features-grid">
          {FEATURES.map((feature) => (
            <article className="feature-card" key={feature.title}>
              <div className="feature-head">
                <span className="feature-icon">
                  <Icon name={feature.icon} size={19} />
                </span>
                <span className="feature-eyebrow">{feature.eyebrow}</span>
              </div>
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
              <ul className="feature-tags">
                {feature.tags.map((tag) => (
                  <li key={tag}>{tag}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="architecture-section" id="architecture">
        <div className="shell architecture-grid">
          <div className="architecture-copy">
            <span className="eyebrow">SECURITY &amp; ISOLATION</span>
            <h2>Separate privileges across host components.</h2>
            <p>
              API routes, background build/backup workers, Swarm execution, and host updates run in separate processes with minimal host exposure.
            </p>

            <dl className="architecture-points">
              <div>
                <dt>
                  <Icon name="shield" size={16} />
                  <span>Attested amd64 &amp; arm64 releases</span>
                </dt>
                <dd>
                  The installer checks GitHub build attestations on both linux/amd64 and linux/arm64 releases before starting services.
                </dd>
              </div>
              <div>
                <dt>
                  <Icon name="key" size={16} />
                  <span>Encrypted secrets &amp; redacted archives</span>
                </dt>
                <dd>
                  Environment variables, Git tokens, alert credentials, and S3/R2 keys stay sealed with AES-256-GCM while 7-day logs scrub secrets on disk.
                </dd>
              </div>
              <div>
                <dt>
                  <Icon name="hard-drive" size={16} />
                  <span>Candidate-verified restores &amp; Trivy scans</span>
                </dt>
                <dd>
                  Database restores validate dumps in an isolated candidate container before switching traffic, while Trivy flags image CVEs automatically.
                </dd>
              </div>
            </dl>
          </div>

          <ArchitectureDiagram />
        </div>
      </section>

      <PricingSection />

      <section className="install-section shell" id="install">
        <div className="install-card">
          <div className="install-head">
            <div>
              <span className="eyebrow">SELF-HOSTED INSTALL</span>
              <h2>Up and running in one command.</h2>
              <p>
                Run the installer on Ubuntu or Debian as root. Read the script first or inspect the source repository before running it.
              </p>
            </div>
            <a className="button button-secondary button-sm" href="/install.sh">
              <Icon name="terminal" size={15} />
              <span>Read install.sh</span>
            </a>
          </div>

          <CopyCommand variant="terminal" />

          <div className="install-specs">
            <div>
              <span>Target OS</span>
              <strong>Ubuntu / Debian Linux</strong>
            </div>
            <div>
              <span>Architectures</span>
              <strong>linux/amd64 &amp; linux/arm64</strong>
            </div>
            <div>
              <span>Runtime</span>
              <strong>Single-server Docker Swarm</strong>
            </div>
            <div>
              <span>License</span>
              <strong>PolyForm Noncommercial + Pro/Business</strong>
            </div>
          </div>
        </div>

        <div className="quickstart-block" id="quickstart">
          <div className="section-intro section-intro-split">
            <div>
              <span className="eyebrow">QUICKSTART</span>
              <h2>Three steps to your first live service.</h2>
            </div>
            <a
              className="text-link"
              href="/docs"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/docs');
              }}
            >
              <span>Read operator docs</span>
              <Icon name="arrow" size={15} />
            </a>
          </div>

          <div className="quickstart-grid">
            {QUICKSTART_STEPS.map((item) => (
              <article className="quickstart-card" key={item.step}>
                <span className="quickstart-step">{item.step}</span>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </article>
            ))}
          </div>
        </div>

        <div className="status-banner" id="status">
          <div className="status-banner-badge">
            <Icon name="git" size={15} />
            <span>CURRENT RELEASE · v0.1.0</span>
          </div>
          <p>
            Servus is in active beta for linux/amd64 and linux/arm64 single-server Docker Swarm hosts. Verify backups and alerts on a staging VPS before migrating mission-critical workloads. Browse the 20 starter stacks at{' '}
            <a href={BLUEPRINTS_ORIGIN} target="_blank" rel="noreferrer">
              blueprints.servus.run
            </a>{' '}
            or read the code on{' '}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
            .
          </p>
        </div>
      </section>

      <section className="closing-section shell">
        <div className="closing-card">
          <span className="eyebrow">READY WHEN YOUR SERVER IS</span>
          <h2>Own the hardware. Keep a calm deploy flow.</h2>
          <p>Install Servus on your VPS or inspect the codebase on GitHub.</p>
          <div className="hero-actions">
            <a className="button button-primary" href="#install">
              <span>Install Servus</span>
              <Icon name="arrow" size={16} />
            </a>
            <a className="button button-secondary" href={REPO_URL} target="_blank" rel="noreferrer">
              <Icon name="github" size={16} />
              <span>Explore repository</span>
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}

function App() {
  const [route, setRoute] = useState<WebsiteRoute>(() => resolveRoute(window.location.pathname));
  const [theme, setTheme] = useState<ThemeScheme>(getInitialTheme);

  useEffect(() => {
    applyThemeToRoot(theme);
  }, [theme]);

  useEffect(() => {
    const onPopState = () => setRoute(resolveRoute(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (path: string, hash?: string) => {
    const nextUrl = hash ? `${path}${hash}` : path;
    window.history.pushState({}, '', nextUrl);
    const resolved = resolveRoute(path);
    setRoute(resolved);
    if (hash) {
      requestAnimationFrame(() => {
        const el = document.querySelector(hash);
        el?.scrollIntoView();
      });
    } else {
      window.scrollTo({ top: 0 });
    }
  };

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <SiteHeader
        route={route}
        onNavigate={navigate}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {route === 'home' ? (
        <HomePage onNavigate={navigate} />
      ) : route === 'docs' ? (
        <DocsPage onNavigate={navigate} />
      ) : (
        <NotFoundPage onNavigate={navigate} />
      )}

      <footer className="site-footer">
        <div className="shell footer-inner">
          <div className="footer-brand">
            <a
              className="brand-link"
              href="/"
              aria-label="Servus home"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
            >
              <ServusMark size={22} />
              <span>Servus</span>
            </a>
            <p>Self-hosted Docker deployment panel for Linux amd64 &amp; arm64 servers.</p>
          </div>

          <div className="footer-links">
            <a href="/docs" onClick={(e) => { e.preventDefault(); navigate('/docs'); }}>
              Docs
            </a>
            <a href={BLUEPRINTS_ORIGIN} target="_blank" rel="noreferrer">
              Blueprints
            </a>
            <a href={APP_ORIGIN} target="_blank" rel="noreferrer">
              Portal
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a href={RELEASE_URL} target="_blank" rel="noreferrer">
              v0.1.0 Release
            </a>
            <a href="/install.sh">install.sh</a>
            <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
              License
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
