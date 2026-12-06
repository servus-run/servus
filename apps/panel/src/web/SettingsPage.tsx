import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  CircleAlert,
  Database,
  Globe2,
  HardDrive,
  KeyRound,
  Layers,
  Palette,
  Server,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { RuntimeStatus, SessionResponse } from "../shared/types.js";
import { errorMessage } from "./api.js";
import { useI18n } from "./i18n.js";
import { AppearanceSettings } from "./theme.js";
import { HostMetricsCard } from "./HostMetricsCard.js";
import { LicenseSettings } from "./LicenseSettings.js";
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
  | "license"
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
  labelKey?: string;
  title: string;
  titleKey?: string;
  description: string;
  descriptionKey?: string;
  adminOnly?: boolean;
  icon: ReactNode;
}

const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  {
    id: "appearance",
    group: "user",
    hash: "appearance",
    label: "Appearance",
    labelKey: "settings.appearance.label",
    title: "Appearance",
    titleKey: "settings.appearance.title",
    description: "Choose your color mode and interface language for this browser.",
    descriptionKey: "settings.appearance.desc",
    icon: <Palette size={15} aria-hidden="true" />,
  },
  {
    id: "account",
    group: "user",
    hash: "account-access",
    label: "Account & access",
    labelKey: "settings.account.label",
    title: "Account & access",
    titleKey: "settings.account.title",
    description: "Manage your workspace session, password, two-factor authenticator, API tokens, and project permissions.",
    descriptionKey: "settings.account.desc",
    icon: <ShieldCheck size={15} aria-hidden="true" />,
  },
  {
    id: "instance",
    group: "server",
    hash: "instance",
    label: "Instance",
    labelKey: "settings.instance.label",
    title: "Instance & updates",
    titleKey: "settings.instance.title",
    description: "Inspect Docker engine status, host resources, and automatic panel updates.",
    descriptionKey: "settings.instance.desc",
    icon: <Server size={15} aria-hidden="true" />,
  },
  {
    id: "license",
    group: "server",
    hash: "license",
    label: "License",
    labelKey: "settings.license",
    title: "License & plans",
    titleKey: "settings.license.title",
    description: "Active plan for this server, linked Servus account, and plan comparison.",
    descriptionKey: "settings.license.desc",
    icon: <KeyRound size={15} aria-hidden="true" />,
  },
  {
    id: "network",
    group: "server",
    hash: "connectivity",
    label: "Network & HTTPS",
    labelKey: "settings.network.label",
    title: "Network & HTTPS",
    titleKey: "settings.network.title",
    description: "Configure your Servus panel domain, certificate contact email, and managed TLS ingress.",
    descriptionKey: "settings.network.desc",
    adminOnly: true,
    icon: <Globe2 size={15} aria-hidden="true" />,
  },
  {
    id: "integrations",
    group: "server",
    hash: "integrations",
    label: "Integrations & builds",
    labelKey: "settings.integrations.label",
    title: "Integrations & builds",
    titleKey: "settings.integrations.title",
    description: "Connect GitHub repositories, limit concurrent builds, and route threshold or deploy alerts.",
    descriptionKey: "settings.integrations.desc",
    adminOnly: true,
    icon: <Layers size={15} aria-hidden="true" />,
  },
  {
    id: "backups",
    group: "server",
    hash: "settings-backups",
    label: "Backups",
    labelKey: "settings.backups.label",
    title: "Backups",
    titleKey: "settings.backups.title",
    description: "Manage external backup destinations and create verified control-plane snapshots.",
    descriptionKey: "settings.backups.desc",
    adminOnly: true,
    icon: <Database size={15} aria-hidden="true" />,
  },
  {
    id: "host",
    group: "server",
    hash: "host-administration",
    label: "Host",
    labelKey: "settings.host.label",
    title: "Host administration",
    titleKey: "settings.host.title",
    description: "Inspect Docker disk usage, prune unused artifacts, and review recent host audit events.",
    descriptionKey: "settings.host.desc",
    adminOnly: true,
    icon: <HardDrive size={15} aria-hidden="true" />,
  },
  {
    id: "branding",
    group: "server",
    hash: "platform-branding",
    label: "Branding",
    labelKey: "settings.branding.label",
    title: "Branding & localization",
    titleKey: "settings.branding.title",
    description: "Set panel identity, system-wide accent color, default locale, and customize maintenance or error pages.",
    descriptionKey: "settings.branding.desc",
    adminOnly: true,
    icon: <SlidersHorizontal size={15} aria-hidden="true" />,
  },
];

