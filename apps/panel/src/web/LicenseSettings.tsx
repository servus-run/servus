import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleAlert,
  ExternalLink,
  Layers,
  Minus,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  brandingCapabilities,
  hasFeature,
  type EffectiveLicenseState,
  type LicenseStatus,
  type LicenseTier,
} from "../shared/licensing.js";
import type { SessionResponse } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { useI18n } from "./i18n.js";
import {
  DetailList,
  DetailRow,
  InlineActions,
  SegmentedControl,
  SettingsSection,
  StatusPill,
  type StatusPillTone,
} from "./ui/index.js";

export interface LicenseSettingsProps {
  user: SessionResponse["user"];
}

export type BillingCycle = "yearly" | "monthly";

export interface LicenseCapabilityRow {
  id: "unlimitedProjects" | "hostDomains" | "opsSuite" | "brandingBasic" | "whiteLabel";
  labelKey: string;
  fallbackLabel: string;
  included: boolean;
  requiredTier: LicenseTier;
}

export interface LicensePlanCardSpec {
  id: LicenseTier;
  name: string;
  taglineKey: string;
  fallbackTagline: string;
  price: string;
  unitKey: string;
  fallbackUnit: string;
  billingNoteKey: string;
  fallbackBillingNote: string;
  featureKeys: Array<{ key: string; fallback: string }>;
  isCurrent: boolean;
  isRecommended: boolean;
  action: "current" | "upgrade" | "included";
}

export interface LicenseComparisonRow {
  id: string;
  labelKey: string;
  fallbackLabel: string;
  free: boolean | "unlimited";
  pro: boolean | "unlimited";
  business: boolean | "unlimited";
}

const TIER_RANK: Record<LicenseTier, number> = {
  free: 0,
  pro: 1,
  business: 2,
};

export const LICENSE_COMPARISON_ROWS: readonly LicenseComparisonRow[] = [
  {
    id: "unlimitedProjects",
    labelKey: "license.compare.unlimitedProjects",
    fallbackLabel: "Projects, deployments & databases",
    free: "unlimited",
    pro: "unlimited",
    business: "unlimited",
  },
  {
    id: "hostDomains",
    labelKey: "license.compare.hostDomains",
    fallbackLabel: "Managed *.host.servus.run & HTTPS",
    free: true,
    pro: true,
    business: true,
  },
  {
    id: "opsSuite",
    labelKey: "license.compare.opsSuite",
    fallbackLabel: "Backups, alerts, CVE scan & MCP",
    free: true,
    pro: true,
    business: true,
  },
  {
    id: "brandingBasic",
    labelKey: "license.compare.brandingBasic",
    fallbackLabel: "Custom panel name & accent color",
    free: false,
    pro: true,
    business: true,
  },
  {
    id: "whiteLabel",
    labelKey: "license.compare.whiteLabel",
    fallbackLabel: "Custom logo & 502/503 error pages",
    free: false,
    pro: false,
    business: true,
  },
];

function tierTone(tier: LicenseTier, status: LicenseStatus): StatusPillTone {
  if (status === "expired" || status === "revoked") return "danger";
  if (tier === "business") return "success";
  if (tier === "pro") return "accent";
  return "neutral";
}

function tierLabel(tier: LicenseTier): string {
  if (tier === "business") return "Business";
  if (tier === "pro") return "Pro";
  return "Free";
}

function statusTone(status: LicenseStatus): StatusPillTone {
  switch (status) {
    case "active":
      return "success";
    case "past_due":
      return "warning";
    case "expired":
    case "revoked":
      return "danger";
    default:
      return "neutral";
  }
}

export function formatLicenseDate(
  value: string | null | undefined,
  locale: string,
  fallback: string,
  includeTime = false,
): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return fallback;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      ...(includeTime ? { timeStyle: "short" } : {}),
    }).format(new Date(parsed));
  } catch {
    return new Date(parsed).toLocaleString();
  }
}

