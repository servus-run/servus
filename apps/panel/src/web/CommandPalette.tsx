import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Activity,
  BarChart3,
  Box,
  Database,
  Folder,
  Globe,
  HardDrive,
  Home,
  KeyRound,
  Layers,
  Moon,
  Palette,
  Plus,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Zap,
} from "lucide-react";
import type { SupportedLocale } from "../shared/platform-settings.js";
import type { Project, Service } from "../shared/types.js";
import { api } from "./api.js";
import { composeDisplayMeta, fetchComposeWorkloadsSafe } from "./compose-display.js";
import { LOCALE_OPTIONS, useI18n } from "./i18n.js";
import type { ServiceTab } from "./ServiceFeatures.js";
import { useTheme } from "./theme.js";

type PaletteGroup = "Projects" | "Services" | "Compose" | "Pages" | "Settings" | "Actions";

const GROUP_ORDER: readonly PaletteGroup[] = [
  "Projects",
  "Services",
  "Compose",
  "Pages",
  "Settings",
  "Actions",
];

type PaletteIcon =
  | "home"
  | "actions"
  | "monitor"
  | "security"
  | "settings"
  | "project"
  | "app"
  | "db"
  | "redis"
  | "compose"
  | "theme"
  | "plus"
  | "language"
  | "palette"
  | "account"
  | "instance"
  | "license"
  | "network"
  | "integrations"
  | "backups"
  | "host"
  | "branding";

interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  hint?: string;
  keywords?: string;
  icon: PaletteIcon;
  run: () => void;
}

const SERVICE_SUB_TABS: readonly {
  tab: ServiceTab;
  labelKey: string;
  fallback: string;
  keywords: readonly string[];
}[] = [
  { tab: "logs", labelKey: "service.tab.logs", fallback: "Logs", keywords: ["logs", "log", "logi", "日志"] },
  { tab: "console", labelKey: "service.tab.console", fallback: "Console", keywords: ["console", "terminal", "shell", "exec", "konsola", "控制台"] },
  { tab: "environment", labelKey: "service.tab.environment", fallback: "Environment", keywords: ["env", "environment", "variables", "środowisko", "环境变量"] },
  { tab: "domains", labelKey: "service.tab.domains", fallback: "Domains & Redirects", keywords: ["domains", "domain", "https", "redirects", "domeny", "域名"] },
  { tab: "security", labelKey: "service.tab.security", fallback: "Security", keywords: ["security", "cve", "scan", "bezpieczeństwo", "安全"] },
  { tab: "deployments", labelKey: "service.tab.deployments", fallback: "Deployments", keywords: ["deployments", "deploy", "history", "wdrożenia", "部署"] },
  { tab: "source", labelKey: "service.tab.source", fallback: "Source", keywords: ["source", "git", "build", "źródło", "构建源"] },
  { tab: "scripts", labelKey: "service.tab.scripts", fallback: "Scripts", keywords: ["scripts", "script", "skrypty", "脚本"] },
  { tab: "storage", labelKey: "service.tab.storage", fallback: "Storage", keywords: ["storage", "volumes", "mounts", "magazyn", "存储"] },
  { tab: "backups", labelKey: "service.tab.backups", fallback: "Backups", keywords: ["backups", "backup", "kopie", "备份"] },
  { tab: "resources", labelKey: "service.tab.resources", fallback: "Resources", keywords: ["resources", "cpu", "memory", "zasoby", "资源"] },
];

