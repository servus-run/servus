import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import "./SideDrawer.css";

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
 * Uses showModal(), closedby light dismiss with pointerdown/pointerup fallback
 * for Safari, and CSS overscroll-behavior containment on :modal and ::backdrop.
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
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  onCloseRef.current = onClose;
  dismissibleRef.current = dismissible;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!dialog.open) {
      dialog.showModal();
    }

    const handleClose = () => {
      dialog.returnValue = "";
      onCloseRef.current();
    };

    const handleCancel = (event: Event) => {
      if (!dismissibleRef.current) {
        event.preventDefault();
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    // Fallback light dismiss for browsers without <dialog closedby> (Safari).
    // Uses pointerdown + pointerup outside getBoundingClientRect() so text-selection
    // drags or clicks on dialog padding never close the drawer accidentally.
    if (!("closedBy" in HTMLDialogElement.prototype)) {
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
          dialog.close();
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
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
    };
  }, []);

  const requestClose = () => {
    if (!dismissibleRef.current) return;
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      onCloseRef.current();
    }
  };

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
          onClick={requestClose}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
