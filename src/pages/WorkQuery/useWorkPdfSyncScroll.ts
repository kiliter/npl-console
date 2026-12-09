import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { PdfAnalyzedPage } from '../../lib/pdfEngine';
import type { PdfThumbnailRailHandle } from '../../components/Pdf';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

interface UseWorkPdfSyncScrollOptions {
  wellRef: RefObject<HTMLDivElement | null>;
  thumbRailRef: RefObject<PdfThumbnailRailHandle | null>;
  pageWrapperRefs: RefObject<Map<number, HTMLDivElement>>;
  analyzedPages: PdfAnalyzedPage[];
  docToken: number;
  thumbRailOpen: boolean;
  onActivePageChange: (pageNum: number) => void;
}

/**
 * 工单 PDF 缩略图导航条 <-> 主画布 1:1 双向比例同步滚动 Hook。
 * - 主画布滚动时按比例同步驱动缩略图条，同时 rAF 节流检测当前激活页码；
 * - 缩略图条滚动时按比例同步驱动主画布；
 * - 点击页码或翻页按钮时平滑跳转并挂互斥抑制窗，用户手动触碰即刻解锁。
 */
export function useWorkPdfSyncScroll({
  wellRef,
  thumbRailRef,
  pageWrapperRefs,
  analyzedPages,
  docToken,
  thumbRailOpen,
  onActivePageChange,
}: UseWorkPdfSyncScrollOptions) {
  const scrollRafRef = useRef<number | null>(null);
  const wellSupRef = useRef({ until: 0, top: 0, isSmooth: false });
  const thumbSupRef = useRef({ until: 0, ratio: 0 });
  const lastActivePageRef = useRef<number>(1);
  const pageCount = analyzedPages.length;

  useEffect(() => {
    lastActivePageRef.current = 1;
  }, [docToken]);

  useEffect(() => {
    const well = wellRef.current;
    const thumbEl = thumbRailRef.current?.getScrollElement() ?? null;
    const unlockWell = () => { wellSupRef.current.until = 0; };
    const unlockThumb = () => { thumbSupRef.current.until = 0; };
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

  const scheduleDetectActivePage = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const well = wellRef.current;
      if (!well || analyzedPages.length === 0) return;
      const wellRect = well.getBoundingClientRect();
      const anchorY = wellRect.top + Math.min(180, wellRect.height * 0.28);
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const page of analyzedPages) {
        const el = pageWrapperRefs.current.get(page.pageIndex);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.top <= anchorY && r.bottom >= anchorY) {
          bestIdx = page.pageIndex;
          break;
        }
        const dist = Math.min(Math.abs(r.top - anchorY), Math.abs(r.bottom - anchorY));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = page.pageIndex;
        }
      }
      const nextPage = bestIdx + 1;
      if (nextPage !== lastActivePageRef.current) {
        lastActivePageRef.current = nextPage;
        onActivePageChange(nextPage);
      }
    });
  }, [analyzedPages, onActivePageChange, pageWrapperRefs, wellRef]);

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
    const maxTop = Math.max(0, well.scrollHeight - well.clientHeight);
    const ratioY = maxTop > 0 ? clamp(well.scrollTop / maxTop, 0, 1) : 0;
    if (thumbRailRef.current) {
      thumbSupRef.current = { until: Date.now() + 120, ratio: ratioY };
      thumbRailRef.current.setScrollRatio(ratioY);
    }
    scheduleDetectActivePage();
  }, [scheduleDetectActivePage, thumbRailRef, wellRef]);

  const handleThumbScroll = useCallback((rawRatio: number) => {
    const ratio = clamp(rawRatio, 0, 1);
    const sup = thumbSupRef.current;
    if (Date.now() < sup.until) {
      if (sup.ratio < 0) return;
      if (Math.abs(ratio - sup.ratio) <= 0.025) {
        sup.until = 0;
        return;
      }
    }
    const well = wellRef.current;
    if (!well) return;
    const maxTop = Math.max(0, well.scrollHeight - well.clientHeight);
    const targetTop = ratio * maxTop;
    if (Math.abs(well.scrollTop - targetTop) > 1) {
      wellSupRef.current = { until: Date.now() + 120, top: targetTop, isSmooth: false };
      well.scrollTop = targetTop;
    }
    scheduleDetectActivePage();
  }, [scheduleDetectActivePage, wellRef]);

  useEffect(() => () => {
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
  }, []);

  const scrollToPage = useCallback((targetPage: number) => {
    const clamped = clamp(targetPage, 1, Math.max(1, pageCount));
    const pageDistance = Math.abs(clamped - lastActivePageRef.current);
    lastActivePageRef.current = clamped;
    onActivePageChange(clamped);

    const well = wellRef.current;
    const el = pageWrapperRefs.current.get(clamped - 1);
    let behavior: ScrollBehavior = pageDistance > 1 ? 'auto' : 'smooth';

    if (well && el) {
      const wellRect = well.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const top = Math.max(0, well.scrollTop + (elRect.top - wellRect.top) - 12);
      if (Math.abs(top - well.scrollTop) > well.clientHeight * 1.4) {
        behavior = 'auto';
      }
      if (behavior === 'auto') {
        wellSupRef.current = { until: Date.now() + 120, top, isSmooth: false };
        well.scrollTop = top;
      } else {
        wellSupRef.current = { until: Date.now() + 520, top, isSmooth: true };
        well.scrollTo({ top, behavior: 'smooth' });
      }
    }
    thumbSupRef.current = {
      until: Date.now() + (behavior === 'smooth' ? 520 : 120),
      ratio: -1,
    };
    thumbRailRef.current?.scrollToPage(clamped - 1, behavior);
  }, [onActivePageChange, pageCount, pageWrapperRefs, thumbRailRef, wellRef]);

  return {
    handleWellScroll,
    handleThumbScroll,
    scrollToPage,
  };
}
