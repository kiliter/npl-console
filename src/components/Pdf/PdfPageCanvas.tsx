import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Spin } from 'antd';
import {
  cancelCanvasRenderTask,
  canUseMacOffscreenGpu,
  computePdfBytesFingerprint,
  MAC_PRIORITY_ACTIVE_HIGH,
  MAC_PRIORITY_RESIDENT_LOW,
  MAC_PRIORITY_RESIDENT_UPGRADE,
  renderPdfPageToCanvas,
  requestMacOffscreenRender,
  type MacOffscreenRenderHandle,
  type MacRenderPriority,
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
  /** 可选文档总页数（<= 32 页时激活 macOS UMA 全本 GPU 纹理常驻；未传时自动按同文档挂载页数统计） */
  totalPages?: number;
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

/** macOS UMA 全本双级 GPU 纹理常驻页数上限（<= 32 页关闭滚动驱逐，> 32 页保留窗口驱逐保护显存） */
const MAC_RESIDENT_MAX_PAGES = 32;
/** 离屏页极速预铺底图 DPR（快速铺满全本消灭白板，空闲期自动静默升格为 2x Retina） */
const MAC_RESIDENT_LOW_DPR = 0.85;
/** 离屏页挂载后错峰派发 residentLow 的基准延迟与页间步进（40 + pageIndex * 12 ms） */
const MAC_RESIDENT_STAGGER_BASE_MS = 40;
const MAC_RESIDENT_STAGGER_STEP_MS = 12;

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
  const lower = msg.toLowerCase();
  return lower.includes('cancel') || lower.includes('abort');
}

/* ===================== 同文档挂载页数自动统计器（未传 totalPages 时自动判定 <= 32 页） ===================== */

interface DocMountBucket {
  instances: Set<number>;
  exceedsLimit: boolean;
  listeners: Set<(exceeds: boolean) => void>;
}

const docMountRegistry = new Map<string, DocMountBucket>();
let nextCanvasInstanceId = 1;

function registerMountedDocPage(
  docKey: string,
  instanceId: number,
  listener: (exceeds: boolean) => void,
): { initialExceeds: boolean; unregister: () => void } {
  let bucket = docMountRegistry.get(docKey);
  if (!bucket) {
    bucket = {
      instances: new Set<number>(),
      exceedsLimit: false,
      listeners: new Set<(exceeds: boolean) => void>(),
    };
    docMountRegistry.set(docKey, bucket);
  }

  bucket.instances.add(instanceId);
  bucket.listeners.add(listener);

  const nextExceeds = bucket.instances.size > MAC_RESIDENT_MAX_PAGES;
  if (nextExceeds !== bucket.exceedsLimit) {
    bucket.exceedsLimit = nextExceeds;
    for (const cb of bucket.listeners) {
      if (cb !== listener) {
        cb(nextExceeds);
      }
    }
  }

  return {
    initialExceeds: bucket.exceedsLimit,
    unregister: () => {
      const cur = docMountRegistry.get(docKey);
      if (!cur) return;
      cur.instances.delete(instanceId);
      cur.listeners.delete(listener);
      if (cur.instances.size === 0 && cur.listeners.size === 0) {
        docMountRegistry.delete(docKey);
        return;
      }
      const afterExceeds = cur.instances.size > MAC_RESIDENT_MAX_PAGES;
      if (afterExceeds !== cur.exceedsLimit) {
        cur.exceedsLimit = afterExceeds;
        for (const cb of cur.listeners) {
          cb(afterExceeds);
        }
      }
    },
  };
}

/* ===================== Canvas 'bitmaprenderer' 上下文绑定与显存安全释放 ===================== */

const bitmapRendererCtxCache = new WeakMap<
  HTMLCanvasElement,
  ImageBitmapRenderingContext
>();

function acquireBitmapRendererContext(
  canvas: HTMLCanvasElement,
): ImageBitmapRenderingContext | null {
  const existing = bitmapRendererCtxCache.get(canvas);
  if (existing) return existing;
  try {
    const ctx = canvas.getContext('bitmaprenderer');
    if (ctx && typeof ctx.transferFromImageBitmap === 'function') {
      bitmapRendererCtxCache.set(canvas, ctx);
      return ctx;
    }
  } catch {
    // 若上下文创建异常则交由调用方切换 key="cpu-2d" 降级
  }
  return null;
}

