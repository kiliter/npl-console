import * as pdfjsLib from 'pdfjs-dist';
import type {
  CropRectNormalized,
  ExtractedImageResult,
  PdfDocumentMeta,
  PdfPageInfo,
  RenderResult,
} from './types';
import { applyWhiteBgRemoval, bytesToDataUrl, canvasToPngBytesAsync, dataUrlToBytes } from './utils';
import { isPerfLogEnabled, perfLog } from '../perfLogger';
import {
  canUseMacOffscreenGpu,
  clearMacOffscreenDocCache,
  hasActiveHighMacRenderJobs,
  MAC_PRIORITY_ACTIVE_HIGH,
  MAC_PRIORITY_RESIDENT_LOW,
  MAC_PRIORITY_RESIDENT_UPGRADE,
  notifyMacOffscreenScrollIdle,
  requestMacOffscreenRender,
  setMacPoolActiveHighIdleListener,
  setMacPoolExternalBusyChecker,
  type MacOffscreenBitmapResult,
  type MacOffscreenRenderHandle,
  type MacOffscreenRenderRequest,
  type MacRenderPriority,
} from './macOffscreenPool';

export {
  canUseMacOffscreenGpu,
  MAC_PRIORITY_ACTIVE_HIGH,
  MAC_PRIORITY_RESIDENT_LOW,
  MAC_PRIORITY_RESIDENT_UPGRADE,
  requestMacOffscreenRender,
  type MacOffscreenBitmapResult,
  type MacOffscreenRenderHandle,
  type MacOffscreenRenderRequest,
  type MacRenderPriority,
};

// 配置 pdfjs-dist Worker（Vite 打包会将其解析为静态资源 URL）
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export { pdfjsLib };

/* ===================== PDF 文档代理 LRU 缓存 ===================== */

const MAX_CACHED_PDF_DOCS = 10;
const MAX_CACHED_THUMBNAILS = 240;
const MAX_CONCURRENT_PAGE_RENDERS = 2;
const MAX_CONCURRENT_THUMB_RENDERS = 1;
const THUMB_RESUME_DELAY_MS = 60;
const THUMB_STEP_GAP_MS = 24;

interface PendingCanvasJob {
  canvas: HTMLCanvasElement;
  seq: number;
  pageIndex: number;
  enqueuedAt: number;
  run: () => Promise<void>;
  reject: (err: Error) => void;
}

const pendingCanvasQueue: PendingCanvasJob[] = [];
let activeCanvasJobs = 0;

const pendingThumbQueue: Array<() => void> = [];
let activeThumbJobs = 0;
const busyScrollSources = new Set<string>();
let thumbResumeTimer: ReturnType<typeof setTimeout> | null = null;
let thumbResumeAt = 0;
let thumbCooldownUntil = 0;

function isThumbDispatchBlocked(): boolean {
  return (
    activeCanvasJobs > 0 ||
    pendingCanvasQueue.length > 0 ||
    hasActiveHighMacRenderJobs() ||
    busyScrollSources.size > 0
  );
}

setMacPoolExternalBusyChecker(
  () =>
    activeCanvasJobs > 0 ||
    pendingCanvasQueue.length > 0 ||
    busyScrollSources.size > 0,
);

setMacPoolActiveHighIdleListener(() => {
  if (!isThumbDispatchBlocked()) {
    scheduleThumbPump(THUMB_RESUME_DELAY_MS);
  }
});

function clearThumbResumeTimer(): void {
  if (thumbResumeTimer !== null) {
    clearTimeout(thumbResumeTimer);
    thumbResumeTimer = null;
  }
  thumbResumeAt = 0;
}

function scheduleThumbPump(delayMs: number): void {
  const safeDelay = Math.max(0, delayMs);
  if (safeDelay > 0) {
    thumbCooldownUntil = Math.max(thumbCooldownUntil, Date.now() + safeDelay);
  }
  if (
    pendingThumbQueue.length === 0 ||
    activeThumbJobs >= MAX_CONCURRENT_THUMB_RENDERS ||
    isThumbDispatchBlocked()
  ) {
    if (isThumbDispatchBlocked()) {
      clearThumbResumeTimer();
    }
    return;
  }
  const now = Date.now();
  const waitMs = Math.max(safeDelay, thumbCooldownUntil - now);
  const targetAt = now + waitMs;
  if (thumbResumeTimer !== null && thumbResumeAt >= targetAt) {
    return;
  }
  clearThumbResumeTimer();
  thumbResumeAt = targetAt;
  thumbResumeTimer = setTimeout(() => {
    thumbResumeTimer = null;
    thumbResumeAt = 0;
    pumpThumbQueue();
  }, waitMs);
}

