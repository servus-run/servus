import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
  ExternalLink,
  KeyRound,
  Terminal,
} from "lucide-react";
import type { SessionResponse } from "../shared/types.js";
import { api, RequestError, setCsrfToken } from "./api.js";
import { writeClipboardText } from "./clipboard.js";
import { LocaleSwitcher } from "./i18n.js";
import { SidebarThemeToggle } from "./theme.js";
import { Brand, ErrorNotice, Spinner } from "./workspace-shared.js";

export interface ServusConnectStartResponse {
  flowId: string;
  userCode: string;
  authorizeUrl: string;
  expiresAt: string;
}

export type ServusFlowPollResponse =
  | { status: "pending" }
  | ({ status: "approved" } & SessionResponse);

export function AuthForm({ setup }: { setup: boolean }) {
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordMismatch, setPasswordMismatch] = useState(false);
  const confirmation = useRef<HTMLInputElement>(null);
  const [totpCode, setTotpCode] = useState("");
  const passwordInputType = showPasswords ? "text" : "password";
  const mutation = useMutation({
    mutationFn: () =>
      api<SessionResponse>(setup ? "/setup" : "/auth/login", {
        method: "POST",
        body: { email, password, ...(!setup && totpCode ? { totpCode } : {}) },
      }),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: ["session"], exact: true });
      setCsrfToken(data.csrfToken);
      client.setQueryData(["session"], data);
    },
  });
  return (
    <main className={`sv-auth-screen${setup ? " is-setup" : ""}`}>
      <div className="sv-auth-corner">
        <LocaleSwitcher size="sm" align="end" />
        <SidebarThemeToggle compact />
      </div>
      <div className="sv-auth-shell">
        <div className="sv-auth-bento">
          <div className="sv-auth-brand-row">
            <Brand />
            <span className="sv-version-chip">v0.1.0</span>
          </div>

          <div className="sv-auth-copy">
            <h1>
              {setup ? (
                <>
                  Set up your
                  <br />
                  <span>control plane.</span>
                </>
              ) : (
                <>
                  Your server.
                  <br />
                  <span>Under control.</span>
                </>
              )}
            </h1>
            <p>
              {setup
                ? "Create the first administrator account to unlock this Servus instance."
                : "Deploy apps, databases, and domains from one fast private workspace."}
            </p>
          </div>

          <div className="sv-auth-footer">
            <a
              href="https://servus.run/?ref=panel-login"
              target="_blank"
              rel="noopener noreferrer"
              className="sv-auth-powered"
            >
              <span>Powered by</span>
              <strong>servus.run</strong>
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
        </div>

        <section className="sv-auth-form-side" aria-labelledby="setup-form-heading">
          <div className="sv-auth-form-inner">
            <div className="sv-auth-form-head">
              <h2 id="setup-form-heading">
                {setup ? "Create administrator" : "Welcome back"}
              </h2>
              <p>
                {setup
                  ? "Use a strong password with at least 8 characters."
                  : "Sign in to your account to continue."}
              </p>
            </div>

            <form
              className="sv-auth-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (setup && confirmation.current?.value !== password) {
                  setPasswordMismatch(true);
                  confirmation.current?.focus();
                  return;
                }
                mutation.mutate();
              }}
            >
              <div className="sv-auth-field">
                <label htmlFor="setup-email">Email address</label>
                <input
                  id="setup-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  placeholder="you@example.com"
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>

              <div className="sv-auth-field">
                <div className="sv-auth-field-row">
                  <label htmlFor="setup-password">Password</label>
                  <button
                    type="button"
                    className="sv-auth-toggle-btn"
                    aria-controls={setup ? "setup-password setup-password-confirmation" : "setup-password"}
                    onClick={() => setShowPasswords((visible) => !visible)}
                  >
                    {showPasswords ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  id="setup-password"
                  name="password"
                  type={passwordInputType}
                  autoComplete={setup ? "new-password" : "current-password"}
                  placeholder={setup ? "At least 8 characters" : "Enter your password"}
                  minLength={setup ? 8 : undefined}
                  maxLength={128}
                  spellCheck={false}
                  autoCapitalize="none"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setPasswordMismatch(false);
                  }}
                  required
                />
              </div>

              {setup ? (
                <div className="sv-auth-field">
                  <label htmlFor="setup-password-confirmation">Confirm password</label>
                  <input
                    id="setup-password-confirmation"
                    name="passwordConfirmation"
                    ref={confirmation}
                    type={passwordInputType}
                    autoComplete="new-password"
                    placeholder="Repeat password"
                    maxLength={128}
                    spellCheck={false}
                    autoCapitalize="none"
                    required
                    onChange={() => setPasswordMismatch(false)}
                    aria-invalid={passwordMismatch}
                    aria-describedby={passwordMismatch ? "setup-password-error" : undefined}
                  />
                  {passwordMismatch ? (
                    <p id="setup-password-error" className="sv-auth-field-error" aria-live="polite">
                      Passwords do not match.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {!setup &&
              (totpCode ||
                (mutation.error instanceof RequestError &&
                  ["TWO_FACTOR_REQUIRED", "TWO_FACTOR_CODE_INVALID"].includes(mutation.error.code))) ? (
                <div className="sv-auth-field">
                  <label htmlFor="signin-totp">Authenticator or recovery code</label>
                  <input
                    id="signin-totp"
                    name="totpCode"
                    type="text"
                    autoComplete="one-time-code"
                    placeholder="123 456"
                    spellCheck={false}
                    autoCapitalize="none"
                    value={totpCode}
                    maxLength={64}
                    onChange={(event) => setTotpCode(event.target.value)}
                    required
                  />
                </div>
              ) : null}

              <ErrorNotice error={mutation.error} />

              <button className="sv-auth-submit" type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? (
                  <Spinner label={setup ? "Creating administrator" : "Signing in"} />
                ) : (
                  <>
                    <span>{setup ? "Create administrator" : "Sign in"}</span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          </div>
        </section>
      </div>
    </main>
  );
}

export function ServusAuthScreen({
  required,
  appOrigin,
  breakGlassAvailable,
  revoked = false,
}: {
  required: boolean;
  appOrigin: string;
  breakGlassAvailable: boolean;
  revoked?: boolean;
}) {
  const client = useQueryClient();
  const [flow, setFlow] = useState<ServusConnectStartResponse | null>(null);
  const [flowError, setFlowError] = useState<unknown>(null);
  const [breakGlassToken, setBreakGlassToken] = useState("");
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const recoveryCommand = "sudo docker exec -u 0 servus-api-1 node scripts/break-glass-login.mjs";

  const applySession = async (data: SessionResponse) => {
    try {
      popupRef.current?.close();
    } catch {
      /* ignore popup close error */
    }
    popupRef.current = null;
    await client.cancelQueries({ queryKey: ["session"], exact: true });
    setCsrfToken(data.csrfToken);
    client.setQueryData(["session"], data);
    await client.invalidateQueries({ queryKey: ["setup"], exact: true });
  };

  useEffect(() => {
    const syncFromPopup = () => {
      void client.invalidateQueries({ queryKey: ["session"], exact: true });
      void client.invalidateQueries({ queryKey: ["setup"], exact: true });
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data && typeof event.data === "object" && (event.data as { type?: unknown }).type === "servus-auth-complete") {
        syncFromPopup();
      }
    };
    window.addEventListener("message", onMessage);
    let channel: BroadcastChannel | undefined;
    try {
      if ("BroadcastChannel" in window) {
        channel = new BroadcastChannel("servus-auth");
        channel.onmessage = (event) => {
          if (event.data && typeof event.data === "object" && (event.data as { type?: unknown }).type === "servus-auth-complete") {
            syncFromPopup();
          }
        };
      }
    } catch {
      /* ignore BroadcastChannel */
    }
    return () => {
      window.removeEventListener("message", onMessage);
      channel?.close();
    };
  }, [client]);

  const startMutation = useMutation({
    mutationFn: () =>
      api<ServusConnectStartResponse>("/auth/servus/start", {
        method: "POST",
        body: {},
      }),
    onSuccess: (started) => {
      setFlowError(null);
      setFlow(started);
      const pendingPopup = popupRef.current;
      if (pendingPopup && !pendingPopup.closed) {
        try {
          pendingPopup.location.replace(started.authorizeUrl);
          pendingPopup.focus();
          return;
        } catch {
          /* fall through to fallback link */
        }
      }
      try {
        popupRef.current = window.open(started.authorizeUrl, "servus-connect", "width=560,height=760");
      } catch {
        // Fallback link inside the verification panel handles blocked popups.
      }
    },
    onError: (error) => {
      try {
        popupRef.current?.close();
      } catch {
        /* ignore */
      }
      popupRef.current = null;
      setFlowError(error);
      if (error instanceof RequestError && error.code === "HOST_REVOKED") {
        void client.invalidateQueries({ queryKey: ["setup"], exact: true });
      }
    },
  });

  const handleStartConnect = () => {
    setFlowError(null);
    // Open the popup synchronously inside the user gesture to avoid Safari/Firefox popup blockers.
    try {
      const win = window.open("about:blank", "servus-connect", "width=560,height=760");
      if (win) {
        win.document.title = "Connecting to Servus...";
        popupRef.current = win;
      }
    } catch {
      popupRef.current = null;
    }
    startMutation.mutate();
  };

  useEffect(() => {
    if (!flow) return;
    let cancelled = false;
    let activeTimer: number | undefined;

    const pollOnce = async () => {
      if (cancelled) return;
      if (Date.parse(flow.expiresAt) <= Date.now()) {
        setFlow(null);
        setFlowError(new Error("Authorization request expired. Start a new sign-in attempt."));
        return;
      }
      try {
        const res = await api<ServusFlowPollResponse>(
          `/auth/servus/status/${encodeURIComponent(flow.flowId)}`,
        );
        if (cancelled) return;
        if (res.status === "approved") {
          await applySession({ user: res.user, csrfToken: res.csrfToken });
          return;
        }
        activeTimer = window.setTimeout(() => {
          void pollOnce();
        }, 2000);
      } catch (error) {
        if (cancelled) return;
        setFlow(null);
        setFlowError(error);
      }
    };

    activeTimer = window.setTimeout(() => {
      void pollOnce();
    }, 2000);

    return () => {
      cancelled = true;
      if (activeTimer !== undefined) window.clearTimeout(activeTimer);
    };
  }, [flow?.flowId, flow?.expiresAt]);

  const breakGlassMutation = useMutation({
    mutationFn: () =>
      api<SessionResponse>("/auth/break-glass", {
        method: "POST",
        body: { token: breakGlassToken.trim() },
      }),
    onSuccess: async (data) => {
      setBreakGlassToken("");
      await applySession(data);
    },
  });

  return (
    <main className={`sv-auth-screen${required ? " is-setup" : ""}`}>
      <div className="sv-auth-corner">
        <LocaleSwitcher size="sm" align="end" />
        <SidebarThemeToggle compact />
      </div>
      <div className="sv-auth-shell">
        <div className="sv-auth-bento">
          <div className="sv-auth-brand-row">
            <Brand />
            <span className="sv-version-chip">v0.1.0</span>
          </div>

          <div className="sv-auth-copy">
            <h1>
              {required ? (
                <>
                  {revoked ? "Reconnect your" : "Connect your"}
                  <br />
                  <span>Servus account.</span>
                </>
              ) : (
                <>
                  Your server.
                  <br />
                  <span>Under control.</span>
                </>
              )}
            </h1>
            <p>
              {required
                ? "Link this VPS through app.servus.run to claim your owner account, *.host.servus.run domain, and post-quantum encrypted license channel."
                : "Authenticate securely via app.servus.run to open your workspace."}
            </p>
          </div>

          <div className="sv-auth-footer">
            <a
              href={appOrigin}
              target="_blank"
              rel="noopener noreferrer"
              className="sv-auth-powered"
            >
              <span>Identity via</span>
              <strong>{new URL(appOrigin).host}</strong>
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
        </div>

        <section className="sv-auth-form-side" aria-labelledby="servus-auth-heading">
          <div className="sv-auth-form-inner">
            <div className="sv-auth-form-head">
              <h2 id="servus-auth-heading">
                {revoked ? "Reconnect with Servus" : required ? "Connect with Servus" : "Sign in with Servus"}
              </h2>
              <p>
                {revoked
                  ? "This server was disconnected in Servus Portal. Approve reconnection with your owner account to restore sign-in and license sync."
                  : required
                    ? "Approve this server in the Servus portal to allocate its hostname and sign its post-quantum license lease."
                    : "Continue in your browser via app.servus.run using your authorized Servus account."}
              </p>
            </div>

            {!flow ? (
              <div className="sv-auth-form">
                <ErrorNotice error={flowError} />
                <button
                  type="button"
                  className="sv-auth-submit"
                  disabled={startMutation.isPending}
                  onClick={handleStartConnect}
                >
                  {startMutation.isPending ? (
                    <Spinner label="Opening app.servus.run" />
                  ) : (
                    <>
                      <span>
                        {revoked ? "Reconnect with Servus" : required ? "Connect with Servus" : "Sign in with Servus"}
                      </span>
                      <ExternalLink size={16} aria-hidden="true" />
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="sv-auth-form" style={{ gap: 14 }}>
                {flow.userCode ? (
                  <div
                    style={{
                      border: "1px solid var(--border, var(--line))",
                      borderRadius: 10,
                      padding: "14px 16px",
                      display: "grid",
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 12, color: "var(--muted)" }}>
                      Confirm this verification code in app.servus.run:
                    </span>
                    <strong className="mono" style={{ fontSize: 22, letterSpacing: "0.08em" }}>
                      {flow.userCode}
                    </strong>
                  </div>
                ) : null}

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Spinner label="Waiting for approval in browser" />
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <a
                    href={flow.authorizeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sv-auth-submit"
                    style={{ textDecoration: "none", flex: 1, justifyContent: "center" }}
                  >
                    <span>Open authorization page</span>
                    <ExternalLink size={15} aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      try {
                        popupRef.current?.close();
                      } catch {
                        /* ignore */
                      }
                      popupRef.current = null;
                      setFlow(null);
                      setFlowError(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {breakGlassAvailable ? (
              <details style={{ marginTop: 22, borderTop: "1px solid var(--border, var(--line))", paddingTop: 14 }}>
                <summary
                  style={{
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 500,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    color: "var(--muted)",
                  }}
                >
                  <Terminal size={14} aria-hidden="true" />
                  <span>Emergency SSH root recovery</span>
                </summary>
                <form
                  className="sv-auth-form"
                  style={{ marginTop: 12 }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    breakGlassMutation.mutate();
                  }}
                >
                  <div style={{ display: "grid", gap: 8 }}>
                    <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0, lineHeight: 1.5 }}>
                      If app.servus.run is unreachable, connect via SSH as <code className="mono">root</code> and run
                      the command below to mint a 5-minute single-use recovery token:
                    </p>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "1px solid var(--border, var(--line))",
                        background: "var(--sv-frame-bg, rgba(0, 0, 0, 0.04))",
                      }}
                    >
                      <code className="mono" style={{ fontSize: 11.5, overflowWrap: "anywhere", flex: 1 }}>
                        {recoveryCommand}
                      </code>
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          void writeClipboardText(recoveryCommand).then((ok) => {
                            if (ok) {
                              setCopiedRecovery(true);
                              window.setTimeout(() => setCopiedRecovery(false), 1800);
                            }
                          });
                        }}
                      >
                        <Copy size={13} aria-hidden="true" />
                        <span>{copiedRecovery ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  </div>
                  <div className="sv-auth-field">
                    <label htmlFor="break-glass-token">Single-use recovery token</label>
                    <input
                      id="break-glass-token"
                      name="token"
                      type="password"
                      autoComplete="off"
                      placeholder="Paste recovery token"
                      value={breakGlassToken}
                      maxLength={256}
                      spellCheck={false}
                      autoCapitalize="none"
                      onChange={(event) => setBreakGlassToken(event.target.value)}
                      required
                    />
                  </div>
                  <ErrorNotice error={breakGlassMutation.error} />
                  <button
                    type="submit"
                    className="button"
                    disabled={breakGlassMutation.isPending || !breakGlassToken.trim()}
                  >
                    {breakGlassMutation.isPending ? (
                      <Spinner label="Verifying token" />
                    ) : (
                      <>
                        <KeyRound size={14} aria-hidden="true" />
                        <span>Sign in with recovery token</span>
                      </>
                    )}
                  </button>
                </form>
              </details>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
