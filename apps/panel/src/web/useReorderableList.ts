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

export function useReorderableList<T extends { id: string }>({
  items,
  enabled,
  labelOf,
  onCommit,
}: ReorderableListOptions<T>) {
  const [draftIds, setDraftIds] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [grabbedId, setGrabbedId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; position: "before" | "after" } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const handleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const snapshotIdsRef = useRef<string[]>([]);
  const draftIdsRef = useRef<string[] | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const draggingIdRef = useRef<string | null>(null);
  const reorderingFocusRef = useRef(false);
  const pendingFocusIdRef = useRef<string | null>(null);

  const itemsById = new Map(items.map((item) => [item.id, item]));
  const currentIds = draftIds
    ? [
        ...draftIds.filter((id) => itemsById.has(id)),
        ...items.map((i) => i.id).filter((id) => !draftIds.includes(id)),
      ]
    : items.map((item) => item.id);

  const orderedItems = currentIds
    .map((id) => itemsById.get(id))
    .filter((item): item is T => item !== undefined);

  const setDraft = useCallback((next: string[] | null) => {
    draftIdsRef.current = next;
    setDraftIds(next);
  }, []);

  useLayoutEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (!focusId) return;
    pendingFocusIdRef.current = null;
    handleRefs.current.get(focusId)?.focus();
    reorderingFocusRef.current = false;
  }, [draftIds]);

  const clearPointerDrag = useCallback((restore: boolean) => {
    const activePointerId = activePointerIdRef.current;
    const activeDraggingId = draggingIdRef.current;
    if (activePointerId !== null && activeDraggingId) {
      const handleEl = handleRefs.current.get(activeDraggingId);
      if (handleEl?.hasPointerCapture(activePointerId)) {
        try { handleEl.releasePointerCapture(activePointerId); } catch { /* ignore */ }
      }
    }
    document.documentElement.classList.remove("sv-dragging");
    activePointerIdRef.current = null;
    draggingIdRef.current = null;
    setDraggingId(null);
    setDropHint(null);
    if (restore) {
      setDraft(null);
      setAnnouncement("Reorder cancelled.");
    }
  }, [setDraft]);

  useEffect(() => {
    return () => {
      document.documentElement.classList.remove("sv-dragging");
    };
  }, []);

  useEffect(() => {
    if (!draggingId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        clearPointerDrag(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [draggingId, clearPointerDrag]);

  const registerItem = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) itemRefs.current.set(id, el);
    else itemRefs.current.delete(id);
  }, []);

  const registerHandle = useCallback((id: string) => (el: HTMLButtonElement | null) => {
    if (el) handleRefs.current.set(id, el);
    else handleRefs.current.delete(id);
  }, []);

  const getHandleProps = useCallback(
    (item: T, index: number) => {
      const label = labelOf(item);
      const isGrabbed = grabbedId === item.id;

      return {
        ref: registerHandle(item.id),
        type: "button" as const,
        className: "sv-drag-handle",
        "aria-label": `Reorder ${label}`,
        "aria-pressed": isGrabbed,
        title: enabled ? "Drag or press Space and arrow keys to reorder" : undefined,
        onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
          if (!enabled || event.button !== 0 || orderedItems.length < 2) return;
          event.preventDefault();
          event.stopPropagation();
          const ids = orderedItems.map((i) => i.id);
          snapshotIdsRef.current = ids;
          setDraft(ids);
          setGrabbedId(null);
          draggingIdRef.current = item.id;
          setDraggingId(item.id);
          activePointerIdRef.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          document.documentElement.classList.add("sv-dragging");
          setAnnouncement(`Picked up ${label}, position ${index + 1} of ${ids.length}.`);
        },
        onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
          if (activePointerIdRef.current !== event.pointerId || draggingId !== item.id) return;
          const ids = draftIdsRef.current ?? snapshotIdsRef.current;
          const fromIdx = ids.indexOf(item.id);
          if (fromIdx < 0) return;

          let targetIdx = fromIdx;
          let hint: { id: string; position: "before" | "after" } | null = null;
          for (let idx = 0; idx < ids.length; idx += 1) {
            const candidateId = ids[idx]!;
            if (candidateId === item.id) continue;
            const el = itemRefs.current.get(candidateId);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            const midY = rect.top + rect.height / 2;
            if (event.clientY < midY) {
              targetIdx = idx;
              hint = { id: candidateId, position: "before" };
              break;
            }
            targetIdx = idx + 1;
            hint = { id: candidateId, position: "after" };
          }
          setDropHint(hint);

          const adjustedTarget = targetIdx > fromIdx ? targetIdx - 1 : targetIdx;
          if (adjustedTarget !== fromIdx && adjustedTarget >= 0 && adjustedTarget < ids.length) {
            const next = [...ids];
            const [moved] = next.splice(fromIdx, 1);
            next.splice(adjustedTarget, 0, moved!);
            setDraft(next);
          }
        },
        onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
          if (activePointerIdRef.current !== event.pointerId || draggingId !== item.id) return;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
          const finalIds = draftIdsRef.current ?? snapshotIdsRef.current;
          const changed = finalIds.some((id, idx) => id !== snapshotIdsRef.current[idx]);
          clearPointerDrag(false);
          setDraft(null);
          if (changed) {
            const finalPos = finalIds.indexOf(item.id) + 1;
            setAnnouncement(`Dropped ${label} at position ${finalPos} of ${finalIds.length}.`);
            onCommit(finalIds);
          } else {
            setAnnouncement(`${label} stayed at position ${index + 1}.`);
          }
        },
        onPointerCancel: () => {
          if (draggingId === item.id) {
            clearPointerDrag(true);
          }
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
          if (!enabled || orderedItems.length < 2) return;
          if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            if (grabbedId === item.id) {
              const finalIds = draftIdsRef.current ?? orderedItems.map((i) => i.id);
              const changed = finalIds.some((id, idx) => id !== snapshotIdsRef.current[idx]);
              setGrabbedId(null);
              setDraft(null);
              if (changed) {
                const pos = finalIds.indexOf(item.id) + 1;
                setAnnouncement(`Dropped ${label} at position ${pos} of ${finalIds.length}.`);
                onCommit(finalIds);
              } else {
                setAnnouncement(`Released ${label} at position ${index + 1}.`);
              }
            } else {
              const ids = orderedItems.map((i) => i.id);
              snapshotIdsRef.current = ids;
              setDraft(ids);
              setGrabbedId(item.id);
              setAnnouncement(`Grabbed ${label}, position ${index + 1} of ${ids.length}. Use Up and Down arrows to move, Space to drop, Escape to cancel.`);
            }
            return;
          }
          if (grabbedId !== item.id) return;
          if (event.key === "Escape") {
            event.preventDefault();
            setGrabbedId(null);
            setDraft(null);
            setAnnouncement(`Cancelled reordering ${label}.`);
            return;
          }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const ids = [...(draftIdsRef.current ?? orderedItems.map((i) => i.id))];
            const curIdx = ids.indexOf(item.id);
            const nextIdx = event.key === "ArrowUp" ? curIdx - 1 : curIdx + 1;
            if (nextIdx < 0 || nextIdx >= ids.length) return;
            const [moved] = ids.splice(curIdx, 1);
            ids.splice(nextIdx, 0, moved!);
            reorderingFocusRef.current = true;
            pendingFocusIdRef.current = item.id;
            setDraft(ids);
            setAnnouncement(`${label} moved to position ${nextIdx + 1} of ${ids.length}.`);
          }
        },
        onBlur: () => {
          if (reorderingFocusRef.current) return;
          if (grabbedId === item.id) {
            const finalIds = draftIdsRef.current ?? orderedItems.map((i) => i.id);
            const changed = finalIds.some((id, idx) => id !== snapshotIdsRef.current[idx]);
            setGrabbedId(null);
            setDraft(null);
            if (changed) onCommit(finalIds);
          }
        },
      };
    },
    [enabled, orderedItems, grabbedId, draggingId, labelOf, registerHandle, setDraft, clearPointerDrag, onCommit],
  );

  const getItemProps = useCallback(
    (id: string) => ({
      ref: registerItem(id),
      "data-dragging": draggingId === id ? "true" : undefined,
      "data-grabbed": grabbedId === id ? "true" : undefined,
      "data-drop-before": dropHint?.id === id && dropHint.position === "before" ? "true" : undefined,
      "data-drop-after": dropHint?.id === id && dropHint.position === "after" ? "true" : undefined,
    }),
    [registerItem, draggingId, grabbedId, dropHint],
  );

  return {
    orderedItems,
    announcement,
    draggingId,
    grabbedId,
    getItemProps,
    getHandleProps,
  };
}
