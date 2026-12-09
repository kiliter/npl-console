/**
 * macOS 专属 OffscreenCanvas GPU 光栅化 Web Worker 内核
 *
 * 核心设计：
 * 1. 在独立 Worker 线程内自包含运行 pdfjs-dist v5（通过静态导入 pdf.worker.min.mjs 启用同线程 LoopbackPort，
 *    避免嵌套子 Worker 二次序列化开销与 WebKit Worker 内无 window.location 的陷阱）。
 * 2. 注入无 DOM 依赖的 OffscreenCanvasFactory / WorkerFilterFactory / WorkerBinaryDataFactory 及
 *    Worker FontFaceSet 适配，基于 self.location.origin 拼接完整 CMap / 标准字体 / WASM / ICC URL，
 *    确保中文 CID 字体与 JPEG2000 (JPXDecode) / JBIG2 图片 100% 硬件加速解码。
 * 3. 每个 Worker 实例内部按 fingerprint 维护最多 6 个 PDFDocumentProxy 的 LRU 缓存（引用计数安全销毁），
 *    同文档多页渲染仅首次传输字节；渲染完毕直接通过 transferToImageBitmap() 零拷贝回传 Metal IOSurface 句柄。
 */

import * as pdfjsLib from 'pdfjs-dist';
import 'pdfjs-dist/build/pdf.worker.min.mjs';

export interface MacWorkerRenderMessage {
  __nplMacWorker: true;
  type: 'RENDER';
  jobId: number;
  fingerprint: string;
  /** 首次加载或 NEED_BYTES 补发时通过 Transferable 传入的独立 ArrayBuffer */
  pdfBuffer?: ArrayBuffer;
  /** 1-based 页码 */
  pageNumber: number;
  /** CSS 缩放倍率 */
  scale: number;
  /** 目标光栅化设备像素比 */
  dpr: number;
  /** 额外旋转角度（0 | 90 | 180 | 270） */
  extraRotation: number;
}

export interface MacWorkerCancelMessage {
  __nplMacWorker: true;
  type: 'CANCEL';
  jobId: number;
}

export interface MacWorkerClearDocsMessage {
  __nplMacWorker: true;
  type: 'CLEAR_DOCS';
}

export type MacWorkerInboundMessage =
  | MacWorkerRenderMessage
  | MacWorkerCancelMessage
  | MacWorkerClearDocsMessage;

export interface MacWorkerRenderOkResponse {
  __nplMacWorker: true;
  type: 'RENDER_OK';
  jobId: number;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  bitmapWidth: number;
  bitmapHeight: number;
  dpr: number;
  renderMs: number;
}

export interface MacWorkerNeedBytesResponse {
  __nplMacWorker: true;
  type: 'NEED_BYTES';
  jobId: number;
  fingerprint: string;
}

export interface MacWorkerCancelledResponse {
  __nplMacWorker: true;
  type: 'RENDER_CANCELLED';
  jobId: number;
}

export interface MacWorkerErrorResponse {
  __nplMacWorker: true;
  type: 'RENDER_ERROR';
  jobId: number;
  error: string;
}

export type MacWorkerOutboundMessage =
  | MacWorkerRenderOkResponse
  | MacWorkerNeedBytesResponse
  | MacWorkerCancelledResponse
  | MacWorkerErrorResponse;

interface DedicatedWorkerScope {
  readonly location: { readonly origin: string; readonly href: string };
  readonly fonts?: FontFaceSet;
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  postMessage(message: MacWorkerOutboundMessage, transfer?: Transferable[]): void;
}

const workerSelf = self as unknown as DedicatedWorkerScope;

// 配置 workerSrc 兜底（同线程已由静态导入挂载 globalThis.pdfjsWorker）
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

function resolveWorkerOrigin(): string {
  const loc = workerSelf.location;
  if (loc?.origin && loc.origin !== 'null') {
    return loc.origin.replace(/\/+$/, '');
  }
  if (loc?.href) {
    try {
      const parsed = new URL(loc.href);
      if (parsed.origin && parsed.origin !== 'null') {
        return parsed.origin.replace(/\/+$/, '');
      }
    } catch {
      // 忽略特殊协议 URL 解析异常
    }
  }
  return '';
}

const ASSET_ORIGIN = resolveWorkerOrigin();
const WORKER_CMAP_URL = `${ASSET_ORIGIN}/pdfjs/cmaps/`;
const WORKER_STANDARD_FONT_URL = `${ASSET_ORIGIN}/pdfjs/standard_fonts/`;
const WORKER_WASM_URL = `${ASSET_ORIGIN}/pdfjs/wasm/`;
const WORKER_ICC_URL = `${ASSET_ORIGIN}/pdfjs/iccs/`;

