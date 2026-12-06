import { useCallback, useEffect, useRef, useState } from "react";

function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText =
    "position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none;";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

/** Copy text with Async Clipboard API and an off-screen textarea fallback for plain HTTP contexts. */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

/** Manage transient copy confirmation state and screen-reader announcements without disabling buttons. */
export function useCopyFeedback() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const timerRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef("");

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const announce = useCallback((baseMessage: string) => {
    let next = baseMessage;
    if (next === lastAnnouncementRef.current) {
      next += "\u00A0";
    }
    lastAnnouncementRef.current = next;
    setAnnouncement("");
    window.requestAnimationFrame(() => {
      setAnnouncement(next);
    });
  }, []);

  const scheduleClear = useCallback((key: string) => {
    timerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
      setFailedKey((current) => (current === key ? null : current));
      setAnnouncement("");
      timerRef.current = null;
    }, 2000);
  }, []);

  const copyValue = useCallback(
    async (key: string, value: string, label: string): Promise<boolean> => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const ok = await writeClipboardText(value);
      if (ok) {
        setFailedKey(null);
        setCopiedKey(key);
        announce(`${label} copied`);
      } else {
        setCopiedKey(null);
        setFailedKey(key);
        announce(`Copy failed for ${label}`);
      }
      scheduleClear(key);
      return ok;
    },
    [announce, scheduleClear],
  );

  const reportFailure = useCallback(
    (key: string, label: string) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setCopiedKey(null);
      setFailedKey(key);
      announce(`Copy failed for ${label}`);
      scheduleClear(key);
    },
    [announce, scheduleClear],
  );

  return { copiedKey, failedKey, announcement, copyValue, reportFailure };
}
