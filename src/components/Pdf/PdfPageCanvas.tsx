import React, { useEffect, useRef, useState } from 'react';
import { Spin } from 'antd';
import {
  cancelCanvasRenderTask,
  computePdfBytesFingerprint,
  renderPdfPageToCanvas,
  type RenderResult,
} from '../../lib/pdfEngine';

export interface PdfPageCanvasProps {
  /** PDF 原始字节 */
  bytes: Uint8Array;
  /** 0-based 页码 */
  pageIndex: number;
  /** 缩放倍率（1.0 表示 100%，如 fitScale * (zoomPercent / 100)） */
  zoom: number;
  /** 页面基准宽度（pt） */
  widthPt: number;
  /** 页面基准高度（pt） */
  heightPt: number;
  /** 可选文档版本号（同字节强制重绘或区分会话时传入） */
  docToken?: number | string;
  /** 可选额外旋转角度（0 | 90 | 180 | 270，默认 0） */
  extraRotation?: number;
  /** 外层滚动容器 ref，用作 IntersectionObserver 的 root */
  scrollRootRef?: React.RefObject<HTMLElement | null>;
  /** 可选当前活跃页（0-based），用于辅助判断离开超过 evictDistance 页时立即释放 Canvas 内存 */
  activePageIndex?: number;
  /** 离开视口/活跃页超过多少页时自动清空 Canvas 释放内存（默认 3） */
  evictDistance?: number;
  /** 预渲染缓冲区像素（默认 420） */
  rootMarginPx?: number;
  /** 已有画布缩放重绘防抖时长（毫秒，默认 120；首次渲染或换页/换文档始终 0ms 立即渲染） */
  zoomDebounceMs?: number;
  /** 渲染完成回调 */
  onRendered?: (info: RenderResult & { pageIndex: number }) => void;
  /** 可选外层类名 */
  className?: string;
  /** 可选外层样式 */
  style?: React.CSSProperties;
}

const DEFAULT_ZOOM_DEBOUNCE_MS = 120;

function shallowEqualStyle(
  a?: React.CSSProperties,
  b?: React.CSSProperties,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a) as Array<keyof React.CSSProperties>;
  const keysB = Object.keys(b) as Array<keyof React.CSSProperties>;
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function isCancelError(err: unknown): boolean {
  if (!err) return false;
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : String(err);
  return msg.toLowerCase().includes('cancel');
}