interface OffscreenCanvasAndContext {
  canvas: OffscreenCanvas | null;
  context: OffscreenCanvasRenderingContext2D | null;
}

/**
 * 面向 Web Worker 无 document 环境的 OffscreenCanvas 工厂：
 * 供 pdf.js 内部渲染透明组（Transparency Group）、渐变图案（Pattern）与软遮罩时调用。
 */
class OffscreenCanvasFactory {
  private readonly enableHWA: boolean;

  constructor({ enableHWA = true }: { ownerDocument?: unknown; enableHWA?: boolean } = {}) {
    this.enableHWA = enableHWA;
  }

  create(width: number, height: number): OffscreenCanvasAndContext {
    if (width <= 0 || height <= 0) {
      throw new Error('Invalid OffscreenCanvas size');
    }
    const safeW = Math.max(1, Math.ceil(width));
    const safeH = Math.max(1, Math.ceil(height));
    const canvas = new OffscreenCanvas(safeW, safeH);
    const context = canvas.getContext('2d', {
      willReadFrequently: !this.enableHWA,
    });
    if (!context) {
      throw new Error('无法创建 OffscreenCanvas 2D 渲染上下文');
    }
    return { canvas, context };
  }

  reset(canvasAndContext: OffscreenCanvasAndContext, width: number, height: number): void {
    if (!canvasAndContext.canvas) {
      throw new Error('OffscreenCanvas is not specified');
    }
    if (width <= 0 || height <= 0) {
      throw new Error('Invalid OffscreenCanvas size');
    }
    canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
    canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
  }

