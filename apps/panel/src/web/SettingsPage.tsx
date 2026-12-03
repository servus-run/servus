import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  CircleAlert,
  Database,
  Globe2,
  HardDrive,
  Layers,
  Palette,
  Server,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { RuntimeStatus, SessionResponse } from "../shared/types.js";
import { errorMessage } from "./api.js";
import { AppearanceSettings } from "./theme.js";
import { HostMetricsCard } from "./HostMetricsCard.js";
import { UpdateSettings } from "./UpdateSettings.js";
import { HostDomainSettings } from "./HostDomainSettings.js";
import { HttpsSettings } from "./HttpsSettings.js";
import { GithubSettings } from "./GithubSettings.js";
import { AlertsSettings } from "./AlertsSettings.js";
import { BuildConcurrencySettings } from "./BuildConcurrencySettings.js";
import { BackupStorageSettings } from "./BackupStorageSettings.js";
import { InstallationBackupSettings } from "./InstallationBackupSettings.js";
import { HostAdminPanel } from "./HostAdminPanel.js";
import { PlatformSettings } from "./PlatformSettings.js";
import { LocalPasswordSettings } from "./LocalPassword.js";
import { TwoFactorSettings } from "./TwoFactorSettings.js";
import { ApiTokenSettings } from "./ApiTokenSettings.js";
import { ProjectAccess } from "./ProjectAccess.js";
import { DetailList, DetailRow, SettingsSection, StatusPill } from "./ui/index.js";

export type SettingsCategoryId =
  | "appearance"
  | "account"
  | "instance"
  | "network"
  | "integrations"
  | "backups"
  | "host"
  | "branding";

interface SettingsCategoryDef {
  id: SettingsCategoryId;
  group: "user" | "server";
  hash: string;
  label: string;
  title: string;
  description: string;
  adminOnly?: boolean;
  icon: ReactNode;
}

const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  {
    id: "appearance",
    group: "user",
    hash: "appearance",
    label: "Appearance",
    title: "Appearance",
    description: "Choose your color mode and interface language for this browser.",
    icon: <Palette size={15} aria-hidden="true" />,
  },
  {
    id: "account",
    group: "user",
    hash: "account-access",
    label: "Account & access",
    title: "Account & access",
    description: "Manage your workspace session, password, two-factor authenticator, API tokens, and project permissions.",
    icon: <ShieldCheck size={15} aria-hidden="true" />,
  },
  {
    id: "instance",
    group: "server",
    hash: "instance",
    label: "Instance",
    title: "Instance & updates",
    description: "Inspect Docker engine status, host resources, and automatic panel updates.",
    icon: <Server size={15} aria-hidden="true" />,
  },
  {
    id: "network",
    group: "server",
    hash: "connectivity",
    label: "Network & HTTPS",
    title: "Network & HTTPS",
    description: "Configure your Servus panel domain, certificate contact email, and managed TLS ingress.",
    adminOnly: true,
    icon: <Globe2 size={15} aria-hidden="true" />,
  },
  {
    id: "integrations",
    group: "server",
    hash: "integrations",
    label: "Integrations & builds",
    title: "Integrations & builds",
    description: "Connect GitHub repositories, limit concurrent builds, and route threshold or deploy alerts.",
    adminOnly: true,
    icon: <Layers size={15} aria-hidden="true" />,
  },
  {
    id: "backups",
    group: "server",
    hash: "settings-backups",
    label: "Backups",
    title: "Backups",
    description: "Manage external backup destinations and create verified control-plane snapshots.",
    adminOnly: true,
    icon: <Database size={15} aria-hidden="true" />,
  },
  {
    id: "host",
    group: "server",
    hash: "host-administration",
    label: "Host",
    title: "Host administration",
    description: "Inspect Docker disk usage, prune unused artifacts, and review recent host audit events.",
    adminOnly: true,
    icon: <HardDrive size={15} aria-hidden="true" />,
  },
  {
    id: "branding",
    group: "server",
    hash: "platform-branding",
    label: "Branding",
    title: "Branding & localization",
    description: "Set panel identity, system-wide accent color, default locale, and customize maintenance or error pages.",
    adminOnly: true,
    icon: <SlidersHorizontal size={15} aria-hidden="true" />,
  },
];

const HASH_TO_CATEGORY: Record<string, SettingsCategoryId> = {
  appearance: "appearance",
  "account-access": "account",
  "api-tokens": "account",
  "project-access": "account",
  instance: "instance",
  updates: "instance",
  connectivity: "network",
  "host-domain": "network",
  "https-settings": "network",
  integrations: "integrations",
  "github-connection": "integrations",
  "build-concurrency": "integrations",
  "alerts-settings": "integrations",
  "settings-backups": "backups",
  "backup-storage": "backups",
  "installation-backups": "backups",
  "host-administration": "host",
  "platform-branding": "branding",
};

