import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, LoaderCircle, Rocket, RotateCcw, X } from "lucide-react";
import type { Service, ServicePatch } from "../shared/types.js";
import { api, errorMessage } from "./api.js";

const dirtyFormTokens = new Set<symbol>();
const dirtyFormListeners = new Set<() => void>();
let beforeUnloadAttached = false;

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (dirtyFormTokens.size === 0) return;
  event.preventDefault();
  event.returnValue = "";
}

function syncBeforeUnloadListener() {
  if (typeof window === "undefined") return;
  if (dirtyFormTokens.size > 0 && !beforeUnloadAttached) {
    window.addEventListener("beforeunload", handleBeforeUnload);
    beforeUnloadAttached = true;
  } else if (dirtyFormTokens.size === 0 && beforeUnloadAttached) {
    window.removeEventListener("beforeunload", handleBeforeUnload);
    beforeUnloadAttached = false;
  }
}

function notifyDirtyListeners() {
  for (const listener of dirtyFormListeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

function setDirtyFormRegistration(token: symbol, dirty: boolean) {
  const had = dirtyFormTokens.has(token);
  if (dirty && !had) {
    dirtyFormTokens.add(token);
    syncBeforeUnloadListener();
    notifyDirtyListeners();
  } else if (!dirty && had) {
    dirtyFormTokens.delete(token);
    syncBeforeUnloadListener();
    notifyDirtyListeners();
  }
}

export function hasDirtyForms(): boolean {
  return dirtyFormTokens.size > 0;
}

export function subscribeDirtyForms(listener: () => void): () => void {
  dirtyFormListeners.add(listener);
  return () => {
    dirtyFormListeners.delete(listener);
  };
}

export function useDirtyFormGuard(dirty: boolean): void {
  const tokenRef = useRef<symbol | null>(null);
  if (!tokenRef.current) {
    tokenRef.current = Symbol("dirty-form");
  }
  useEffect(() => {
    const token = tokenRef.current!;
    setDirtyFormRegistration(token, dirty);
    return () => {
      setDirtyFormRegistration(token, false);
    };
  }, [dirty]);
}

export function FeatureError({ error }: { error: unknown }) {
  return error ? (
    <div className="error-notice" role="alert">
      <CircleAlert size={17} />
      <span>{errorMessage(error)}</span>
    </div>
  ) : null;
}

export function FeatureLoading({ label }: { label: string }) {
  return (
    <span className="loading-inline" role="status">
      <LoaderCircle size={16} className="spin" />
      {label}
    </span>
  );
}

export function FeatureModal({
  title,
  description,
  children,
  onClose,
  dismissible = true,
  initialFocus,
}: {
  title: string;
  description: string;
  children: ReactNode;
  onClose: () => void;
  dismissible?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    initialFocus?.current?.focus();
    return () => dialog?.close();
  }, [initialFocus]);
  const isOutsideDialog = (event: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
  };
  const supportsClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      {...({ closedby: dismissible ? "any" : "none" } as Record<string, string>)}
      onCancel={(event) => {
        if (!dismissible) event.preventDefault();
      }}
      onClose={(event) => { if (!event.currentTarget.open) onClose(); }}
      onPointerDown={(event) => {
        if (!dismissible || supportsClosedBy) return;
        pressedOutsideRef.current = isOutsideDialog(event, event.currentTarget);
      }}
      onPointerUp={(event) => {
        if (!dismissible || supportsClosedBy) return;
        if (pressedOutsideRef.current && isOutsideDialog(event, event.currentTarget)) {
          event.currentTarget.close();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <div className="modal-heading">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          <p id={`${id}-description`}>{description}</p>
        </div>
        <button
          className="icon-button"
          type="button"
          onClick={() => ref.current?.close()}
          disabled={!dismissible}
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function splitShellArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        if (i + 1 >= input.length) {
          throw new Error("Trailing escape backslash in double-quoted argument.");
        }
        const next = input[i + 1]!;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
        } else if (next === "n") {
          current += "\n";
          i += 1;
        } else if (next === "t") {
          current += "\t";
          i += 1;
        } else {
          current += "\\" + next;
          i += 1;
        }
      } else if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    hasToken = true;
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "\\") {
      if (i + 1 >= input.length) {
        throw new Error("Trailing escape backslash in arguments.");
      }
      current += input[i + 1]!;
      i += 1;
    } else {
      current += ch;
    }
  }

  if (inSingle || inDouble) {
    throw new Error("Close the unclosed quote in command arguments.");
  }
  if (hasToken) {
    args.push(current);
  }
  return args;
}

