import { useCallback, useEffect, useRef } from 'react';
import type { PdfThumbnailRailHandle } from '../../components/Pdf';

interface UseBatchSyncScrollArgs {
  orderNo: string | undefined;
  hasTarget: boolean;
  hasRepaired: boolean;
  repairedPageIndices: number[];
  syncScroll: boolean;
  onActivePageChange: (pageIndex: number) => void;
}

interface MainSuppressState {
  until: number;
  top: number;
  left: number;
  isSmooth: boolean;
}

interface ThumbSuppressState {
  until: number;
  ratio: number;
}

export type JumpSide = 'left' | 'right' | 'both';

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function useBatchSyncScroll({
  orderNo,
  hasTarget,
  hasRepaired,
  repairedPageIndices,
  syncScroll,
  onActivePageChange,
}: UseBatchSyncScrollArgs) {
  const leftMainRef = useRef<HTMLDivElement | null>(null);
  const rightMainRef = useRef<HTMLDivElement | null>(null);
  const leftThumbRef = useRef<PdfThumbnailRailHandle | null>(null);
  const rightThumbRef = useRef<PdfThumbnailRailHandle | null>(null);
  const leftPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const rightPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  const leftMainSupRef = useRef<MainSuppressState>({ until: 0, top: 0, left: 0, isSmooth: false });
  const rightMainSupRef = useRef<MainSuppressState>({ until: 0, top: 0, left: 0, isSmooth: false });
  const leftThumbSupRef = useRef<ThumbSuppressState>({ until: 0, ratio: 0 });
  const rightThumbSupRef = useRef<ThumbSuppressState>({ until: 0, ratio: 0 });
  const activeRafRef = useRef<number | null>(null);
  const prevActivePageRef = useRef(0);

  // 用户手动交互时立即解除该侧程序化滚动抑制，确保随时跟手
  useEffect(() => {
    const leftMain = leftMainRef.current;
    const rightMain = rightMainRef.current;
    const leftThumbEl = leftThumbRef.current?.getScrollElement() ?? null;
    const rightThumbEl = rightThumbRef.current?.getScrollElement() ?? null;

    const unlockLeftMain = () => { leftMainSupRef.current.until = 0; };
    const unlockRightMain = () => { rightMainSupRef.current.until = 0; };
    const unlockLeftThumb = () => { leftThumbSupRef.current.until = 0; };
    const unlockRightThumb = () => { rightThumbSupRef.current.until = 0; };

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

    bind(leftMain, unlockLeftMain);
    bind(rightMain, unlockRightMain);
    bind(leftThumbEl, unlockLeftThumb);
    bind(rightThumbEl, unlockRightThumb);

    return () => {
      unbind(leftMain, unlockLeftMain);
      unbind(rightMain, unlockRightMain);
      unbind(leftThumbEl, unlockLeftThumb);
      unbind(rightThumbEl, unlockRightThumb);
    };
  }, [orderNo, hasTarget, hasRepaired]);

  const scheduleDetectVisiblePage = useCallback(
    (src: HTMLDivElement, srcPageMap: Map<number, HTMLDivElement>) => {
      if (activeRafRef.current !== null) return;
      activeRafRef.current = requestAnimationFrame(() => {
        activeRafRef.current = null;
        const srcRect = src.getBoundingClientRect();
        const anchorY = srcRect.top + Math.min(160, srcRect.height * 0.28);
        let bestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        srcPageMap.forEach((el, idx) => {
          const r = el.getBoundingClientRect();
          if (r.top <= anchorY && r.bottom >= anchorY) {
            bestIdx = idx;
            bestDist = 0;
            return;
          }
          const d = Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
        });
        if (bestIdx !== prevActivePageRef.current) {
          prevActivePageRef.current = bestIdx;
          onActivePageChange(bestIdx);
        }
      });
    },
    [onActivePageChange],
  );

  const scrollPaneToPage = useCallback(
    (
      paneEl: HTMLDivElement | null,
      pageMap: Map<number, HTMLDivElement>,
      pageIndex: number,
      behavior: ScrollBehavior,
      suppressRef: React.MutableRefObject<MainSuppressState>,
    ) => {
      if (!paneEl) return;
      const targetEl = pageMap.get(pageIndex);
      if (!targetEl) return;
      const paneRect = paneEl.getBoundingClientRect();
      const elRect = targetEl.getBoundingClientRect();
      const top = Math.max(0, paneEl.scrollTop + (elRect.top - paneRect.top) - 10);
      const isSmooth = behavior === 'smooth';
      suppressRef.current = {
        until: Date.now() + (isSmooth ? 650 : 120),
        top,
        left: paneEl.scrollLeft,
        isSmooth,
      };
      paneEl.scrollTo({ top, behavior });
    },
    [],
  );

  const jumpToPage = useCallback(
    (pageIndex: number, side: JumpSide = 'both', behavior: ScrollBehavior = 'smooth') => {
      prevActivePageRef.current = pageIndex;
      onActivePageChange(pageIndex);

      const moveLeft = syncScroll || side === 'both' || side === 'left';
      const moveRight = syncScroll || side === 'both' || side === 'right';
      const supMs = behavior === 'smooth' ? 650 : 120;

      if (moveLeft) {
        scrollPaneToPage(leftMainRef.current, leftPageElsRef.current, pageIndex, behavior, leftMainSupRef);
        leftThumbSupRef.current = { until: Date.now() + supMs, ratio: -1 };
        leftThumbRef.current?.scrollToPage(pageIndex, behavior);
      }
      if (moveRight) {
        scrollPaneToPage(rightMainRef.current, rightPageElsRef.current, pageIndex, behavior, rightMainSupRef);
        rightThumbSupRef.current = { until: Date.now() + supMs, ratio: -1 };
        rightThumbRef.current?.scrollToPage(pageIndex, behavior);
      }
    },
    [onActivePageChange, scrollPaneToPage, syncScroll],
  );

  useEffect(() => {
    if (!hasTarget) return;
    const firstRepaired = repairedPageIndices[0] ?? 0;
    prevActivePageRef.current = firstRepaired;
    onActivePageChange(firstRepaired);
    const raf = requestAnimationFrame(() => {
      scrollPaneToPage(leftMainRef.current, leftPageElsRef.current, firstRepaired, 'auto', leftMainSupRef);
      scrollPaneToPage(rightMainRef.current, rightPageElsRef.current, firstRepaired, 'auto', rightMainSupRef);
      leftThumbSupRef.current = { until: Date.now() + 60, ratio: -1 };
      rightThumbSupRef.current = { until: Date.now() + 60, ratio: -1 };
      leftThumbRef.current?.scrollToPage(firstRepaired, 'auto');
      rightThumbRef.current?.scrollToPage(firstRepaired, 'auto');
    });
    return () => cancelAnimationFrame(raf);
  }, [orderNo, hasTarget, repairedPageIndices, onActivePageChange, scrollPaneToPage]);

  useEffect(() => () => {
    if (activeRafRef.current !== null) cancelAnimationFrame(activeRafRef.current);
  }, []);

  // 主画布滚动 → 1:1 按比例驱动本侧缩略图横向条（+ 开启同步时驱动对侧主画布纵横双轴与对侧缩略图）
  const syncMainFromSide = useCallback(
    (side: 'left' | 'right') => {
      const src = side === 'left' ? leftMainRef.current : rightMainRef.current;
      const dst = side === 'left' ? rightMainRef.current : leftMainRef.current;
      const srcSup = side === 'left' ? leftMainSupRef : rightMainSupRef;
      const dstSup = side === 'left' ? rightMainSupRef : leftMainSupRef;
      const srcThumb = side === 'left' ? leftThumbRef.current : rightThumbRef.current;
      const dstThumb = side === 'left' ? rightThumbRef.current : leftThumbRef.current;
      const srcThumbSup = side === 'left' ? leftThumbSupRef : rightThumbSupRef;
      const dstThumbSup = side === 'left' ? rightThumbSupRef : leftThumbSupRef;
      const srcPageMap = side === 'left' ? leftPageElsRef.current : rightPageElsRef.current;
      if (!src) return;

      const sup = srcSup.current;
      if (Date.now() < sup.until) {
        if (sup.isSmooth) {
          if (Math.abs(src.scrollTop - sup.top) <= 2) sup.until = 0;
          return;
        }
        if (Math.abs(src.scrollTop - sup.top) <= 2 && Math.abs(src.scrollLeft - sup.left) <= 2) {
          sup.until = 0;
          return;
        }
      }

      const maxTopSrc = Math.max(0, src.scrollHeight - src.clientHeight);
      const ratioY = maxTopSrc > 0 ? clamp01(src.scrollTop / maxTopSrc) : 0;

      // 无论是否开启双栏同步，本侧缩略图横向条均实时跟手同步
      if (srcThumb) {
        srcThumbSup.current = { until: Date.now() + 120, ratio: ratioY };
        srcThumb.setScrollRatio(ratioY);
      }

      if (syncScroll) {
        if (dst) {
          const maxTopDst = Math.max(0, dst.scrollHeight - dst.clientHeight);
          const targetTop = ratioY * maxTopDst;
          const maxLeftSrc = Math.max(0, src.scrollWidth - src.clientWidth);
          const maxLeftDst = Math.max(0, dst.scrollWidth - dst.clientWidth);
          const ratioX = maxLeftSrc > 0 ? clamp01(src.scrollLeft / maxLeftSrc) : 0;
          const targetLeft = ratioX * maxLeftDst;

          const needTop = Math.abs(dst.scrollTop - targetTop) > 1;
          const needLeft = Math.abs(dst.scrollLeft - targetLeft) > 1;
          if (needTop || needLeft) {
            dstSup.current = { until: Date.now() + 120, top: targetTop, left: targetLeft, isSmooth: false };
            if (needTop) dst.scrollTop = targetTop;
            if (needLeft) dst.scrollLeft = targetLeft;
          }
        }
        if (dstThumb) {
          dstThumbSup.current = { until: Date.now() + 120, ratio: ratioY };
          dstThumb.setScrollRatio(ratioY);
        }
      }

      scheduleDetectVisiblePage(src, srcPageMap);
    },
    [scheduleDetectVisiblePage, syncScroll],
  );

  // 拖动缩略图横向滚动条 → 1:1 按比例驱动本侧主画布纵向滚动（+ 开启同步时驱动对侧缩略图与对侧主画布）
  const handleThumbScroll = useCallback(
    (side: 'left' | 'right', rawRatio: number) => {
      const ratio = clamp01(rawRatio);
      const srcThumbSup = side === 'left' ? leftThumbSupRef : rightThumbSupRef;
      const dstThumbSup = side === 'left' ? rightThumbSupRef : leftThumbSupRef;
      const dstThumb = side === 'left' ? rightThumbRef.current : leftThumbRef.current;
      const srcMain = side === 'left' ? leftMainRef.current : rightMainRef.current;
      const dstMain = side === 'left' ? rightMainRef.current : leftMainRef.current;
      const srcMainSup = side === 'left' ? leftMainSupRef : rightMainSupRef;
      const dstMainSup = side === 'left' ? rightMainSupRef : leftMainSupRef;
      const srcPageMap = side === 'left' ? leftPageElsRef.current : rightPageElsRef.current;

      const sup = srcThumbSup.current;
      if (Date.now() < sup.until) {
        if (sup.ratio < 0) return; // smooth jumpToPage 期间静默
        if (Math.abs(ratio - sup.ratio) <= 0.025) {
          sup.until = 0;
          return;
        }
      }

      // 无论 syncScroll 是否开启，拖动本侧缩略图都实时驱动本侧主画布纵向滚动
      if (srcMain) {
        const maxTop = Math.max(0, srcMain.scrollHeight - srcMain.clientHeight);
        const targetTop = ratio * maxTop;
        if (Math.abs(srcMain.scrollTop - targetTop) > 1) {
          srcMainSup.current = { until: Date.now() + 120, top: targetTop, left: srcMain.scrollLeft, isSmooth: false };
          srcMain.scrollTop = targetTop;
        }
        scheduleDetectVisiblePage(srcMain, srcPageMap);
      }

      if (syncScroll) {
        if (dstThumb) {
          dstThumbSup.current = { until: Date.now() + 120, ratio };
          dstThumb.setScrollRatio(ratio);
        }
        if (dstMain) {
          const maxTopDst = Math.max(0, dstMain.scrollHeight - dstMain.clientHeight);
          const targetDstTop = ratio * maxTopDst;
          if (Math.abs(dstMain.scrollTop - targetDstTop) > 1) {
            dstMainSup.current = { until: Date.now() + 120, top: targetDstTop, left: dstMain.scrollLeft, isSmooth: false };
            dstMain.scrollTop = targetDstTop;
          }
        }
      }
    },
    [scheduleDetectVisiblePage, syncScroll],
  );

  const registerLeftPage = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) leftPageElsRef.current.set(idx, el);
    else leftPageElsRef.current.delete(idx);
  }, []);

  const registerRightPage = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) rightPageElsRef.current.set(idx, el);
    else rightPageElsRef.current.delete(idx);
  }, []);

  return {
    leftMainRef,
    rightMainRef,
    leftThumbRef,
    rightThumbRef,
    jumpToPage,
    syncMainFromSide,
    handleThumbScroll,
    registerLeftPage,
    registerRightPage,
  };
}