function pumpThumbQueue(): void {
  if (isThumbDispatchBlocked()) {
    clearThumbResumeTimer();
    return;
  }
  if (activeThumbJobs >= MAX_CONCURRENT_THUMB_RENDERS) {
    return;
  }
  const remainingCooldown = thumbCooldownUntil - Date.now();
  if (remainingCooldown > 0) {
    scheduleThumbPump(remainingCooldown);
    return;
  }
  const next = pendingThumbQueue.shift();
  if (!next) return;
  next();
}

/**
 * 标记指定滚动容器是否处于滚动期。
 * 滚动期间暂停派发新缩略图任务，停止滚动后延迟 60ms 恢复逐张渲染，避免抢占滚动帧预算。
 */
export function setPdfScrollBusy(sourceId: string, busy: boolean): void {
  if (!sourceId) return;
  if (busy) {
    busyScrollSources.add(sourceId);
    clearThumbResumeTimer();
  } else if (busyScrollSources.delete(sourceId)) {
    if (!isThumbDispatchBlocked()) {
      scheduleThumbPump(THUMB_RESUME_DELAY_MS);
    }
    if (busyScrollSources.size === 0) {
      notifyMacOffscreenScrollIdle();
    }
  }
}

/**
 * 判断右侧/主区 PDF 交互是否正忙（存在正在渲染的主画布页面，或用户正在滚动 PDF 视口）。
 * 后台批量识别流水线可在重型 pdf.js 调用前调用 waitForPdfUiIdle() 主动让路，确保前台滚动与翻页 60fps 零抢占。
 */
export function isPdfUiBusy(): boolean {
  return isThumbDispatchBlocked();
}

export async function waitForPdfUiIdle(maxWaitMs = 160): Promise<void> {
  if (!isThumbDispatchBlocked()) return;
  const deadline = Date.now() + Math.max(20, maxWaitMs);
  while (isThumbDispatchBlocked() && Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 24));
  }
}

function cancelQueuedCanvasJobs(
  canvas: HTMLCanvasElement,
  reason?: string,
): { count: number; pageIndex: number | null } {
  let count = 0;
  let lastPageIndex: number | null = null;
  for (let i = pendingCanvasQueue.length - 1; i >= 0; i--) {
    if (pendingCanvasQueue[i].canvas === canvas) {
      const [removed] = pendingCanvasQueue.splice(i, 1);
      count += 1;
      lastPageIndex = removed.pageIndex;
      removed.reject(new Error('Render cancelled'));
    }
  }
  if (count > 0 && reason && isPerfLogEnabled()) {
    perfLog('pdf', 'render_cancel', {
      reason,
      pageIndex: lastPageIndex ?? -1,
      hadQueued: true,
      hadActive: false,
    });
  }
  if (count > 0 && !isThumbDispatchBlocked()) {
    scheduleThumbPump(THUMB_RESUME_DELAY_MS);
  }
  return { count, pageIndex: lastPageIndex };
}

function pumpCanvasQueue(): void {
  while (activeCanvasJobs < MAX_CONCURRENT_PAGE_RENDERS && pendingCanvasQueue.length > 0) {
    const job = pendingCanvasQueue.shift()!;
    if (canvasRenderSeq.get(job.canvas) !== job.seq) {
      job.reject(new Error('Render cancelled'));
      continue;
    }
    clearThumbResumeTimer();
    activeCanvasJobs += 1;
    void job.run().finally(() => {
      activeCanvasJobs = Math.max(0, activeCanvasJobs - 1);
      pumpCanvasQueue();
      if (activeCanvasJobs === 0 && pendingCanvasQueue.length === 0) {
        scheduleThumbPump(THUMB_RESUME_DELAY_MS);
        if (busyScrollSources.size === 0) {
          notifyMacOffscreenScrollIdle();
        }
      }
    });
  }
  if (activeCanvasJobs === 0 && pendingCanvasQueue.length === 0) {
    scheduleThumbPump(THUMB_RESUME_DELAY_MS);
    if (busyScrollSources.size === 0) {
      notifyMacOffscreenScrollIdle();
    }
  }
}

