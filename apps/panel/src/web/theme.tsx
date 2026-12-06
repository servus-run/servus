import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Globe, Monitor, Moon, Palette, Sun } from "lucide-react";
import { LEGACY_DEFAULT_ACCENT_COLORS } from "../shared/platform-settings.js";
import { LocaleSwitcher, useI18n } from "./i18n.js";
import { SegmentedControl, SettingsSection } from "./ui/index.js";

type ColorSchemeOverride = "light" | "dark" | null;
type ResolvedScheme = "light" | "dark";

export type AccentPresetId = "teal" | "cobalt" | "emerald" | "ember" | "violet" | "mono";

export interface AccentPreset {
  id: AccentPresetId;
  label: string;
  light: string;
  dark: string;
  inkLight: string;
  inkDark: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "teal", label: "Low Tide", light: "#235d67", dark: "#6eb6b2", inkLight: "#ffffff", inkDark: "#041c24" },
  { id: "cobalt", label: "Cobalt", light: "#2563eb", dark: "#60a5fa", inkLight: "#ffffff", inkDark: "#061529" },
  { id: "emerald", label: "Emerald", light: "#0f7a55", dark: "#2ecda7", inkLight: "#ffffff", inkDark: "#04201a" },
  { id: "ember", label: "Ember", light: "#c24825", dark: "#f07449", inkLight: "#ffffff", inkDark: "#1a0a04" },
  { id: "violet", label: "Violet", light: "#6644ff", dark: "#7455ff", inkLight: "#ffffff", inkDark: "#ffffff" },
  { id: "mono", label: "Monochrome", light: "#172940", dark: "#f0f6fc", inkLight: "#ffffff", inkDark: "#0d1117" },
] as const;

export const ACCENT_STORAGE_KEY = "servus.accent";
const STORAGE_KEY = "color-scheme";
const PRESET_IDS = new Set<string>(ACCENT_PRESETS.map((p) => p.id));
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isAccentPresetId(value: string | null | undefined): value is AccentPresetId {
  return Boolean(value && PRESET_IDS.has(value));
}

export function isHexColor(value: string | null | undefined): value is string {
  return Boolean(value && HEX_COLOR_RE.test(value));
}

export function findAccentPresetByHex(hex: string | null | undefined): AccentPreset | undefined {
  if (!hex) return undefined;
  const normalized = hex.trim().toLowerCase();
  if (LEGACY_DEFAULT_ACCENT_COLORS.includes(normalized)) {
    return ACCENT_PRESETS[0];
  }
  return ACCENT_PRESETS.find(
    (preset) => preset.light.toLowerCase() === normalized || preset.dark.toLowerCase() === normalized,
  );
}

export function resolveAccentToken(hex: string | null | undefined): AccentPresetId | string | null {
  if (!hex) return null;
  const preset = findAccentPresetByHex(hex);
  if (preset) return preset.id;
  const normalized = hex.trim().toLowerCase();
  return isHexColor(normalized) ? normalized : null;
}

function hexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return 0;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function mixHex(hex: string, targetHex: string, ratio: number): string {
  const a = hex.replace("#", "");
  const b = targetHex.replace("#", "");
  if (a.length !== 6 || b.length !== 6) return hex;
  const mixChannel = (offset: number) => {
    const va = parseInt(a.slice(offset, offset + 2), 16);
    const vb = parseInt(b.slice(offset, offset + 2), 16);
    return Math.round(va * (1 - ratio) + vb * ratio)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${mixChannel(0)}${mixChannel(2)}${mixChannel(4)}`;
}

function adaptHexForScheme(hex: string, scheme: ResolvedScheme): string {
  let current = hex;
  if (scheme === "light") {
    for (let i = 1; i <= 10 && hexLuminance(current) > 0.24; i++) {
      current = mixHex(hex, "#0b1520", i * 0.08);
    }
    return current;
  }
  for (let i = 1; i <= 10 && hexLuminance(current) < 0.28; i++) {
    current = mixHex(hex, "#f0f6fc", i * 0.08);
  }
  return current;
}

export function computeContrastInk(hex: string): "#06141a" | "#ffffff" {
  return hexLuminance(hex) > 0.34 ? "#06141a" : "#ffffff";
}

export function applyAccentToRoot(value: string | null) {
  const root = document.documentElement;
  if (!value || value === "teal") {
    delete root.dataset.accent;
    root.style.removeProperty("--sv-primary");
    root.style.removeProperty("--sv-primary-ink");
    root.style.removeProperty("--sv-primary-ink-soft");
    root.style.removeProperty("--sv-primary-deep");
    return;
  }
  if (isAccentPresetId(value)) {
    root.dataset.accent = value;
    root.style.removeProperty("--sv-primary");
    root.style.removeProperty("--sv-primary-ink");
    root.style.removeProperty("--sv-primary-ink-soft");
    root.style.removeProperty("--sv-primary-deep");
    return;
  }
  if (isHexColor(value)) {
    const lightHex = adaptHexForScheme(value, "light");
    const darkHex = adaptHexForScheme(value, "dark");
    const inkLight = computeContrastInk(lightHex);
    const inkDark = computeContrastInk(darkHex);
    const deepLight = mixHex(lightHex, "#071018", 0.24);
    const deepDark = mixHex(darkHex, "#071018", 0.22);
    root.dataset.accent = "custom";
    root.style.setProperty("--sv-primary", `light-dark(${lightHex}, ${darkHex})`);
    root.style.setProperty("--sv-primary-ink", `light-dark(${inkLight}, ${inkDark})`);
    root.style.setProperty("--sv-primary-ink-soft", `light-dark(${lightHex}, ${darkHex})`);
    root.style.setProperty("--sv-primary-deep", `light-dark(${deepLight}, ${deepDark})`);
  }
}

export function cacheSystemAccent(token: string | null) {
  try {
    if (!token || token === "teal") {
      window.localStorage.removeItem(ACCENT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, token);
    }
  } catch {
    /* ignore storage access errors */
  }
}

interface ThemeContextValue {
  override: ColorSchemeOverride;
  resolved: ResolvedScheme;
  toggleTheme: () => void;
  setTheme: (scheme: "system" | "light" | "dark") => void;
}

function getSystemScheme(): ResolvedScheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function readStoredOverride(): ColorSchemeOverride {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function applyMetaColorScheme(override: ColorSchemeOverride, resolved: ResolvedScheme) {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  if (override) {
    root.style.colorScheme = override;
  } else {
    root.style.removeProperty("color-scheme");
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = override ?? "light dark";
  if (meta) {
    meta.content = content;
  } else {
    const created = document.createElement("meta");
    created.name = "color-scheme";
    created.content = content;
    document.head.appendChild(created);
  }
}

const ThemeContext = createContext<ThemeContextValue>({
  override: null,
  resolved: "light",
  toggleTheme: () => {},
  setTheme: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [override, setOverride] = useState<ColorSchemeOverride>(readStoredOverride);
  const [systemScheme, setSystemScheme] = useState<ResolvedScheme>(getSystemScheme);

  const resolved: ResolvedScheme = override ?? systemScheme;

  useEffect(() => {
    applyMetaColorScheme(override, resolved);
  }, [override, resolved]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = () => setSystemScheme(media.matches ? "dark" : "light");
    media.addEventListener("change", onMediaChange);

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setOverride(event.newValue === "light" || event.newValue === "dark" ? event.newValue : null);
      } else if (event.key === ACCENT_STORAGE_KEY) {
        const next = isAccentPresetId(event.newValue) || isHexColor(event.newValue) ? event.newValue : null;
        applyAccentToRoot(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onMediaChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setTheme = (scheme: "system" | "light" | "dark") => {
    const next: ColorSchemeOverride = scheme === "system" ? null : scheme;
    const nextResolved: ResolvedScheme = next ?? getSystemScheme();
    setOverride(next);
    applyMetaColorScheme(next, nextResolved);
    try {
      if (next === null) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore storage access errors */
    }
  };

  // Two-state toggle per modern-web-guidance: target is opposite of rendered scheme;
  // if target matches system preference, clear override so OS changes resume taking effect.
  const toggleTheme = () => {
    const currentSystem = getSystemScheme();
    const target: ResolvedScheme = resolved === "dark" ? "light" : "dark";
    if (target === currentSystem) {
      setTheme("system");
    } else {
      setTheme(target);
    }
  };

  return (
    <ThemeContext.Provider
      value={{
        override,
        resolved,
        toggleTheme,
        setTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function AppearanceSettings() {
  const { override, resolved, setTheme } = useTheme();
  const { t } = useI18n();
  const currentMode: "system" | "light" | "dark" = override ?? "system";
  const resolvedLabel = resolved === "dark" ? t("theme.dark", "Dark") : t("theme.light", "Light");
  const modeLabel =
    currentMode === "system"
      ? t("theme.system", "System")
      : currentMode === "dark"
        ? t("theme.dark", "Dark")
        : t("theme.light", "Light");
  const colorModeLabel = t("theme.colorMode", "Color mode");
  const languageSectionLabel = t("theme.languageLabel", "Interface language");

  return (
    <>
      <SettingsSection
        ariaLabel={colorModeLabel}
        title={colorModeLabel}
        description={t(
          "theme.colorModeDesc",
          "Choose light, dark, or match your operating system. Saved locally per browser without affecting other users.",
        )}
        icon={<Palette size={16} aria-hidden="true" />}
        compactHeader
      >
        <div className="sv-appearance-row">
          <div className="sv-appearance-row-copy">
            <strong>{t("theme.preference", "Theme preference")}</strong>
            <span>
              {currentMode === "system"
                ? `${t("theme.followingOs", "Following OS")} (${resolvedLabel})`
                : `${t("theme.lockedTo", "Locked to")} ${modeLabel}`}
            </span>
          </div>
          <SegmentedControl
            ariaLabel={colorModeLabel}
            value={currentMode}
            onChange={(next) => setTheme(next)}
            options={[
              { value: "system", label: t("theme.system", "System"), icon: <Monitor size={14} /> },
              { value: "light", label: t("theme.light", "Light"), icon: <Sun size={14} /> },
              { value: "dark", label: t("theme.dark", "Dark"), icon: <Moon size={14} /> },
            ]}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        ariaLabel={languageSectionLabel}
        title={languageSectionLabel}
        description={t(
          "theme.languageDesc",
          "Overrides the instance default for this browser without affecting other workspace members.",
        )}
        icon={<Globe size={16} aria-hidden="true" />}
        compactHeader
      >
        <div className="sv-appearance-row">
          <div className="sv-appearance-row-copy">
            <strong>{t("theme.displayLocale", "Display locale")}</strong>
            <span>
              {t(
                "theme.displayLocaleDesc",
                "Applies immediately to navigation, tabs, and localized labels.",
              )}
            </span>
          </div>
          <LocaleSwitcher />
        </div>
      </SettingsSection>
    </>
  );
}

export function SidebarThemeToggle({ compact = false }: { compact?: boolean }) {
  const { resolved, toggleTheme } = useTheme();
  const { t } = useI18n();
  const isDark = resolved === "dark";
  const label = isDark
    ? t("theme.switchToLight", "Switch to light mode")
    : t("theme.switchToDark", "Switch to dark mode");

  if (compact) {
    return (
      <button
        type="button"
        className="sv-rail-btn"
        onClick={toggleTheme}
        aria-label={label}
        data-tooltip={isDark ? t("theme.lightMode", "Light Mode") : t("theme.darkMode", "Dark Mode")}
      >
        {isDark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
      </button>
    );
  }

  return (
    <button
      type="button"
      className="sv-sidebar-utility-btn"
      onClick={toggleTheme}
      aria-pressed={isDark}
      aria-label={label}
    >
      <span className="sv-sidebar-utility-label">
        {isDark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
        <span>{t("theme.darkMode", "Dark Mode")}</span>
      </span>
      <span className={`sv-mini-switch ${isDark ? "is-on" : ""}`} aria-hidden="true">
        <span className="sv-mini-switch-thumb" />
      </span>
    </button>
  );
}
