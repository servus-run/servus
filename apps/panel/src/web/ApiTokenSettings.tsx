import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, KeyRound, Plus } from "lucide-react";
import type { Project } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { FeatureModal } from "./feature-ui.js";
import { useHostDomain } from "./HostDomainSettings.js";
import {
  EmptyState,
  Field,
  Fieldset,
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
  expiresAt: string;
  revokedAt: string | null;
}

export function ApiTokenSettings({ canCreateProject = false }: { canCreateProject?: boolean }) {
  const id = useId();
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [scope, setScope] = useState<"read" | "deploy">("read");
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState("");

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
        body: { name, projectId: selected, scope: effectiveScope, expiresInDays: 30 },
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
      void client.invalidateQueries({ queryKey: ["api-tokens"] });
    },
  });

  const error = projects.error || tokens.error || revoke.error;

  function closeDialog() {
    setOpen(false);
    setSecret("");
    setName("");
    setScope("read");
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
          <ul className="settings-list" aria-label="API tokens">
            {tokens.data.tokens.map((token) => (
              <li className="settings-list-item" key={token.id}>
                <span className="settings-list-icon">
                  <KeyRound size={16} aria-hidden="true" />
                </span>
                <div className="settings-list-copy">
                  <strong>{token.name}</strong>
                  <span>
                    {projects.data?.find((project) => project.id === token.projectId)?.name ?? "Project"}
                    <span aria-hidden="true"> · </span>
                    {token.scope === "deploy" ? "Read & deploy" : "Read only"}
                    <span aria-hidden="true"> · </span>
                    Expires {new Date(token.expiresAt).toLocaleDateString()}
                  </span>
                </div>
                {token.revokedAt ? (
                  <StatusPill tone="neutral">Revoked</StatusPill>
                ) : (
                  <button
                    className="button button-small"
                    type="button"
                    disabled={revoke.isPending}
                    aria-label={`Revoke ${token.name}`}
                    onClick={() => revoke.mutate(token.id)}
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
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

      {open ? (
        <FeatureModal
          title={secret ? "Token created" : "Create API token"}
          description={
            secret
              ? "Copy your token now. It will only be shown once."
              : "Tokens belong to one project, expire after 30 days and retain your current project permissions."
          }
          dismissible={!create.isPending}
          onClose={closeDialog}
        >
          {secret ? (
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
              <div className="settings-modal-actions">
                <button type="button" className="button button-primary" onClick={closeDialog}>
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form
              className="settings-modal-form api-token-form"
              aria-label="Create API token"
              method="post"
              action="/api/v1/auth/api-tokens"
              onSubmit={(event) => {
                event.preventDefault();
                if (selected && name.trim() && !create.isPending) create.mutate();
              }}
            >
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

              <div className="settings-modal-actions">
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
            </form>
          )}
        </FeatureModal>
      ) : null}
    </SettingsSection>
  );
}
