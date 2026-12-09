import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import {
  computePdfBytesFingerprint,
  type PdfAnalyzedPage,
} from '../../lib/pdfEngine';
import { PdfThumbnailItem } from './PdfThumbnailItem';

const ACTIVE_THUMB_CLASS = 'is-active';

export interface PdfThumbnailRailHandle {
  /** 将指定页（0-based）缩略图滚入居中位置 */
  scrollToPage: (pageIndex: number, behavior?: ScrollBehavior) => void;
  /** 按比例（0..1）同步设置缩略图条滚动位置（直接赋值 0 延迟，精确目标像素去回声不误吞用户拖动） */
  setScrollRatio: (ratio: number) => void;
  /** 连续滚动期直接 O(1) 切换缩略图激活态 DOM class（0 次 React setState 重渲染） */
  setActivePageDom: (pageIndex: number, keepInView?: boolean) => void;
  /** 读取当前缩略图条的归一化滚动进度（0..1） */
  getScrollRatio: () => number;
  /** 获取底层滚动容器元素 */
  getScrollElement: () => HTMLDivElement | null;
}

export interface PdfThumbnailRailProps {
  /** PDF 原始字节 */
  bytes: Uint8Array;
  /** 已分析的页面列表（用于展示页码与类型彩色短标：受理/签字/抄录/协议） */
  pages: PdfAnalyzedPage[];
  /** 当前激活页（0-based） */
  activePageIndex: number;
  /** 点击某页缩略图回调（0-based） */
  onSelectPage: (pageIndex: number) => void;
  /** 可选：右键点击某页缩略图回调（0-based） */
  onPageContextMenu?: (pageIndex: number, event: React.MouseEvent) => void;
  /** 排布方向：vertical（纵向左侧导航栏）或 horizontal（横向紧凑条），默认 vertical */
  orientation?: 'vertical' | 'horizontal';
  /** 可选文档变更令牌 */
  docToken?: number | string;
  /** 外部滚动容器 ref（与内部 ref 自动同步） */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** 用户滚动缩略图条（含拖动滚动条滑块、滚轮、触控板）时的回调，携带归一化进度 ratio (0..1) */
  onScroll?: (ratio: number, event: React.UIEvent<HTMLDivElement>) => void;
  /** activePageIndex 变化时是否自动将当前页缩略图居中滚入视口（默认 true） */
  autoScrollActive?: boolean;
  /** 可选每页计数角标（key 为 0-based pageIndex，如内嵌图数或已放置补丁数） */
  badgeCounts?: Record<number, number>;
  /** 计数角标背景色（默认 var(--accent)） */
  badgeColor?: string;
  /** 可选自动补齐/镜像页下标集合（0-based），用于展示“补”标记 */
  paddedPageIndices?: ReadonlySet<number> | number[];
  /** 可选醒目高亮页下标集合（0-based，如批量修复发生补齐的页面，展示琥珀高亮边框与角标） */
  highlightedPageIndices?: ReadonlySet<number> | number[];
  /** 高亮角标短文本（默认 '已修'） */
  highlightLabel?: string;
  /** 缩略图渲染最大像素宽（默认 vertical=144, horizontal=96） */
  thumbnailMaxWidth?: number;
  /** 可选外层类名 */
  className?: string;
  /** 可选外层样式 */
  style?: React.CSSProperties;
}

const PdfThumbnailRailBase = React.forwardRef<
  PdfThumbnailRailHandle,
  PdfThumbnailRailProps
