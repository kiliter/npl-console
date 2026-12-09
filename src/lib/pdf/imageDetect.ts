import { pdfjsLib, waitForPdfUiIdle, withCachedPdfDocument } from './cache';
import {
  IDENTITY_MATRIX,
  REPAIR_TEMPLATES,
  SIGN_SLOT_LABELS,
  applyMatrixPoint,
  clamp01,
  isMatrix6,
  isRectInsideRegion,
  multiplyMatrix,
  rectArea,
  rectIntersectArea,
  type CropRectNormalized,
  type ExtractedImageResult,
  type Matrix6,
  type PdfDetectedImage,
  type PdfPageKind,
} from './types';
import { tryRemoveWhiteBgWithGpuToCanvas } from './gpuWhiteBg';
import {
  applyWhiteBgRemovalToCanvas,
  bytesToDataUrl,
  canvasToPngBytesAsync,
  detectImageMime,
} from './utils';

export { REPAIR_TEMPLATES, SIGN_SLOT_LABELS };

/* ===================== 透明去白底与高清裁剪提取 ===================== */

async function canvasToPngResult(
  canvas: HTMLCanvasElement,
  includeDataUrl = true,
): Promise<ExtractedImageResult> {
  const pngBytes = await canvasToPngBytesAsync(canvas);
  return {
    pngBytes,
    dataUrl: includeDataUrl ? bytesToDataUrl(pngBytes, 'image/png') : '',
    width: canvas.width,
    height: canvas.height,
  };
}

/**
 * 从源 PDF 页面按归一化矩形框选裁剪高清 PNG（支持可选透明去白底）。
 */
export async function extractRegionAsPng(
  bytes: Uint8Array,
  pageNumber: number,
  rect: CropRectNormalized,
  options?: {
    scale?: number;
    removeWhiteBg?: boolean;
    whiteThreshold?: number;
    includeDataUrl?: boolean;
  },
): Promise<ExtractedImageResult> {
  const scale = options?.scale ?? 2.6;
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
    const sx = Math.max(0, Math.min(fullW - 1, Math.floor(rect.x * fullW)));
    const sy = Math.max(0, Math.min(fullH - 1, Math.floor(rect.y * fullH)));
    const sw = Math.max(8, Math.min(fullW - sx, Math.floor(rect.width * fullW)));
    const sh = Math.max(8, Math.min(fullH - sy, Math.floor(rect.height * fullH)));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    try {
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) throw new Error('无法创建目标裁剪画布');

      // 直接平移视口仅渲染目标裁剪区，避免分配整页高分 Canvas
      await page.render({
        canvas: cropCanvas,
        canvasContext: cropCtx,
        viewport: vp,
        transform: [1, 0, 0, 1, -sx, -sy],
        background: '#ffffff',
      }).promise;

      if (removeWhiteBg) {
        applyWhiteBgRemovalToCanvas(cropCanvas, cropCtx, whiteThreshold);
      }

      return await canvasToPngResult(cropCanvas, includeDataUrl);
    } finally {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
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

/**
 * 将任意图片字节（PNG/JPG/WEBP）规范化为 PNG，并可选择是否透明去白底。
 * 优先走 `createImageBitmap(Blob)` 后台线程解码 + 异步 `toBlob` 编码，零主线程大字符串 Base64 解码阻塞。
 */
export async function processImageBytesToPng(
  sourceBytes: Uint8Array,
  removeWhiteBg: boolean,
  whiteThreshold = 232,
  includeDataUrl = true,
): Promise<ExtractedImageResult> {
  const mime = detectImageMime(sourceBytes);
  const blob = new Blob([sourceBytes as BlobPart], { type: mime });
  const canvas = document.createElement('canvas');

  try {
    let drawn = false;
    let whiteBgHandled = false;
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(blob);
        try {
          canvas.width = Math.max(1, bitmap.width);
          canvas.height = Math.max(1, bitmap.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('无法创建图片处理画布');
          // macOS WebGL2 快速通道：直接将解码后的 ImageBitmap 上传为 GPU 纹理渲染去白底，省去 2D 画布中转与显存回读
          if (
            removeWhiteBg &&
            tryRemoveWhiteBgWithGpuToCanvas(bitmap, canvas, ctx, whiteThreshold)
          ) {
            drawn = true;
            whiteBgHandled = true;
          } else {
            ctx.drawImage(bitmap, 0, 0);
            drawn = true;
          }
        } finally {
          bitmap.close();
        }
      } catch {
        drawn = false;
        whiteBgHandled = false;
      }
    }

    if (!drawn) {
      const objUrl = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('图片解码失败，请确认文件格式有效'));
          el.src = objUrl;
        });
        canvas.width = Math.max(1, img.naturalWidth || img.width);
        canvas.height = Math.max(1, img.naturalHeight || img.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建图片处理画布');
        if (
          removeWhiteBg &&
          tryRemoveWhiteBgWithGpuToCanvas(img, canvas, ctx, whiteThreshold)
        ) {
          whiteBgHandled = true;
        } else {
          ctx.drawImage(img, 0, 0);
        }
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    }

    if (removeWhiteBg && !whiteBgHandled) {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建图片处理画布');
      applyWhiteBgRemovalToCanvas(canvas, ctx, whiteThreshold);
    }

    return await canvasToPngResult(canvas, includeDataUrl);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/* ===================== 2D 仿射矩阵栈真实内嵌图片坐标检测 ===================== */

