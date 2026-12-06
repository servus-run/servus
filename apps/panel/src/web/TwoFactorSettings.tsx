import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, ShieldCheck } from "lucide-react";
import type { TwoFactorSetup, TwoFactorStatus } from "../shared/two-factor.js";
import { api, errorMessage } from "./api.js";
import { useCopyFeedback } from "./clipboard.js";
import { QrCodeSvg } from "./qrcode-svg.js";
import {
  Field,
  InlineActions,
  PasswordInput,
  SettingsSection,
  SettingsSubpanel,
  StatusPill,
  TextArea,
  TextInput,
} from "./ui/index.js";
import "./TwoFactorSettings.css";

type Operation = "setup" | "enable" | "disable";
type Result = TwoFactorSetup | { enabled: true; recoveryCodes: string[] } | { enabled: false };
const queryKey = ["local-two-factor"];

export function TwoFactorSettings() {
  const id = useId();
  const client = useQueryClient();
  const error = useRef<HTMLDivElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const recoveryInput = useRef<HTMLTextAreaElement>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<TwoFactorSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const { copiedKey, announcement: copyAnnouncement, copyValue } = useCopyFeedback();

  const downloadRecoveryCodes = (codes: string[]) => {
    const content = `Servus two-factor recovery codes\nGenerated: ${new Date().toISOString()}\n\n${codes.join("\n")}\n`;
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = "servus-recovery-codes.txt";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const status = useQuery({
    queryKey,
    queryFn: () => api<TwoFactorStatus>("/auth/two-factor"),
    retry: false,
  });

  const change = useMutation({
    gcTime: 0,
    mutationFn: ({ operation, currentPassword, code }: { operation: Operation; currentPassword: string; code: string }) =>
      api<Result>(`/auth/two-factor/${operation}`, {
        method: "POST",
        body: { currentPassword, ...(operation !== "setup" ? { code } : {}) },
      }),
    onSuccess: (result) => {
      setPassword("");
      setCode("");
      if ("secret" in result) {
        setEnrollment(result);
        requestAnimationFrame(() => passwordInput.current?.focus());
      } else {
        setEnrollment(null);
        setRecoveryCodes(result.enabled ? result.recoveryCodes : null);
        client.setQueryData<TwoFactorStatus>(queryKey, {
          available: true,
          enabled: result.enabled,
          pending: false,
          recoveryCodesRemaining: result.enabled ? result.recoveryCodes.length : 0,
        });
        if (result.enabled) requestAnimationFrame(() => recoveryInput.current?.focus());
      }
      void client.invalidateQueries({ queryKey, exact: true });
    },
    onError: () => {
      setCode("");
      requestAnimationFrame(() => error.current?.focus());
    },
  });

  const enabled = status.data?.enabled ?? false;
  const operation: Operation = enabled ? "disable" : enrollment ? "enable" : "setup";
  const clearError = () => {
    if (change.isError) change.reset();
  };

  return (
    <SettingsSection
      headingId={`${id}-heading`}
      className="two-factor-settings"
      title="Two-factor authentication"
      description={<span id={`${id}-help`}>Protect local password sign-in with an authenticator app.</span>}
      icon={<ShieldCheck size={16} aria-hidden="true" />}
      actions={
        status.data?.available ? (
          <StatusPill tone={enabled ? "success" : "neutral"}>{enabled ? "Enabled" : "Not enabled"}</StatusPill>
        ) : undefined
      }
    >
      {status.isPending ? (
        <p className="sv-settings-status-line" role="status">
          Loading authenticator settings...
        </p>
      ) : status.error ? (
        <div className="error-notice" role="alert" style={{ margin: 0 }}>
          {errorMessage(status.error)}
        </div>
      ) : !status.data?.available ? (
        <p className="sv-settings-status-line">Sign in with your local password to manage this authenticator.</p>
      ) : (
        <div className="sv-settings-form">
          <span className="sr-only" role="status" aria-live="polite">
            {copyAnnouncement}
          </span>
          <p className="sv-settings-status-line" role="status">
            {enabled ? `Enabled. ${status.data.recoveryCodesRemaining} recovery codes remain.` : "Not enabled."}
          </p>

          {recoveryCodes ? (
            <SettingsSubpanel>
              <p id={`${id}-recovery-help`} className="sv-ui-description">
                Each code works once if your authenticator is unavailable. These codes are shown only now. Save them in
                a secure place before closing this section.
              </p>
              <Field htmlFor={`${id}-recovery`} label="Save your recovery codes">
                <TextArea
                  ref={recoveryInput}
                  id={`${id}-recovery`}
                  mono
                  rows={10}
                  value={recoveryCodes.join("\n")}
                  readOnly
                  aria-describedby={`${id}-recovery-help`}
                  spellCheck={false}
                />
              </Field>
              <InlineActions>
                <button
                  type="button"
                  className="button"
                  onClick={() => void copyValue("recovery-codes", recoveryCodes.join("\n"), "Recovery codes")}
                >
                  {copiedKey === "recovery-codes" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copiedKey === "recovery-codes" ? "Copied" : "Copy codes"}
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => downloadRecoveryCodes(recoveryCodes)}
                >
                  <Download size={14} aria-hidden="true" />
                  Download .txt
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setRecoveryCodes(null);
                    change.reset();
                  }}
                >
                  I saved my recovery codes
                </button>
              </InlineActions>
            </SettingsSubpanel>
          ) : null}

          {enrollment ? (
            <SettingsSubpanel className="two-factor-setup">
              <p className="sv-ui-description">
                Scan the QR code or enter the setup key in your authenticator app, then enter a six-digit code below.
                Setup expires at {new Date(enrollment.expiresAt).toLocaleTimeString()}.
              </p>
              <div className="two-factor-enroll-grid">
                <div className="two-factor-qr">
                  <QrCodeSvg value={enrollment.uri} size={176} label="Authenticator QR code" />
                </div>
                <div className="two-factor-keys">
                  <Field
                    htmlFor={`${id}-secret`}
                    label="Manual setup key"
                    description="Use time-based codes, six digits and a 30-second interval."
                    descriptionId={`${id}-secret-help`}
                  >
                    <div className="two-factor-copy-row">
                      <TextInput
                        id={`${id}-secret`}
                        mono
                        value={enrollment.secret}
                        readOnly
                        spellCheck={false}
                        aria-describedby={`${id}-secret-help`}
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="button button-small"
                        onClick={() => void copyValue("setup-secret", enrollment.secret, "Setup key")}
                      >
                        {copiedKey === "setup-secret" ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Copy size={14} aria-hidden="true" />
                        )}
                        {copiedKey === "setup-secret" ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </Field>
                  <Field htmlFor={`${id}-uri`} label="Authenticator setup URI">
                    <TextArea id={`${id}-uri`} mono value={enrollment.uri} rows={3} readOnly spellCheck={false} />
                  </Field>
                </div>
              </div>
            </SettingsSubpanel>
          ) : null}

          <form
            className="sv-settings-form-compact"
            method="post"
            action={`/api/v1/auth/two-factor/${operation}`}
            aria-labelledby={`${id}-heading`}
            aria-describedby={`${id}-help`}
            onSubmit={(event) => {
              event.preventDefault();
              change.mutate({ operation, currentPassword: password, code });
            }}
          >
            <Field htmlFor={`${id}-password`} label="Current password (required)">
              <PasswordInput
                ref={passwordInput}
                id={`${id}-password`}
                name="currentPassword"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  clearError();
                }}
                autoComplete="current-password"
                maxLength={128}
                required
                disabled={change.isPending}
              />
            </Field>

            {operation !== "setup" ? (
              <Field
                htmlFor={`${id}-code`}
                label={
                  enabled ? "Authenticator or recovery code (required)" : "Six-digit authenticator code (required)"
                }
              >
                <TextInput
                  id={`${id}-code`}
                  name="code"
                  type="text"
                  mono
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value);
                    clearError();
                  }}
                  inputMode={enabled ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={enabled ? 64 : 6}
                  pattern={enabled ? undefined : "[0-9]{6}"}
                  required
                  disabled={change.isPending}
                />
              </Field>
            ) : null}

            {change.error ? (
              <div ref={error} className="error-notice" role="alert" tabIndex={-1} style={{ margin: 0 }}>
                {errorMessage(change.error)}
              </div>
            ) : null}

            <InlineActions className="heading-actions">
              <button
                type="submit"
                className={`button ${enabled ? "button-danger" : "button-primary"}`}
                disabled={change.isPending}
              >
                {change.isPending
                  ? "Saving..."
                  : enabled
                    ? "Disable two-factor authentication"
                    : enrollment
                      ? "Enable authenticator"
                      : "Set up authenticator"}
              </button>
              {enrollment ? (
                <button
                  type="button"
                  className="button"
                  disabled={change.isPending}
                  onClick={() => {
                    setEnrollment(null);
                    setPassword("");
                    setCode("");
                    change.reset();
                  }}
                >
                  Cancel setup
                </button>
              ) : null}
            </InlineActions>
          </form>
        </div>
      )}
    </SettingsSection>
  );
}