export function formatShellArgs(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return "";
  return args
    .map((arg) => {
      if (arg === "") return '""';
      if (/[\s"'\\$`\n\t]/.test(arg)) {
        const escaped = arg
          .replace(/\\/g, "\\\\")
          .replace(/"/g, '\\"')
          .replace(/\$/g, "\\$")
          .replace(/`/g, "\\`")
          .replace(/\n/g, "\\n")
          .replace(/\t/g, "\\t");
        return `"${escaped}"`;
      }
      return arg;
    })
    .join(" ");
}

export function useServiceSave(
  service: Service,
  expectedRevision?: number,
  dirty = false,
) {
  const client = useQueryClient();
  const [baseRevision, setBaseRevision] = useState(service.revision);
  const serviceIdRef = useRef(service.id);

  useEffect(() => {
    if (serviceIdRef.current !== service.id) {
      serviceIdRef.current = service.id;
      setBaseRevision(service.revision);
      return;
    }
    if (!dirty) {
      setBaseRevision(service.revision);
    }
  }, [service.id, service.revision, dirty]);

  return useMutation({
    mutationFn: (patch: Omit<ServicePatch, "expectedRevision">) =>
      api<Service>(`/services/${service.id}`, {
        method: "PATCH",
        body: { ...patch, expectedRevision: expectedRevision ?? baseRevision },
      }),
    onSuccess: (value) => {
      setBaseRevision(value.revision);
      client.setQueryData(["service", service.id], value);
      void client.invalidateQueries({
        queryKey: ["services", service.projectId],
      });
      void client.invalidateQueries({ queryKey: ["projects"] });
      void client.invalidateQueries({
        queryKey: ["configuration-changes", service.id],
      });
    },
  });
}

export function SaveFooter({
  pending,
  saved,
  disabled = false,
  dirty = false,
  onDiscard,
  onDeploy,
  deployPending = false,
}: {
  pending: boolean;
  saved: boolean;
  disabled?: boolean;
  dirty?: boolean;
  onDiscard?: () => void;
  onDeploy?: () => void;
  deployPending?: boolean;
}) {
  return (
    <div className="configuration-footer">
      <span
        className={`sv-save-footer-status${dirty ? " is-dirty" : saved ? " is-saved" : ""}`}
        role="status"
      >
        {saved && !dirty
          ? "Configuration saved. Deploy to apply this revision."
          : dirty
            ? "You have unsaved changes. Save before deploying."
            : "Saving does not change the running deployment."}
      </span>
      <div className="sv-save-footer-actions">
        {dirty && onDiscard ? (
          <button
            className="button"
            type="button"
            disabled={pending || deployPending}
            onClick={onDiscard}
          >
            <RotateCcw size={15} aria-hidden="true" />
            Discard changes
          </button>
        ) : null}
        <button
          className="button button-primary"
          type="submit"
          disabled={pending || disabled || deployPending}
        >
          {pending ? (
            <FeatureLoading label="Saving" />
          ) : (
            <>
              <Check size={16} aria-hidden="true" />
              Save configuration
            </>
          )}
        </button>
        {saved && !dirty && onDeploy ? (
          <button
            className="button"
            type="button"
            disabled={pending || deployPending}
            onClick={onDeploy}
          >
            {deployPending ? (
              <FeatureLoading label="Deploying" />
            ) : (
              <>
                <Rocket size={15} aria-hidden="true" />
                Deploy now
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}