function computeImageRectFromCtm(
  viewportTransform: Matrix6,
  ctm: Matrix6,
  vpWidth: number,
  vpHeight: number,
): CropRectNormalized | null {
  if (vpWidth <= 0 || vpHeight <= 0) return null;
  const combined = multiplyMatrix(viewportTransform, ctm);
  const p00 = applyMatrixPoint(combined, 0, 0);
  const p10 = applyMatrixPoint(combined, 1, 0);
  const p01 = applyMatrixPoint(combined, 0, 1);
  const p11 = applyMatrixPoint(combined, 1, 1);

  const xs = [p00.x, p10.x, p01.x, p11.x];
  const ys = [p00.y, p10.y, p01.y, p11.y];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return null;
  }

  const x = clamp01(minX / vpWidth);
  const y = clamp01(minY / vpHeight);
  const x2 = clamp01(maxX / vpWidth);
  const y2 = clamp01(maxY / vpHeight);
  const width = x2 - x;
  const height = y2 - y;

  // 过滤面积过小或整页底图干扰项
  if (width < 0.02 || height < 0.015) return null;
  if (width > 0.96 && height > 0.96) return null;

  return { x, y, width, height };
}

function tryResolveImageIntrinsicSize(
  page: pdfjsLib.PDFPageProxy,
  objId: unknown,
  fallbackW: number,
  fallbackH: number,
): { pixelWidth: number; pixelHeight: number } {
  if (typeof objId === 'string' && objId.length > 0) {
    try {
      const store = objId.startsWith('g_') ? page.commonObjs : page.objs;
      if (store && store.has(objId)) {
        const obj = store.get(objId) as { width?: number; height?: number } | null;
        if (obj && typeof obj.width === 'number' && typeof obj.height === 'number' && obj.width > 0 && obj.height > 0) {
          return { pixelWidth: Math.round(obj.width), pixelHeight: Math.round(obj.height) };
        }
      }
    } catch {
      // 对象尚未解码完成时退回渲染尺寸估算
    }
  }
  return {
    pixelWidth: Math.max(1, Math.round(fallbackW)),
    pixelHeight: Math.max(1, Math.round(fallbackH)),
  };
}

export function assignImageLabels(images: PdfDetectedImage[], pageKind?: PdfPageKind): PdfDetectedImage[] {
  let genericIndex = 0;
  return images.map((img, idx) => {
    let label = '';
    if (pageKind === 'signature') {
      if (isRectInsideRegion(img.rect, REPAIR_TEMPLATES.signSignature)) {
        label = '签字图片';
      } else {
        for (let s = 0; s < REPAIR_TEMPLATES.signSlots.length; s++) {
          if (isRectInsideRegion(img.rect, REPAIR_TEMPLATES.signSlots[s])) {
            label = SIGN_SLOT_LABELS[s];
            break;
          }
        }
      }
    } else if (pageKind === 'riskTranscript') {
      if (isRectInsideRegion(img.rect, REPAIR_TEMPLATES.riskCopySign)) {
        label = '抄录签字';
      } else if (isRectInsideRegion(img.rect, REPAIR_TEMPLATES.riskSignature)) {
        label = '签字图片';
      }
    }

    if (!label) {
      genericIndex += 1;
      label = img.rect.y + img.rect.height < 0.06 ? `页眉图片 #${genericIndex}` : `图片对象 #${genericIndex}`;
    }

    return {
      ...img,
      id: `p${img.pageIndex}-img-${idx}`,
      objectIndex: idx,
      label,
    };
  });
}

