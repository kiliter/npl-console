import { useCallback, useEffect, useId, useRef } from 'react';
import {
  findPdfPageIndexByAnchor,
  type PdfPageOffsetEntry,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { setPdfScrollBusy } from '../../lib/pdfEngine';
import { clamp } from './editorHelpers';

interface SuppressWindow {
  side: 'old' | 'new' | 'both' | null;
  until: number;
}

const SCROLLING_CLASS = 'pdf-pane-scrolling';
const SCROLL_IDLE_MS = 140;

export interface UseSyncScrollOptions {
  syncScroll: boolean;
  oldPageCount: number;
  newPageCount: number;
  layoutKey?: string | number;
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  newThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  newPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  setOldPage: React.Dispatch<React.SetStateAction<number>>;
  setNewPage: React.Dispatch<React.SetStateAction<number>>;
  onFlowUpdate: () => void;
  onWheelZoomRaw: (deltaY: number) => void;
}

/**
 * 全滚动条双向 1:1 齿轮级实时同步（页偏移缓存二分查找 + setPdfScrollBusy 让路版）：
 * - 缓存左右双栏每页 `(top, height, bottom)` 偏移并在 `rAF` 内二分定位当前页，彻底根除滚动热路径循环 `getBoundingClientRect` 强制回流；
 * - 滚动期间挂载 `.pdf-pane-scrolling` class 屏蔽热区 pointer-events 并标记 `setPdfScrollBusy` 让缩略图与后台任务让路；
 * - 点击缩略图或翻页按钮 → 跨页距离 > 1 瞬间 `auto` 直达，相邻翻页平滑滚动；
 * - Ctrl/⌘ + 滚轮 → 双栏同步缩放。
 */
export function useSyncScroll({
  syncScroll,
  oldPageCount,
  newPageCount,
  layoutKey,
  oldColBodyRef,
  newColBodyRef,
  oldThumbRailRef,
  newThumbRailRef,
  oldPageWrapperRefs,
  newPageWrapperRefs,
  setOldPage,
  setNewPage,
  onFlowUpdate,
  onWheelZoomRaw,
}: UseSyncScrollOptions) {
  const reactId = useId();
  const scrollBusyKey = `editor-sync-${reactId}`;

  const canvasSuppressRef = useRef<SuppressWindow>({ side: null, until: 0 });
  const thumbSuppressRef = useRef<SuppressWindow>({ side: null, until: 0 });
  const lastOldPageRef = useRef<number>(1);
  const lastNewPageRef = useRef<number>(1);

  const oldOffsetsRef = useRef<PdfPageOffsetEntry[]>([]);
  const newOffsetsRef = useRef<PdfPageOffsetEntry[]>([]);
  const oldOffsetsDirtyRef = useRef<boolean>(true);
  const newOffsetsDirtyRef = useRef<boolean>(true);
  const oldScrollHeightRef = useRef<number>(-1);
  const newScrollHeightRef = useRef<number>(-1);

  const oldPageRafRef = useRef<number | null>(null);
  const newPageRafRef = useRef<number | null>(null);
  const oldSyncRafRef = useRef<number | null>(null);
  const newSyncRafRef = useRef<number | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingWheelDeltaYRef = useRef<number>(0);

  const isScrollingRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<number>(0);

  const isSuppressed = (win: SuppressWindow, side: 'old' | 'new') =>
    (win.side === side || win.side === 'both') && performance.now() < win.until;

  const invalidateOffsets = useCallback((side?: 'old' | 'new') => {
    if (!side || side === 'old') oldOffsetsDirtyRef.current = true;
    if (!side || side === 'new') newOffsetsDirtyRef.current = true;
  }, []);

  useEffect(() => {
    oldOffsetsDirtyRef.current = true;
    newOffsetsDirtyRef.current = true;
  }, [oldPageCount, newPageCount, layoutKey]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      oldOffsetsDirtyRef.current = true;
      newOffsetsDirtyRef.current = true;
    });
    if (oldColBodyRef.current) ro.observe(oldColBodyRef.current);
    if (newColBodyRef.current) ro.observe(newColBodyRef.current);
    return () => ro.disconnect();
  }, [oldColBodyRef, newColBodyRef, oldPageCount, newPageCount]);

  const markScrollingActivity = useCallback(() => {
    if (!isScrollingRef.current) {
      isScrollingRef.current = true;
      oldColBodyRef.current?.classList.add(SCROLLING_CLASS);
      newColBodyRef.current?.classList.add(SCROLLING_CLASS);
      setPdfScrollBusy(scrollBusyKey, true);
    }
    if (scrollIdleTimerRef.current !== 0) {
      window.clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = window.setTimeout(() => {
      scrollIdleTimerRef.current = 0;
      isScrollingRef.current = false;
      oldColBodyRef.current?.classList.remove(SCROLLING_CLASS);
      newColBodyRef.current?.classList.remove(SCROLLING_CLASS);
      setPdfScrollBusy(scrollBusyKey, false);
    }, SCROLL_IDLE_MS);
  }, [newColBodyRef, oldColBodyRef, scrollBusyKey]);

  // 用户主动触碰某一侧主画布或缩略图条时立即解除对应静默锁，保证 0 延迟接管
  useEffect(() => {
    const oldEl = oldColBodyRef.current;
    const newEl = newColBodyRef.current;
    const oldThumbEl = oldThumbRailRef.current?.getScrollElement() ?? null;
    const newThumbEl = newThumbRailRef.current?.getScrollElement() ?? null;

    const unlockOldCanvas = () => {
      if (canvasSuppressRef.current.side === 'old' || canvasSuppressRef.current.side === 'both') {
        canvasSuppressRef.current = { side: null, until: 0 };
      }
    };
    const unlockNewCanvas = () => {
      if (canvasSuppressRef.current.side === 'new' || canvasSuppressRef.current.side === 'both') {
        canvasSuppressRef.current = { side: null, until: 0 };
      }
    };
    const unlockOldThumb = () => {
      if (thumbSuppressRef.current.side === 'old' || thumbSuppressRef.current.side === 'both') {
        thumbSuppressRef.current = { side: null, until: 0 };
      }
    };
    const unlockNewThumb = () => {
      if (thumbSuppressRef.current.side === 'new' || thumbSuppressRef.current.side === 'both') {
        thumbSuppressRef.current = { side: null, until: 0 };
      }
    };

    const bind = (el: HTMLElement | null, fn: () => void) => {
      el?.addEventListener('pointerdown', fn, { passive: true });
      el?.addEventListener('wheel', fn, { passive: true });
      el?.addEventListener('touchstart', fn, { passive: true });
      el?.addEventListener('scrollend', fn, { passive: true });
    };
    const unbind = (el: HTMLElement | null, fn: () => void) => {
      el?.removeEventListener('pointerdown', fn);
      el?.removeEventListener('wheel', fn);
      el?.removeEventListener('touchstart', fn);
      el?.removeEventListener('scrollend', fn);
    };

    bind(oldEl, unlockOldCanvas);
    bind(newEl, unlockNewCanvas);
    bind(oldThumbEl, unlockOldThumb);
    bind(newThumbEl, unlockNewThumb);
    return () => {
      unbind(oldEl, unlockOldCanvas);
      unbind(newEl, unlockNewCanvas);
      unbind(oldThumbEl, unlockOldThumb);
      unbind(newThumbEl, unlockNewThumb);
    };
  }, [oldColBodyRef, newColBodyRef, oldThumbRailRef, newThumbRailRef, oldPageCount, newPageCount]);

  const ensureSideOffsets = useCallback(
    (side: 'old' | 'new', container: HTMLDivElement): PdfPageOffsetEntry[] => {
      const map = side === 'old' ? oldPageWrapperRefs.current : newPageWrapperRefs.current;
      const cacheRef = side === 'old' ? oldOffsetsRef : newOffsetsRef;
      const dirtyRef = side === 'old' ? oldOffsetsDirtyRef : newOffsetsDirtyRef;
      const heightRef = side === 'old' ? oldScrollHeightRef : newScrollHeightRef;

      if (
        !dirtyRef.current &&
        cacheRef.current.length === map.size &&
        container.scrollHeight === heightRef.current
      ) {
        return cacheRef.current;
      }

      const entries: PdfPageOffsetEntry[] = [];
      if (map.size > 0) {
        const containerRect = container.getBoundingClientRect();
        const scrollTop = container.scrollTop;
        map.forEach((el, pageIndex) => {
          const r = el.getBoundingClientRect();
          const top = r.top - containerRect.top + scrollTop;
          const height = r.height;
          entries.push({ pageIndex, top, height, bottom: top + height });
        });
        entries.sort((a, b) => a.pageIndex - b.pageIndex);
      }
      cacheRef.current = entries;
      dirtyRef.current = false;
      heightRef.current = container.scrollHeight;
      return entries;
    },
    [newPageWrapperRefs, oldPageWrapperRefs],
  );

  const detectVisiblePage = useCallback(
    (side: 'old' | 'new', container: HTMLDivElement | null, pageCount: number): number => {
      if (!container || pageCount <= 0) return 1;
      const offsets = ensureSideOffsets(side, container);
      if (offsets.length === 0) return 1;
      const anchorY = container.scrollTop + Math.min(180, container.clientHeight * 0.28);
      return findPdfPageIndexByAnchor(offsets, anchorY) + 1;
    },
    [ensureSideOffsets],
  );

  const scheduleUpdateOldPage = useCallback(() => {
    if (oldPageRafRef.current !== null) return;
    oldPageRafRef.current = requestAnimationFrame(() => {
      oldPageRafRef.current = null;
      if (oldPageCount > 0) {
        const p = detectVisiblePage('old', oldColBodyRef.current, oldPageCount);
        if (p !== lastOldPageRef.current) {
          lastOldPageRef.current = p;
          setOldPage(p);
        }
      }
    });
  }, [oldPageCount, oldColBodyRef, detectVisiblePage, setOldPage]);

  const scheduleUpdateNewPage = useCallback(() => {
    if (newPageRafRef.current !== null) return;
    newPageRafRef.current = requestAnimationFrame(() => {
      newPageRafRef.current = null;
      if (newPageCount > 0) {
        const p = detectVisiblePage('new', newColBodyRef.current, newPageCount);
        if (p !== lastNewPageRef.current) {
          lastNewPageRef.current = p;
          setNewPage(p);
        }
      }
    });
  }, [newPageCount, newColBodyRef, detectVisiblePage, setNewPage]);

  const setCanvasVerticalRatio = (container: HTMLDivElement | null, ratio: number) => {
    if (!container) return;
    const maxY = container.scrollHeight - container.clientHeight;
    if (maxY <= 0) return;
    const nextTop = clamp(ratio, 0, 1) * maxY;
    if (Math.abs(container.scrollTop - nextTop) > 1) {
      container.scrollTop = nextTop;
    }
  };

  const syncCanvasHorizontal = (src: HTMLDivElement, dst: HTMLDivElement) => {
    const srcMaxX = src.scrollWidth - src.clientWidth;
    const dstMaxX = dst.scrollWidth - dst.clientWidth;
    if (srcMaxX <= 0 || dstMaxX <= 0) return;
    const ratioX = clamp(src.scrollLeft / srcMaxX, 0, 1);
    const nextLeft = ratioX * dstMaxX;
    if (Math.abs(dst.scrollLeft - nextLeft) > 1) {
      dst.scrollLeft = nextLeft;
    }
  };

  // 1. 滚动左侧主画布 → 在单帧 rAF 内合并执行：本侧二分页码检测 + 本侧缩略图横向同步 + 开启同步时的右侧画布/缩略图/页码联动（严禁在 scroll 回调同步读写布局）
  const handleOldColumnScroll = useCallback(() => {
    markScrollingActivity();
    if (oldSyncRafRef.current !== null) return;
    oldSyncRafRef.current = requestAnimationFrame(() => {
      oldSyncRafRef.current = null;
      onFlowUpdate();

      const src = oldColBodyRef.current;
      if (oldPageCount > 0) {
        const p = detectVisiblePage('old', src, oldPageCount);
        if (p !== lastOldPageRef.current) {
          lastOldPageRef.current = p;
          setOldPage(p);
        }
      }

      if (!src || isSuppressed(canvasSuppressRef.current, 'old')) return;
      const srcMaxY = src.scrollHeight - src.clientHeight;
      const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;

      thumbSuppressRef.current = {
        side: syncScroll ? 'both' : 'old',
        until: performance.now() + 120,
      };
      oldThumbRailRef.current?.setScrollRatio(ratioY);

      if (!syncScroll) return;
      const dst = newColBodyRef.current;
      if (dst) {
        canvasSuppressRef.current = { side: 'new', until: performance.now() + 120 };
        setCanvasVerticalRatio(dst, ratioY);
        syncCanvasHorizontal(src, dst);
        if (newPageCount > 0) {
          const np = detectVisiblePage('new', dst, newPageCount);
          if (np !== lastNewPageRef.current) {
            lastNewPageRef.current = np;
            setNewPage(np);
          }
        }
      }
      newThumbRailRef.current?.setScrollRatio(ratioY);
    });
  }, [
    markScrollingActivity,
    onFlowUpdate,
    oldPageCount,
    newPageCount,
    detectVisiblePage,
    setOldPage,
    setNewPage,
    syncScroll,
    oldColBodyRef,
    newColBodyRef,
    oldThumbRailRef,
    newThumbRailRef,
  ]);

  // 2. 滚动右侧主画布 → 在单帧 rAF 内合并执行：本侧二分页码检测 + 本侧缩略图横向同步 + 开启同步时的左侧画布/缩略图/页码联动
  const handleNewColumnScroll = useCallback(() => {
    markScrollingActivity();
    if (newSyncRafRef.current !== null) return;
    newSyncRafRef.current = requestAnimationFrame(() => {
      newSyncRafRef.current = null;
      onFlowUpdate();

      const src = newColBodyRef.current;
      if (newPageCount > 0) {
        const p = detectVisiblePage('new', src, newPageCount);
        if (p !== lastNewPageRef.current) {
          lastNewPageRef.current = p;
          setNewPage(p);
        }
      }

      if (!src || isSuppressed(canvasSuppressRef.current, 'new')) return;
      const srcMaxY = src.scrollHeight - src.clientHeight;
      const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;

      thumbSuppressRef.current = {
        side: syncScroll ? 'both' : 'new',
        until: performance.now() + 120,
      };
      newThumbRailRef.current?.setScrollRatio(ratioY);

      if (!syncScroll) return;
      const dst = oldColBodyRef.current;
      if (dst) {
        canvasSuppressRef.current = { side: 'old', until: performance.now() + 120 };
        setCanvasVerticalRatio(dst, ratioY);
        syncCanvasHorizontal(src, dst);
        if (oldPageCount > 0) {
          const op = detectVisiblePage('old', dst, oldPageCount);
          if (op !== lastOldPageRef.current) {
            lastOldPageRef.current = op;
            setOldPage(op);
          }
        }
      }
      oldThumbRailRef.current?.setScrollRatio(ratioY);
    });
  }, [
    markScrollingActivity,
    onFlowUpdate,
    oldPageCount,
    newPageCount,
    detectVisiblePage,
    setOldPage,
    setNewPage,
    syncScroll,
    oldColBodyRef,
    newColBodyRef,
    oldThumbRailRef,
    newThumbRailRef,
  ]);

  // 3. 拖动左侧缩略图横向滚动条 → 实时驱动左侧主画布纵向条；开启同步时同时驱动右侧缩略图条 + 右侧主画布纵向条
  const handleOldThumbScroll = useCallback(
    (ratio: number) => {
      if (isSuppressed(thumbSuppressRef.current, 'old')) return;
      markScrollingActivity();

      canvasSuppressRef.current = {
        side: syncScroll ? 'both' : 'old',
        until: performance.now() + 120,
      };
      setCanvasVerticalRatio(oldColBodyRef.current, ratio);
      scheduleUpdateOldPage();

      if (syncScroll) {
        thumbSuppressRef.current = { side: 'new', until: performance.now() + 120 };
        newThumbRailRef.current?.setScrollRatio(ratio);
        setCanvasVerticalRatio(newColBodyRef.current, ratio);
        scheduleUpdateNewPage();
      }
      onFlowUpdate();
    },
    [
      markScrollingActivity,
      syncScroll,
      oldColBodyRef,
      newColBodyRef,
      newThumbRailRef,
      scheduleUpdateOldPage,
      scheduleUpdateNewPage,
      onFlowUpdate,
    ],
  );

  // 4. 拖动右侧缩略图横向滚动条 → 实时驱动右侧主画布纵向条；开启同步时同时驱动左侧缩略图条 + 左侧主画布纵向条
  const handleNewThumbScroll = useCallback(
    (ratio: number) => {
      if (isSuppressed(thumbSuppressRef.current, 'new')) return;
      markScrollingActivity();

      canvasSuppressRef.current = {
        side: syncScroll ? 'both' : 'new',
        until: performance.now() + 120,
      };
      setCanvasVerticalRatio(newColBodyRef.current, ratio);
      scheduleUpdateNewPage();

      if (syncScroll) {
        thumbSuppressRef.current = { side: 'old', until: performance.now() + 120 };
        oldThumbRailRef.current?.setScrollRatio(ratio);
        setCanvasVerticalRatio(oldColBodyRef.current, ratio);
        scheduleUpdateOldPage();
      }
      onFlowUpdate();
    },
    [
      markScrollingActivity,
      syncScroll,
      oldColBodyRef,
      newColBodyRef,
      oldThumbRailRef,
      scheduleUpdateOldPage,
      scheduleUpdateNewPage,
      onFlowUpdate,
    ],
  );

  // 5. 点击缩略图或翻页按钮跳转 → 跨页距离 > 1 瞬间直达（禁止 smooth 碾压中间页），相邻翻页平滑滚动
  const scrollToPage = useCallback(
    (side: 'old' | 'new', targetPage1Based: number, respectSync = true) => {
      const jumpOne = (s: 'old' | 'new', pageNum: number): boolean => {
        const maxP = s === 'old' ? Math.max(1, oldPageCount) : Math.max(1, newPageCount);
        const safeP = clamp(pageNum, 1, maxP);
        const prevP = s === 'old' ? lastOldPageRef.current : lastNewPageRef.current;
        const map = s === 'old' ? oldPageWrapperRefs.current : newPageWrapperRefs.current;
        const container = s === 'old' ? oldColBodyRef.current : newColBodyRef.current;

        let targetTop: number | null = null;
        if (container) {
          const offsets = ensureSideOffsets(s, container);
          const entry = offsets.find((o) => o.pageIndex === safeP - 1);
          if (entry) {
            targetTop = Math.max(0, entry.top - 12);
          } else {
            const el = map.get(safeP - 1);
            if (el) {
              const containerRect = container.getBoundingClientRect();
              const elRect = el.getBoundingClientRect();
              targetTop = Math.max(0, container.scrollTop + (elRect.top - containerRect.top) - 12);
            }
          }
        }

        const isLongJump =
          Math.abs(safeP - prevP) > 1 ||
          (container !== null &&
            targetTop !== null &&
            Math.abs(targetTop - container.scrollTop) > container.clientHeight * 1.4);
        const behavior: ScrollBehavior = isLongJump ? 'auto' : 'smooth';

        if (s === 'old') {
          lastOldPageRef.current = safeP;
          setOldPage(safeP);
          oldThumbRailRef.current?.scrollToPage(safeP - 1, 'auto');
        } else {
          lastNewPageRef.current = safeP;
          setNewPage(safeP);
          newThumbRailRef.current?.scrollToPage(safeP - 1, 'auto');
        }

        if (container && targetTop !== null) {
          if (behavior === 'auto') {
            container.scrollTop = targetTop;
          } else {
            container.scrollTo({ top: targetTop, behavior: 'smooth' });
          }
        }

        return behavior === 'smooth';
      };

      if (respectSync && syncScroll) {
        canvasSuppressRef.current = { side: 'both', until: performance.now() + 120 };
        thumbSuppressRef.current = { side: 'both', until: performance.now() + 120 };
        let usedSmooth = jumpOne(side, targetPage1Based);
        const otherSide = side === 'old' ? 'new' : 'old';
        const otherCount = otherSide === 'old' ? oldPageCount : newPageCount;
        if (otherCount > 0) {
          usedSmooth = jumpOne(otherSide, targetPage1Based) || usedSmooth;
        }
        if (usedSmooth) {
          canvasSuppressRef.current = { side: 'both', until: performance.now() + 520 };
          thumbSuppressRef.current = { side: 'both', until: performance.now() + 520 };
        }
      } else {
        canvasSuppressRef.current = { side, until: performance.now() + 120 };
        thumbSuppressRef.current = { side, until: performance.now() + 120 };
        const usedSmooth = jumpOne(side, targetPage1Based);
        if (usedSmooth) {
          canvasSuppressRef.current = { side, until: performance.now() + 520 };
          thumbSuppressRef.current = { side, until: performance.now() + 520 };
        }
      }
      onFlowUpdate();
    },
    [
      ensureSideOffsets,
      syncScroll,
      oldPageCount,
      newPageCount,
      oldColBodyRef,
      newColBodyRef,
      oldPageWrapperRefs,
      newPageWrapperRefs,
      oldThumbRailRef,
      newThumbRailRef,
      setOldPage,
      setNewPage,
      onFlowUpdate,
    ],
  );

  // 6. Ctrl/⌘ + 滚轮缩放（rAF 合并原始 deltaY 后统一走公共 computeWheelZoomNext）
  const handleWheelZoom = useCallback(
    (deltaY: number) => {
      pendingWheelDeltaYRef.current += deltaY;
      if (zoomRafRef.current !== null) return;
      zoomRafRef.current = requestAnimationFrame(() => {
        zoomRafRef.current = null;
        const rawDelta = pendingWheelDeltaYRef.current;
        pendingWheelDeltaYRef.current = 0;
        if (rawDelta !== 0) onWheelZoomRaw(rawDelta);
      });
    },
    [onWheelZoomRaw],
  );

  useEffect(() => {
    return () => {
      if (oldPageRafRef.current !== null) cancelAnimationFrame(oldPageRafRef.current);
      if (newPageRafRef.current !== null) cancelAnimationFrame(newPageRafRef.current);
      if (oldSyncRafRef.current !== null) cancelAnimationFrame(oldSyncRafRef.current);
      if (newSyncRafRef.current !== null) cancelAnimationFrame(newSyncRafRef.current);
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
      if (scrollIdleTimerRef.current !== 0) window.clearTimeout(scrollIdleTimerRef.current);
      if (isScrollingRef.current) {
        isScrollingRef.current = false;
        oldColBodyRef.current?.classList.remove(SCROLLING_CLASS);
        newColBodyRef.current?.classList.remove(SCROLLING_CLASS);
      }
      setPdfScrollBusy(scrollBusyKey, false);
    };
  }, [newColBodyRef, oldColBodyRef, scrollBusyKey]);

  return {
    handleOldColumnScroll,
    handleNewColumnScroll,
    handleOldThumbScroll,
    handleNewThumbScroll,
    scrollToPage,
    handleWheelZoom,
    invalidateOffsets,
  };
}
