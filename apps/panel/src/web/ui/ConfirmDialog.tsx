import { useEffect, useId, useRef, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Shared top-layer confirmation <dialog> for destructive and high-impact actions.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  variant = "danger",
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onCloseRef.current();
    };
    const handleCancel = (event: Event) => {
      if (busyRef.current) {
        event.preventDefault();
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    let pointerStartedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const handlePointerDown = (event: PointerEvent) => {
      pointerStartedOutside = !busyRef.current && isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pointerStartedOutside && !busyRef.current && isOutside(event) && dialog.open) {
        if (typeof dialog.close === "function") dialog.close();
        else onCloseRef.current();
      }
      pointerStartedOutside = false;
    };

    const needsLightDismissPolyfill =
      typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype);
    if (needsLightDismissPolyfill) {
      dialog.addEventListener("pointerdown", handlePointerDown);
      dialog.addEventListener("pointerup", handlePointerUp);
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      if (needsLightDismissPolyfill) {
        dialog.removeEventListener("pointerdown", handlePointerDown);
        dialog.removeEventListener("pointerup", handlePointerUp);
      }
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      dialog.returnValue = "";
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
    } else if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
  }, [open]);

  const requestClose = () => {
    if (busy) return;
    const dialog = dialogRef.current;
    if (dialog?.open && typeof dialog.close === "function") {
      dialog.close();
    } else {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sv-ui-confirm-dialog"
      data-variant={variant}
      aria-labelledby={titleId}
      aria-describedby={descId}
      {...({ closedby: busy ? "none" : "any" } as Record<string, string>)}
    >
      {open ? (
        <div className="sv-ui-confirm-card">
          <div className="sv-ui-confirm-head">
            <span className="sv-ui-confirm-icon" aria-hidden="true">
              <AlertTriangle size={18} />
            </span>
            <div className="sv-ui-confirm-copy">
              <h2 id={titleId}>{title}</h2>
              <div id={descId} className="sv-ui-confirm-desc">
                {description}
              </div>
            </div>
            <button
              type="button"
              className="sv-ui-confirm-close"
              aria-label="Close confirmation dialog"
              disabled={busy}
              onClick={requestClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="sv-ui-confirm-actions">
            <button type="button" className="button" disabled={busy} onClick={requestClose}>
              {cancelLabel}
            </button>
            <button
              type="button"
              className={variant === "danger" ? "button button-danger" : "button button-primary"}
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? "Working..." : confirmLabel}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
