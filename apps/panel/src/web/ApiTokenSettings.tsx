import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Copy, KeyRound, Plus } from "lucide-react";
import type { Project } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { useCopyFeedback } from "./clipboard.js";
import { SideDrawer } from "./SideDrawer.js";
import { useHostDomain } from "./HostDomainSettings.js";
import {
  ConfirmDialog,
  EmptyState,
  Field,
  Fieldset,
  InlineActions,
  RadioCardGroup,
  Select,
  SettingsSection,
  StatusPill,
  TextArea,
  TextInput,
} from "./ui/index.js";
import "./ApiTokenSettings.css";

interface Token {
  id: string;
  projectId: string;
  name: string;
  scope: "read" | "deploy";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

type ExpiryDays = "7" | "30" | "90" | "365";

export function ApiTokenSettings({ canCreateProject = false }: { canCreateProject?: boolean }) {
  const id = useId();
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [scope, setScope] = useState<"read" | "deploy">("read");
  const [expiresInDays, setExpiresInDays] = useState<ExpiryDays>("30");
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState("");
  const [revokingToken, setRevokingToken] = useState<Token | null>(null);
  const { copiedKey, announcement: copyAnnouncement, copyValue } = useCopyFeedback();

  const hostDomain = useHostDomain();
  const panelOrigin =
    hostDomain.data?.ready && hostDomain.data.hostname
      ? `https://${hostDomain.data.hostname}`
      : typeof window !== "undefined"
        ? window.location.origin
        : "";

  const nameInput = useRef<HTMLInputElement>(null);
  const secretInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) (secret ? secretInput.current : nameInput.current)?.focus();
  }, [open, secret]);

  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api<Project[]>("/projects") });
  const tokens = useQuery({ queryKey: ["api-tokens"], queryFn: () => api<{ tokens: Token[] }>("/auth/api-tokens") });

  const selectedProject = projects.data?.find((project) => project.id === projectId) ?? projects.data?.[0];
  const selected = selectedProject?.id ?? "";
  const effectiveScope = selectedProject?.canWrite ? scope : "read";

  const create = useMutation({
    mutationFn: () =>
      api<{ token: string }>("/auth/api-tokens", {
        method: "POST",
        body: { name, projectId: selected, scope: effectiveScope, expiresInDays: Number(expiresInDays) },
      }),
    onSuccess: (result) => {
      setSecret(result.token);
      setName("");
      void client.invalidateQueries({ queryKey: ["api-tokens"] });
    },
  });

  const revoke = useMutation({
    mutationFn: (tokenId: string) => api(`/auth/api-tokens/${tokenId}`, { method: "DELETE" }),
    onSuccess: () => {
      setRevokingToken(null);
      void client.invalidateQueries({ queryKey: ["api-tokens"] });
    },
  });

  const error = projects.error || tokens.error || revoke.error;

  function closeDialog() {
    setOpen(false);
    setSecret("");
    setName("");
    setScope("read");
    setExpiresInDays("30");
    create.reset();
  }

  return (
    <SettingsSection
      id="api-tokens"
      headingId="api-tokens-heading"
      className="api-token-settings"
      title="API tokens"
      description="Connect your CLI, automations and MCP clients to a project."
      icon={<KeyRound size={16} aria-hidden="true" />}
      actions={
        <button className="button button-primary" type="button" disabled={!selected} onClick={() => setOpen(true)}>
          <Plus size={16} aria-hidden="true" />
          Create token
        </button>
      }
    >
      <div className="sv-settings-form">
        <span className="sr-only" role="status" aria-live="polite">
          {copyAnnouncement}
        </span>
        {error ? (
          <div className="error-notice" role="alert" style={{ margin: 0 }}>
            {errorMessage(error)}
          </div>
        ) : null}

        {projects.isPending ? (
          <p className="sv-settings-status-line" role="status">
            Loading projects...
          </p>
        ) : !projects.error && !selectedProject ? (
          canCreateProject ? (
            <p className="sv-settings-status-line">
              Create a project to enable token creation. <a href="/">Go to projects</a>
            </p>
          ) : (
            <p className="sv-settings-status-line">Ask an administrator for access to a project to create a token.</p>
          )
        ) : null}

        {tokens.isPending ? (
          <p className="sv-settings-status-line" role="status">
            Loading tokens...
          </p>
        ) : tokens.data?.tokens.length ? (
          <div className="api-token-table-wrap">
            <table className="api-token-table" aria-label="API tokens">
              <thead>
                <tr>
                  <th scope="col">Token</th>
                  <th scope="col">Project</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Expires</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {tokens.data.tokens.map((token) => (
                  <tr key={token.id}>
                    <td data-label="Token">
                      <strong>{token.name}</strong>
                    </td>
                    <td data-label="Project">
                      {projects.data?.find((project) => project.id === token.projectId)?.name ?? "Project"}
                    </td>
                    <td data-label="Scope">{token.scope === "deploy" ? "Read & deploy" : "Read only"}</td>
                    <td data-label="Last used">
                      {token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString() : "Never"}
                    </td>
                    <td data-label="Expires">{new Date(token.expiresAt).toLocaleDateString()}</td>
                    <td data-label="Status">
                      {token.revokedAt ? (
                        <StatusPill tone="neutral">Revoked</StatusPill>
                      ) : (
                        <button
                          className="button button-small"
                          type="button"
                          disabled={revoke.isPending}
                          aria-label={`Revoke ${token.name}`}
                          onClick={() => setRevokingToken(token)}
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !tokens.error ? (
          <EmptyState
            icon={<KeyRound size={20} />}
            title="No API tokens yet"
            description="Create a project token when you're ready to connect an external tool."
          />
        ) : null}

        <div className="api-token-reference">
          <details>
            <summary>MCP client setup (Remote HTTP &amp; stdio)</summary>
            <p>
              <strong>Remote HTTP MCP:</strong> point any Streamable HTTP MCP client to{" "}
              <code>{panelOrigin ? `${panelOrigin}/api/v1/mcp` : "/api/v1/mcp"}</code> with header{" "}
              <code>Authorization: Bearer &lt;token&gt;</code>.
            </p>
            <p>
              <strong>Local stdio MCP:</strong> from the Servus repository, launch <code>node scripts/servus-mcp.mjs</code>{" "}
              with <code>SERVUS_URL</code> and <code>SERVUS_TOKEN</code> set in your client environment.
            </p>
          </details>
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            OpenAPI specification
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(revokingToken)}
        variant="danger"
        title="Revoke API token"
        description={
          revokingToken
            ? `Revoke token "${revokingToken.name}"? Any CLI, CI job, or MCP client using this token will lose access immediately.`
            : ""
        }
        confirmLabel="Revoke token"
        busy={revoke.isPending}
        onConfirm={() => {
          if (revokingToken) revoke.mutate(revokingToken.id);
        }}
        onClose={() => setRevokingToken(null)}
      />

      {open ? (
        <SideDrawer
          size="md"
          icon={<KeyRound size={17} />}
          title={secret ? "Token created" : "Create API token"}
          description={
            secret
              ? "Copy your token now. It will only be shown once."
              : "Tokens belong to one project, expire after the selected lifetime, and retain your current project permissions."
          }
          dismissible={!create.isPending}
          onClose={closeDialog}
        >
          {secret ? (
            <>
              <div className="sv-side-drawer-body">
                <div className="api-token-success">
                  <div className="api-token-success-note" role="status">
                    <Check size={18} aria-hidden="true" />
                    Your token is ready to use.
                  </div>
                  <Field
                    htmlFor={`${id}-new-token`}
                    label="New API token"
                    description={
                      <>
                        Keep this token private. Use it as <code>SERVUS_TOKEN</code> for the CLI and MCP.
                      </>
                    }
                    descriptionId="api-token-secret-help"
                  >
                    <TextArea
                      ref={secretInput}
                      id={`${id}-new-token`}
                      aria-describedby="api-token-secret-help"
                      name="new-token"
                      mono
                      autoFocus
                      value={secret}
                      readOnly
                      rows={3}
                      spellCheck={false}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </Field>
                  <InlineActions>
                    <button
                      type="button"
                      className="button"
                      onClick={() => void copyValue("new-api-token", secret, "API token")}
                    >
                      {copiedKey === "new-api-token" ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      {copiedKey === "new-api-token" ? "Copied" : "Copy token"}
                    </button>
                  </InlineActions>
                </div>
              </div>
              <div className="sv-side-drawer-footer">
                <div className="sv-side-drawer-footer-actions">
                  <button type="button" className="button button-primary" onClick={closeDialog}>
                    Done
                  </button>
                </div>
              </div>
            </>
          ) : (
            <form
              className="sv-side-drawer-form api-token-form"
              aria-label="Create API token"
              method="post"
              action="/api/v1/auth/api-tokens"
              onSubmit={(event) => {
                event.preventDefault();
                if (selected && name.trim() && !create.isPending) create.mutate();
              }}
            >
              <div className="sv-side-drawer-body">
                {create.error ? (
                  <div className="error-notice" role="alert" style={{ margin: 0 }}>
                    {errorMessage(create.error)}
                  </div>
                ) : null}

                <Field htmlFor={`${id}-token-name`} label="Name" required>
                  <TextInput
                    ref={nameInput}
                    id={`${id}-token-name`}
                    name="name"
                    autoFocus
                    placeholder="e.g. Production deploy"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={80}
                    required
                    disabled={!selected || create.isPending}
                  />
                </Field>

                <Field htmlFor={`${id}-token-project`} label="Project">
                  <Select
                    id={`${id}-token-project`}
                    name="projectId"
                    value={selected}
                    disabled={!selected || create.isPending}
                    onChange={(event) => {
                      setProjectId(event.target.value);
                      setScope("read");
                    }}
                  >
                    {!selected ? <option value="">No projects available</option> : null}
                    {projects.data?.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </Select>
                </Field>

                <Fieldset legend="Access" variant="plain" disabled={!selected || create.isPending}>
                  <RadioCardGroup
                    name="scope"
                    value={effectiveScope}
                    onChange={setScope}
                    options={[
                      {
                        value: "read",
                        title: "Read only",
                        description: "Read configuration, actions, logs and metrics",
                      },
                      {
                        value: "deploy",
                        title: "Read & deploy",
                        description: "Read and deploy, start, stop or restart services",
                        disabled: !selectedProject?.canWrite,
                      },
                    ]}
                  />
                </Fieldset>

                <Fieldset legend="Expiration" variant="plain" disabled={!selected || create.isPending}>
                  <RadioCardGroup<ExpiryDays>
                    name="expiresInDays"
                    value={expiresInDays}
                    columns={2}
                    onChange={setExpiresInDays}
                    options={[
                      { value: "7", title: "7 days", description: "Short-lived automation" },
                      { value: "30", title: "30 days", description: "Default rotation" },
                      { value: "90", title: "90 days", description: "Quarterly rotation" },
                      { value: "365", title: "365 days", description: "Long-lived integration" },
                    ]}
                  />
                </Fieldset>
              </div>

              <div className="sv-side-drawer-footer">
                <div className="sv-side-drawer-footer-actions">
                  <button className="button" type="button" disabled={create.isPending} onClick={closeDialog}>
                    Cancel
                  </button>
                  <button
                    className="button button-primary"
                    type="submit"
                    disabled={!selected || !name.trim() || create.isPending}
                  >
                    {create.isPending ? "Creating..." : "Create token"}
                  </button>
                </div>
              </div>
            </form>
          )}
        </SideDrawer>
      ) : null}
    </SettingsSection>
  );
}