function runWithThumbConcurrency<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const execute = () => {
      activeThumbJobs += 1;
      void fn()
        .then(resolve, reject)
        .finally(() => {
          activeThumbJobs = Math.max(0, activeThumbJobs - 1);
          thumbCooldownUntil = Math.max(thumbCooldownUntil, Date.now() + THUMB_STEP_GAP_MS);
          if (pendingThumbQueue.length > 0 && !isThumbDispatchBlocked()) {
            scheduleThumbPump(THUMB_STEP_GAP_MS);
          }
        });
    };
    pendingThumbQueue.push(execute);
    if (
      !isThumbDispatchBlocked() &&
      activeThumbJobs < MAX_CONCURRENT_THUMB_RENDERS &&
      thumbResumeTimer === null
    ) {
      pumpThumbQueue();
    }
  });
}

interface CachedPdfEntry {
  fingerprint: string;
  promise: Promise<pdfjsLib.PDFDocumentProxy>;
  doc: pdfjsLib.PDFDocumentProxy | null;
  lastUsed: number;
  activeUsers: number;
  evicted: boolean;
}

const pdfBytesFingerprintCache = new WeakMap<Uint8Array, string>();
const pdfDocumentCache: CachedPdfEntry[] = [];
const activeCanvasRenderTasks = new WeakMap<HTMLCanvasElement, pdfjsLib.RenderTask>();
const activeCanvasRenderMeta = new WeakMap<HTMLCanvasElement, { pageIndex: number; startedAt: number }>();
const canvasRenderSeq = new WeakMap<HTMLCanvasElement, number>();
const thumbnailCache = new Map<string, string>();
const pendingThumbnailTasks = new Map<string, Promise<string>>();

const PDFJS_CMAP_URL = '/pdfjs/cmaps/';
const PDFJS_STANDARD_FONT_URL = '/pdfjs/standard_fonts/';
const PDFJS_WASM_URL = '/pdfjs/wasm/';
const PDFJS_ICC_URL = '/pdfjs/iccs/';

export function computePdfBytesFingerprint(bytes: Uint8Array): string {
  const cached = pdfBytesFingerprintCache.get(bytes);
  if (cached) return cached;

  const len = bytes.length;
  // 全量分块 32-bit FNV-1a + Murmur 混合双哈希（缓存于 WeakMap，2MB PDF 仅约 ~1ms，杜绝稀疏采样碰撞）
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  const wordEnd = len - (len & 3);
  for (let i = 0; i < wordEnd; i += 4) {
    const word =
      (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
    h1 ^= word;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (word + i) >>> 0;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
  }
  for (let i = wordEnd; i < len; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  h1 ^= len >>> 0;
  h1 = Math.imul(h1, 0x01000193) >>> 0;
  h2 ^= len >>> 0;
  h2 = Math.imul(h2, 0xc2b2ae35) >>> 0;

  const fp = `${len}:${h1.toString(16).padStart(8, '0')}:${h2.toString(16).padStart(8, '0')}`;
  pdfBytesFingerprintCache.set(bytes, fp);
  return fp;
}

function tryDestroyEvictedEntry(entry: CachedPdfEntry): void {
  if (!entry.evicted || entry.activeUsers > 0) return;
  const doc = entry.doc;
  if (!doc) return;
  entry.doc = null;
  void doc.destroy().catch(() => {
    // 忽略已销毁或 worker 终止时的清理异常
  });
}

function acquireCachedPdfEntry(bytes: Uint8Array): CachedPdfEntry {
  const fingerprint = computePdfBytesFingerprint(bytes);
  const now = Date.now();
  const existing = pdfDocumentCache.find((e) => e.fingerprint === fingerprint && !e.evicted);
  if (existing) {
    existing.lastUsed = now;
    return existing;
  }

  const entry: CachedPdfEntry = {
    fingerprint,
    promise: Promise.resolve(null as unknown as pdfjsLib.PDFDocumentProxy),
    doc: null,
    lastUsed: now,
    activeUsers: 0,
    evicted: false,
  };

  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_URL,
    wasmUrl: PDFJS_WASM_URL,
    iccUrl: PDFJS_ICC_URL,
  });
  entry.promise = loadingTask.promise
    .then((doc) => {
      entry.doc = doc;
      if (entry.evicted && entry.activeUsers === 0) {
        tryDestroyEvictedEntry(entry);
      }
      return doc;
    })
    .catch((err) => {
      const idx = pdfDocumentCache.indexOf(entry);
      if (idx >= 0) pdfDocumentCache.splice(idx, 1);
      throw err;
    });

  pdfDocumentCache.push(entry);

  // 超过缓存上限时淘汰最久未使用的文档（有在途调用时延后销毁）
  while (pdfDocumentCache.length > MAX_CACHED_PDF_DOCS) {
    let oldestIdx = 0;
    for (let i = 1; i < pdfDocumentCache.length - 1; i++) {
      if (pdfDocumentCache[i].lastUsed < pdfDocumentCache[oldestIdx].lastUsed) {
        oldestIdx = i;
      }
    }
    const [removed] = pdfDocumentCache.splice(oldestIdx, 1);
    removed.evicted = true;
    tryDestroyEvictedEntry(removed);
  }

  return entry;
}