export function buildLicenseCapabilityRows(
  license: Pick<EffectiveLicenseState, "features"> | undefined,
): LicenseCapabilityRow[] {
  const branding = license
    ? brandingCapabilities(license)
    : { canEditNameAndColor: false, canWhiteLabel: false };
  const opsIncluded = Boolean(
    license &&
      hasFeature(license, "remote_backups") &&
      hasFeature(license, "alerts") &&
      hasFeature(license, "cve_scanner") &&
      hasFeature(license, "multi_user_rbac") &&
      hasFeature(license, "remote_mcp_deploy"),
  );

  return [
    {
      id: "unlimitedProjects",
      labelKey: "license.feature.unlimitedProjects",
      fallbackLabel: "Unlimited projects, deployments & databases",
      included: Boolean(license && hasFeature(license, "unlimited_projects")),
      requiredTier: "free",
    },
    {
      id: "hostDomains",
      labelKey: "license.feature.hostDomains",
      fallbackLabel: "Managed *.host.servus.run domain & automatic TLS",
      included: Boolean(license && hasFeature(license, "host_domains")),
      requiredTier: "free",
    },
    {
      id: "opsSuite",
      labelKey: "license.feature.opsSuite",
      fallbackLabel: "Backups (S3/R2), CVE scanner, alerts, RBAC & remote MCP",
      included: opsIncluded,
      requiredTier: "free",
    },
    {
      id: "brandingBasic",
      labelKey: "license.feature.brandingBasic",
      fallbackLabel: "Custom panel brand name & accent color",
      included: branding.canEditNameAndColor,
      requiredTier: "pro",
    },
    {
      id: "whiteLabel",
      labelKey: "license.feature.whiteLabel",
      fallbackLabel: "White-label logo & custom 502/503 status pages",
      included: branding.canWhiteLabel,
      requiredTier: "business",
    },
  ];
}

export function buildLicensePlans(
  currentTier: LicenseTier,
  cycle: BillingCycle,
): LicensePlanCardSpec[] {
  const currentRank = TIER_RANK[currentTier];

  const defs: Array<{
    id: LicenseTier;
    name: string;
    taglineKey: string;
    fallbackTagline: string;
    price: string;
    unitKey: string;
    fallbackUnit: string;
    billingNoteKey: string;
    fallbackBillingNote: string;
    featureKeys: Array<{ key: string; fallback: string }>;
  }> = [
    {
      id: "free",
      name: "Free",
      taglineKey: "license.plan.free.tagline",
      fallbackTagline: "Full control plane for single VPS deployments.",
      price: "$0",
      unitKey: "license.plan.perServer",
      fallbackUnit: "/ server",
      billingNoteKey: "license.plan.free.note",
      fallbackBillingNote: "Free with your servus.run account",
      featureKeys: [
        { key: "license.plan.free.f1", fallback: "Unlimited projects & databases" },
        { key: "license.plan.free.f2", fallback: "Managed *.host.servus.run & HTTPS" },
        { key: "license.plan.free.f3", fallback: "Backups, alerts, CVE scan & MCP" },
      ],
    },
    {
      id: "pro",
      name: "Pro",
      taglineKey: "license.plan.pro.tagline",
      fallbackTagline: "Custom panel identity for your teams and servers.",
      price: cycle === "yearly" ? "$9.99" : "$14.99",
      unitKey: "license.plan.perMonthServer",
      fallbackUnit: "/ mo per server",
      billingNoteKey:
        cycle === "yearly" ? "license.plan.pro.noteYearly" : "license.plan.pro.noteMonthly",
      fallbackBillingNote:
        cycle === "yearly" ? "Billed $119.88 / yr per server" : "Billed monthly per server",
      featureKeys: [
        { key: "license.plan.pro.f1", fallback: "Everything in Free" },
        { key: "license.plan.pro.f2", fallback: "Custom panel brand name" },
        { key: "license.plan.pro.f3", fallback: "Custom system accent color" },
      ],
    },
    {
      id: "business",
      name: "Business",
      taglineKey: "license.plan.business.tagline",
      fallbackTagline: "Remove Servus branding across client panels.",
      price: cycle === "yearly" ? "$29.99" : "$34.99",
      unitKey: "license.plan.perMonthServer",
      fallbackUnit: "/ mo per server",
      billingNoteKey:
        cycle === "yearly"
          ? "license.plan.business.noteYearly"
          : "license.plan.business.noteMonthly",
      fallbackBillingNote:
        cycle === "yearly" ? "Billed $359.88 / yr per server" : "Billed monthly per server",
      featureKeys: [
        { key: "license.plan.business.f1", fallback: "Everything in Pro" },
        { key: "license.plan.business.f2", fallback: "Custom logo (upload or URL)" },
        { key: "license.plan.business.f3", fallback: "Custom 502/503 error pages" },
      ],
    },
  ];

  return defs.map((plan) => {
    const rank = TIER_RANK[plan.id];
    const isCurrent = plan.id === currentTier;
    const isRecommended =
      (currentTier === "free" && plan.id === "pro") ||
      (currentTier === "pro" && plan.id === "business");
    const action = isCurrent ? "current" : rank > currentRank ? "upgrade" : "included";

    return {
      ...plan,
      isCurrent,
      isRecommended,
      action,
    };
  });
}

