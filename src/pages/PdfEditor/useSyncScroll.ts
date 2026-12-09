import { useCallback, useEffect, useRef } from 'react';
import type { PdfThumbnailRailHandle } from '../../components/Pdf';
import { clamp } from './editorHelpers';

interface SuppressWindow {
  side: 'old' | 'new' | 'both' | null;
  until: number;
}

export interface UseSyncScrollOptions {
  syncScroll: boolean;
  oldPageCount: number;
  newPageCount: number;
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  newThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  newPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  setOldPage: React.Dispatch<React.SetStateAction<number>>;
  setNewPage: React.Dispatch<React.SetStateAction<number>>;
  onFlowUpdate: () => void;
  onZoomDelta: (delta: number) => void;
}

/**
 * 全滚动条双向 1:1 齿轮级实时同步：
 * - 拖动左/右主画布纵向滚动条 → 实时按比例同步本侧缩略图横向条；开启同步时同时驱动对侧主画布（纵+横双轴）与对侧缩略图横向条；
 * - 拖动左/右缩略图横向滚动条 → 实时按比例同步本侧主画布纵向滚动条；开启同步时同时驱动对侧缩略图横向条与对侧主画布纵向滚动条；
 * - 点击缩略图或翻页按钮 → 双侧主画布容器局部平滑跳页并显式居中缩略图；
 * - Ctrl/⌘ + 滚轮 → 双栏同步缩放。
 */