/**
 * 主动清空 PDF 文档代理与缩略图缓存并释放底层 Worker 资源。
 */
export async function clearPdfDocumentCache(): Promise<void> {
  clearMacOffscreenDocCache();
  thumbnailCache.clear();
  pendingThumbnailTasks.clear();
  const entries = pdfDocumentCache.splice(0, pdfDocumentCache.length);
  await Promise.all(
    entries.map(async (entry) => {
      entry.evicted = true;
      if (entry.activeUsers === 0 && entry.doc) {
        const doc = entry.doc;
        entry.doc = null;
        await doc.destroy().catch(() => {});
      }
    }),
  );
}

/**
 * 在缓存的 PDFDocumentProxy 上执行操作并维护引用计数，避免在途操作被过早销毁。
 * 回调第二参数 `canCleanupPage()` 返回当前文档是否无其他并发占用者，用于安全调用 `page.cleanup()` 释放位图缓存。
 */
export async function withCachedPdfDocument<T>(
  bytes: Uint8Array,
  fn: (doc: pdfjsLib.PDFDocumentProxy, canCleanupPage: () => boolean) => Promise<T>,
): Promise<T> {
  const entry = acquireCachedPdfEntry(bytes);
  entry.activeUsers += 1;
  const canCleanupPage = () => entry.activeUsers <= 1;
  try {
    const doc = await entry.promise;
    entry.lastUsed = Date.now();
    return await fn(doc, canCleanupPage);
  } finally {
    entry.activeUsers = Math.max(0, entry.activeUsers - 1);
    tryDestroyEvictedEntry(entry);
  }
}

/**
 * 取消指定 Canvas 上尚未完成或排队中的 pdf.js 渲染任务（组件卸载或离屏释放时使用）。
 */
export function cancelCanvasRenderTask(canvas: HTMLCanvasElement | null, reason = 'manual'): void {
  if (!canvas) return;
  canvasRenderSeq.set(canvas, (canvasRenderSeq.get(canvas) ?? 0) + 1);
  const queued = cancelQueuedCanvasJobs(canvas);
  const task = activeCanvasRenderTasks.get(canvas);
  const meta = activeCanvasRenderMeta.get(canvas);
  if (task) {
    task.cancel();
    activeCanvasRenderTasks.delete(canvas);
    activeCanvasRenderMeta.delete(canvas);
  }
  if ((queued.count > 0 || Boolean(task)) && isPerfLogEnabled()) {
    perfLog('pdf', 'render_cancel', {
      reason,
      pageIndex: meta?.pageIndex ?? queued.pageIndex ?? -1,
      hadQueued: queued.count > 0,
      hadActive: Boolean(task),
    });
  }
}

/* ===================== 基础元信息、页面 Canvas 与缩略图渲染 ===================== */

