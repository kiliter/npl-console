import { useCallback, useEffect, useRef } from 'react';
import type { PdfThumbnailRailHandle } from '../../components/Pdf';
import { setPdfScrollBusy } from '../../lib/pdfEngine';
import {
  isPerfLogEnabled,
  perfLog,
  perfLogFrameMonitorStart,
  perfLogFrameMonitorStop,
} from '../../lib/perfLogger';

interface UseBatchSyncScrollArgs {
  orderNo: string | undefined;
  hasDoc: boolean;
  hasRepaired: boolean;
  repairedPageIndices: number[];
  /** 当前外部已生效的活跃页索引，用于切单同步对齐并避免重复触发状态更新 */
  activePageIndex?: number;
  /** 文档切换、缩放倍率或页数变化时的布局版本号，用于失效页面偏移缓存 */
  layoutVersion?: string | number;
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

interface PageOffsetEntry {
  pageIndex: number;
  top: number;
  height: number;
  bottom: number;
}

const SCROLLING_CLASS = 'batch-pdf-scrolling';
const SCROLL_IDLE_MS = 140;
const THUMB_SYNC_MIN_DELTA = 0.0004;
const THUMB_DRAG_HOLD_MS = 180;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function findPageIndexByAnchor(offsets: readonly PageOffsetEntry[], anchorY: number): number {
  const len = offsets.length;
  if (len === 0) return 0;
  if (anchorY <= offsets[0].bottom) return offsets[0].pageIndex;
  if (anchorY >= offsets[len - 1].top) return offsets[len - 1].pageIndex;

  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid].top <= anchorY) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const cur = offsets[lo];
  if (anchorY <= cur.bottom || lo + 1 >= len) {
    return cur.pageIndex;
  }
  const next = offsets[lo + 1];
  return anchorY - cur.bottom <= next.top - anchorY ? cur.pageIndex : next.pageIndex;
}

