/**
 * macOS 双路独立 Web Worker + OffscreenCanvas 零拷贝 GPU 渲染调度池
 *
 * 架构要点：
 * 1. 严格平台与能力探测 `canUseMacOffscreenGpu()`：仅在 macOS 且完整支持 Worker + OffscreenCanvas
 *    + createImageBitmap + ImageBitmapRenderingContext ('bitmaprenderer') 时启用；其余环境 100% 走原 2D 路径。
 * 2. 双路常驻模块 Worker 槽位：按文档 fingerprint 轮询固定绑定槽位（如双栏对比编辑器左栏老单绑定 Worker #0、
 *    右栏新单绑定 Worker #1，实现双核真并行且命中各自 Worker 内的 6-LRU PDFDocumentProxy 缓存）。
 * 3. 零重复字节拷贝：每个文档仅首次向绑定 Worker 传输一次 ArrayBuffer（Transferable），后续翻页/缩放仅传轻量参数；
 *    若 Worker 侧 LRU 已淘汰返回 NEED_BYTES，自动无感补发一次字节重试。
 * 4. 三级优先级与滚动让路：
 *    - 0 = activeHigh（可见/活跃页 Retina 高清直出）
 *    - 1 = residentLow（离屏页 ~0.85x 极速底图消灭白板）
 *    - 2 = residentUpgrade（后台空闲期静默升格 2x Retina）
 *    当存在 activeHigh 或用户正在滚动（isPdfUiBusy）时暂缓派发 residentUpgrade，优先保障 120Hz 滚动帧率；
 *    过期/取消任务返回 ImageBitmap 时立即调用 bitmap.close() 释放 Metal IOSurface 显存。
 */

import { IS_MAC } from '../platform';
import { isPerfLogEnabled, perfLog } from '../perfLogger';
import type { RenderResult } from './types';
import type {
  MacWorkerInboundMessage,
  MacWorkerOutboundMessage,
} from './macRenderWorker';

export type MacRenderPriority = 0 | 1 | 2;

/** 优先级 0：当前可见/活跃页 Retina 高清直出 */
export const MAC_PRIORITY_ACTIVE_HIGH: MacRenderPriority = 0;
/** 优先级 1：离屏页 ~0.85x 极速底图防白板 */
export const MAC_PRIORITY_RESIDENT_LOW: MacRenderPriority = 1;
/** 优先级 2：后台空闲静默升格 2x Retina */
export const MAC_PRIORITY_RESIDENT_UPGRADE: MacRenderPriority = 2;

export interface MacOffscreenRenderRequest {
  bytes: Uint8Array;
  fingerprint: string;
  /** 1-based 页码 */
  pageNumber: number;
  /** CSS 缩放倍率 */
  scale: number;
  /** 目标光栅化 DPR */
  dpr: number;
  /** 额外旋转角度 */
  extraRotation?: number;
  /** 三级优先级 */
  priority: MacRenderPriority;
  /** 同为 activeHigh 时是否当前焦点目标页（优先于周边预渲染可见页） */
  isFocusTarget?: boolean;
}

export interface MacOffscreenBitmapResult extends RenderResult {
  bitmap: ImageBitmap;
  bitmapWidth: number;
  bitmapHeight: number;
  dpr: number;
}

export interface MacOffscreenRenderHandle {
  readonly jobId: number;
  readonly promise: Promise<MacOffscreenBitmapResult>;
  /** 取消排队中或在途的 Worker 渲染任务 */
  cancel: (reason?: string) => void;
  /** 将排队中的高清升格任务原地提权为 activeHigh（离屏升格途中用户滑入视口时零浪费复用） */
  promoteToActiveHigh: (isFocusTarget?: boolean) => void;
}

const WORKER_SLOT_COUNT = 2;
const MAX_DOC_AFFINITY_ENTRIES = 64;
const UPGRADE_RESUME_DELAY_MS = 48;
const UPGRADE_STEP_GAP_MS = 12;
const UPGRADE_IDLE_WATCH_MS = 80;

let cachedCapability: boolean | null = null;
let workerPoolPermanentlyFailed = false;
let consecutiveWorkerFatalErrors = 0;

/**
 * 严格的平台与 GPU 离屏光栅化能力探测：
 * 仅在 macOS 且运行时完整支持 Worker、OffscreenCanvas (2D + transferToImageBitmap)、
 * createImageBitmap 与 HTMLCanvasElement.getContext('bitmaprenderer') 时返回 true。
 */
