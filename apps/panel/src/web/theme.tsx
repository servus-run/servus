import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { Check, Monitor, Moon, Palette, RotateCcw, Sun } from "lucide-react";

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
  { id: "teal", label: "Servus Teal", light: "#0e7490", dark: "#22b8cf", inkLight: "#ffffff", inkDark: "#041c24" },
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

export function computeContrastInk(hex: string): "#06141a" | "#ffffff" {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return "#ffffff";
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.34 ? "#06141a" : "#ffffff";
}

export function applyAccentToRoot(value: string | null) {
  const root = document.documentElement;
  if (!value) {
    delete root.dataset.accent;
    root.style.removeProperty("--sv-primary");
    root.style.removeProperty("--sv-primary-ink");
    return;
  }
  if (isAccentPresetId(value)) {
    root.dataset.accent = value;
    root.style.removeProperty("--sv-primary");
    root.style.removeProperty("--sv-primary-ink");
    return;
  }
  if (isHexColor(value)) {
    root.dataset.accent = "custom";
    root.style.setProperty("--sv-primary", value);
    root.style.setProperty("--sv-primary-ink", computeContrastInk(value));
  }
}

export function readStoredAccent(): string | null {
  try {
    const value = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (isAccentPresetId(value) || isHexColor(value)) return value;
    return null;
  } catch {
    return null;
  }
}

interface ThemeContextValue {
  override: ColorSchemeOverride;
  resolved: ResolvedScheme;
  toggleTheme: () => void;
  setTheme: (scheme: "system" | "light" | "dark") => void;
  accent: string | null;
  activePreset: AccentPresetId | "custom";
  setAccentPreset: (preset: AccentPresetId) => void;
  setCustomAccent: (hex: string) => void;
  resetAccent: () => void;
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
  accent: null,
  activePreset: "teal",
  setAccentPreset: () => {},
  setCustomAccent: () => {},
  resetAccent: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [override, setOverride] = useState<ColorSchemeOverride>(readStoredOverride);
  const [systemScheme, setSystemScheme] = useState<ResolvedScheme>(getSystemScheme);
  const [accent, setAccent] = useState<string | null>(readStoredAccent);

  const resolved: ResolvedScheme = override ?? systemScheme;
  const activePreset: AccentPresetId | "custom" = isAccentPresetId(accent)
    ? accent
    : isHexColor(accent)
      ? "custom"
      : "teal";

  useEffect(() => {
    applyMetaColorScheme(override, resolved);
  }, [override, resolved]);