const HASH_TO_CATEGORY: Record<string, SettingsCategoryId> = {
  appearance: "appearance",
  account: "account",
  "account-access": "account",
  "api-tokens": "account",
  "project-access": "account",
  instance: "instance",
  updates: "instance",
  license: "license",
  "license-account": "license",
  "license-capabilities": "license",
  "license-plans": "license",
  network: "network",
  connectivity: "network",
  "host-domain": "network",
  "https-settings": "network",
  integrations: "integrations",
  "github-connection": "integrations",
  "build-concurrency": "integrations",
  "alerts-settings": "integrations",
  backups: "backups",
  "settings-backups": "backups",
  "backup-storage": "backups",
  "installation-backups": "backups",
  host: "host",
  "host-administration": "host",
  branding: "branding",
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

export function resolveCategory(rawHash: string | undefined, admin: boolean): SettingsCategoryId {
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
  const { t, locale } = useI18n();
  const admin = user.role === "admin";
  const formatNum = (value: number, options?: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(locale, options).format(value);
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

  const visibleCategories = SETTINGS_CATEGORIES.filter((cat) => !cat.adminOnly || admin).map((cat) => ({
    ...cat,
    label: cat.labelKey ? t(cat.labelKey, cat.label) : cat.label,
    title: cat.titleKey ? t(cat.titleKey, cat.title) : cat.title,
    description: cat.descriptionKey ? t(cat.descriptionKey, cat.description) : cat.description,
  }));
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

  const runtimeStatusText = runtime.isPending
    ? t("license.checking", "Checking")
    : runtime.data?.online
      ? t("settings.instance.connected", "Connected")
      : t("telemetry.offline", "Offline");
  const unavailableText = t("license.unavailable", "Unavailable");
  const roleLabel = admin ? t("nav.adminRole", "Administrator") : t("nav.memberRole", "Member");

  return (
    <div className="sv-dual-layout">
      <aside className="sv-context-sidebar" aria-label={t("settings.title", "Settings")}>
        <div className="sv-context-section-head">
          <span>{t("settings.userGroup", "User")}</span>
        </div>
        <nav className="sv-context-nav" aria-label={t("settings.title", "Settings")}>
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
            <span>{t("settings.serverGroup", "Server")}</span>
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
          <nav ref={mobileNavRef} className="sv-settings-mobile-nav" aria-label={t("settings.title", "Settings")}>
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
                <h1>{t("settings.title", "Settings")}</h1>
                <span className="sv-settings-slash" aria-hidden="true">/</span>
                <h2 id={`settings-${current.id}-heading`}>{current.title}</h2>
              </div>
              <p>{current.description}</p>
            </header>

            {current.id === "appearance" ? <AppearanceSettings /> : null}

            {current.id === "account" ? (
              <>
                <SettingsSection
                  title={t("settings.account.workspaceAccess", "Workspace access")}
                  icon={<ShieldCheck size={16} aria-hidden="true" />}
                  actions={
                    <StatusPill tone={admin ? "accent" : "neutral"}>
                      <span>{roleLabel}</span>
                    </StatusPill>
                  }
                  compactHeader
                >
                  <DetailList>
                    <DetailRow label={t("license.signedInAs", "Signed in as")} value={user.email} />
                    <DetailRow label={t("settings.account.role", "Role")} value={<span>{roleLabel}</span>} />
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
                    title={t("settings.instance.dockerRuntime", "Docker runtime")}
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
                        {runtimeStatusText}
                      </StatusPill>
                    }
                    compactHeader
                  >
                    <DetailList>
                      <DetailRow
                        label={t("settings.instance.connection", "Connection")}
                        value={runtimeStatusText}
                      />
                      <DetailRow
                        label={t("settings.instance.engineVersion", "Engine version")}
                        mono
                        value={runtime.data?.engineVersion ?? unavailableText}
                      />
                      <DetailRow
                        label={t("settings.instance.cpus", "CPUs")}
                        value={runtime.data?.cpus != null ? formatNum(runtime.data.cpus) : unavailableText}
                      />
                      <DetailRow
                        label={t("settings.instance.memoryCapacity", "Memory capacity")}
                        value={
                          runtime.data?.memoryBytes
                            ? `${formatNum(runtime.data.memoryBytes / 1024 ** 3, {
                                minimumFractionDigits: 1,
                                maximumFractionDigits: 1,
                              })} GiB`
                            : unavailableText
                        }
                      />
                      <DetailRow
                        label={t("settings.instance.swarmState", "Swarm state")}
                        value={runtime.data?.swarmState ?? unavailableText}
                      />
                      <DetailRow
                        label={t("settings.instance.httpIngressPort", "HTTP ingress port")}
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

            {current.id === "license" ? <LicenseSettings user={user} /> : null}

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
