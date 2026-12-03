import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  DEFAULT_BRANDING,
  LEGACY_DEFAULT_ACCENT_COLORS,
  type PlatformBrandingSettings,
  type SupportedLocale,
} from "../shared/platform-settings.js";
import { api } from "./api.js";
import { applyAccentToRoot, cacheSystemAccent, resolveAccentToken } from "./theme.js";
import { SearchSelect, type SearchSelectOption } from "./ui/index.js";

const SUPPORTED_LOCALES: readonly SupportedLocale[] = ["en", "pl", "zh-CN"];

function isSupportedLocale(value: string | null | undefined): value is SupportedLocale {
  return value === "en" || value === "pl" || value === "zh-CN";
}

const DICTIONARY: Record<SupportedLocale, Record<string, string>> = {
  en: {
    "nav.overview": "Overview",
    "nav.activity": "Activity",
    "nav.monitor": "Monitor",
    "nav.security": "Security",
    "nav.projects": "Projects",
    "nav.services": "Services",
    "nav.settings": "Settings",
    "nav.signOut": "Sign out",
    "nav.quickSearch": "Quick Search",
    "nav.language": "Language",
    "nav.allProjects": "All projects",
    "nav.workspace": "Workspace",
    "nav.updates": "Updates",
    "nav.updateAvailable": "Update available",
    "settings.branding": "Branding, language & status pages",
    "settings.hostAdmin": "Host administration",
    "settings.backups": "Backups",
    "project.tab.services": "Services",
    "project.tab.compose": "Compose",
    "project.tab.templates": "Templates & Modules",
    "project.tab.environment": "Environment & Scripts",
    "project.tab.activity": "Activity",
    "project.tab.migration": "Migration",
    "project.export": "Export project",
    "project.import": "Import project",
    "service.tab.overview": "Overview",
    "service.tab.source": "Source",
    "service.tab.deployments": "Deployments",
    "service.tab.security": "Security",
    "service.tab.environment": "Environment",
    "service.tab.domains": "Domains & Redirects",
    "service.tab.scripts": "Scripts",
    "service.tab.storage": "Storage",
    "service.tab.backups": "Backups",
    "service.tab.resources": "Resources",
    "service.tab.logs": "Logs",
    "service.tab.console": "Console",
    "monitor.title": "Monitor",
    "monitor.services": "Services",
    "monitor.events": "Docker Events",
    "monitor.storage": "Storage",
    "monitor.groupByProject": "Group by project",
    "security.title": "Security",
    "security.scanFleet": "Scan fleet",
    "security.autoScan": "Auto-scan on deploy",
    "security.filter.all": "All",
    "security.filter.atRisk": "At risk",
    "security.filter.clean": "Clean",
    "security.filter.unscanned": "Unscanned",
    "security.filter.eosl": "EOL OS",
    "modules.wordpress": "Managed WordPress",
    "modules.box": "Sandbox Box",
    "common.save": "Save",
    "common.cancel": "Cancel",
    "common.refresh": "Refresh",
    "common.reset": "Reset",
    "common.delete": "Delete",
    "common.close": "Close",
  },
  pl: {
    "nav.overview": "Przegląd",
    "nav.activity": "Aktywność",
    "nav.monitor": "Monitor",
    "nav.security": "Bezpieczeństwo",
    "nav.projects": "Projekty",
    "nav.services": "Usługi",
    "nav.settings": "Ustawienia",
    "nav.signOut": "Wyloguj",
    "nav.quickSearch": "Szybkie szukanie",
    "nav.language": "Język",
    "nav.allProjects": "Wszystkie projekty",
    "nav.workspace": "Przestrzeń robocza",
    "nav.updates": "Aktualizacje",
    "nav.updateAvailable": "Dostępna aktualizacja",
    "settings.branding": "Branding, język i strony błędów",
    "settings.hostAdmin": "Administracja hostem",
    "settings.backups": "Kopie zapasowe",
    "project.tab.services": "Usługi",
    "project.tab.compose": "Compose",
    "project.tab.templates": "Szablony i moduły",
    "project.tab.environment": "Środowisko i skrypty",
    "project.tab.activity": "Aktywność",
    "project.tab.migration": "Migracja",
    "project.export": "Eksportuj projekt",
    "project.import": "Importuj projekt",
    "service.tab.overview": "Przegląd",
    "service.tab.source": "Źródło",
    "service.tab.deployments": "Wdrożenia",
    "service.tab.security": "Bezpieczeństwo",
    "service.tab.environment": "Środowisko",
    "service.tab.domains": "Domeny i przekierowania",
    "service.tab.scripts": "Skrypty",
    "service.tab.storage": "Magazyn",
    "service.tab.backups": "Kopie zapasowe",
    "service.tab.resources": "Zasoby",
    "service.tab.logs": "Logi",
    "service.tab.console": "Konsola",
    "monitor.title": "Monitor",
    "monitor.services": "Usługi",
    "monitor.events": "Zdarzenia Docker",
    "monitor.storage": "Magazyn",
    "monitor.groupByProject": "Grupuj według projektu",
    "security.title": "Bezpieczeństwo",
    "security.scanFleet": "Skanuj wszystkie",
    "security.autoScan": "Auto-skan po wdrożeniu",
    "security.filter.all": "Wszystkie",
    "security.filter.atRisk": "Zagrożone",
    "security.filter.clean": "Czyste",
    "security.filter.unscanned": "Nieskanowane",
    "security.filter.eosl": "OS EOL",
    "modules.wordpress": "Zarządzany WordPress",
    "modules.box": "Środowisko Box",
    "common.save": "Zapisz",
    "common.cancel": "Anuluj",
    "common.refresh": "Odśwież",
    "common.reset": "Resetuj",
    "common.delete": "Usuń",
    "common.close": "Zamknij",
  },
  "zh-CN": {
    "nav.overview": "概览",
    "nav.activity": "活动",
    "nav.monitor": "监控",
    "nav.security": "安全",
    "nav.projects": "项目",
    "nav.services": "服务",
    "nav.settings": "设置",
    "nav.signOut": "退出登录",
    "nav.quickSearch": "快速搜索",
    "nav.language": "语言",
    "nav.allProjects": "全部项目",
    "nav.workspace": "工作区",
    "nav.updates": "更新",
    "nav.updateAvailable": "有可用更新",
    "settings.branding": "品牌、语言与状态页",
    "settings.hostAdmin": "主机管理",
    "settings.backups": "备份",
    "project.tab.services": "服务",
    "project.tab.compose": "Compose 编排",
    "project.tab.templates": "模板与模块",
    "project.tab.environment": "环境变量与脚本",
    "project.tab.activity": "活动",
    "project.tab.migration": "迁移",
    "project.export": "导出项目",
    "project.import": "导入项目",
    "service.tab.overview": "概览",
    "service.tab.source": "构建源",
    "service.tab.deployments": "部署记录",
    "service.tab.security": "安全",
    "service.tab.environment": "环境变量",
    "service.tab.domains": "域名与重定向",
    "service.tab.scripts": "脚本",
    "service.tab.storage": "存储",
    "service.tab.backups": "备份",
    "service.tab.resources": "资源",
    "service.tab.logs": "日志",
    "service.tab.console": "控制台",
    "monitor.title": "监控",
    "monitor.services": "服务",
    "monitor.events": "Docker 事件",
    "monitor.storage": "存储",
    "monitor.groupByProject": "按项目分组",
    "security.title": "安全",
    "security.scanFleet": "扫描全部",
    "security.autoScan": "部署后自动扫描",
    "security.filter.all": "全部",
    "security.filter.atRisk": "有风险",
    "security.filter.clean": "安全",
    "security.filter.unscanned": "未扫描",
    "security.filter.eosl": "系统已停服",
    "modules.wordpress": "托管 WordPress",
    "modules.box": "沙箱环境 Box",
    "common.save": "保存",
    "common.cancel": "取消",
    "common.refresh": "刷新",
    "common.reset": "重置",
    "common.delete": "删除",
    "common.close": "关闭",
  },
};