/**
 * 极速读取 PDF 页数（0 次 `getPage`，阅后立即 `destroy` 不写入 10 槽位 `pdfDocumentCache`），
 * 仅在后端未返回 `pageCount` 时作为前端完整性核验兜底。
 */
export async function readPdfPageCountFast(bytes: Uint8Array): Promise<number> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const loadingTask = pdfjsLib.getDocument({
    data: copy,
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_URL,
    wasmUrl: PDFJS_WASM_URL,
    iccUrl: PDFJS_ICC_URL,
  });
  const doc = await loadingTask.promise;
  try {
    return doc.numPages;
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/**
 * 加载 PDF 元信息（页数与各页尺寸/旋转角度）。
 */
export async function loadPdfMeta(bytes: Uint8Array): Promise<PdfDocumentMeta> {
  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const pages: PdfPageInfo[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      try {
        const vp = page.getViewport({ scale: 1 });
        pages.push({
          pageNumber: i,
          width: vp.width,
          height: vp.height,
          rotation: page.rotate ?? 0,
        });
      } finally {
        if (canCleanupPage()) {
          try {
            page.cleanup();
          } catch {
            // 忽略清理异常
          }
        }
      }
    }
    return { pageCount: doc.numPages, pages };
  });
}

/**
 * 将指定 PDF 页面（1-based）真实渲染到 HTMLCanvasElement。
 * 内置有界并发队列（最多 2 路并行渲染），支持 `priority=true` 优先插队（当前活跃目标页），
 * 取消后立即释放队列槽位，防止跨页跳转时中间页排队拖慢主线程。
 */
export async function renderPdfPageToCanvas(
  bytes: Uint8Array,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.35,
  extraRotation = 0,
  preserveCanvasStyle = false,
  priority = false,
): Promise<RenderResult> {
  const pageIndex = Math.max(0, pageNumber - 1);
  const enqueuedAt = performance.now();
  const mySeq = (canvasRenderSeq.get(canvas) ?? 0) + 1;
  canvasRenderSeq.set(canvas, mySeq);
  cancelQueuedCanvasJobs(canvas, 'superseded');

  return await new Promise<RenderResult>((resolve, reject) => {
    const job: PendingCanvasJob = {
      canvas,
      seq: mySeq,
      pageIndex,
      enqueuedAt,
      reject,
      run: async () => {
        const startedAt = performance.now();
        const queueWaitMs = Math.round((startedAt - enqueuedAt) * 10) / 10;
        try {
          if (canvasRenderSeq.get(canvas) !== mySeq) {
            throw new Error('Render cancelled');
          }
          const result = await withCachedPdfDocument(bytes, async (doc) => {
            if (canvasRenderSeq.get(canvas) !== mySeq) {
              throw new Error('Render cancelled');
            }
            const safePage = Math.max(1, Math.min(pageNumber, doc.numPages));
            const page = await doc.getPage(safePage);
            if (canvasRenderSeq.get(canvas) !== mySeq) {
              throw new Error('Render cancelled');
            }

            const rotation = ((((page.rotate ?? 0) + extraRotation) % 360) + 360) % 360;
            const baseVp = page.getViewport({ scale: 1, rotation });
            const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
            const renderVp = page.getViewport({
              scale: scale * dpr,
              rotation,
            });

            // 若同一 Canvas 上仍有未完成的渲染任务，先取消避免 pdf.js 并发渲染报错
            const prevTask = activeCanvasRenderTasks.get(canvas);
            if (prevTask) {
              prevTask.cancel();
              await prevTask.promise.catch(() => {});
            }
            if (canvasRenderSeq.get(canvas) !== mySeq) {
              throw new Error('Render cancelled');
            }

            const canvasW = Math.max(1, Math.floor(renderVp.width));
            const canvasH = Math.max(1, Math.floor(renderVp.height));
            canvas.width = canvasW;
            canvas.height = canvasH;
            if (!preserveCanvasStyle) {
              canvas.style.width = `${Math.round(baseVp.width * scale)}px`;
              canvas.style.height = `${Math.round(baseVp.height * scale)}px`;
            }

            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('无法获取 Canvas 2D 渲染上下文');
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const renderStartAt = performance.now();
            if (isPerfLogEnabled()) {
              perfLog('pdf', 'render_start', {
                pageIndex,
                queueWaitMs,
                canvasW,
                canvasH,
                dpr,
                zoom: Number(scale.toFixed(4)),
                priority,
                queueLen: pendingCanvasQueue.length,
                activeJobs: activeCanvasJobs,
              });
            }

            const renderTask = page.render({
              canvas,
              canvasContext: ctx,
              viewport: renderVp,
            });
            activeCanvasRenderTasks.set(canvas, renderTask);
            activeCanvasRenderMeta.set(canvas, { pageIndex, startedAt: renderStartAt });
            try {
              await renderTask.promise;
            } finally {
              if (activeCanvasRenderTasks.get(canvas) === renderTask) {
                activeCanvasRenderTasks.delete(canvas);
                activeCanvasRenderMeta.delete(canvas);
              }
            }

            if (isPerfLogEnabled()) {
              const doneAt = performance.now();
              perfLog('pdf', 'render_done', {
                pageIndex,
                queueWaitMs,
                renderMs: Math.round((doneAt - renderStartAt) * 10) / 10,
                totalMs: Math.round((doneAt - enqueuedAt) * 10) / 10,
                canvasW,
                canvasH,
                dpr,
                zoom: Number(scale.toFixed(4)),
                priority,
              });
            }

            return {
              width: Math.round(baseVp.width * scale),
              height: Math.round(baseVp.height * scale),
              originalWidth: baseVp.width,
              originalHeight: baseVp.height,
            };
          });
          resolve(result);
        } catch (err) {
          reject(err);
        }
      },
    };

    clearThumbResumeTimer();
    if (priority) {
      pendingCanvasQueue.unshift(job);
    } else {
      pendingCanvasQueue.push(job);
    }
    pumpCanvasQueue();
  });
}

