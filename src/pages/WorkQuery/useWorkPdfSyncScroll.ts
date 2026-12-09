import { useCallback, useEffect, useId, useRef, type RefObject } from 'react';
import { setPdfScrollBusy, type PdfAnalyzedPage } from '../../lib/pdfEngine';
import {
  findPdfPageIndexByAnchor,
  type PdfPageOffsetEntry,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

const SCROLLING_CLASS = 'batch-pdf-scrolling';
const SCROLL_IDLE_MS = 140;
const THUMB_SYNC_MIN_DELTA = 0.0004;
const THUMB_DRAG_HOLD_MS = 180;

interface UseWorkPdfSyncScrollOptions {
  wellRef: RefObject<HTMLDivElement | null>;
  thumbRailRef: RefObject<PdfThumbnailRailHandle | null>;
  pageWrapperRefs: RefObject<Map<number, HTMLDivElement>>;
  analyzedPages: PdfAnalyzedPage[];
  docToken: number;
  scale: number;
  thumbRailOpen: boolean;
  onActivePageChange: (pageNum: number) => void;
}

/**
 * 工单 PDF 缩略图导航条 <-> 主画布 1:1 双向比例同步滚动 Hook（零回流二分定位版）：
 * - 缓存每页 `(top, height, bottom)` 偏移，在同一 `rAF` 内二分定位当前激活页码 + 60fps 同步缩略图条；
 * - 滚动期间标记 `setPdfScrollBusy`（通过 `useId()` 隔离 Keep-Alive 多实例）并挂载 `.batch-pdf-scrolling` 临时屏蔽热区 pointer-events；
 * - 跨页距离 > 1 或超过 1.4 倍视口跨度时强制 `behavior: 'auto'` 瞬间直达。
 */
export function useWorkPdfSyncScroll({
  wellRef,
  thumbRailRef,
  pageWrapperRefs,
  analyzedPages,
  docToken,
  scale,
  thumbRailOpen,
  onActivePageChange,
}: UseWorkPdfSyncScrollOptions) {
  const reactId = useId();
  const scrollBusyKey = `work-pdf-${reactId}`;

  const scrollRafRef = useRef<number | null>(null);
  const wellSupRef = useRef({ until: 0, top: 0, isSmooth: false });
  const thumbSupRef = useRef({ until: 0, ratio: 0 });
  const lastActivePageRef = useRef<number>(1);

  const pageOffsetsRef = useRef<PdfPageOffsetEntry[]>([]);
  const offsetsDirtyRef = useRef<boolean>(true);
  const cachedScrollHeightRef = useRef<number>(-1);

  const pendingThumbSyncRef = useRef<boolean>(false);
  const lastThumbRatioRef = useRef<number>(-1);
  const userDraggingThumbRef = useRef<boolean>(false);
  const thumbDragTimerRef = useRef<number>(0);

  const isScrollingRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<number>(0);

  const pageCount = analyzedPages.length;

  const invalidateOffsets = useCallback(() => {
    offsetsDirtyRef.current = true;
  }, []);

  const rebuildPageOffsets = useCallback(
    (container: HTMLDivElement): PdfPageOffsetEntry[] => {
      const entries: PdfPageOffsetEntry[] = [];
      const map = pageWrapperRefs.current;
      if (map.size === 0) {
        pageOffsetsRef.current = entries;
        offsetsDirtyRef.current = false;
        cachedScrollHeightRef.current = container.scrollHeight;
        return entries;
      }
      const containerRect = container.getBoundingClientRect();
      const scrollTop = container.scrollTop;
      map.forEach((el, pageIndex) => {
        const r = el.getBoundingClientRect();
        const top = r.top - containerRect.top + scrollTop;
        const height = r.height;
        entries.push({ pageIndex, top, height, bottom: top + height });
      });
      entries.sort((a, b) => a.pageIndex - b.pageIndex);
      pageOffsetsRef.current = entries;
      offsetsDirtyRef.current = false;
      cachedScrollHeightRef.current = container.scrollHeight;
      return entries;
    },
    [pageWrapperRefs],
  );

  const ensurePageOffsets = useCallback(
    (container: HTMLDivElement): PdfPageOffsetEntry[] => {
      if (
        offsetsDirtyRef.current ||
        pageOffsetsRef.current.length !== pageWrapperRefs.current.size ||
        container.scrollHeight !== cachedScrollHeightRef.current
      ) {
        return rebuildPageOffsets(container);
      }
      return pageOffsetsRef.current;
    },
    [pageWrapperRefs, rebuildPageOffsets],
  );

  useEffect(() => {
    lastActivePageRef.current = 1;
    offsetsDirtyRef.current = true;
    lastThumbRatioRef.current = -1;
  }, [docToken]);

  useEffect(() => {
    offsetsDirtyRef.current = true;
  }, [scale, pageCount, thumbRailOpen]);

  useEffect(() => {
    const well = wellRef.current;
    if (!well || typeof ResizeObserver === 'undefined') return;
    let prevW = well.clientWidth;
    let prevH = well.clientHeight;
    const ro = new ResizeObserver(() => {
      const nextW = well.clientWidth;
      const nextH = well.clientHeight;
      if (nextW <= 0 || nextH <= 0) return;
      if (Math.abs(nextW - prevW) < 1 && Math.abs(nextH - prevH) < 1) return;
      prevW = nextW;
      prevH = nextH;
      offsetsDirtyRef.current = true;
    });
    ro.observe(well);
    return () => ro.disconnect();
  }, [wellRef, docToken]);

  useEffect(() => {
    const well = wellRef.current;
    const thumbEl = thumbRailRef.current?.getScrollElement() ?? null;
    const unlockWell = () => {
      wellSupRef.current.until = 0;
      userDraggingThumbRef.current = false;
    };
    const unlockThumb = () => {
      thumbSupRef.current.until = 0;
      userDraggingThumbRef.current = true;
      if (thumbDragTimerRef.current !== 0) {
        window.clearTimeout(thumbDragTimerRef.current);
      }
      thumbDragTimerRef.current = window.setTimeout(() => {
        thumbDragTimerRef.current = 0;
        userDraggingThumbRef.current = false;
      }, THUMB_DRAG_HOLD_MS);
    };
    const bind = (el: HTMLElement | null, fn: () => void) => {
      if (!el) return;
      el.addEventListener('pointerdown', fn, { passive: true });
      el.addEventListener('wheel', fn, { passive: true });
      el.addEventListener('touchstart', fn, { passive: true });
      el.addEventListener('scrollend', fn, { passive: true });
    };
    const unbind = (el: HTMLElement | null, fn: () => void) => {
      if (!el) return;
      el.removeEventListener('pointerdown', fn);
      el.removeEventListener('wheel', fn);
      el.removeEventListener('touchstart', fn);
      el.removeEventListener('scrollend', fn);
    };
    bind(well, unlockWell);
    bind(thumbEl, unlockThumb);
    return () => {
      unbind(well, unlockWell);
      unbind(thumbEl, unlockThumb);
    };
  }, [wellRef, thumbRailRef, docToken, thumbRailOpen]);

  const syncThumbRatioIfNeeded = useCallback(
    (src: HTMLDivElement, force = false) => {
      if (userDraggingThumbRef.current || !thumbRailRef.current) return;
      const maxTop = Math.max(0, src.scrollHeight - src.clientHeight);
      const ratioY = maxTop > 0 ? clamp(src.scrollTop / maxTop, 0, 1) : 0;
      const delta = Math.abs(ratioY - lastThumbRatioRef.current);
      const atBoundary = (ratioY <= 0.0004 || ratioY >= 0.9996) && delta > 0;
      if (force ? delta > 0 : delta >= THUMB_SYNC_MIN_DELTA || atBoundary) {
        lastThumbRatioRef.current = ratioY;
        thumbSupRef.current = { until: Date.now() + 120, ratio: ratioY };
        thumbRailRef.current.setScrollRatio(ratioY);
      }
    },
    [thumbRailRef],
  );

  const markScrollingActivity = useCallback(
    (src: HTMLDivElement) => {
      if (!isScrollingRef.current) {
        isScrollingRef.current = true;
        src.classList.add(SCROLLING_CLASS);
        setPdfScrollBusy(scrollBusyKey, true);
      }
      if (scrollIdleTimerRef.current !== 0) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      scrollIdleTimerRef.current = window.setTimeout(() => {
        scrollIdleTimerRef.current = 0;
        isScrollingRef.current = false;
        const el = wellRef.current ?? src;
        el.classList.remove(SCROLLING_CLASS);
        setPdfScrollBusy(scrollBusyKey, false);
        syncThumbRatioIfNeeded(el, true);
      }, SCROLL_IDLE_MS);
    },
    [scrollBusyKey, syncThumbRatioIfNeeded, wellRef],
  );

  const scheduleScrollFrame = useCallback(
    (syncThumb: boolean) => {
      if (syncThumb) pendingThumbSyncRef.current = true;
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const needThumb = pendingThumbSyncRef.current;
        pendingThumbSyncRef.current = false;

        const well = wellRef.current;
        if (!well || analyzedPages.length === 0) return;

        const offsets = ensurePageOffsets(well);
        const anchorY = well.scrollTop + Math.min(180, well.clientHeight * 0.32);
        const bestIdx = findPdfPageIndexByAnchor(offsets, anchorY);
        const nextPage = bestIdx + 1;
        if (nextPage !== lastActivePageRef.current) {
          lastActivePageRef.current = nextPage;
          onActivePageChange(nextPage);
        }

        if (needThumb) {
          syncThumbRatioIfNeeded(well, false);
        }
      });
    },
    [analyzedPages.length, ensurePageOffsets, onActivePageChange, syncThumbRatioIfNeeded, wellRef],
  );

  const handleWellScroll = useCallback(() => {
    const well = wellRef.current;
    if (!well) return;
    const sup = wellSupRef.current;
    if (Date.now() < sup.until) {
      if (sup.isSmooth) {
        if (Math.abs(well.scrollTop - sup.top) <= 2) sup.until = 0;
        return;
      }
      if (Math.abs(well.scrollTop - sup.top) <= 2) {
        sup.until = 0;
        return;
      }
    }
    markScrollingActivity(well);
    scheduleScrollFrame(true);
  }, [markScrollingActivity, scheduleScrollFrame, wellRef]);

  const handleThumbScroll = useCallback(
    (rawRatio: number) => {
      const ratio = clamp(rawRatio, 0, 1);
      const sup = thumbSupRef.current;
      if (Date.now() < sup.until) {
        if (sup.ratio < 0) return;
        if (isScrollingRef.current && !userDraggingThumbRef.current) return;
        if (Math.abs(ratio - sup.ratio) <= 0.025) {
          sup.until = 0;
          return;
        }
      }

      userDraggingThumbRef.current = true;
      lastThumbRatioRef.current = ratio;
      if (thumbDragTimerRef.current !== 0) {
        window.clearTimeout(thumbDragTimerRef.current);
      }
      thumbDragTimerRef.current = window.setTimeout(() => {
        thumbDragTimerRef.current = 0;
        userDraggingThumbRef.current = false;
      }, THUMB_DRAG_HOLD_MS);

      const well = wellRef.current;
      if (!well) return;
      const maxTop = Math.max(0, well.scrollHeight - well.clientHeight);
      const targetTop = ratio * maxTop;
      if (Math.abs(well.scrollTop - targetTop) > 1) {
        wellSupRef.current = { until: Date.now() + 120, top: targetTop, isSmooth: false };
        well.scrollTop = targetTop;
      }
      markScrollingActivity(well);
      scheduleScrollFrame(false);
    },
    [markScrollingActivity, scheduleScrollFrame, wellRef],
  );

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (scrollIdleTimerRef.current !== 0) window.clearTimeout(scrollIdleTimerRef.current);
      if (thumbDragTimerRef.current !== 0) window.clearTimeout(thumbDragTimerRef.current);
      if (isScrollingRef.current) {
        isScrollingRef.current = false;
        wellRef.current?.classList.remove(SCROLLING_CLASS);
      }
      setPdfScrollBusy(scrollBusyKey, false);
    },
    [scrollBusyKey, wellRef],
  );

  const scrollToPage = useCallback(
    (targetPage: number) => {
      const clamped = clamp(targetPage, 1, Math.max(1, pageCount));
      const pageDistance = Math.abs(clamped - lastActivePageRef.current);
      lastActivePageRef.current = clamped;
      onActivePageChange(clamped);

      const well = wellRef.current;
      let behavior: ScrollBehavior = pageDistance > 1 ? 'auto' : 'smooth';

      if (well) {
        const offsets = ensurePageOffsets(well);
        const entry = offsets.find((o) => o.pageIndex === clamped - 1);
        let rawTop: number | null = entry ? entry.top - 12 : null;
        if (rawTop === null) {
          const el = pageWrapperRefs.current.get(clamped - 1);
          if (el) {
            const wellRect = well.getBoundingClientRect();
            const elRect = el.getBoundingClientRect();
            rawTop = well.scrollTop + (elRect.top - wellRect.top) - 12;
          }
        }
        if (rawTop !== null) {
          const maxTop = Math.max(0, well.scrollHeight - well.clientHeight);
          const top = Math.max(0, Math.min(maxTop, rawTop));
          if (Math.abs(top - well.scrollTop) > well.clientHeight * 1.4) {
            behavior = 'auto';
          }
          if (behavior === 'auto') {
            wellSupRef.current = { until: Date.now() + 120, top, isSmooth: false };
            well.scrollTop = top;
          } else {
            wellSupRef.current = { until: Date.now() + 450, top, isSmooth: true };
            well.scrollTo({ top, behavior: 'smooth' });
          }
        }
      }
      thumbSupRef.current = {
        until: Date.now() + (behavior === 'smooth' ? 450 : 120),
        ratio: -1,
      };
      thumbRailRef.current?.scrollToPage(clamped - 1, 'auto');
    },
    [ensurePageOffsets, onActivePageChange, pageCount, pageWrapperRefs, thumbRailRef, wellRef],
  );

  return {
    handleWellScroll,
    handleThumbScroll,
    scrollToPage,
    invalidateOffsets,
  };
}
