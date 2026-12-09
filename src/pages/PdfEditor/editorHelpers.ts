import {
  bytesToDataUrl,
  canvasToPngBytesAsync,
  detectImageMime,
  mapSameSpotRect,
  type CropRectNormalized,
  type PdfAnalyzedPage,
} from '../../lib/pdfEngine';
import type { EditorHistorySnapshot, EditorHistoryState } from './types';

export function createEditorHistory(
  initial?: Partial<EditorHistorySnapshot>,
): EditorHistoryState {
  return {
    past: [],
    present: {
      overlays: initial?.overlays ?? [],
      pageOps: initial?.pageOps ?? [],
      erasedRegions: initial?.erasedRegions ?? [],
    },
    future: [],
  };
}

export function commitEditorSnapshot(
  history: EditorHistoryState,
  nextPresent: EditorHistorySnapshot,
  maxDepth = 25,
): EditorHistoryState {
  const nextPast = [...history.past, history.present];
  if (nextPast.length > maxDepth) nextPast.shift();
  return {
    past: nextPast,
    present: nextPresent,
    future: [],
  };
}

export function undoEditorHistory(history: EditorHistoryState): EditorHistoryState {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoEditorHistory(history: EditorHistoryState): EditorHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * 页面顺时针旋转 90° 后，将归一化左上角坐标 (x, y, width, height) 同步映射到旋转后的视觉坐标系。
 */
export function rotateRect90Cw<T extends { x: number; y: number; width: number; height: number }>(
  rect: T,
): T {
  return {
    ...rect,
    x: clamp(1 - rect.y - rect.height, 0, 1),
    y: clamp(rect.x, 0, 1),
    width: rect.height,
    height: rect.width,
  };
}

export function makeBezierPath(
  a: { x: number; y: number },
  b: { x: number; y: number },
): string {
  const dx = Math.max(44, Math.abs(b.x - a.x) * 0.45);
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${(a.x + dx).toFixed(1)} ${a.y.toFixed(1)}, ${(b.x - dx).toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

/**
 * 对 PNG/JPEG 图像字节执行真实像素级水平镜像，返回新的 PNG 字节与 DataURL：
 * - 采用 `createImageBitmap(Blob)` 后台解码 + `canvasToPngBytesAsync` 异步编码；
 * - 在 `finally` 中强制置 `canvas.width = 0; canvas.height = 0` 立即回收离屏位图显存。
 */
export async function flipPngHorizontally(
  sourceBytes: Uint8Array,
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const mime = detectImageMime(sourceBytes);
  const blob = new Blob([sourceBytes as BlobPart], { type: mime });
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(blob);
      const width = Math.max(1, bitmap.width);
      const height = Math.max(1, bitmap.height);
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('水平镜像失败：无法创建画布');
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(bitmap, 0, 0, width, height);
    } else {
      const objUrl = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('水平镜像失败：无法解码图片'));
          el.src = objUrl;
        });
        const width = Math.max(1, img.naturalWidth || img.width);
        const height = Math.max(1, img.naturalHeight || img.height);
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('水平镜像失败：无法创建画布');
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(img, 0, 0, width, height);
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    }

    const pngBytes = await canvasToPngBytesAsync(canvas);
    return {
      pngBytes,
      dataUrl: bytesToDataUrl(pngBytes, 'image/png'),
    };
  } finally {
    bitmap?.close?.();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 计算从老单据提取图片后自动落入右侧新单据的目标页与归一化坐标：
 * - 优先落在与老单据相同的页码下标；若目标页数不足，则落在目标末页；
 * - 复用公共 `mapSameSpotRect` 保持来源同位置比例映射。
 */
export function computeAutoTargetPlacement(
  sourcePageIndex: number,
  sourceRect: CropRectNormalized,
  sourcePages: PdfAnalyzedPage[],
  targetPages: PdfAnalyzedPage[],
): { pageIndex: number; x: number; y: number; width: number; height: number } {
  const targetCount = Math.max(1, targetPages.length);
  const targetPageIndex = clamp(sourcePageIndex, 0, targetCount - 1);

  const srcPage = sourcePages[sourcePageIndex];
  const dstPage = targetPages[targetPageIndex];
  const mapped = mapSameSpotRect(
    sourceRect,
    srcPage ?? { widthPt: 595, heightPt: 842 },
    dstPage ?? { widthPt: 595, heightPt: 842 },
  );

  return {
    pageIndex: targetPageIndex,
    x: mapped.x,
    y: mapped.y,
    width: mapped.width,
    height: mapped.height,
  };
}

/**
 * 格式化签字页自动对齐的状态提示文案。
 */
export function formatSignatureAlignTagText(info: {
  oldCount: number;
  newCount: number;
  paddedOld: boolean;
  sourcePageIndex: number;
  addedPages: number;
  summary?: string;
}): string {
  if (info.paddedOld) {
    return `已自动对齐签字页：旧单据签字页较少（旧 ${info.oldCount} 页 < 新 ${info.newCount} 页），已用旧单据第 ${info.sourcePageIndex + 1} 页补齐 ${info.addedPages} 页`;
  }
  return `已自动对齐签字页：新单据签字页较少（新 ${info.newCount} 页 < 旧 ${info.oldCount} 页），已用新单据第 ${info.sourcePageIndex + 1} 页补齐 ${info.addedPages} 页`;
}