export { SUPPORTED_LOCALES };

interface I18nContextValue {
  locale: SupportedLocale;
  setLocale: (locale: SupportedLocale) => void;
  t: (key: string, fallback?: string) => string;
  branding: PlatformBrandingSettings;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => {},
  t: (key, fallback) => fallback ?? DICTIONARY.en[key] ?? key,
  branding: DEFAULT_BRANDING,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<SupportedLocale>(() => {
    try {
      const saved = window.localStorage.getItem("servus.locale");
      if (isSupportedLocale(saved)) return saved;
    } catch { /* ignore */ }
    return "en";
  });

  const brandingQuery = useQuery({
    queryKey: ["platform-branding"],
    queryFn: ({ signal }) => api<PlatformBrandingSettings>("/platform/branding", { signal }),
    staleTime: 60_000,
    retry: false,
  });

  const branding = brandingQuery.data ?? DEFAULT_BRANDING;

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    if (!brandingQuery.data) return;
    try {
      const explicit = window.localStorage.getItem("servus.locale");
      if (!explicit && isSupportedLocale(brandingQuery.data.defaultLocale)) {
        setLocaleState(brandingQuery.data.defaultLocale);
      }
    } catch { /* ignore */ }
    if (brandingQuery.data.brandName) {
      document.title = brandingQuery.data.brandName;
    }
    const configuredAccent = brandingQuery.data.accentColor?.toLowerCase();
    const isDefaultAccent =
      !configuredAccent ||
      configuredAccent === DEFAULT_BRANDING.accentColor.toLowerCase() ||
      LEGACY_DEFAULT_ACCENT_COLORS.includes(configuredAccent);
    const token =
      brandingQuery.data.accentColor && brandingQuery.data.updatedAt && !isDefaultAccent
        ? resolveAccentToken(brandingQuery.data.accentColor)
        : null;
    applyAccentToRoot(token);
    cacheSystemAccent(token);
  }, [brandingQuery.data]);

  const setLocale = (next: SupportedLocale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem("servus.locale", next);
    } catch { /* ignore */ }
  };

  const t = (key: string, fallback?: string) => DICTIONARY[locale]?.[key] ?? DICTIONARY.en[key] ?? fallback ?? key;

  return <I18nContext.Provider value={{ locale, setLocale, t, branding }}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}

