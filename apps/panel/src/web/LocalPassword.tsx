import { useId, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { api, errorMessage } from "./api.js";
import { Field, InlineActions, PasswordInput, SettingsSection } from "./ui/index.js";

export function LocalPasswordSettings() {
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordMismatch, setPasswordMismatch] = useState(false);
  const confirmation = useRef<HTMLInputElement>(null);

  const status = useQuery({
    queryKey: ["local-password"],
    queryFn: () => api<{ available: boolean }>("/auth/password"),
    retry: false,
  });

  const change = useMutation({
    mutationFn: () =>
      api<{ success: boolean }>("/auth/password", {
        method: "POST",
        body: { currentPassword, newPassword },
      }),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      if (confirmation.current) confirmation.current.value = "";
    },
  });

  if (!status.data?.available && !status.error) return null;

  return (
    <SettingsSection
      title="Local password"
      description="Confirm the change with your current password. Other active sessions will be signed out."
      icon={<ShieldCheck size={16} aria-hidden="true" />}
    >
      {status.error ? (
        <div className="error-notice" role="alert" style={{ margin: 0 }}>
          {errorMessage(status.error)}
        </div>
      ) : (
        <form
          className="sv-settings-form-compact"
          onSubmit={(event) => {
            event.preventDefault();
            if (confirmation.current?.value !== newPassword) {
              change.reset();
              setPasswordMismatch(true);
              confirmation.current?.focus();
              return;
            }
            change.mutate();
          }}
        >
          <Field htmlFor={`${id}-current`} label="Current password" required>
            <PasswordInput
              id={`${id}-current`}
              name="currentPassword"
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                change.reset();
              }}
              autoComplete="current-password"
              maxLength={128}
              disabled={change.isPending}
              required
            />
          </Field>

          <Field
            htmlFor={`${id}-new`}
            label="New password"
            description="Use at least 8 characters."
            descriptionId="local-password-help"
            required
          >
            <PasswordInput
              id={`${id}-new`}
              name="newPassword"
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                setPasswordMismatch(false);
                change.reset();
              }}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              aria-describedby="local-password-help"
              disabled={change.isPending}
              required
            />
          </Field>

          <Field
            htmlFor={`${id}-confirm`}
            label="Confirm new password"
            error={passwordMismatch ? "New passwords do not match." : undefined}
            errorId="local-password-mismatch"
            required
          >
            <PasswordInput
              ref={confirmation}
              id={`${id}-confirm`}
              name="passwordConfirmation"
              onChange={() => {
                setPasswordMismatch(false);
                change.reset();
              }}
              autoComplete="new-password"
              maxLength={128}
              aria-invalid={passwordMismatch}
              aria-describedby={passwordMismatch ? "local-password-mismatch" : undefined}
              disabled={change.isPending}
              required
            />
          </Field>

          {change.error ? (
            <div className="error-notice" role="alert" style={{ margin: 0 }}>
              {errorMessage(change.error)}
            </div>
          ) : null}
          {change.isSuccess ? (
            <p className="sv-ui-description" role="status">
              Password updated. Other sessions have been signed out.
            </p>
          ) : null}
          <InlineActions>
            <button type="submit" className="button button-primary" disabled={change.isPending}>
              {change.isPending ? "Updating..." : "Update password"}
            </button>
          </InlineActions>
        </form>
      )}
    </SettingsSection>
  );
}