export function canUseMacOffscreenGpu(): boolean {
  if (!IS_MAC || workerPoolPermanentlyFailed) {
    return false;
  }
  if (cachedCapability !== null) {
    return cachedCapability;
  }
  try {
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof createImageBitmap !== 'function' ||
      typeof HTMLCanvasElement === 'undefined' ||
      typeof HTMLCanvasElement.prototype?.getContext !== 'function'
    ) {
      cachedCapability = false;
      return false;
    }

    const probeOffscreen = new OffscreenCanvas(1, 1);
    const hasOffscreen2d =
      typeof probeOffscreen.transferToImageBitmap === 'function' &&
      Boolean(probeOffscreen.getContext('2d'));
    probeOffscreen.width = 0;
    probeOffscreen.height = 0;
    if (!hasOffscreen2d) {
      cachedCapability = false;
      return false;
    }

    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    const bitmapCtx = probeCanvas.getContext('bitmaprenderer');
    const hasBitmapRenderer = Boolean(
      bitmapCtx && typeof bitmapCtx.transferFromImageBitmap === 'function',
    );
    probeCanvas.width = 0;
    probeCanvas.height = 0;

    cachedCapability = hasBitmapRenderer;
    return hasBitmapRenderer;
  } catch {
    cachedCapability = false;
    return false;
  }
}

/* ===================== 外部滚动/UI 繁忙状态注入（保持单向无环模块依赖） ===================== */

let externalBusyChecker: (() => boolean) | null = null;
let activeHighIdleListener: (() => void) | null = null;

export function setMacPoolExternalBusyChecker(checker: () => boolean): void {
  externalBusyChecker = checker;
}

export function setMacPoolActiveHighIdleListener(listener: () => void): void {
  activeHighIdleListener = listener;
}

function isExternalUiBusy(): boolean {
  return externalBusyChecker ? externalBusyChecker() : false;
}

/* ===================== 双路 Worker 槽位与任务模型 ===================== */

interface InternalMacJob {
  jobId: number;
  slotIndex: number;
  bytes: Uint8Array;
  fingerprint: string;
  pageNumber: number;
  pageIndex: number;
  scale: number;
  dpr: number;
  extraRotation: number;
  priority: MacRenderPriority;
  isFocusTarget: boolean;
  enqueuedAt: number;
  dispatchedAt: number;
  needBytesRetried: boolean;
  forceSendBytes: boolean;
  cancelled: boolean;
  settled: boolean;
  resolve: (res: MacOffscreenBitmapResult) => void;
  reject: (err: Error) => void;
}

interface WorkerSlot {
  index: number;
  worker: Worker | null;
  knownDocs: Set<string>;
  inFlight: InternalMacJob | null;
  queue: InternalMacJob[];
  upgradeCooldownUntil: number;
}

const slots: WorkerSlot[] = Array.from({ length: WORKER_SLOT_COUNT }, (_, index) => ({
  index,
  worker: null,
  knownDocs: new Set<string>(),
  inFlight: null,
  queue: [],
  upgradeCooldownUntil: 0,
}));

const docSlotAffinity = new Map<string, number>();
let nextAffinitySlot = 0;
let nextJobId = 1;
let hasEverRenderedSuccessfully = false;
let upgradeResumeTimer: ReturnType<typeof setTimeout> | null = null;
let upgradeWatchTimer: ReturnType<typeof setTimeout> | null = null;

function resolveSlotIndexForDoc(fingerprint: string): number {
  const existing = docSlotAffinity.get(fingerprint);
  if (existing !== undefined) {
    // 刷新 LRU 顺序
    docSlotAffinity.delete(fingerprint);
    docSlotAffinity.set(fingerprint, existing);
    return existing;
  }
  const assigned = nextAffinitySlot % WORKER_SLOT_COUNT;
  nextAffinitySlot = (nextAffinitySlot + 1) % WORKER_SLOT_COUNT;
  docSlotAffinity.set(fingerprint, assigned);
  if (docSlotAffinity.size > MAX_DOC_AFFINITY_ENTRIES) {
    const oldestKey = docSlotAffinity.keys().next().value;
    if (oldestKey !== undefined) {
      docSlotAffinity.delete(oldestKey);
    }
  }
  return assigned;
}