function releaseGpuCanvasBitmap(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const ctx = bitmapRendererCtxCache.get(canvas);
  if (ctx) {
    try {
      ctx.transferFromImageBitmap(null);
    } catch {
      // 忽略空释放异常
    }
  }
  canvas.width = 0;
  canvas.height = 0;
}

interface InFlightMacState {
  handle: MacOffscreenRenderHandle;
  docKey: string;
  baseKey: string;
  zoom: number;
  dpr: number;
  priority: MacRenderPriority;
}

const PdfPageCanvasInner: React.FC<PdfPageCanvasProps> = ({
  bytes,
  pageIndex,
  zoom,
  widthPt,
  heightPt,
  totalPages,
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
  const instanceIdRef = useRef<number>(0);
  if (instanceIdRef.current === 0) {
    instanceIdRef.current = nextCanvasInstanceId++;
  }

  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // 通用与 2D 路径状态追踪
  const renderedDocKeyRef = useRef<string>('');
  const renderedKeyRef = useRef<string>('');
  const renderedBaseKeyRef = useRef<string>('');
  const renderedZoomRef = useRef<number>(0);
  const renderedDprRef = useRef<number>(0);
  const hasGpuBitmapRef = useRef<boolean>(false);

  const inFlightRenderKeyRef = useRef<string>('');
  const inFlightBaseKeyRef = useRef<string>('');
  const inFlightZoomRef = useRef<number>(0);
  const inFlightMacRef = useRef<InFlightMacState | null>(null);

  const pendingTimerRef = useRef<number>(0);
  const pendingTimerKeyRef = useRef<string>('');
  const pendingTimerBaseKeyRef = useRef<string>('');
  const pendingTimerZoomRef = useRef<number>(0);
  const pendingTimerDprRef = useRef<number>(0);

  const spinTimerRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const isVisibleRef = useRef<boolean>(false);
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  // 若单页 OffscreenCanvas Worker 出现异常则自动切换 <canvas key="cpu-2d"> 无缝回退 2D 渲染
  const [use2dFallback, setUse2dFallback] = useState<boolean>(false);
  const useGpuCanvas = canUseMacOffscreenGpu() && !use2dFallback;

  const bytesFp = computePdfBytesFingerprint(bytes);
  const docKey = `${bytesFp}|${docToken ?? ''}`;

  const [mountedExceedsLimit, setMountedExceedsLimit] = useState<boolean>(() => {
    if (totalPages !== undefined && totalPages > 0) {
      return totalPages > MAC_RESIDENT_MAX_PAGES;
    }
    return (docMountRegistry.get(docKey)?.instances.size ?? 0) >= MAC_RESIDENT_MAX_PAGES;
  });

  useLayoutEffect(() => {
    if (!useGpuCanvas) return;
    if (totalPages !== undefined && totalPages > 0) {
      setMountedExceedsLimit(totalPages > MAC_RESIDENT_MAX_PAGES);
      return;
    }
    const { initialExceeds, unregister } = registerMountedDocPage(
      docKey,
      instanceIdRef.current,
      (exceeds) => {
        setMountedExceedsLimit(exceeds);
      },
    );
    setMountedExceedsLimit(initialExceeds);
    return unregister;
  }, [useGpuCanvas, docKey, totalPages]);

  const exceedsResidentLimit =
    totalPages !== undefined && totalPages > 0
      ? totalPages > MAC_RESIDENT_MAX_PAGES
      : mountedExceedsLimit;
  const isMacResidentMode = useGpuCanvas && !exceedsResidentLimit;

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

  isVisibleRef.current = inRenderZone || isActivePage;

  const clearPendingTimer = () => {
    if (pendingTimerRef.current !== 0) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = 0;
    }
    pendingTimerKeyRef.current = '';
    pendingTimerBaseKeyRef.current = '';
    pendingTimerZoomRef.current = 0;
    pendingTimerDprRef.current = 0;
  };

  const clearSpinTimer = () => {
    if (spinTimerRef.current !== 0) {
      window.clearTimeout(spinTimerRef.current);
      spinTimerRef.current = 0;
    }
  };

  const cancelInFlightMac = (reason: string) => {
    const cur = inFlightMacRef.current;
    if (cur) {
      inFlightMacRef.current = null;
      cur.handle.cancel(reason);
    }
  };

  const abortInFlight = (reason: string) => {
    clearPendingTimer();
    clearSpinTimer();
    cancelInFlightMac(reason);
    const canvas = canvasRef.current;
    if (inFlightRenderKeyRef.current !== '') {
      inFlightRenderKeyRef.current = '';
      inFlightBaseKeyRef.current = '';
      inFlightZoomRef.current = 0;
      if (canvas && !useGpuCanvas) {
        cancelCanvasRenderTask(canvas, reason);
      }
    }
    setShowSpin(false);
  };

  // 组件挂载/卸载生命周期置顶（确保 StrictMode remount 时在后续渲染 Effect 之前将 unmountedRef 复位为 false）
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearPendingTimer();
      clearSpinTimer();
      const macJob = inFlightMacRef.current;
      if (macJob) {
        inFlightMacRef.current = null;
        macJob.handle.cancel('unmount');
      }
      const canvas = canvasRef.current;
      inFlightRenderKeyRef.current = '';
      inFlightBaseKeyRef.current = '';
      inFlightZoomRef.current = 0;
      if (canvas) {
        if (bitmapRendererCtxCache.has(canvas)) {
          releaseGpuCanvasBitmap(canvas);
        } else {
          cancelCanvasRenderTask(canvas, 'unmount');
          canvas.width = 0;
          canvas.height = 0;
        }
      }
      hasGpuBitmapRef.current = false;
      renderedDocKeyRef.current = '';
      renderedKeyRef.current = '';
      renderedBaseKeyRef.current = '';
      renderedZoomRef.current = 0;
      renderedDprRef.current = 0;
    };
  }, []);

  // 监听进入预渲染区与离开内存保留区（常驻模式下无需注册 keepObserver，减少一半 Observer 实例）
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
      renderObserver.observe(target);

      if (!isMacResidentMode) {
        keepObserver = new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (entry) setInKeepZone(entry.isIntersecting);
          },
          { root, rootMargin: `${keepMarginPx}px 0px`, threshold: 0 },
        );
        keepObserver.observe(target);
      }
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
  }, [
    scrollRootRef,
    rootMarginPx,
    keepMarginPx,
    isMacResidentMode,
    docToken,
    bytesFp,
  ]);

  // macOS UMA 常驻模式（页数 <= 32）下彻底关闭滚动驱逐（shouldEvict = false），上下高速往返滑动 0ms 瞬现；
  // 超长文档（> 32 页）或非 Mac 2D 路径保留 evictDistance 窗口驱逐保护显存。
  const shouldEvict = isMacResidentMode
    ? false
    : !inRenderZone &&
      !isActivePage &&
      (activePageIndex !== undefined ? isFarByActive : !inKeepZone);
  const shouldRender = (inRenderZone || isActivePage) && !shouldEvict;

  useEffect(() => {
    if (!shouldEvict) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const hasActiveOrPixels =
      hasGpuBitmapRef.current ||
      renderedKeyRef.current !== '' ||
      inFlightRenderKeyRef.current !== '' ||
      inFlightMacRef.current !== null ||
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
        gpu: useGpuCanvas,
      });
    }
    if (useGpuCanvas) {
      releaseGpuCanvasBitmap(canvas);
    } else {
      canvas.width = 0;
      canvas.height = 0;
    }
    hasGpuBitmapRef.current = false;
    renderedDocKeyRef.current = '';
    renderedKeyRef.current = '';
    renderedBaseKeyRef.current = '';
    renderedZoomRef.current = 0;
    renderedDprRef.current = 0;
  }, [shouldEvict, pageIndex, activePageIndex, evictDistance, useGpuCanvas]);

  /* ===================== 路径 A：macOS 双路 OffscreenCanvas + 双级 ImageBitmap (IOSurface) 常驻 ===================== */
  useEffect(() => {
    if (!useGpuCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const baseKey = `${docKey}|${pageIndex}|${normRotation}`;
    const isVisible = inRenderZone || isActivePage;
    const isPriorityFocus =
      isActivePage || (activePageIndex === undefined && pageIndex === 0);

    // 切换不同文档/订单时，立即擦除旧单残留画面避免短暂串单残影（同文档缩放/升格则保留旧 ImageBitmap 零闪白）
    if (
      hasGpuBitmapRef.current &&
      renderedDocKeyRef.current !== '' &&
      renderedDocKeyRef.current !== docKey
    ) {
      abortInFlight('doc_changed');
      releaseGpuCanvasBitmap(canvas);
      hasGpuBitmapRef.current = false;
      renderedDocKeyRef.current = '';
      renderedBaseKeyRef.current = '';
      renderedKeyRef.current = '';
      renderedZoomRef.current = 0;
      renderedDprRef.current = 0;
    }

    // 超长文档（> 32 页）非可见页不执行离屏预铺，离开渲染区即取消未完成请求
    if (!isMacResidentMode && !isVisible) {
      if (pendingTimerRef.current !== 0 || inFlightMacRef.current !== null) {
        abortInFlight(shouldEvict ? 'evict' : 'out_of_render_zone');
      }
      return;
    }

    const highDpr =
      typeof window !== 'undefined'
        ? Math.min(window.devicePixelRatio || 1, 2)
        : 1;
    const lowDpr = Math.min(MAC_RESIDENT_LOW_DPR, highDpr);

    const hasSamePageBitmap =
      hasGpuBitmapRef.current && renderedBaseKeyRef.current === baseKey;
    const isZoomMatched =
      hasSamePageBitmap &&
      isZoomWithinTolerance(renderedZoomRef.current, safeZoom);
    const isHighResSatisfied =
      isZoomMatched && renderedDprRef.current >= highDpr - 0.01;

    if (isHighResSatisfied) {
      if (pendingTimerRef.current !== 0) {
        clearPendingTimer();
      }
      const cur = inFlightMacRef.current;
      if (
        cur &&
        !(
          cur.baseKey === baseKey &&
          isZoomWithinTolerance(cur.zoom, safeZoom)
        )
      ) {
        cancelInFlightMac('render_key_changed');
      }
      clearSpinTimer();
      setShowSpin(false);
      return;
    }

    // 检查在途 Worker 任务：参数匹配则复用或原地提权，绝不无谓取消重启
    const curInFlight = inFlightMacRef.current;
    if (curInFlight) {
      const inFlightMatchesZoom =
        curInFlight.baseKey === baseKey &&
        isZoomWithinTolerance(curInFlight.zoom, safeZoom);
      if (!inFlightMatchesZoom) {
        cancelInFlightMac('render_key_changed');
      } else if (curInFlight.dpr >= highDpr - 0.01) {
        // 已在途渲染高清版：若当前页已滚入可见区，直接提权为 activeHigh 插队加速
        if (isVisible && curInFlight.priority !== MAC_PRIORITY_ACTIVE_HIGH) {
          curInFlight.priority = MAC_PRIORITY_ACTIVE_HIGH;
          curInFlight.handle.promoteToActiveHigh(isPriorityFocus);
        }
        if (pendingTimerRef.current !== 0) {
          clearPendingTimer();
        }
        return;
      } else {
        // 已在途渲染 residentLow (0.85x) 底图：
        // - 仍在离屏则继续等它画完（完成后会自动排入 residentUpgrade）；
        // - 若已滑入可见区则取消未完的低清任务，立即 0ms 改发 activeHigh 直出高清！
        if (!isVisible) {
          if (pendingTimerRef.current !== 0) {
            clearPendingTimer();
          }
          return;
        }
        cancelInFlightMac('upgraded_to_visible_high');
      }
    }

    // 决定本次目标 DPR、优先级与启动延迟
    let targetDpr: number;
    let targetPriority: MacRenderPriority;
    let delayMs: number;

    if (isVisible) {
      targetDpr = highDpr;
      targetPriority = MAC_PRIORITY_ACTIVE_HIGH;
      if (hasSamePageBitmap && !isZoomMatched) {
        // 滚轮缩放：保持画布上旧 ImageBitmap 随 CSS 尺寸 120fps 硬件缩放不闪白，停稳后无缝替换
        delayMs = Math.max(0, zoomDebounceMs);
      } else if (!isMacResidentMode && !isPriorityFocus && !hasSamePageBitmap) {
        // 仅 > 32 页超长文档掠过空白中间页时保留 90ms 防抖
        delayMs = SKIM_RENDER_DEBOUNCE_MS;
      } else {
        // 可见页（含 <= 32 页常驻模式）：0ms 立即请求 activeHigh，彻底消灭 90ms 延迟
        delayMs = 0;
      }
    } else {
      // 离屏常驻页（isMacResidentMode === true）
      if (!hasSamePageBitmap) {
        // 首次挂载尚无底图：按 40 + pageIndex * 12 ms 错峰派发 residentLow 快速铺满全本底图
        targetDpr = lowDpr;
        targetPriority = MAC_PRIORITY_RESIDENT_LOW;
        delayMs =
          MAC_RESIDENT_STAGGER_BASE_MS +
          pageIndex * MAC_RESIDENT_STAGGER_STEP_MS;
      } else if (isZoomMatched) {
        // 已有 0.85x 底图：0ms 入池排入 residentUpgrade，由调度池在空闲期静默升格为 2x Retina
        targetDpr = highDpr;
        targetPriority = MAC_PRIORITY_RESIDENT_UPGRADE;
        delayMs = 0;
      } else {
        // 已有同页旧缩放倍率 ImageBitmap 保底：缩放停稳后错峰静默升格到新倍率 2x Retina
        targetDpr = highDpr;
        targetPriority = MAC_PRIORITY_RESIDENT_UPGRADE;
        delayMs = Math.max(zoomDebounceMs, 140) + Math.min(pageIndex, 32) * 10;
      }
    }

    const timerKey = `${baseKey}|${safeZoom.toFixed(4)}|${targetDpr.toFixed(2)}`;
    if (pendingTimerRef.current !== 0) {
      const pendingMatches =
        pendingTimerBaseKeyRef.current === baseKey &&
        isZoomWithinTolerance(pendingTimerZoomRef.current, safeZoom) &&
        Math.abs(pendingTimerDprRef.current - targetDpr) < 0.02;
      if (pendingMatches && delayMs > 0) {
        return;
      }
      clearPendingTimer();
    }

    const fallbackTo2d = () => {
      if (unmountedRef.current) return;
      clearPendingTimer();
      clearSpinTimer();
      setShowSpin(false);
      cancelInFlightMac('fallback_2d');
      releaseGpuCanvasBitmap(canvasRef.current);
      hasGpuBitmapRef.current = false;
      renderedDocKeyRef.current = '';
      renderedBaseKeyRef.current = '';
      renderedKeyRef.current = '';
      renderedZoomRef.current = 0;
      renderedDprRef.current = 0;
      setUse2dFallback(true);
    };

    const dispatchMacJob = (dprToRun: number, priorityToRun: MacRenderPriority) => {
      clearPendingTimer();
      const targetCanvas = canvasRef.current;
      if (unmountedRef.current || !targetCanvas) return;

      // 二次校验是否已满足
      if (
        hasGpuBitmapRef.current &&
        renderedBaseKeyRef.current === baseKey &&
        isZoomWithinTolerance(renderedZoomRef.current, safeZoom) &&
        renderedDprRef.current >= dprToRun - 0.01
      ) {
        return;
      }

      const bitmapCtx = acquireBitmapRendererContext(targetCanvas);
      if (!bitmapCtx) {
        fallbackTo2d();
        return;
      }

      const handle = requestMacOffscreenRender({
        bytes,
        fingerprint: bytesFp,
        pageNumber: pageIndex + 1,
        scale: safeZoom,
        dpr: dprToRun,
        extraRotation: normRotation,
        priority: priorityToRun,
        isFocusTarget: isPriorityFocus,
      });

      const jobState: InFlightMacState = {
        handle,
        docKey,
        baseKey,
        zoom: safeZoom,
        dpr: dprToRun,
        priority: priorityToRun,
      };
      inFlightMacRef.current = jobState;

      clearSpinTimer();
      // 仅当可见页且画布完全空白（无任何旧图或 0.85x 底图）时才在 180ms 后显示 <Spin>
      if (
        priorityToRun === MAC_PRIORITY_ACTIVE_HIGH &&
        !(hasGpuBitmapRef.current && renderedBaseKeyRef.current === baseKey)
      ) {
        spinTimerRef.current = window.setTimeout(() => {
          spinTimerRef.current = 0;
          if (!unmountedRef.current && inFlightMacRef.current === jobState) {
            setShowSpin(true);
          }
        }, SPIN_SHOW_DELAY_MS);
      }

      void handle.promise
        .then((res) => {
          const liveCanvas = canvasRef.current;
          if (
            unmountedRef.current ||
            !liveCanvas ||
            inFlightMacRef.current !== jobState
          ) {
            // 组件已卸载或任务已被新请求取代：立即 close() 释放 IOSurface 显存！
            try {
              res.bitmap.close();
            } catch {
              // 忽略重复 close
            }
            return;
          }

          inFlightMacRef.current = null;
          clearSpinTimer();
          setShowSpin(false);

          const ctx = acquireBitmapRendererContext(liveCanvas);
          if (!ctx) {
            try {
              res.bitmap.close();
            } catch {
              // 忽略重复 close
            }
            fallbackTo2d();
            return;
          }

          try {
            ctx.transferFromImageBitmap(res.bitmap);
          } catch {
            try {
              res.bitmap.close();
            } catch {
              // 忽略重复 close
            }
            fallbackTo2d();
            return;
          }

          hasGpuBitmapRef.current = true;
          renderedDocKeyRef.current = docKey;
          renderedBaseKeyRef.current = baseKey;
          renderedKeyRef.current = `${baseKey}|${safeZoom.toFixed(4)}`;
          renderedZoomRef.current = safeZoom;
          renderedDprRef.current = res.dpr;

          onRenderedRef.current?.({
            width: res.width,
            height: res.height,
            originalWidth: res.originalWidth,
            originalHeight: res.originalHeight,
            pageIndex,
          });

          // 若本次完成的是 residentLow (0.85x) 底图，立即无感排入 residentUpgrade 在空闲期静默替换为 2x Retina！
          if (
            !unmountedRef.current &&
            isMacResidentMode &&
            res.dpr < highDpr - 0.01
          ) {
            const nextPriority = isVisibleRef.current
              ? MAC_PRIORITY_ACTIVE_HIGH
              : MAC_PRIORITY_RESIDENT_UPGRADE;
            dispatchMacJob(highDpr, nextPriority);
          }
        })
        .catch((err) => {
          if (unmountedRef.current) return;
          if (inFlightMacRef.current === jobState) {
            inFlightMacRef.current = null;
            clearSpinTimer();
            setShowSpin(false);
          }
          if (!isCancelError(err)) {
            // 任何单次 Worker 非取消异常均无缝降级到主线程 2D 渲染路径，绝不白屏
            fallbackTo2d();
          }
        });
    };

    if (delayMs > 0) {
      pendingTimerKeyRef.current = timerKey;
      pendingTimerBaseKeyRef.current = baseKey;
      pendingTimerZoomRef.current = safeZoom;
      pendingTimerDprRef.current = targetDpr;
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = 0;
        pendingTimerKeyRef.current = '';
        pendingTimerBaseKeyRef.current = '';
        pendingTimerZoomRef.current = 0;
        pendingTimerDprRef.current = 0;
        dispatchMacJob(targetDpr, targetPriority);
      }, delayMs);
    } else {
      dispatchMacJob(targetDpr, targetPriority);
    }
  }, [
    useGpuCanvas,
    isMacResidentMode,
    inRenderZone,
    isActivePage,
    shouldEvict,
    activePageIndex === undefined,
    bytes,
    bytesFp,
    docKey,
    pageIndex,
    safeZoom,
    normRotation,
    zoomDebounceMs,
  ]);

  /* ===================== 路径 B：非 Mac / Windows / 降级兜底 2D Canvas 路径（100% 保持原行为） ===================== */
  useEffect(() => {
    if (useGpuCanvas) return;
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
          renderedDocKeyRef.current = docKey;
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
    useGpuCanvas,
    shouldRender,
    shouldEvict,
    isActivePage,
    activePageIndex === undefined,
    bytes,
    bytesFp,
    docKey,
    docToken,
    pageIndex,
    safeZoom,
    normRotation,
    zoomDebounceMs,
  ]);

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
        key={useGpuCanvas ? 'gpu-bitmap' : 'cpu-2d'}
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
    prev.totalPages !== next.totalPages ||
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

  // 若已知处于 macOS <= 32 页全本常驻模式（关闭驱逐），跨越 evictDistance 无需重渲染
  const knownMacResident =
    prev.totalPages !== undefined &&
    prev.totalPages > 0 &&
    prev.totalPages <= MAC_RESIDENT_MAX_PAGES &&
    canUseMacOffscreenGpu();
  if (!knownMacResident) {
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
  }

  return shallowEqualStyle(prev.style, next.style);
});

PdfPageCanvas.displayName = 'PdfPageCanvas';
export default PdfPageCanvas;