const SETTINGS_SECTION_ITEMS: readonly {
  id: string;
  hash: string;
  labelKey: string;
  fallbackLabel: string;
  descKey: string;
  fallbackDesc: string;
  icon: PaletteIcon;
  keywords: string;
  adminOnly?: boolean;
}[] = [
  {
    id: "appearance",
    hash: "appearance",
    labelKey: "settings.appearance.title",
    fallbackLabel: "Appearance",
    descKey: "settings.appearance.desc",
    fallbackDesc: "Choose your color mode and interface language for this browser.",
    icon: "palette",
    keywords: "appearance theme dark light language locale",
  },
  {
    id: "account",
    hash: "account-access",
    labelKey: "settings.account.title",
    fallbackLabel: "Account & access",
    descKey: "settings.account.desc",
    fallbackDesc: "Manage your workspace session, password, two-factor authenticator, API tokens, and project permissions.",
    icon: "account",
    keywords: "account password 2fa totp api tokens permissions",
  },
  {
    id: "instance",
    hash: "instance",
    labelKey: "settings.instance.title",
    fallbackLabel: "Instance & updates",
    descKey: "settings.instance.desc",
    fallbackDesc: "Inspect Docker engine status, host resources, and automatic panel updates.",
    icon: "instance",
    keywords: "instance docker runtime updates version host",
  },
  {
    id: "license",
    hash: "license",
    labelKey: "settings.license.title",
    fallbackLabel: "License & plans",
    descKey: "settings.license.desc",
    fallbackDesc: "Active plan for this server, linked Servus account, and plan comparison.",
    icon: "license",
    keywords: "license plans pro business billing servus",
  },
  {
    id: "network",
    hash: "connectivity",
    labelKey: "settings.network.title",
    fallbackLabel: "Network & HTTPS",
    descKey: "settings.network.desc",
    fallbackDesc: "Configure your Servus panel domain, certificate contact email, and managed TLS ingress.",
    icon: "network",
    keywords: "network domains https tls ingress domain",
    adminOnly: true,
  },
  {
    id: "integrations",
    hash: "integrations",
    labelKey: "settings.integrations.title",
    fallbackLabel: "Integrations & builds",
    descKey: "settings.integrations.desc",
    fallbackDesc: "Connect GitHub repositories, limit concurrent builds, and route threshold or deploy alerts.",
    icon: "integrations",
    keywords: "integrations github alerts webhooks builds",
    adminOnly: true,
  },
  {
    id: "backups",
    hash: "settings-backups",
    labelKey: "settings.backups.title",
    fallbackLabel: "Backups",
    descKey: "settings.backups.desc",
    fallbackDesc: "Manage external backup destinations and create verified control-plane snapshots.",
    icon: "backups",
    keywords: "backups backup storage s3 r2 snapshots",
    adminOnly: true,
  },
  {
    id: "host",
    hash: "host-administration",
    labelKey: "settings.host.title",
    fallbackLabel: "Host administration",
    descKey: "settings.host.desc",
    fallbackDesc: "Inspect Docker disk usage, prune unused artifacts, and review recent host audit events.",
    icon: "host",
    keywords: "host administration disk prune docker events",
    adminOnly: true,
  },
  {
    id: "branding",
    hash: "platform-branding",
    labelKey: "settings.branding.title",
    fallbackLabel: "Branding & localization",
    descKey: "settings.branding.desc",
    fallbackDesc: "Set panel identity, system-wide accent color, default locale, and customize maintenance or error pages.",
    icon: "branding",
    keywords: "branding logo accent color status error maintenance locale",
    adminOnly: true,
  },
];