const PdfPageCanvasInner: React.FC<PdfPageCanvasProps> = ({
  bytes,
  pageIndex,
  zoom,
  widthPt,
  heightPt,
  docToken,
  extraRotation = 0,
  scrollRootRef,
  activePageIndex,
  evictDistance = 3,
  rootMarginPx = 420,
  zoomDebounceMs = DEFAULT_ZOOM_DEBOUNCE_MS,
  onRendered,
  className,
  style,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedKeyRef = useRef<string>('');
  const renderedBaseKeyRef = useRef<string>('');
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  const safeZoom = Math.max(0.1, Number.isFinite(zoom) ? zoom : 1);
  const normRotation = ((Math.round(extraRotation / 90) * 90) % 360 + 360) % 360;
  const swapped = normRotation === 90 || normRotation === 270;
  const baseW = Math.max(1, swapped ? heightPt : widthPt);
  const baseH = Math.max(1, swapped ? widthPt : heightPt);
  const expectedWidth = Math.max(120, Math.round(baseW * safeZoom));
  const expectedHeight = Math.max(150, Math.round(baseH * safeZoom));

  // 按 250px 分桶计算内存保留边距，避免连续拖动缩放滑块时反复销毁重建 IntersectionObserver
  const keepMarginPx = Math.max(
    rootMarginPx + 400,
    Math.round((expectedHeight * Math.max(1, evictDistance)) / 250) * 250,
  );

  const isFarByActive =
    activePageIndex !== undefined &&
    Math.abs(pageIndex - activePageIndex) > evictDistance;

  const [inRenderZone, setInRenderZone] = useState<boolean>(
    activePageIndex !== undefined
      ? Math.abs(pageIndex - activePageIndex) <= 1
      : pageIndex < 2,
  );
  const [inKeepZone, setInKeepZone] = useState<boolean>(!isFarByActive);
  const [rendering, setRendering] = useState<boolean>(false);

  const bytesFp = computePdfBytesFingerprint(bytes);

  // 监听进入预渲染区与离开内存保留区（> evictDistance 页），支持 scrollRootRef 延迟挂载
  useEffect(() => {
    const target = hostRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') {
      setInRenderZone(true);
      setInKeepZone(true);
      return;
    }

    let renderObserver: IntersectionObserver | null = null;
    let keepObserver: IntersectionObserver | null = null;
    let rafId = 0;
    let attempts = 0;
    let disposed = false;

    const bindObservers = (root: HTMLElement | null) => {
      renderObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            setInRenderZone(entry.isIntersecting);
            if (entry.isIntersecting) setInKeepZone(true);
          }
        },
        { root, rootMargin: `${rootMarginPx}px 0px`, threshold: 0.01 },
      );

      keepObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) setInKeepZone(entry.isIntersecting);
        },
        { root, rootMargin: `${keepMarginPx}px 0px`, threshold: 0 },
      );

      renderObserver.observe(target);
      keepObserver.observe(target);
    };

    const tryBind = () => {
      if (disposed) return;
      if (scrollRootRef && !scrollRootRef.current && attempts < 30) {
        attempts += 1;
        rafId = requestAnimationFrame(tryBind);
        return;
      }
      bindObservers(scrollRootRef?.current ?? null);
    };

    tryBind();

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      renderObserver?.disconnect();
      keepObserver?.disconnect();
    };
  }, [scrollRootRef, rootMarginPx, keepMarginPx, docToken, bytesFp]);

  // 离开视口超过 evictDistance 页时主动清空 Canvas 释放显存
  const shouldEvict = !inRenderZone && (!inKeepZone || isFarByActive);

  useEffect(() => {
    if (!shouldEvict) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (renderedKeyRef.current !== '' || canvas.width > 0 || canvas.height > 0) {
      cancelCanvasRenderTask(canvas);
      canvas.width = 0;
      canvas.height = 0;
      renderedKeyRef.current = '';
      renderedBaseKeyRef.current = '';
      setRendering(false);
    }
  }, [shouldEvict]);

  // 进入视口缓冲区时按需高清渲染：首次/换页立即渲染；仅 zoom 变化时走 120ms 防抖（CSS 尺寸已 60fps 跟随）
  useEffect(() => {
    if (!inRenderZone || shouldEvict) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const baseKey = `${bytesFp}|${docToken ?? ''}|${pageIndex}|${normRotation}`;
    const renderKey = `${baseKey}|${safeZoom.toFixed(4)}`;
    if (renderedKeyRef.current === renderKey) return;

    const isZoomOnlyUpdate =
      renderedBaseKeyRef.current === baseKey &&
      renderedKeyRef.current !== '' &&
      canvas.width > 0 &&
      canvas.height > 0;
    const delayMs = isZoomOnlyUpdate ? Math.max(0, zoomDebounceMs) : 0;

    let cancelled = false;
    let timerId = 0;

    const runRender = () => {
      if (cancelled) return;
      if (!isZoomOnlyUpdate) setRendering(true);

      void renderPdfPageToCanvas(bytes, pageIndex + 1, canvas, safeZoom, normRotation, true)
        .then((res) => {
          if (cancelled) return;
          renderedBaseKeyRef.current = baseKey;
          renderedKeyRef.current = renderKey;
          onRenderedRef.current?.({ ...res, pageIndex });
        })
        .catch((err) => {
          if (!cancelled && !isCancelError(err)) {
            renderedKeyRef.current = '';
          }
        })
        .finally(() => {
          if (!cancelled) setRendering(false);
        });
    };

    if (delayMs > 0) {
      timerId = window.setTimeout(runRender, delayMs);
    } else {
      runRender();
    }

    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
      cancelCanvasRenderTask(canvas);
    };
  }, [
    inRenderZone,
    shouldEvict,
    bytes,
    bytesFp,
    docToken,
    pageIndex,
    safeZoom,
    normRotation,
    zoomDebounceMs,
  ]);

  // 组件销毁时取消在途渲染并释放 Canvas 显存
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        cancelCanvasRenderTask(canvas);
        canvas.width = 0;
        canvas.height = 0;
      }
      renderedKeyRef.current = '';
      renderedBaseKeyRef.current = '';
    };
  }, []);

  return (
    <div
      ref={hostRef}
      className={className}
      data-pdf-canvas-page={pageIndex}
      style={{
        width: expectedWidth,
        height: expectedHeight,
        position: 'relative',
        background: '#ffffff',
        overflow: 'hidden',
        flexShrink: 0,
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: 'block',
          width: `${expectedWidth}px`,
          height: `${expectedHeight}px`,
        }}
      />
      {rendering && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(255, 255, 255, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <Spin size="small" />
        </div>
      )}
    </div>
  );
};

export const PdfPageCanvas = React.memo(PdfPageCanvasInner, (prev, next) => {
  if (
    prev.bytes !== next.bytes ||
    prev.pageIndex !== next.pageIndex ||
    prev.zoom !== next.zoom ||
    prev.widthPt !== next.widthPt ||
    prev.heightPt !== next.heightPt ||
    prev.docToken !== next.docToken ||
    prev.extraRotation !== next.extraRotation ||
    prev.scrollRootRef !== next.scrollRootRef ||
    prev.evictDistance !== next.evictDistance ||
    prev.rootMarginPx !== next.rootMarginPx ||
    prev.zoomDebounceMs !== next.zoomDebounceMs ||
    prev.onRendered !== next.onRendered ||
    prev.className !== next.className
  ) {
    return false;
  }

  // 仅当是否超出释放距离的布尔结果变化时才响应 activePageIndex 变动，杜绝无关页重渲染
  const prevDist = prev.evictDistance ?? 3;
  const nextDist = next.evictDistance ?? 3;
  const prevFar =
    prev.activePageIndex !== undefined &&
    Math.abs(prev.pageIndex - prev.activePageIndex) > prevDist;
  const nextFar =
    next.activePageIndex !== undefined &&
    Math.abs(next.pageIndex - next.activePageIndex) > nextDist;
  if (prevFar !== nextFar) {
    return false;
  }

  return shallowEqualStyle(prev.style, next.style);
});

PdfPageCanvas.displayName = 'PdfPageCanvas';
export default PdfPageCanvas;
