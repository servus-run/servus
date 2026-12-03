import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { api } from "./api.js";
import { FeatureError, FeatureModal } from "./feature-ui.js";
import { Field, InlineActions, SettingsSection, StatusPill, TextInput } from "./ui/index.js";

type Settings = { email: string; staging: boolean };

export function HttpsSettings({
  configured,
  recoveryRequired,
  busy,
}: {
  configured: boolean;
  access?: "direct" | "external";
  recoveryRequired: boolean;
  busy: boolean;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"migrate" | "migrate-external" | "recover" | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
  }, [confirm]);

  const query = useQuery({
    queryKey: ["https-settings"],
    queryFn: () => api<{ settings: Settings | null; defaultEmail: string }>("/settings/https"),
    retry: false,
  });

  const save = useMutation({
    mutationFn: (email: string) => api<{ settings: Settings }>("/settings/https", { method: "PUT", body: { email } }),
    onSuccess: (result) => {
      client.setQueryData(["https-settings"], result);
      setDraft(null);
    },
  });

  const change = useMutation({
    mutationFn: (action: "migrate" | "migrate-external" | "recover") =>
      api<{ ok: true }>(`/settings/https/${action}`, { method: "POST", body: { confirm: true } }),
    onSuccess: () => setConfirm(null),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["runtime"] });
    },
  });

  const value = draft ?? query.data?.settings?.email ?? query.data?.defaultEmail ?? "";

  return (
    <SettingsSection
      id="https-settings"
      title="Application HTTPS"
      description="Configure ACME certificate registration and managed HTTPS ingress for application domains."
      icon={<ShieldCheck size={16} aria-hidden="true" />}
      actions={
        recoveryRequired ? (
          <StatusPill tone="warning">Recovery required</StatusPill>
        ) : configured ? (
          <StatusPill tone="success">HTTPS enabled</StatusPill>
        ) : (
          <StatusPill tone="neutral">HTTP only</StatusPill>
        )
      }
    >
      <div className="sv-settings-form">
        {recoveryRequired ? (
          <p className="sv-settings-status-line" role="status">
            An earlier ingress change needs recovery before service changes can continue.
          </p>
        ) : null}

        {query.isPending ? (
          <p className="sv-settings-status-line">Loading HTTPS settings...</p>
        ) : query.error ? (
          <FeatureError error={query.error} />
        ) : (
          <form
            className="sv-settings-form-compact"
            aria-label="Application HTTPS settings"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate(value);
            }}
          >
            <Field
              htmlFor="certificate-contact-email"
              label="Certificate contact email"
              description="Used by the ACME provider for certificate renewal and expiry notifications."
              descriptionId="certificate-contact-email-help"
              required
            >
              <TextInput
                id="certificate-contact-email"
                type="email"
                name="acme-email"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={254}
                required
                aria-describedby="certificate-contact-email-help"
                value={value}
                onChange={(event) => {
                  setDraft(event.target.value);
                  save.reset();
                }}
              />
            </Field>
            <FeatureError error={save.error} />
            <InlineActions>
              <button type="submit" className="button button-primary" disabled={save.isPending}>
                {save.isPending ? "Saving..." : "Save HTTPS settings"}
              </button>
              {save.isSuccess ? (
                <p className="sv-ui-description" role="status">
                  HTTPS settings saved.
                </p>
              ) : null}
            </InlineActions>
          </form>
        )}

        {recoveryRequired ? (
          <InlineActions>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                change.reset();
                setConfirm("recover");
              }}
            >
              Recover ingress
            </button>
          </InlineActions>
        ) : !configured && query.data?.settings ? (
          <InlineActions className="https-actions">
            <button
              type="button"
              className="button"
              disabled={draft !== null || busy || save.isPending}
              onClick={() => {
                change.reset();
                setConfirm("migrate");
              }}
            >
              Enable HTTPS ingress
            </button>
            <button
              type="button"
              className="button"
              disabled={draft !== null || busy || save.isPending}
              onClick={() => {
                change.reset();
                setConfirm("migrate-external");
              }}
            >
              Use an existing TLS proxy
            </button>
          </InlineActions>
        ) : null}

        {change.isSuccess ? (
          <p className="sv-settings-status-line" role="status">
            Ingress operation completed. Checking status...
          </p>
        ) : null}
      </div>

      {confirm ? (
        <FeatureModal
          title={confirm === "recover" ? "Recover ingress?" : "Enable HTTPS ingress?"}
          description={
            confirm === "recover"
              ? "The previous proxy configuration will be restored if it can be verified safely."
              : confirm === "migrate-external"
                ? "The managed proxy will briefly restart. Configure your existing proxy to forward TLS for application domains to 127.0.0.1:18443 without terminating it. Existing proxy configuration is not changed."
                : "The managed proxy will briefly restart. Existing HTTP routes are restored if the change fails."
          }
          dismissible={!change.isPending}
          onClose={() => setConfirm(null)}
        >
          <FeatureError error={change.error} />
          <div className="modal-footer">
            <button
              ref={cancelRef}
              type="button"
              className="button"
              autoFocus
              disabled={change.isPending}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={change.isPending}
              onClick={() => change.mutate(confirm)}
            >
              {change.isPending ? "Working..." : confirm === "recover" ? "Recover ingress" : "Enable HTTPS"}
            </button>
          </div>
        </FeatureModal>
      ) : null}
    </SettingsSection>
  );
}