function dedupeDetectedImages(raw: PdfDetectedImage[]): PdfDetectedImage[] {
  const sorted = [...raw].sort((a, b) => {
    const dy = a.rect.y - b.rect.y;
    if (Math.abs(dy) > 0.015) return dy;
    return a.rect.x - b.rect.x;
  });

  const merged: PdfDetectedImage[] = [];
  for (const item of sorted) {
    const existingIdx = merged.findIndex((m) => {
      const closeBox =
        Math.abs(m.rect.x - item.rect.x) < 0.008 &&
        Math.abs(m.rect.y - item.rect.y) < 0.008 &&
        Math.abs(m.rect.width - item.rect.width) < 0.008 &&
        Math.abs(m.rect.height - item.rect.height) < 0.008;
      if (closeBox) return true;
      const inter = rectIntersectArea(m.rect, item.rect);
      const union = rectArea(m.rect) + rectArea(item.rect) - inter;
      return union > 0 && inter / union > 0.92;
    });

    if (existingIdx < 0) {
      merged.push(item);
    } else {
      const cur = merged[existingIdx];
      if (item.pixelWidth * item.pixelHeight > cur.pixelWidth * cur.pixelHeight) {
        merged[existingIdx] = item;
      }
    }
  }
  return merged;
}

/**
 * 解析 PDF 单页 OperatorList，完整维护 2D 仿射变换栈并提取全部真实内嵌图片对象的归一化坐标。
 */
