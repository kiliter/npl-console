import { PDFDocument, degrees, rgb } from 'pdf-lib';
import type {
  ErasedRegion,
  PdfAnalyzedPage,
  PdfEditHistoryState,
  PdfEditSnapshot,
  PdfPageOperation,
  PlacedOverlay,
  SignatureAlignResult,
} from './types';
import { bytesToBase64, detectImageMime } from './utils';

export { buildAutoSignFillPlan, computeTextSimilarity } from './autoFill';

/* ===================== 编辑撤销 / 重做历史栈 ===================== */

export function createEditHistory(initial?: Partial<PdfEditSnapshot>): PdfEditHistoryState {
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

export function commitEditSnapshot(
  history: PdfEditHistoryState,
  nextPresent: PdfEditSnapshot,
  maxDepth = 40,
): PdfEditHistoryState {
  const nextPast = [...history.past, history.present];
  if (nextPast.length > maxDepth) {
    nextPast.shift();
  }
  return {
    past: nextPast,
    present: nextPresent,
    future: [],
  };
}

export function undoEditHistory(history: PdfEditHistoryState): PdfEditHistoryState {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoEditHistory(history: PdfEditHistoryState): PdfEditHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

/* ===================== pdf-lib 页面操作与叠加层合成 ===================== */

interface PdfRectPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PdfImagePlacement extends PdfRectPlacement {
  rotationDegrees: number;
}

function normalizePageRotation(angle: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

function getSafeCropBox(page: ReturnType<PDFDocument['getPage']>): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  try {
    const cb = page.getCropBox();
    if (cb && cb.width > 0 && cb.height > 0) {
      return cb;
    }
  } catch {
    // 回退到 MediaBox 尺寸
  }
  const { width, height } = page.getSize();
  return { x: 0, y: 0, width, height };
}

/**
 * 将视觉视口（左上原点归一化 0..1）上的矩形映射到未旋转 PDF 用户空间（含 CropBox 偏移与 /Rotate 逆变换）。
 */
function mapVisualRectToPdfBox(
  vx: number,
  vy: number,
  vw: number,
  vh: number,
  cropBox: { x: number; y: number; width: number; height: number },
  rotation: 0 | 90 | 180 | 270,
  bleedPt = 0,
): PdfRectPlacement | null {
  const { x: cbX, y: cbY, width: cbW, height: cbH } = cropBox;
  const visW = rotation === 90 || rotation === 270 ? cbH : cbW;
  const visH = rotation === 90 || rotation === 270 ? cbW : cbH;
  if (visW <= 0 || visH <= 0) return null;

  const left = Math.max(0, Math.min(visW, vx * visW - bleedPt));
  const right = Math.max(left, Math.min(visW, (vx + vw) * visW + bleedPt));
  const top = Math.max(0, Math.min(visH, vy * visH - bleedPt));
  const bottom = Math.max(top, Math.min(visH, (vy + vh) * visH + bleedPt));
  const rw = right - left;
  const rh = bottom - top;
  if (rw <= 0 || rh <= 0) return null;

  if (rotation === 90) {
    return {
      x: cbX + top,
      y: cbY + left,
      width: rh,
      height: rw,
    };
  }
  if (rotation === 180) {
    return {
      x: cbX + (cbW - right),
      y: cbY + top,
      width: rw,
      height: rh,
    };
  }
  if (rotation === 270) {
    return {
      x: cbX + (cbW - bottom),
      y: cbY + (cbH - right),
      width: rh,
      height: rw,
    };
  }
  return {
    x: cbX + left,
    y: cbY + (cbH - bottom),
    width: rw,
    height: rh,
  };
}

/**
 * 将视觉视口上的图片叠层映射为 pdf-lib `drawImage` 的锚点、宽高与逆时针旋转角度。
 */
function mapVisualOverlayToPdfImage(
  vx: number,
  vy: number,
  vw: number,
  vh: number,
  cropBox: { x: number; y: number; width: number; height: number },
  rotation: 0 | 90 | 180 | 270,
): PdfImagePlacement {
  const { x: cbX, y: cbY, width: cbW, height: cbH } = cropBox;
  const visW = rotation === 90 || rotation === 270 ? cbH : cbW;
  const visH = rotation === 90 || rotation === 270 ? cbW : cbH;
  const drawW = Math.max(4, vw * visW);
  const drawH = Math.max(4, vh * visH);
  const left = vx * visW;
  const bottom = (vy + vh) * visH;

  if (rotation === 90) {
    return {
      x: cbX + bottom,
      y: cbY + left,
      width: drawW,
      height: drawH,
      rotationDegrees: 90,
    };
  }
  if (rotation === 180) {
    return {
      x: cbX + (cbW - left),
      y: cbY + bottom,
      width: drawW,
      height: drawH,
      rotationDegrees: 180,
    };
  }
  if (rotation === 270) {
    return {
      x: cbX + (cbW - bottom),
      y: cbY + (cbH - left),
      width: drawW,
      height: drawH,
      rotationDegrees: 270,
    };
  }
  return {
    x: cbX + left,
    y: cbY + (cbH - bottom),
    width: drawW,
    height: drawH,
    rotationDegrees: 0,
  };
}

/**
 * 使用 pdf-lib 对目标 PDF 按顺序执行：
 * 1) 页面操作（旋转/复制/删除）；
 * 2) 绘制 erasedRegions 纯白遮罩（向外微扩 0.6pt 防止 1px 抗锯齿残边，适配页面旋转与 CropBox）；
 * 3) 注入 overlays PNG/JPEG 叠加图片（稳压白底之上，适配页面旋转与 CropBox）。
 */
export async function composeEditedPdf(
  basePdfBytes: Uint8Array,
  overlays: PlacedOverlay[],
  pageOps: PdfPageOperation[] = [],
  erasedRegions: ErasedRegion[] = [],
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(basePdfBytes, { ignoreEncryption: true });

  // 1. 先按顺序应用页面级操作
  for (const op of pageOps) {
    const count = pdfDoc.getPageCount();
    if (op.pageIndex < 0 || op.pageIndex >= count) continue;

    if (op.type === 'rotate') {
      const page = pdfDoc.getPage(op.pageIndex);
      const currentAngle = page.getRotation().angle;
      const nextAngle = normalizePageRotation(currentAngle + op.deltaDegrees);
      page.setRotation(degrees(nextAngle));
    } else if (op.type === 'duplicate') {
      const [copied] = await pdfDoc.copyPages(pdfDoc, [op.pageIndex]);
      pdfDoc.insertPage(op.pageIndex + 1, copied);
    } else if (op.type === 'delete' && count > 1) {
      pdfDoc.removePage(op.pageIndex);
    }
  }

  // 2. 绘制纯白擦除遮罩（删除目标 PDF 原生内嵌图片）
  const totalPages = pdfDoc.getPageCount();
  const BLEED_PT = 0.6;
  for (const region of erasedRegions) {
    if (region.pageIndex < 0 || region.pageIndex >= totalPages) continue;
    const page = pdfDoc.getPage(region.pageIndex);
    const cropBox = getSafeCropBox(page);
    const rotation = normalizePageRotation(page.getRotation().angle);
    const box = mapVisualRectToPdfBox(
      region.x,
      region.y,
      region.width,
      region.height,
      cropBox,
      rotation,
      BLEED_PT,
    );
    if (!box) continue;

    page.drawRectangle({
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      color: rgb(1, 1, 1),
      borderWidth: 0,
    });
  }

  // 3. 注入签字/证件 PNG 图片到目标页精确坐标（覆盖在白底之上，复用同素材嵌入对象避免重复膨胀）
  const embeddedCache = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();
  for (const item of overlays) {
    if (item.pageIndex < 0 || item.pageIndex >= totalPages) continue;
    const page = pdfDoc.getPage(item.pageIndex);
    const cropBox = getSafeCropBox(page);
    const rotation = normalizePageRotation(page.getRotation().angle);

    const cacheKey = item.assetId ? `${item.assetId}:${item.pngBytes.byteLength}` : '';
    let embedded = cacheKey ? embeddedCache.get(cacheKey) : undefined;
    if (!embedded) {
      const mime = detectImageMime(item.pngBytes);
      embedded =
        mime === 'image/jpeg'
          ? await pdfDoc.embedJpg(item.pngBytes)
          : await pdfDoc.embedPng(item.pngBytes);
      if (cacheKey) embeddedCache.set(cacheKey, embedded);
    }

    const placement = mapVisualOverlayToPdfImage(
      item.x,
      item.y,
      item.width,
      item.height,
      cropBox,
      rotation,
    );

    page.drawImage(embedded, {
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      rotate: placement.rotationDegrees ? degrees(placement.rotationDegrees) : undefined,
    });
  }

  return await pdfDoc.save();
}

/**
 * 合成并导出 Base64，便于直接传入 upload_obs_file / save_local_file。
 */
export async function composeEditedPdfBase64(
  basePdfBytes: Uint8Array,
  overlays: PlacedOverlay[],
  pageOps: PdfPageOperation[] = [],
  erasedRegions: ErasedRegion[] = [],
): Promise<{ bytes: Uint8Array; base64: string }> {
  const bytes = await composeEditedPdf(basePdfBytes, overlays, pageOps, erasedRegions);
  return { bytes, base64: bytesToBase64(bytes) };
}

/* ===================== 左右单据签字页自动补齐对齐（1:1 移植 edit_session.dart） ===================== */

/**
 * 复制指定页（0-based）并在其后连续插入 count 份独立副本，返回新的 PDF 字节数组。
 */
export async function duplicatePdfPageAfter(
  bytes: Uint8Array,
  sourcePageIndex: number,
  count: number,
): Promise<Uint8Array> {
  const safeCount = Math.floor(count);
  if (safeCount <= 0) return bytes;

  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const totalPages = pdfDoc.getPageCount();
  if (sourcePageIndex < 0 || sourcePageIndex >= totalPages) {
    throw new RangeError(
      `复制页码越界：sourcePageIndex=${sourcePageIndex}，文档共 ${totalPages} 页`,
    );
  }

  const indices = Array.from({ length: safeCount }, () => sourcePageIndex);
  const copiedPages = await pdfDoc.copyPages(pdfDoc, indices);
  for (let k = 0; k < copiedPages.length; k++) {
    pdfDoc.insertPage(sourcePageIndex + 1 + k, copiedPages[k]);
  }
  return await pdfDoc.save();
}

/**
 * 同步插入复制页后的页面分析元数据，并重编后续各页的 pageIndex 与内嵌图片 id/pageIndex。
 */
function insertDuplicatedPageMetadata(
  pages: PdfAnalyzedPage[],
  sourcePageIndex: number,
  count: number,
): PdfAnalyzedPage[] {
  const template = pages[sourcePageIndex];
  if (!template || count <= 0) return pages;

  const copies: PdfAnalyzedPage[] = Array.from({ length: count }, () => ({
    ...template,
    images: template.images.map((img) => ({ ...img, rect: { ...img.rect } })),
  }));

  const merged = [
    ...pages.slice(0, sourcePageIndex + 1),
    ...copies,
    ...pages.slice(sourcePageIndex + 1),
  ];

  return merged.map((page, idx) => ({
    ...page,
    pageIndex: idx,
    images: page.images.map((img, imgIdx) => ({
      ...img,
      id: `p${idx}-img-${imgIdx}`,
      pageIndex: idx,
      objectIndex: imgIdx,
    })),
  }));
}

/**
 * 自动识别左右新老单据的签字页（kind === 'signature'）数量并补齐对齐：
 * - 若双方均 > 0 且旧单据签字页少（oldCount < newCount）：取旧单据末页签字页，在其后复制补齐 diff 页（paddedOld: true）；
 * - 若双方均 > 0 且新单据签字页少（newCount < oldCount）：取新单据末页签字页，在其后复制补齐 diff 页（paddedOld: false）；
 * - 否则不作改动，result 返回 null。
 */
export async function alignSignaturePages(
  oldBytes: Uint8Array,
  newBytes: Uint8Array,
  oldPages: PdfAnalyzedPage[],
  newPages: PdfAnalyzedPage[],
): Promise<{
  oldBytes: Uint8Array;
  newBytes: Uint8Array;
  oldPages: PdfAnalyzedPage[];
  newPages: PdfAnalyzedPage[];
  result: SignatureAlignResult | null;
}> {
  const oldSigIndices: number[] = [];
  for (let i = 0; i < oldPages.length; i++) {
    if (oldPages[i].kind === 'signature') oldSigIndices.push(i);
  }
  const newSigIndices: number[] = [];
  for (let i = 0; i < newPages.length; i++) {
    if (newPages[i].kind === 'signature') newSigIndices.push(i);
  }

  const oldCount = oldSigIndices.length;
  const newCount = newSigIndices.length;
  if (oldCount === 0 || newCount === 0 || oldCount === newCount) {
    return { oldBytes, newBytes, oldPages, newPages, result: null };
  }

  if (oldCount < newCount) {
    const addedPages = newCount - oldCount;
    const sourcePageIndex = oldSigIndices[oldSigIndices.length - 1];
    const insertAtIndex = sourcePageIndex + 1;
    const nextOldBytes = await duplicatePdfPageAfter(oldBytes, sourcePageIndex, addedPages);
    const nextOldPages = insertDuplicatedPageMetadata(oldPages, sourcePageIndex, addedPages);
    const summary = `已自动对齐签字页：旧单据签字页较少（旧 ${oldCount} 页 < 新 ${newCount} 页），已在旧单据第 ${sourcePageIndex + 1} 页后镜像补充 ${addedPages} 页`;

    return {
      oldBytes: nextOldBytes,
      newBytes,
      oldPages: nextOldPages,
      newPages,
      result: {
        oldCount,
        newCount,
        paddedOld: true,
        sourcePageIndex,
        insertAtIndex,
        addedPages,
        summary,
      },
    };
  }

  const addedPages = oldCount - newCount;
  const sourcePageIndex = newSigIndices[newSigIndices.length - 1];
  const insertAtIndex = sourcePageIndex + 1;
  const nextNewBytes = await duplicatePdfPageAfter(newBytes, sourcePageIndex, addedPages);
  const nextNewPages = insertDuplicatedPageMetadata(newPages, sourcePageIndex, addedPages);
  const summary = `已自动对齐签字页：新单据签字页较少（新 ${newCount} 页 < 旧 ${oldCount} 页），已用新单据第 ${sourcePageIndex + 1} 页补齐 ${addedPages} 页`;

  return {
    oldBytes,
    newBytes: nextNewBytes,
    oldPages,
    newPages: nextNewPages,
    result: {
      oldCount,
      newCount,
      paddedOld: false,
      sourcePageIndex,
      insertAtIndex,
      addedPages,
      summary,
    },
  };
}