export function CommandPalette({
  open,
  onClose,
  projects,
  canCreateProject,
  onCreateProject,
}: {
  open: boolean;
  onClose: () => void;
  projects: Project[];
  canCreateProject: boolean;
  onCreateProject: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const keyboardNavRef = useRef(false);
  const navigate = useNavigate();
  const { resolved, toggleTheme } = useTheme();
  const { locale, setLocale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const serviceQueries = useQueries({
    queries: projects.map((project) => ({
      queryKey: ["services", project.id],
      queryFn: () => api<Service[]>(`/projects/${project.id}/services`),
      enabled: open,
      staleTime: 10_000,
    })),
  });

  const composeQueries = useQueries({
    queries: projects.map((project) => ({
      queryKey: ["compose-project", project.id],
      queryFn: ({ signal }) => fetchComposeWorkloadsSafe(project.id, signal),
      enabled: open,
      staleTime: 10_000,
      retry: false,
    })),
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      keyboardNavRef.current = false;
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback click-outside dismissal for browsers without native closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open || "closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onClose();
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [open, onClose]);

  const orderedItems = useMemo<PaletteItem[]>(() => {
    const needle = query.trim().toLowerCase();
    const all: PaletteItem[] = [
      {
        id: "page-dashboard",
        group: "Pages",
        label: t("nav.overview", "Overview"),
        hint: t("cmd.overviewHint", "Overview of projects & server telemetry"),
        keywords: "overview dashboard home",
        icon: "home",
        run: () => void navigate({ to: "/" }),
      },
      {
        id: "page-activity",
        group: "Pages",
        label: t("nav.activity", "Activity"),
        hint: t("activity.subtitle", "Recent deployments and operations"),
        keywords: "activity actions operations deployments",
        icon: "actions",
        run: () => void navigate({ to: "/activity" }),
      },
      {
        id: "page-monitor",
        group: "Pages",
        label: `${t("monitor.title", "Monitor")} - ${t("monitor.services", "Services")}`,
        hint: t("cmd.monitorServicesHint", "Live container CPU, memory & network"),
        keywords: "monitor services cpu memory metrics",
        icon: "monitor",
        run: () => void navigate({ to: "/monitor" }),
      },
      ...(canCreateProject
        ? [
            {
              id: "page-monitor-events",
              group: "Pages" as const,
              label: t("cmd.goMonitorEvents", "Monitor - Docker Events"),
              hint: t("cmd.monitorEventsHint", "Live Docker runtime event stream"),
              keywords: "monitor docker events stream",
              icon: "monitor" as const,
              run: () => void navigate({ to: "/monitor", search: { tab: "events" } as never }),
            },
            {
              id: "page-monitor-storage",
              group: "Pages" as const,
              label: t("cmd.goMonitorStorage", "Monitor - Storage"),
              hint: t("cmd.monitorStorageHint", "Service volumes & disk usage breakdown"),
              keywords: "monitor storage disk volumes",
              icon: "monitor" as const,
              run: () => void navigate({ to: "/monitor", search: { tab: "storage" } as never }),
            },
          ]
        : []),
      {
        id: "page-security",
        group: "Pages",
        label: t("nav.security", "Security"),
        hint: t("security.subtitle", "Container CVE audits & fleet posture"),
        keywords: "security cve vulnerabilities",
        icon: "security",
        run: () => void navigate({ to: "/security" }),
      },
      {
        id: "page-settings",
        group: "Pages",
        label: t("nav.settings", "Settings"),
        hint: t("settings.appearance.desc", "Choose your color mode and interface language for this browser."),
        keywords: "settings preferences configuration",
        icon: "settings",
        run: () => void navigate({ to: "/settings" }),
      },
    ];

    for (const sec of SETTINGS_SECTION_ITEMS) {
      if (sec.adminOnly && !canCreateProject) continue;
      all.push({
        id: `settings-${sec.id}`,
        group: "Settings",
        label: t(sec.labelKey, sec.fallbackLabel),
        hint: t(sec.descKey, sec.fallbackDesc),
        keywords: `${sec.keywords} #${sec.hash} #${sec.id}`,
        icon: sec.icon,
        run: () => void navigate({ to: "/settings", hash: sec.hash }),
      });
    }

    for (const project of projects) {
      all.push({
        id: `project-${project.id}`,
        group: "Projects",
        label: project.name,
        hint: t("cmd.openProject", "Open project"),
        icon: "project",
        run: () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } }),
      });
    }

    const indexedServices: Array<{ project: Project; service: Service }> = [];
    projects.forEach((project, idx) => {
      const raw = serviceQueries[idx]?.data;
      const services = Array.isArray(raw) ? raw : [];
      for (const service of services) {
        indexedServices.push({ project, service });
        all.push({
          id: `service-${service.id}`,
          group: "Services",
          label: `${project.name} / ${service.name}`,
          hint: `${service.kind ?? "app"} · ${service.state}`,
          keywords: `${service.hostname ?? ""} ${service.image} ${service.kind ?? "app"}`,
          icon: service.kind === "redis" ? "redis" : service.kind && service.kind !== "app" ? "db" : "app",
          run: () => void navigate({ to: "/services/$serviceId", params: { serviceId: service.id } }),
        });
      }
    });

    projects.forEach((project, idx) => {
      const raw = composeQueries[idx]?.data;
      const workloads = Array.isArray(raw) ? raw : [];
      for (const workload of workloads) {
        const meta = composeDisplayMeta(workload);
        all.push({
          id: `compose-${workload.id}`,
          group: "Compose",
          label: `${project.name} / ${workload.name}`,
          hint: `${meta.kindLabel} · ${workload.state}`,
          keywords: [
            workload.name,
            project.name,
            "compose",
            "stack",
            ...(workload.services ?? []).map((svc) => `${svc.name} ${svc.image ?? ""} ${svc.kind}`),
            ...workload.domains.map((d) => d.hostname),
          ].join(" "),
          icon: "compose",
          run: () =>
            void navigate({
              to: "/projects/$projectId",
              params: { projectId: project.id },
              search: { tab: "compose", workload: workload.id },
            }),
        });
      }
    });

    if (canCreateProject) {
      all.push({
        id: "action-new-project",
        group: "Actions",
        label: t("cmd.createProject", "Create new project"),
        hint: t("cmd.createProjectHint", "Add a new project workspace"),
        keywords: "new create project",
        icon: "plus",
        run: onCreateProject,
      });
    }

    all.push({
      id: "action-theme",
      group: "Actions",
      label: resolved === "dark" ? t("theme.switchToLight", "Switch to light mode") : t("theme.switchToDark", "Switch to dark mode"),
      hint: t("cmd.switchThemeHint", "Change appearance theme"),
      keywords: "theme dark light mode appearance",
      icon: "theme",
      run: toggleTheme,
    });

    const nextLocale: SupportedLocale = locale === "en" ? "pl" : locale === "pl" ? "zh-CN" : "en";
    const currentOpt = LOCALE_OPTIONS.find((opt) => opt.value === locale) ?? LOCALE_OPTIONS[0]!;
    const nextOpt = LOCALE_OPTIONS.find((opt) => opt.value === nextLocale) ?? LOCALE_OPTIONS[0]!;
    all.push({
      id: "action-language",
      group: "Actions",
      label: t("cmd.switchLanguage", "Switch UI language"),
      hint: `${currentOpt.label} -> ${nextOpt.label}`,
      keywords: "language locale i18n english polski chinese",
      icon: "language",
      run: () => setLocale(nextLocale),
    });

    let matched = needle
      ? all.filter((item) => {
          const groupLabel = t(`cmd.group.${item.group.toLowerCase()}`, item.group);
          return `${item.label} ${item.hint ?? ""} ${item.keywords ?? ""} ${item.group} ${groupLabel}`
            .toLowerCase()
            .includes(needle);
        })
      : all;

    // Quick-jump service sub-tabs when query contains ":" or matches a service tab keyword
    if (needle && indexedServices.length > 0) {
      const subTabItems: PaletteItem[] = [];
      const colonIdx = needle.indexOf(":");
      if (colonIdx !== -1) {
        const svcPart = needle.slice(0, colonIdx).trim();
        const tabPart = needle.slice(colonIdx + 1).trim();
        for (const { project, service } of indexedServices) {
          const svcMatch =
            !svcPart || `${project.name} ${service.name} ${service.kind ?? "app"}`.toLowerCase().includes(svcPart);
          if (!svcMatch) continue;
          for (const sub of SERVICE_SUB_TABS) {
            const tabLabel = t(sub.labelKey, sub.fallback);
            const tabMatch =
              !tabPart ||
              tabLabel.toLowerCase().includes(tabPart) ||
              sub.tab.includes(tabPart) ||
              sub.keywords.some((kw) => kw.includes(tabPart));
            if (!tabMatch) continue;
            subTabItems.push({
              id: `service-tab-${service.id}-${sub.tab}`,
              group: "Services",
              label: `${project.name} / ${service.name} - ${tabLabel}`,
              hint: t("cmd.openServiceTab", "Open service section"),
              icon: service.kind === "redis" ? "redis" : service.kind && service.kind !== "app" ? "db" : "app",
              run: () =>
                void navigate({
                  to: "/services/$serviceId",
                  params: { serviceId: service.id },
                  search: { tab: sub.tab },
                }),
            });
            if (subTabItems.length >= 24) break;
          }
          if (subTabItems.length >= 24) break;
        }
      } else {
        const tokens = needle.split(/\s+/).filter(Boolean);
        const tabToken = tokens.find((tok) =>
          SERVICE_SUB_TABS.some(
            (sub) =>
              sub.keywords.some((kw) => kw === tok || (tok.length >= 3 && kw.startsWith(tok))) ||
              t(sub.labelKey, sub.fallback).toLowerCase() === tok,
          ),
        );
        if (tabToken) {
          const matchingTabs = SERVICE_SUB_TABS.filter(
            (sub) =>
              sub.keywords.some((kw) => kw === tabToken || (tabToken.length >= 3 && kw.startsWith(tabToken))) ||
              t(sub.labelKey, sub.fallback).toLowerCase() === tabToken,
          );
          const remainingTokens = tokens.filter((tok) => tok !== tabToken);
          for (const { project, service } of indexedServices) {
            const svcHaystack = `${project.name} ${service.name} ${service.kind ?? "app"}`.toLowerCase();
            if (!remainingTokens.every((tok) => svcHaystack.includes(tok))) continue;
            for (const sub of matchingTabs) {
              const tabLabel = t(sub.labelKey, sub.fallback);
              subTabItems.push({
                id: `service-tab-${service.id}-${sub.tab}`,
                group: "Services",
                label: `${project.name} / ${service.name} - ${tabLabel}`,
                hint: t("cmd.openServiceTab", "Open service section"),
                icon: service.kind === "redis" ? "redis" : service.kind && service.kind !== "app" ? "db" : "app",
                run: () =>
                  void navigate({
                    to: "/services/$serviceId",
                    params: { serviceId: service.id },
                    search: { tab: sub.tab },
                  }),
              });
              if (subTabItems.length >= 24) break;
            }
            if (subTabItems.length >= 24) break;
          }
        }
      }
      if (subTabItems.length > 0) {
        matched = [...matched, ...subTabItems];
      }
    }

    return GROUP_ORDER.flatMap((group) => matched.filter((item) => item.group === group));
  }, [projects, serviceQueries, composeQueries, query, navigate, canCreateProject, onCreateProject, resolved, toggleTheme, locale, setLocale, t]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    setSelectedIndex((idx) => (orderedItems.length === 0 ? 0 : Math.min(idx, orderedItems.length - 1)));
  }, [orderedItems.length]);

  useEffect(() => {
    if (!open || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    itemRefs.current[selectedIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, selectedIndex]);

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const renderIcon = (kind: PaletteIcon) => {
    switch (kind) {
      case "home": return <Home size={15} aria-hidden="true" />;
      case "actions": return <Activity size={15} aria-hidden="true" />;
      case "monitor": return <BarChart3 size={15} aria-hidden="true" />;
      case "security": return <ShieldCheck size={15} aria-hidden="true" />;
      case "settings": return <Settings size={15} aria-hidden="true" />;
      case "project": return <Folder size={15} aria-hidden="true" />;
      case "db": return <Database size={15} aria-hidden="true" />;
      case "redis": return <Zap size={15} aria-hidden="true" />;
      case "compose": return <Layers size={15} aria-hidden="true" />;
      case "plus": return <Plus size={15} aria-hidden="true" />;
      case "language": return <Globe size={15} aria-hidden="true" />;
      case "palette": return <Palette size={15} aria-hidden="true" />;
      case "account": return <ShieldCheck size={15} aria-hidden="true" />;
      case "instance": return <Server size={15} aria-hidden="true" />;
      case "license": return <KeyRound size={15} aria-hidden="true" />;
      case "network": return <Globe size={15} aria-hidden="true" />;
      case "integrations": return <Layers size={15} aria-hidden="true" />;
      case "backups": return <Database size={15} aria-hidden="true" />;
      case "host": return <HardDrive size={15} aria-hidden="true" />;
      case "branding": return <SlidersHorizontal size={15} aria-hidden="true" />;
      case "theme": return resolved === "dark" ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />;
      default: return <Box size={15} aria-hidden="true" />;
    }
  };

  const placeholderText = t("cmd.placeholder", "Search projects, services, pages, settings...");

  return (
    <dialog
      ref={dialogRef}
      className="sv-cmd-dialog"
      aria-label={t("nav.quickSearch", "Quick Search")}
      onClose={onClose}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      {open ? (
        <div className="sv-cmd-surface">
          <div className="sv-cmd-input-row">
            <Search size={16} aria-hidden="true" className="sv-cmd-search-icon" />
            <input
              ref={inputRef}
              type="search"
              className="sv-cmd-input"
              placeholder={placeholderText}
              aria-label={placeholderText}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  keyboardNavRef.current = true;
                  setSelectedIndex((idx) => (orderedItems.length ? (idx + 1) % orderedItems.length : 0));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  keyboardNavRef.current = true;
                  setSelectedIndex((idx) => (orderedItems.length ? (idx - 1 + orderedItems.length) % orderedItems.length : 0));
                } else if (event.key === "Enter") {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  executeItem(orderedItems[selectedIndex]);
                }
              }}
            />
            <kbd className="sv-kbd">ESC</kbd>
          </div>

          <div className="sv-cmd-list" role="listbox" aria-label={t("nav.quickSearch", "Quick Search")}>
            {orderedItems.length === 0 ? (
              <div className="sv-cmd-empty">{t("cmd.empty", "No matching projects, services, or commands.")}</div>
            ) : (
              GROUP_ORDER.map((group) => {
                const groupItems = orderedItems.filter((item) => item.group === group);
                if (!groupItems.length) return null;
                const groupLabel = t(`cmd.group.${group.toLowerCase()}`, group);
                return (
                  <div key={group} className="sv-cmd-group">
                    <div className="sv-cmd-group-label">{groupLabel}</div>
                    {groupItems.map((item) => {
                      const flatIndex = orderedItems.indexOf(item);
                      const active = flatIndex === selectedIndex;
                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            itemRefs.current[flatIndex] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`sv-cmd-item ${active ? "is-active" : ""}`}
                          onMouseEnter={() => {
                            keyboardNavRef.current = false;
                            setSelectedIndex(flatIndex);
                          }}
                          onClick={() => executeItem(item)}
                        >
                          <span className="sv-cmd-item-icon">{renderIcon(item.icon)}</span>
                          <span className="sv-cmd-item-main">
                            <strong>{item.label}</strong>
                            {item.hint ? <small>{item.hint}</small> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