function LocaleFlag({ locale }: { locale: SupportedLocale }) {
  if (locale === "pl") {
    return (
      <svg className="sv-ui-flag" viewBox="0 0 18 13" aria-hidden="true">
        <rect width="18" height="6.5" fill="#ffffff" />
        <rect y="6.5" width="18" height="6.5" fill="#dc143c" />
      </svg>
    );
  }
  if (locale === "zh-CN") {
    return (
      <svg className="sv-ui-flag" viewBox="0 0 18 13" aria-hidden="true">
        <rect width="18" height="13" fill="#de2910" />
        <polygon points="3.6,2.2 4.1,3.7 5.6,3.7 4.4,4.6 4.8,6.1 3.6,5.2 2.4,6.1 2.8,4.6 1.6,3.7 3.1,3.7" fill="#ffde00" />
        <circle cx="6.8" cy="2.1" r="0.55" fill="#ffde00" />
        <circle cx="7.8" cy="3.2" r="0.55" fill="#ffde00" />
        <circle cx="7.8" cy="4.7" r="0.55" fill="#ffde00" />
        <circle cx="6.8" cy="5.8" r="0.55" fill="#ffde00" />
      </svg>
    );
  }
  return (
    <svg className="sv-ui-flag" viewBox="0 0 18 13" aria-hidden="true">
      <rect width="18" height="13" fill="#012169" />
      <path d="M0 0L18 13M18 0L0 13" stroke="#ffffff" strokeWidth="2.4" />
      <path d="M0 0L18 13M18 0L0 13" stroke="#c8102e" strokeWidth="1.2" />
      <path d="M9 0V13M0 6.5H18" stroke="#ffffff" strokeWidth="3.6" />
      <path d="M9 0V13M0 6.5H18" stroke="#c8102e" strokeWidth="2" />
    </svg>
  );
}

export const LOCALE_OPTIONS: readonly SearchSelectOption<SupportedLocale>[] = [
  {
    value: "en",
    label: "English",
    description: "EN",
    keywords: ["english", "angielski", "en", "us", "uk", "gb"],
    icon: <LocaleFlag locale="en" />,
  },
  {
    value: "pl",
    label: "Polski",
    description: "PL",
    keywords: ["polski", "polish", "polska", "pl"],
    icon: <LocaleFlag locale="pl" />,
  },
  {
    value: "zh-CN",
    label: "简体中文",
    description: "ZH-CN",
    keywords: ["chinese", "chinski", "mandarin", "zh", "zh-cn", "cn", "中文"],
    icon: <LocaleFlag locale="zh-CN" />,
  },
];

export function LocaleSelect({
  id,
  value,
  onChange,
  size = "md",
  align = "start",
  ariaLabel = "Language",
  className,
}: {
  id?: string;
  value: SupportedLocale;
  onChange: (next: SupportedLocale) => void;
  size?: "sm" | "md";
  align?: "start" | "end";
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <SearchSelect
      id={id}
      ariaLabel={ariaLabel}
      value={value}
      onChange={onChange}
      options={LOCALE_OPTIONS}
      searchPlaceholder="Search language..."
      emptyLabel="No language found"
      size={size}
      align={align}
      className={className}
    />
  );
}

export function LocaleSwitcher({
  size = "md",
  align = "end",
  className,
}: {
  size?: "sm" | "md";
  align?: "start" | "end";
  className?: string;
}) {
  const { locale, setLocale } = useI18n();
  return (
    <LocaleSelect
      ariaLabel="Language"
      value={locale}
      onChange={setLocale}
      size={size}
      align={align}
      className={className ? `sv-locale-dropdown ${className}` : "sv-locale-dropdown"}
    />
  );
}
