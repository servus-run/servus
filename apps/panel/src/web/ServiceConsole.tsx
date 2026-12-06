import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Terminal as BrowserTerminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  Check,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  Play,
  Plug,
  Terminal,
  Unplug,
  X,
} from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import type { ContainerInfo, Service } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import { SegmentedControl } from "./ui/ChoiceGroup.js";
import "./ServiceConsole.css";

export type ShellKind = "/bin/sh" | "/bin/bash" | "/bin/ash";
export type ConsoleStatus = "disconnected" | "connecting" | "connected";

const TERMINAL_THEME = {
  background: "#0b0f14",
  foreground: "#d0d7de",
  cursor: "#2ecda7",
  cursorAccent: "#0b0f14",
  selectionBackground: "rgba(46, 205, 167, 0.28)",
  black: "#484f58",
  red: "#ff7b72",
  green: "#3fb950",
  yellow: "#d29922",
  blue: "#58a6ff",
  magenta: "#bc8cff",
  cyan: "#39c5cf",
  white: "#b1bac4",
  brightBlack: "#6e7681",
  brightRed: "#ffa198",
  brightGreen: "#56d364",
  brightYellow: "#e3b341",
  brightBlue: "#79c0ff",
  brightMagenta: "#d2a8ff",
  brightCyan: "#56d4dd",
  brightWhite: "#f0f6fc",
};

const MIN_FONT = 11;
const MAX_FONT = 18;
const MAX_COMMAND_ARGS = 16;
const MAX_COMMAND_ARG_LEN = 256;

const QUICK_COMMANDS: Array<{ label: string; command: string }> = [
  { label: "psql", command: "psql -U postgres" },
  { label: "redis-cli", command: "redis-cli" },
  { label: "node -v", command: "node -v" },
  { label: "env", command: "env" },
];

export function parseConsoleCommand(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(trimmed)) {
    throw new Error("Custom command arguments must be 1-256 printable characters.");
  }

  const args: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        escaped = true;
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (escaped) {
    throw new Error("Custom command ends with an incomplete escape sequence.");
  }
  if (quote) {
    throw new Error("Custom command has an unclosed quote.");
  }
  if (hasToken) {
    args.push(current);
  }
  if (args.length > MAX_COMMAND_ARGS) {
    throw new Error(`Custom command supports at most ${MAX_COMMAND_ARGS} arguments.`);
  }
  for (const arg of args) {
    if (!arg || arg.length > MAX_COMMAND_ARG_LEN || /[\x00-\x1f\x7f]/.test(arg)) {
      throw new Error("Custom command arguments must be 1-256 printable characters.");
    }
  }
  return args;
}

export interface XtermSessionProps {
  heading: string;
  terminalLabel: string;
  introMessage: string;
  canConnect: boolean;
  wsPath: string;
  requestTicket: () => Promise<{ ticket: string }>;
  leftControls?: ReactNode;
  subToolbar?: ReactNode;
  sessionMeta?: ReactNode;
  footerNote?: string;
  externalError?: Error | null;
  connectNonce?: number;
  onStatusChange?: (status: ConsoleStatus) => void;
}