export function useSyncScroll({
  syncScroll,
  oldPageCount,
  newPageCount,
  oldColBodyRef,
  newColBodyRef,
  oldThumbRailRef,
  newThumbRailRef,
  oldPageWrapperRefs,
  newPageWrapperRefs,
  setOldPage,
  setNewPage,
  onFlowUpdate,
  onZoomDelta,
}: UseSyncScrollOptions) {
  const canvasSuppressRef = useRef<SuppressWindow>({ side: null, until: 0 });
  const thumbSuppressRef = useRef<SuppressWindow>({ side: null, until: 0 });
  const lastOldPageRef = useRef<number>(1);
  const lastNewPageRef = useRef<number>(1);

  const oldPageRafRef = useRef<number | null>(null);
  const newPageRafRef = useRef<number | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingZoomDeltaRef = useRef<number>(0);

  const isSuppressed = (win: SuppressWindow, side: 'old' | 'new') =>
    (win.side === side || win.side === 'both') && performance.now() < win.until;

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

  const detectVisiblePage = useCallback(
    (
      container: HTMLDivElement | null,
      wrapperMap: Map<number, HTMLDivElement>,
      pageCount: number,
    ): number => {
      if (!container || pageCount <= 0) return 1;
      const cRect = container.getBoundingClientRect();
      const anchorY = cRect.top + Math.min(180, cRect.height * 0.28);
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pageCount; i++) {
        const el = wrapperMap.get(i);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.top <= anchorY && r.bottom >= anchorY) {
          return i + 1;
        }
        const dist = Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx + 1;
    },
    [],
  );

  const scheduleUpdateOldPage = useCallback(() => {
    if (oldPageRafRef.current !== null) return;
    oldPageRafRef.current = requestAnimationFrame(() => {
      oldPageRafRef.current = null;
      if (oldPageCount > 0) {
        const p = detectVisiblePage(
          oldColBodyRef.current,
          oldPageWrapperRefs.current,
          oldPageCount,
        );
        if (p !== lastOldPageRef.current) {
          lastOldPageRef.current = p;
          setOldPage(p);
        }
      }
    });
  }, [oldPageCount, oldColBodyRef, oldPageWrapperRefs, detectVisiblePage, setOldPage]);

  const scheduleUpdateNewPage = useCallback(() => {
    if (newPageRafRef.current !== null) return;
    newPageRafRef.current = requestAnimationFrame(() => {
      newPageRafRef.current = null;
      if (newPageCount > 0) {
        const p = detectVisiblePage(
          newColBodyRef.current,
          newPageWrapperRefs.current,
          newPageCount,
        );
        if (p !== lastNewPageRef.current) {
          lastNewPageRef.current = p;
          setNewPage(p);
        }
      }
    });
  }, [newPageCount, newColBodyRef, newPageWrapperRefs, detectVisiblePage, setNewPage]);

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

  // 1. 滚动左侧主画布 → 实时同步本侧缩略图横向条；开启同步时同步右侧主画布（纵+横）+ 右侧缩略图横向条
  const handleOldColumnScroll = useCallback(() => {
    onFlowUpdate();
    scheduleUpdateOldPage();

    if (isSuppressed(canvasSuppressRef.current, 'old')) return;
    const src = oldColBodyRef.current;
    if (!src) return;

    const srcMaxY = src.scrollHeight - src.clientHeight;
    const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;

    // 无论 syncScroll 开闭，本侧缩略图横向条始终与下方主画布 1:1 实时同步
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
      scheduleUpdateNewPage();
    }
    newThumbRailRef.current?.setScrollRatio(ratioY);
  }, [
    onFlowUpdate,
    scheduleUpdateOldPage,
    scheduleUpdateNewPage,
    syncScroll,
    oldColBodyRef,
    newColBodyRef,
    oldThumbRailRef,
    newThumbRailRef,
  ]);

  // 2. 滚动右侧主画布 → 实时同步本侧缩略图横向条；开启同步时同步左侧主画布（纵+横）+ 左侧缩略图横向条
  const handleNewColumnScroll = useCallback(() => {
    onFlowUpdate();
    scheduleUpdateNewPage();

    if (isSuppressed(canvasSuppressRef.current, 'new')) return;
    const src = newColBodyRef.current;
    if (!src) return;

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
      scheduleUpdateOldPage();
    }
    oldThumbRailRef.current?.setScrollRatio(ratioY);
  }, [
    onFlowUpdate,
    scheduleUpdateOldPage,
    scheduleUpdateNewPage,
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
        const el = map.get(safeP - 1);

        let targetTop: number | null = null;
        if (container && el) {
          const containerRect = container.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          targetTop = Math.max(0, container.scrollTop + (elRect.top - containerRect.top) - 12);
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
          oldThumbRailRef.current?.scrollToPage(safeP - 1, behavior);
        } else {
          lastNewPageRef.current = safeP;
          setNewPage(safeP);
          newThumbRailRef.current?.scrollToPage(safeP - 1, behavior);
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
        // 先预挂短抑制窗，实际有 smooth 再拉长到 520ms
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

  // 6. Ctrl/⌘ + 滚轮缩放（区分 macOS 触控板双指捏合小幅 deltaY 与鼠标滚轮离散刻度）
  const handleWheelZoom = useCallback(
    (deltaY: number) => {
      const step =
        Math.abs(deltaY) < 40
          ? clamp(-deltaY * 0.6, -8, 8)
          : deltaY < 0
            ? 10
            : -10;
      pendingZoomDeltaRef.current += step;
      if (zoomRafRef.current !== null) return;
      zoomRafRef.current = requestAnimationFrame(() => {
        zoomRafRef.current = null;
        const delta = Math.round(pendingZoomDeltaRef.current);
        pendingZoomDeltaRef.current = 0;
        if (delta !== 0) onZoomDelta(delta);
      });
    },
    [onZoomDelta],
  );

  useEffect(() => {
    return () => {
      if (oldPageRafRef.current !== null) cancelAnimationFrame(oldPageRafRef.current);
      if (newPageRafRef.current !== null) cancelAnimationFrame(newPageRafRef.current);
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
    };
  }, []);

  return {
    handleOldColumnScroll,
    handleNewColumnScroll,
    handleOldThumbScroll,
    handleNewThumbScroll,
    scrollToPage,
    handleWheelZoom,
  };
}
