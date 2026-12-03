import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export function applySavedOrder<T extends { id: string }>(items: readonly T[], savedOrder?: readonly string[]): T[] {
  if (!savedOrder || savedOrder.length === 0) return [...items];
  const rank = new Map<string, number>();
  savedOrder.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index);
  });
  return items
    .map((item, originalIndex) => ({
      item,
      rank: rank.get(item.id) ?? Number.MAX_SAFE_INTEGER,
      originalIndex,
    }))
    .sort((a, b) => a.rank - b.rank || a.originalIndex - b.originalIndex)
    .map((entry) => entry.item);
}

export interface ReorderableListOptions<T extends { id: string }> {
  items: readonly T[];
  enabled: boolean;
  labelOf: (item: T) => string;
  onCommit: (orderedIds: string[]) => void;
}

interface PendingPointerDrag {
  id: string;
  label: string;
  index: number;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  lastClientY: number;
  startScrollTop: number;
  el: HTMLElement;
  container: HTMLElement | null;
  started: boolean;
  longPressTimer: ReturnType<typeof setTimeout> | null;
}

const MOUSE_DRAG_THRESHOLD_PX = 5;
const TOUCH_CANCEL_THRESHOLD_PX = 8;
const TOUCH_LONG_PRESS_MS = 320;
const MAX_AUTOSCROLL_PX_PER_SEC = 560;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useReorderableList<T extends { id: string }>({
  items,
  enabled,
  labelOf,
  onCommit,
}: ReorderableListOptions<T>) {
  const [optimistic, setOptimistic] = useState<{ baseKey: string; ids: string[] } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; position: "before" | "after" } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const listRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const snapshotIdsRef = useRef<string[]>([]);
  const targetIndexRef = useRef<number | null>(null);
  const pendingRef = useRef<PendingPointerDrag | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optimisticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const pendingFocusIdRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  const propOrderKey = items.map((item) => item.id).join("|");
  const activeOptimisticIds = optimistic && optimistic.baseKey === propOrderKey ? optimistic.ids : null;

  const itemsById = new Map(items.map((item) => [item.id, item]));
  const currentIds = activeOptimisticIds
    ? [
        ...activeOptimisticIds.filter((id) => itemsById.has(id)),
        ...items.map((item) => item.id).filter((id) => !activeOptimisticIds.includes(id)),
      ]
    : items.map((item) => item.id);

  const orderedItems = currentIds
    .map((id) => itemsById.get(id))
    .filter((item): item is T => item !== undefined);

  const renderedOrderKey = orderedItems.map((item) => item.id).join("|");
  const orderedIdsRef = useRef<string[]>(currentIds);
  orderedIdsRef.current = currentIds;
  const propOrderKeyRef = useRef(propOrderKey);
  propOrderKeyRef.current = propOrderKey;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const announce = useCallback((message: string, delayMs = 0) => {
    if (announceTimerRef.current) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    setAnnouncement("");
    announceTimerRef.current = setTimeout(() => {
      announceTimerRef.current = null;
      setAnnouncement(message);
    }, delayMs);
  }, []);

  const captureFlipRects = useCallback(() => {
    if (prefersReducedMotion()) {
      flipRectsRef.current = null;
      return;
    }
    const map = new Map<string, DOMRect>();
    for (const [id, el] of itemRefs.current) {
      map.set(id, el.getBoundingClientRect());
    }
    flipRectsRef.current = map;
  }, []);

  const commitOptimisticOrder = useCallback((nextIds: string[]) => {
    if (optimisticTimerRef.current) {
      clearTimeout(optimisticTimerRef.current);
      optimisticTimerRef.current = null;
    }
    setOptimistic({ baseKey: propOrderKeyRef.current, ids: nextIds });
    optimisticTimerRef.current = setTimeout(() => {
      optimisticTimerRef.current = null;
      setOptimistic(null);
    }, 1500);
    onCommitRef.current(nextIds);
  }, []);

  const animateElementFromRect = useCallback((el: HTMLElement, fromRect: DOMRect) => {
    if (prefersReducedMotion()) return;
    el.getAnimations().forEach((animation) => animation.finish());
    const toRect = el.getBoundingClientRect();
    const dx = fromRect.left - toRect.left;
    const dy = fromRect.top - toRect.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      el.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
        { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    }
  }, []);

  useEffect(() => {
    if (optimistic && optimistic.baseKey !== propOrderKey) {
      if (optimisticTimerRef.current) {
        clearTimeout(optimisticTimerRef.current);
        optimisticTimerRef.current = null;
      }
      setOptimistic(null);
    }
  }, [optimistic, propOrderKey]);

  useLayoutEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (focusId) {
      pendingFocusIdRef.current = null;
      const itemEl = itemRefs.current.get(focusId);
      if (itemEl) {
        itemEl.scrollIntoView({ block: "nearest", inline: "nearest" });
        const focusTarget = itemEl.querySelector<HTMLElement>("a, button") ?? itemEl;
        focusTarget.focus({ preventScroll: true });
      }
    }

    const prevRects = flipRectsRef.current;
    if (!prevRects) return;
    flipRectsRef.current = null;
    if (prefersReducedMotion()) return;

    for (const [id, prevRect] of prevRects) {
      const el = itemRefs.current.get(id);
      if (!el) continue;
      el.getAnimations().forEach((animation) => animation.finish());
      const nextRect = el.getBoundingClientRect();
      const dx = prevRect.left - nextRect.left;
      const dy = prevRect.top - nextRect.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        el.animate(
          [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
          { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      }
    }
  }, [renderedOrderKey]);

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const updateDragPosition = useCallback((pending: PendingPointerDrag, clientY: number) => {
    pending.lastClientY = clientY;
    const container = pending.container;
    const scrollDelta = (container?.scrollTop ?? 0) - pending.startScrollTop;
    const dy = clientY - pending.startY + scrollDelta;
    pending.el.style.translate = `0px ${dy}px`;

    const ids = snapshotIdsRef.current;
    const fromIdx = ids.indexOf(pending.id);
    if (fromIdx < 0) return;

    const containerRect = container?.getBoundingClientRect();
    const clampedClientY = containerRect
      ? Math.min(Math.max(clientY, containerRect.top), containerRect.bottom)
      : clientY;
    const useOffsetCoords = Boolean(container && containerRect && pending.el.offsetParent === container);
    const pointerAxisY =
      useOffsetCoords && container && containerRect
        ? clampedClientY - containerRect.top - container.clientTop + container.scrollTop
        : clampedClientY;

    let rawInsertIdx = fromIdx;
    let sawCandidate = false;
    for (let idx = 0; idx < ids.length; idx += 1) {
      const candidateId = ids[idx]!;
      if (candidateId === pending.id) continue;
      const el = itemRefs.current.get(candidateId);
      if (!el) continue;
      sawCandidate = true;
      const midY = useOffsetCoords
        ? el.offsetTop + el.offsetHeight / 2
        : (() => {
            const rect = el.getBoundingClientRect();
            return rect.top + rect.height / 2;
          })();
      if (pointerAxisY < midY) {
        rawInsertIdx = idx;
        break;
      }
      rawInsertIdx = idx + 1;
    }

    if (!sawCandidate) {
      targetIndexRef.current = fromIdx;
      setDropHint(null);
      return;
    }

    const finalIdx = rawInsertIdx > fromIdx ? rawInsertIdx - 1 : rawInsertIdx;
    targetIndexRef.current = finalIdx;

    if (finalIdx === fromIdx) {
      setDropHint(null);
    } else if (finalIdx < fromIdx) {
      const targetId = ids[finalIdx];
      setDropHint(targetId ? { id: targetId, position: "before" } : null);
    } else {
      const targetId = ids[finalIdx];
      setDropHint(targetId ? { id: targetId, position: "after" } : null);
    }
  }, []);

  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const finishPointerDrag = useCallback(
    (mode: "commit" | "cancel" | "idle") => {
      const pending = pendingRef.current;
      if (!pending) return;

      if (pending.longPressTimer) {
        clearTimeout(pending.longPressTimer);
        pending.longPressTimer = null;
      }
      stopAutoScroll();
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      pendingRef.current = null;

      if (!pending.started) {
        return;
      }

      if (pending.el.hasPointerCapture(pending.pointerId)) {
        try {
          pending.el.releasePointerCapture(pending.pointerId);
        } catch {
          /* ignore */
        }
      }
      document.documentElement.classList.remove("sv-dragging");

      const releasedRect = pending.el.getBoundingClientRect();
      const ids = snapshotIdsRef.current;
      const fromIdx = ids.indexOf(pending.id);
      const finalIdx = targetIndexRef.current ?? fromIdx;

      targetIndexRef.current = null;
      setDraggingId(null);
      setDropHint(null);

      // Suppress the synthetic click that browsers fire right after pointerup
      suppressClickRef.current = true;
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, 60);

      if (mode === "commit" && fromIdx >= 0 && finalIdx >= 0 && finalIdx !== fromIdx) {
        captureFlipRects();
        pending.el.style.translate = "";
        const nextIds = [...ids];
        const [moved] = nextIds.splice(fromIdx, 1);
        nextIds.splice(finalIdx, 0, moved!);
        commitOptimisticOrder(nextIds);
        announce(`Dropped ${pending.label} at position ${finalIdx + 1} of ${nextIds.length}.`);
        return;
      }

      pending.el.style.translate = "";
      if (mode === "cancel") {
        pending.el.scrollIntoView({ block: "nearest", inline: "nearest" });
        animateElementFromRect(pending.el, releasedRect);
        announce("Reorder cancelled.");
      } else {
        animateElementFromRect(pending.el, releasedRect);
      }
    },
    [stopAutoScroll, captureFlipRects, commitOptimisticOrder, announce, animateElementFromRect],
  );

  const startAutoScrollLoop = useCallback(
    (pending: PendingPointerDrag) => {
      const container = pending.container;
      if (!container) return;
      lastFrameTimeRef.current = performance.now();

      const step = (now: number) => {
        const active = pendingRef.current;
        if (!active || active !== pending || !active.started) {
          rafRef.current = null;
          return;
        }
        const dt = Math.min(0.05, Math.max(0, (now - lastFrameTimeRef.current) / 1000));
        lastFrameTimeRef.current = now;

        if (container.scrollHeight > container.clientHeight) {
          const rect = container.getBoundingClientRect();
          const itemHeight = active.el.offsetHeight || 36;
          const edgeZone = Math.max(18, Math.min(itemHeight, container.clientHeight / 3));
          let speed = 0;
          if (active.lastClientY < rect.top + edgeZone) {
            const depth = (rect.top + edgeZone - active.lastClientY) / edgeZone;
            speed = -Math.min(MAX_AUTOSCROLL_PX_PER_SEC, depth * 280);
          } else if (active.lastClientY > rect.bottom - edgeZone) {
            const depth = (active.lastClientY - (rect.bottom - edgeZone)) / edgeZone;
            speed = Math.min(MAX_AUTOSCROLL_PX_PER_SEC, depth * 280);
          }
          if (speed !== 0) {
            const prevScroll = container.scrollTop;
            container.scrollTop += speed * dt;
            if (container.scrollTop !== prevScroll) {
              updateDragPosition(active, active.lastClientY);
            }
          }
        }
        rafRef.current = requestAnimationFrame(step);
      };

      rafRef.current = requestAnimationFrame(step);
    },
    [updateDragPosition],
  );

  const activateDrag = useCallback(
    (pending: PendingPointerDrag) => {
      if (pending.started || pendingRef.current !== pending) return;
      pending.started = true;
      if (pending.longPressTimer) {
        clearTimeout(pending.longPressTimer);
        pending.longPressTimer = null;
      }

      window.getSelection()?.removeAllRanges();
      pending.el.getAnimations().forEach((animation) => animation.finish());
      const ids = [...orderedIdsRef.current];
      snapshotIdsRef.current = ids;
      targetIndexRef.current = ids.indexOf(pending.id);
      pending.startScrollTop = pending.container?.scrollTop ?? 0;

      try {
        pending.el.setPointerCapture(pending.pointerId);
      } catch {
        /* ignore if pointer cannot be captured */
      }

      document.documentElement.classList.add("sv-dragging");
      setDraggingId(pending.id);
      announce(`Picked up ${pending.label}, position ${pending.index + 1} of ${ids.length}.`);
      startAutoScrollLoop(pending);
    },
    [announce, startAutoScrollLoop],
  );

  useEffect(() => {
    return () => {
      finishPointerDrag("idle");
      document.documentElement.classList.remove("sv-dragging");
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
      if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
      if (optimisticTimerRef.current) clearTimeout(optimisticTimerRef.current);
    };
  }, [finishPointerDrag]);

  const registerList = useCallback((el: HTMLElement | null) => {
    listRef.current = el;
  }, []);

  const registerItem = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) itemRefs.current.set(id, el);
    else itemRefs.current.delete(id);
  }, []);

  const suppressSyntheticClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const getListProps = useCallback(
    () => ({
      ref: registerList,
      onClickCapture: suppressSyntheticClick,
    }),
    [registerList, suppressSyntheticClick],
  );

  const canReorder = enabled && orderedItems.length > 1;

  const getItemProps = useCallback(
    (item: T, index: number) => {
      const label = labelOf(item);
      return {
        ref: registerItem(item.id),
        "data-reorderable": canReorder ? "true" : undefined,
        "data-dragging": draggingId === item.id ? "true" : undefined,
        "data-drop-before": dropHint?.id === item.id && dropHint.position === "before" ? "true" : undefined,
        "data-drop-after": dropHint?.id === item.id && dropHint.position === "after" ? "true" : undefined,
        "aria-keyshortcuts": canReorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
        onDragStart: (event: React.DragEvent<HTMLElement>) => {
          if (canReorder) event.preventDefault();
        },
        onClickCapture: suppressSyntheticClick,
        onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
          if (!canReorder || event.button !== 0 || pendingRef.current !== null) return;
          if (event.target instanceof Element && event.target.closest("button, input, select, textarea")) {
            return;
          }

          const el = event.currentTarget;
          const container = listRef.current ?? el.parentElement;
          const pending: PendingPointerDrag = {
            id: item.id,
            label,
            index,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            startX: event.clientX,
            startY: event.clientY,
            lastClientY: event.clientY,
            startScrollTop: container?.scrollTop ?? 0,
            el,
            container,
            started: false,
            longPressTimer: null,
          };
          pendingRef.current = pending;

          const onPointerMove = (moveEvent: PointerEvent) => {
            if (pendingRef.current !== pending || moveEvent.pointerId !== pending.pointerId) return;
            if (!pending.started) {
              const distance = Math.hypot(moveEvent.clientX - pending.startX, moveEvent.clientY - pending.startY);
              if (pending.pointerType === "touch") {
                if (distance >= TOUCH_CANCEL_THRESHOLD_PX) {
                  finishPointerDrag("idle");
                }
                return;
              }
              if (distance < MOUSE_DRAG_THRESHOLD_PX) return;
              activateDrag(pending);
            }
            if (pending.started) {
              moveEvent.preventDefault();
              updateDragPosition(pending, moveEvent.clientY);
            }
          };

          const onPointerUp = (upEvent: PointerEvent) => {
            if (pendingRef.current !== pending || upEvent.pointerId !== pending.pointerId) return;
            finishPointerDrag(pending.started ? "commit" : "idle");
          };

          const onPointerCancel = (cancelEvent: PointerEvent) => {
            if (pendingRef.current !== pending || cancelEvent.pointerId !== pending.pointerId) return;
            finishPointerDrag(pending.started ? "cancel" : "idle");
          };

          const onLostPointerCapture = (captureEvent: PointerEvent) => {
            if (pendingRef.current !== pending || captureEvent.pointerId !== pending.pointerId) return;
            if (pending.started) finishPointerDrag("cancel");
          };

          const onKeyDown = (keyEvent: KeyboardEvent) => {
            if (pendingRef.current !== pending || !pending.started) return;
            if (keyEvent.key === "Escape") {
              keyEvent.preventDefault();
              finishPointerDrag("cancel");
            }
          };

          document.addEventListener("pointermove", onPointerMove, { passive: false });
          document.addEventListener("pointerup", onPointerUp);
          document.addEventListener("pointercancel", onPointerCancel);
          document.addEventListener("keydown", onKeyDown);
          el.addEventListener("lostpointercapture", onLostPointerCapture);

          cleanupListenersRef.current = () => {
            document.removeEventListener("pointermove", onPointerMove);
            document.removeEventListener("pointerup", onPointerUp);
            document.removeEventListener("pointercancel", onPointerCancel);
            document.removeEventListener("keydown", onKeyDown);
            el.removeEventListener("lostpointercapture", onLostPointerCapture);
          };

          if (pending.pointerType === "touch") {
            pending.longPressTimer = setTimeout(() => {
              pending.longPressTimer = null;
              activateDrag(pending);
            }, TOUCH_LONG_PRESS_MS);
          }
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
          if (!canReorder || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();

          const ids = [...orderedIdsRef.current];
          const curIdx = ids.indexOf(item.id);
          if (curIdx < 0) return;
          const nextIdx = event.key === "ArrowUp" ? curIdx - 1 : curIdx + 1;
          if (nextIdx < 0 || nextIdx >= ids.length) return;

          captureFlipRects();
          const [moved] = ids.splice(curIdx, 1);
          ids.splice(nextIdx, 0, moved!);
          pendingFocusIdRef.current = item.id;
          commitOptimisticOrder(ids);
          announce(`${label} moved to position ${nextIdx + 1} of ${ids.length}.`, 500);
        },
      };
    },
    [
      canReorder,
      draggingId,
      dropHint,
      labelOf,
      registerItem,
      suppressSyntheticClick,
      activateDrag,
      updateDragPosition,
      finishPointerDrag,
      captureFlipRects,
      commitOptimisticOrder,
      announce,
    ],
  );

  return {
    orderedItems,
    announcement,
    draggingId,
    getListProps,
    getItemProps,
  };
}
