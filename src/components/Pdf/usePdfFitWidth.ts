import { useLayoutEffect, useState, type RefObject } from 'react';

const DEFAULT_HORIZONTAL_PADDING = 28;
const DEFAULT_MIN_SCALE = 0.45;
const DEFAULT_MAX_SCALE = 1.8;

/**
 * 监听滚动容器可用内宽（扣除左右 padding 与滚动条余量），
 * 使用 ResizeObserver + requestAnimationFrame 防抖并过滤 < 2px 微小抖动；
 * 支持容器异步挂载（ref.current 初始为 null 时自动等待挂载后立即绑定）。
 */
export function useContainerWidth(
  ref: RefObject<HTMLElement | null>,
  horizontalPaddingPx = DEFAULT_HORIZONTAL_PADDING,
  watchDep?: unknown,
): number {
  const [innerWidth, setInnerWidth] = useState<number>(() => {
    const el = ref.current;
    if (!el || el.clientWidth <= 0) return 0;
    return Math.max(0, Math.floor(el.clientWidth - horizontalPaddingPx));
  });

  useLayoutEffect(() => {
    let observer: ResizeObserver | null = null;
    let rafMeasureId = 0;
    let rafAttachId = 0;
    let attachAttempts = 0;
    let disposed = false;

    const commitWidth = (el: HTMLElement) => {
      // Keep-Alive 切页隐藏为 display:none 时 clientWidth 为 0，忽略以免触发 fitScale 归零重排抖动
      if (el.clientWidth <= 0) return;
      const next = Math.max(0, Math.floor(el.clientWidth - horizontalPaddingPx));
      setInnerWidth((prev) => (Math.abs(prev - next) < 2 ? prev : next));
    };

    const attach = (el: HTMLElement) => {
      commitWidth(el);
      if (typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(() => {
        if (rafMeasureId) cancelAnimationFrame(rafMeasureId);
        rafMeasureId = requestAnimationFrame(() => {
          rafMeasureId = 0;
          if (!disposed) commitWidth(el);
        });
      });
      observer.observe(el);
    };

    const tryAttach = () => {
      if (disposed) return;
      const el = ref.current;
      if (el) {
        attach(el);
        return;
      }
      // 容器可能因异步加载而延迟挂载，短周期等待挂载后立即接管
      if (attachAttempts < 45) {
        attachAttempts += 1;
        rafAttachId = requestAnimationFrame(tryAttach);
      }
    };

    tryAttach();

    return () => {
      disposed = true;
      if (rafMeasureId) cancelAnimationFrame(rafMeasureId);
      if (rafAttachId) cancelAnimationFrame(rafAttachId);
      observer?.disconnect();
    };
  }, [ref, horizontalPaddingPx, watchDep]);

  return innerWidth;
}

/**
 * 根据容器可用内宽与 PDF 基准页宽（pt）计算自适应列宽基线倍率（Fit Width），
 * 使默认 100% 缩放即可完整展示整页宽度、左右零截断。
 */
export function computeFitWidthScale(
  containerInnerWidth: number,
  pageWidthPt: number,
  minScale = DEFAULT_MIN_SCALE,
  maxScale = DEFAULT_MAX_SCALE,
): number {
  if (
    !Number.isFinite(containerInnerWidth) ||
    !Number.isFinite(pageWidthPt) ||
    containerInnerWidth <= 0 ||
    pageWidthPt <= 0
  ) {
    return 1;
  }
  const raw = containerInnerWidth / pageWidthPt;
  const clamped = Math.max(minScale, Math.min(maxScale, raw));
  return Math.round(clamped * 10000) / 10000;
}
