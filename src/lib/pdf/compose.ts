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

/**
 * 使用 pdf-lib 对目标 PDF 按顺序执行：
 * 1) 页面操作（旋转/复制/删除）；
 * 2) 绘制 erasedRegions 纯白遮罩（向外微扩 0.6pt 防止 1px 抗锯齿残边）；
 * 3) 注入 overlays PNG/JPEG 叠加图片（稳压白底之上）。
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
      page.setRotation(degrees((currentAngle + op.deltaDegrees + 360) % 360));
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
    const { width: pageW, height: pageH } = page.getSize();

    const rawLeft = region.x * pageW - BLEED_PT;
    const rawRight = (region.x + region.width) * pageW + BLEED_PT;
    // PDF 原点在左下角，转换为左上角归一化坐标并向外微扩 0.6pt
    const rawBottom = pageH - (region.y + region.height) * pageH - BLEED_PT;
    const rawTop = pageH - region.y * pageH + BLEED_PT;

    const x = Math.max(0, Math.min(pageW, rawLeft));
    const x2 = Math.max(x, Math.min(pageW, rawRight));
    const y = Math.max(0, Math.min(pageH, rawBottom));
    const y2 = Math.max(y, Math.min(pageH, rawTop));
    const width = x2 - x;
    const height = y2 - y;
    if (width <= 0 || height <= 0) continue;

    page.drawRectangle({
      x,
      y,
      width,
      height,
      color: rgb(1, 1, 1),
      borderWidth: 0,
    });
  }

  // 3. 注入签字/证件 PNG 图片到目标页精确坐标（覆盖在白底之上）
  for (const item of overlays) {
    if (item.pageIndex < 0 || item.pageIndex >= totalPages) continue;
    const page = pdfDoc.getPage(item.pageIndex);
    const { width: pageW, height: pageH } = page.getSize();

    const mime = detectImageMime(item.pngBytes);
    const embedded =
      mime === 'image/jpeg'
        ? await pdfDoc.embedJpg(item.pngBytes)
        : await pdfDoc.embedPng(item.pngBytes);

    const drawW = Math.max(4, item.width * pageW);
    const drawH = Math.max(4, item.height * pageH);
    const drawX = item.x * pageW;
    // PDF 原点在左下角，转换为左上角归一化坐标
    const drawY = pageH - (item.y + item.height) * pageH;

    page.drawImage(embedded, {
      x: drawX,
      y: drawY,
      width: drawW,
      height: drawH,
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