/**
 * 当前是否存在在途或排队的 activeHigh 高优主画布渲染任务。
 * 供 cache.ts 的 isPdfUiBusy() 联合判定，使缩略图与后台批量识别主动让路。
 */
export function hasActiveHighMacRenderJobs(): boolean {
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.inFlight && !slot.inFlight.cancelled && slot.inFlight.priority === MAC_PRIORITY_ACTIVE_HIGH) {
      return true;
    }
    for (let j = 0; j < slot.queue.length; j++) {
      if (slot.queue[j].priority === MAC_PRIORITY_ACTIVE_HIGH) {
        return true;
      }
    }
  }
  return false;
}

function hasPendingUpgradeJobs(): boolean {
  for (let i = 0; i < slots.length; i++) {
    const q = slots[i].queue;
    for (let j = 0; j < q.length; j++) {
      if (q[j].priority === MAC_PRIORITY_RESIDENT_UPGRADE) {
        return true;
      }
    }
  }
  return false;
}

function isUpgradeDispatchPaused(): boolean {
  return hasActiveHighMacRenderJobs() || isExternalUiBusy();
}

function clearUpgradeTimers(): void {
  if (upgradeResumeTimer !== null) {
    clearTimeout(upgradeResumeTimer);
    upgradeResumeTimer = null;
  }
  if (upgradeWatchTimer !== null) {
    clearTimeout(upgradeWatchTimer);
    upgradeWatchTimer = null;
  }
}

function ensureUpgradeIdleWatch(): void {
  if (upgradeWatchTimer !== null || !hasPendingUpgradeJobs()) {
    return;
  }
  upgradeWatchTimer = setTimeout(() => {
    upgradeWatchTimer = null;
    if (!hasPendingUpgradeJobs()) {
      return;
    }
    if (!isUpgradeDispatchPaused()) {
      pumpAllSlots();
    } else {
      ensureUpgradeIdleWatch();
    }
  }, UPGRADE_IDLE_WATCH_MS);
}

function scheduleUpgradePump(delayMs: number): void {
  if (!hasPendingUpgradeJobs()) {
    return;
  }
  if (upgradeResumeTimer !== null) {
    return;
  }
  const waitMs = Math.max(0, delayMs);
  upgradeResumeTimer = setTimeout(() => {
    upgradeResumeTimer = null;
    pumpAllSlots();
  }, waitMs);
}

/**
 * 由 cache.ts 在滚动停止（setPdfScrollBusy(..., false)）或 2D 队列空闲时调用，
 * 平滑唤醒暂缓中的后台 Retina 2x 升格队列。
 */
export function notifyMacOffscreenScrollIdle(): void {
  if (!hasPendingUpgradeJobs()) return;
  if (!isUpgradeDispatchPaused()) {
    scheduleUpgradePump(UPGRADE_RESUME_DELAY_MS);
  } else {
    ensureUpgradeIdleWatch();
  }
}

function postToWorker(worker: Worker, msg: MacWorkerInboundMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    worker.postMessage(msg, transfer);
  } else {
    worker.postMessage(msg);
  }
}

function ensureSlotWorker(slot: WorkerSlot): Worker {
  if (slot.worker) {
    return slot.worker;
  }

  const worker = new Worker(new URL('./macRenderWorker.ts', import.meta.url), {
    type: 'module',
    name: `npl-mac-pdf-gpu-${slot.index}`,
  });

  worker.onmessage = (event: MessageEvent<unknown>) => {
    const raw = event.data;
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<MacWorkerOutboundMessage>;
    if (msg.__nplMacWorker !== true || typeof msg.jobId !== 'number') return;

    handleWorkerMessage(slot, msg as MacWorkerOutboundMessage);
  };

  worker.onerror = (event: ErrorEvent) => {
    event.preventDefault();
    handleWorkerFatalFailure(
      slot,
      new Error(event.message || `macRenderWorker #${slot.index} 运行异常`),
    );
  };

  worker.onmessageerror = () => {
    handleWorkerFatalFailure(
      slot,
      new Error(`macRenderWorker #${slot.index} 消息反序列化失败`),
    );
  };

  slot.worker = worker;
  slot.knownDocs.clear();
  return worker;
}