export function XtermSession({
  heading,
  terminalLabel,
  introMessage,
  canConnect,
  wsPath,
  requestTicket,
  leftControls,
  subToolbar,
  sessionMeta,
  footerNote = "Single-use session grant - Closing this tab disconnects the shell.",
  externalError = null,
  connectNonce = 0,
  onStatusChange,
}: XtermSessionProps) {
  const id = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const terminal = useRef<BrowserTerminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const ready = useRef(false);
  const handshakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const fullscreenRef = useRef(false);
  const mountedNonce = useRef(connectNonce);

  const [fontSize, setFontSize] = useState(13);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);
  const [status, setStatus] = useState<ConsoleStatus>("disconnected");
  const [error, setError] = useState<Error | null>(null);
  const [hasAttempted, setHasAttempted] = useState(false);
  const [overlayDismissed, setOverlayDismissed] = useState(false);

  fullscreenRef.current = fullscreen;

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  useEffect(() => {
    if (!target.current) return;
    const term = new BrowserTerminal({
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize,
      lineHeight: 1.35,
      scrollback: 5_000,
      theme: TERMINAL_THEME,
    });
    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(target.current);
    terminal.current = term;
    fit.current = addon;
    term.writeln(`\x1b[2m${introMessage}\x1b[0m`);

    term.attachCustomKeyEventHandler((event) => {
      if (fullscreenRef.current && event.type === "keydown" && event.key === "Escape" && event.shiftKey) {
        setFullscreen(false);
        return false;
      }
      return true;
    });

    const resize = () => {
      try {
        addon.fit();
        setDims({ cols: term.cols, rows: term.rows });
      } catch {
        /* The terminal may be temporarily hidden during layout. */
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(target.current);
    const frame = requestAnimationFrame(resize);

    const input = term.onData((data) => {
      if (ready.current && socket.current?.readyState === WebSocket.OPEN) {
        socket.current.send(JSON.stringify({ type: "input", data }));
      }
    });
    const size = term.onResize(({ cols, rows }) => {
      setDims({ cols, rows });
      if (ready.current && socket.current?.readyState === WebSocket.OPEN) {
        socket.current.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    });

    return () => {
      generation.current++;
      ready.current = false;
      if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
      socket.current?.close();
      socket.current = null;
      observer.disconnect();
      cancelAnimationFrame(frame);
      input.dispose();
      size.dispose();
      term.dispose();
      terminal.current = null;
      fit.current = null;
    };
  }, []);

  // Fullscreen keyboard escape: Shift+Escape always exits; plain Escape exits when terminal is not focused.
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const terminalHasFocus = stageRef.current?.contains(document.activeElement) ?? false;
      if (event.shiftKey || !terminalHasFocus) {
        event.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  // Live font size & fullscreen refit
  useEffect(() => {
    const term = terminal.current;
    const addon = fit.current;
    if (!term || !addon) return;
    term.options.fontSize = fontSize;
    const frame = requestAnimationFrame(() => {
      try {
        addon.fit();
        setDims({ cols: term.cols, rows: term.rows });
        if (ready.current && socket.current?.readyState === WebSocket.OPEN) {
          socket.current.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        /* Ignore layout race */
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [fontSize, fullscreen]);

  async function connect() {
    const attempt = ++generation.current;
    ready.current = false;
    setHasAttempted(true);
    setOverlayDismissed(false);
    setError(null);
    setStatus("connecting");
    try {
      const result = await requestTicket();
      if (attempt !== generation.current) return;
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${location.host}${wsPath}`);
      socket.current = ws;
      handshakeTimer.current = setTimeout(() => {
        if (attempt !== generation.current || ready.current) return;
        setError(new Error("The console connection timed out. Try again."));
        ws.close();
      }, 10_000);
      ws.onopen = () => {
        if (attempt !== generation.current) {
          ws.close();
          return;
        }
        ws.send(JSON.stringify({ type: "authenticate", ticket: result.ticket }));
      };
      ws.onmessage = async (event) => {
        if (attempt !== generation.current) return;
        if (!ready.current) {
          let message: unknown;
          try {
            message = typeof event.data === "string" ? JSON.parse(event.data) : null;
          } catch {
            message = null;
          }
          if (!message || typeof message !== "object" || !("type" in message) || message.type !== "ready") {
            setError(new Error("The console connection failed. Request a new connection to try again."));
            ws.close();
            return;
          }
          if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
          handshakeTimer.current = null;
          ready.current = true;
          setStatus("connected");
          terminal.current?.clear();
          fit.current?.fit();
          const cols = terminal.current?.cols ?? 80;
          const rows = terminal.current?.rows ?? 24;
          setDims({ cols, rows });
          ws.send(JSON.stringify({ type: "resize", cols, rows }));
          terminal.current?.focus();
          return;
        }
        const value =
          typeof event.data === "string"
            ? event.data
            : event.data instanceof Blob
              ? await event.data.text()
              : "";
        if (attempt === generation.current) terminal.current?.write(value);
      };
      ws.onerror = () => {
        if (attempt === generation.current) {
          setError(new Error("The console connection failed. Request a new connection to try again."));
        }
      };
      ws.onclose = (event) => {
        if (attempt !== generation.current) return;
        if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
        handshakeTimer.current = null;
        if (event.code !== 1000 && event.code !== 1001) {
          setError(
            (current) =>
              current ??
              new Error(
                ready.current
                  ? "The console connection ended unexpectedly. Try connecting again."
                  : "The console connection failed. Request a new connection to try again.",
              ),
          );
        }
        ready.current = false;
        setStatus("disconnected");
        terminal.current?.writeln("\r\n\x1b[2m[Console disconnected]\x1b[0m");
        socket.current = null;
      };
    } catch (reason) {
      if (attempt === generation.current) {
        setError(reason instanceof Error ? reason : new Error(errorMessage(reason)));
        setStatus("disconnected");
      }
    }
  }

  useEffect(() => {
    if (connectNonce === mountedNonce.current) return;
    mountedNonce.current = connectNonce;
    if (status === "disconnected" && canConnect) {
      void connect();
    }
  }, [connectNonce]);

  function handleCopy() {
    const term = terminal.current;
    if (!term || !navigator.clipboard) return;
    let text = term.getSelection();
    if (!text) {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < buf.length; i++) {
        const line = buf.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      text = lines.join("\n").trimEnd();
    }
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  }

  function handleClear() {
    terminal.current?.clear();
    terminal.current?.focus();
  }

  const statusLabel =
    status === "connected"
      ? "Connected"
      : status === "connecting"
        ? "Connecting"
        : "Disconnected";

  const activeError = externalError ?? error;
  const showDisconnectOverlay =
    status === "disconnected" && !overlayDismissed && (hasAttempted || Boolean(activeError));

  return (
    <>
      {fullscreen ? <div className="sv-con-backdrop" aria-hidden="true" /> : null}
      <section
        className={`sv-con-shell${fullscreen ? " is-fullscreen" : ""}`}
        aria-labelledby={`${id}-heading`}
      >
        <h2 id={`${id}-heading`} className="sr-only">
          {heading}
        </h2>

        <div className="sv-con-toolbar">
          <div className="sv-con-toolbar-left">
            <span
              className={`sv-con-status${
                status === "connected"
                  ? " is-connected"
                  : status === "connecting"
                    ? " is-connecting"
                    : ""
              }`}
              role="status"
            >
              <span className="sv-con-dot" aria-hidden="true" />
              {statusLabel}
            </span>

            {leftControls}
          </div>

          <div className="sv-con-toolbar-right">
            {status === "connected" ? (
              <button
                className="sv-con-disconnect-btn"
                type="button"
                onClick={() => socket.current?.close(1000, "Client closed")}
              >
                <Unplug size={14} aria-hidden="true" />
                Disconnect
              </button>
            ) : (
              <button
                className="sv-con-connect-btn"
                type="button"
                disabled={!canConnect || status === "connecting"}
                onClick={() => void connect()}
              >
                <Plug size={14} aria-hidden="true" />
                {status === "connecting" ? "Connecting..." : "Connect"}
              </button>
            )}

            <span className="sv-con-divider" aria-hidden="true" />

            <div className="sv-con-font-group" role="group" aria-label="Terminal font size">
              <button
                type="button"
                className="sv-con-font-btn"
                aria-label="Decrease font size"
                title="Decrease font size"
                disabled={fontSize <= MIN_FONT}
                onClick={() => setFontSize((n) => Math.max(MIN_FONT, n - 1))}
              >
                -
              </button>
              <span className="sv-con-font-size">{fontSize}px</span>
              <button
                type="button"
                className="sv-con-font-btn"
                aria-label="Increase font size"
                title="Increase font size"
                disabled={fontSize >= MAX_FONT}
                onClick={() => setFontSize((n) => Math.min(MAX_FONT, n + 1))}
              >
                +
              </button>
            </div>

            <button
              type="button"
              className="sv-con-icon-btn"
              aria-label="Copy terminal output"
              title={copied ? "Copied" : "Copy selection or buffer"}
              onClick={handleCopy}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            </button>

            <button
              type="button"
              className="sv-con-icon-btn"
              aria-label="Clear terminal screen"
              title="Clear screen"
              onClick={handleClear}
            >
              <Eraser size={14} aria-hidden="true" />
            </button>

            {fullscreen ? (
              <button
                type="button"
                className="sv-con-exit-fs-btn"
                aria-pressed={true}
                title="Exit fullscreen (Shift+Escape)"
                onClick={() => setFullscreen(false)}
              >
                <Minimize2 size={14} aria-hidden="true" />
                <span>Exit fullscreen</span>
                <kbd className="sv-con-kbd-hint">Shift+Esc</kbd>
              </button>
            ) : (
              <button
                type="button"
                className="sv-con-icon-btn"
                aria-label="Fullscreen terminal"
                aria-pressed={false}
                title="Fullscreen"
                onClick={() => setFullscreen(true)}
              >
                <Maximize2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {subToolbar}

        <div className="sv-con-error">
          <FeatureError error={activeError} />
        </div>

        <div className="sv-con-stage" ref={stageRef}>
          <div
            className="sv-con-viewport"
            ref={target}
            aria-label={terminalLabel}
          />
          {showDisconnectOverlay ? (
            <div className="sv-con-overlay" role="status">
              <div className="sv-con-overlay-card">
                <div className="sv-con-overlay-head">
                  <Unplug size={16} aria-hidden="true" />
                  <strong>Disconnected - Reconnect</strong>
                  <button
                    type="button"
                    className="sv-con-overlay-close"
                    aria-label="Dismiss disconnect overlay"
                    onClick={() => setOverlayDismissed(true)}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
                <p className="sv-con-overlay-desc">
                  {activeError ? errorMessage(activeError) : "The shell session has ended."}
                </p>
                <div className="sv-con-overlay-actions">
                  <button
                    type="button"
                    className="sv-con-connect-btn"
                    disabled={!canConnect}
                    onClick={() => void connect()}
                  >
                    <Plug size={14} aria-hidden="true" />
                    Reconnect
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="sv-con-foot">
          <span className="sv-con-foot-meta">
            {sessionMeta}
            {dims ? <span>{dims.cols}x{dims.rows}</span> : null}
          </span>
          <span>{footerNote}</span>
        </div>
      </section>
    </>
  );
}

export default function ServiceConsole({ service }: { service: Service }) {
  const id = useId();
  const [selected, setSelected] = useState("");
  const [shell, setShell] = useState<ShellKind>("/bin/sh");
  const [customCommand, setCustomCommand] = useState("");
  const [status, setStatus] = useState<ConsoleStatus>("disconnected");
  const [connectNonce, setConnectNonce] = useState(0);

  const containers = useQuery({
    queryKey: ["containers", service.id],
    queryFn: () => api<ContainerInfo[]>(`/services/${service.id}/containers`),
    refetchInterval: status === "connected" ? false : 5_000,
  });

  const activeContainer =
    containers.data?.find((c) => c.id === selected) ?? containers.data?.[0] ?? null;
  const containerId = activeContainer?.id ?? "";
  const locked = status !== "disconnected";

  let parsedArgs: string[] = [];
  let commandSyntaxError: Error | null = null;
  if (customCommand.trim()) {
    try {
      parsedArgs = parseConsoleCommand(customCommand);
    } catch (err) {
      commandSyntaxError = err instanceof Error ? err : new Error(errorMessage(err));
    }
  }

  function launchCommand(cmd: string) {
    setCustomCommand(cmd);
    if (!locked && containerId) {
      setConnectNonce((n) => n + 1);
    }
  }

  function handleCommandKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!locked && containerId && !commandSyntaxError) {
      setConnectNonce((n) => n + 1);
    }
  }

  const subToolbar = (
    <div className="sv-con-cmd-bar">
      <div className="sv-con-presets" role="group" aria-label="Quick commands">
        <span className="sv-con-cmd-label">
          <Terminal size={12} aria-hidden="true" />
          Command
        </span>
        {QUICK_COMMANDS.map((preset) => (
          <button
            key={preset.command}
            type="button"
            className={`sv-con-preset-btn${customCommand.trim() === preset.command ? " is-active" : ""}`}
            disabled={locked || !containerId}
            onClick={() => launchCommand(preset.command)}
            title={`Run ${preset.command}`}
          >
            {preset.label}
          </button>
        ))}
        {customCommand.trim() ? (
          <button
            type="button"
            className="sv-con-preset-btn"
            disabled={locked}
            onClick={() => setCustomCommand("")}
            title="Use default shell instead"
          >
            Use shell
          </button>
        ) : null}
      </div>

      <div className="sv-con-cmd-input-wrap">
        <input
          type="text"
          className="sv-con-cmd-input"
          value={customCommand}
          disabled={locked}
          onChange={(e) => setCustomCommand(e.target.value)}
          onKeyDown={handleCommandKeyDown}
          placeholder={`Custom command (optional, default ${shell})`}
          aria-label="Custom container command"
        />
        <button
          type="button"
          className="sv-con-run-btn"
          disabled={locked || !containerId || !customCommand.trim() || Boolean(commandSyntaxError)}
          onClick={() => setConnectNonce((n) => n + 1)}
          title="Connect and run custom command"
        >
          <Play size={12} aria-hidden="true" />
          Run
        </button>
      </div>
    </div>
  );

  return (
    <XtermSession
      heading="Container console"
      terminalLabel="Interactive container terminal"
      introMessage="Select a running container and shell or command, then click Connect to open an interactive session."
      canConnect={Boolean(containerId) && !commandSyntaxError}
      wsPath={`/api/v1/services/${service.id}/console`}
      externalError={containers.error ?? commandSyntaxError}
      connectNonce={connectNonce}
      onStatusChange={setStatus}
      requestTicket={() => {
        const args = parseConsoleCommand(customCommand);
        return api<{ ticket: string }>(`/services/${service.id}/console-ticket`, {
          method: "POST",
          body: args.length ? { containerId, shell, command: args } : { containerId, shell },
        });
      }}
      leftControls={
        <>
          <label className="sv-con-select-wrap" htmlFor={`${id}-container`}>
            <span className="sr-only">Container</span>
            <select
              id={`${id}-container`}
              name="container"
              className="sv-con-select"
              value={containerId}
              onChange={(event) => setSelected(event.target.value)}
              disabled={locked}
            >
              {!containers.data?.length ? (
                <option value="">No running containers</option>
              ) : (
                containers.data.map((container) => (
                  <option key={container.id} value={container.id}>
                    {container.name} ({container.id.slice(0, 12)})
                  </option>
                ))
              )}
            </select>
          </label>

          <SegmentedControl<ShellKind>
            ariaLabel="Shell binary"
            value={shell}
            options={[
              { value: "/bin/sh", label: "sh", disabled: locked, title: "/bin/sh" },
              { value: "/bin/bash", label: "bash", disabled: locked, title: "/bin/bash" },
              { value: "/bin/ash", label: "ash", disabled: locked, title: "/bin/ash" },
            ]}
            onChange={(next) => {
              setShell(next);
              setCustomCommand("");
            }}
          />
        </>
      }
      subToolbar={subToolbar}
      sessionMeta={
        activeContainer ? (
          <>
            <strong>{activeContainer.name}</strong>
            <span>{parsedArgs.length ? parsedArgs.join(" ") : shell}</span>
          </>
        ) : (
          <span>No running container</span>
        )
      }
    />
  );
}