>(
  (
    {
      bytes,
      pages,
      activePageIndex,
      onSelectPage,
      onPageContextMenu,
      orientation = 'vertical',
      docToken,
      scrollRef,
      onScroll,
      autoScrollActive = true,
      badgeCounts,
      badgeColor = 'var(--accent)',
      paddedPageIndices,
      highlightedPageIndices,
      highlightLabel = '已修',
      thumbnailMaxWidth,
      className,
      style,
    },
    ref,
  ) => {
    const internalScrollRef = useRef<HTMLDivElement | null>(null);
    const itemElsRef = useRef<Map<number, HTMLButtonElement>>(new Map());

    // 精确目标像素回声过滤（单次消费程序写入值，偏差 > 2px 立即放行用户拖动原生滚动条滑块）
    const expectedProgrammaticPosRef = useRef<number | null>(null);
    const expectedWrittenAtRef = useRef<number>(0);
    const smoothUntilRef = useRef<number>(0);
    const smoothTargetPosRef = useRef<number | null>(null);

    const prevActiveIndexRef = useRef<number>(activePageIndex);
    const domActiveIndexRef = useRef<number>(activePageIndex);
    // 仅缓存 > 0 的有效 maxScroll；<= 0 时始终实时重测，彻底根除首次挂载/隐藏态 maxScroll === 0 永久短路死锁
    const cachedMaxScrollRef = useRef<number>(-1);

    const isHorizontal = orientation === 'horizontal';
    const maxWidth = thumbnailMaxWidth ?? (isHorizontal ? 96 : 144);
    const bytesFp = computePdfBytesFingerprint(bytes);

    const paddedSet = useMemo(() => {
      if (!paddedPageIndices) return null;
      return paddedPageIndices instanceof Set
        ? paddedPageIndices
        : new Set<number>(paddedPageIndices);
    }, [paddedPageIndices]);

    const highlightedSet = useMemo(() => {
      if (!highlightedPageIndices) return null;
      return highlightedPageIndices instanceof Set
        ? highlightedPageIndices
        : new Set<number>(highlightedPageIndices);
    }, [highlightedPageIndices]);

    const bindScrollContainer = useCallback(
      (el: HTMLDivElement | null) => {
        internalScrollRef.current = el;
        cachedMaxScrollRef.current = -1;
        if (scrollRef && 'current' in scrollRef) {
          (scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
        }
      },
      [scrollRef],
    );

    const registerItemEl = useCallback(
      (pageIndex: number, el: HTMLButtonElement | null) => {
        if (el) {
          itemElsRef.current.set(pageIndex, el);
          if (pageIndex === domActiveIndexRef.current) {
            el.classList.add(ACTIVE_THUMB_CLASS);
          } else {
            el.classList.remove(ACTIVE_THUMB_CLASS);
          }
        } else {
          itemElsRef.current.delete(pageIndex);
        }
        // 子项挂载/卸载改变 scrollWidth / scrollHeight，立即失效缓存以便下次重测
        cachedMaxScrollRef.current = -1;
      },
      [],
    );

    const measureLiveMaxScroll = useCallback(
      (el: HTMLDivElement): number => {
        const measured = Math.max(
          0,
          isHorizontal
            ? el.scrollWidth - el.clientWidth
            : el.scrollHeight - el.clientHeight,
        );
        cachedMaxScrollRef.current = measured > 0 ? measured : -1;
        return measured;
      },
      [isHorizontal],
    );

    const resolveMaxScroll = useCallback(
      (el: HTMLDivElement, currentPos = 0): number => {
        const cached = cachedMaxScrollRef.current;
        if (cached <= 0 || currentPos > cached + 1) {
          return measureLiveMaxScroll(el);
        }
        return cached;
      },
      [measureLiveMaxScroll],
    );

    useEffect(() => {
      cachedMaxScrollRef.current = -1;
      const el = internalScrollRef.current;
      if (!el) return;
      measureLiveMaxScroll(el);
      const rafId = requestAnimationFrame(() => {
        if (internalScrollRef.current) {
          measureLiveMaxScroll(internalScrollRef.current);
        }
      });
      if (typeof ResizeObserver === 'undefined') {
        return () => cancelAnimationFrame(rafId);
      }
      const ro = new ResizeObserver(() => {
        cachedMaxScrollRef.current = -1;
        if (internalScrollRef.current) {
          measureLiveMaxScroll(internalScrollRef.current);
        }
      });
      ro.observe(el);
      const firstItem = itemElsRef.current.get(0);
      const lastItem = itemElsRef.current.get(pages.length - 1);
      if (firstItem) ro.observe(firstItem);
      if (lastItem && lastItem !== firstItem) ro.observe(lastItem);
      return () => {
        cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }, [pages.length, docToken, bytesFp, isHorizontal, measureLiveMaxScroll]);

    const releaseProgrammaticLock = useCallback(() => {
      expectedProgrammaticPosRef.current = null;
      expectedWrittenAtRef.current = 0;
      smoothUntilRef.current = 0;
      smoothTargetPosRef.current = null;
    }, []);

    const writeProgrammaticScrollPos = useCallback(
      (el: HTMLDivElement, targetPos: number) => {
        smoothUntilRef.current = 0;
        smoothTargetPosRef.current = null;
        if (isHorizontal) {
          el.scrollLeft = targetPos;
          expectedProgrammaticPosRef.current = el.scrollLeft;
        } else {
          el.scrollTop = targetPos;
          expectedProgrammaticPosRef.current = el.scrollTop;
        }
        expectedWrittenAtRef.current = performance.now();
      },
      [isHorizontal],
    );

    const getScrollRatio = useCallback((): number => {
      const el = internalScrollRef.current;
      if (!el) return 0;
      const current = isHorizontal ? el.scrollLeft : el.scrollTop;
      const maxScroll = resolveMaxScroll(el, current);
      if (maxScroll <= 0) return 0;
      return Math.max(0, Math.min(1, current / maxScroll));
    }, [isHorizontal, resolveMaxScroll]);

    const setScrollRatio = useCallback(
      (ratio: number) => {
        const el = internalScrollRef.current;
        if (!el) return;
        const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
        const currentPos = isHorizontal ? el.scrollLeft : el.scrollTop;
        // 抵达两端边界时顺手校验一次真实 maxScroll，确保子项撑开后 100% 精准拉到底
        const maxScroll =
          clamped >= 0.999 ? measureLiveMaxScroll(el) : resolveMaxScroll(el, currentPos);
        if (maxScroll <= 0) return;

        const targetPos = clamped * maxScroll;
        if (Math.abs(currentPos - targetPos) < 0.5) {
          return;
        }

        writeProgrammaticScrollPos(el, targetPos);
      },
      [isHorizontal, measureLiveMaxScroll, resolveMaxScroll, writeProgrammaticScrollPos],
    );

    const setActivePageDom = useCallback(
      (pageIndex: number, keepInView = false) => {
        const prevIdx = domActiveIndexRef.current;
        if (prevIdx !== pageIndex) {
          itemElsRef.current.get(prevIdx)?.classList.remove(ACTIVE_THUMB_CLASS);
        }
        const nextItem = itemElsRef.current.get(pageIndex);
        if (nextItem && !nextItem.classList.contains(ACTIVE_THUMB_CLASS)) {
          nextItem.classList.add(ACTIVE_THUMB_CLASS);
        }
        domActiveIndexRef.current = pageIndex;

        if (!keepInView || !nextItem) return;
        const container = internalScrollRef.current;
        if (!container) return;
        const maxScroll = measureLiveMaxScroll(container);
        if (maxScroll <= 0) return;

        const currentPos = isHorizontal ? container.scrollLeft : container.scrollTop;
        const viewportExtent = isHorizontal ? container.clientWidth : container.clientHeight;
        const itemStart = isHorizontal ? nextItem.offsetLeft : nextItem.offsetTop;
        const itemSize = isHorizontal ? nextItem.offsetWidth : nextItem.offsetHeight;
        const itemEnd = itemStart + itemSize;
        const pad = 10;

        let nextPos: number | null = null;
        if (itemStart - pad < currentPos) {
          nextPos = Math.max(0, itemStart - pad);
        } else if (itemEnd + pad > currentPos + viewportExtent) {
          nextPos = Math.min(maxScroll, itemEnd + pad - viewportExtent);
        }
        if (nextPos !== null && Math.abs(nextPos - currentPos) >= 1) {
          writeProgrammaticScrollPos(container, nextPos);
        }
      },
      [isHorizontal, measureLiveMaxScroll, writeProgrammaticScrollPos],
    );

    // 当 React activePageIndex prop 变更时同步校准 DOM class
    useEffect(() => {
      domActiveIndexRef.current = activePageIndex;
      itemElsRef.current.forEach((btn, idx) => {
        if (idx === activePageIndex) {
          if (!btn.classList.contains(ACTIVE_THUMB_CLASS)) {
            btn.classList.add(ACTIVE_THUMB_CLASS);
          }
        } else if (btn.classList.contains(ACTIVE_THUMB_CLASS)) {
          btn.classList.remove(ACTIVE_THUMB_CLASS);
        }
      });
    }, [activePageIndex, pages.length, docToken, bytesFp]);

    const scrollToPage = useCallback(
      (pageIndex: number, behavior: ScrollBehavior = 'auto') => {
        setActivePageDom(pageIndex, false);
        const container = internalScrollRef.current;
        const item = itemElsRef.current.get(pageIndex);
        if (!container || !item) return;

        const maxScroll = measureLiveMaxScroll(container);
        if (maxScroll <= 0) return;

        const rawTarget = isHorizontal
          ? item.offsetLeft - container.clientWidth / 2 + item.offsetWidth / 2
          : item.offsetTop - container.clientHeight / 2 + item.offsetHeight / 2;
        const targetPos = Math.max(0, Math.min(maxScroll, rawTarget));
        const currentPos = isHorizontal ? container.scrollLeft : container.scrollTop;
        if (Math.abs(currentPos - targetPos) < 1) return;

        // 长距离跨页跳转强制瞬间直达，禁止 smooth 扫过中间缩略图引发级联渲染
        const viewportExtent = isHorizontal ? container.clientWidth : container.clientHeight;
        const effectiveBehavior: ScrollBehavior =
          behavior === 'smooth' && Math.abs(targetPos - currentPos) > viewportExtent * 1.4
            ? 'auto'
            : behavior;

        if (effectiveBehavior === 'auto') {
          writeProgrammaticScrollPos(container, targetPos);
        } else {
          expectedProgrammaticPosRef.current = null;
          smoothTargetPosRef.current = targetPos;
          smoothUntilRef.current = performance.now() + 520;
          if (isHorizontal) {
            container.scrollTo({ left: targetPos, behavior: 'smooth' });
          } else {
            container.scrollTo({ top: targetPos, behavior: 'smooth' });
          }
        }
      },
      [isHorizontal, measureLiveMaxScroll, setActivePageDom, writeProgrammaticScrollPos],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToPage,
        setScrollRatio,
        setActivePageDom,
        getScrollRatio,
        getScrollElement: () => internalScrollRef.current,
      }),
      [scrollToPage, setScrollRatio, setActivePageDom, getScrollRatio],
    );

    useEffect(() => {
      const prevIdx = prevActiveIndexRef.current;
      prevActiveIndexRef.current = activePageIndex;
      if (!autoScrollActive || pages.length === 0) return;
      const behavior: ScrollBehavior =
        Math.abs(activePageIndex - prevIdx) > 1 ? 'auto' : 'smooth';
      scrollToPage(activePageIndex, behavior);
    }, [activePageIndex, autoScrollActive, pages.length, scrollToPage]);

    const handleScroll = useCallback(
      (event: React.UIEvent<HTMLDivElement>) => {
        const el = event.currentTarget;
        const currentPos = isHorizontal ? el.scrollLeft : el.scrollTop;
        const now = performance.now();

        if (now < smoothUntilRef.current) {
          if (
            smoothTargetPosRef.current !== null &&
            Math.abs(currentPos - smoothTargetPosRef.current) <= 2
          ) {
            smoothUntilRef.current = 0;
            smoothTargetPosRef.current = null;
          }
          return;
        }

        if (expectedProgrammaticPosRef.current !== null) {
          const expected = expectedProgrammaticPosRef.current;
          const fresh = now - expectedWrittenAtRef.current < 160;
          // 单次消费即清空期望值：精确命中回声则忽略一次，偏差 > 2px 说明用户在主动拖动滚动条滑块，0ms 立即放行！
          expectedProgrammaticPosRef.current = null;
          expectedWrittenAtRef.current = 0;
          if (fresh && Math.abs(currentPos - expected) <= 2) {
            return;
          }
        }

        if (!onScroll) return;

        const maxScroll = resolveMaxScroll(el, currentPos);
        const ratio =
          maxScroll <= 0 ? 0 : Math.max(0, Math.min(1, currentPos / maxScroll));
        onScroll(ratio, event);
      },
      [onScroll, isHorizontal, resolveMaxScroll],
    );

    if (pages.length === 0) return null;

    return (
      <div
        ref={bindScrollContainer}
        className={className}
        onScroll={handleScroll}
        onPointerDown={releaseProgrammaticLock}
        onWheel={releaseProgrammaticLock}
        onTouchStart={releaseProgrammaticLock}
        style={{
          display: 'flex',
          flexDirection: isHorizontal ? 'row' : 'column',
          alignItems: isHorizontal ? 'center' : 'stretch',
          gap: isHorizontal ? 6 : 7,
          padding: isHorizontal ? '6px 8px' : '8px 7px',
          overflowX: isHorizontal ? 'auto' : 'hidden',
          overflowY: isHorizontal ? 'hidden' : 'auto',
          background: 'var(--bg-subtle)',
          borderBottom: isHorizontal ? '1px solid var(--line)' : undefined,
          borderRight: !isHorizontal ? '1px solid var(--line)' : undefined,
          position: 'relative',
          flexShrink: 0,
          willChange: 'scroll-position',
          contain: 'layout style',
          ...style,
        }}
      >
        {pages.map((page) => (
          <PdfThumbnailItem
            key={`${bytesFp}-${docToken ?? ''}-${page.pageIndex}`}
            bytes={bytes}
            bytesFp={bytesFp}
            docToken={docToken}
            page={page}
            isActive={page.pageIndex === activePageIndex}
            isHorizontal={isHorizontal}
            maxWidth={maxWidth}
            badgeCount={badgeCounts?.[page.pageIndex] ?? 0}
            badgeColor={badgeColor}
            isPadded={paddedSet ? paddedSet.has(page.pageIndex) : false}
            isHighlighted={highlightedSet ? highlightedSet.has(page.pageIndex) : false}
            highlightLabel={highlightLabel}
            scrollRootRef={internalScrollRef}
            onSelect={onSelectPage}
            onContextMenu={onPageContextMenu}
            registerItemEl={registerItemEl}
          />
        ))}
      </div>
    );
  },
);

PdfThumbnailRailBase.displayName = 'PdfThumbnailRail';

export const PdfThumbnailRail = React.memo(PdfThumbnailRailBase);
export default PdfThumbnailRail;
