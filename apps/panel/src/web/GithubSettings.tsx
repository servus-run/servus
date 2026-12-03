import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import { api } from "./api.js";
import { FeatureError, FeatureModal } from "./feature-ui.js";
import { Field, InlineActions, PasswordInput, SettingsSection, StatusPill } from "./ui/index.js";

type GithubConnection = { connected: boolean; username?: string };

export function useGithubConnection(enabled: boolean) {
  return useQuery({
    queryKey: ["github-connection"],
    queryFn: () => api<GithubConnection>("/integrations/github"),
    enabled,
    retry: false,
  });
}

export function GithubSettings() {
  const id = useId();
  const client = useQueryClient();
  const connection = useGithubConnection(true);
  const [token, setToken] = useState("");
  const [disconnect, setDisconnect] = useState(false);

  const save = useMutation({
    mutationFn: () => api<GithubConnection>("/integrations/github", { method: "PUT", body: { token } }),
    onSuccess: (result) => {
      client.setQueryData(["github-connection"], result);
      setToken("");
    },
  });

  const remove = useMutation({
    mutationFn: () => api<GithubConnection>("/integrations/github", { method: "DELETE" }),
    onSuccess: (result) => {
      client.setQueryData(["github-connection"], result);
      setDisconnect(false);
    },
  });

  const connected = Boolean(connection.data?.connected);

  return (
    <SettingsSection
      id="github-connection"
      title="GitHub connection"
      description="Save one token for GitHub repositories used across projects. Only administrators can manage or assign it."
      icon={<GitBranch size={16} aria-hidden="true" />}
      actions={
        !connection.isPending && !connection.error ? (
          <StatusPill tone={connected ? "success" : "neutral"}>
            {connected ? "Connected" : "Not configured"}
          </StatusPill>
        ) : undefined
      }
    >
      {connection.isPending ? (
        <p className="sv-settings-status-line">Loading connection...</p>
      ) : connection.error ? (
        <FeatureError error={connection.error} />
      ) : (
        <div className="sv-settings-form">
          <p className="sv-settings-status-line" role="status">
            {connected
              ? "GitHub token saved. Access is checked during deployment."
              : "No GitHub token saved."}
          </p>
          <form
            className="sv-settings-form-compact"
            aria-label="GitHub connection"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <Field
              htmlFor={`${id}-token`}
              label="Access token"
              description="Use a token with read access to the repositories you need. The token is encrypted and cannot be viewed again."
              descriptionId="github-token-help"
              required
            >
              <PasswordInput
                id={`${id}-token`}
                name="github-token"
                autoComplete="new-password"
                aria-describedby="github-token-help"
                maxLength={4096}
                required
                value={token}
                onChange={(event) => setToken(event.target.value)}
                toggleLabelShow="Show token"
                toggleLabelHide="Hide token"
              />
            </Field>
            <FeatureError error={save.error} />
            {save.isSuccess ? (
              <p className="sv-ui-description" role="status">
                Connection saved. New deployments will use this token.
              </p>
            ) : null}
            <InlineActions>
              <button className="button button-primary" type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving..." : connected ? "Replace token" : "Save connection"}
              </button>
              {connected ? (
                <button type="button" className="button" onClick={() => setDisconnect(true)}>
                  Disconnect GitHub
                </button>
              ) : null}
            </InlineActions>
          </form>
        </div>
      )}

      {disconnect ? (
        <FeatureModal
          title="Disconnect GitHub?"
          description="Running services and queued deployments are unchanged. New deployments using this connection will need another token."
          onClose={() => setDisconnect(false)}
        >
          <FeatureError error={remove.error} />
          <div className="settings-modal-actions" style={{ paddingTop: 14 }}>
            <button type="button" className="button" onClick={() => setDisconnect(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Disconnect
            </button>
          </div>
        </FeatureModal>
      ) : null}
    </SettingsSection>
  );
}