  destroy(canvasAndContext: OffscreenCanvasAndContext): void {
    if (canvasAndContext.canvas) {
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
    }
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

/**
 * 无 DOM 依赖的 SVG 滤镜工厂（等价于 pdf.js 内置 BaseFilterFactory / NodeFilterFactory），
 * 避免 DOMFilterFactory 在 Worker 内访问 document.createElementNS / document.body。
 */
class WorkerFilterFactory {
  addFilter(): string {
    return 'none';
  }
  addHCMFilter(): string {
    return 'none';
  }
  addAlphaFilter(): string {
    return 'none';
  }
  addLuminosityFilter(): string {
    return 'none';
  }
  addHighlightHCMFilter(): string {
    return 'none';
  }
  destroy(): void {
    // 无需 DOM 清理
  }
}

/**
 * 无 document.baseURI 依赖的二进制资源加载工厂（配合 useWorkerFetch: true 双保险兜底）。
 */
class WorkerBinaryDataFactory {
  private readonly baseUrls: Record<string, string | undefined>;

  constructor(params: {
    cMapUrl?: string;
    standardFontDataUrl?: string;
    wasmUrl?: string;
    iccUrl?: string;
  } = {}) {
    this.baseUrls = {
      cMapUrl: params.cMapUrl,
      standardFontDataUrl: params.standardFontDataUrl,
      wasmUrl: params.wasmUrl,
      iccUrl: params.iccUrl,
    };
  }

  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const base = this.baseUrls[kind];
    if (!base) {
      throw new Error(`未配置静态资源路径: ${kind}`);
    }
    const url = `${base}${filename}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`加载 PDF 静态解码资源失败 (${res.status}): ${url}`);
    }
    if (kind === 'cMapUrl' && !url.endsWith('.bcmap')) {
      const text = await res.text();
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) {
        out[i] = text.charCodeAt(i) & 0xff;
      }
      return out;
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}

/* ===================== Worker 内 6-LRU PDF 文档缓存 ===================== */

const MAX_WORKER_CACHED_DOCS = 6;
const MAX_CANCELLED_HISTORY = 512;

interface WorkerCachedPdfEntry {
  fingerprint: string;
  promise: Promise<pdfjsLib.PDFDocumentProxy>;
  doc: pdfjsLib.PDFDocumentProxy | null;
  lastUsed: number;
  activeUsers: number;
  evicted: boolean;
}

const workerDocCache: WorkerCachedPdfEntry[] = [];
const activeRenderTasks = new Map<number, pdfjsLib.RenderTask>();
const cancelledJobIds = new Set<number>();

function rememberCancelledJob(jobId: number): void {
  cancelledJobIds.add(jobId);
  if (cancelledJobIds.size > MAX_CANCELLED_HISTORY) {
    const oldest = cancelledJobIds.values().next().value;
    if (oldest !== undefined) {
      cancelledJobIds.delete(oldest);
    }
  }
}

function isCancelLikeError(err: unknown): boolean {
  if (!err) return false;
  const text =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : String(err);
  const lower = text.toLowerCase();
  return lower.includes('cancel') || lower.includes('abort');
}

function tryDestroyEvictedWorkerDoc(entry: WorkerCachedPdfEntry): void {
  if (!entry.evicted || entry.activeUsers > 0) return;
  const doc = entry.doc;
  if (!doc) return;
  entry.doc = null;
  void doc.destroy().catch(() => {
    // 忽略销毁阶段清理异常
  });
}

function getOrLoadWorkerPdfEntry(
  fingerprint: string,
  pdfBuffer?: ArrayBuffer,
): WorkerCachedPdfEntry | null {
  const now = Date.now();
  const existing = workerDocCache.find((e) => e.fingerprint === fingerprint && !e.evicted);
  if (existing) {
    existing.lastUsed = now;
    return existing;
  }

  if (!pdfBuffer || pdfBuffer.byteLength === 0) {
    return null;
  }

  const workerFonts = workerSelf.fonts;
  const hasWorkerFontApi =
    typeof FontFace !== 'undefined' &&
    Boolean(workerFonts && typeof workerFonts.add === 'function');
  const fakeOwnerDocument = hasWorkerFontApi
    ? ({ fonts: workerFonts } as unknown as HTMLDocument)
    : undefined;

  const entry: WorkerCachedPdfEntry = {
    fingerprint,
    promise: Promise.resolve(null as unknown as pdfjsLib.PDFDocumentProxy),
    doc: null,
    lastUsed: now,
    activeUsers: 0,
    evicted: false,
  };

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer),
    cMapUrl: WORKER_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: WORKER_STANDARD_FONT_URL,
    wasmUrl: WORKER_WASM_URL,
    iccUrl: WORKER_ICC_URL,
    useWorkerFetch: true,
    useWasm: true,
    isOffscreenCanvasSupported: true,
    enableHWA: true,
    disableFontFace: !hasWorkerFontApi,
    useSystemFonts: hasWorkerFontApi,
    ownerDocument: fakeOwnerDocument,
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: WorkerFilterFactory,
    BinaryDataFactory: WorkerBinaryDataFactory,
  });

  entry.promise = loadingTask.promise
    .then((doc) => {
      entry.doc = doc;
      if (entry.evicted && entry.activeUsers === 0) {
        tryDestroyEvictedWorkerDoc(entry);
      }
      return doc;
    })
    .catch((err) => {
      const idx = workerDocCache.indexOf(entry);
      if (idx >= 0) {
        workerDocCache.splice(idx, 1);
      }
      throw err;
    });

  workerDocCache.push(entry);

  while (workerDocCache.length > MAX_WORKER_CACHED_DOCS) {
    let oldestIdx = 0;
    for (let i = 1; i < workerDocCache.length - 1; i++) {
      if (workerDocCache[i].lastUsed < workerDocCache[oldestIdx].lastUsed) {
        oldestIdx = i;
      }
    }
    const [removed] = workerDocCache.splice(oldestIdx, 1);
    removed.evicted = true;
    tryDestroyEvictedWorkerDoc(removed);
  }

  return entry;
}

function clearAllWorkerDocs(): void {
  const entries = workerDocCache.splice(0, workerDocCache.length);
  for (const entry of entries) {
    entry.evicted = true;
    tryDestroyEvictedWorkerDoc(entry);
  }
}

async function handleRenderRequest(msg: MacWorkerRenderMessage): Promise<void> {
  const { jobId, fingerprint, pdfBuffer, pageNumber, scale, dpr, extraRotation } = msg;

  if (cancelledJobIds.has(jobId)) {
    cancelledJobIds.delete(jobId);
    workerSelf.postMessage({
      __nplMacWorker: true,
      type: 'RENDER_CANCELLED',
      jobId,
    });
    return;
  }

  const entry = getOrLoadWorkerPdfEntry(fingerprint, pdfBuffer);
  if (!entry) {
    workerSelf.postMessage({
      __nplMacWorker: true,
      type: 'NEED_BYTES',
      jobId,
      fingerprint,
    });
    return;
  }

  entry.activeUsers += 1;
  let offscreen: OffscreenCanvas | null = null;
  let pageRef: pdfjsLib.PDFPageProxy | null = null;

  try {
    const doc = await entry.promise;
    entry.lastUsed = Date.now();

    if (cancelledJobIds.has(jobId)) {
      cancelledJobIds.delete(jobId);
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_CANCELLED',
        jobId,
      });
      return;
    }

    const safePageNumber = Math.max(1, Math.min(pageNumber, doc.numPages));
    const page = await doc.getPage(safePageNumber);
    pageRef = page;

    if (cancelledJobIds.has(jobId)) {
      cancelledJobIds.delete(jobId);
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_CANCELLED',
        jobId,
      });
      return;
    }

    const safeScale = Math.max(0.05, Number.isFinite(scale) ? scale : 1);
    const safeDpr = Math.max(0.4, Math.min(Number.isFinite(dpr) ? dpr : 1, 2));
    const rotation = ((((page.rotate ?? 0) + extraRotation) % 360) + 360) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation });
    const renderVp = page.getViewport({
      scale: safeScale * safeDpr,
      rotation,
    });

    const canvasW = Math.max(1, Math.floor(renderVp.width));
    const canvasH = Math.max(1, Math.floor(renderVp.height));
    offscreen = new OffscreenCanvas(canvasW, canvasH);
    const ctx = offscreen.getContext('2d', {
      alpha: false,
      willReadFrequently: false,
    });
    if (!ctx) {
      throw new Error('无法获取 OffscreenCanvas 2D 硬件加速上下文');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);

    const renderStartAt = performance.now();
    const renderTask = page.render({
      canvas: null,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport: renderVp,
      background: '#ffffff',
    });
    activeRenderTasks.set(jobId, renderTask);

    try {
      await renderTask.promise;
    } finally {
      if (activeRenderTasks.get(jobId) === renderTask) {
        activeRenderTasks.delete(jobId);
      }
    }

    if (cancelledJobIds.has(jobId)) {
      cancelledJobIds.delete(jobId);
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_CANCELLED',
        jobId,
      });
      return;
    }

    const renderMs = Math.round((performance.now() - renderStartAt) * 10) / 10;
    const bitmap = offscreen.transferToImageBitmap();

    if (cancelledJobIds.has(jobId)) {
      cancelledJobIds.delete(jobId);
      bitmap.close();
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_CANCELLED',
        jobId,
      });
      return;
    }

    workerSelf.postMessage(
      {
        __nplMacWorker: true,
        type: 'RENDER_OK',
        jobId,
        bitmap,
        width: Math.round(baseVp.width * safeScale),
        height: Math.round(baseVp.height * safeScale),
        originalWidth: baseVp.width,
        originalHeight: baseVp.height,
        bitmapWidth: bitmap.width,
        bitmapHeight: bitmap.height,
        dpr: safeDpr,
        renderMs,
      },
      [bitmap],
    );
  } catch (err) {
    const wasCancelled = cancelledJobIds.delete(jobId) || isCancelLikeError(err);
    if (wasCancelled) {
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_CANCELLED',
        jobId,
      });
    } else {
      const errorMsg = err instanceof Error ? err.message : String(err);
      workerSelf.postMessage({
        __nplMacWorker: true,
        type: 'RENDER_ERROR',
        jobId,
        error: errorMsg,
      });
    }
  } finally {
    if (offscreen) {
      offscreen.width = 0;
      offscreen.height = 0;
    }
    // 高清渲染（dpr >= 1.35）完成后若当前无并发页面占用该文档，及时清理页级解析临时位图；
    // 低清底图（0.85x）保留页级字体/图像缓存供随后的 2x Retina 升格直接复用。
    if (pageRef && entry.activeUsers <= 1 && dpr >= 1.35) {
      try {
        pageRef.cleanup();
      } catch {
        // 忽略页级清理异常
      }
    }
    entry.activeUsers = Math.max(0, entry.activeUsers - 1);
    tryDestroyEvictedWorkerDoc(entry);
  }
}

workerSelf.addEventListener('message', (event: MessageEvent<unknown>) => {
  const raw = event.data;
  if (!raw || typeof raw !== 'object') return;
  const msg = raw as Partial<MacWorkerInboundMessage>;
  if (msg.__nplMacWorker !== true) return;

  if (msg.type === 'CANCEL' && typeof msg.jobId === 'number') {
    rememberCancelledJob(msg.jobId);
    const activeTask = activeRenderTasks.get(msg.jobId);
    if (activeTask) {
      activeRenderTasks.delete(msg.jobId);
      activeTask.cancel();
    }
    return;
  }

  if (msg.type === 'CLEAR_DOCS') {
    clearAllWorkerDocs();
    return;
  }

  if (msg.type === 'RENDER' && typeof msg.jobId === 'number') {
    void handleRenderRequest(msg as MacWorkerRenderMessage);
  }
});
