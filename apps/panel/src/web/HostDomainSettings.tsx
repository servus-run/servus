import { useQuery } from "@tanstack/react-query";
import { Globe2 } from "lucide-react";
import type { HostDomainStatus } from "../shared/host-domain.js";
import { api } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import { DetailList, DetailRow, SettingsSection, StatusPill } from "./ui/index.js";

export function useHostDomain() {
  return useQuery({
    queryKey: ["host-domain"],
    queryFn: () => api<HostDomainStatus>("/host-domain"),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.busy || (query.state.data?.enabled && !query.state.data.ready) ? 3000 : 60_000,
  });
}

export function HostDomainSettings() {
  const query = useHostDomain();
  const value = query.data;

  const statusText = value
    ? value.busy
      ? "Synchronizing"
      : value.ready
        ? "Ready"
        : value.enabled
          ? "Configuring"
          : value.available
            ? "Pending"
            : "Unavailable"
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

  return (
    <SettingsSection
      id="host-domain"
      title="Servus domain"
      description="Managed panel hostname, DNS verification, and automatic TLS certificate status."
      icon={<Globe2 size={16} aria-hidden="true" />}
      actions={statusText ? <StatusPill tone={statusTone}>{statusText}</StatusPill> : undefined}
      compactHeader
    >
      {query.isPending ? (
        <p className="sv-settings-status-line">Loading domain settings...</p>
      ) : query.error ? (
        <FeatureError error={query.error} />
      ) : value ? (
        <div className="sv-settings-form">
          <DetailList>
            <DetailRow label="Status" value={<strong role="status">{statusText}</strong>} />
            {value.hostname ? (
              <DetailRow
                label="Panel address"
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
            {value.ip ? <DetailRow label="Server IP" mono value={value.ip} /> : null}
            {value.hostname ? (
              <DetailRow label="DNS" value={value.dnsStatus === "ready" ? "Configured" : "Pending"} />
            ) : null}
            {value.certificateExpiresAt ? (
              <DetailRow
                label="Certificate expires"
                value={new Date(value.certificateExpiresAt).toLocaleString()}
              />
            ) : null}
          </DetailList>
          {value.lastSyncAt ? (
            <p className="sv-ui-description">Last synchronized {new Date(value.lastSyncAt).toLocaleString()}.</p>
          ) : null}
          {value.lastError ? (
            <p className="error-notice" role="status" style={{ margin: 0 }}>
              {value.lastError}
            </p>
          ) : null}
        </div>
      ) : null}
    </SettingsSection>
  );
}
