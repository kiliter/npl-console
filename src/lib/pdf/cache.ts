import * as pdfjsLib from 'pdfjs-dist';
import type { PdfDocumentMeta, PdfPageInfo, RenderResult } from './types';

// 配置 pdfjs-dist Worker（Vite 打包会将其解析为静态资源 URL）
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export { pdfjsLib };

/* ===================== PDF 文档代理 LRU 缓存 ===================== */

const MAX_CACHED_PDF_DOCS = 4;
const MAX_CACHED_THUMBNAILS = 80;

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
const canvasRenderSeq = new WeakMap<HTMLCanvasElement, number>();
const thumbnailCache = new Map<string, string>();
const pendingThumbnailTasks = new Map<string, Promise<string>>();

const PDFJS_CMAP_URL = '/pdfjs/cmaps/';
const PDFJS_STANDARD_FONT_URL = '/pdfjs/standard_fonts/';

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
 * 获取缓存的 pdfjs-dist PDFDocumentProxy（LRU 缓存最近 4 份文档）。
 * @deprecated 优先使用 `withCachedPdfDocument` 以维护 `activeUsers` 引用计数，避免并发淘汰期间被销毁。
 */
export async function getCachedPdfDocument(bytes: Uint8Array): Promise<pdfjsLib.PDFDocumentProxy> {
  const entry = acquireCachedPdfEntry(bytes);
  entry.lastUsed = Date.now();
  return await entry.promise;
}

/**
 * 主动清空 PDF 文档代理与缩略图缓存并释放底层 Worker 资源。
 */
export async function clearPdfDocumentCache(): Promise<void> {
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
 * 取消指定 Canvas 上尚未完成的 pdf.js 渲染任务（组件卸载或离屏释放时使用）。
 */
export function cancelCanvasRenderTask(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvasRenderSeq.set(canvas, (canvasRenderSeq.get(canvas) ?? 0) + 1);
  const task = activeCanvasRenderTasks.get(canvas);
  if (task) {
    task.cancel();
    activeCanvasRenderTasks.delete(canvas);
  }
}

/* ===================== 基础元信息、页面 Canvas 与缩略图渲染 ===================== */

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
 */
export async function renderPdfPageToCanvas(
  bytes: Uint8Array,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.35,
  extraRotation = 0,
  preserveCanvasStyle = false,
): Promise<RenderResult> {
  const mySeq = (canvasRenderSeq.get(canvas) ?? 0) + 1;
  canvasRenderSeq.set(canvas, mySeq);

  return await withCachedPdfDocument(bytes, async (doc) => {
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

    canvas.width = Math.max(1, Math.floor(renderVp.width));
    canvas.height = Math.max(1, Math.floor(renderVp.height));
    if (!preserveCanvasStyle) {
      canvas.style.width = `${Math.round(baseVp.width * scale)}px`;
      canvas.style.height = `${Math.round(baseVp.height * scale)}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法获取 Canvas 2D 渲染上下文');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({
      canvas,
      canvasContext: ctx,
      viewport: renderVp,
    });
    activeCanvasRenderTasks.set(canvas, renderTask);
    try {
      await renderTask.promise;
    } finally {
      if (activeCanvasRenderTasks.get(canvas) === renderTask) {
        activeCanvasRenderTasks.delete(canvas);
      }
    }

    return {
      width: Math.round(baseVp.width * scale),
      height: Math.round(baseVp.height * scale),
      originalWidth: baseVp.width,
      originalHeight: baseVp.height,
    };
  });
}

/**
 * 渲染指定页（0-based）缩略图 DataURL（JPEG），内置 LRU 缓存与同页并发去重。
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

  const task = withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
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

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport: vp,
        background: '#ffffff',
      }).promise;

      const url = canvas.toDataURL('image/jpeg', 0.82);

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
  }).finally(() => {
    pendingThumbnailTasks.delete(cacheKey);
  });

  pendingThumbnailTasks.set(cacheKey, task);
  return task;
}
