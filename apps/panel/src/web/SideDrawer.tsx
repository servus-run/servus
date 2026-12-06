import { useCallback, useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import "./SideDrawer.css";

let cachedDisplayTransition: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (typeof window === "undefined" || !window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  return typeof window !== "undefined" && Boolean(window.CSS?.supports?.("overlay", "auto")) && canTransitionDisplay();
}

export interface UseTopLayerDrawerOptions {
  dialogRef: RefObject<HTMLDialogElement | null>;
  open: boolean;
  onClose: () => void;
  dismissible?: boolean;
}

/**
 * Shared top-layer <dialog> lifecycle hook with smooth exit animation,
 * Escape / light-dismiss handling, Safari pointerdown/pointerup fallback,
 * and returnValue clearing.
 */
export function useTopLayerDrawer({
  dialogRef,
  open,
  onClose,
  dismissible = true,
}: UseTopLayerDrawerOptions) {
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const closingRef = useRef(false);
  onCloseRef.current = onClose;
  dismissibleRef.current = dismissible;

  const requestClose = useCallback(async () => {
    if (!dismissibleRef.current || closingRef.current) return;
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) {
      onCloseRef.current();
      return;
    }
    if (!supportsTopLayerExit()) {
      closingRef.current = true;
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations ? dialog.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((resolve) => window.setTimeout(resolve, 400)),
        ]);
      }
      dialog.removeAttribute("data-closing");
      closingRef.current = false;
    }
    if (dialog.open) dialog.close();
  }, [dialogRef]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      dialog.removeAttribute("data-closing");
      dialog.returnValue = "";
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      if (dialog.hasAttribute("data-closing")) return;
      void requestClose();
    }
  }, [dialogRef, open, requestClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      dialog.removeAttribute("data-closing");
      closingRef.current = false;
      onCloseRef.current();
    };

    const handleCancel = (event: Event) => {
      if (!dismissibleRef.current) {
        event.preventDefault();
        return;
      }
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        void requestClose();
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener("close", handleClose);
        dialog.removeEventListener("cancel", handleCancel);
      };
    }

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = dismissibleRef.current && isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && dismissibleRef.current && isOutside(event) && dialog.open) {
        void requestClose();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, [dialogRef, requestClose]);

  const onCancel = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    void requestClose();
  };

  const onBackdropClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) void requestClose();
  };

  return { requestClose, onCancel, onBackdropClick };
}

export interface SideDrawerProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  size?: "sm" | "md" | "lg";
  dismissible?: boolean;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

/**
 * Right-docked native top-layer <dialog> slide-over drawer.
 */
export function SideDrawer({
  title,
  description,
  icon,
  size = "md",
  dismissible = true,
  onClose,
  className,
  children,
}: SideDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const { requestClose } = useTopLayerDrawer({
    dialogRef,
    open: true,
    onClose,
    dismissible,
  });

  return (
    <dialog
      ref={dialogRef}
      className={`sv-side-drawer sv-side-drawer--${size}${className ? ` ${className}` : ""}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      {...({ closedby: dismissible ? "any" : "none" } as Record<string, string>)}
    >
      <header className="sv-side-drawer-head">
        <div className="sv-side-drawer-title-group">
          {icon ? (
            <span className="sv-side-drawer-icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <div className="sv-side-drawer-heading-copy">
            <h1 id={titleId}>{title}</h1>
            {description ? (
              <p id={descId} className="sv-side-drawer-sub">
                {description}
              </p>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          className="sv-side-drawer-close"
          aria-label="Close dialog"
          disabled={!dismissible}
          onClick={() => void requestClose()}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
