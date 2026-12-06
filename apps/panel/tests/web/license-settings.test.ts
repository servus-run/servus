import { describe, expect, it } from "vitest";
import { FREE_FALLBACK_FEATURES, type LicenseFeature } from "../../src/shared/licensing.js";
import {
  buildLicenseCapabilityRows,
  buildLicensePlans,
  formatLicenseDate,
  LICENSE_COMPARISON_ROWS,
} from "../../src/web/LicenseSettings.js";
import { resolveCategory } from "../../src/web/SettingsPage.js";

describe("License settings tab and helpers", () => {
  it("resolves #license hashes to the dedicated license tab for admins and members", () => {
    expect(resolveCategory("#license", true)).toBe("license");
    expect(resolveCategory("#license", false)).toBe("license");
    expect(resolveCategory("#license-account", false)).toBe("license");
    expect(resolveCategory("#license-capabilities", true)).toBe("license");
    expect(resolveCategory("#license-plans", false)).toBe("license");
    expect(resolveCategory("#updates", false)).toBe("instance");
    expect(resolveCategory("#platform-branding", false)).toBe("appearance");
    expect(resolveCategory("#platform-branding", true)).toBe("branding");
  });

  it("computes capability rows accurately for Free, Pro, and Business tiers", () => {
    const freeRows = buildLicenseCapabilityRows({ features: [...FREE_FALLBACK_FEATURES] });
    expect(freeRows.map((r) => [r.id, r.included, r.requiredTier])).toEqual([
      ["unlimitedProjects", true, "free"],
      ["hostDomains", true, "free"],
      ["opsSuite", true, "free"],
      ["brandingBasic", false, "pro"],
      ["whiteLabel", false, "business"],
    ]);

    const proFeatures: LicenseFeature[] = [...FREE_FALLBACK_FEATURES, "branding_basic"];
    const proRows = buildLicenseCapabilityRows({ features: proFeatures });
    expect(proRows.find((r) => r.id === "brandingBasic")?.included).toBe(true);
    expect(proRows.find((r) => r.id === "whiteLabel")?.included).toBe(false);

    const businessFeatures: LicenseFeature[] = [...proFeatures, "white_label"];
    const businessRows = buildLicenseCapabilityRows({ features: businessFeatures });
    expect(businessRows.every((r) => r.included)).toBe(true);
  });

  it("builds plan cards with accurate pricing, current state, recommendations, and actions", () => {
    const freeYearly = buildLicensePlans("free", "yearly");
    expect(freeYearly.map((p) => [p.id, p.price, p.isCurrent, p.isRecommended, p.action])).toEqual([
      ["free", "$0", true, false, "current"],
      ["pro", "$9.99", false, true, "upgrade"],
      ["business", "$29.99", false, false, "upgrade"],
    ]);

    const proMonthly = buildLicensePlans("pro", "monthly");
    expect(proMonthly.map((p) => [p.id, p.price, p.isCurrent, p.isRecommended, p.action])).toEqual([
      ["free", "$0", false, false, "included"],
      ["pro", "$14.99", true, false, "current"],
      ["business", "$34.99", false, true, "upgrade"],
    ]);

    const businessYearly = buildLicensePlans("business", "yearly");
    expect(businessYearly.map((p) => [p.id, p.isCurrent, p.isRecommended, p.action])).toEqual([
      ["free", false, false, "included"],
      ["pro", false, false, "included"],
      ["business", true, false, "current"],
    ]);
  });

  it("exposes accurate comparison matrix rows across Free, Pro, and Business", () => {
    expect(LICENSE_COMPARISON_ROWS.map((r) => [r.id, r.free, r.pro, r.business])).toEqual([
      ["unlimitedProjects", "unlimited", "unlimited", "unlimited"],
      ["hostDomains", true, true, true],
      ["opsSuite", true, true, true],
      ["brandingBasic", false, true, true],
      ["whiteLabel", false, false, true],
    ]);
  });

  it("formats ISO dates according to locale and handles missing or invalid values safely", () => {
    expect(formatLicenseDate(null, "pl", "Unavailable")).toBe("Unavailable");
    expect(formatLicenseDate(undefined, "en", "Never")).toBe("Never");
    expect(formatLicenseDate("not-a-date", "pl", "Unavailable")).toBe("Unavailable");

    const formatted = formatLicenseDate("2026-12-19T10:30:00.000Z", "en-US", "Unavailable");
    expect(formatted).not.toBe("Unavailable");
    expect(formatted).toContain("2026");

    const withTime = formatLicenseDate("2026-12-19T10:30:00.000Z", "en-US", "Unavailable", true);
    expect(withTime).toContain("2026");
  });
});
