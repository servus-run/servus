import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DICTIONARY,
  formatDateTimeLocalized,
  formatRelativeTimeLocalized,
  SUPPORTED_LOCALES,
} from "../../src/web/i18n.js";

const MODIFIED_FILES = [
  "src/web/i18n.tsx",
  "src/web/CommandPalette.tsx",
  "src/web/ActivityPage.tsx",
  "src/web/SecurityPage.tsx",
  "src/web/SettingsPage.tsx",
  "src/web/theme.tsx",
  "src/web/security.css",
  "tests/web/wave3-i18n-palette.test.ts",
];

describe("Wave 3 Track B: i18n dictionary parity and coverage", () => {
  it("keeps 100% key parity and non-empty translations across en, pl, and zh-CN", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "pl", "zh-CN"]);
    const enKeys = Object.keys(DICTIONARY.en).sort();

    for (const locale of SUPPORTED_LOCALES) {
      const keys = Object.keys(DICTIONARY[locale]).sort();
      expect(keys, `Locale ${locale} key mismatch with en`).toEqual(enKeys);
      for (const key of enKeys) {
        const val = DICTIONARY[locale][key];
        expect(typeof val).toBe("string");
        expect(val.trim().length, `Empty value for ${locale}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it("preserves default English wording and covers all required namespaces", () => {
    expect(DICTIONARY.en["nav.overview"]).toBe("Overview");
    expect(DICTIONARY.en["nav.activity"]).toBe("Activity");
    expect(DICTIONARY.en["nav.monitor"]).toBe("Monitor");
    expect(DICTIONARY.en["nav.security"]).toBe("Security");
    expect(DICTIONARY.en["nav.projects"]).toBe("Projects");
    expect(DICTIONARY.en["nav.services"]).toBe("Services");
    expect(DICTIONARY.en["nav.settings"]).toBe("Settings");
    expect(DICTIONARY.en["dashboard.noProjectsYet"]).toBe("No projects yet");

    const requiredKeys = [
      "common.refresh",
      "common.reset",
      "common.close",
      "common.cancel",
      "common.save",
      "common.saving",
      "common.loading",
      "common.retry",
      "common.search",
      "common.actions",
      "common.openApp",
      "common.status",
      "common.clearFilters",
      "nav.upToDate",
      "dashboard.newProject",
      "dashboard.newService",
      "telemetry.serverTelemetry",
      "monitor.subtitle",
      "monitor.netRxTotal",
      "activity.subtitle",
      "activity.started",
      "security.cleanRate",
      "security.criticalCves",
      "security.atRiskWorkloads",
      "security.eolOs",
      "security.severityProfile",
      "settings.title",
      "settings.userGroup",
      "settings.serverGroup",
      "settings.appearance.label",
      "settings.account.label",
      "settings.instance.label",
      "settings.license.label",
      "settings.network.label",
      "settings.integrations.label",
      "settings.backups.label",
      "settings.host.label",
      "settings.branding.label",
      "theme.colorMode",
      "theme.light",
      "theme.dark",
      "theme.system",
      "cmd.placeholder",
      "cmd.group.compose",
      "cmd.group.settings",
      "cmd.switchLanguage",
      "cmd.goMonitorEvents",
      "cmd.goMonitorStorage",
      "auth.signIn",
      "auth.servusConnect",
      "auth.connecting",
      "auth.recovery",
      "auth.breakGlassTitle",
      "project.tab.services",
      "project.tab.templates",
      "project.tab.compose",
      "project.tab.activity",
      "project.tab.settings",
      "service.tab.overview",
      "service.tab.logs",
      "service.tab.security",
      "service.tab.deployments",
      "service.tab.console",
    ];

    for (const locale of SUPPORTED_LOCALES) {
      for (const key of requiredKeys) {
        expect(DICTIONARY[locale][key], `Missing ${locale}.${key}`).toBeTruthy();
      }
    }
  });
});

describe("Wave 3 Track B: Intl date and relative time localization", () => {
  it("formats dates across en, pl, and zh-CN and handles invalid values safely", () => {
    const sampleIso = "2026-12-06T10:13:11.000Z";
    const enOut = formatDateTimeLocalized(sampleIso, "en");
    const plOut = formatDateTimeLocalized(sampleIso, "pl");
    const zhOut = formatDateTimeLocalized(sampleIso, "zh-CN");

    expect(enOut.length).toBeGreaterThan(0);
    expect(plOut.length).toBeGreaterThan(0);
    expect(zhOut.length).toBeGreaterThan(0);
    expect(plOut).not.toBe(enOut);
    expect(zhOut).not.toBe(enOut);

    const enWithSec = formatDateTimeLocalized(sampleIso, "en", true);
    expect(enWithSec.length).toBeGreaterThanOrEqual(enOut.length);

    expect(formatDateTimeLocalized("invalid-date", "en")).toBe("");
    expect(formatDateTimeLocalized("", "pl")).toBe("");
  });

  it("formats relative times via Intl.RelativeTimeFormat across en, pl, and zh-CN", () => {
    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const iso10s = "2026-12-06T11:59:50.000Z";
    const iso5m = "2026-12-06T11:55:00.000Z";
    const iso3h = "2026-12-06T09:00:00.000Z";
    const iso2d = "2026-12-04T12:00:00.000Z";

    for (const locale of SUPPORTED_LOCALES) {
      expect(formatRelativeTimeLocalized(iso10s, locale, nowMs).length).toBeGreaterThan(0);
      expect(formatRelativeTimeLocalized(iso5m, locale, nowMs).length).toBeGreaterThan(0);
      expect(formatRelativeTimeLocalized(iso3h, locale, nowMs).length).toBeGreaterThan(0);
      expect(formatRelativeTimeLocalized(iso2d, locale, nowMs).length).toBeGreaterThan(0);
    }

    expect(formatRelativeTimeLocalized(iso5m, "pl", nowMs)).not.toBe(
      formatRelativeTimeLocalized(iso5m, "en", nowMs),
    );
    expect(formatRelativeTimeLocalized(iso5m, "zh-CN", nowMs)).not.toBe(
      formatRelativeTimeLocalized(iso5m, "en", nowMs),
    );
    expect(formatRelativeTimeLocalized("not-a-date", "en", nowMs)).toBe("");
  });
});

describe("Wave 3 Track B: typography and responsive label hygiene", () => {
  it("contains zero em-dash or en-dash characters across dictionary and modified files", () => {
    const appRoot = resolve(import.meta.dirname, "../..");
    for (const locale of SUPPORTED_LOCALES) {
      for (const [key, value] of Object.entries(DICTIONARY[locale])) {
        expect(value, `Dash found in ${locale}.${key}`).not.toMatch(/[\u2013\u2014]/);
      }
    }

    for (const relPath of MODIFIED_FILES) {
      const content = readFileSync(resolve(appRoot, relPath), "utf8");
      expect(content, `Dash found in ${relPath}`).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("uses formatNum and attr(data-label) in SecurityPage and security.css", () => {
    const appRoot = resolve(import.meta.dirname, "../..");
    const securityTsx = readFileSync(resolve(appRoot, "src/web/SecurityPage.tsx"), "utf8");
    const securityCss = readFileSync(resolve(appRoot, "src/web/security.css"), "utf8");
    const activityTsx = readFileSync(resolve(appRoot, "src/web/ActivityPage.tsx"), "utf8");
    const paletteTsx = readFileSync(resolve(appRoot, "src/web/CommandPalette.tsx"), "utf8");

    expect(securityTsx).not.toContain("formatNumber(");
    expect(securityTsx).toContain("data-label={colBaseOsLabel}");
    expect(activityTsx).toContain("data-label={colOpLabel}");
    expect(securityCss).toContain("content: attr(data-label);");
    expect(securityCss).not.toContain("--label-os:");
    expect(paletteTsx).toContain("scrollIntoView");
    expect(paletteTsx).toContain("isComposing");
    expect(paletteTsx).toContain("fetchComposeWorkloadsSafe");
  });
});