/**
 * Fetches the current server license state and invalidates branding queries whenever a newer lease arrives.
 */
export function useLicenseQuery() {
  const client = useQueryClient();
  const seenKeyRef = useRef<string | null>(null);
  const query = useQuery({
    queryKey: ["license"],
    queryFn: ({ signal }) => api<EffectiveLicenseState>("/license", { signal }),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  useEffect(() => {
    const license = query.data;
    if (!license) return;
    const key = `${license.tier}:${license.status}:${license.lastRefreshedAt ?? ""}`;
    const prevKey = seenKeyRef.current;
    seenKeyRef.current = key;
    const refreshedAtMs = license.lastRefreshedAt ? Date.parse(license.lastRefreshedAt) : Number.NaN;
    const justRefreshed = Number.isFinite(refreshedAtMs) && Date.now() - refreshedAtMs < 15_000;
    if ((prevKey !== null && prevKey !== key) || (prevKey === null && justRefreshed)) {
      void client.invalidateQueries({ queryKey: ["platform-branding"] });
      void client.invalidateQueries({ queryKey: ["platform-status-page"] });
    }
  }, [query.data, client]);

  return query;
}

export function LicenseSettings({ user }: LicenseSettingsProps) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const [billingCycle, setBillingCycle] = useState<BillingCycle>("yearly");
  const compareCaptionId = useId();

  const query = useLicenseQuery();

  const refresh = useMutation({
    mutationFn: () =>
      api<EffectiveLicenseState>("/license/refresh", {
        method: "POST",
        body: {},
      }),
    onSuccess: (updated) => {
      client.setQueryData(["license"], updated);
      void client.invalidateQueries({ queryKey: ["platform-branding"] });
      void client.invalidateQueries({ queryKey: ["platform-status-page"] });
    },
  });

  const license = query.data;
  const checking = t("license.checking", "Checking");
  const unavailable = t("license.unavailable", "Unavailable");
  const appOrigin = license?.appOrigin ?? "https://app.servus.run";
  const baseUpgradeUrl = license?.upgradeUrl ?? `${appOrigin}/billing`;
  const buildUpgradeHref = (opts?: { tier?: LicenseTier }) => {
    try {
      const url = new URL(baseUpgradeUrl, appOrigin);
      url.searchParams.set("interval", billingCycle);
      if (opts?.tier && opts.tier !== "free") url.searchParams.set("tier", opts.tier);
      return url.toString();
    } catch {
      return baseUpgradeUrl;
    }
  };
  const upgradeUrl = buildUpgradeHref();
  const admin = user.role === "admin";
  const currentTier: LicenseTier = license?.tier ?? "free";

  const statusText = (status: LicenseStatus): string => {
    switch (status) {
      case "active":
        return t("license.status.active", "Active");
      case "past_due":
        return t("license.status.pastDue", "Past due");
      case "expired":
        return license?.tier && license.tier !== "free"
          ? t("license.status.subscriptionExpired", "Subscription expired")
          : t("license.status.expired", "Lease expired");
      case "revoked":
        return t("license.status.revoked", "Revoked");
      default:
        return t("license.status.free", "Free");
    }
  };

  const accountBadge = !license
    ? { tone: "neutral" as const, text: checking }
    : !license.enforced
      ? { tone: "neutral" as const, text: t("license.badge.local", "Local mode") }
      : license.linked
        ? { tone: "success" as const, text: t("license.badge.linked", "Linked") }
        : { tone: "warning" as const, text: t("license.badge.unlinked", "Not linked") };

  const pqSummary = !license
    ? checking
    : !license.enforced
      ? t("license.localMode", "Local permissive mode")
      : license.pqVerified
        ? t("license.pqVerified", "Ed25519 + ML-DSA-65 verified · X25519 + ML-KEM-768 E2E")
        : t("license.pqFallback", "Offline lease missing or expired · Free fallback active");

  const accountValue = query.isPending ? checking : license?.ownerEmail ?? user.email;
  const serverDisplay = query.isPending
    ? checking
    : license?.hostname ?? license?.serverName ?? unavailable;
  const billingSummary = query.isPending
    ? checking
    : license?.graceUntil
      ? `${t("license.graceUntilShort", "Grace period until")} ${formatLicenseDate(license.graceUntil, locale, unavailable)}`
      : license?.subscriptionExpiresAt
        ? `${t("license.paidUntil", "Paid until")} ${formatLicenseDate(license.subscriptionExpiresAt, locale, unavailable)}`
        : t("license.freeNoSub", "Free · no subscription");

  const plans = buildLicensePlans(currentTier, billingCycle);

  const renderCompareCell = (value: boolean | "unlimited", tier: LicenseTier) => {
    const activeCol = currentTier === tier ? "is-current-col" : undefined;
    if (value === "unlimited") {
      return (
        <td className={activeCol}>
          <span className="sv-plan-compare-unlimited">{t("license.unlimited", "Unlimited")}</span>
        </td>
      );
    }
    if (value) {
      return (
        <td className={activeCol}>
          <Check size={15} className="sv-license-icon-ok" aria-hidden="true" />
          <span className="sr-only">{t("license.compare.yes", "Included")}</span>
        </td>
      );
    }
    return (
      <td className={activeCol}>
        <Minus size={14} className="sv-license-icon-lock" aria-hidden="true" />
        <span className="sr-only">{t("license.compare.no", "Not included")}</span>
      </td>
    );
  };

  return (
    <div className="settings-group">
      {query.error ? (
        <div className="error-notice" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>{errorMessage(query.error)}</span>
        </div>
      ) : null}

      <SettingsSection
        id="license"
        title={t("license.section.current", "Current plan")}
        description={t(
          "license.section.currentDesc",
          "Active plan for this server and linked servus.run account.",
        )}
        icon={<ShieldCheck size={16} aria-hidden="true" />}
        actions={
          license ? (
            <InlineActions>
              <StatusPill tone={tierTone(license.tier, license.status)}>
                {tierLabel(license.tier)}
              </StatusPill>
              {license.status !== "free" ? (
                <StatusPill tone={statusTone(license.status)}>
                  {statusText(license.status)}
                </StatusPill>
              ) : null}
            </InlineActions>
          ) : null
        }
        compactHeader
      >
        <div className="sv-license-summary-wrap">
          <div className="sv-license-summary">
            <div className="sv-license-tile">
              <span className="sv-license-tile-label">
                {t("license.summary.account", "Servus account")}
              </span>
              <div className="sv-license-tile-value">
                <span>{accountValue}</span>
                <StatusPill tone={accountBadge.tone}>{accountBadge.text}</StatusPill>
              </div>
              {!query.isPending && license?.ownerEmail && license.ownerEmail !== user.email ? (
                <small className="sv-license-tile-sub">
                  {t("license.signedInAs", "Signed in as")}: {user.email}
                </small>
              ) : null}
            </div>

            <div className="sv-license-tile">
              <span className="sv-license-tile-label">
                {t("license.summary.server", "Server")}
              </span>
              <div className="sv-license-tile-value is-mono">{serverDisplay}</div>
              {!query.isPending &&
              license?.hostname &&
              license.serverName &&
              license.serverName !== license.hostname ? (
                <small className="sv-license-tile-sub">{license.serverName}</small>
              ) : null}
            </div>

            <div className="sv-license-tile">
              <span className="sv-license-tile-label">
                {t("license.summary.billing", "Billing")}
              </span>
              <div className="sv-license-tile-value">{billingSummary}</div>
            </div>
          </div>
        </div>

        {license?.lastRefreshError ? (
          <div className="error-notice" style={{ marginTop: 12 }}>
            <CircleAlert size={16} aria-hidden="true" />
            <span>
              {t("license.syncWarning", "Last background sync warning")}: {license.lastRefreshError}
              {license.pqVerified && license.leaseExpiresAt
                ? ` (${t("license.offlineLeaseValidUntil", "Offline lease remains active until")} ${formatLicenseDate(license.leaseExpiresAt, locale, unavailable, true)})`
                : ""}
            </span>
          </div>
        ) : null}

        {refresh.error ? (
          <div className="error-notice" role="alert" style={{ marginTop: 12 }}>
            <CircleAlert size={16} aria-hidden="true" />
            <span>{errorMessage(refresh.error)}</span>
          </div>
        ) : null}

        <div className="sv-license-actions">
          <a
            href={upgradeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="button button-primary"
          >
            <span>
              {currentTier === "business"
                ? t("license.manageBilling", "Manage billing")
                : t("license.upgradePlan", "Upgrade plan")}
            </span>
            <ExternalLink size={14} aria-hidden="true" />
          </a>

          <a
            href={`${appOrigin}/servers`}
            target="_blank"
            rel="noopener noreferrer"
            className="button"
          >
            <span>{t("license.manageServersShort", "Manage servers")}</span>
            <ExternalLink size={14} aria-hidden="true" />
          </a>

          {admin && license?.linked ? (
            <button
              type="button"
              className="button"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              <RefreshCw
                size={14}
                className={refresh.isPending ? "spin" : undefined}
                aria-hidden="true"
              />
              <span>
                {refresh.isPending
                  ? t("license.refreshing", "Refreshing...")
                  : t("license.refresh", "Refresh license")}
              </span>
            </button>
          ) : null}
        </div>

        <details className="sv-license-details">
          <summary className="sv-license-details-summary">
            <span>{t("license.technicalDetails", "Technical & license details")}</span>
          </summary>
          <div className="sv-license-details-body">
            <DetailList>
              <DetailRow label={t("license.signedInAs", "Signed in as")} value={user.email} />
              <DetailRow
                label={t("license.panelRole", "Workspace role")}
                value={<span className="capitalize">{user.role}</span>}
              />
              <DetailRow
                label={t("license.machineId", "Machine ID")}
                mono
                value={query.isPending ? checking : license?.machineId ?? unavailable}
              />
              <DetailRow
                label={t("license.accountPortal", "Account portal")}
                mono
                value={
                  <a
                    href={appOrigin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sv-license-link"
                  >
                    <span>{appOrigin}</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                }
              />
              <DetailRow label={t("license.cryptography", "Post-quantum trust")} value={pqSummary} />
              <DetailRow
                label={t("license.lastSync", "Last lease sync")}
                value={
                  query.isPending
                    ? checking
                    : formatLicenseDate(
                        license?.lastRefreshedAt,
                        locale,
                        t("license.neverSynced", "Never synced"),
                        true,
                      )
                }
              />
              <DetailRow
                label={t("license.leaseExpires", "Offline lease expires")}
                value={
                  query.isPending
                    ? checking
                    : formatLicenseDate(
                        license?.leaseExpiresAt,
                        locale,
                        t("license.notIssued", "Not issued"),
                        true,
                      )
                }
              />
              {license?.graceUntil ? (
                <DetailRow
                  label={t("license.graceUntil", "Billing grace period until")}
                  value={formatLicenseDate(license.graceUntil, locale, unavailable, true)}
                />
              ) : null}
            </DetailList>
          </div>
        </details>
      </SettingsSection>

      <SettingsSection
        id="license-plans"
        title={t("license.section.plans", "Plans & comparison")}
        description={t(
          "license.section.plansDesc",
          "Per-server licensing. Unlimited projects and databases on every plan.",
        )}
        icon={<Layers size={16} aria-hidden="true" />}
        actions={
          <SegmentedControl<BillingCycle>
            ariaLabel={t("license.billingInterval", "Billing interval")}
            value={billingCycle}
            onChange={setBillingCycle}
            options={[
              { value: "yearly", label: t("license.cycle.yearly", "Yearly (up to -33%)") },
              { value: "monthly", label: t("license.cycle.monthly", "Monthly") },
            ]}
          />
        }
        compactHeader
      >
        <div className="sv-license-plans-wrap">
          <div className="sv-license-plans">
            {plans.map((plan) => (
              <article
                key={plan.id}
                className="sv-plan-card"
                data-current={plan.isCurrent ? "true" : undefined}
                data-recommended={plan.isRecommended ? "true" : undefined}
              >
                <header className="sv-plan-card-head">
                  <div className="sv-plan-card-title-row">
                    <h4>{plan.name}</h4>
                    {plan.isCurrent ? (
                      <StatusPill tone="success">
                        {t("license.plan.currentBadge", "Current")}
                      </StatusPill>
                    ) : plan.isRecommended ? (
                      <StatusPill tone="accent">
                        {t("license.plan.recommendedBadge", "Recommended")}
                      </StatusPill>
                    ) : null}
                  </div>
                  <p>{t(plan.taglineKey, plan.fallbackTagline)}</p>
                </header>

                <div className="sv-plan-card-price">
                  <div className="sv-plan-card-price-row">
                    <strong>{plan.price}</strong>
                    <span>{t(plan.unitKey, plan.fallbackUnit)}</span>
                  </div>
                  <small>{t(plan.billingNoteKey, plan.fallbackBillingNote)}</small>
                </div>

                <ul className="sv-plan-card-list">
                  {plan.featureKeys.map((item) => (
                    <li key={item.key}>
                      <Check size={14} className="sv-license-icon-ok" aria-hidden="true" />
                      <span>{t(item.key, item.fallback)}</span>
                    </li>
                  ))}
                </ul>

                <footer className="sv-plan-card-foot">
                  {plan.action === "upgrade" ? (
                    <a
                      href={buildUpgradeHref({ tier: plan.id })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={plan.isRecommended ? "button button-primary" : "button"}
                    >
                      <span>
                        {plan.id === "pro"
                          ? t("license.plan.upgradePro", "Upgrade to Pro")
                          : t("license.plan.upgradeBusiness", "Upgrade to Business")}
                      </span>
                      <ExternalLink size={14} aria-hidden="true" />
                    </a>
                  ) : plan.action === "current" ? (
                    plan.id === "free" ? (
                      <span className="sv-plan-muted-status">
                        {t("license.plan.currentPlan", "Current plan")}
                      </span>
                    ) : (
                      <a
                        href={upgradeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button"
                      >
                        <span>{t("license.manageBilling", "Manage billing")}</span>
                        <ExternalLink size={14} aria-hidden="true" />
                      </a>
                    )
                  ) : (
                    <span className="sv-plan-muted-status">
                      {t("license.plan.includedInPlan", "Included in your plan")}
                    </span>
                  )}
                </footer>
              </article>
            ))}
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby={compareCaptionId}
          className="sv-plan-compare-wrap"
        >
          <table className="sv-plan-compare">
            <caption id={compareCaptionId} className="sr-only">
              {t("license.compare.title", "Plan feature comparison")}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("license.compare.feature", "Feature")}</th>
                <th scope="col" className={currentTier === "free" ? "is-current-col" : undefined}>
                  Free
                </th>
                <th scope="col" className={currentTier === "pro" ? "is-current-col" : undefined}>
                  Pro
                </th>
                <th scope="col" className={currentTier === "business" ? "is-current-col" : undefined}>
                  Business
                </th>
              </tr>
            </thead>
            <tbody>
              {LICENSE_COMPARISON_ROWS.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{t(row.labelKey, row.fallbackLabel)}</th>
                  {renderCompareCell(row.free, "free")}
                  {renderCompareCell(row.pro, "pro")}
                  {renderCompareCell(row.business, "business")}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SettingsSection>
    </div>
  );
}