export function useBatchSyncScroll({
  orderNo,
  hasDoc,
  hasRepaired,
  repairedPageIndices,
  activePageIndex,
  layoutVersion,
  onActivePageChange,
}: UseBatchSyncScrollArgs) {
  const mainRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<PdfThumbnailRailHandle | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  // 缓存每页在滚动容器内的 (top, height, bottom)，滚动热路径 0 次 getBoundingClientRect() 强制回流
  const pageOffsetsRef = useRef<PageOffsetEntry[]>([]);
  const offsetsDirtyRef = useRef<boolean>(true);
  const cachedScrollHeightRef = useRef<number>(-1);

  const mainSupRef = useRef<MainSuppressState>({ until: 0, top: 0, left: 0, isSmooth: false });
  const thumbSupRef = useRef<ThumbSuppressState>({ until: 0, ratio: 0 });
  const activeRafRef = useRef<number | null>(null);
  const firstRepairedPage = repairedPageIndices[0] ?? 0;
  const prevActivePageRef = useRef(activePageIndex ?? firstRepairedPage);
  const prevOrderNoRef = useRef<string | undefined>(orderNo);
  const activePageIndexRef = useRef<number>(activePageIndex ?? firstRepairedPage);
  activePageIndexRef.current = activePageIndex ?? prevActivePageRef.current;

  // 切单瞬间同步对齐 prevActivePageRef，避免切单后 activePageIndex 再次抖动
  if (prevOrderNoRef.current !== orderNo) {
    prevOrderNoRef.current = orderNo;
    prevActivePageRef.current = activePageIndex ?? firstRepairedPage;
  }

  // 缩略图条 60fps 跟随与用户拖动互斥状态
  const pendingThumbSyncRef = useRef<boolean>(false);
  const lastThumbRatioRef = useRef<number>(-1);
  const userDraggingThumbRef = useRef<boolean>(false);
  const thumbDragTimerRef = useRef<number>(0);

  // 滚动中 DOM class 标记（零 React 重渲染）+ 帧率监控
  const isScrollingRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<number>(0);

  const invalidateOffsets = useCallback(() => {
    offsetsDirtyRef.current = true;
  }, []);

  const rebuildPageOffsets = useCallback((container: HTMLDivElement): PageOffsetEntry[] => {
    const entries: PageOffsetEntry[] = [];
    if (pageElsRef.current.size === 0) {
      pageOffsetsRef.current = entries;
      offsetsDirtyRef.current = false;
      cachedScrollHeightRef.current = container.scrollHeight;
      return entries;
    }

    const containerRect = container.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    pageElsRef.current.forEach((el, pageIndex) => {
      const r = el.getBoundingClientRect();
      const top = r.top - containerRect.top + scrollTop;
      const height = r.height;
      entries.push({
        pageIndex,
        top,
        height,
        bottom: top + height,
      });
    });
    entries.sort((a, b) => a.pageIndex - b.pageIndex);

    pageOffsetsRef.current = entries;
    offsetsDirtyRef.current = false;
    cachedScrollHeightRef.current = container.scrollHeight;
    return entries;
  }, []);

  const ensurePageOffsets = useCallback(
    (container: HTMLDivElement): PageOffsetEntry[] => {
      if (
        offsetsDirtyRef.current ||
        pageOffsetsRef.current.length !== pageElsRef.current.size ||
        container.scrollHeight !== cachedScrollHeightRef.current
      ) {
        return rebuildPageOffsets(container);
      }
      return pageOffsetsRef.current;
    },
    [rebuildPageOffsets],
  );

  // layoutVersion / 文档变化时失效位置缓存
  useEffect(() => {
    offsetsDirtyRef.current = true;
    lastThumbRatioRef.current = -1;
  }, [orderNo, hasDoc, hasRepaired, layoutVersion]);

  // 监听滚动容器尺寸变化以自动失效位置缓存（容器 resize 会改变 Fit-Page 缩放高度）
  useEffect(() => {
    const mainEl = mainRef.current;
    if (!mainEl || typeof ResizeObserver === 'undefined') return;

    let prevW = mainEl.clientWidth;
    let prevH = mainEl.clientHeight;
    let followRaf = 0;

    const ro = new ResizeObserver(() => {
      const nextW = mainEl.clientWidth;
      const nextH = mainEl.clientHeight;
      if (Math.abs(nextW - prevW) < 1 && Math.abs(nextH - prevH) < 1) return;
      prevW = nextW;
      prevH = nextH;
      offsetsDirtyRef.current = true;
      // Fit-Page 缩放由 React 下一帧提交新页面高度，补一次延后标脏确保拿到最终高度
      if (followRaf) cancelAnimationFrame(followRaf);
      followRaf = requestAnimationFrame(() => {
        followRaf = 0;
        offsetsDirtyRef.current = true;
      });
    });
    ro.observe(mainEl);

    return () => {
      if (followRaf) cancelAnimationFrame(followRaf);
      ro.disconnect();
    };
  }, [orderNo, hasDoc, hasRepaired]);

  // 用户手动交互时立即解除程序化滚动抑制，确保随时跟手
  useEffect(() => {
    const mainEl = mainRef.current;
    const thumbEl = thumbRef.current?.getScrollElement() ?? null;

    const unlockMain = () => {
      mainSupRef.current.until = 0;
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

    bind(mainEl, unlockMain);
    bind(thumbEl, unlockThumb);

    return () => {
      unbind(mainEl, unlockMain);
      unbind(thumbEl, unlockThumb);
    };
  }, [orderNo, hasDoc, hasRepaired]);

  const syncThumbRatioIfNeeded = useCallback((src: HTMLDivElement, force = false) => {
    if (userDraggingThumbRef.current || !thumbRef.current) return;
    const maxTopSrc = Math.max(0, src.scrollHeight - src.clientHeight);
    const ratioY = maxTopSrc > 0 ? clamp01(src.scrollTop / maxTopSrc) : 0;
    const delta = Math.abs(ratioY - lastThumbRatioRef.current);
    const atBoundary = (ratioY <= 0.0004 || ratioY >= 0.9996) && delta > 0;

    if (force ? delta > 0 : delta >= THUMB_SYNC_MIN_DELTA || atBoundary) {
      lastThumbRatioRef.current = ratioY;
      thumbSupRef.current = { until: Date.now() + 120, ratio: ratioY };
      thumbRef.current.setScrollRatio(ratioY);
    }
  }, []);

  const markScrollingActivity = useCallback(
    (src: HTMLDivElement) => {
      if (!isScrollingRef.current) {
        isScrollingRef.current = true;
        src.classList.add(SCROLLING_CLASS);
        setPdfScrollBusy('batch-main', true);
        perfLogFrameMonitorStart('batch-pdf-scroll');
      }
      if (scrollIdleTimerRef.current !== 0) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      scrollIdleTimerRef.current = window.setTimeout(() => {
        scrollIdleTimerRef.current = 0;
        isScrollingRef.current = false;
        const el = mainRef.current ?? src;
        el.classList.remove(SCROLLING_CLASS);
        setPdfScrollBusy('batch-main', false);
        perfLogFrameMonitorStop('batch-pdf-scroll');
        // 滚动结束后做一次最终缩略图对齐，确保收尾精准
        syncThumbRatioIfNeeded(el, true);
      }, SCROLL_IDLE_MS);
    },
    [syncThumbRatioIfNeeded],
  );

  // 在同一个 rAF 中完成可见页检测（0 次 getBoundingClientRect）与每帧 60fps 同步缩略图条
  const scheduleScrollFrame = useCallback(
    (src: HTMLDivElement, syncThumb: boolean) => {
      if (syncThumb) {
        pendingThumbSyncRef.current = true;
      }
      if (activeRafRef.current !== null) return;
      activeRafRef.current = requestAnimationFrame(() => {
        activeRafRef.current = null;
        const needThumbSync = pendingThumbSyncRef.current;
        pendingThumbSyncRef.current = false;

        const logging = isPerfLogEnabled();
        const t0 = logging ? performance.now() : 0;

        const offsets = ensurePageOffsets(src);
        const anchorY = src.scrollTop + src.clientHeight * 0.4;
        const bestIdx = findPageIndexByAnchor(offsets, anchorY);

        if (bestIdx !== prevActivePageRef.current) {
          const from = prevActivePageRef.current;
          prevActivePageRef.current = bestIdx;
          if (logging) {
            perfLog('scroll', 'active_page_change', {
              from,
              to: bestIdx,
              detectMs: Number((performance.now() - t0).toFixed(3)),
              scrollTop: Math.round(src.scrollTop),
            });
          }
          onActivePageChange(bestIdx);
        }

        if (needThumbSync) {
          syncThumbRatioIfNeeded(src, false);
        }
      });
    },
    [ensurePageOffsets, onActivePageChange, syncThumbRatioIfNeeded],
  );

  const scrollPaneToPage = useCallback(
    (pageIndex: number, behavior: ScrollBehavior) => {
      const paneEl = mainRef.current;
      if (!paneEl) return;

      const offsets = ensurePageOffsets(paneEl);
      const entry = offsets.find((o) => o.pageIndex === pageIndex);
      let rawTop: number | null = entry ? entry.top - 10 : null;

      if (rawTop === null) {
        const targetEl = pageElsRef.current.get(pageIndex);
        if (!targetEl) return;
        const paneRect = paneEl.getBoundingClientRect();
        const elRect = targetEl.getBoundingClientRect();
        rawTop = paneEl.scrollTop + (elRect.top - paneRect.top) - 10;
      }

      const maxTop = Math.max(0, paneEl.scrollHeight - paneEl.clientHeight);
      const top = Math.max(0, Math.min(maxTop, rawTop));
      const isSmooth = behavior === 'smooth';
      mainSupRef.current = {
        until: Date.now() + (isSmooth ? 450 : 120),
        top,
        left: paneEl.scrollLeft,
        isSmooth,
      };
      if (isSmooth) {
        paneEl.scrollTo({ top, behavior: 'smooth' });
      } else {
        paneEl.scrollTop = top;
      }
    },
    [ensurePageOffsets],
  );

  const jumpToPage = useCallback(
    (pageIndex: number, behavior: ScrollBehavior = 'auto') => {
      const from = prevActivePageRef.current;
      const distance = Math.abs(pageIndex - from);
      // 跨页跳转（特别是跨距 > 1 或缩略图/修复页直跳）一律 auto 瞬间直达，避免 smooth 扫过中间页引爆全部 Canvas 重绘
      const effectiveBehavior: ScrollBehavior = distance > 1 ? 'auto' : behavior;

      if (isPerfLogEnabled()) {
        perfLog('scroll', 'jump_to_page', {
          from,
          to: pageIndex,
          distance,
          behavior: effectiveBehavior,
        });
      }

      // 立即更新活跃页，让 PdfPageCanvas 以 0ms 最高优先级先渲染目标页
      prevActivePageRef.current = pageIndex;
      if (activePageIndexRef.current !== pageIndex) {
        onActivePageChange(pageIndex);
      }

      const supMs = effectiveBehavior === 'smooth' ? 450 : 120;
      scrollPaneToPage(pageIndex, effectiveBehavior);
      thumbSupRef.current = { until: Date.now() + supMs, ratio: -1 };
      thumbRef.current?.scrollToPage(pageIndex, 'auto');
    },
    [onActivePageChange, scrollPaneToPage],
  );

  const firstRepairedRef = useRef<number>(firstRepairedPage);
  firstRepairedRef.current = firstRepairedPage;

  // 切换订单或修复件首次就绪时自动定位到第一个修复页
  useEffect(() => {
    if (!hasDoc) return;
    offsetsDirtyRef.current = true;
    if (scrollIdleTimerRef.current !== 0) {
      window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = 0;
    }
    if (isScrollingRef.current) {
      isScrollingRef.current = false;
      mainRef.current?.classList.remove(SCROLLING_CLASS);
      setPdfScrollBusy('batch-main', false);
      perfLogFrameMonitorStop('batch-pdf-scroll');
    }
    const targetPage = firstRepairedRef.current;
    prevActivePageRef.current = targetPage;
    if (activePageIndexRef.current !== targetPage) {
      onActivePageChange(targetPage);
    }
    const raf = requestAnimationFrame(() => {
      scrollPaneToPage(targetPage, 'auto');
      thumbSupRef.current = { until: Date.now() + 80, ratio: -1 };
      thumbRef.current?.scrollToPage(targetPage, 'auto');
    });
    return () => cancelAnimationFrame(raf);
  }, [orderNo, hasDoc, hasRepaired, onActivePageChange, scrollPaneToPage]);

  useEffect(
    () => () => {
      if (activeRafRef.current !== null) {
        cancelAnimationFrame(activeRafRef.current);
        activeRafRef.current = null;
      }
      if (scrollIdleTimerRef.current !== 0) {
        window.clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = 0;
      }
      if (thumbDragTimerRef.current !== 0) {
        window.clearTimeout(thumbDragTimerRef.current);
        thumbDragTimerRef.current = 0;
      }
      if (isScrollingRef.current) {
        isScrollingRef.current = false;
        mainRef.current?.classList.remove(SCROLLING_CLASS);
        perfLogFrameMonitorStop('batch-pdf-scroll');
      }
      setPdfScrollBusy('batch-main', false);
    },
    [],
  );

  // 主画布滚动 → 标记滚动态并在同一 rAF 内检测可见页 + 60fps 同步缩略图条（0 次同步读写回流）
  const handleMainScroll = useCallback(() => {
    const src = mainRef.current;
    if (!src) return;

    const sup = mainSupRef.current;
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

    markScrollingActivity(src);
    scheduleScrollFrame(src, true);
  }, [markScrollingActivity, scheduleScrollFrame]);

  // 拖动缩略图横向滚动条 → 1:1 按比例驱动主画布纵向滚动（与主画布同步互斥防回环）
  const handleThumbScroll = useCallback(
    (rawRatio: number) => {
      const ratio = clamp01(rawRatio);
      const sup = thumbSupRef.current;
      if (Date.now() < sup.until) {
        if (sup.ratio < 0) return; // jumpToPage 期间静默
        // 主画布每帧 60fps 驱动缩略图期间，忽略程序化同步产生的滞后回声（用户主动交互会经 unlockThumb 立即清零 sup.until）
        if (isScrollingRef.current && !userDraggingThumbRef.current) {
          return;
        }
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

      const mainEl = mainRef.current;
      if (mainEl) {
        const maxTop = Math.max(0, mainEl.scrollHeight - mainEl.clientHeight);
        const targetTop = ratio * maxTop;
        if (Math.abs(mainEl.scrollTop - targetTop) > 1) {
          mainSupRef.current = {
            until: Date.now() + 120,
            top: targetTop,
            left: mainEl.scrollLeft,
            isSmooth: false,
          };
          mainEl.scrollTop = targetTop;
        }
        markScrollingActivity(mainEl);
        scheduleScrollFrame(mainEl, false);
      }
    },
    [markScrollingActivity, scheduleScrollFrame],
  );

  const registerPage = useCallback(
    (idx: number, el: HTMLDivElement | null) => {
      const prev = pageElsRef.current.get(idx);
      if (el) {
        if (prev !== el) {
          pageElsRef.current.set(idx, el);
          invalidateOffsets();
        }
      } else if (prev !== undefined) {
        pageElsRef.current.delete(idx);
        invalidateOffsets();
      }
    },
    [invalidateOffsets],
  );

  return {
    mainRef,
    thumbRef,
    jumpToPage,
    handleMainScroll,
    handleThumbScroll,
    registerPage,
    invalidateOffsets,
  };
}
