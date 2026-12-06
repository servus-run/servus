import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe2, RefreshCw } from "lucide-react";
import type { HostDomainStatus } from "../shared/host-domain.js";
import { api, errorMessage } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import { formatDateTimeLocalized, useI18n } from "./i18n.js";
import { DetailList, DetailRow, SettingsSection, StatusPill } from "./ui/index.js";

export function useHostDomain() {
  return useQuery({
    queryKey: ["host-domain"],
    queryFn: () => api<HostDomainStatus>("/host-domain"),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.busy || (query.state.data?.enabled && !query.state.data.ready) ? 3000 : 60_000,
    refetchIntervalInBackground: false,
  });
}

function formatHostDomainError(raw: string, unavailableFallback: string): string {
  if (/HOST_DOMAINS_UNAVAILABLE|domain API has not been configured/i.test(raw)) {
    return unavailableFallback;
  }
  return raw.replace(/^Servus API error:\s*/i, "");
}

export function HostDomainSettings() {
  const client = useQueryClient();
  const { locale, t } = useI18n();
  const query = useHostDomain();
  const value = query.data;

  const sync = useMutation({
    mutationFn: () =>
      api<HostDomainStatus>("/host-domain/sync", {
        method: "POST",
        body: {},
      }),
    onSuccess: (next) => {
      client.setQueryData(["host-domain"], next);
      void client.invalidateQueries({ queryKey: ["host-domain"] });
    },
  });

  const statusText = value
    ? value.busy
      ? t("hostDomain.status.syncing", "Synchronizing")
      : value.ready
        ? t("hostDomain.status.ready", "Ready")
        : value.enabled
          ? t("hostDomain.status.configuring", "Configuring")
          : value.available
            ? t("hostDomain.status.pending", "Pending")
            : t("hostDomain.status.unavailable", "Unavailable")
    : null;

  const statusTone = value
    ? value.ready
      ? "success"
      : value.busy || value.enabled
        ? "accent"
        : value.available
          ? "warning"
          : "neutral"
    : "neutral";

  const friendlyError = value?.lastError
    ? formatHostDomainError(
        value.lastError,
        t("hostDomain.unavailableFriendly", "Managed host domains are not enabled on this server yet."),
      )
    : null;

  return (
    <SettingsSection
      id="host-domain"
      title={t("hostDomain.title", "Servus domain")}
      description={t(
        "hostDomain.description",
        "Managed panel hostname, DNS verification, and automatic TLS certificate status.",
      )}
      icon={<Globe2 size={16} aria-hidden="true" />}
      actions={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {statusText ? <StatusPill tone={statusTone}>{statusText}</StatusPill> : null}
          {value?.available ? (
            <button
              type="button"
              className="button"
              disabled={sync.isPending || value.busy}
              onClick={() => sync.mutate()}
            >
              <RefreshCw size={14} className={sync.isPending || value.busy ? "spin" : undefined} aria-hidden="true" />
              <span>{sync.isPending || value.busy ? t("hostDomain.syncing", "Syncing...") : t("hostDomain.sync", "Sync & verify")}</span>
            </button>
          ) : null}
        </div>
      }
      compactHeader
    >
      {query.isPending ? (
        <p className="sv-settings-status-line">{t("hostDomain.loading", "Loading domain settings...")}</p>
      ) : query.error ? (
        <FeatureError error={query.error} />
      ) : value ? (
        <div className="sv-settings-form">
          <DetailList>
            <DetailRow label={t("common.status", "Status")} value={<strong role="status">{statusText}</strong>} />
            {value.hostname ? (
              <DetailRow
                label={t("hostDomain.panelAddress", "Panel address")}
                mono
                className="host-domain-address"
                value={
                  value.ready ? (
                    <a className="mono" href={`https://${value.hostname}`} target="_blank" rel="noreferrer">
                      {value.hostname}
                    </a>
                  ) : (
                    value.hostname
                  )
                }
              />
            ) : null}
            {value.ip ? <DetailRow label={t("hostDomain.serverIp", "Server IP")} mono value={value.ip} /> : null}
            {value.hostname ? (
              <DetailRow
                label={t("hostDomain.dns", "DNS")}
                value={
                  value.dnsStatus === "ready"
                    ? t("hostDomain.dnsConfigured", "Configured")
                    : t("hostDomain.dnsPending", "Pending")
                }
              />
            ) : null}
            {value.certificateExpiresAt ? (
              <DetailRow
                label={t("hostDomain.certExpires", "Certificate expires")}
                value={formatDateTimeLocalized(value.certificateExpiresAt, locale, true)}
              />
            ) : null}
          </DetailList>
          {value.lastSyncAt ? (
            <p className="sv-ui-description">
              {t("hostDomain.lastSync", "Last synchronized")}: {formatDateTimeLocalized(value.lastSyncAt, locale, true)}
            </p>
          ) : null}
          {sync.error ? (
            <p className="error-notice" role="status" style={{ margin: 0 }}>
              {errorMessage(sync.error)}
            </p>
          ) : null}
          {friendlyError ? (
            <p className="error-notice" role="status" style={{ margin: 0 }}>
              {friendlyError}
            </p>
          ) : null}
        </div>
      ) : null}
    </SettingsSection>
  );
}