export async function detectPageImages(
  page: pdfjsLib.PDFPageProxy,
  pageIndex: number,
  pageKind?: PdfPageKind,
): Promise<PdfDetectedImage[]> {
  const vp = page.getViewport({ scale: 1 });
  const vpTransform = vp.transform as Matrix6;
  const opList = await page.getOperatorList();
  const { fnArray, argsArray } = opList;
  const OPS = pdfjsLib.OPS;

  let ctm: Matrix6 = [...IDENTITY_MATRIX];
  const stack: Matrix6[] = [];
  const annotationStack: Array<{ ctm: Matrix6; stackLen: number }> = [];
  const rawImages: PdfDetectedImage[] = [];

  const pushDetected = (effCtm: Matrix6, pixelWidth: number, pixelHeight: number) => {
    const rect = computeImageRectFromCtm(vpTransform, effCtm, vp.width, vp.height);
    if (!rect) return;
    rawImages.push({
      id: `p${pageIndex}-img-${rawImages.length}`,
      pageIndex,
      objectIndex: rawImages.length,
      rect,
      pixelWidth: Math.max(1, Math.round(pixelWidth)),
      pixelHeight: Math.max(1, Math.round(pixelHeight)),
      label: '',
    });
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === OPS.save) {
      stack.push([...ctm]);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() ?? [...IDENTITY_MATRIX];
    } else if (fn === OPS.transform) {
      if (isMatrix6(args)) ctm = multiplyMatrix(ctm, args);
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([...ctm]);
      if (Array.isArray(args) && isMatrix6(args[0])) ctm = multiplyMatrix(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd || fn === OPS.endGroup) {
      ctm = stack.pop() ?? [...IDENTITY_MATRIX];
    } else if (fn === OPS.beginGroup) {
      stack.push([...ctm]);
    } else if (fn === OPS.beginAnnotation) {
      annotationStack.push({ ctm: [...ctm], stackLen: stack.length });
      ctm = [...IDENTITY_MATRIX];
      if (Array.isArray(args)) {
        if (isMatrix6(args[2])) ctm = multiplyMatrix(ctm, args[2]);
        if (isMatrix6(args[3])) ctm = multiplyMatrix(ctm, args[3]);
      }
    } else if (fn === OPS.endAnnotation) {
      const saved = annotationStack.pop();
      if (saved) {
        ctm = saved.ctm;
        stack.length = Math.min(stack.length, saved.stackLen);
      } else {
        ctm = [...IDENTITY_MATRIX];
      }
    } else if (fn === OPS.paintImageXObject) {
      const objId = Array.isArray(args) ? args[0] : undefined;
      const argW = Array.isArray(args) && typeof args[1] === 'number' && args[1] > 0 ? args[1] : 0;
      const argH = Array.isArray(args) && typeof args[2] === 'number' && args[2] > 0 ? args[2] : 0;
      const rect = computeImageRectFromCtm(vpTransform, ctm, vp.width, vp.height);
      if (rect) {
        const size =
          argW > 0 && argH > 0
            ? { pixelWidth: argW, pixelHeight: argH }
            : tryResolveImageIntrinsicSize(page, objId, rect.width * vp.width, rect.height * vp.height);
        pushDetected(ctm, size.pixelWidth, size.pixelHeight);
      }
    } else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const imgData = Array.isArray(args) ? (args[0] as { width?: number; height?: number } | undefined) : undefined;
      const rect = computeImageRectFromCtm(vpTransform, ctm, vp.width, vp.height);
      if (rect) {
        const pw = imgData && typeof imgData.width === 'number' && imgData.width > 0 ? imgData.width : rect.width * vp.width;
        const ph = imgData && typeof imgData.height === 'number' && imgData.height > 0 ? imgData.height : rect.height * vp.height;
        pushDetected(ctm, pw, ph);
      }
    } else if (fn === OPS.paintImageXObjectRepeat && Array.isArray(args) && args.length >= 4) {
      const [objId, scaleX, scaleY, positions] = args;
      if (typeof scaleX === 'number' && typeof scaleY === 'number' && Array.isArray(positions)) {
        for (let k = 0; k + 1 < positions.length; k += 2) {
          const effCtm = multiplyMatrix(ctm, [scaleX, 0, 0, scaleY, positions[k], positions[k + 1]]);
          const rect = computeImageRectFromCtm(vpTransform, effCtm, vp.width, vp.height);
          if (rect) {
            const size = tryResolveImageIntrinsicSize(page, objId, rect.width * vp.width, rect.height * vp.height);
            pushDetected(effCtm, size.pixelWidth, size.pixelHeight);
          }
        }
      }
    } else if (fn === OPS.paintImageMaskXObjectRepeat && Array.isArray(args) && args.length >= 6) {
      const [img, scaleX, skewX = 0, skewY = 0, scaleY, positions] = args;
      if (Array.isArray(positions)) {
        for (let k = 0; k + 1 < positions.length; k += 2) {
          const effCtm = multiplyMatrix(ctm, [scaleX, skewX, skewY, scaleY, positions[k], positions[k + 1]]);
          const rect = computeImageRectFromCtm(vpTransform, effCtm, vp.width, vp.height);
          if (rect) {
            const pw = img && typeof img.width === 'number' && img.width > 0 ? img.width : rect.width * vp.width;
            const ph = img && typeof img.height === 'number' && img.height > 0 ? img.height : rect.height * vp.height;
            pushDetected(effCtm, pw, ph);
          }
        }
      }
    } else if (fn === OPS.paintInlineImageXObjectGroup && Array.isArray(args) && args.length >= 2) {
      const [imgData, map] = args;
      if (Array.isArray(map)) {
        for (const entry of map) {
          if (entry && isMatrix6(entry.transform)) {
            const effCtm = multiplyMatrix(ctm, entry.transform);
            const rect = computeImageRectFromCtm(vpTransform, effCtm, vp.width, vp.height);
            if (rect) {
              const pw = entry.w || imgData?.width || rect.width * vp.width;
              const ph = entry.h || imgData?.height || rect.height * vp.height;
              pushDetected(effCtm, pw, ph);
            }
          }
        }
      }
    }
  }

  return assignImageLabels(dedupeDetectedImages(rawImages), pageKind);
}

/**
 * 便捷函数：直接从 PDF 字节检测指定页（0-based）的内嵌图片对象。
 */
export async function detectPdfImages(
  bytes: Uint8Array,
  pageIndex: number,
): Promise<PdfDetectedImage[]> {
  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const safePage = Math.max(1, Math.min(pageIndex + 1, doc.numPages));
    const page = await doc.getPage(safePage);
    try {
      return await detectPageImages(page, safePage - 1);
    } finally {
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
