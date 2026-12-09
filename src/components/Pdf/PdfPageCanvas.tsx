import React, { useEffect, useRef, useState } from 'react';
import { Spin } from 'antd';
import {
  cancelCanvasRenderTask,
  computePdfBytesFingerprint,
  renderPdfPageToCanvas,
  type RenderResult,
} from '../../lib/pdfEngine';
import { isPerfLogEnabled, perfLog } from '../../lib/perfLogger';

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
  /** 离开视口/活跃页超过多少页时自动清空 Canvas 释放内存（默认 5） */
  evictDistance?: number;
  /** 预渲染缓冲区像素（默认 260） */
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

const DEFAULT_EVICT_DISTANCE = 5;
const DEFAULT_ROOT_MARGIN_PX = 260;
const DEFAULT_ZOOM_DEBOUNCE_MS = 120;
const SKIM_RENDER_DEBOUNCE_MS = 90;
const SPIN_SHOW_DELAY_MS = 180;
const ZOOM_TOLERANCE_RATIO = 0.015;

function isZoomWithinTolerance(a: number, b: number): boolean {
  if (a <= 0 || b <= 0) return false;
  return Math.abs(a - b) / Math.max(a, b) < ZOOM_TOLERANCE_RATIO;
}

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
  evictDistance = DEFAULT_EVICT_DISTANCE,
  rootMarginPx = DEFAULT_ROOT_MARGIN_PX,
  zoomDebounceMs = DEFAULT_ZOOM_DEBOUNCE_MS,
  onRendered,
  className,
  style,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedKeyRef = useRef<string>('');
  const renderedBaseKeyRef = useRef<string>('');
  const renderedZoomRef = useRef<number>(0);
  const inFlightRenderKeyRef = useRef<string>('');
  const inFlightBaseKeyRef = useRef<string>('');
  const inFlightZoomRef = useRef<number>(0);
  const pendingTimerRef = useRef<number>(0);
  const pendingTimerKeyRef = useRef<string>('');
  const pendingTimerBaseKeyRef = useRef<string>('');
  const pendingTimerZoomRef = useRef<number>(0);
  const spinTimerRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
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

  const isActivePage =
    activePageIndex !== undefined && activePageIndex === pageIndex;
  const isFarByActive =
    activePageIndex !== undefined &&
    Math.abs(pageIndex - activePageIndex) > evictDistance;

  const [inRenderZone, setInRenderZone] = useState<boolean>(
    activePageIndex !== undefined
      ? Math.abs(pageIndex - activePageIndex) <= 1
      : pageIndex < 2,
  );
  const [inKeepZone, setInKeepZone] = useState<boolean>(!isFarByActive);
  const [showSpin, setShowSpin] = useState<boolean>(false);

  const clearPendingTimer = () => {
    if (pendingTimerRef.current !== 0) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = 0;
    }
    pendingTimerKeyRef.current = '';
    pendingTimerBaseKeyRef.current = '';
    pendingTimerZoomRef.current = 0;
  };

  const clearSpinTimer = () => {
    if (spinTimerRef.current !== 0) {
      window.clearTimeout(spinTimerRef.current);
      spinTimerRef.current = 0;
    }
  };

  const abortInFlight = (reason: string) => {
    clearPendingTimer();
    clearSpinTimer();
    const canvas = canvasRef.current;
    if (inFlightRenderKeyRef.current !== '') {
      inFlightRenderKeyRef.current = '';
      inFlightBaseKeyRef.current = '';
      inFlightZoomRef.current = 0;
      if (canvas) {
        cancelCanvasRenderTask(canvas, reason);
      }
    }
    setShowSpin(false);
  };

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

  // 离开视口超过 evictDistance 页时主动清空 Canvas 释放 GPU 纹理显存
  // 当 activePageIndex 已传入时，只要 Math.abs(pageIndex - activePageIndex) <= evictDistance（!isFarByActive）绝不执行 evict，
  // 彻底避免 Keep-Alive Tab 切换时 keepObserver 误报把当前活跃页相邻页清空。
  const shouldEvict =
    !inRenderZone &&
    !isActivePage &&
    (activePageIndex !== undefined ? isFarByActive : !inKeepZone);
  const shouldRender = (inRenderZone || isActivePage) && !shouldEvict;

  useEffect(() => {
    if (!shouldEvict) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const hasActiveOrPixels =
      renderedKeyRef.current !== '' ||
      inFlightRenderKeyRef.current !== '' ||
      canvas.width > 0 ||
      canvas.height > 0;
    if (!hasActiveOrPixels) {
      if (pendingTimerRef.current !== 0) {
        clearPendingTimer();
      }
      return;
    }
    abortInFlight('evict');
    if (isPerfLogEnabled()) {
      perfLog('pdf', 'evict', {
        pageIndex,
        activePageIndex: activePageIndex ?? -1,
        evictDistance,
      });
    }
    canvas.width = 0;
    canvas.height = 0;
    renderedKeyRef.current = '';
    renderedBaseKeyRef.current = '';
    renderedZoomRef.current = 0;
  }, [shouldEvict, pageIndex, activePageIndex, evictDistance]);

  // 进入渲染区时按需高清渲染（彻底避免 isActivePage 翻转导致在途渲染被取消震荡）：
  // - 同一 renderKey 或缩放差 <1.5% 的已有位图 / 在途渲染直接复用，绝不取消重绘；
  // - 当前目标页（isActivePage）：0ms 优先插队立即渲染；若原本在 90ms 延迟 timer 等待中，立即取消 timer 并启动渲染；
  // - 非当前页（快速滚过的掠过页）：延迟 90ms 再渲染，离开渲染区立即取消 timer 与在途任务；
  // - 仅 zoom 变化 >=1.5% 时走 120ms 防抖（CSS 尺寸已 60fps 跟随）；
  // - 仅在 shouldRender=false、renderKey 真实变更或组件卸载时才真正调用 cancelCanvasRenderTask。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!shouldRender) {
      if (pendingTimerRef.current !== 0 || inFlightRenderKeyRef.current !== '') {
        abortInFlight(shouldEvict ? 'evict' : 'out_of_render_zone');
      }
      return;
    }
    if (!canvas) return;

    const baseKey = `${bytesFp}|${docToken ?? ''}|${pageIndex}|${normRotation}`;
    const renderKey = `${baseKey}|${safeZoom.toFixed(4)}`;

    const isRenderedSatisfied =
      renderedKeyRef.current === renderKey ||
      (renderedBaseKeyRef.current === baseKey &&
        renderedKeyRef.current !== '' &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        isZoomWithinTolerance(renderedZoomRef.current, safeZoom));

    if (isRenderedSatisfied) {
      if (pendingTimerRef.current !== 0) {
        clearPendingTimer();
      }
      if (
        inFlightRenderKeyRef.current !== '' &&
        !(
          inFlightBaseKeyRef.current === baseKey &&
          isZoomWithinTolerance(inFlightZoomRef.current, safeZoom)
        )
      ) {
        abortInFlight('render_key_changed');
      }
      return;
    }

    // 核心：同一 renderKey 或缩放差 <1.5% 已在途渲染，绝不取消重绘
    const isInFlightSatisfied =
      inFlightRenderKeyRef.current === renderKey ||
      (inFlightRenderKeyRef.current !== '' &&
        inFlightBaseKeyRef.current === baseKey &&
        isZoomWithinTolerance(inFlightZoomRef.current, safeZoom));
    if (isInFlightSatisfied) {
      if (pendingTimerRef.current !== 0) {
        clearPendingTimer();
      }
      return;
    }

    // renderKey 发生真实变化（换页/换文档/缩放 >=1.5%/旋转），先取消旧在途渲染
    if (inFlightRenderKeyRef.current !== '') {
      abortInFlight('render_key_changed');
    }

    const isZoomOnlyUpdate =
      renderedBaseKeyRef.current === baseKey &&
      renderedKeyRef.current !== '' &&
      canvas.width > 0 &&
      canvas.height > 0;
    const isPriorityTarget =
      isActivePage || (activePageIndex === undefined && pageIndex === 0);
    const delayMs = isZoomOnlyUpdate
      ? Math.max(0, zoomDebounceMs)
      : isPriorityTarget
        ? 0
        : SKIM_RENDER_DEBOUNCE_MS;

    // 若已在等待同一 renderKey（或缩放差 <1.5%）的定时器：
    // - 仍需等待（delayMs > 0）则保留原 timer，避免无谓推迟；
    // - 变为当前页（delayMs === 0）则取消 timer 立即 0ms 优先启动。
    if (pendingTimerRef.current !== 0) {
      const pendingMatches =
        pendingTimerKeyRef.current === renderKey ||
        (pendingTimerBaseKeyRef.current === baseKey &&
          isZoomWithinTolerance(pendingTimerZoomRef.current, safeZoom));
      if (pendingMatches && delayMs > 0) {
        return;
      }
      clearPendingTimer();
    }

    const startRender = () => {
      clearPendingTimer();
      const targetCanvas = canvasRef.current;
      if (unmountedRef.current || !targetCanvas) return;
      if (
        renderedKeyRef.current === renderKey ||
        inFlightRenderKeyRef.current === renderKey ||
        (renderedBaseKeyRef.current === baseKey &&
          renderedKeyRef.current !== '' &&
          targetCanvas.width > 0 &&
          targetCanvas.height > 0 &&
          isZoomWithinTolerance(renderedZoomRef.current, safeZoom)) ||
        (inFlightRenderKeyRef.current !== '' &&
          inFlightBaseKeyRef.current === baseKey &&
          isZoomWithinTolerance(inFlightZoomRef.current, safeZoom))
      ) {
        return;
      }

      inFlightRenderKeyRef.current = renderKey;
      inFlightBaseKeyRef.current = baseKey;
      inFlightZoomRef.current = safeZoom;
      clearSpinTimer();
      if (!isZoomOnlyUpdate) {
        // 渲染超过 180ms 才显示 <Spin> 遮罩，快速完成时零 DOM 挂载抖动
        spinTimerRef.current = window.setTimeout(() => {
          spinTimerRef.current = 0;
          if (!unmountedRef.current && inFlightRenderKeyRef.current === renderKey) {
            setShowSpin(true);
          }
        }, SPIN_SHOW_DELAY_MS);
      }

      void renderPdfPageToCanvas(
        bytes,
        pageIndex + 1,
        targetCanvas,
        safeZoom,
        normRotation,
        true,
        isPriorityTarget,
      )
        .then((res) => {
          if (unmountedRef.current || inFlightRenderKeyRef.current !== renderKey) return;
          inFlightRenderKeyRef.current = '';
          inFlightBaseKeyRef.current = '';
          inFlightZoomRef.current = 0;
          clearSpinTimer();
          setShowSpin(false);
          renderedBaseKeyRef.current = baseKey;
          renderedKeyRef.current = renderKey;
          renderedZoomRef.current = safeZoom;
          onRenderedRef.current?.({ ...res, pageIndex });
        })
        .catch((err) => {
          if (unmountedRef.current) return;
          if (inFlightRenderKeyRef.current === renderKey) {
            inFlightRenderKeyRef.current = '';
            inFlightBaseKeyRef.current = '';
            inFlightZoomRef.current = 0;
            clearSpinTimer();
            setShowSpin(false);
          }
          if (!isCancelError(err) && renderedKeyRef.current === renderKey) {
            renderedKeyRef.current = '';
            renderedBaseKeyRef.current = '';
            renderedZoomRef.current = 0;
          }
        });
    };

    if (delayMs > 0) {
      pendingTimerKeyRef.current = renderKey;
      pendingTimerBaseKeyRef.current = baseKey;
      pendingTimerZoomRef.current = safeZoom;
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = 0;
        pendingTimerKeyRef.current = '';
        pendingTimerBaseKeyRef.current = '';
        pendingTimerZoomRef.current = 0;
        startRender();
      }, delayMs);
    } else {
      startRender();
    }
  }, [
    shouldRender,
    shouldEvict,
    isActivePage,
    activePageIndex === undefined,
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
    unmountedRef.current = false;
    const canvas = canvasRef.current;
    return () => {
      unmountedRef.current = true;
      clearPendingTimer();
      clearSpinTimer();
      inFlightRenderKeyRef.current = '';
      inFlightBaseKeyRef.current = '';
      inFlightZoomRef.current = 0;
      if (canvas) {
        cancelCanvasRenderTask(canvas, 'unmount');
        canvas.width = 0;
        canvas.height = 0;
      }
      renderedKeyRef.current = '';
      renderedBaseKeyRef.current = '';
      renderedZoomRef.current = 0;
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
        width={0}
        height={0}
        style={{
          display: 'block',
          width: `${expectedWidth}px`,
          height: `${expectedHeight}px`,
        }}
      />
      {showSpin && (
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

  // 仅当是否当前活跃页或是否超出释放距离的布尔结果变化时才响应 activePageIndex 变动，杜绝无关页重渲染
  if ((prev.activePageIndex === undefined) !== (next.activePageIndex === undefined)) {
    return false;
  }
  const prevActive =
    prev.activePageIndex !== undefined && prev.pageIndex === prev.activePageIndex;
  const nextActive =
    next.activePageIndex !== undefined && next.pageIndex === next.activePageIndex;
  if (prevActive !== nextActive) {
    return false;
  }

  const prevDist = prev.evictDistance ?? DEFAULT_EVICT_DISTANCE;
  const nextDist = next.evictDistance ?? DEFAULT_EVICT_DISTANCE;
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
