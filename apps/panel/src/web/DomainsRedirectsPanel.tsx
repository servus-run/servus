import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowDown,
  ArrowRight,
  Check,
  Copy,
  CornerDownRight,
  ExternalLink,
  Globe2,
  Lock,
  Network,
  Pencil,
  Plus,
  Shield,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { DomainConfig, Service, ServicePortConfig, ServiceRedirectRule } from "../shared/types.js";
import { api } from "./api.js";
import { FeatureError, useServiceSave } from "./feature-ui.js";
import { randomUuid } from "./random-uuid.js";
import { Field, SegmentedControl, Switch, TextArea, TextInput, ToggleRow } from "./ui/index.js";
import "./DomainsRedirectsPanel.css";

type DomainRow = DomainConfig & { rowId: string };
type DomainModalTab = "details" | "middlewares" | "ssl";
type MiddlewareKind =
  | "basicAuth"
  | "ipAllowList"
  | "customHeaders"
  | "rateLimit"
  | "compress"
  | "maxBodyMb"
  | "digestAuth"
  | "redirectTarget";

const CLOUDFLARE_IPV4_CIDRS = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
];

let cachedDisplayTransition: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (typeof window === "undefined" || !window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return typeof window !== "undefined" && Boolean(window.CSS?.supports?.("overlay", "auto")) && canTransitionDisplay();
}

/** Hash a basic-auth password into Traefik-compatible {SHA} format using Web Crypto. */
async function createShaHtpasswdEntry(username: string, password: string): Promise<string> {
  const bytes = new TextEncoder().encode(password);
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  const arr = new Uint8Array(digest);
  let binary = "";
  for (const byte of arr) binary += String.fromCharCode(byte);
  return `${username}:{SHA}${btoa(binary)}`;
}

/** Normalize pasted URLs or messy host input down to a clean canonical hostname. */
export function normalizeHostInput(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const stripped = trimmed.replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? "";
  return stripped.replace(/:\d+$/, "").replace(/\.$/, "");
}

/** Evaluate a Traefik-style redirectregex rule against a sample URL in JS for live preview. */
export function testRedirectRule(
  regexStr: string,
  replacementStr: string,
  testUrl: string,
): { status: "match" | "miss" | "error"; result?: string; error?: string } {
  if (!regexStr.trim()) return { status: "miss" };
  let regex: RegExp;
  try {
    regex = new RegExp(regexStr);
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : "Invalid regex" };
  }
  if (!testUrl.trim()) return { status: "miss" };
  if (!regex.test(testUrl)) return { status: "miss" };
  const jsReplacement = replacementStr.replace(/\$\{(\d+)\}/g, "$$$1");
  return { status: "match", result: testUrl.replace(regex, jsReplacement) };
}

function escapeHostForRegex(host: string): string {
  return host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRedirectPresets(primaryHost: string) {
  const cleanHost = primaryHost && !primaryHost.endsWith(".internal") ? primaryHost : "example.com";
  const apexHost = cleanHost.startsWith("www.") ? cleanHost.slice(4) : cleanHost;
  const wwwHost = `www.${apexHost}`;
  return [
    {
      id: "www-to-apex",
      label: "www → apex",
      description: `${wwwHost} → ${apexHost}`,
      regex: `^https?://${escapeHostForRegex(wwwHost)}/(.*)`,
      replacement: `https://${apexHost}/\${1}`,
      permanent: true,
      sampleUrl: `https://${wwwHost}/pricing`,
    },
    {
      id: "apex-to-www",
      label: "apex → www",
      description: `${apexHost} → ${wwwHost}`,
      regex: `^https?://${escapeHostForRegex(apexHost)}/(.*)`,
      replacement: `https://${wwwHost}/\${1}`,
      permanent: true,
      sampleUrl: `https://${apexHost}/pricing`,
    },
    {
      id: "old-domain",
      label: "Old domain",
      description: `old.${apexHost} → ${apexHost}`,
      regex: `^https?://old\\.${escapeHostForRegex(apexHost)}/(.*)`,
      replacement: `https://${apexHost}/\${1}`,
      permanent: true,
      sampleUrl: `https://old.${apexHost}/docs`,
    },
    {
      id: "path-move",
      label: "Path move",
      description: "/old-path → /new-path",
      regex: `^https?://([^/]+)/old-path(?:/(.*))?$`,
      replacement: "https://${1}/new-path/${2}",
      permanent: true,
      sampleUrl: `https://${apexHost}/old-path/item`,
    },
  ];
}

function sanitizeDomainForSave(domain: DomainConfig): DomainConfig {
  const next: DomainConfig = {
    hostname: normalizeHostInput(domain.hostname),
    port: domain.port,
  };
  if (domain.primary) next.primary = true;
  if (domain.https) next.https = true;
  if (domain.redirectHttps && domain.https) next.redirectHttps = true;
  const pathPrefix = domain.pathPrefix?.trim();
  if (pathPrefix && pathPrefix !== "/") next.pathPrefix = pathPrefix;
  if (domain.stripPrefix && next.pathPrefix && next.pathPrefix !== "/" && !domain.redirectTarget?.trim()) {
    next.stripPrefix = true;
  }
  if (domain.targetProtocol === "https") next.targetProtocol = "https";
  const targetPath = domain.targetPath?.trim();
  if (targetPath && targetPath !== "/" && !domain.redirectTarget?.trim()) {
    next.targetPath = targetPath;
  }
  if (domain.ipAllowList?.length) next.ipAllowList = domain.ipAllowList;
  if (domain.trustedProxies && domain.ipAllowList?.length) next.trustedProxies = domain.trustedProxies;
  if (domain.basicAuth?.users.length) next.basicAuth = domain.basicAuth;
  if (domain.digestAuth?.users.length) {
    next.digestAuth = {
      users: domain.digestAuth.users,
      ...(domain.digestAuth.realm?.trim() ? { realm: domain.digestAuth.realm.trim() } : {}),
    };
  }
  if (domain.redirectTarget?.trim()) {
    next.redirectTarget = domain.redirectTarget.trim();
    next.redirectPermanent = domain.redirectPermanent ?? true;
  }
  if (domain.customHeaders && Object.keys(domain.customHeaders).length > 0) {
    next.customHeaders = domain.customHeaders;
  }
  if (domain.rateLimit) next.rateLimit = domain.rateLimit;
  if (domain.compress) next.compress = true;
  if (domain.maxBodyMb !== undefined) next.maxBodyMb = domain.maxBodyMb;
  if (domain.https && domain.certResolver?.trim() && domain.certResolver.trim() !== "servus") {
    next.certResolver = domain.certResolver.trim();
  }
  if (domain.https && domain.wildcard) next.wildcard = true;
  return next;
}

function formatPublicUrl(domain: DomainConfig): string {
  const scheme = domain.https ? "https" : "http";
  const path = domain.pathPrefix && domain.pathPrefix !== "/" ? domain.pathPrefix : "/";
  return `${scheme}://${domain.hostname}${path}`;
}

function formatDestinationUrl(domain: DomainConfig, serviceName: string): string {
  if (domain.redirectTarget) {
    return `${domain.redirectPermanent === false ? "302" : "301"} ${domain.redirectTarget}`;
  }
  const proto = domain.targetProtocol === "https" ? "https" : "http";
  const destPath = domain.targetPath && domain.targetPath !== "/" ? domain.targetPath : "/";
  return `${proto}://${serviceName}:${domain.port}${destPath}`;
}

/** Native <dialog> modal lifecycle with top-layer exit animation & closedby fallback. */
function useTopLayerDrawer(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
) {
  const closeSmoothly = useCallback(async () => {
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((resolve) => setTimeout(resolve, 400)),
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }
    if (dialog.open) dialog.close();
  }, [dialogRef]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      dialog.removeAttribute("data-closing");
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      void closeSmoothly();
    }
  }, [dialogRef, open, closeSmoothly]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = "";
      dialog.removeAttribute("data-closing");
      onClose();
    };
    const handleCancel = (event: Event) => {
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        void closeSmoothly();
      }
    };
    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener("close", handleClose);
        dialog.removeEventListener("cancel", handleCancel);
      };
    }

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) void closeSmoothly();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [dialogRef, onClose, closeSmoothly]);

  return closeSmoothly;
}

