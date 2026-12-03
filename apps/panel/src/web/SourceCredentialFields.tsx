import { useId, useState } from "react";
import { Check, Copy, Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import {
  canonicalRegistry,
  normalizeKnownHosts,
  parseSshRepository,
} from "../shared/source-credentials.js";

export interface RegistryDraft {
  registryEnabled: boolean;
  registryServer: string;
  registryUsername: string;
  registryPassword: string;
}

export function RegistryFields({
  value,
  needsPassword,
  onChange,
}: {
  value: RegistryDraft;
  needsPassword: boolean;
  onChange: (patch: Partial<RegistryDraft>) => void;
}) {
  const id = useId();
  const [showPassword, setShowPassword] = useState(false);

  return (
    <fieldset className="source-auth">
      <legend>Registry access</legend>
      <label className="checkbox-label">
        <input
          name="registry-enabled"
          type="checkbox"
          checked={value.registryEnabled}
          aria-expanded={value.registryEnabled}
          aria-controls={`${id}-fields`}
          onChange={(event) => onChange({ registryEnabled: event.target.checked })}
        />
        <span>Authenticate to a private registry</span>
      </label>
      {value.registryEnabled ? (
        <div id={`${id}-fields`} className="source-credentials">
          <div className="source-field">
            <label htmlFor={`${id}-server`}>Registry hostname</label>
            <small id={`${id}-server-help`}>
              Must match the image registry. Use docker.io for Docker Hub.
            </small>
            <input
              id={`${id}-server`}
              name="registry-server"
              className="mono"
              required
              maxLength={253}
              value={value.registryServer}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="ghcr.io"
              aria-describedby={`${id}-server-help`}
              onChange={(event) => {
                try {
                  canonicalRegistry(event.target.value);
                  event.currentTarget.setCustomValidity("");
                } catch {
                  event.currentTarget.setCustomValidity(
                    "Use a registry hostname with an optional port, without https:// or a path.",
                  );
                }
                onChange({ registryServer: event.target.value });
              }}
            />
          </div>
          <div className="source-cred-pair">
            <div className="source-field">
              <label htmlFor={`${id}-username`}>Registry username</label>
              <small id={`${id}-username-help`}>Used for private registries.</small>
              <input
                id={`${id}-username`}
                name="registry-username"
                required
                maxLength={256}
                value={value.registryUsername}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby={`${id}-username-help`}
                onChange={(event) => onChange({ registryUsername: event.target.value })}
              />
            </div>
            <div className="source-field">
              <label htmlFor={`${id}-password`}>Registry password or token</label>
              <small id={`${id}-password-help`}>
                Encrypted when saved.{" "}
                {needsPassword
                  ? "Use read access to this image."
                  : "Leave empty to keep the saved credential."}
              </small>
              <div className="sv-source-password-wrap">
                <input
                  id={`${id}-password`}
                  name="registry-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  maxLength={4096}
                  required={needsPassword}
                  value={value.registryPassword}
                  placeholder={
                    needsPassword ? "Enter a password or token" : "Saved credential unchanged"
                  }
                  aria-describedby={`${id}-password-help`}
                  onChange={(event) => onChange({ registryPassword: event.target.value })}
                />
                <button
                  type="button"
                  className="sv-ui-input-icon-btn"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? (
                    <EyeOff size={15} aria-hidden="true" />
                  ) : (
                    <Eye size={15} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div id={`${id}-fields`} hidden />
      )}
    </fieldset>
  );
}

export function SshFields({
  repository,
  knownHosts,
  publicKey,
  rotate = false,
  onKnownHosts,
  onRotate,
}: {
  repository: string;
  knownHosts: string;
  publicKey?: string;
  rotate?: boolean;
  onKnownHosts: (value: string) => void;
  onRotate?: (value: boolean) => void;
}) {
  const id = useId();
  const [copy, setCopy] = useState("");
  const [copied, setCopied] = useState(false);

  const sshTarget = (() => {
    try {
      return parseSshRepository(repository);
    } catch {
      return null;
    }
  })();

  const keyscanCmd = sshTarget
    ? sshTarget.port && sshTarget.port !== 22
      ? `ssh-keyscan -p ${sshTarget.port} -t ed25519 ${sshTarget.hostname}`
      : `ssh-keyscan -t ed25519 ${sshTarget.hostname}`
    : "ssh-keyscan -t ed25519 github.com";

  return (
    <fieldset className="source-auth">
      <legend>SSH deploy key and host verification</legend>
      <div className="sv-source-ssh-intro">
        <KeyRound size={16} aria-hidden="true" />
        <p>
          Saving generates an Ed25519 deploy key for this service. Add its public key to the
          repository with read access, then deploy.
        </p>
      </div>
      <div className="sv-source-ssh-body">
        <div className="source-field">
          <label htmlFor={`${id}-hosts`}>Verified known_hosts entry</label>
          <small id={`${id}-hosts-help`}>
            Paste an Ed25519 host key verified with your Git provider or server administrator (for
            example via <code className="mono">{keyscanCmd}</code>). For a custom port use{" "}
            <code className="mono">[hostname]:port</code>.
          </small>
          <textarea
            id={`${id}-hosts`}
            name="git-known-hosts"
            className="mono sv-source-textarea"
            rows={3}
            required
            maxLength={4096}
            value={knownHosts}
            aria-describedby={`${id}-hosts-help`}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI..."
            onChange={(event) => {
              try {
                normalizeKnownHosts(event.target.value, repository);
                event.currentTarget.setCustomValidity("");
              } catch {
                event.currentTarget.setCustomValidity(
                  "Enter a verified Ed25519 known_hosts entry for this exact repository hostname and port.",
                );
              }
              onKnownHosts(event.target.value);
            }}
          />
        </div>

        {publicKey ? (
          <div className="source-field sv-source-ssh-public">
            <div className="sv-source-ssh-key-head">
              <label htmlFor={`${id}-public`}>Deploy public key</label>
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  if (!navigator.clipboard) {
                    setCopy("Select the public key and copy it manually.");
                    setCopied(false);
                    return;
                  }
                  void navigator.clipboard.writeText(publicKey).then(
                    () => {
                      setCopy("Public key copied.");
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    },
                    () => {
                      setCopy("Select the public key and copy it manually.");
                      setCopied(false);
                    },
                  );
                }}
              >
                {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                Copy deploy public key
              </button>
            </div>
            <textarea
              id={`${id}-public`}
              name="git-public-key"
              className="mono sv-source-textarea"
              rows={3}
              value={publicKey}
              readOnly
            />
            <span className="sv-source-copy-status" role="status">
              {copy}
            </span>
          </div>
        ) : null}

        {onRotate ? (
          <label className="checkbox-label sv-source-ssh-rotate">
            <input
              name="rotate-ssh-key"
              type="checkbox"
              checked={rotate}
              onChange={(event) => onRotate(event.target.checked)}
            />
            <span>Generate a replacement deploy key when saving</span>
          </label>
        ) : null}

        {rotate ? (
          <div className="sv-source-inline-note">
            <ShieldCheck size={15} aria-hidden="true" />
            <p>
              After saving, add the replacement public key to the repository before deploying.
              Remove the old key at your Git provider when it is no longer needed.
            </p>
          </div>
        ) : null}
      </div>
    </fieldset>
  );
}