function handleWorkerFatalFailure(slot: WorkerSlot, err: Error): void {
  if (slot.worker) {
    try {
      slot.worker.terminate();
    } catch {
      // 忽略终止异常
    }
    slot.worker = null;
  }
  slot.knownDocs.clear();

  consecutiveWorkerFatalErrors += 1;
  if (!hasEverRenderedSuccessfully && consecutiveWorkerFatalErrors >= WORKER_SLOT_COUNT) {
    // 若从未成功产出任何帧且连续报错（如特殊沙箱拦截模块 Worker），自动熔断回退 2D
    workerPoolPermanentlyFailed = true;
  }

  const current = slot.inFlight;
  slot.inFlight = null;
  if (current && !current.settled) {
    current.settled = true;
    current.reject(err);
  }
  if (current?.priority === MAC_PRIORITY_ACTIVE_HIGH && !hasActiveHighMacRenderJobs()) {
    activeHighIdleListener?.();
  }

  if (workerPoolPermanentlyFailed) {
    // 排空所有等待队列，交由调用方无缝切换 2D fallback
    for (let i = 0; i < slots.length; i++) {
      const pending = slots[i].queue.splice(0, slots[i].queue.length);
      for (const job of pending) {
        if (!job.settled) {
          job.settled = true;
          job.reject(err);
        }
      }
    }
    clearUpgradeTimers();
    return;
  }

  pumpAllSlots();
}