function DomainDiagnosticsDrawer({
  row,
  service,
  canWrite,
}: {
  row: DomainRow;
  service: Service;
  canWrite: boolean;
}) {
  const [copiedDomain, setCopiedDomain] = useState<string | null>(null);
  const dns = useMutation({
    mutationFn: ({ hostname }: { hostname: string; rowId: string }) =>
      api<{
        hostname: string;
        checkedAt: string;
        ipv4: string[];
        ipv6: string[];
        status: "resolved" | "not_found" | "unavailable" | "partial";
      }>(`/services/${service.id}/check-domain-dns`, { method: "POST", body: { hostname } }),
  });
  const tls = useMutation({
    mutationFn: ({ hostname }: { hostname: string; rowId: string }) =>
      api<{
        hostname: string;
        checkedAt: string;
        status: "valid" | "unavailable" | "untrusted" | "unsafe_address" | "dns_unavailable";
        expiresAt?: string;
      }>(`/services/${service.id}/check-domain-tls`, { method: "POST", body: { hostname } }),
  });
  const managed = useMutation({
    mutationFn: ({ hostname }: { hostname: string; rowId: string }) =>
      api<{
        hostname: string;
        checkedAt: string;
        status: "active" | "expired" | "not_yet_valid" | "not_found";
        expiresAt?: string;
        eventsAvailable: boolean;
        lastFailure?: {
          observedAt: string;
          operation: "issuance" | "renewal";
          category: "dns" | "rate_limit" | "contact" | "challenge" | "other";
        };
      }>(`/services/${service.id}/check-managed-certificate`, { method: "POST", body: { hostname } }),
  });
  const retryCertificate = useMutation({
    mutationFn: ({ hostname }: { hostname: string; rowId: string }) =>
      api<{ accepted: true; requestedAt: string }>(`/services/${service.id}/retry-certificate`, {
        method: "POST",
        body: { hostname },
      }),
  });

  const previousHost = useRef(row.hostname);
  useEffect(() => {
    if (previousHost.current === row.hostname) return;
    previousHost.current = row.hostname;
    dns.reset();
    tls.reset();
    managed.reset();
    retryCertificate.reset();
    setCopiedDomain(null);
  }, [row.hostname]);

  const dnsObserved = dns.variables?.hostname === row.hostname;
  const tlsObserved = tls.variables?.hostname === row.hostname;
  const managedObserved = managed.variables?.hostname === row.hostname;
  const canCheckManaged =
    Boolean(row.https) && Boolean(service.domains?.some((d) => d.hostname === row.hostname && d.https));
  const checking = dns.isPending || tls.isPending || managed.isPending;

  const dnsState = !dnsObserved
    ? "Not checked"
    : dns.isPending
      ? "Checking..."
      : dns.isError
        ? "Check failed"
        : dns.data?.status === "resolved"
          ? "Records found"
          : dns.data?.status === "not_found"
            ? "No records found"
            : dns.data?.status === "partial"
              ? "Partial result"
              : "Unavailable";

  const httpsState = !tlsObserved
    ? "Not checked"
    : tls.isPending
      ? "Checking..."
      : tls.isError
        ? "Check failed"
        : tls.data?.status === "valid"
          ? "Public certificate trusted"
          : tls.data?.status === "untrusted"
            ? "Public certificate untrusted"
            : tls.data?.status === "dns_unavailable"
              ? "DNS unavailable"
              : tls.data?.status === "unsafe_address"
                ? "Private or reserved address"
                : "Public HTTPS unavailable";

  const managedState = !canCheckManaged
    ? "Enable & save HTTPS first"
    : !managedObserved
      ? "Not checked"
      : managed.isPending
        ? "Checking..."
        : managed.isError
          ? "Check failed"
          : managed.data?.status === "active"
            ? "Stored certificate valid"
            : managed.data?.status === "not_found"
              ? "No stored certificate"
              : managed.data?.status === "expired"
                ? "Stored certificate expired"
                : "Stored certificate not yet valid";

  const runDiagnostics = () => {
    if (!canWrite || !row.hostname) return;
    const variables = { hostname: row.hostname, rowId: row.rowId };
    dns.mutate(variables);
    tls.mutate(variables);
    if (canCheckManaged) managed.mutate(variables);
  };

  return (
    <div className="sv-dom-diag">
      <div className="sv-dom-diag-head">
        <h3>Domain diagnostics</h3>
        <div className="sv-dom-diag-actions">
          <button
            type="button"
            className="button button-small"
            disabled={!row.hostname}
            onClick={() => {
              if (!navigator.clipboard) {
                setCopiedDomain("Copy unavailable");
                return;
              }
              void navigator.clipboard.writeText(row.hostname).then(
                () => {
                  setCopiedDomain(`Copied ${row.hostname}`);
                  setTimeout(() => setCopiedDomain(null), 1800);
                },
                () => setCopiedDomain("Copy unavailable"),
              );
            }}
          >
            {copiedDomain ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copiedDomain ? "Copied" : "Copy host"}
          </button>
          <button
            type="button"
            className="button button-small"
            aria-label={`Check DNS for ${row.hostname}`}
            disabled={!canWrite || !row.hostname || dns.isPending}
            onClick={() => dns.mutate({ hostname: row.hostname, rowId: row.rowId })}
          >
            Check DNS
          </button>
          <button
            type="button"
            className="button button-small"
            aria-label={`Check HTTPS for ${row.hostname}`}
            disabled={!canWrite || !row.hostname || tls.isPending}
            onClick={() => tls.mutate({ hostname: row.hostname, rowId: row.rowId })}
          >
            Check HTTPS
          </button>
          {managedObserved && managed.data?.status === "not_found" ? (
            <button
              type="button"
              className="button button-small"
              disabled={!canWrite || retryCertificate.isPending}
              onClick={() => retryCertificate.mutate({ hostname: row.hostname, rowId: row.rowId })}
            >
              {retryCertificate.isPending ? "Retrying..." : "Retry issuance"}
            </button>
          ) : null}
          <button
            type="button"
            className="button button-primary button-small"
            disabled={!canWrite || !row.hostname || checking}
            onClick={runDiagnostics}
          >
            {checking ? "Running..." : "Run diagnostics"}
          </button>
        </div>
      </div>

      <div className="sv-dom-diag-grid domain-diagnostics-results" aria-live="polite">
        <div className="sv-dom-diag-card">
          <strong>Public DNS</strong>
          <span>{dnsState}</span>
          <small>
            {dnsObserved && dns.data && !dns.isPending
              ? `Checked ${new Date(dns.data.checkedAt).toLocaleString()} · A: ${dns.data.ipv4.join(", ") || "none"}`
              : "Checks public A and AAAA records"}
          </small>
        </div>
        <div className="sv-dom-diag-card">
          <strong>Public HTTPS</strong>
          <span>{httpsState}</span>
          <small>
            {tlsObserved && tls.data && !tls.isPending
              ? `Checked ${new Date(tls.data.checkedAt).toLocaleString()}${tls.data.expiresAt ? ` · exp ${new Date(tls.data.expiresAt).toLocaleDateString()}` : ""}`
              : "Checks the certificate served publicly"}
          </small>
        </div>
        <div className="sv-dom-diag-card">
          <strong>Managed certificate</strong>
          <span>{managedState}</span>
          <small>
            {managedObserved && managed.data && !managed.isPending
              ? `Checked ${new Date(managed.data.checkedAt).toLocaleString()}${managed.data.expiresAt ? ` · valid until ${new Date(managed.data.expiresAt).toLocaleDateString()}` : ""}`
              : "Checks ACME certificate storage on this server"}
          </small>
        </div>
      </div>

      {dnsObserved && !dns.isPending && dns.data?.status === "not_found" ? (
        <p className="sv-dom-diag-note">
          Next step: add an A or AAAA record pointing to your server IP at your DNS provider, then run diagnostics again.
        </p>
      ) : null}
      {tlsObserved && !tls.isPending && tls.data?.status === "untrusted" ? (
        <p className="sv-dom-diag-note">
          Next step: check the certificate and hostname at your public proxy or HTTPS ingress, then re-run diagnostics.
        </p>
      ) : null}
      {managedObserved && !managed.isPending && managed.data?.lastFailure ? (
        <p className="sv-dom-diag-note">
          Last {managed.data.lastFailure.operation} error: {managed.data.lastFailure.category} (
          {new Date(managed.data.lastFailure.observedAt).toLocaleString()}).
        </p>
      ) : null}
      {retryCertificate.isSuccess ? (
        <p className="sv-dom-diag-hint" role="status">
          Certificate retry requested at {new Date(retryCertificate.data.requestedAt).toLocaleTimeString()}.
        </p>
      ) : null}
      <FeatureError error={dns.error ?? tls.error ?? managed.error ?? retryCertificate.error} />
      <p className="sv-dom-diag-hint">
        Point an A record (and optionally AAAA for IPv6) for <span className="mono">{row.hostname}</span> to your host IP.
      </p>
    </div>
  );
}

interface DomainDrawerProps {
  open: boolean;
  mode: "create" | "edit";
  initialDomain: DomainConfig;
  service: Service;
  httpsConfigured: boolean;
  httpsAccess?: "direct" | "external";
  busy: boolean;
  onClose: () => void;
  onSubmit: (domain: DomainConfig) => void;
}

