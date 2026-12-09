import { useCallback, useEffect, useId, useRef } from 'react';
import {
  findPdfPageIndexByAnchor,
  type PdfPageOffsetEntry,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { setPdfScrollBusy } from '../../lib/pdfEngine';
import { clamp } from './editorHelpers';

/**
 * 精确目标像素回声守卫（彻底替代 120ms 时间盲锁）：
 * - 程序同步写入从动容器 `scrollTop / scrollLeft` 后立即读回浏览器量化后的精确像素落点值；
 * - 从动容器收到 `onScroll` 时单次比对并立即清空：误差 `<= 2px` 视为程序回声忽略反向回推；
 *   误差 `> 2px` 说明用户直接抓住了该容器的原生滚动条滑块主动拖动，0ms 立即放行反向同步其余 3 条进度条！
 */
interface CanvasEchoGuard {
  expectedTop: number | null;
  expectedLeft: number | null;
  writtenAt: number;
  smoothUntil: number;
  smoothTargetTop: number;
}

function createEchoGuard(): CanvasEchoGuard {
  return {
    expectedTop: null,
    expectedLeft: null,
    writtenAt: 0,
    smoothUntil: 0,
    smoothTargetTop: 0,
  };
}

const SCROLLING_CLASS = 'pdf-pane-scrolling';
const CURRENT_PAGE_CLASS = 'is-current-page';
const SCROLL_IDLE_MS = 120;
const ECHO_FRESH_WINDOW_MS = 160;

export interface UseSyncScrollOptions {
  syncScroll: boolean;
  oldPage: number;
  newPage: number;
  oldPageCount: number;
  newPageCount: number;
  layoutKey?: string | number;
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  newThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  newPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  oldPageLabelRef: React.RefObject<HTMLElement | null>;
  newPageLabelRef: React.RefObject<HTMLElement | null>;
  setOldPage: React.Dispatch<React.SetStateAction<number>>;
  setNewPage: React.Dispatch<React.SetStateAction<number>>;
  onFlowUpdate: () => void;
  onWheelZoomRaw: (deltaY: number) => void;
}

/**
 * 4 条原生滚动进度条（左主画布 + 右主画布 + 左缩略图条 + 右缩略图条）双向 0% ~ 100% 齿轮级同帧同步引擎：
 * 1. 同帧零回流跨栏同步：缓存左右主画布的 `maxScrollY / maxScrollX`，在主动侧 `onScroll` 同一帧内直接完成比例换算
 *    并写入从动侧 `scrollTop / scrollLeft` 与左右 `thumbRail.setScrollRatio(ratioY)`，消除跨 `rAF` 的 1 帧追赶滞后；
 *    不同页数单据（如老单 18 页、新单 6 页）按 `0% ~ 100%` 比例同步推进并同时到底比对末页签字页。
 * 2. 精确目标像素去回声：单次消费程序写入期望像素，彻底解决拖动原生滚动条滑块被时间窗口盲锁吞掉的死锁问题。
 * 3. 连续滚动期 0 次 React `setState`：跨页时在合并 `rAF` 内直接更新栏头页码单 TextNode、单页 `.is-current-page`
 *    与缩略图 `setActivePageDom` `.is-active` 高亮框；停滚（`120ms` 定时器或原生 `scrollend`）一次性落盘 React state。
 */
export function useSyncScroll({
  syncScroll,
  oldPage,
  newPage,
  oldPageCount,
  newPageCount,
  layoutKey,
  oldColBodyRef,
  newColBodyRef,
  oldThumbRailRef,
  newThumbRailRef,
  oldPageWrapperRefs,
  newPageWrapperRefs,
  oldPageLabelRef,
  newPageLabelRef,
  setOldPage,
  setNewPage,
  onFlowUpdate,
  onWheelZoomRaw,
}: UseSyncScrollOptions) {
  const reactId = useId();
  const scrollBusyKey = `editor-sync-${reactId}`;

  const oldGuardRef = useRef<CanvasEchoGuard>(createEchoGuard());
  const newGuardRef = useRef<CanvasEchoGuard>(createEchoGuard());

  const lastOldPageRef = useRef<number>(oldPage);
  const lastNewPageRef = useRef<number>(newPage);
  const domActiveOldIdxRef = useRef<number>(oldPage - 1);
  const domActiveNewIdxRef = useRef<number>(newPage - 1);
  const lastActiveSideRef = useRef<'old' | 'new'>('new');

  const syncScrollRef = useRef<boolean>(syncScroll);
  syncScrollRef.current = syncScroll;
  const oldPageCountRef = useRef<number>(oldPageCount);
  const newPageCountRef = useRef<number>(newPageCount);
  oldPageCountRef.current = oldPageCount;
  newPageCountRef.current = newPageCount;

  // 缓存左右主画布的最大可滚动范围（仅缓存 > 0 的有效值，<= 0 时按需实时测量，避免首次挂载 0 值锁死）
  const oldMaxYRef = useRef<number>(-1);
  const oldMaxXRef = useRef<number>(-1);
  const newMaxYRef = useRef<number>(-1);
  const newMaxXRef = useRef<number>(-1);

  const oldOffsetsRef = useRef<PdfPageOffsetEntry[]>([]);
  const newOffsetsRef = useRef<PdfPageOffsetEntry[]>([]);
  const oldOffsetsDirtyRef = useRef<boolean>(true);
  const newOffsetsDirtyRef = useRef<boolean>(true);
  const oldScrollHeightRef = useRef<number>(-1);
  const newScrollHeightRef = useRef<number>(-1);

  const frameRafRef = useRef<number | null>(null);
  const pendingCheckOldRef = useRef<boolean>(false);
  const pendingCheckNewRef = useRef<boolean>(false);
  const zoomRafRef = useRef<number | null>(null);
  const pendingWheelDeltaYRef = useRef<number>(0);

  const isScrollingRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<number>(0);

  const measureSideExtents = useCallback(
    (side: 'old' | 'new', el: HTMLDivElement | null) => {
      const maxYRef = side === 'old' ? oldMaxYRef : newMaxYRef;
      const maxXRef = side === 'old' ? oldMaxXRef : newMaxXRef;
      if (!el) {
        maxYRef.current = -1;
        maxXRef.current = -1;
        return;
      }
      const my = Math.max(0, el.scrollHeight - el.clientHeight);
      const mx = Math.max(0, el.scrollWidth - el.clientWidth);
      maxYRef.current = my > 0 ? my : -1;
      maxXRef.current = mx > 0 ? mx : -1;
    },
    [],
  );

  const getMaxScrollY = useCallback(
    (side: 'old' | 'new', el: HTMLDivElement, forceLive = false): number => {
      const cacheRef = side === 'old' ? oldMaxYRef : newMaxYRef;
      if (forceLive || cacheRef.current <= 0 || el.scrollTop > cacheRef.current + 1) {
        const measured = Math.max(0, el.scrollHeight - el.clientHeight);
        cacheRef.current = measured > 0 ? measured : -1;
        return measured;
      }
      return cacheRef.current;
    },
    [],
  );

  const getMaxScrollX = useCallback(
    (side: 'old' | 'new', el: HTMLDivElement, forceLive = false): number => {
      const cacheRef = side === 'old' ? oldMaxXRef : newMaxXRef;
      if (forceLive || cacheRef.current <= 0 || el.scrollLeft > cacheRef.current + 1) {
        const measured = Math.max(0, el.scrollWidth - el.clientWidth);
        cacheRef.current = measured > 0 ? measured : -1;
        return measured;
      }
      return cacheRef.current;
    },
    [],
  );

  /** 直接更新栏头页码单个 TextNode 的 nodeValue，与 React 19 Fiber 100% 兼容且零重排 */
  const writePageLabelDom = useCallback(
    (side: 'old' | 'new', page1Based: number, totalPages: number) => {
      const el = side === 'old' ? oldPageLabelRef.current : newPageLabelRef.current;
      if (!el || totalPages <= 0) return;
      const nextText = `${page1Based}/${totalPages}`;
      const first = el.firstChild;
      if (first && first.nodeType === Node.TEXT_NODE && first.nextSibling === null) {
        if (first.nodeValue !== nextText) {
          first.nodeValue = nextText;
        }
      } else if (el.textContent !== nextText) {
        el.textContent = nextText;
      }
    },
    [newPageLabelRef, oldPageLabelRef],
  );

  /** 直接切换单页外层容器 `.is-current-page` 与缩略图项 `.is-active` DOM class */
  const writeCurrentPageClassDom = useCallback(
    (side: 'old' | 'new', page1Based: number, fullSweep = false) => {
      const map = side === 'old' ? oldPageWrapperRefs.current : newPageWrapperRefs.current;
      const activeIdxRef = side === 'old' ? domActiveOldIdxRef : domActiveNewIdxRef;
      const thumbRail = side === 'old' ? oldThumbRailRef.current : newThumbRailRef.current;
      const nextIdx = page1Based - 1;

      if (fullSweep) {
        map.forEach((el, idx) => {
          if (idx === nextIdx) {
            if (!el.classList.contains(CURRENT_PAGE_CLASS)) {
              el.classList.add(CURRENT_PAGE_CLASS);
            }
          } else if (el.classList.contains(CURRENT_PAGE_CLASS)) {
            el.classList.remove(CURRENT_PAGE_CLASS);
          }
        });
      } else {
        const prevIdx = activeIdxRef.current;
        if (prevIdx !== nextIdx && prevIdx >= 0) {
          map.get(prevIdx)?.classList.remove(CURRENT_PAGE_CLASS);
        }
        const nextEl = map.get(nextIdx);
        if (nextEl && !nextEl.classList.contains(CURRENT_PAGE_CLASS)) {
          nextEl.classList.add(CURRENT_PAGE_CLASS);
        }
      }
      activeIdxRef.current = nextIdx;
      thumbRail?.setActivePageDom(nextIdx, false);
    },
    [newPageWrapperRefs, newThumbRailRef, oldPageWrapperRefs, oldThumbRailRef],
  );

  /** 连续滚动期跨页反馈：仅更新 ref + 栏头文本 + 单页标头高亮 + 缩略图高亮框（0 次 React setState） */
  const updateLivePageDuringScroll = useCallback(
    (side: 'old' | 'new', nextPage1Based: number) => {
      const total = side === 'old' ? oldPageCountRef.current : newPageCountRef.current;
      if (total <= 0) return;
      const safeP = clamp(nextPage1Based, 1, total);
      const lastRef = side === 'old' ? lastOldPageRef : lastNewPageRef;
      if (safeP === lastRef.current) return;
      lastRef.current = safeP;
      writePageLabelDom(side, safeP, total);
      writeCurrentPageClassDom(side, safeP, false);
    },
    [writeCurrentPageClassDom, writePageLabelDom],
  );

  /** 显式交互（点击翻页按钮、点击缩略图）：立即更新 DOM 与 React state */
  const commitPageImmediately = useCallback(
    (side: 'old' | 'new', nextPage1Based: number) => {
      const total = side === 'old' ? oldPageCountRef.current : newPageCountRef.current;
      const safeP = total > 0 ? clamp(nextPage1Based, 1, total) : 1;
      if (side === 'old') {
        lastOldPageRef.current = safeP;
        if (total > 0) {
          writePageLabelDom('old', safeP, total);
          writeCurrentPageClassDom('old', safeP, false);
        }
        setOldPage(safeP);
      } else {
        lastNewPageRef.current = safeP;
        if (total > 0) {
          writePageLabelDom('new', safeP, total);
          writeCurrentPageClassDom('new', safeP, false);
        }
        setNewPage(safeP);
      }
    },
    [setNewPage, setOldPage, writeCurrentPageClassDom, writePageLabelDom],
  );

  // 非滚动期响应外部 React state 变化（如重新加载单据重置页码或增删页）校准 ref 与 DOM class
  useEffect(() => {
    if (isScrollingRef.current) return;
    lastOldPageRef.current = oldPage;
    if (oldPageCount > 0) {
      writePageLabelDom('old', oldPage, oldPageCount);
      writeCurrentPageClassDom('old', oldPage, true);
    }
  }, [oldPage, oldPageCount, writeCurrentPageClassDom, writePageLabelDom]);

  useEffect(() => {
    if (isScrollingRef.current) return;
    lastNewPageRef.current = newPage;
    if (newPageCount > 0) {
      writePageLabelDom('new', newPage, newPageCount);
      writeCurrentPageClassDom('new', newPage, true);
    }
  }, [newPage, newPageCount, writeCurrentPageClassDom, writePageLabelDom]);

  const invalidateOffsets = useCallback((side?: 'old' | 'new') => {
    if (!side || side === 'old') {
      oldOffsetsDirtyRef.current = true;
      oldMaxYRef.current = -1;
      oldMaxXRef.current = -1;
    }
    if (!side || side === 'new') {
      newOffsetsDirtyRef.current = true;
      newMaxYRef.current = -1;
      newMaxXRef.current = -1;
    }
  }, []);

  useEffect(() => {
    invalidateOffsets();
    const rafId = requestAnimationFrame(() => {
      measureSideExtents('old', oldColBodyRef.current);
      measureSideExtents('new', newColBodyRef.current);
    });
    return () => cancelAnimationFrame(rafId);
  }, [oldPageCount, newPageCount, layoutKey, invalidateOffsets, measureSideExtents, oldColBodyRef, newColBodyRef]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      oldOffsetsDirtyRef.current = true;
      newOffsetsDirtyRef.current = true;
      measureSideExtents('old', oldColBodyRef.current);
      measureSideExtents('new', newColBodyRef.current);
    });
    if (oldColBodyRef.current) ro.observe(oldColBodyRef.current);
    if (newColBodyRef.current) ro.observe(newColBodyRef.current);
    const oldFirst = oldPageWrapperRefs.current.get(0);
    const oldLast = oldPageWrapperRefs.current.get(Math.max(0, oldPageCount - 1));
    const newFirst = newPageWrapperRefs.current.get(0);
    const newLast = newPageWrapperRefs.current.get(Math.max(0, newPageCount - 1));
    if (oldFirst) ro.observe(oldFirst);
    if (oldLast && oldLast !== oldFirst) ro.observe(oldLast);
    if (newFirst) ro.observe(newFirst);
    if (newLast && newLast !== newFirst) ro.observe(newLast);
    return () => ro.disconnect();
  }, [
    oldColBodyRef,
    newColBodyRef,
    oldPageWrapperRefs,
    newPageWrapperRefs,
    oldPageCount,
    newPageCount,
    layoutKey,
    measureSideExtents,
  ]);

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
      measureSideExtents(side, container);
      return entries;
    },
    [measureSideExtents, newPageWrapperRefs, oldPageWrapperRefs],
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

  const applyScrollingDomClass = useCallback(
    (active: boolean) => {
      const toggle = (el: HTMLElement | null) => {
        if (!el) return;
        if (active) el.classList.add(SCROLLING_CLASS);
        else el.classList.remove(SCROLLING_CLASS);
      };
      toggle(oldColBodyRef.current);
      toggle(newColBodyRef.current);
    },
    [newColBodyRef, oldColBodyRef],
  );

  /** 合并调度单帧 rAF：仅负责二分页码检测 + DOM 高亮更新 + SVG 流光连线纯算术重绘（0 次 React setState） */
  const schedulePageAndFlowRaf = useCallback(
    (checkOld: boolean, checkNew: boolean) => {
      if (checkOld) pendingCheckOldRef.current = true;
      if (checkNew) pendingCheckNewRef.current = true;
      if (frameRafRef.current !== null) return;
      frameRafRef.current = requestAnimationFrame(() => {
        frameRafRef.current = null;
        const doOld = pendingCheckOldRef.current;
        const doNew = pendingCheckNewRef.current;
        pendingCheckOldRef.current = false;
        pendingCheckNewRef.current = false;

        onFlowUpdate();

        const now = performance.now();
        if (doOld && oldPageCountRef.current > 0 && now >= oldGuardRef.current.smoothUntil) {
          const p = detectVisiblePage('old', oldColBodyRef.current, oldPageCountRef.current);
          updateLivePageDuringScroll('old', p);
        }
        if (doNew && newPageCountRef.current > 0 && now >= newGuardRef.current.smoothUntil) {
          const p = detectVisiblePage('new', newColBodyRef.current, newPageCountRef.current);
          updateLivePageDuringScroll('new', p);
        }
      });
    },
    [detectVisiblePage, newColBodyRef, oldColBodyRef, onFlowUpdate, updateLivePageDuringScroll],
  );

  /** 滚动停稳收尾（由 120ms 定时器或原生 scrollend 触发）：移除滚动隔离 class 并一次性将最新页码落盘到 React state */
  const finishScrollingActivity = useCallback(() => {
    if (scrollIdleTimerRef.current !== 0) {
      window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = 0;
    }
    if (!isScrollingRef.current) return;

    const now = performance.now();
    if (frameRafRef.current !== null) {
      if (
        pendingCheckOldRef.current &&
        oldPageCountRef.current > 0 &&
        now >= oldGuardRef.current.smoothUntil
      ) {
        updateLivePageDuringScroll(
          'old',
          detectVisiblePage('old', oldColBodyRef.current, oldPageCountRef.current),
        );
      }
      if (
        pendingCheckNewRef.current &&
        newPageCountRef.current > 0 &&
        now >= newGuardRef.current.smoothUntil
      ) {
        updateLivePageDuringScroll(
          'new',
          detectVisiblePage('new', newColBodyRef.current, newPageCountRef.current),
        );
      }
    }

    isScrollingRef.current = false;
    applyScrollingDomClass(false);
    setPdfScrollBusy(scrollBusyKey, false);

    if (oldPageCountRef.current > 0) {
      setOldPage(clamp(lastOldPageRef.current, 1, oldPageCountRef.current));
    }
    if (newPageCountRef.current > 0) {
      setNewPage(clamp(lastNewPageRef.current, 1, newPageCountRef.current));
    }
  }, [
    applyScrollingDomClass,
    detectVisiblePage,
    newColBodyRef,
    oldColBodyRef,
    scrollBusyKey,
    setNewPage,
    setOldPage,
    updateLivePageDuringScroll,
  ]);

  const clearScrollingWithoutStateCommit = useCallback(() => {
    if (scrollIdleTimerRef.current !== 0) {
      window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = 0;
    }
    if (isScrollingRef.current) {
      isScrollingRef.current = false;
      applyScrollingDomClass(false);
      setPdfScrollBusy(scrollBusyKey, false);
    }
  }, [applyScrollingDomClass, scrollBusyKey]);

  const markScrollingActivity = useCallback(() => {
    if (!isScrollingRef.current) {
      isScrollingRef.current = true;
      applyScrollingDomClass(true);
      setPdfScrollBusy(scrollBusyKey, true);
    }
    if (scrollIdleTimerRef.current !== 0) {
      window.clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = window.setTimeout(finishScrollingActivity, SCROLL_IDLE_MS);
  }, [applyScrollingDomClass, finishScrollingActivity, scrollBusyKey]);

  // 用户主动触碰画布或缩略图条时立即打断任何 smooth 动画锁，并在原生 scrollend 时即时落盘页码
  useEffect(() => {
    const oldEl = oldColBodyRef.current;
    const newEl = newColBodyRef.current;
    const oldThumbEl = oldThumbRailRef.current?.getScrollElement() ?? null;
    const newThumbEl = newThumbRailRef.current?.getScrollElement() ?? null;

    const unlockOld = () => {
      lastActiveSideRef.current = 'old';
      oldGuardRef.current.smoothUntil = 0;
      oldGuardRef.current.expectedTop = null;
      oldGuardRef.current.expectedLeft = null;
    };
    const unlockNew = () => {
      lastActiveSideRef.current = 'new';
      newGuardRef.current.smoothUntil = 0;
      newGuardRef.current.expectedTop = null;
      newGuardRef.current.expectedLeft = null;
    };
    const touchOldThumb = () => {
      lastActiveSideRef.current = 'old';
    };
    const touchNewThumb = () => {
      lastActiveSideRef.current = 'new';
    };

    const onScrollEndOld = () => {
      oldGuardRef.current.smoothUntil = 0;
      finishScrollingActivity();
    };
    const onScrollEndNew = () => {
      newGuardRef.current.smoothUntil = 0;
      finishScrollingActivity();
    };
    const onScrollEndThumb = () => {
      finishScrollingActivity();
    };

    const bind = (el: HTMLElement | null, onInput: () => void, onEnd: () => void) => {
      el?.addEventListener('pointerdown', onInput, { passive: true });
      el?.addEventListener('wheel', onInput, { passive: true });
      el?.addEventListener('touchstart', onInput, { passive: true });
      el?.addEventListener('scrollend', onEnd, { passive: true });
    };
    const unbind = (el: HTMLElement | null, onInput: () => void, onEnd: () => void) => {
      el?.removeEventListener('pointerdown', onInput);
      el?.removeEventListener('wheel', onInput);
      el?.removeEventListener('touchstart', onInput);
      el?.removeEventListener('scrollend', onEnd);
    };

    bind(oldEl, unlockOld, onScrollEndOld);
    bind(newEl, unlockNew, onScrollEndNew);
    bind(oldThumbEl, touchOldThumb, onScrollEndThumb);
    bind(newThumbEl, touchNewThumb, onScrollEndThumb);
    return () => {
      unbind(oldEl, unlockOld, onScrollEndOld);
      unbind(newEl, unlockNew, onScrollEndNew);
      unbind(oldThumbEl, touchOldThumb, onScrollEndThumb);
      unbind(newThumbEl, touchNewThumb, onScrollEndThumb);
    };
  }, [
    oldColBodyRef,
    newColBodyRef,
    oldThumbRailRef,
    newThumbRailRef,
    oldPageCount,
    newPageCount,
    finishScrollingActivity,
  ]);

  /** 向目标主画布同步写入归一化纵向/横向位置，并记录浏览器量化后的精确回声像素值 */
  const writeProgrammaticCanvasPos = useCallback(
    (
      dstSide: 'old' | 'new',
      dst: HTMLDivElement | null,
      ratioY: number | null,
      ratioX: number | null,
    ) => {
      if (!dst) return;
      const guard = dstSide === 'old' ? oldGuardRef.current : newGuardRef.current;
      let wroteTop: number | null = null;
      let wroteLeft: number | null = null;

      if (ratioY !== null) {
        const clampedY = clamp(ratioY, 0, 1);
        const dstMaxY = getMaxScrollY(dstSide, dst, clampedY >= 0.999);
        if (dstMaxY > 0) {
          const nextTop = clampedY * dstMaxY;
          if (Math.abs(dst.scrollTop - nextTop) > 0.5) {
            guard.smoothUntil = 0;
            dst.scrollTop = nextTop;
            wroteTop = dst.scrollTop;
          }
        }
      }

      if (ratioX !== null) {
        const clampedX = clamp(ratioX, 0, 1);
        const dstMaxX = getMaxScrollX(dstSide, dst, clampedX >= 0.999);
        if (dstMaxX > 0) {
          const nextLeft = clampedX * dstMaxX;
          if (Math.abs(dst.scrollLeft - nextLeft) > 0.5) {
            dst.scrollLeft = nextLeft;
            wroteLeft = dst.scrollLeft;
          }
        }
      }

      if (wroteTop !== null || wroteLeft !== null) {
        if (wroteTop !== null) guard.expectedTop = wroteTop;
        if (wroteLeft !== null) guard.expectedLeft = wroteLeft;
        guard.writtenAt = performance.now();
      }
    },
    [getMaxScrollX, getMaxScrollY],
  );

  /** 检查并单次消费主画布程序写入回声：返回 true 表示命中回声应忽略反向回推；false 表示用户主动滚动/拖动滑块立即放行 */
  const consumeCanvasEcho = (el: HTMLDivElement, guard: CanvasEchoGuard, now: number): boolean => {
    if (now < guard.smoothUntil) {
      if (Math.abs(el.scrollTop - guard.smoothTargetTop) <= 2) {
        guard.smoothUntil = 0;
      }
      return true;
    }
    if (guard.expectedTop !== null || guard.expectedLeft !== null) {
      const fresh = now - guard.writtenAt < ECHO_FRESH_WINDOW_MS;
      const topMatch =
        guard.expectedTop === null || Math.abs(el.scrollTop - guard.expectedTop) <= 2;
      const leftMatch =
        guard.expectedLeft === null || Math.abs(el.scrollLeft - guard.expectedLeft) <= 2;
      guard.expectedTop = null;
      guard.expectedLeft = null;
      guard.writtenAt = 0;
      if (fresh && topMatch && leftMatch) {
        return true;
      }
    }
    return false;
  };

  // 1. 滚动左侧主画布 → 同帧立即同步左上缩略图条 + 右侧主画布 + 右上缩略图条（0 帧延迟），页码检测与流光连线入 rAF
  const handleOldColumnScroll = useCallback(() => {
    const src = oldColBodyRef.current;
    if (!src) return;
    markScrollingActivity();

    const now = performance.now();
    if (consumeCanvasEcho(src, oldGuardRef.current, now)) {
      schedulePageAndFlowRaf(true, false);
      return;
    }

    lastActiveSideRef.current = 'old';
    const srcMaxY = getMaxScrollY('old', src);
    const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;

    oldThumbRailRef.current?.setScrollRatio(ratioY);

    if (syncScrollRef.current) {
      const srcMaxX = getMaxScrollX('old', src);
      const ratioX = srcMaxX > 0 ? clamp(src.scrollLeft / srcMaxX, 0, 1) : null;
      writeProgrammaticCanvasPos('new', newColBodyRef.current, ratioY, ratioX);
      newThumbRailRef.current?.setScrollRatio(ratioY);
      schedulePageAndFlowRaf(true, true);
    } else {
      schedulePageAndFlowRaf(true, false);
    }
  }, [
    oldColBodyRef,
    markScrollingActivity,
    getMaxScrollY,
    oldThumbRailRef,
    getMaxScrollX,
    writeProgrammaticCanvasPos,
    newColBodyRef,
    newThumbRailRef,
    schedulePageAndFlowRaf,
  ]);

  // 2. 滚动右侧主画布 → 同帧立即同步右上缩略图条 + 左侧主画布 + 左上缩略图条（0 帧延迟），页码检测与流光连线入 rAF
  const handleNewColumnScroll = useCallback(() => {
    const src = newColBodyRef.current;
    if (!src) return;
    markScrollingActivity();

    const now = performance.now();
    if (consumeCanvasEcho(src, newGuardRef.current, now)) {
      schedulePageAndFlowRaf(false, true);
      return;
    }

    lastActiveSideRef.current = 'new';
    const srcMaxY = getMaxScrollY('new', src);
    const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;

    newThumbRailRef.current?.setScrollRatio(ratioY);

    if (syncScrollRef.current) {
      const srcMaxX = getMaxScrollX('new', src);
      const ratioX = srcMaxX > 0 ? clamp(src.scrollLeft / srcMaxX, 0, 1) : null;
      writeProgrammaticCanvasPos('old', oldColBodyRef.current, ratioY, ratioX);
      oldThumbRailRef.current?.setScrollRatio(ratioY);
      schedulePageAndFlowRaf(true, true);
    } else {
      schedulePageAndFlowRaf(false, true);
    }
  }, [
    newColBodyRef,
    markScrollingActivity,
    getMaxScrollY,
    newThumbRailRef,
    getMaxScrollX,
    writeProgrammaticCanvasPos,
    oldColBodyRef,
    oldThumbRailRef,
    schedulePageAndFlowRaf,
  ]);

  // 3. 滚动/拖动左上缩略图横向进度条 → 同帧立即驱动左侧主画布（及开启同步时的右上缩略图条 + 右侧主画布）
  const handleOldThumbScroll = useCallback(
    (ratio: number) => {
      lastActiveSideRef.current = 'old';
      markScrollingActivity();

      const clamped = clamp(ratio, 0, 1);
      writeProgrammaticCanvasPos('old', oldColBodyRef.current, clamped, null);

      if (syncScrollRef.current) {
        newThumbRailRef.current?.setScrollRatio(clamped);
        writeProgrammaticCanvasPos('new', newColBodyRef.current, clamped, null);
        schedulePageAndFlowRaf(true, true);
      } else {
        schedulePageAndFlowRaf(true, false);
      }
    },
    [
      markScrollingActivity,
      writeProgrammaticCanvasPos,
      oldColBodyRef,
      newThumbRailRef,
      newColBodyRef,
      schedulePageAndFlowRaf,
    ],
  );

  // 4. 滚动/拖动右上缩略图横向进度条 → 同帧立即驱动右侧主画布（及开启同步时的左上缩略图条 + 左侧主画布）
  const handleNewThumbScroll = useCallback(
    (ratio: number) => {
      lastActiveSideRef.current = 'new';
      markScrollingActivity();

      const clamped = clamp(ratio, 0, 1);
      writeProgrammaticCanvasPos('new', newColBodyRef.current, clamped, null);

      if (syncScrollRef.current) {
        oldThumbRailRef.current?.setScrollRatio(clamped);
        writeProgrammaticCanvasPos('old', oldColBodyRef.current, clamped, null);
        schedulePageAndFlowRaf(true, true);
      } else {
        schedulePageAndFlowRaf(false, true);
      }
    },
    [
      markScrollingActivity,
      writeProgrammaticCanvasPos,
      newColBodyRef,
      oldThumbRailRef,
      oldColBodyRef,
      schedulePageAndFlowRaf,
    ],
  );

  // 5. 点击缩略图或翻页按钮跳转 → 立即提交 setOldPage / setNewPage，跨页距离 > 1 强制 auto 直达
  const scrollToPage = useCallback(
    (side: 'old' | 'new', targetPage1Based: number, respectSync = true) => {
      lastActiveSideRef.current = side;
      clearScrollingWithoutStateCommit();

      const jumpOne = (s: 'old' | 'new', pageNum: number): void => {
        const maxP = s === 'old' ? Math.max(1, oldPageCount) : Math.max(1, newPageCount);
        const safeP = clamp(pageNum, 1, maxP);
        const prevP = s === 'old' ? lastOldPageRef.current : lastNewPageRef.current;
        const map = s === 'old' ? oldPageWrapperRefs.current : newPageWrapperRefs.current;
        const container = s === 'old' ? oldColBodyRef.current : newColBodyRef.current;
        const guard = s === 'old' ? oldGuardRef.current : newGuardRef.current;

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

        commitPageImmediately(s, safeP);
        if (s === 'old') {
          oldThumbRailRef.current?.scrollToPage(safeP - 1, 'auto');
        } else {
          newThumbRailRef.current?.scrollToPage(safeP - 1, 'auto');
        }

        if (container && targetTop !== null) {
          const maxTop = getMaxScrollY(s, container, true);
          const clampedTop = Math.min(maxTop, targetTop);
          if (behavior === 'auto') {
            guard.smoothUntil = 0;
            container.scrollTop = clampedTop;
            guard.expectedTop = container.scrollTop;
            guard.writtenAt = performance.now();
          } else {
            guard.expectedTop = null;
            guard.smoothTargetTop = clampedTop;
            guard.smoothUntil = performance.now() + 520;
            container.scrollTo({ top: clampedTop, behavior: 'smooth' });
          }
        }
      };

      jumpOne(side, targetPage1Based);
      if (respectSync && syncScrollRef.current) {
        const otherSide: 'old' | 'new' = side === 'old' ? 'new' : 'old';
        const otherCount = otherSide === 'old' ? oldPageCount : newPageCount;
        if (otherCount > 0) {
          jumpOne(otherSide, targetPage1Based);
        }
      }
      onFlowUpdate();
    },
    [
      clearScrollingWithoutStateCommit,
      oldPageCount,
      newPageCount,
      oldPageWrapperRefs,
      newPageWrapperRefs,
      oldColBodyRef,
      newColBodyRef,
      ensureSideOffsets,
      commitPageImmediately,
      oldThumbRailRef,
      newThumbRailRef,
      getMaxScrollY,
      onFlowUpdate,
    ],
  );

  /** 基于实时页码相对翻页（即使触控板惯性尾声尚未过 120ms 点击上/下一页也 100% 精准） */
  const stepPage = useCallback(
    (side: 'old' | 'new', delta: -1 | 1) => {
      const count = side === 'old' ? oldPageCountRef.current : newPageCountRef.current;
      if (count <= 0) return;
      const base = side === 'old' ? lastOldPageRef.current : lastNewPageRef.current;
      scrollToPage(side, clamp(base + delta, 1, count));
    },
    [scrollToPage],
  );

  const getLivePage = useCallback((side: 'old' | 'new'): number => {
    return side === 'old' ? lastOldPageRef.current : lastNewPageRef.current;
  }, []);

  /** 当用户从不同步重新开启「同步」开关时，立即将从动侧与两条缩略图进度条按最近活跃侧比例对齐 */
  const alignToActiveSide = useCallback(
    (preferSide?: 'old' | 'new') => {
      finishScrollingActivity();
      const activeSide = preferSide ?? lastActiveSideRef.current;
      const src = activeSide === 'old' ? oldColBodyRef.current : newColBodyRef.current;
      const dstSide: 'old' | 'new' = activeSide === 'old' ? 'new' : 'old';
      const dst = dstSide === 'old' ? oldColBodyRef.current : newColBodyRef.current;
      if (!src) return;

      const srcMaxY = getMaxScrollY(activeSide, src, true);
      const ratioY = srcMaxY > 0 ? clamp(src.scrollTop / srcMaxY, 0, 1) : 0;
      const srcMaxX = getMaxScrollX(activeSide, src, true);
      const ratioX = srcMaxX > 0 ? clamp(src.scrollLeft / srcMaxX, 0, 1) : null;

      oldThumbRailRef.current?.setScrollRatio(ratioY);
      newThumbRailRef.current?.setScrollRatio(ratioY);
      writeProgrammaticCanvasPos(dstSide, dst, ratioY, ratioX);

      if (dst && (dstSide === 'old' ? oldPageCountRef.current : newPageCountRef.current) > 0) {
        const dstCount = dstSide === 'old' ? oldPageCountRef.current : newPageCountRef.current;
        const dstPage = detectVisiblePage(dstSide, dst, dstCount);
        commitPageImmediately(dstSide, dstPage);
      }
      onFlowUpdate();
    },
    [
      finishScrollingActivity,
      oldColBodyRef,
      newColBodyRef,
      getMaxScrollY,
      getMaxScrollX,
      oldThumbRailRef,
      newThumbRailRef,
      writeProgrammaticCanvasPos,
      detectVisiblePage,
      commitPageImmediately,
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
      if (frameRafRef.current !== null) cancelAnimationFrame(frameRafRef.current);
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
      if (scrollIdleTimerRef.current !== 0) window.clearTimeout(scrollIdleTimerRef.current);
      if (isScrollingRef.current) {
        isScrollingRef.current = false;
        applyScrollingDomClass(false);
      }
      setPdfScrollBusy(scrollBusyKey, false);
    };
  }, [applyScrollingDomClass, scrollBusyKey]);

  return {
    handleOldColumnScroll,
    handleNewColumnScroll,
    handleOldThumbScroll,
    handleNewThumbScroll,
    scrollToPage,
    stepPage,
    getLivePage,
    finishScrollingActivity,
    alignToActiveSide,
    handleWheelZoom,
    invalidateOffsets,
  };
}
