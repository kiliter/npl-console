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

export interface PdfThumbnailRailHandle {
  /** 将指定页（0-based）缩略图滚入居中位置 */
  scrollToPage: (pageIndex: number, behavior?: ScrollBehavior) => void;
  /** 按比例（0..1）同步设置缩略图条滚动位置（直接赋值 0 延迟，仅抑制本帧回声不误吞用户拖动） */
  setScrollRatio: (ratio: number) => void;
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
    // 仅屏蔽由 setScrollRatio / scrollToPage 自身产生的瞬时回声 scroll，绝不误吞用户拖动滚动条
    const suppressUntilRef = useRef<number>(0);
    const expectedProgrammaticPosRef = useRef<number | null>(null);
    const isSmoothScrollingRef = useRef<boolean>(false);
    const prevActiveIndexRef = useRef<number>(activePageIndex);
    const cachedMaxScrollRef = useRef<number>(-1);
    const lastWrittenPosRef = useRef<number>(-1);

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
        } else {
          itemElsRef.current.delete(pageIndex);
        }
      },
      [],
    );

    const refreshCachedMaxScroll = useCallback(() => {
      const el = internalScrollRef.current;
      if (!el) {
        cachedMaxScrollRef.current = -1;
        return;
      }
      cachedMaxScrollRef.current = Math.max(
        0,
        isHorizontal
          ? el.scrollWidth - el.clientWidth
          : el.scrollHeight - el.clientHeight,
      );
    }, [isHorizontal]);

    useEffect(() => {
      lastWrittenPosRef.current = -1;
      const el = internalScrollRef.current;
      if (!el) {
        cachedMaxScrollRef.current = -1;
        return;
      }
      refreshCachedMaxScroll();
      const rafId = requestAnimationFrame(refreshCachedMaxScroll);
      if (typeof ResizeObserver === 'undefined') {
        return () => cancelAnimationFrame(rafId);
      }
      const ro = new ResizeObserver(() => {
        refreshCachedMaxScroll();
      });
      ro.observe(el);
      return () => {
        cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }, [pages.length, docToken, bytesFp, isHorizontal, refreshCachedMaxScroll]);

    const releaseProgrammaticLock = useCallback(() => {
      suppressUntilRef.current = 0;
      expectedProgrammaticPosRef.current = null;
      isSmoothScrollingRef.current = false;
    }, []);

    const getScrollRatio = useCallback((): number => {
      const el = internalScrollRef.current;
      if (!el) return 0;
      let maxScroll = cachedMaxScrollRef.current;
      if (maxScroll < 0) {
        maxScroll = Math.max(
          0,
          isHorizontal
            ? el.scrollWidth - el.clientWidth
            : el.scrollHeight - el.clientHeight,
        );
        cachedMaxScrollRef.current = maxScroll;
      }
      if (maxScroll <= 0) return 0;
      const current = isHorizontal ? el.scrollLeft : el.scrollTop;
      return Math.max(0, Math.min(1, current / maxScroll));
    }, [isHorizontal]);

    const setScrollRatio = useCallback(
      (ratio: number) => {
        const el = internalScrollRef.current;
        if (!el) return;
        const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
        let maxScroll = cachedMaxScrollRef.current;
        if (maxScroll < 0) {
          maxScroll = Math.max(
            0,
            isHorizontal
              ? el.scrollWidth - el.clientWidth
              : el.scrollHeight - el.clientHeight,
          );
          cachedMaxScrollRef.current = maxScroll;
        }
        if (maxScroll <= 0) return;

        const targetPos = clamped * maxScroll;
        if (
          lastWrittenPosRef.current >= 0 &&
          Math.abs(lastWrittenPosRef.current - targetPos) < 0.5
        ) {
          return;
        }

        // 直接同步赋值（0 次同步布局回流、0 延迟跟手），记录目标值与极短窗口仅过滤本帧回声
        isSmoothScrollingRef.current = false;
        expectedProgrammaticPosRef.current = targetPos;
        lastWrittenPosRef.current = targetPos;
        suppressUntilRef.current = Date.now() + 32;
        if (isHorizontal) {
          el.scrollLeft = targetPos;
        } else {
          el.scrollTop = targetPos;
        }
      },
      [isHorizontal],
    );

    const scrollToPage = useCallback(
      (pageIndex: number, behavior: ScrollBehavior = 'auto') => {
        const container = internalScrollRef.current;
        const item = itemElsRef.current.get(pageIndex);
        if (!container || !item) return;

        const maxScroll = Math.max(
          0,
          isHorizontal
            ? container.scrollWidth - container.clientWidth
            : container.scrollHeight - container.clientHeight,
        );
        cachedMaxScrollRef.current = maxScroll;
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

        expectedProgrammaticPosRef.current = targetPos;
        lastWrittenPosRef.current = targetPos;
        isSmoothScrollingRef.current = effectiveBehavior === 'smooth';
        suppressUntilRef.current = Date.now() + (effectiveBehavior === 'smooth' ? 520 : 32);

        if (effectiveBehavior === 'auto') {
          if (isHorizontal) {
            container.scrollLeft = targetPos;
          } else {
            container.scrollTop = targetPos;
          }
        } else if (isHorizontal) {
          container.scrollTo({ left: targetPos, behavior: 'smooth' });
        } else {
          container.scrollTo({ top: targetPos, behavior: 'smooth' });
        }
      },
      [isHorizontal],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToPage,
        setScrollRatio,
        getScrollRatio,
        getScrollElement: () => internalScrollRef.current,
      }),
      [scrollToPage, setScrollRatio, getScrollRatio],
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
        const now = Date.now();

        if (now < suppressUntilRef.current) {
          const expected = expectedProgrammaticPosRef.current;
          if (isSmoothScrollingRef.current) {
            if (expected !== null && Math.abs(currentPos - expected) <= 1.5) {
              lastWrittenPosRef.current = currentPos;
              releaseProgrammaticLock();
            }
            return;
          }
          // 精确比对程序化赋值落点：命中回声则仅忽略一次并立刻解锁；偏差 > 1.5px 说明用户在主动拖动，直接放行
          if (expected !== null && Math.abs(currentPos - expected) <= 1.5) {
            lastWrittenPosRef.current = currentPos;
            releaseProgrammaticLock();
            return;
          }
          releaseProgrammaticLock();
        }

        lastWrittenPosRef.current = currentPos;
        if (!onScroll) return;

        let maxScroll = cachedMaxScrollRef.current;
        if (maxScroll < 0) {
          maxScroll = Math.max(
            0,
            isHorizontal
              ? el.scrollWidth - el.clientWidth
              : el.scrollHeight - el.clientHeight,
          );
          cachedMaxScrollRef.current = maxScroll;
        }
        const ratio =
          maxScroll <= 0 ? 0 : Math.max(0, Math.min(1, currentPos / maxScroll));
        onScroll(ratio, event);
      },
      [onScroll, isHorizontal, releaseProgrammaticLock],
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