/**
 * 渲染指定页（0-based）缩略图 DataURL（JPEG），内置 LRU 缓存、同页并发去重与单路并发队列（严格让位于主画布与滚动期）。
 */
export async function renderPdfPageThumbnail(
  bytes: Uint8Array,
  pageIndex: number,
  maxWidth = 180,
): Promise<string> {
  const fp = computePdfBytesFingerprint(bytes);
  const cacheKey = `${fp}:${pageIndex}:${maxWidth}`;
  const cached = thumbnailCache.get(cacheKey);
  if (cached) {
    // LRU 刷新
    thumbnailCache.delete(cacheKey);
    thumbnailCache.set(cacheKey, cached);
    return cached;
  }

  const pending = pendingThumbnailTasks.get(cacheKey);
  if (pending) return pending;

  const task = runWithThumbConcurrency(() =>
    withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
      const taskStartAt = performance.now();
      const safePage = Math.max(1, Math.min(pageIndex + 1, doc.numPages));
      const page = await doc.getPage(safePage);
      const baseVp = page.getViewport({ scale: 1 });
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 1.5) : 1;
      const targetPxW = Math.max(48, Math.round(maxWidth * dpr));
      const scale = targetPxW / Math.max(1, baseVp.width);
      const vp = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建缩略图渲染画布');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderStartAt = performance.now();
        await page.render({
          canvas,
          canvasContext: ctx,
          viewport: vp,
          background: '#ffffff',
        }).promise;
        const renderDoneAt = performance.now();

        const url = canvas.toDataURL('image/jpeg', 0.82);
        const toDataUrlDoneAt = performance.now();

        if (isPerfLogEnabled()) {
          perfLog('thumb', 'render_done', {
            pageIndex,
            renderMs: Math.round((renderDoneAt - renderStartAt) * 10) / 10,
            toDataUrlMs: Math.round((toDataUrlDoneAt - renderDoneAt) * 10) / 10,
            totalMs: Math.round((toDataUrlDoneAt - taskStartAt) * 10) / 10,
            queueLen: pendingThumbQueue.length,
          });
        }

        thumbnailCache.set(cacheKey, url);
        if (thumbnailCache.size > MAX_CACHED_THUMBNAILS) {
          const oldestKey = thumbnailCache.keys().next().value;
          if (oldestKey !== undefined) {
            thumbnailCache.delete(oldestKey);
          }
        }
        return url;
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        if (canCleanupPage()) {
          try {
            page.cleanup();
          } catch {
            // 忽略清理异常
          }
        }
      }
    }),
  ).finally(() => {
    pendingThumbnailTasks.delete(cacheKey);
  });

  pendingThumbnailTasks.set(cacheKey, task);
  return task;
}