const SUB_ANCHORS = new Set([
  "updates",
  "host-domain",
  "https-settings",
  "github-connection",
  "build-concurrency",
  "alerts-settings",
  "backup-storage",
  "installation-backups",
  "api-tokens",
  "project-access",
]);

function cleanHash(raw: string | undefined): string {
  return (raw ?? "").replace(/^#/, "").trim();
}

function resolveCategory(rawHash: string | undefined, admin: boolean): SettingsCategoryId {
  const key = cleanHash(rawHash);
  const mapped = HASH_TO_CATEGORY[key];
  if (!mapped) return "appearance";
  const def = SETTINGS_CATEGORIES.find((cat) => cat.id === mapped);
  if (!def || (def.adminOnly && !admin)) return "appearance";
  return mapped;
}

export interface SettingsPageProps {
  user: SessionResponse["user"];
  runtime: {
    data?: RuntimeStatus;
    isPending: boolean;
    error: unknown;
  };
}

export function SettingsPage({ user, runtime }: SettingsPageProps) {
  const admin = user.role === "admin";
  const navigate = useNavigate();
  const routerHash = useRouterState({ select: (state) => state.location.hash });
  const hashKey = cleanHash(routerHash);
  const activeCategory = resolveCategory(hashKey, admin);

  // Sync non-router hashchange jumps (e.g. external <a href="#...">) into router state
  useEffect(() => {
    const onHashChange = () => {
      const next = cleanHash(window.location.hash);
      if (next !== cleanHash(routerHash)) {
        void navigate({ to: "/settings", hash: next || undefined, replace: true, resetScroll: false });
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [navigate, routerHash]);

  // Scroll to targeted sub-card anchor (e.g. #updates, #backup-storage, #github-connection)
  useEffect(() => {
    if (!SUB_ANCHORS.has(hashKey)) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(hashKey)?.scrollIntoView({ behavior: "auto", block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeCategory, hashKey]);

  const visibleCategories = SETTINGS_CATEGORIES.filter((cat) => !cat.adminOnly || admin);
  const userCategories = visibleCategories.filter((cat) => cat.group === "user");
  const serverCategories = visibleCategories.filter((cat) => cat.group === "server");
  const current = visibleCategories.find((cat) => cat.id === activeCategory) ?? visibleCategories[0]!;
  const mobileNavRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const activeLink = mobileNavRef.current?.querySelector<HTMLElement>('a[aria-current="page"]');
    activeLink?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [current.id]);

  const selectCategory = (event: MouseEvent<HTMLAnchorElement>, cat: SettingsCategoryDef) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    void navigate({ to: "/settings", hash: cat.hash, resetScroll: false });
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  return (
    <div className="sv-dual-layout">
      <aside className="sv-context-sidebar" aria-label="Settings menu">
        <div className="sv-context-section-head">
          <span>User</span>
        </div>
        <nav className="sv-context-nav" aria-label="Settings sections">
          {userCategories.map((cat) => {
            const isActive = current.id === cat.id;
            return (
              <a
                key={cat.id}
                href={`#${cat.hash}`}
                aria-current={isActive ? "page" : undefined}
                onClick={(event) => selectCategory(event, cat)}
              >
                <span className="sv-context-nav-label">
                  {cat.icon}
                  <span>{cat.label}</span>
                </span>
              </a>
            );
          })}

          <div className="sv-context-section-head" style={{ marginTop: 12 }}>
            <span>Server</span>
          </div>

          {serverCategories.map((cat) => {
            const isActive = current.id === cat.id;
            return (
              <a
                key={cat.id}
                href={`#${cat.hash}`}
                aria-current={isActive ? "page" : undefined}
                onClick={(event) => selectCategory(event, cat)}
              >
                <span className="sv-context-nav-label">
                  {cat.icon}
                  <span>{cat.label}</span>
                </span>
              </a>
            );
          })}
        </nav>
      </aside>

      <div className="sv-context-sheet">
        <div className="sv-context-sheet-inner settings-page">
          <nav ref={mobileNavRef} className="sv-settings-mobile-nav" aria-label="Settings categories">
            {visibleCategories.map((cat) => {
              const isActive = current.id === cat.id;
              return (
                <a
                  key={cat.id}
                  href={`#${cat.hash}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={(event) => selectCategory(event, cat)}
                >
                  {cat.icon}
                  <span>{cat.label}</span>
                </a>
              );
            })}
          </nav>

          <section
            className="sv-settings-category"
            id={current.hash}
            aria-labelledby={`settings-${current.id}-heading`}
          >
            <header className="sv-settings-category-head">
              <div className="sv-settings-breadcrumb">
                <h1>Settings</h1>
                <span className="sv-settings-slash" aria-hidden="true">/</span>
                <h2 id={`settings-${current.id}-heading`}>{current.title}</h2>
              </div>
              <p>{current.description}</p>
            </header>

            {current.id === "appearance" ? <AppearanceSettings /> : null}

            {current.id === "account" ? (
              <>
                <SettingsSection
                  title="Workspace access"
                  icon={<ShieldCheck size={16} aria-hidden="true" />}
                  actions={
                    <StatusPill tone={admin ? "accent" : "neutral"}>
                      <span className="capitalize">{user.role}</span>
                    </StatusPill>
                  }
                  compactHeader
                >
                  <DetailList>
                    <DetailRow label="Signed in as" value={user.email} />
                    <DetailRow label="Role" value={<span className="capitalize">{user.role}</span>} />
                  </DetailList>
                </SettingsSection>
                <LocalPasswordSettings />
                <TwoFactorSettings />
                <ApiTokenSettings canCreateProject={admin} />
                {admin ? <ProjectAccess /> : null}
              </>
            ) : null}

            {current.id === "instance" ? (
              <>
                {runtime.error ? (
                  <div className="error-notice" role="alert">
                    <CircleAlert size={16} aria-hidden="true" />
                    <span>{errorMessage(runtime.error)}</span>
                  </div>
                ) : null}
                <div className={admin ? "instance-grid" : "settings-group"}>
                  <SettingsSection
                    title="Docker runtime"
                    icon={<Server size={16} aria-hidden="true" />}
                    actions={
                      <StatusPill
                        tone={
                          runtime.isPending
                            ? "neutral"
                            : runtime.data?.online
                              ? "success"
                              : "danger"
                        }
                      >
                        {runtime.isPending
                          ? "Checking"
                          : runtime.data?.online
                            ? "Connected"
                            : "Offline"}
                      </StatusPill>
                    }
                    compactHeader
                  >
                    <DetailList>
                      <DetailRow
                        label="Connection"
                        value={
                          runtime.isPending
                            ? "Checking"
                            : runtime.data?.online
                              ? "Connected"
                              : "Offline"
                        }
                      />
                      <DetailRow
                        label="Engine version"
                        mono
                        value={runtime.data?.engineVersion ?? "Unavailable"}
                      />
                      <DetailRow label="CPUs" value={runtime.data?.cpus ?? "Unavailable"} />
                      <DetailRow
                        label="Memory capacity"
                        value={
                          runtime.data?.memoryBytes
                            ? `${(runtime.data.memoryBytes / 1024 ** 3).toFixed(1)} GiB`
                            : "Unavailable"
                        }
                      />
                      <DetailRow
                        label="Swarm state"
                        value={runtime.data?.swarmState ?? "Unavailable"}
                      />
                      <DetailRow
                        label="HTTP ingress port"
                        mono
                        value={runtime.data?.ingressPort ?? 18080}
                      />
                    </DetailList>
                    {runtime.data?.error ? (
                      <div className="error-notice" style={{ marginTop: 14 }}>
                        <CircleAlert size={16} aria-hidden="true" />
                        <span>{runtime.data.error}</span>
                      </div>
                    ) : null}
                  </SettingsSection>
                  {admin ? <HostMetricsCard /> : null}
                </div>
                {admin ? <UpdateSettings /> : null}
              </>
            ) : null}

            {current.id === "network" && admin ? (
              <>
                <HostDomainSettings />
                <HttpsSettings
                  configured={runtime.data?.httpsConfigured === true}
                  access={runtime.data?.httpsAccess}
                  recoveryRequired={runtime.data?.ingressRecoveryRequired === true}
                  busy={runtime.data?.ingressBusy === true}
                />
              </>
            ) : null}

            {current.id === "integrations" && admin ? (
              <>
                <GithubSettings />
                <BuildConcurrencySettings />
                <AlertsSettings />
              </>
            ) : null}

            {current.id === "backups" && admin ? (
              <>
                <BackupStorageSettings />
                <InstallationBackupSettings userId={user.id} />
              </>
            ) : null}

            {current.id === "host" && admin ? <HostAdminPanel /> : null}

            {current.id === "branding" && admin ? <PlatformSettings /> : null}
          </section>
        </div>
      </div>
    </div>
  );
}
