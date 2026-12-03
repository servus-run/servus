import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Terminal as BrowserTerminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  Check,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  Plug,
  Unplug,
} from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import type { ContainerInfo, Service } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import { SegmentedControl } from "./ui/ChoiceGroup.js";
import "./ServiceConsole.css";

type ShellKind = "/bin/sh" | "/bin/bash";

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

export default function ServiceConsole({ service }: { service: Service }) {
  const id = useId();
  const target = useRef<HTMLDivElement>(null);
  const terminal = useRef<BrowserTerminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const ready = useRef(false);
  const handshakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);

  const [selected, setSelected] = useState("");
  const [shell, setShell] = useState<ShellKind>("/bin/sh");
  const [fontSize, setFontSize] = useState(13);
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);
  const [status, setStatus] = useState<"disconnected" | "connecting" | "connected">("disconnected");
  const [error, setError] = useState<Error | null>(null);

  const containers = useQuery({
    queryKey: ["containers", service.id],
    queryFn: () => api<ContainerInfo[]>(`/services/${service.id}/containers`),
    refetchInterval: status === "connected" ? false : 5_000,
  });

  const activeContainer =
    containers.data?.find((c) => c.id === selected) ?? containers.data?.[0] ?? null;
  const containerId = activeContainer?.id ?? "";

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
    term.writeln("\x1b[2mSelect a running container and shell, then click Connect to open an interactive session.\x1b[0m");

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
    setError(null);
    setStatus("connecting");
    try {
      const result = await api<{ ticket: string }>(
        `/services/${service.id}/console-ticket`,
        { method: "POST", body: { containerId, shell } },
      );
      if (attempt !== generation.current) return;
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${protocol}//${location.host}/api/v1/services/${service.id}/console`,
      );
      socket.current?.close();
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
        setError(new Error(errorMessage(reason)));
        setStatus("disconnected");
      }
    }
  }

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

  return (
    <>
      {fullscreen ? <div className="sv-con-backdrop" aria-hidden="true" /> : null}
      <section
        className={`sv-con-shell${fullscreen ? " is-fullscreen" : ""}`}
        aria-labelledby={`${id}-heading`}
      >
        <h2 id={`${id}-heading`} className="sr-only">
          Container console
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

            <label className="sv-con-select-wrap" htmlFor={`${id}-container`}>
              <span className="sr-only">Container</span>
              <select
                id={`${id}-container`}
                name="container"
                className="sv-con-select"
                value={containerId}
                onChange={(event) => setSelected(event.target.value)}
                disabled={status !== "disconnected"}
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
                { value: "/bin/sh", label: "sh", disabled: status !== "disconnected", title: "/bin/sh" },
                { value: "/bin/bash", label: "bash", disabled: status !== "disconnected", title: "/bin/bash" },
              ]}
              onChange={setShell}
            />
          </div>

          <div className="sv-con-toolbar-right">
            {status === "connected" ? (
              <button
                className="sv-con-disconnect-btn"
                type="button"
                onClick={() => socket.current?.close()}
              >
                <Unplug size={14} aria-hidden="true" />
                Disconnect
              </button>
            ) : (
              <button
                className="sv-con-connect-btn"
                type="button"
                disabled={!containerId || status === "connecting"}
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

            <button
              type="button"
              className="sv-con-icon-btn"
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen terminal"}
              aria-pressed={fullscreen}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              onClick={() => setFullscreen((f) => !f)}
            >
              {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="sv-con-error">
          <FeatureError error={containers.error ?? error} />
        </div>

        <div className="sv-con-stage">
          <div
            className="sv-con-viewport"
            ref={target}
            aria-label="Interactive container terminal"
          />
        </div>

        <div className="sv-con-foot">
          <span className="sv-con-foot-meta">
            {activeContainer ? (
              <>
                <strong>{activeContainer.name}</strong>
                <span>{shell}</span>
              </>
            ) : (
              <span>No running container</span>
            )}
            {dims ? <span>{dims.cols}x{dims.rows}</span> : null}
          </span>
          <span>Single-use session grant · Closing this tab disconnects the shell.</span>
        </div>
      </section>
    </>
  );
}