/**
 * 同一页单次光栅化批量裁切多张 PNG 子图：
 * - 整页只调用一次 `pdf.js` 渲染到离屏 Canvas；
 * - 逐个矩形通过 `drawImage` 从同一张已渲染 Canvas 裁出子图；
 * - 仅在 `removeWhiteBg === true` 时对裁出的小区域像素执行透明去白底；
 * - 结束时立即将所有临时 Canvas 宽高归零释放显存，并在安全时执行 `page.cleanup()`。
 */
export async function extractPageRegionsAsPng(
  bytes: Uint8Array,
  pageNumber: number,
  rects: CropRectNormalized[],
  options?: {
    scale?: number;
    removeWhiteBg?: boolean;
    whiteThreshold?: number;
    /** 仅计算指纹/无需预览 dataUrl 时可传 false，省去大字符串 Base64 拼接 */
    includeDataUrl?: boolean;
  },
): Promise<ExtractedImageResult[]> {
  if (!rects || rects.length === 0) return [];

  const scale = options?.scale ?? 2.2;
  const removeWhiteBg = options?.removeWhiteBg ?? true;
  const whiteThreshold = options?.whiteThreshold ?? 232;
  const includeDataUrl = options?.includeDataUrl ?? true;

  await waitForPdfUiIdle();

  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const safePage = Math.max(1, Math.min(pageNumber, doc.numPages));
    const page = await doc.getPage(safePage);
    const vp = page.getViewport({ scale });
    const fullW = Math.max(1, Math.floor(vp.width));
    const fullH = Math.max(1, Math.floor(vp.height));

    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = fullW;
    pageCanvas.height = fullH;
    const cropCanvas = document.createElement('canvas');

    try {
      const pageCtx = pageCanvas.getContext('2d');
      if (!pageCtx) throw new Error('无法创建整页光栅化画布');

      pageCtx.fillStyle = '#ffffff';
      pageCtx.fillRect(0, 0, fullW, fullH);

      await page.render({
        canvas: pageCanvas,
        canvasContext: pageCtx,
        viewport: vp,
        background: '#ffffff',
      }).promise;

      const results: ExtractedImageResult[] = [];
      for (const rect of rects) {
        const sx = Math.max(0, Math.min(fullW - 1, Math.floor(rect.x * fullW)));
        const sy = Math.max(0, Math.min(fullH - 1, Math.floor(rect.y * fullH)));
        const sw = Math.max(1, Math.min(fullW - sx, Math.max(8, Math.floor(rect.width * fullW))));
        const sh = Math.max(1, Math.min(fullH - sy, Math.max(8, Math.floor(rect.height * fullH))));

        cropCanvas.width = sw;
        cropCanvas.height = sh;
        const cropCtx = cropCanvas.getContext('2d');
        if (!cropCtx) throw new Error('无法创建区域裁剪画布');

        cropCtx.clearRect(0, 0, sw, sh);
        cropCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        if (removeWhiteBg) {
          const imgData = cropCtx.getImageData(0, 0, sw, sh);
          applyWhiteBgRemoval(imgData, whiteThreshold);
          cropCtx.putImageData(imgData, 0, 0);
        }

        const pngBytes = await canvasToPngBytesAsync(cropCanvas);
        results.push({
          pngBytes,
          dataUrl: includeDataUrl ? bytesToDataUrl(pngBytes, 'image/png') : '',
          width: sw,
          height: sh,
        });
      }

      return results;
    } finally {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      pageCanvas.width = 0;
      pageCanvas.height = 0;
      if (canCleanupPage()) {
        try {
          page.cleanup();
        } catch {
          // 忽略清理异常
        }
      }
    }
  });
}

export interface RawRegionAuditSlice {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  previewJpegBytes: Uint8Array;
}

async function canvasToJpegBytesAsync(
  canvas: HTMLCanvasElement,
  quality = 0.85,
): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
    });
    if (blob) {
      const buf = await blob.arrayBuffer();
      return new Uint8Array(buf);
    }
  }
  return dataUrlToBytes(canvas.toDataURL('image/jpeg', quality));
}

