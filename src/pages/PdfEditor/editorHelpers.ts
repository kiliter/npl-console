import {
  base64ToBytes,
  bytesToDataUrl,
  detectImageMime,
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
  maxDepth = 40,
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
 * 对 PNG/JPEG 图像字节执行真实像素级水平镜像，返回新的 PNG 字节与 DataURL，
 * 确保预览与最终 pdf-lib 合成导出/上传完全一致。
 */
export async function flipPngHorizontally(
  sourceBytes: Uint8Array,
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const mime = detectImageMime(sourceBytes);
  const srcUrl = bytesToDataUrl(sourceBytes, mime);

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('水平镜像失败：无法解码图片'));
    el.src = srcUrl;
  });

  const width = Math.max(1, img.naturalWidth || img.width);
  const height = Math.max(1, img.naturalHeight || img.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('水平镜像失败：无法创建画布');

  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(img, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/png');
  return {
    pngBytes: base64ToBytes(dataUrl),
    dataUrl,
  };
}

/**
 * 计算从老单据提取图片后自动落入右侧新单据的目标页与归一化坐标：
 * - 优先落在与老单据相同的页码下标；若目标页数不足，则落在目标末页；
 * - 坐标保持来源同位置，若两页宽高比不同按比例映射并限制在安全边界内。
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

  let mappedX = sourceRect.x;
  let mappedY = sourceRect.y;
  let mappedW = sourceRect.width;
  let mappedH = sourceRect.height;

  if (srcPage && dstPage && srcPage.widthPt > 0 && srcPage.heightPt > 0) {
    const rx = srcPage.widthPt / Math.max(1, dstPage.widthPt);
    const ry = srcPage.heightPt / Math.max(1, dstPage.heightPt);
    mappedX = sourceRect.x * rx;
    mappedY = sourceRect.y * ry;
    mappedW = sourceRect.width * rx;
    mappedH = sourceRect.height * ry;
  }

  const width = clamp(mappedW, 0.05, 0.86);
  const height = clamp(mappedH, 0.03, 0.72);
  const x = clamp(mappedX, 0.01, Math.max(0.01, 1 - width - 0.01));
  const y = clamp(mappedY, 0.01, Math.max(0.01, 1 - height - 0.01));

  return { pageIndex: targetPageIndex, x, y, width, height };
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
