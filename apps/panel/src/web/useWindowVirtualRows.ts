import { useCallback, useEffect, useState } from "react";

export interface UseWindowVirtualRowsOptions {
  itemCount: number;
  desktopRowHeight: number;
  mobileRowHeight: number;
  mobileBreakpoint: number;
  overscan?: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError?: boolean;
  fetchNextPage: () => unknown;
  resetKey?: string;
}

export interface UseWindowVirtualRowsResult {
  setContainerEl: (el: HTMLDivElement | null) => void;
  setBodyEl: (el: HTMLTableSectionElement | null) => void;
  setSentinelEl: (el: HTMLDivElement | null) => void;
  isMobileLayout: boolean;
  rowHeight: number;
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
}

export function useWindowVirtualRows({
  itemCount,
  desktopRowHeight,
  mobileRowHeight,
  mobileBreakpoint,
  overscan = 8,
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError = false,
  fetchNextPage,
  resetKey = "",
}: UseWindowVirtualRowsOptions): UseWindowVirtualRowsResult {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const [bodyEl, setBodyEl] = useState<HTMLTableSectionElement | null>(null);
  const [sentinelEl, setSentinelEl] = useState<HTMLDivElement | null>(null);
  const [isMobileLayout, setIsMobileLayout] = useState(false);
  const [metrics, setMetrics] = useState<{ winH: number; bodyTop: number }>(() => ({
    winH: typeof window !== "undefined" ? window.innerHeight || 840 : 840,
    bodyTop: 0,
  }));

  const rowHeight = isMobileLayout ? mobileRowHeight : desktopRowHeight;
  const totalHeight = itemCount * rowHeight;

  // Measure container width for responsive stacked card breakpoint
  useEffect(() => {
    if (!containerEl) return;
    const syncWidth = () => {
      const width = containerEl.clientWidth;
      setIsMobileLayout(width > 0 && width < mobileBreakpoint);
    };
    syncWidth();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(syncWidth);
      ro.observe(containerEl);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", syncWidth);
    return () => window.removeEventListener("resize", syncWidth);
  }, [containerEl, mobileBreakpoint]);

  // Measure viewport height and tbody position relative to viewport on window scroll / resize
  const syncWindowMetrics = useCallback(() => {
    const winH = window.innerHeight || 840;
    const bodyTop = bodyEl ? bodyEl.getBoundingClientRect().top : 0;
    setMetrics((prev) =>
      prev.winH === winH && Math.abs(prev.bodyTop - bodyTop) < 2
        ? prev
        : { winH, bodyTop },
    );
  }, [bodyEl]);

  useEffect(() => {
    syncWindowMetrics();
    let rafId = 0;
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncWindowMetrics();
      });
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [syncWindowMetrics]);

  // Re-measure when filter / item count changes (layout height above or inside table may shift)
  useEffect(() => {
    const rafId = window.requestAnimationFrame(syncWindowMetrics);
    return () => window.cancelAnimationFrame(rafId);
  }, [itemCount, rowHeight, resetKey, syncWindowMetrics]);

  // Keep virtual viewport synced when above/sibling cards change height without scrolling.
  useEffect(() => {
    if (itemCount <= 80 || typeof ResizeObserver === 'undefined' || !document.body) return;
    const observer = new ResizeObserver(() => {
      syncWindowMetrics();
    });
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [itemCount, syncWindowMetrics]);

  // Trigger lazy-loading via both scroll proximity and IntersectionObserver on bottom sentinel
  const maybeLoadMore = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage || isFetchNextPageError || itemCount === 0) return;
    if (!bodyEl) return;
    const rect = bodyEl.getBoundingClientRect();
    const winH = window.innerHeight || 840;
    const threshold = Math.max(600, rowHeight * 8);
    if (rect.bottom - winH < threshold) {
      void fetchNextPage();
    }
  }, [bodyEl, hasNextPage, isFetchingNextPage, isFetchNextPageError, itemCount, rowHeight, fetchNextPage]);

  useEffect(() => {
    maybeLoadMore();
  }, [metrics, itemCount, maybeLoadMore]);

  useEffect(() => {
    if (!sentinelEl || typeof IntersectionObserver === "undefined") return;
    if (!hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { root: null, rootMargin: "600px 0px" },
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [sentinelEl, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const shouldVirtualize = itemCount > 80;
  const startIndex = shouldVirtualize
    ? Math.max(0, Math.floor(-metrics.bodyTop / rowHeight) - overscan)
    : 0;
  const endIndex = shouldVirtualize
    ? Math.min(
        itemCount,
        Math.max(0, Math.ceil((metrics.winH - metrics.bodyTop) / rowHeight)) + overscan,
      )
    : itemCount;
  const topSpacerHeight = shouldVirtualize ? startIndex * rowHeight : 0;
  const bottomSpacerHeight = shouldVirtualize ? Math.max(0, totalHeight - endIndex * rowHeight) : 0;

  return {
    setContainerEl,
    setBodyEl,
    setSentinelEl,
    isMobileLayout,
    rowHeight,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
  };
}