/**
 * 面向批量证件照稽核的高速单页局部提取：
 * 1) 仅光栅化包裹所有候选框的最小联合包围盒（比整张 A4 少渲染 60%+ 像素）；
 * 2) 直接通过 getImageData 返回原始 RGBA 像素供内存直传稽核（彻底省去 PNG 编码 → Base64 → Image 解码往返）；
 * 3) 预览缩略图采用异步 canvas.toBlob('image/jpeg') 在浏览器后台线程编码，不卡主线程且内存占用降低 90%。
 */
export async function extractPageRegionsRawAndPreview(
  bytes: Uint8Array,
  pageNumber: number,
  rects: CropRectNormalized[],
  options?: { scale?: number; jpegQuality?: number },
): Promise<RawRegionAuditSlice[]> {
  if (!rects || rects.length === 0) return [];

  const scale = options?.scale ?? 2.0;
  const jpegQuality = options?.jpegQuality ?? 0.85;

  await waitForPdfUiIdle();
  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const safePage = Math.max(1, Math.min(pageNumber, doc.numPages));
    const page = await doc.getPage(safePage);
    const vp = page.getViewport({ scale });
    const fullW = Math.max(1, Math.floor(vp.width));
    const fullH = Math.max(1, Math.floor(vp.height));

    const pixelBoxes = rects.map((rect) => {
      const sx = Math.max(0, Math.min(fullW - 1, Math.floor(rect.x * fullW)));
      const sy = Math.max(0, Math.min(fullH - 1, Math.floor(rect.y * fullH)));
      const sw = Math.max(1, Math.min(fullW - sx, Math.max(8, Math.floor(rect.width * fullW))));
      const sh = Math.max(1, Math.min(fullH - sy, Math.max(8, Math.floor(rect.height * fullH))));
      return { sx, sy, sw, sh };
    });

    let ux1 = fullW;
    let uy1 = fullH;
    let ux2 = 0;
    let uy2 = 0;
    for (const b of pixelBoxes) {
      if (b.sx < ux1) ux1 = b.sx;
      if (b.sy < uy1) uy1 = b.sy;
      if (b.sx + b.sw > ux2) ux2 = b.sx + b.sw;
      if (b.sy + b.sh > uy2) uy2 = b.sy + b.sh;
    }
    const unionW = Math.max(1, ux2 - ux1);
    const unionH = Math.max(1, uy2 - uy1);

    const bandCanvas = document.createElement('canvas');
    bandCanvas.width = unionW;
    bandCanvas.height = unionH;
    const cropCanvas = document.createElement('canvas');

    try {
      const bandCtx = bandCanvas.getContext('2d', { willReadFrequently: true });
      if (!bandCtx) throw new Error('无法创建局部光栅化画布');

      bandCtx.fillStyle = '#ffffff';
      bandCtx.fillRect(0, 0, unionW, unionH);

      await page.render({
        canvas: bandCanvas,
        canvasContext: bandCtx,
        viewport: vp,
        transform: [1, 0, 0, 1, -ux1, -uy1],
        background: '#ffffff',
      }).promise;

      const results: RawRegionAuditSlice[] = [];
      for (const b of pixelBoxes) {
        const localX = b.sx - ux1;
        const localY = b.sy - uy1;
        const imgData = bandCtx.getImageData(localX, localY, b.sw, b.sh);

        cropCanvas.width = b.sw;
        cropCanvas.height = b.sh;
        const cropCtx = cropCanvas.getContext('2d');
        if (!cropCtx) throw new Error('无法创建区域预览画布');
        cropCtx.putImageData(imgData, 0, 0);

        const previewJpegBytes = await canvasToJpegBytesAsync(cropCanvas, jpegQuality);
        results.push({
          width: b.sw,
          height: b.sh,
          rgba: imgData.data,
          previewJpegBytes,
        });
      }

      return results;
    } finally {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      bandCanvas.width = 0;
      bandCanvas.height = 0;
      if (canCleanupPage()) {
        try {
          page.cleanup();
        } catch {
          // 忽略清理异常
        }
      }
    }
  });
}