function dispatchJobToWorker(slot: WorkerSlot, job: InternalMacJob): void {
  let worker: Worker;
  try {
    worker = ensureSlotWorker(slot);
  } catch (err) {
    handleWorkerFatalFailure(
      slot,
      err instanceof Error ? err : new Error(String(err)),
    );
    if (!job.settled) {
      job.settled = true;
      job.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return;
  }

  slot.inFlight = job;
  job.dispatchedAt = performance.now();

  const shouldTransferBytes =
    job.forceSendBytes || !slot.knownDocs.has(job.fingerprint);
  job.forceSendBytes = false;

  if (shouldTransferBytes) {
    const pdfBuffer = job.bytes.slice().buffer;
    slot.knownDocs.add(job.fingerprint);
    postToWorker(
      worker,
      {
        __nplMacWorker: true,
        type: 'RENDER',
        jobId: job.jobId,
        fingerprint: job.fingerprint,
        pdfBuffer,
        pageNumber: job.pageNumber,
        scale: job.scale,
        dpr: job.dpr,
        extraRotation: job.extraRotation,
      },
      [pdfBuffer],
    );
  } else {
    postToWorker(worker, {
      __nplMacWorker: true,
      type: 'RENDER',
      jobId: job.jobId,
      fingerprint: job.fingerprint,
      pageNumber: job.pageNumber,
      scale: job.scale,
      dpr: job.dpr,
      extraRotation: job.extraRotation,
    });
  }
}

function pickNextJobIndex(slot: WorkerSlot, pauseUpgrade: boolean, nowMs: number): number {
  const q = slot.queue;
  if (q.length === 0) return -1;

  let bestIdx = -1;
  let bestPriority = 99;
  let bestFocus = false;

  for (let i = 0; i < q.length; i++) {
    const job = q[i];
    if (job.cancelled || job.settled) {
      continue;
    }
    if (job.priority === MAC_PRIORITY_RESIDENT_UPGRADE) {
      if (pauseUpgrade || nowMs < slot.upgradeCooldownUntil) {
        continue;
      }
    }
    if (
      job.priority < bestPriority ||
      (job.priority === bestPriority &&
        job.priority === MAC_PRIORITY_ACTIVE_HIGH &&
        job.isFocusTarget &&
        !bestFocus)
    ) {
      bestIdx = i;
      bestPriority = job.priority;
      bestFocus = job.isFocusTarget;
      if (bestPriority === MAC_PRIORITY_ACTIVE_HIGH && bestFocus) {
        break;
      }
    }
  }

  return bestIdx;
}

function pumpSlot(slot: WorkerSlot): void {
  if (slot.inFlight !== null || slot.queue.length === 0) {
    return;
  }

  // 先清理可能已标记取消的残留项
  for (let i = slot.queue.length - 1; i >= 0; i--) {
    if (slot.queue[i].cancelled || slot.queue[i].settled) {
      slot.queue.splice(i, 1);
    }
  }
  if (slot.queue.length === 0) {
    return;
  }

  const pauseUpgrade = isUpgradeDispatchPaused();
  const nowMs = Date.now();
  const nextIdx = pickNextJobIndex(slot, pauseUpgrade, nowMs);

  if (nextIdx < 0) {
    if (pauseUpgrade) {
      ensureUpgradeIdleWatch();
    } else if (nowMs < slot.upgradeCooldownUntil) {
      scheduleUpgradePump(slot.upgradeCooldownUntil - nowMs);
    }
    return;
  }

  const [job] = slot.queue.splice(nextIdx, 1);
  dispatchJobToWorker(slot, job);
}

function pumpAllSlots(): void {
  for (let i = 0; i < slots.length; i++) {
    pumpSlot(slots[i]);
  }
}

function handleWorkerMessage(slot: WorkerSlot, msg: MacWorkerOutboundMessage): void {
  const current = slot.inFlight;

  if (msg.type === 'NEED_BYTES') {
    slot.knownDocs.delete(msg.fingerprint);
    if (current && current.jobId === msg.jobId && !current.cancelled && !current.settled) {
      if (!current.needBytesRetried) {
        current.needBytesRetried = true;
        current.forceSendBytes = true;
        slot.inFlight = null;
        dispatchJobToWorker(slot, current);
        return;
      }
      slot.inFlight = null;
      current.settled = true;
      current.reject(new Error('Worker 文档缓存补发字节后仍无法加载'));
    } else if (current && current.jobId === msg.jobId) {
      slot.inFlight = null;
    }
    pumpAllSlots();
    return;
  }

  if (msg.type === 'RENDER_OK') {
    if (!current || current.jobId !== msg.jobId || current.cancelled || current.settled) {
      // 任务已取消或已被新 renderKey 取代：立即销毁 ImageBitmap 释放 Metal IOSurface 显存！
      try {
        msg.bitmap.close();
      } catch {
        // 忽略重复 close
      }
      if (current && current.jobId === msg.jobId) {
        slot.inFlight = null;
      }
      pumpAllSlots();
      return;
    }

    const finishedPriority = current.priority;
    slot.inFlight = null;
    current.settled = true;
    hasEverRenderedSuccessfully = true;
    consecutiveWorkerFatalErrors = 0;

    if (finishedPriority === MAC_PRIORITY_RESIDENT_UPGRADE) {
      slot.upgradeCooldownUntil = Date.now() + UPGRADE_STEP_GAP_MS;
    }

    if (isPerfLogEnabled()) {
      const doneAt = performance.now();
      perfLog('pdf_gpu', 'offscreen_render_done', {
        slot: slot.index,
        pageIndex: current.pageIndex,
        priority: finishedPriority,
        dpr: msg.dpr,
        zoom: Number(current.scale.toFixed(4)),
        bitmapW: msg.bitmapWidth,
        bitmapH: msg.bitmapHeight,
        queueWaitMs: Math.round((current.dispatchedAt - current.enqueuedAt) * 10) / 10,
        workerRenderMs: msg.renderMs,
        totalMs: Math.round((doneAt - current.enqueuedAt) * 10) / 10,
      });
    }

    current.resolve({
      bitmap: msg.bitmap,
      bitmapWidth: msg.bitmapWidth,
      bitmapHeight: msg.bitmapHeight,
      dpr: msg.dpr,
      width: msg.width,
      height: msg.height,
      originalWidth: msg.originalWidth,
      originalHeight: msg.originalHeight,
    });

    pumpAllSlots();
    if (finishedPriority === MAC_PRIORITY_ACTIVE_HIGH && !hasActiveHighMacRenderJobs()) {
      activeHighIdleListener?.();
    }
    if (!isUpgradeDispatchPaused() && hasPendingUpgradeJobs()) {
      scheduleUpgradePump(
        finishedPriority === MAC_PRIORITY_ACTIVE_HIGH
          ? UPGRADE_RESUME_DELAY_MS
          : UPGRADE_STEP_GAP_MS,
      );
    }
    return;
  }

  if (msg.type === 'RENDER_CANCELLED') {
    const wasActiveHigh = current?.priority === MAC_PRIORITY_ACTIVE_HIGH;
    if (current && current.jobId === msg.jobId) {
      slot.inFlight = null;
      if (!current.settled) {
        current.settled = true;
        current.reject(new Error('Render cancelled'));
      }
    }
    pumpAllSlots();
    if (wasActiveHigh && !hasActiveHighMacRenderJobs()) {
      activeHighIdleListener?.();
    }
    return;
  }

  if (msg.type === 'RENDER_ERROR') {
    const wasActiveHigh = current?.priority === MAC_PRIORITY_ACTIVE_HIGH;
    if (current && current.jobId === msg.jobId) {
      slot.inFlight = null;
      if (!current.settled) {
        current.settled = true;
        current.reject(new Error(msg.error || 'OffscreenCanvas Worker 渲染失败'));
      }
    }
    pumpAllSlots();
    if (wasActiveHigh && !hasActiveHighMacRenderJobs()) {
      activeHighIdleListener?.();
    }
  }
}

/**
 * 提交单页 macOS OffscreenCanvas GPU 光栅化任务。
 */
export function requestMacOffscreenRender(
  req: MacOffscreenRenderRequest,
): MacOffscreenRenderHandle {
  const jobId = nextJobId++;
  const slotIndex = resolveSlotIndexForDoc(req.fingerprint);
  const slot = slots[slotIndex];

  let resolvePromise!: (res: MacOffscreenBitmapResult) => void;
  let rejectPromise!: (err: Error) => void;

  const promise = new Promise<MacOffscreenBitmapResult>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const job: InternalMacJob = {
    jobId,
    slotIndex,
    bytes: req.bytes,
    fingerprint: req.fingerprint,
    pageNumber: req.pageNumber,
    pageIndex: Math.max(0, req.pageNumber - 1),
    scale: req.scale,
    dpr: req.dpr,
    extraRotation: req.extraRotation ?? 0,
    priority: req.priority,
    isFocusTarget: Boolean(req.isFocusTarget),
    enqueuedAt: performance.now(),
    dispatchedAt: 0,
    needBytesRetried: false,
    forceSendBytes: false,
    cancelled: false,
    settled: false,
    resolve: resolvePromise,
    reject: rejectPromise,
  };

  slot.queue.push(job);
  pumpSlot(slot);

  return {
    jobId,
    promise,
    cancel: (reason = 'manual') => {
      if (job.cancelled || job.settled) return;
      job.cancelled = true;

      const wasActiveHigh = job.priority === MAC_PRIORITY_ACTIVE_HIGH;
      const idx = slot.queue.indexOf(job);
      if (idx >= 0) {
        slot.queue.splice(idx, 1);
        job.settled = true;
        job.reject(new Error('Render cancelled'));
        if (isPerfLogEnabled()) {
          perfLog('pdf_gpu', 'offscreen_cancel', {
            slot: slot.index,
            pageIndex: job.pageIndex,
            priority: job.priority,
            reason,
            wasInFlight: false,
          });
        }
        if (wasActiveHigh && !hasActiveHighMacRenderJobs()) {
          activeHighIdleListener?.();
        }
        if (!isUpgradeDispatchPaused() && hasPendingUpgradeJobs()) {
          scheduleUpgradePump(UPGRADE_RESUME_DELAY_MS);
        }
        return;
      }

      if (slot.inFlight === job && slot.worker) {
        postToWorker(slot.worker, {
          __nplMacWorker: true,
          type: 'CANCEL',
          jobId: job.jobId,
        });
      }
      if (!job.settled) {
        job.settled = true;
        job.reject(new Error('Render cancelled'));
      }
      if (wasActiveHigh && !hasActiveHighMacRenderJobs()) {
        activeHighIdleListener?.();
      }
      if (isPerfLogEnabled()) {
        perfLog('pdf_gpu', 'offscreen_cancel', {
          slot: slot.index,
          pageIndex: job.pageIndex,
          priority: job.priority,
          reason,
          wasInFlight: true,
        });
      }
    },
    promoteToActiveHigh: (isFocusTarget = false) => {
      if (job.cancelled || job.settled) return;
      if (job.priority !== MAC_PRIORITY_ACTIVE_HIGH) {
        job.priority = MAC_PRIORITY_ACTIVE_HIGH;
      }
      if (isFocusTarget) {
        job.isFocusTarget = true;
      }
      pumpSlot(slot);
    },
  };
}

/**
 * 同步通知所有已启动的 macOS 渲染 Worker 清空内部 6-LRU PDFDocumentProxy 缓存。
 * 由 clearPdfDocumentCache() 统一联动调用。
 */
export function clearMacOffscreenDocCache(): void {
  docSlotAffinity.clear();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    slot.knownDocs.clear();
    if (slot.worker) {
      postToWorker(slot.worker, {
        __nplMacWorker: true,
        type: 'CLEAR_DOCS',
      });
    }
  }
}