function DomainDrawer({
  open,
  mode,
  initialDomain,
  service,
  httpsConfigured,
  httpsAccess,
  busy,
  onClose,
  onSubmit,
}: DomainDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const baseId = useId();
  const [activeTab, setActiveTab] = useState<DomainModalTab>("details");
  const [draft, setDraft] = useState<DomainConfig>(initialDomain);
  const [localError, setLocalError] = useState<string | null>(null);

  const [activeMiddlewares, setActiveMiddlewares] = useState<Set<MiddlewareKind>>(new Set());
  const [basicUser, setBasicUser] = useState("");
  const [basicPass, setBasicPass] = useState("");
  const [rawHtpasswdOpen, setRawHtpasswdOpen] = useState(false);
  const [headerRows, setHeaderRows] = useState<Array<{ key: string; value: string }>>([]);

  useEffect(() => {
    if (!open) return;
    setActiveTab("details");
    setDraft(initialDomain);
    setLocalError(null);
    setBasicUser("");
    setBasicPass("");
    setRawHtpasswdOpen(false);

    const active = new Set<MiddlewareKind>();
    if (initialDomain.basicAuth?.users.length) active.add("basicAuth");
    if (initialDomain.ipAllowList?.length) active.add("ipAllowList");
    if (initialDomain.customHeaders && Object.keys(initialDomain.customHeaders).length) active.add("customHeaders");
    if (initialDomain.rateLimit) active.add("rateLimit");
    if (initialDomain.compress) active.add("compress");
    if (initialDomain.maxBodyMb !== undefined) active.add("maxBodyMb");
    if (initialDomain.digestAuth?.users.length) active.add("digestAuth");
    if (initialDomain.redirectTarget) active.add("redirectTarget");
    setActiveMiddlewares(active);
    setHeaderRows(
      initialDomain.customHeaders
        ? Object.entries(initialDomain.customHeaders).map(([key, value]) => ({ key, value }))
        : [],
    );
  }, [open, initialDomain]);

  const closeSmoothly = useTopLayerDrawer(dialogRef, open, onClose);

  useEffect(() => {
    const list = tablistRef.current;
    if (!list || !open) return;
    if (typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype) return;

    const tabs: DomainModalTab[] = ["details", "middlewares", "ssl"];
    const onKeyDown = (event: KeyboardEvent) => {
      const idx = tabs.indexOf(activeTab);
      let next = -1;
      if (event.key === "ArrowRight") next = (idx + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next >= 0) {
        event.preventDefault();
        setActiveTab(tabs[next]!);
        list.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }
    };
    list.addEventListener("keydown", onKeyDown);
    return () => list.removeEventListener("keydown", onKeyDown);
  }, [activeTab, open]);

  const patchDraft = (patch: Partial<DomainConfig>) => {
    setLocalError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const addMiddleware = (kind: MiddlewareKind) => {
    setActiveMiddlewares((prev) => new Set(prev).add(kind));
    if (kind === "rateLimit" && !draft.rateLimit) patchDraft({ rateLimit: { average: 100, burst: 200 } });
    if (kind === "compress") patchDraft({ compress: true });
    if (kind === "maxBodyMb" && draft.maxBodyMb === undefined) patchDraft({ maxBodyMb: 50 });
    if (kind === "customHeaders" && headerRows.length === 0) {
      setHeaderRows([{ key: "X-Frame-Options", value: "SAMEORIGIN" }]);
    }
  };

  const removeMiddleware = (kind: MiddlewareKind) => {
    setActiveMiddlewares((prev) => {
      const next = new Set(prev);
      next.delete(kind);
      return next;
    });
    if (kind === "basicAuth") patchDraft({ basicAuth: undefined });
    if (kind === "ipAllowList") patchDraft({ ipAllowList: undefined, trustedProxies: undefined });
    if (kind === "customHeaders") {
      setHeaderRows([]);
      patchDraft({ customHeaders: undefined });
    }
    if (kind === "rateLimit") patchDraft({ rateLimit: undefined });
    if (kind === "compress") patchDraft({ compress: undefined });
    if (kind === "maxBodyMb") patchDraft({ maxBodyMb: undefined });
    if (kind === "digestAuth") patchDraft({ digestAuth: undefined });
    if (kind === "redirectTarget") patchDraft({ redirectTarget: undefined, redirectPermanent: undefined });
  };

  const handleAddBasicUser = async () => {
    const user = basicUser.trim();
    if (!user || !basicPass) return;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(user)) {
      setLocalError("Basic auth username may only contain letters, numbers, dots, underscores, or hyphens.");
      return;
    }
    const entry = await createShaHtpasswdEntry(user, basicPass);
    const existing = (draft.basicAuth?.users ?? []).filter((line) => !line.startsWith(`${user}:`));
    patchDraft({ basicAuth: { users: [...existing, entry] } });
    setBasicUser("");
    setBasicPass("");
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanedHost = normalizeHostInput(draft.hostname);
    if (!cleanedHost) {
      setActiveTab("details");
      setLocalError("Enter a domain hostname.");
      return;
    }
    if (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) {
      setActiveTab("details");
      setLocalError("Enter a valid container port between 1 and 65535.");
      return;
    }

    const customHeaders: Record<string, string> = {};
    if (activeMiddlewares.has("customHeaders")) {
      for (const row of headerRows) {
        const k = row.key.trim();
        if (!k) continue;
        customHeaders[k] = row.value.trim();
      }
    }

    const finalDomain = sanitizeDomainForSave({
      ...draft,
      hostname: cleanedHost,
      customHeaders: Object.keys(customHeaders).length ? customHeaders : undefined,
    });
    onSubmit(finalDomain);
  };

  const middlewareCatalog: Array<{ kind: MiddlewareKind; label: string }> = [
    { kind: "basicAuth", label: "Basic auth" },
    { kind: "ipAllowList", label: "IP allow-list" },
    { kind: "customHeaders", label: "Custom headers" },
    { kind: "rateLimit", label: "Rate limit" },
    { kind: "compress", label: "Compression" },
    { kind: "maxBodyMb", label: "Max body size" },
    { kind: "digestAuth", label: "Digest auth" },
    { kind: "redirectTarget", label: "Domain redirect" },
  ];

  const availableToAdd = middlewareCatalog.filter((m) => !activeMiddlewares.has(m.kind));
  const configuredMwCount = activeMiddlewares.size;

  const previewPublic = formatPublicUrl({ ...draft, hostname: normalizeHostInput(draft.hostname) || "app.example.com" });
  const previewDest = formatDestinationUrl(draft, service.name);

  return (
    <dialog
      ref={dialogRef}
      className="sv-dom-drawer"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="sv-drawer-head">
        <div>
          <h1 id={titleId}>{mode === "create" ? "Add domain route" : "Edit domain route"}</h1>
          <p className="sv-drawer-sub">{service.name} · Traefik ingress routing</p>
        </div>
        <button type="button" className="sv-drawer-close" aria-label="Close" onClick={() => void closeSmoothly()}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>

      <div className="sv-drawer-tabs-wrap">
        <div
          ref={tablistRef}
          className="sv-drawer-tablist"
          role="tablist"
          aria-label="Domain configuration sections"
          {...({ focusgroup: "tablist nomemory" } as Record<string, string>)}
        >
          <button
            type="button"
            id={`${baseId}-tab-details`}
            role="tab"
            className="sv-drawer-tab"
            aria-selected={activeTab === "details"}
            tabIndex={activeTab === "details" ? 0 : -1}
            onClick={() => setActiveTab("details")}
          >
            Routing
          </button>
          <button
            type="button"
            id={`${baseId}-tab-middlewares`}
            role="tab"
            className="sv-drawer-tab"
            aria-selected={activeTab === "middlewares"}
            tabIndex={activeTab === "middlewares" ? 0 : -1}
            onClick={() => setActiveTab("middlewares")}
          >
            <span>Middleware</span>
            {configuredMwCount > 0 ? <span className="sv-drawer-tab-count">{configuredMwCount}</span> : null}
          </button>
          <button
            type="button"
            id={`${baseId}-tab-ssl`}
            role="tab"
            className="sv-drawer-tab"
            aria-selected={activeTab === "ssl"}
            tabIndex={activeTab === "ssl" ? 0 : -1}
            onClick={() => setActiveTab("ssl")}
          >
            <span>TLS &amp; SSL</span>
            {draft.https ? <span className="sv-drawer-tab-count">On</span> : null}
          </button>
        </div>
      </div>

      <form className="sv-drawer-form" onSubmit={handleSubmit}>
        <div className="sv-drawer-body">
          {/* Tab 1: Routing */}
          <div role="tabpanel" aria-labelledby={`${baseId}-tab-details`} hidden={activeTab !== "details"}>
            <div className="sv-drawer-panel-inner">
              <div className="sv-route-summary-bar" aria-label="Route preview">
                <strong>{previewPublic}</strong>
                <ArrowRight size={13} aria-hidden="true" />
                <span>{previewDest}</span>
              </div>

              <div className="sv-drawer-block">
                <div className="sv-drawer-block-head">
                  <span className="sv-drawer-block-label">Public endpoint</span>
                  <SegmentedControl
                    ariaLabel="Public scheme"
                    value={draft.https ? "https" : "http"}
                    onChange={(val) => {
                      const nextHttps = val === "https";
                      patchDraft({
                        https: nextHttps || undefined,
                        ...(!nextHttps ? { redirectHttps: undefined, wildcard: undefined, certResolver: undefined } : {}),
                      });
                    }}
                    options={[
                      { value: "http", label: "HTTP" },
                      { value: "https", label: "HTTPS", disabled: !httpsConfigured && !draft.https },
                    ]}
                  />
                </div>

                <div className="sv-dom-two-col">
                  <Field label="Host" htmlFor={`${baseId}-host`} required>
                    <TextInput
                      id={`${baseId}-host`}
                      autoFocus={open && activeTab === "details"}
                      mono
                      value={draft.hostname}
                      onChange={(e) => patchDraft({ hostname: e.target.value, redirectHttps: false })}
                      onBlur={(e) => patchDraft({ hostname: normalizeHostInput(e.target.value) })}
                      placeholder="app.example.com"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                    />
                  </Field>
                  <Field label="Path" htmlFor={`${baseId}-path`} required>
                    <TextInput
                      id={`${baseId}-path`}
                      mono
                      value={draft.pathPrefix ?? "/"}
                      onChange={(e) => {
                        const val = e.target.value;
                        patchDraft({
                          pathPrefix: val || "/",
                          ...(val && val !== "/" ? {} : { stripPrefix: undefined }),
                        });
                      }}
                      placeholder="/"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </Field>
                </div>

                {draft.pathPrefix && draft.pathPrefix !== "/" && !draft.redirectTarget ? (
                  <ToggleRow
                    title="Strip path prefix before forwarding"
                    description={`Removes ${draft.pathPrefix} from the request path before reaching the container.`}
                    checked={Boolean(draft.stripPrefix)}
                    disabled={Boolean(draft.targetPath && draft.targetPath !== "/")}
                    onChange={(checked) => patchDraft({ stripPrefix: checked || undefined })}
                  />
                ) : null}
              </div>

              <div className="sv-drawer-block">
                <div className="sv-drawer-block-head">
                  <span className="sv-drawer-block-label">Upstream target</span>
                  <SegmentedControl
                    ariaLabel="Upstream protocol"
                    value={draft.targetProtocol ?? "http"}
                    onChange={(val) => patchDraft({ targetProtocol: val === "https" ? "https" : undefined })}
                    options={[
                      { value: "http", label: "HTTP" },
                      { value: "https", label: "HTTPS" },
                    ]}
                  />
                </div>

                <div className="sv-dom-upstream-grid">
                  <Field label="Container port" htmlFor={`${baseId}-port`} required>
                    <div className="sv-dom-port-wrap">
                      <TextInput
                        id={`${baseId}-port`}
                        type="number"
                        mono
                        min={1}
                        max={65535}
                        value={draft.port}
                        onChange={(e) => patchDraft({ port: Number(e.target.value) })}
                        required
                      />
                      <button
                        type="button"
                        className="sv-dom-port-magic"
                        aria-label={`Use default service port ${service.port}`}
                        title={`Use service port (${service.port})`}
                        onClick={() => patchDraft({ port: service.port })}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </Field>
                  <Field label="Target path" htmlFor={`${baseId}-dest-path`}>
                    <TextInput
                      id={`${baseId}-dest-path`}
                      mono
                      value={draft.targetPath ?? "/"}
                      onChange={(e) => {
                        const val = e.target.value;
                        patchDraft({
                          targetPath: val && val !== "/" ? val : undefined,
                          ...(val && val !== "/" ? { stripPrefix: undefined } : {}),
                        });
                      }}
                      placeholder="/"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </Field>
                </div>
              </div>
            </div>
          </div>

          {/* Tab 2: Middleware */}
          <div role="tabpanel" aria-labelledby={`${baseId}-tab-middlewares`} hidden={activeTab !== "middlewares"}>
            <div className="sv-drawer-panel-inner">
              {availableToAdd.length > 0 ? (
                <Field label="Add middleware" description="Attach Traefik middlewares directly to this domain route.">
                  <div className="sv-mw-picker">
                    {availableToAdd.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        className="sv-mw-chip-btn"
                        onClick={() => addMiddleware(item.kind)}
                      >
                        <Plus size={13} aria-hidden="true" />
                        {item.label}
                      </button>
                    ))}
                  </div>
                </Field>
              ) : null}

              {activeMiddlewares.size === 0 ? (
                <p className="sv-dom-diag-hint">
                  No middlewares attached. Pick one above to protect access, limit request rates, inject headers, or compress responses.
                </p>
              ) : null}

              {activeMiddlewares.has("basicAuth") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Basic auth</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove basic auth"
                      onClick={() => removeMiddleware("basicAuth")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  {(draft.basicAuth?.users ?? []).length > 0 ? (
                    <div className="sv-mw-user-chips">
                      {(draft.basicAuth?.users ?? []).map((entry) => {
                        const username = entry.split(":")[0] ?? entry;
                        return (
                          <span key={entry} className="sv-mw-user-chip">
                            <span>{username}</span>
                            <button
                              type="button"
                              aria-label={`Remove user ${username}`}
                              onClick={() => {
                                const rest = (draft.basicAuth?.users ?? []).filter((item) => item !== entry);
                                patchDraft({ basicAuth: rest.length ? { users: rest } : undefined });
                              }}
                            >
                              <X size={11} aria-hidden="true" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  ) : null}
                  <div className="sv-mw-add-user-row">
                    <TextInput
                      size="sm"
                      mono
                      value={basicUser}
                      onChange={(e) => setBasicUser(e.target.value)}
                      placeholder="Username"
                      aria-label="Basic auth username"
                      autoCapitalize="none"
                    />
                    <TextInput
                      size="sm"
                      type="password"
                      value={basicPass}
                      onChange={(e) => setBasicPass(e.target.value)}
                      placeholder="Password"
                      aria-label="Basic auth password"
                    />
                    <button
                      type="button"
                      className="button button-small"
                      disabled={!basicUser.trim() || !basicPass}
                      onClick={() => void handleAddBasicUser()}
                    >
                      Add user
                    </button>
                  </div>
                  <button
                    type="button"
                    className="sv-ui-text-link"
                    style={{ alignSelf: "flex-start" }}
                    onClick={() => setRawHtpasswdOpen((v) => !v)}
                  >
                    {rawHtpasswdOpen ? "Hide raw htpasswd entries" : "Or paste raw htpasswd hashes ($2y$ / $apr1$ / {SHA})"}
                  </button>
                  {rawHtpasswdOpen ? (
                    <TextArea
                      mono
                      rows={2}
                      placeholder="admin:$2y$10$..."
                      aria-label="Raw htpasswd lines"
                      value={(draft.basicAuth?.users ?? []).join("\n")}
                      onChange={(e) => {
                        const users = e.target.value.split("\n").map((item) => item.trim()).filter(Boolean);
                        patchDraft({ basicAuth: users.length ? { users } : undefined });
                      }}
                    />
                  ) : null}
                </div>
              ) : null}

              {activeMiddlewares.has("ipAllowList") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>IP allow-list</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove IP allow-list"
                      onClick={() => removeMiddleware("ipAllowList")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <Field label="Allowed IPs / CIDRs" description="One IPv4, IPv6, or CIDR block per line.">
                    <TextArea
                      mono
                      rows={3}
                      placeholder={"203.0.113.0/24\n198.51.100.10"}
                      value={(draft.ipAllowList ?? []).join("\n")}
                      onChange={(e) => {
                        const list = e.target.value.split("\n").map((item) => item.trim()).filter(Boolean);
                        patchDraft({
                          ipAllowList: list.length ? list : undefined,
                          ...(list.length ? {} : { trustedProxies: undefined }),
                        });
                      }}
                    />
                  </Field>
                  <div className="sv-mw-inline-grid">
                    <Field label="Trusted proxy depth" description="X-Forwarded-For hops (1-10)">
                      <TextInput
                        size="sm"
                        type="number"
                        min={1}
                        max={10}
                        placeholder="1 (e.g. Cloudflare)"
                        value={draft.trustedProxies?.depth ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            patchDraft({
                              trustedProxies: draft.trustedProxies?.excludedIps?.length
                                ? { excludedIps: draft.trustedProxies.excludedIps }
                                : undefined,
                            });
                            return;
                          }
                          patchDraft({ trustedProxies: { depth: Math.min(10, Math.max(1, Number(raw) || 1)) } });
                        }}
                      />
                    </Field>
                    <Field label="Or excluded proxy CIDRs">
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <TextArea
                          mono
                          rows={2}
                          placeholder="173.245.48.0/20"
                          value={(draft.trustedProxies?.excludedIps ?? []).join("\n")}
                          onChange={(e) => {
                            const list = e.target.value.split("\n").map((item) => item.trim()).filter(Boolean);
                            patchDraft({ trustedProxies: list.length ? { excludedIps: list } : undefined });
                          }}
                        />
                        <button
                          type="button"
                          className="sv-ui-text-link"
                          style={{ alignSelf: "flex-start" }}
                          onClick={() => patchDraft({ trustedProxies: { excludedIps: CLOUDFLARE_IPV4_CIDRS } })}
                        >
                          Fill Cloudflare IPv4 ranges
                        </button>
                      </div>
                    </Field>
                  </div>
                </div>
              ) : null}

              {activeMiddlewares.has("customHeaders") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Custom response headers</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove custom headers"
                      onClick={() => removeMiddleware("customHeaders")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  {headerRows.map((row, idx) => (
                    <div key={idx} className="sv-mw-header-row">
                      <TextInput
                        size="sm"
                        mono
                        value={row.key}
                        onChange={(e) =>
                          setHeaderRows((rows) => rows.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))
                        }
                        placeholder="Header-Name"
                        aria-label="Header name"
                      />
                      <TextInput
                        size="sm"
                        mono
                        value={row.value}
                        onChange={(e) =>
                          setHeaderRows((rows) => rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
                        }
                        placeholder="Value"
                        aria-label="Header value"
                      />
                      <button
                        type="button"
                        className="sv-drawer-close"
                        aria-label="Remove header"
                        onClick={() => setHeaderRows((rows) => rows.filter((_, i) => i !== idx))}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                    <button
                      type="button"
                      className="button button-small"
                      disabled={headerRows.length >= 15}
                      onClick={() => setHeaderRows((rows) => [...rows, { key: "", value: "" }])}
                    >
                      <Plus size={13} aria-hidden="true" /> Add header
                    </button>
                    <button
                      type="button"
                      className="sv-ui-text-link"
                      onClick={() =>
                        setHeaderRows([
                          { key: "X-Content-Type-Options", value: "nosniff" },
                          { key: "X-Frame-Options", value: "SAMEORIGIN" },
                          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                        ])
                      }
                    >
                      Load security preset
                    </button>
                  </div>
                </div>
              ) : null}

              {activeMiddlewares.has("rateLimit") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Rate limit</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove rate limit"
                      onClick={() => removeMiddleware("rateLimit")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="sv-mw-inline-grid">
                    <Field label="Average (req/sec)">
                      <TextInput
                        size="sm"
                        type="number"
                        min={1}
                        max={10000}
                        value={draft.rateLimit?.average ?? 100}
                        onChange={(e) =>
                          patchDraft({
                            rateLimit: {
                              average: Math.max(1, Number(e.target.value) || 1),
                              burst: draft.rateLimit?.burst ?? 200,
                            },
                          })
                        }
                      />
                    </Field>
                    <Field label="Burst capacity">
                      <TextInput
                        size="sm"
                        type="number"
                        min={1}
                        max={20000}
                        value={draft.rateLimit?.burst ?? 200}
                        onChange={(e) =>
                          patchDraft({
                            rateLimit: {
                              average: draft.rateLimit?.average ?? 100,
                              burst: Math.max(1, Number(e.target.value) || 1),
                            },
                          })
                        }
                      />
                    </Field>
                  </div>
                </div>
              ) : null}

              {activeMiddlewares.has("compress") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Response compression</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove compression"
                      onClick={() => removeMiddleware("compress")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <ToggleRow
                    title="Enable Gzip / Brotli compression"
                    description="Compresses text, JSON, HTML, CSS, and JS responses in Traefik."
                    checked={Boolean(draft.compress)}
                    onChange={(checked) => patchDraft({ compress: checked || undefined })}
                  />
                </div>
              ) : null}

              {activeMiddlewares.has("maxBodyMb") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Max request body size</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove body limit"
                      onClick={() => removeMiddleware("maxBodyMb")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <Field label="Limit (MB)" description="Rejects uploads larger than this limit (1-1024 MB).">
                    <TextInput
                      size="sm"
                      type="number"
                      min={1}
                      max={1024}
                      value={draft.maxBodyMb ?? 50}
                      onChange={(e) =>
                        patchDraft({ maxBodyMb: Math.min(1024, Math.max(1, Number(e.target.value) || 1)) })
                      }
                    />
                  </Field>
                </div>
              ) : null}

              {activeMiddlewares.has("digestAuth") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Digest auth</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove digest auth"
                      onClick={() => removeMiddleware("digestAuth")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <Field label="Users (htdigest lines: user:realm:md5)">
                    <TextArea
                      mono
                      rows={2}
                      placeholder="admin:Restricted:5d41402abc4b2a76b9719d911017c592"
                      value={(draft.digestAuth?.users ?? []).join("\n")}
                      onChange={(e) => {
                        const users = e.target.value.split("\n").map((item) => item.trim()).filter(Boolean);
                        patchDraft({
                          digestAuth: users.length
                            ? { users, ...(draft.digestAuth?.realm ? { realm: draft.digestAuth.realm } : {}) }
                            : undefined,
                        });
                      }}
                    />
                  </Field>
                  <Field label="Realm (optional)">
                    <TextInput
                      size="sm"
                      mono
                      maxLength={64}
                      placeholder="Restricted"
                      value={draft.digestAuth?.realm ?? ""}
                      onChange={(e) => {
                        const realm = e.target.value;
                        if (draft.digestAuth?.users.length) {
                          patchDraft({ digestAuth: { users: draft.digestAuth.users, ...(realm ? { realm } : {}) } });
                        }
                      }}
                    />
                  </Field>
                </div>
              ) : null}

              {activeMiddlewares.has("redirectTarget") ? (
                <div className="sv-mw-card">
                  <div className="sv-mw-card-head">
                    <strong>Whole-domain redirect</strong>
                    <button
                      type="button"
                      className="sv-drawer-close"
                      aria-label="Remove domain redirect"
                      onClick={() => removeMiddleware("redirectTarget")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <Field label="Redirect target URL" description="Redirects all requests on this hostname to another URL.">
                    <TextInput
                      size="sm"
                      mono
                      type="url"
                      placeholder="https://example.com"
                      value={draft.redirectTarget ?? ""}
                      onChange={(e) => {
                        const target = e.target.value;
                        patchDraft({
                          redirectTarget: target || undefined,
                          ...(target ? { stripPrefix: undefined, targetPath: undefined } : { redirectPermanent: undefined }),
                        });
                      }}
                    />
                  </Field>
                  <ToggleRow
                    title="Permanent redirect (HTTP 301)"
                    checked={draft.redirectPermanent ?? true}
                    onChange={(checked) => patchDraft({ redirectPermanent: checked })}
                  />
                </div>
              ) : null}
            </div>
          </div>

          {/* Tab 3: TLS & SSL */}
          <div role="tabpanel" aria-labelledby={`${baseId}-tab-ssl`} hidden={activeTab !== "ssl"}>
            <div className="sv-drawer-panel-inner">
              <ToggleRow
                title="Automatic HTTPS (TLS)"
                description={
                  httpsConfigured
                    ? "Issues and renews an automatic Let's Encrypt certificate via Traefik after deploy."
                    : "Automatic HTTPS ingress is not enabled on this installation yet."
                }
                checked={Boolean(draft.https)}
                disabled={!httpsConfigured && !draft.https}
                onChange={(checked) =>
                  patchDraft({
                    https: checked || undefined,
                    ...(!checked ? { redirectHttps: undefined, wildcard: undefined, certResolver: undefined } : {}),
                  })
                }
              />

              {!httpsConfigured ? (
                <p className="sv-dom-diag-hint">
                  Enable managed HTTPS ingress in{" "}
                  <Link to="/settings" hash="https-settings" className="sv-ui-text-link">
                    Settings → Network &amp; HTTPS
                  </Link>{" "}
                  to issue automatic TLS certificates.
                </p>
              ) : null}

              <ToggleRow
                title="Force HTTP → HTTPS redirect"
                description="Redirects plain HTTP traffic to HTTPS with HTTP 301. Deploy HTTPS and verify the certificate first."
                checked={Boolean(draft.redirectHttps)}
                disabled={!draft.https}
                onChange={(checked) => patchDraft({ redirectHttps: checked || undefined })}
              />

              <Field
                label="Certificate Resolver"
                htmlFor={`${baseId}-resolver`}
                description="Leave blank to use Servus's managed ACME resolver (servus), or enter a custom Traefik resolver."
              >
                <TextInput
                  id={`${baseId}-resolver`}
                  mono
                  disabled={!draft.https}
                  value={draft.certResolver ?? ""}
                  onChange={(e) => patchDraft({ certResolver: e.target.value.trim().toLowerCase() || undefined })}
                  placeholder="servus"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </Field>

              <ToggleRow
                title="Wildcard domain"
                description={
                  draft.hostname
                    ? `Requests TLS SAN coverage for *.${normalizeHostInput(draft.hostname)} alongside the main hostname (requires DNS-01 resolver support).`
                    : "Requests wildcard SAN coverage (*.domain.com) alongside the main hostname."
                }
                checked={Boolean(draft.wildcard)}
                disabled={!draft.https}
                onChange={(checked) => patchDraft({ wildcard: checked || undefined })}
              />

              {httpsAccess === "external" ? (
                <p className="sv-dom-diag-hint">
                  External proxy mode active: ensure your upstream proxy forwards TLS traffic for this domain to local HTTPS ingress.
                </p>
              ) : null}
            </div>
          </div>

          {localError ? (
            <div style={{ padding: "0 22px 14px" }}>
              <div className="error-notice" role="alert" style={{ margin: 0 }}>
                {localError}
              </div>
            </div>
          ) : null}
        </div>

        <div className="sv-drawer-foot">
          <div className="sv-drawer-foot-actions">
            <button type="button" className="button" onClick={() => void closeSmoothly()}>
              Cancel
            </button>
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy ? "Saving..." : mode === "create" ? "Create" : "Save changes"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

interface RedirectDrawerProps {
  open: boolean;
  mode: "create" | "edit";
  initialRule: ServiceRedirectRule;
  primaryHost: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (rule: ServiceRedirectRule) => void;
}

function RedirectDrawer({
  open,
  mode,
  initialRule,
  primaryHost,
  busy,
  onClose,
  onSubmit,
}: RedirectDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const baseId = useId();

  const [draft, setDraft] = useState<ServiceRedirectRule>(initialRule);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const presets = useMemo(() => buildRedirectPresets(primaryHost), [primaryHost]);

  useEffect(() => {
    if (!open) return;
    setDraft(initialRule);
    setSelectedPresetId(null);
    setLocalError(null);
    const cleanHost = primaryHost && !primaryHost.endsWith(".internal") ? primaryHost : "example.com";
    setTestUrl(`https://www.${cleanHost.replace(/^www\./, "")}/example`);
  }, [open, initialRule, primaryHost]);

  const closeSmoothly = useTopLayerDrawer(dialogRef, open, onClose);

  const testResult = useMemo(
    () => testRedirectRule(draft.regex, draft.replacement, testUrl),
    [draft.regex, draft.replacement, testUrl],
  );

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const regex = draft.regex.trim();
    const replacement = draft.replacement.trim();
    if (!regex) {
      setLocalError("Regex pattern is required.");
      return;
    }
    try {
      new RegExp(regex);
    } catch (err) {
      setLocalError(`Invalid regular expression: ${err instanceof Error ? err.message : "syntax error"}`);
      return;
    }
    if (!replacement || (!/^https?:\/\//i.test(replacement) && !replacement.startsWith("/"))) {
      setLocalError("Replacement must start with http://, https://, or /.");
      return;
    }
    onSubmit({ ...draft, regex, replacement });
  };

  return (
    <dialog
      ref={dialogRef}
      className="sv-dom-drawer"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="sv-drawer-head">
        <div>
          <h1 id={titleId}>{mode === "create" ? "New redirect rule" : "Edit redirect rule"}</h1>
          <p className="sv-drawer-sub">Compiled into a Traefik redirectregex middleware on deploy.</p>
        </div>
        <button type="button" className="sv-drawer-close" aria-label="Close" onClick={() => void closeSmoothly()}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>

      <form className="sv-drawer-form" onSubmit={handleSubmit}>
        <div className="sv-drawer-body">
          <div className="sv-drawer-panel-inner">
            {/* Quick templates strip (visible one-click cards instead of dropdown) */}
            <Field label="Quick templates">
              <div className="sv-tpl-grid">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="sv-tpl-card"
                    aria-pressed={selectedPresetId === preset.id}
                    onClick={() => {
                      setSelectedPresetId(preset.id);
                      setDraft((prev) => ({
                        ...prev,
                        regex: preset.regex,
                        replacement: preset.replacement,
                        permanent: preset.permanent,
                      }));
                      setTestUrl(preset.sampleUrl);
                      setLocalError(null);
                    }}
                  >
                    <strong>{preset.label}</strong>
                    <small>{preset.description}</small>
                  </button>
                ))}
              </div>
            </Field>

            {/* Connected Match -> Redirect pipeline */}
            <div className="sv-redir-pipeline">
              <div className="sv-redir-step">
                <Field
                  label="If URL matches (regex)"
                  htmlFor={`${baseId}-regex`}
                  required
                >
                  <TextInput
                    id={`${baseId}-regex`}
                    autoFocus={open}
                    mono
                    value={draft.regex}
                    onChange={(e) => {
                      setSelectedPresetId(null);
                      setLocalError(null);
                      setDraft((prev) => ({ ...prev, regex: e.target.value }));
                    }}
                    placeholder="^https?://www\.example\.com/(.*)"
                    spellCheck={false}
                    required
                  />
                </Field>
              </div>

              <div className="sv-redir-connector">
                <span className="sv-redir-connector-left">
                  <ArrowDown size={13} aria-hidden="true" />
                  <span>Redirect status</span>
                </span>
                <SegmentedControl
                  ariaLabel="Redirect HTTP status code"
                  value={draft.permanent ? "301" : "302"}
                  onChange={(val) => setDraft((prev) => ({ ...prev, permanent: val === "301" }))}
                  options={[
                    { value: "301", label: "301 Permanent" },
                    { value: "302", label: "302 Temporary" },
                  ]}
                />
              </div>

              <div className="sv-redir-step">
                <Field
                  label="Redirect to (replacement)"
                  htmlFor={`${baseId}-replacement`}
                  required
                  description="Use ${1}, ${2} to reference regex capture groups."
                >
                  <TextInput
                    id={`${baseId}-replacement`}
                    mono
                    value={draft.replacement}
                    onChange={(e) => {
                      setSelectedPresetId(null);
                      setLocalError(null);
                      setDraft((prev) => ({ ...prev, replacement: e.target.value }));
                    }}
                    placeholder="https://example.com/${1}"
                    spellCheck={false}
                    required
                  />
                </Field>
              </div>
            </div>

            {/* Live URL Simulator */}
            <div className="sv-redir-sim">
              <div className="sv-redir-sim-head">
                <span className="sv-drawer-block-label">Test against URL</span>
                <span
                  className={`sv-redir-sim-badge ${
                    testResult.status === "match"
                      ? "is-match"
                      : testResult.status === "error"
                        ? "is-error"
                        : ""
                  }`}
                >
                  {testResult.status === "match"
                    ? `Match · ${draft.permanent ? "301" : "302"}`
                    : testResult.status === "error"
                      ? "Invalid regex"
                      : "No match"}
                </span>
              </div>
              <TextInput
                size="sm"
                mono
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="Paste a sample URL to test..."
                aria-label="Sample URL to test redirect"
                spellCheck={false}
              />
              <div
                className={`sv-redir-sim-out ${
                  testResult.status === "match"
                    ? "is-match"
                    : testResult.status === "error"
                      ? "is-error"
                      : ""
                }`}
              >
                {testResult.status === "match"
                  ? `→ ${testResult.result}`
                  : testResult.status === "error"
                    ? testResult.error
                    : "Enter a URL that matches the pattern above to preview the redirect target."}
              </div>
            </div>

            {localError ? (
              <div className="error-notice" role="alert" style={{ margin: 0 }}>
                {localError}
              </div>
            ) : null}
          </div>
        </div>

        <div className="sv-drawer-foot">
          <label className="sv-drawer-foot-left">
            <Switch
              checked={draft.enabled}
              aria-label="Rule enabled"
              onChange={(event) => setDraft((prev) => ({ ...prev, enabled: event.target.checked }))}
            />
            <span>{draft.enabled ? "Rule active" : "Rule disabled"}</span>
          </label>
          <div className="sv-drawer-foot-actions">
            <button type="button" className="button" onClick={() => void closeSmoothly()}>
              Cancel
            </button>
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy ? "Saving..." : mode === "create" ? "Create" : "Save"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

const RESERVED_PUBLISHED_PORTS = new Set([2375, 2376, 2377, 4180, 4789, 7946, 18080]);

const PORT_PRESETS: readonly { label: string; publishedPort: number; targetPort: number; protocol: "tcp" | "udp" }[] = [
  { label: "MQTT · 1883/tcp", publishedPort: 1883, targetPort: 1883, protocol: "tcp" },
  { label: "gRPC · 50051/tcp", publishedPort: 50051, targetPort: 50051, protocol: "tcp" },
  { label: "SMTP · 2525/tcp", publishedPort: 2525, targetPort: 2525, protocol: "tcp" },
  { label: "UDP · 7777/udp", publishedPort: 7777, targetPort: 7777, protocol: "udp" },
];

function PortDrawer({
  open,
  mode,
  initialPort,
  existingPorts,
  editIndex,
  service,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: "create" | "edit";
  initialPort: ServicePortConfig;
  existingPorts: ServicePortConfig[];
  editIndex?: number;
  service: Service;
  busy: boolean;
  onClose: () => void;
  onSubmit: (port: ServicePortConfig) => void;
}) {
  const id = useId();
  const [protocol, setProtocol] = useState<"tcp" | "udp">(initialPort.protocol ?? "tcp");
  const [publishedText, setPublishedText] = useState(
    initialPort.publishedPort ? String(initialPort.publishedPort) : "",
  );
  const [targetText, setTargetText] = useState(
    initialPort.targetPort ? String(initialPort.targetPort) : String(service.port || 80),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProtocol(initialPort.protocol ?? "tcp");
    setPublishedText(initialPort.publishedPort ? String(initialPort.publishedPort) : "");
    setTargetText(initialPort.targetPort ? String(initialPort.targetPort) : String(service.port || 80));
    setLocalError(null);
  }, [open, initialPort, service.port]);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeSmoothly = useTopLayerDrawer(dialogRef, open, onClose);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const publishedPort = Number(publishedText.trim());
    const targetPort = Number(targetText.trim());
    if (!Number.isInteger(publishedPort) || publishedPort < 1024 || publishedPort > 65535) {
      setLocalError("Published host port must be an integer between 1024 and 65535.");
      return;
    }
    if (RESERVED_PUBLISHED_PORTS.has(publishedPort)) {
      setLocalError(`Port ${publishedPort} is reserved for the Servus panel or Swarm control plane.`);
      return;
    }
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      setLocalError("Target container port must be an integer between 1 and 65535.");
      return;
    }
    const duplicate = existingPorts.some(
      (item, idx) =>
        idx !== editIndex &&
        item.publishedPort === publishedPort &&
        (item.protocol ?? "tcp") === protocol,
    );
    if (duplicate) {
      setLocalError(`Port ${publishedPort}/${protocol} is already configured on this service.`);
      return;
    }
    setLocalError(null);
    onSubmit({ publishedPort, targetPort, protocol });
  };

  if (!open) return null;

  const previewPub = publishedText.trim() || "8080";
  const previewTarget = targetText.trim() || String(service.port || 80);

  return (
    <dialog
      ref={dialogRef}
      className="sv-dom-drawer"
      aria-labelledby={`${id}-title`}
      {...({ closedby: "any" } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        void closeSmoothly();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) void closeSmoothly();
      }}
    >
      <div className="sv-drawer-head">
        <div>
          <h1 id={`${id}-title`}>{mode === "create" ? "Expose host port" : "Edit published port"}</h1>
          <p className="sv-drawer-sub">Map a direct host TCP or UDP port to a port inside {service.name}.</p>
        </div>
        <button
          type="button"
          className="sv-drawer-close"
          aria-label="Close port drawer"
          onClick={() => void closeSmoothly()}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </div>

      <form className="sv-drawer-form" onSubmit={handleSubmit}>
        <div className="sv-drawer-body">
          <div className="sv-drawer-panel-inner">
            <div className="sv-route-summary-bar" aria-label="Port mapping preview">
              <strong>host:{previewPub}</strong>
              <ArrowRight size={13} aria-hidden="true" />
              <span>
                {service.name}:{previewTarget} ({protocol.toUpperCase()})
              </span>
            </div>

            {mode === "create" ? (
              <div className="sv-port-presets" role="group" aria-label="Common port presets">
                {PORT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="sv-port-preset-chip"
                    onClick={() => {
                      setProtocol(preset.protocol);
                      setPublishedText(String(preset.publishedPort));
                      setTargetText(String(preset.targetPort));
                      setLocalError(null);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="sv-drawer-block">
              <div className="sv-drawer-block-head">
                <span className="sv-drawer-block-label">Port mapping</span>
                <SegmentedControl<"tcp" | "udp">
                  ariaLabel="Port protocol"
                  value={protocol}
                  options={[
                    { value: "tcp", label: "TCP" },
                    { value: "udp", label: "UDP" },
                  ]}
                  onChange={(next) => {
                    setProtocol(next);
                    setLocalError(null);
                  }}
                />
              </div>

              <div className="sv-port-two-col">
                <Field
                  label="Published (host)"
                  htmlFor={`${id}-published`}
                  required
                  description="Host port (1024-65535) exposed directly on this server."
                >
                  <TextInput
                    id={`${id}-published`}
                    name="publishedPort"
                    type="number"
                    inputMode="numeric"
                    mono
                    min={1024}
                    max={65535}
                    required
                    value={publishedText}
                    onChange={(e) => {
                      setPublishedText(e.target.value);
                      setLocalError(null);
                    }}
                    placeholder="8080"
                  />
                </Field>

                <Field
                  label="Target (container)"
                  htmlFor={`${id}-target`}
                  required
                  description="Port the application listens on inside the container."
                >
                  <div className="sv-dom-port-wrap">
                    <TextInput
                      id={`${id}-target`}
                      name="targetPort"
                      type="number"
                      inputMode="numeric"
                      mono
                      min={1}
                      max={65535}
                      required
                      value={targetText}
                      onChange={(e) => {
                        setTargetText(e.target.value);
                        setLocalError(null);
                      }}
                      placeholder={String(service.port || 80)}
                    />
                    <button
                      type="button"
                      className="sv-dom-port-magic"
                      title={`Use service port (${service.port || 80})`}
                      aria-label={`Use service port ${service.port || 80}`}
                      onClick={() => setTargetText(String(service.port || 80))}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                    </button>
                  </div>
                </Field>
              </div>
            </div>

            {localError ? (
              <div className="error-notice" role="alert" style={{ margin: 0 }}>
                {localError}
              </div>
            ) : null}
          </div>
        </div>

        <div className="sv-drawer-foot">
          <div className="sv-drawer-foot-actions">
            <button type="button" className="button" onClick={() => void closeSmoothly()}>
              Cancel
            </button>
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy ? "Saving..." : mode === "create" ? "Create" : "Save"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

export function DomainsRedirectsPanel({
  service,
  canWrite,
  admin = canWrite,
}: {
  service: Service;
  canWrite: boolean;
  admin?: boolean;
}) {
  const isDatabase = Boolean(service.kind && service.kind !== "app");
  const [domains, setDomains] = useState<DomainRow[]>(() =>
    (
      service.domains ?? (isDatabase ? [] : [{ hostname: service.hostname, port: service.port, primary: true }])
    ).map((domain) => ({ ...domain, rowId: randomUuid() })),
  );
  const [redirects, setRedirects] = useState<ServiceRedirectRule[]>(() => service.redirects ?? []);
  const [ports, setPorts] = useState<ServicePortConfig[]>(() => service.ports ?? []);
  const [openDiagnostics, setOpenDiagnostics] = useState<Record<string, boolean>>({});

  const serviceSyncKey = `${service.id}:${service.revision}`;
  const lastSyncRef = useRef(serviceSyncKey);
  useEffect(() => {
    if (lastSyncRef.current === serviceSyncKey) return;
    lastSyncRef.current = serviceSyncKey;
    setDomains(
      (
        service.domains ?? (isDatabase ? [] : [{ hostname: service.hostname, port: service.port, primary: true }])
      ).map((domain) => ({ ...domain, rowId: randomUuid() })),
    );
    setRedirects(service.redirects ?? []);
    setPorts(service.ports ?? []);
  }, [serviceSyncKey, service.domains, service.hostname, service.port, service.redirects, service.ports, isDatabase]);

  const [domainModal, setDomainModal] = useState<{
    open: boolean;
    mode: "create" | "edit";
    rowId?: string;
    initial: DomainConfig;
  }>({
    open: false,
    mode: "create",
    initial: { hostname: "", port: service.port, primary: false, https: false },
  });

  const [redirectModal, setRedirectModal] = useState<{
    open: boolean;
    mode: "create" | "edit";
    initial: ServiceRedirectRule;
  }>({
    open: false,
    mode: "create",
    initial: { id: randomUuid(), enabled: true, regex: "", replacement: "", permanent: true },
  });

  const [portModal, setPortModal] = useState<{
    open: boolean;
    mode: "create" | "edit";
    editIndex?: number;
    initial: ServicePortConfig;
  }>({
    open: false,
    mode: "create",
    initial: { publishedPort: 0, targetPort: service.port || 80, protocol: "tcp" },
  });

  const save = useServiceSave(service);
  const runtime = useQuery({
    queryKey: ["runtime"],
    queryFn: () =>
      api<{ online: boolean; httpsConfigured?: boolean; httpsAccess?: "direct" | "external" }>("/runtime"),
    refetchInterval: 15_000,
  });

  const persist = (nextDomains: DomainRow[], nextRedirects: ServiceRedirectRule[], onDone?: () => void) => {
    if (!canWrite || isDatabase) return;
    const cleanDomains = nextDomains.map(({ rowId: _rowId, ...domain }) => sanitizeDomainForSave(domain));
    if (cleanDomains.length > 0 && !cleanDomains.some((d) => d.primary)) {
      cleanDomains[0] = { ...cleanDomains[0]!, primary: true };
    }
    const primary = cleanDomains.find((d) => d.primary) ?? cleanDomains[0];

    setDomains(nextDomains);
    setRedirects(nextRedirects);
    save.mutate(
      {
        domains: cleanDomains,
        redirects: nextRedirects,
        ...(primary ? { hostname: primary.hostname, port: primary.port } : {}),
      },
      {
        onSuccess: () => {
          onDone?.();
        },
      },
    );
  };

  const primaryHost = (domains.find((d) => d.primary) ?? domains[0])?.hostname ?? service.hostname;

  const openCreateDomain = () => {
    save.reset();
    setDomainModal({
      open: true,
      mode: "create",
      initial: {
        hostname: "",
        port: service.port,
        primary: domains.length === 0,
        https: Boolean(runtime.data?.httpsConfigured),
        pathPrefix: "/",
      },
    });
  };

  const openEditDomain = (row: DomainRow) => {
    save.reset();
    const { rowId, ...domain } = row;
    setDomainModal({
      open: true,
      mode: "edit",
      rowId,
      initial: domain,
    });
  };

  const handleDomainModalSubmit = (submitted: DomainConfig) => {
    if (domainModal.mode === "create") {
      const next: DomainRow[] = [
        ...domains,
        {
          ...submitted,
          rowId: randomUuid(),
          primary: domains.length === 0 ? true : submitted.primary,
        },
      ];
      persist(next, redirects, () => setDomainModal((prev) => ({ ...prev, open: false })));
    } else {
      const next = domains.map((item) =>
        item.rowId === domainModal.rowId
          ? { ...submitted, rowId: item.rowId, primary: item.primary }
          : item,
      );
      persist(next, redirects, () => setDomainModal((prev) => ({ ...prev, open: false })));
    }
  };

  const setPrimaryDomain = (rowId: string) => {
    const next = domains.map((item) => ({ ...item, primary: item.rowId === rowId }));
    persist(next, redirects);
  };

  const removeDomain = (rowId: string) => {
    const next = domains.filter((item) => item.rowId !== rowId);
    if (next.length > 0 && !next.some((item) => item.primary)) {
      next[0] = { ...next[0]!, primary: true };
    }
    persist(next, redirects);
  };

  const openCreateRedirect = () => {
    save.reset();
    setRedirectModal({
      open: true,
      mode: "create",
      initial: {
        id: randomUuid().replace(/[^A-Za-z0-9_-]/g, ""),
        enabled: true,
        regex: "",
        replacement: "",
        permanent: true,
      },
    });
  };

  const openEditRedirect = (rule: ServiceRedirectRule) => {
    save.reset();
    setRedirectModal({
      open: true,
      mode: "edit",
      initial: { ...rule },
    });
  };

  const handleRedirectSubmit = (rule: ServiceRedirectRule) => {
    const next =
      redirectModal.mode === "create"
        ? [...redirects, rule]
        : redirects.map((item) => (item.id === rule.id ? rule : item));
    persist(domains, next, () => setRedirectModal((prev) => ({ ...prev, open: false })));
  };

  const toggleRedirectEnabled = (id: string, enabled: boolean) => {
    const next = redirects.map((item) => (item.id === id ? { ...item, enabled } : item));
    persist(domains, next);
  };

  const removeRedirect = (id: string) => {
    const next = redirects.filter((item) => item.id !== id);
    persist(domains, next);
  };

  const canEditPorts = admin && canWrite && !isDatabase && service.endpointMode !== "dnsrr";

  const persistPorts = (nextPorts: ServicePortConfig[], onDone?: () => void) => {
    if (!canEditPorts) return;
    setPorts(nextPorts);
    save.mutate(
      { ports: nextPorts },
      {
        onSuccess: () => {
          onDone?.();
        },
        onError: () => {
          setPorts(service.ports ?? []);
        },
      },
    );
  };

  const openCreatePort = () => {
    save.reset();
    setPortModal({
      open: true,
      mode: "create",
      initial: { publishedPort: 0, targetPort: service.port || 80, protocol: "tcp" },
    });
  };

  const openEditPort = (port: ServicePortConfig, index: number) => {
    save.reset();
    setPortModal({
      open: true,
      mode: "edit",
      editIndex: index,
      initial: { ...port, protocol: port.protocol ?? "tcp" },
    });
  };

  const handlePortSubmit = (submitted: ServicePortConfig) => {
    const next =
      portModal.mode === "create"
        ? [...ports, submitted]
        : ports.map((item, idx) => (idx === portModal.editIndex ? submitted : item));
    persistPorts(next, () => setPortModal((prev) => ({ ...prev, open: false })));
  };

  const removePort = (index: number) => {
    const next = ports.filter((_, idx) => idx !== index);
    persistPorts(next);
  };

  if (isDatabase) {
    return (
      <div className="sv-dom-page">
        <div className="info-notice">
          <Globe2 size={17} aria-hidden="true" />
          <span>Managed databases use private TCP connections and do not expose HTTP domains or redirects.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="sv-dom-page">
      {/* Section 1: Domains */}
      <section className="sv-dom-section" aria-label="Domains">
        <div className="sv-dom-section-head">
          <div className="sv-dom-section-title-wrap">
            <div className="sv-dom-section-title">
              <h2>Domains</h2>
              <span className="sv-dom-section-count">{domains.length}</span>
            </div>
            <p>Route public hostnames and paths to this service. Star one primary domain for quick open.</p>
          </div>
          <div className="sv-dom-head-right">
            {save.isPending ? (
              <span className="sv-dom-save-state" role="status">
                Saving...
              </span>
            ) : save.isSuccess ? (
              <span className="sv-dom-save-state is-saved" role="status">
                <Check size={13} aria-hidden="true" /> Saved · deploy to apply
              </span>
            ) : null}
            <button
              type="button"
              className="button button-small"
              disabled={!canWrite || save.isPending}
              onClick={openCreateDomain}
            >
              <Plus size={14} aria-hidden="true" />
              Add domain
            </button>
          </div>
        </div>

        <FeatureError error={save.error} />

        <div className="sv-route-list">
          {domains.map((row) => {
            const publicUrl = formatPublicUrl(row);
            const destUrl = formatDestinationUrl(row, service.name);
            const diagOpen = Boolean(openDiagnostics[row.rowId]);
            const badges: Array<{ label: string; tone?: "https" | "accent" | "warn" }> = [];
            if (row.https) badges.push({ label: row.wildcard ? "HTTPS · Wildcard" : "HTTPS", tone: "https" });
            if (row.redirectHttps) badges.push({ label: "Force HTTPS", tone: "https" });
            if (row.certResolver && row.certResolver !== "servus") badges.push({ label: `Resolver: ${row.certResolver}` });
            if (row.stripPrefix && row.pathPrefix) badges.push({ label: `Strip ${row.pathPrefix}` });
            if (row.basicAuth?.users.length) badges.push({ label: `Basic auth (${row.basicAuth.users.length})`, tone: "accent" });
            if (row.digestAuth?.users.length) badges.push({ label: `Digest auth (${row.digestAuth.users.length})`, tone: "accent" });
            if (row.ipAllowList?.length) badges.push({ label: `IP allow (${row.ipAllowList.length})`, tone: "accent" });
            if (row.rateLimit) badges.push({ label: `Rate ${row.rateLimit.average}/s` });
            if (row.compress) badges.push({ label: "Compress" });
            if (row.maxBodyMb !== undefined) badges.push({ label: `Max ${row.maxBodyMb} MB` });
            if (row.customHeaders && Object.keys(row.customHeaders).length) {
              badges.push({ label: `Headers (${Object.keys(row.customHeaders).length})` });
            }
            if (row.redirectTarget) {
              badges.push({ label: row.redirectPermanent === false ? "302 Redirect" : "301 Redirect", tone: "warn" });
            }

            return (
              <div key={row.rowId} className="sv-route-item">
                <div className="sv-route-row">
                  <span className={`sv-route-glyph ${row.https ? "is-https" : ""}`} aria-hidden="true">
                    {row.https ? <Lock size={14} /> : <Globe2 size={14} />}
                  </span>

                  <div className="sv-route-main">
                    <div className="sv-route-primary-line">
                      <a
                        href={publicUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="sv-route-host-link"
                        title={publicUrl}
                      >
                        {publicUrl}
                      </a>
                      {row.primary ? <span className="sv-dom-badge is-primary">Primary</span> : null}
                      {badges.map((badge) => (
                        <span
                          key={badge.label}
                          className={`sv-dom-badge ${badge.tone ? `is-${badge.tone}` : ""}`}
                        >
                          {badge.tone === "accent" ? <Shield size={10} aria-hidden="true" /> : null}
                          {badge.label}
                        </span>
                      ))}
                    </div>

                    <div className="sv-route-subline">
                      <span className="sv-route-target" title={destUrl}>
                        <CornerDownRight size={12} aria-hidden="true" />
                        {destUrl}
                      </span>
                    </div>
                  </div>

                  <div className="sv-dom-actions">
                    <button
                      type="button"
                      className="sv-dom-icon-btn is-star"
                      aria-pressed={Boolean(row.primary)}
                      aria-label={row.primary ? `${row.hostname} is primary` : `Set ${row.hostname} as primary`}
                      title={row.primary ? "Primary domain" : "Set as primary domain"}
                      disabled={!canWrite || save.isPending || Boolean(row.primary)}
                      onClick={() => setPrimaryDomain(row.rowId)}
                    >
                      <Star size={14} fill={row.primary ? "currentColor" : "none"} aria-hidden="true" />
                    </button>

                    <a
                      href={publicUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sv-dom-icon-btn"
                      aria-label={`Open ${publicUrl}`}
                      title={`Open ${publicUrl}`}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                    </a>

                    <button
                      type="button"
                      className="sv-dom-icon-btn"
                      aria-expanded={diagOpen}
                      aria-label={`Diagnostics for ${row.hostname}`}
                      title="DNS & TLS diagnostics"
                      onClick={() =>
                        setOpenDiagnostics((prev) => ({ ...prev, [row.rowId]: !prev[row.rowId] }))
                      }
                    >
                      <Activity size={14} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="sv-dom-icon-btn"
                      aria-label={`Edit domain ${row.hostname}`}
                      title="Edit domain"
                      disabled={!canWrite || save.isPending}
                      onClick={() => openEditDomain(row)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="sv-dom-icon-btn is-danger"
                      aria-label={`Remove domain ${row.hostname}`}
                      title="Remove domain"
                      disabled={!canWrite || save.isPending}
                      onClick={() => removeDomain(row.rowId)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {diagOpen ? (
                  <DomainDiagnosticsDrawer row={row} service={service} canWrite={canWrite} />
                ) : null}
              </div>
            );
          })}

          {domains.length === 0 ? (
            <div className="sv-route-empty">
              <Globe2 size={15} aria-hidden="true" />
              <span>No public HTTP domains configured yet.</span>
            </div>
          ) : null}
        </div>
      </section>

      {/* Section 2: Redirects */}
      <section className="sv-dom-section" aria-label="Redirects">
        <div className="sv-dom-section-head">
          <div className="sv-dom-section-title-wrap">
            <div className="sv-dom-section-title">
              <h2>Redirects</h2>
              <span className="sv-dom-section-count">{redirects.length}</span>
            </div>
            <p>Regex URL redirects applied across this service&apos;s domains (e.g. www to apex or path moves).</p>
          </div>
          <div className="sv-dom-head-right">
            <button
              type="button"
              className="button button-small"
              disabled={!canWrite || save.isPending}
              onClick={openCreateRedirect}
            >
              <Plus size={14} aria-hidden="true" />
              Add redirect
            </button>
          </div>
        </div>

        <div className="sv-route-list">
          {redirects.map((rule) => (
            <div key={rule.id} className={`sv-redir-item ${rule.enabled ? "" : "is-disabled"}`}>
              <span
                className={`sv-redir-code ${rule.permanent ? "is-permanent" : ""}`}
                title={rule.permanent ? "HTTP 301 Permanent" : "HTTP 302 Temporary"}
              >
                {rule.permanent ? "301" : "302"}
              </span>

              <div className="sv-redir-stack">
                <div className="sv-redir-expr" title={rule.regex}>
                  <span className="sv-redir-expr-tag">Match</span>
                  <span className="sv-redir-expr-val">{rule.regex}</span>
                </div>
                <div className="sv-redir-expr is-dest" title={rule.replacement}>
                  <span className="sv-redir-expr-tag">To</span>
                  <span className="sv-redir-expr-val">{rule.replacement}</span>
                </div>
              </div>

              <Switch
                checked={rule.enabled}
                disabled={!canWrite || save.isPending}
                aria-label={`Enable redirect ${rule.regex}`}
                onChange={(event) => toggleRedirectEnabled(rule.id, event.target.checked)}
              />

              <div className="sv-dom-actions">
                <button
                  type="button"
                  className="sv-dom-icon-btn"
                  aria-label={`Edit redirect ${rule.regex}`}
                  title="Edit redirect"
                  disabled={!canWrite || save.isPending}
                  onClick={() => openEditRedirect(rule)}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="sv-dom-icon-btn is-danger"
                  aria-label={`Remove redirect ${rule.regex}`}
                  title="Remove redirect"
                  disabled={!canWrite || save.isPending}
                  onClick={() => removeRedirect(rule.id)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}

          {redirects.length === 0 ? (
            <div className="sv-route-empty">
              <ArrowRight size={15} aria-hidden="true" />
              <span>No redirect rules yet. Add a rule for canonical hostnames or path migrations.</span>
            </div>
          ) : null}
        </div>
      </section>

      {/* Section 3: Published TCP/UDP Ports */}
      <section className="sv-dom-section" aria-label="Ports">
        <div className="sv-dom-section-head">
          <div className="sv-dom-section-title-wrap">
            <div className="sv-dom-section-title">
              <h2>Ports</h2>
              <span className="sv-dom-section-count">{ports.length}</span>
            </div>
            <p>
              Expose raw TCP/UDP ports directly on the host for non-web apps. For HTTP/HTTPS web traffic, use Domains above.
            </p>
          </div>
          <div className="sv-dom-head-right">
            <button
              type="button"
              className="button button-small"
              disabled={!canEditPorts || save.isPending || ports.length >= 10}
              onClick={openCreatePort}
            >
              <Plus size={14} aria-hidden="true" />
              Add port
            </button>
          </div>
        </div>

        {service.endpointMode === "dnsrr" ? (
          <p className="sv-dom-diag-note">
            Direct host ports are unavailable while endpoint mode is set to DNSRR.
          </p>
        ) : !admin && canWrite ? (
          <p className="feature-helper" style={{ margin: 0 }}>
            Administrator role is required to publish host TCP/UDP ports.
          </p>
        ) : null}

        <div className="sv-route-list">
          {ports.map((port, idx) => {
            const proto = (port.protocol ?? "tcp").toLowerCase();
            return (
              <div key={`${port.publishedPort}-${port.targetPort}-${proto}-${idx}`} className="sv-port-item">
                <span className={`sv-port-proto ${proto === "udp" ? "is-udp" : ""}`}>
                  {proto.toUpperCase()}
                </span>

                <div className="sv-port-main">
                  <div className="sv-port-mapping">
                    <span>Host <strong>:{port.publishedPort}</strong></span>
                    <span className="sv-port-mapping-arrow" aria-hidden="true">→</span>
                    <span>Container <strong>:{port.targetPort}</strong></span>
                  </div>
                  <span className="sv-port-sub">
                    Direct {proto.toUpperCase()} port forwarding to {service.name}:{port.targetPort}
                  </span>
                </div>

                <div className="sv-dom-actions">
                  <button
                    type="button"
                    className="sv-dom-icon-btn"
                    aria-label={`Edit port ${port.publishedPort}/${proto}`}
                    title="Edit port"
                    disabled={!canEditPorts || save.isPending}
                    onClick={() => openEditPort(port, idx)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sv-dom-icon-btn is-danger"
                    aria-label={`Remove port ${port.publishedPort}/${proto}`}
                    title="Remove port"
                    disabled={!canEditPorts || save.isPending}
                    onClick={() => removePort(idx)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}

          {ports.length === 0 ? (
            <div className="sv-route-empty">
              <Network size={15} aria-hidden="true" />
              <span>No published host ports yet. Add a TCP or UDP port to expose non-web protocols.</span>
            </div>
          ) : null}
        </div>
      </section>

      {!canWrite ? (
        <p className="feature-helper">Project write access is required to edit domains, redirects, or run diagnostics.</p>
      ) : null}

      <DomainDrawer
        open={domainModal.open}
        mode={domainModal.mode}
        initialDomain={domainModal.initial}
        service={service}
        httpsConfigured={Boolean(runtime.data?.httpsConfigured)}
        httpsAccess={runtime.data?.httpsAccess}
        busy={save.isPending}
        onClose={() => setDomainModal((prev) => ({ ...prev, open: false }))}
        onSubmit={handleDomainModalSubmit}
      />

      <RedirectDrawer
        open={redirectModal.open}
        mode={redirectModal.mode}
        initialRule={redirectModal.initial}
        primaryHost={primaryHost}
        busy={save.isPending}
        onClose={() => setRedirectModal((prev) => ({ ...prev, open: false }))}
        onSubmit={handleRedirectSubmit}
      />

      <PortDrawer
        open={portModal.open}
        mode={portModal.mode}
        initialPort={portModal.initial}
        existingPorts={ports}
        editIndex={portModal.editIndex}
        service={service}
        busy={save.isPending}
        onClose={() => setPortModal((prev) => ({ ...prev, open: false }))}
        onSubmit={handlePortSubmit}
      />
    </div>
  );
}