  useEffect(() => {
    if (accent !== null) {
      applyAccentToRoot(accent);
    }
  }, [accent]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = () => setSystemScheme(media.matches ? "dark" : "light");
    media.addEventListener("change", onMediaChange);

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setOverride(event.newValue === "light" || event.newValue === "dark" ? event.newValue : null);
      } else if (event.key === ACCENT_STORAGE_KEY) {
        const next = isAccentPresetId(event.newValue) || isHexColor(event.newValue) ? event.newValue : null;
        setAccent(next);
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

  const setAccentPreset = (preset: AccentPresetId) => {
    setAccent(preset);
    applyAccentToRoot(preset);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, preset);
    } catch {
      /* ignore storage access errors */
    }
  };

  const setCustomAccent = (hex: string) => {
    const normalized = hex.trim().toLowerCase();
    if (!isHexColor(normalized)) return;
    setAccent(normalized);
    applyAccentToRoot(normalized);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, normalized);
    } catch {
      /* ignore storage access errors */
    }
  };

  const resetAccent = () => {
    setAccent(null);
    applyAccentToRoot(null);
    try {
      window.localStorage.removeItem(ACCENT_STORAGE_KEY);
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
        accent,
        activePreset,
        setAccentPreset,
        setCustomAccent,
        resetAccent,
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
  const id = useId();
  const { override, resolved, setTheme, accent, activePreset, setAccentPreset, setCustomAccent, resetAccent } = useTheme();
  const currentPresetObj = ACCENT_PRESETS.find((p) => p.id === activePreset) ?? ACCENT_PRESETS[0];
  const activeHex = isHexColor(accent) ? accent : resolved === "dark" ? currentPresetObj.dark : currentPresetObj.light;
  const [hexDraft, setHexDraft] = useState(activeHex);

  useEffect(() => {
    setHexDraft(activeHex);
  }, [activeHex]);

  const currentMode: "system" | "light" | "dark" = override ?? "system";

  return (
    <section className="settings-group" id="appearance" aria-labelledby="settings-appearance-heading">
      <h2 id="settings-appearance-heading">Appearance</h2>

      <section className="surface details-card" aria-label="Workspace theme and accent color">
        <div className="settings-card-header">
          <div className="settings-card-intro">
            <div className="card-heading">
              <Palette size={19} aria-hidden="true" />
              <h3>Theme &amp; accent color</h3>
            </div>
            <p>Choose your color mode and workspace accent. Saved locally per browser without affecting other users.</p>
          </div>
          {accent !== null && accent !== "teal" ? (
            <button type="button" className="button button-small" onClick={resetAccent}>
              <RotateCcw size={13} aria-hidden="true" />
              Reset default
            </button>
          ) : null}
        </div>

        <div className="sv-appearance-stack">
          <div className="sv-appearance-block">
            <div className="sv-appearance-head">
              <span className="sv-appearance-label">Color mode</span>
              <span className="sv-appearance-hint">
                {currentMode === "system" ? `Following OS (${resolved})` : `Locked to ${currentMode}`}
              </span>
            </div>
            <div className="sv-appearance-modes" role="group" aria-label="Color mode">
              <button
                type="button"
                className={`sv-appearance-mode-btn ${currentMode === "system" ? "is-active" : ""}`}
                aria-pressed={currentMode === "system"}
                onClick={() => setTheme("system")}
              >
                <Monitor size={14} aria-hidden="true" />
                System
              </button>
              <button
                type="button"
                className={`sv-appearance-mode-btn ${currentMode === "light" ? "is-active" : ""}`}
                aria-pressed={currentMode === "light"}
                onClick={() => setTheme("light")}
              >
                <Sun size={14} aria-hidden="true" />
                Light
              </button>
              <button
                type="button"
                className={`sv-appearance-mode-btn ${currentMode === "dark" ? "is-active" : ""}`}
                aria-pressed={currentMode === "dark"}
                onClick={() => setTheme("dark")}
              >
                <Moon size={14} aria-hidden="true" />
                Dark
              </button>
            </div>
          </div>

          <div className="sv-appearance-block">
            <div className="sv-appearance-head">
              <span className="sv-appearance-label">Accent color</span>
              <span className="sv-appearance-hint">Applies across navigation, buttons, switches and charts</span>
            </div>
            <div className="sv-accent-grid" role="radiogroup" aria-label="Accent color presets">
              {ACCENT_PRESETS.map((preset) => {
                const selected = activePreset === preset.id;
                const swatch = resolved === "dark" ? preset.dark : preset.light;
                const checkInk = resolved === "dark" ? preset.inkDark : preset.inkLight;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`sv-accent-option ${selected ? "is-active" : ""}`}
                    onClick={() => setAccentPreset(preset.id)}
                  >
                    <span className="sv-accent-swatch" style={{ background: swatch, color: checkInk }} aria-hidden="true">
                      {selected ? <Check size={12} strokeWidth={2.75} /> : null}
                    </span>
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="sv-accent-custom-row">
              <label htmlFor={`${id}-custom-accent`} className="sv-appearance-hint">
                Custom color
              </label>
              <input
                type="color"
                className="servus-color-swatch"
                aria-label="Custom accent color picker"
                value={isHexColor(hexDraft) ? hexDraft : activeHex}
                onChange={(e) => {
                  setHexDraft(e.target.value);
                  setCustomAccent(e.target.value);
                }}
              />
              <input
                id={`${id}-custom-accent`}
                className="servus-input mono"
                value={hexDraft}
                maxLength={7}
                aria-label="Custom accent hex value"
                placeholder="#0e7490"
                onChange={(e) => {
                  const val = e.target.value;
                  setHexDraft(val);
                  if (isHexColor(val)) {
                    setCustomAccent(val);
                  }
                }}
              />
            </div>
          </div>
        </div>
      </section>
    </section>
  );
}

export function SidebarThemeToggle({ compact = false }: { compact?: boolean }) {
  const { resolved, toggleTheme } = useTheme();
  const isDark = resolved === "dark";
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";

  if (compact) {
    return (
      <button
        type="button"
        className="sv-rail-btn"
        onClick={toggleTheme}
        aria-label={label}
        data-tooltip={isDark ? "Light Mode" : "Dark Mode"}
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
        <span>Dark Mode</span>
      </span>
      <span className={`sv-mini-switch ${isDark ? "is-on" : ""}`} aria-hidden="true">
        <span className="sv-mini-switch-thumb" />
      </span>
    </button>
  );
}
