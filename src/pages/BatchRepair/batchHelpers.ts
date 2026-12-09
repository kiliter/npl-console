import type { ConnectionSettings, JsonRecord, PdfOptimizeSummary } from '../../types/ipc';
import {
  downloadObsFile,
  extractErrorMessage,
  formatByteSize,
  optimizePdfBytesSafely,
  queryWorkLinked,
  queryWorks,
  resolveWorkObsBucket,
} from '../../lib/ipc';
import {
  PDF_PAGE_KIND_META,
  analyzePdfDocument,
  base64ToBytes,
  composeEditedPdf,
  computeMd5Hex,
  computeTextSimilarity,
  extractPageRegionsAsPng,
  type CropRectNormalized,
  type ErasedRegion,
  type ExtractedImageResult,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
  type PdfPageKind,
  type PdfPageOperation,
  type PlacedOverlay,
} from '../../lib/pdfEngine';
import {
  clampRectNormalized,
  isRectInsideRegion,
  rectArea,
  rectIntersectArea,
} from '../../lib/pdf/types';

export type OrderStatus =
  | 'pending'
  | 'running'
  | 'repaired'
  | 'ok'
  | 'unresolved'
  | 'notFound'
  | 'failed'
  | 'uploaded';

export type RepairPatchRole = 'signSlot' | 'signHandwritten' | 'other';

/** 爱知签字页 4 个精确图片槽位（左上角原点归一化坐标，每页最多放 4 张） */
export const SIGN_PAGE_SLOTS: readonly CropRectNormalized[] = [
  { x: 0.1122, y: 0.1700, width: 0.4243, height: 0.3052 }, // 格 1（左上）
  { x: 0.5460, y: 0.1693, width: 0.4243, height: 0.3061 }, // 格 2（右上）
  { x: 0.1114, y: 0.4812, width: 0.4243, height: 0.3052 }, // 格 3（左下）
  { x: 0.5452, y: 0.4792, width: 0.4243, height: 0.3074 }, // 格 4（右下）
] as const;

export const SIGN_PAGE_SLOT_NAMES = [
  '格 1（左上）',
  '格 2（右上）',
  '格 3（左下）',
  '格 4（右下）',
] as const;

/** 扩页后清空新复制签字页原有 4 格图片区域的纯白遮罩（不遮挡顶部信息及底部红字/签字/公章） */
export const SIGN_PAGE_IMAGE_CLEAR_RECT: CropRectNormalized = {
  x: 0.08,
  y: 0.168,
  width: 0.90,
  height: 0.622,
};

/** 爱知签字页底部申请人手写签字区（Signature2） */
export const SIGN_PAGE_HANDWRITTEN_RECT: CropRectNormalized = {
  x: 0.2725,
  y: 0.8921,
  width: 0.3007,
  height: 0.1041,
};

export interface RepairItemCandidate {
  id: string;
  label: string;
  description: string;
  fixable: boolean;
  checked: boolean;
  /** 补入图片归类：签字页4格图片 / 签字页手写签字 / 其他非受理页图片 */
  patchRole: RepairPatchRole;
  sourceCaseNo: string;
  sourceOpTime: string;
  sourceWork: JsonRecord;
  sourcePage: number; // 1-based
  sourcePageKind: PdfPageKind;
  sourceRect: CropRectNormalized;
  /** 扩页前的基准目标页（0-based）与基准矩形，用于勾选变更时动态重算扩页与页码偏移 */
  baseTargetPageIndex: number;
  baseTargetRect: CropRectNormalized;
  /** 经动态排布（含扩页与页码偏移）后的最终目标页（0-based）与目标矩形 */
  targetPageIndex: number; // 0-based
  targetRect: CropRectNormalized;
  /** 仅 signSlot 生效：落入的槽位编号 0..3（对应 格 1 ~ 格 4） */
  slotIndex?: number;
  /** 仅 signSlot 生效：是否落在新扩充的签字页中 */
  isExpandedPage?: boolean;
  /** 仅 isExpandedPage=true 时生效：第几张扩充签字页（1-based） */
  expandedPageNo?: number;
  /** 可选自定义画布高亮角标与悬浮提示文案（供批量修复证件照等复用画布） */
  patchBadgeText?: string;
  patchHoverText?: string;
  pngBytes: Uint8Array;
  dataUrl: string;
  md5: string;
  pixelWidth: number;
  pixelHeight: number;
  byteSize: number;
}

export interface AnalyzedPdf {
  work: JsonRecord;
  caseNo: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  opTime: string;
  /** 仅最新目标单据与被补图引用的历史单保留 PDF 字节，其余历史单释放 bytes 以控制内存 */
  bytes?: Uint8Array;
  /** 原始 PDF 字节大小（即便 bytes 已释放也保留） */
  fileSize: number;
  pageCount: number;
  pages: PdfAnalyzedPage[];
  signCount: number;
  picCount: number;
}

export interface SkippedHistoryDoc {
  caseNo: string;
  opTime: string;
  work: JsonRecord;
  reason: string;
}

export interface BatchOrderItem {
  orderNo: string;
  status: OrderStatus;
  stageText: string;
  summary: string;
  target?: AnalyzedPdf;
  history: AnalyzedPdf[];
  skippedHistory?: SkippedHistoryDoc[];
  queriedRange?: { startMonth: string; endMonth: string };
  items: RepairItemCandidate[];
  repairedBytes?: Uint8Array;
  repairedPages?: PdfAnalyzedPage[];
  /** 因签字页满 4 图而自动扩充出来的新页索引集合（0-based） */
  expandedPageIndices?: number[];
  optimizeInfo?: PdfOptimizeSummary;
  error?: string;
  uploadedAt?: string;
}

export interface UploadProgressItem {
  orderNo: string;
  caseNo: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  size: number;
  backupPath: string;
  backupSize: number;
  backupSha: string;
  status: 'ready' | 'uploading' | 'uploaded' | 'failed' | 'cancelled';
  httpStatus?: number;
  durationMs?: number;
  message: string;
}

export interface BatchLayoutPlan {
  items: RepairItemCandidate[];
  pageOps: PdfPageOperation[];
  erasedRegions: ErasedRegion[];
  extraSignPages: number;
  expandedPageIndices: number[];
  expectedPageCount: number;
}

const DIGITS_ONLY_RE = /^\d+$/;
const DOWNLOAD_CONCURRENCY = 2;
const MIN_IMAGE_AREA_PT2 = 80;
const HEADER_BAND_BOTTOM = 0.045;
const CITY_AGREEMENT_SIMILARITY_THRESHOLD = 0.55;
const RECT_OVERLAP_THRESHOLD = 0.45;
const SLOT_PADDING_RATIO = 0.025;
const LIGHT_FINGERPRINT_OPTIONS = { scale: 0.9, removeWhiteBg: false } as const;
const HD_PATCH_EXTRACT_OPTIONS = { scale: 2.0, removeWhiteBg: true } as const;

/** 主动让出主线程一个宏任务时间片，保持批量分析期间 UI 60fps 响应 */
export const yieldToMain = (): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 按需从 dataUrl 切片提取纯 Base64，避免在 React state 中常驻第三份冗余大字符串 */
export function getRepairItemBase64(item: Pick<RepairItemCandidate, 'dataUrl'>): string {
  const commaIdx = item.dataUrl.indexOf(',');
  return commaIdx >= 0 ? item.dataUrl.slice(commaIdx + 1) : item.dataUrl;
}

export function getRepairedPageIndices(order: BatchOrderItem | null | undefined): number[] {
  if (!order) return [];
  const totalPages = order.repairedPages?.length ?? order.target?.pageCount ?? 1;
  const maxIdx = Math.max(0, totalPages - 1);
  const set = new Set<number>();
  for (const it of order.items) {
    if (it.fixable && it.checked) {
      set.add(Math.min(it.targetPageIndex, maxIdx));
    }
  }
  if (order.expandedPageIndices) {
    for (const idx of order.expandedPageIndices) {
      if (idx >= 0 && idx <= maxIdx) {
        set.add(idx);
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

export function extractOrderNumbers(text: string): string[] {
  const seen = new Set<string>();
  const strict = text.match(/(?<!\d)2\d{17}(?!\d)/g) ?? [];
  for (const n of strict) seen.add(n);
  if (seen.size > 0) return Array.from(seen);
  const fallback = text.match(/\b\d{8,24}\b/g) ?? [];
  for (const n of fallback) seen.add(n);
  return Array.from(seen);
}

/**
 * 近 6 个月查询区间（当月及往前 5 个月共 6 个月）。
 */
export function getRecentSixMonthsRange(): { startMonth: string; endMonth: string } {
  const now = new Date();
  const endIdx = now.getFullYear() * 12 + now.getMonth();
  const startIdx = endIdx - 5;
  const fmt = (idx: number) =>
    `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  return { startMonth: fmt(startIdx), endMonth: fmt(endIdx) };
}

/**
 * 按 caseNo 从大到小排序（兼容超大纯数字单据号，去除首尾空白后先比长度再字典序降序）。
 */
export function compareCaseNoDesc(a: string, b: string): number {
  const sa = String(a ?? '').trim();
  const sb = String(b ?? '').trim();
  if (sa === sb) return 0;
  const aDigits = DIGITS_ONLY_RE.test(sa);
  const bDigits = DIGITS_ONLY_RE.test(sb);
  if (aDigits && bDigits) {
    const na = sa.replace(/^0+/, '') || '0';
    const nb = sb.replace(/^0+/, '') || '0';
    if (na.length !== nb.length) return nb.length - na.length;
    if (na !== nb) return na < nb ? 1 : -1;
    if (sa.length !== sb.length) return sb.length - sa.length;
    return 0;
  }
  if (sa.length !== sb.length) return sb.length - sa.length;
  return sa < sb ? 1 : -1;
}

export function statusMeta(status: OrderStatus): { label: string; color: string } {
  switch (status) {
    case 'pending':
      return { label: '等待查询', color: 'default' };
    case 'running':
      return { label: '诊断中…', color: 'processing' };
    case 'repaired':
      return { label: '可上传', color: 'error' };
    case 'uploaded':
      return { label: '已上传', color: 'success' };
    case 'ok':
      return { label: '无需修补', color: 'success' };
    case 'unresolved':
      return { label: '无法补齐', color: 'warning' };
    case 'notFound':
      return { label: '未查到单据', color: 'warning' };
    case 'failed':
      return { label: '查询失败', color: 'error' };
  }
}

async function mapWithConcurrency<T, R>(
  list: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(list.length);
  if (list.length === 0) return results;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), list.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export function isValidPatchImage(img: PdfDetectedImage, page: PdfAnalyzedPage): boolean {
  const area = rectArea(img.rect);
  if (area <= 0) return false;
  const pageAreaPt = Math.max(1, page.widthPt) * Math.max(1, page.heightPt);
  if (area * pageAreaPt < MIN_IMAGE_AREA_PT2) return false;
  if (img.rect.y + img.rect.height < HEADER_BAND_BOTTOM) return false;
  return true;
}

/** 判断签字页上的图片是否为右下角红色公章（不可当作补录图片搬移） */
export function isSignatureSealImage(rect: CropRectNormalized): boolean {
  const cx = rect.x + rect.width * 0.5;
  const cy = rect.y + rect.height * 0.5;
  return (rect.x > 0.65 && rect.y > 0.80) || (cx > 0.65 && cy > 0.80);
}

/** 判断签字页上的图片是否属于底部申请人手写签字区 */
export function isSignatureHandwrittenImage(rect: CropRectNormalized): boolean {
  if (isSignatureSealImage(rect)) return false;
  const cx = rect.x + rect.width * 0.5;
  const area = rectArea(rect);
  if (area <= 0) return false;
  if (isRectInsideRegion(rect, SIGN_PAGE_HANDWRITTEN_RECT)) return true;
  const inter = rectIntersectArea(rect, SIGN_PAGE_HANDWRITTEN_RECT);
  if (inter / Math.min(area, rectArea(SIGN_PAGE_HANDWRITTEN_RECT)) > 0.35) return true;
  return rect.y >= 0.80 && cx < 0.65;
}

/** 判断签字页上的图片是否属于中间 4 格图片区（证件/附件图片） */
export function isSignatureSlotImage(rect: CropRectNormalized): boolean {
  if (isSignatureSealImage(rect) || isSignatureHandwrittenImage(rect)) return false;
  const cy = rect.y + rect.height * 0.5;
  return cy >= 0.16 && cy <= 0.80;
}

/** 检查目标签字页的某个精确槽位是否已被现有图片占用 */
function isSignSlotOccupied(page: PdfAnalyzedPage, slotRect: CropRectNormalized): boolean {
  for (const img of page.images) {
    if (!isValidPatchImage(img, page)) continue;
    if (!isSignatureSlotImage(img.rect)) continue;
    const cx = img.rect.x + img.rect.width * 0.5;
    const cy = img.rect.y + img.rect.height * 0.5;
    const centerInSlot =
      cx >= slotRect.x &&
      cx <= slotRect.x + slotRect.width &&
      cy >= slotRect.y &&
      cy <= slotRect.y + slotRect.height;
    if (centerInSlot) return true;
    const imgArea = rectArea(img.rect);
    if (imgArea > 0) {
      const inter = rectIntersectArea(img.rect, slotRect);
      if (inter / Math.min(imgArea, rectArea(slotRect)) >= 0.3) return true;
    }
  }
  return false;
}

/** 将图片按原始宽高比等比缩放并居中适配进指定槽位（在物理 pt 空间计算避免变形） */
export function fitImageIntoSlot(
  slotRect: CropRectNormalized,
  pixelWidth: number,
  pixelHeight: number,
  pageWidthPt: number,
  pageHeightPt: number,
  padRatio = SLOT_PADDING_RATIO,
): CropRectNormalized {
  const safePageW = Math.max(1, pageWidthPt);
  const safePageH = Math.max(1, pageHeightPt);
  const innerW = slotRect.width * (1 - padRatio * 2);
  const innerH = slotRect.height * (1 - padRatio * 2);
  const innerX = slotRect.x + slotRect.width * padRatio;
  const innerY = slotRect.y + slotRect.height * padRatio;

  const availPtW = Math.max(1, innerW * safePageW);
  const availPtH = Math.max(1, innerH * safePageH);
  const imgRatio =
    pixelWidth > 0 && pixelHeight > 0 ? pixelWidth / pixelHeight : availPtW / availPtH;
  const boxRatio = availPtW / availPtH;

  let drawPtW: number;
  let drawPtH: number;
  if (imgRatio >= boxRatio) {
    drawPtW = availPtW;
    drawPtH = availPtW / imgRatio;
  } else {
    drawPtH = availPtH;
    drawPtW = availPtH * imgRatio;
  }

  const drawNormW = drawPtW / safePageW;
  const drawNormH = drawPtH / safePageH;
  return clampRectNormalized({
    x: innerX + (innerW - drawNormW) / 2,
    y: innerY + (innerH - drawNormH) / 2,
    width: drawNormW,
    height: drawNormH,
  });
}

function normalizeRectToTargetPage(
  sourceRect: CropRectNormalized,
  fromPage: PdfAnalyzedPage,
  toPage: PdfAnalyzedPage,
): CropRectNormalized {
  const fromW = Math.max(1, fromPage.widthPt);
  const fromH = Math.max(1, fromPage.heightPt);
  const toW = Math.max(1, toPage.widthPt);
  const toH = Math.max(1, toPage.heightPt);
  return clampRectNormalized({
    x: (sourceRect.x * fromW) / toW,
    y: (sourceRect.y * fromH) / toH,
    width: (sourceRect.width * fromW) / toW,
    height: (sourceRect.height * fromH) / toH,
  });
}

function hasSignificantOverlap(
  rect: CropRectNormalized,
  occupied: CropRectNormalized[],
): boolean {
  const areaA = rectArea(rect);
  if (areaA <= 0) return true;
  for (const existing of occupied) {
    const areaB = rectArea(existing);
    const minArea = Math.min(areaA, areaB);
    if (minArea <= 0) continue;
    const inter = rectIntersectArea(rect, existing);
    if (inter / minArea > RECT_OVERLAP_THRESHOLD) {
      return true;
    }
  }
  return false;
}

function matchHistoryPageToTarget(
  srcPage: PdfAnalyzedPage,
  srcSameKindPages: PdfAnalyzedPage[],
  targetNonAcceptancePages: PdfAnalyzedPage[],
): PdfAnalyzedPage | null {
  if (srcPage.kind === 'acceptance' || targetNonAcceptancePages.length === 0) return null;

  const targetSameKind = targetNonAcceptancePages.filter((p) => p.kind === srcPage.kind);
  const srcKindIdx = Math.max(
    0,
    srcSameKindPages.findIndex((p) => p.pageIndex === srcPage.pageIndex),
  );

  if (srcPage.kind === 'signature' || srcPage.kind === 'riskTranscript') {
    if (targetSameKind.length === 0) return null;
    if (targetSameKind.length === 1) return targetSameKind[0];

    let bestPage = targetSameKind[Math.min(srcKindIdx, targetSameKind.length - 1)];
    let bestScore = -1;
    targetSameKind.forEach((tp, idx) => {
      const textScore = computeTextSimilarity(srcPage.fullText, tp.fullText);
      const sameOrderBonus = idx === srcKindIdx ? 0.15 : 0;
      const score = textScore + sameOrderBonus;
      if (score > bestScore) {
        bestScore = score;
        bestPage = tp;
      }
    });
    return bestPage;
  }

  // 地市协议页：优先同类页面相似度 >= 0.55
  let bestSamePage: PdfAnalyzedPage | null = null;
  let bestSameScore = 0;
  for (const tp of targetSameKind) {
    const score = computeTextSimilarity(srcPage.fullText, tp.fullText);
    if (score > bestSameScore) {
      bestSameScore = score;
      bestSamePage = tp;
    }
  }
  if (bestSamePage && bestSameScore >= CITY_AGREEMENT_SIMILARITY_THRESHOLD) {
    return bestSamePage;
  }

  // 扩展至目标单全部非受理页按文本相似度匹配
  let bestAnyPage: PdfAnalyzedPage | null = null;
  let bestAnyScore = 0;
  for (const tp of targetNonAcceptancePages) {
    const score = computeTextSimilarity(srcPage.fullText, tp.fullText);
    if (score > bestAnyScore) {
      bestAnyScore = score;
      bestAnyPage = tp;
    }
  }
  if (bestAnyPage && bestAnyScore >= CITY_AGREEMENT_SIMILARITY_THRESHOLD) {
    return bestAnyPage;
  }

  // 目标单仅 1 个协议页且双方同为协议页时兜底匹配
  if (targetSameKind.length === 1) {
    return targetSameKind[0];
  }

  return null;
}

/**
 * 动态计算目标单签字页空槽位、满 4 图自动扩页（仅复制目标单最后一个签字页并清空其 4 格图片区）
 * 以及扩页后后续其他页补图项的页码偏移。
 * 无论是初次诊断还是用户勾选/取消勾选补齐项，都会实时重算并自适应扩页或缩回。
 */
export function layoutBatchRepairItems(
  target: AnalyzedPdf,
  items: RepairItemCandidate[],
): BatchLayoutPlan {
  const targetSignPages = target.pages.filter((p) => p.kind === 'signature');
  const fallbackPage = target.pages[Math.max(0, target.pages.length - 1)];
  const effectiveSignPages =
    targetSignPages.length > 0 ? targetSignPages : fallbackPage ? [fallbackPage] : [];
  const lastSignPage = effectiveSignPages[effectiveSignPages.length - 1];
  const lastSignPageIndex = lastSignPage ? lastSignPage.pageIndex : Math.max(0, target.pageCount - 1);

  // 1. 扫描已有签字页的 4 个精确模板槽位，收集全部空闲槽位
  const freeSlots: Array<{ pageIndex: number; slotIndex: number; page: PdfAnalyzedPage }> = [];
  for (const sp of effectiveSignPages) {
    for (let slotIdx = 0; slotIdx < SIGN_PAGE_SLOTS.length; slotIdx += 1) {
      if (!isSignSlotOccupied(sp, SIGN_PAGE_SLOTS[slotIdx])) {
        freeSlots.push({ pageIndex: sp.pageIndex, slotIndex: slotIdx, page: sp });
      }
    }
  }

  // 2. 统计已勾选的签字页 4 格待补图片，决定需要扩充多少页签字页
  const checkedSignSlotIds = new Map<string, number>();
  let checkedSignSlotCount = 0;
  for (const it of items) {
    if (it.fixable && it.checked && it.patchRole === 'signSlot') {
      checkedSignSlotIds.set(it.id, checkedSignSlotCount);
      checkedSignSlotCount += 1;
    }
  }

  const overflowCount = Math.max(0, checkedSignSlotCount - freeSlots.length);
  const extraSignPages = Math.ceil(overflowCount / 4);

  // 3. 构造 pageOps（直接复制目标单自身最后一个签字页）与 erasedRegions（纯白清空新复制页 4 格图片区）
  const pageOps: PdfPageOperation[] = [];
  const erasedRegions: ErasedRegion[] = [];
  const expandedPageIndices: number[] = [];

  for (let k = 0; k < extraSignPages; k += 1) {
    pageOps.push({ type: 'duplicate', pageIndex: lastSignPageIndex });
    const newPageIdx = lastSignPageIndex + 1 + k;
    expandedPageIndices.push(newPageIdx);
    erasedRegions.push({
      id: `clear-sign-extra-${k + 1}`,
      pageIndex: newPageIdx,
      x: SIGN_PAGE_IMAGE_CLEAR_RECT.x,
      y: SIGN_PAGE_IMAGE_CLEAR_RECT.y,
      width: SIGN_PAGE_IMAGE_CLEAR_RECT.width,
      height: SIGN_PAGE_IMAGE_CLEAR_RECT.height,
      label: `清空扩充签字页 P${newPageIdx + 1} 图片区`,
    });
  }

  // 4. 为每一条补入项计算最终目标页、槽位适配坐标与页码偏移
  const templateSignW = lastSignPage?.widthPt ?? 595.22;
  const templateSignH = lastSignPage?.heightPt ?? 842;

  const laidOutItems: RepairItemCandidate[] = items.map((it) => {
    if (it.patchRole === 'signSlot') {
      const orderIdx = checkedSignSlotIds.get(it.id);
      if (orderIdx !== undefined) {
        if (orderIdx < freeSlots.length) {
          const slot = freeSlots[orderIdx];
          const fitted = fitImageIntoSlot(
            SIGN_PAGE_SLOTS[slot.slotIndex],
            it.pixelWidth,
            it.pixelHeight,
            slot.page.widthPt,
            slot.page.heightPt,
          );
          return {
            ...it,
            targetPageIndex: slot.pageIndex,
            targetRect: fitted,
            slotIndex: slot.slotIndex,
            isExpandedPage: false,
            expandedPageNo: undefined,
            label: `P${slot.pageIndex + 1} · 爱知签字页 · ${SIGN_PAGE_SLOT_NAMES[slot.slotIndex]}`,
          };
        }

        const overflowIdx = orderIdx - freeSlots.length;
        const extraOffset = Math.floor(overflowIdx / 4);
        const slotIdx = overflowIdx % 4;
        const newPageIdx = lastSignPageIndex + 1 + extraOffset;
        const fitted = fitImageIntoSlot(
          SIGN_PAGE_SLOTS[slotIdx],
          it.pixelWidth,
          it.pixelHeight,
          templateSignW,
          templateSignH,
        );
        return {
          ...it,
          targetPageIndex: newPageIdx,
          targetRect: fitted,
          slotIndex: slotIdx,
          isExpandedPage: true,
          expandedPageNo: extraOffset + 1,
          label: `扩充第 ${extraOffset + 1} 页 (P${newPageIdx + 1}) · ${SIGN_PAGE_SLOT_NAMES[slotIdx]}`,
        };
      }

      // 未勾选的 signSlot 项重置为基准签字页展示
      return {
        ...it,
        targetPageIndex: it.baseTargetPageIndex,
        targetRect: it.baseTargetRect,
        slotIndex: undefined,
        isExpandedPage: false,
        expandedPageNo: undefined,
        label: `爱知签字页 · 证件/附件图片（未勾选）`,
      };
    }

    // 非 signSlot 项（手写签字 / 风险抄录 / 地市协议等）：若位于扩页点之后则页码同步 +extraSignPages
    const shiftedPageIndex =
      extraSignPages > 0 && it.baseTargetPageIndex > lastSignPageIndex
        ? it.baseTargetPageIndex + extraSignPages
        : it.baseTargetPageIndex;
    return {
      ...it,
      targetPageIndex: shiftedPageIndex,
      targetRect: it.baseTargetRect,
      slotIndex: undefined,
      isExpandedPage: false,
      expandedPageNo: undefined,
    };
  });

  return {
    items: laidOutItems,
    pageOps,
    erasedRegions,
    extraSignPages,
    expandedPageIndices,
    expectedPageCount: target.pageCount + extraSignPages,
  };
}

/**
 * 动态重算槽位与扩页，复用已提取并去背的 pngBytes 构造 PlacedOverlay[]，
 * 通过 composeEditedPdf（复制目标单自身最后签字页 + 纯白清空新页图片区 + 叠加补图）合成并执行 Rust 内置 5 级压缩。
 */
export async function synthesizeOrderPdf(
  target: AnalyzedPdf,
  items: RepairItemCandidate[],
): Promise<{
  bytes: Uint8Array;
  pages: PdfAnalyzedPage[];
  items: RepairItemCandidate[];
  expandedPageIndices: number[];
  optimizeInfo?: PdfOptimizeSummary;
}> {
  const targetBytes = target.bytes;
  if (!targetBytes) {
    throw new Error(`最新目标单据 ${target.caseNo} 缺少 PDF 字节，无法合成修复件`);
  }

  const plan = layoutBatchRepairItems(target, items);
  const checkedItems = plan.items.filter(
    (it) => it.fixable && it.checked && it.pngBytes.length > 0,
  );
  if (checkedItems.length === 0) {
    return {
      bytes: targetBytes,
      pages: target.pages,
      items: plan.items,
      expandedPageIndices: [],
      optimizeInfo: undefined,
    };
  }

  const maxPageIndex = Math.max(0, plan.expectedPageCount - 1);
  const overlays: PlacedOverlay[] = checkedItems.map((it) => ({
    id: it.id,
    assetId: it.id,
    label: it.label,
    pageIndex: Math.min(it.targetPageIndex, maxPageIndex),
    x: it.targetRect.x,
    y: it.targetRect.y,
    width: it.targetRect.width,
    height: it.targetRect.height,
    pngBytes: it.pngBytes,
    dataUrl: it.dataUrl,
  }));

  await yieldToMain();
  const rawBytes = await composeEditedPdf(
    targetBytes,
    overlays,
    plan.pageOps,
    plan.erasedRegions,
  );
  await yieldToMain();
  const optimized = await optimizePdfBytesSafely(rawBytes, {
    expectedPageCount: plan.expectedPageCount,
  });
  await yieldToMain();
  const analyzed = await analyzePdfDocument(optimized.bytes);
  await yieldToMain();
  return {
    bytes: optimized.bytes,
    pages: analyzed.pages,
    items: plan.items,
    expandedPageIndices: plan.expandedPageIndices,
    optimizeInfo: optimized.summary,
  };
}

/**
 * 获取订单中最优先的历史源单号（优先返回实际贡献了补图的最新历史源单）。
 */
export function getPrimaryHistoryCaseNo(order: BatchOrderItem | null | undefined): string {
  if (!order) return '';
  const firstPatched = order.items.find((it) => it.fixable && it.checked && it.sourceCaseNo);
  if (firstPatched) return firstPatched.sourceCaseNo;
  const firstAny = order.items.find((it) => it.sourceCaseNo);
  if (firstAny) return firstAny.sourceCaseNo;
  return order.history[0]?.caseNo ?? '';
}

export async function analyzeSingleOrder(
  orderNo: string,
  settings: ConnectionSettings,
): Promise<BatchOrderItem> {
  const range = getRecentSixMonthsRange();
  const { startMonth, endMonth } = range;
  const res = await queryWorks({
    field: 'sysAccept',
    value: orderNo,
    startMonth,
    endMonth,
    rangeMode: true,
  });

  if (!res.works.length) {
    return {
      orderNo,
      status: 'notFound',
      stageText: '完成',
      summary: `近六月（${startMonth} ~ ${endMonth}）未查到关联工单`,
      queriedRange: range,
      history: [],
      items: [],
    };
  }

  // 去重并按 caseNo 从大到小排序（最大者即最新目标单据）
  const uniqueWorkMap = new Map<string, JsonRecord>();
  for (const w of res.works) {
    const caseNo = String(w.caseNo ?? '').trim();
    if (!caseNo) continue;
    if (!uniqueWorkMap.has(caseNo)) {
      uniqueWorkMap.set(caseNo, w);
    }
  }

  const sortedWorks = Array.from(uniqueWorkMap.entries())
    .sort(([a], [b]) => compareCaseNoDesc(a, b))
    .map(([, w]) => w);

  if (sortedWorks.length === 0) {
    return {
      orderNo,
      status: 'notFound',
      stageText: '完成',
      summary: '工单记录缺少有效 caseNo，无法拉取 PDF',
      queriedRange: range,
      history: [],
      items: [],
    };
  }

  // 有界 2 路并发下载全部单据的 PDF 与关联信息，并在解码/解析间隙让出主线程
  type LoadSlot =
    | { ok: true; doc: AnalyzedPdf }
    | { ok: false; isTarget: boolean; error: unknown; skipped?: SkippedHistoryDoc };

  const loadSlots = await mapWithConcurrency<JsonRecord, LoadSlot>(
    sortedWorks,
    DOWNLOAD_CONCURRENCY,
    async (w, idx) => {
      const caseNo = String(w.caseNo ?? '').trim();
      const opTime = String(w.opTime ?? w.createTime ?? '').trim();
      const opMonth = String(w.opMonth ?? '').trim();
      const ext8 = String(w.ext8 ?? '0').trim() || '0';
      const objectName = `${caseNo}.pdf`;

      try {
        const bucketName = resolveWorkObsBucket(w, settings);
        const [pdfObs, signRows, picRows] = await Promise.all([
          downloadObsFile({ bucketName, objectName, ext8, expectedKind: 'pdf' }),
          queryWorkLinked('sign', caseNo, opMonth).catch(() => []),
          queryWorkLinked('picture', caseNo, opMonth).catch(() => []),
        ]);
        const bytes = base64ToBytes(pdfObs.bytesBase64);
        await yieldToMain();
        const analyzed = await analyzePdfDocument(bytes);
        await yieldToMain();
        return {
          ok: true,
          doc: {
            work: w,
            caseNo,
            bucketName,
            objectName,
            ext8,
            opTime,
            bytes,
            fileSize: bytes.length,
            pageCount: analyzed.pageCount,
            pages: analyzed.pages,
            signCount: signRows.length,
            picCount: picRows.length,
          },
        };
      } catch (err) {
        if (idx === 0) {
          return { ok: false, isTarget: true, error: err };
        }
        return {
          ok: false,
          isTarget: false,
          error: err,
          skipped: {
            caseNo,
            opTime,
            work: w,
            reason: extractErrorMessage(err),
          },
        };
      }
    },
  );

  // 最新单据（idx === 0）下载或解析失败直接抛出错误
  const firstSlot = loadSlots[0];
  if (!firstSlot || !firstSlot.ok) {
    throw firstSlot && !firstSlot.ok
      ? firstSlot.error
      : new Error('最新目标单据加载失败');
  }

  const target = firstSlot.doc;
  const targetBytes = target.bytes!;
  const historyDocs: AnalyzedPdf[] = [];
  const skippedHistory: SkippedHistoryDoc[] = [];

  for (let i = 1; i < loadSlots.length; i += 1) {
    const slot = loadSlots[i];
    if (slot.ok) {
      historyDocs.push(slot.doc);
    } else if (slot.skipped) {
      skippedHistory.push(slot.skipped);
    }
  }

  // 1. 过滤受理页：只处理非受理页（signature / riskTranscript / cityAgreement）
  //    纯元数据分析目标单位置占用表与有效图片列表（零光栅化）
  const targetNonAcceptancePages = target.pages.filter((p) => p.kind !== 'acceptance');
  const targetSignPages = targetNonAcceptancePages.filter((p) => p.kind === 'signature');
  const fallbackLastPage = target.pages[Math.max(0, target.pages.length - 1)];
  const defaultSignTargetPage =
    targetSignPages[targetSignPages.length - 1] ?? fallbackLastPage ?? null;

  const occupiedRectsByPage = new Map<number, CropRectNormalized[]>();
  const handwrittenOccupiedPages = new Set<number>();
  const targetValidImgsByPage = new Map<number, PdfDetectedImage[]>();
  let targetNonAcceptanceImageCount = 0;

  for (const page of targetNonAcceptancePages) {
    const occupied: CropRectNormalized[] = [];
    const validNonSealImgs: PdfDetectedImage[] = [];
    occupiedRectsByPage.set(page.pageIndex, occupied);
    for (const img of page.images) {
      if (!isValidPatchImage(img, page)) continue;
      if (page.kind === 'signature' && isSignatureSealImage(img.rect)) {
        continue;
      }
      occupied.push(img.rect);
      validNonSealImgs.push(img);
      targetNonAcceptanceImageCount += 1;
      if (page.kind === 'signature' && isSignatureHandwrittenImage(img.rect)) {
        handwrittenOccupiedPages.add(page.pageIndex);
      }
    }
    if (validNonSealImgs.length > 0) {
      targetValidImgsByPage.set(page.pageIndex, validNonSealImgs);
    }
  }

  // 2. 按页预筛选候选图片（纯几何与文本匹配，零光栅化）：
  //    若历史单某页（或所有历史单对应某目标页）根本没有候选图，完全跳过该页及对应目标页的光栅化
  interface PreCandidate {
    img: PdfDetectedImage;
    patchRole: RepairPatchRole;
    matchedTargetPage: PdfAnalyzedPage;
    baseRect: CropRectNormalized;
  }

  interface PreFilteredHistoryPage {
    histDoc: AnalyzedPdf;
    histBytes: Uint8Array;
    srcPage: PdfAnalyzedPage;
    candidates: PreCandidate[];
  }

  const preFilteredHistoryPages: PreFilteredHistoryPage[] = [];
  const neededTargetPageIndices = new Set<number>();

  if (historyDocs.length > 0 && (targetNonAcceptancePages.length > 0 || defaultSignTargetPage)) {
    for (const histDoc of historyDocs) {
      const histBytes = histDoc.bytes;
      if (!histBytes) continue;
      const histNonAcceptance = histDoc.pages.filter((p) => p.kind !== 'acceptance');
      if (histNonAcceptance.length === 0) continue;

      const histByKind = new Map<PdfPageKind, PdfAnalyzedPage[]>();
      for (const hp of histNonAcceptance) {
        const arr = histByKind.get(hp.kind);
        if (arr) arr.push(hp);
        else histByKind.set(hp.kind, [hp]);
      }

      for (const srcPage of histNonAcceptance) {
        const srcSameKindPages = histByKind.get(srcPage.kind) ?? [srcPage];
        const validImgs = srcPage.images.filter((img) => isValidPatchImage(img, srcPage));
        if (validImgs.length === 0) continue;

        const pageCandidates: PreCandidate[] = [];

        if (srcPage.kind === 'signature') {
          const matchedTargetSignPage =
            matchHistoryPageToTarget(srcPage, srcSameKindPages, targetNonAcceptancePages) ??
            defaultSignTargetPage;
          if (!matchedTargetSignPage) continue;

          for (const img of validImgs) {
            // 右下角公章区绝不当作补录图片搬移
            if (isSignatureSealImage(img.rect)) continue;

            if (isSignatureSlotImage(img.rect)) {
              const baseRect = normalizeRectToTargetPage(
                img.rect,
                srcPage,
                matchedTargetSignPage,
              );
              pageCandidates.push({
                img,
                patchRole: 'signSlot',
                matchedTargetPage: matchedTargetSignPage,
                baseRect,
              });
              neededTargetPageIndices.add(matchedTargetSignPage.pageIndex);
              for (const tsp of targetSignPages) {
                neededTargetPageIndices.add(tsp.pageIndex);
              }
              continue;
            }

            if (isSignatureHandwrittenImage(img.rect)) {
              const targetPageForSign = !handwrittenOccupiedPages.has(
                matchedTargetSignPage.pageIndex,
              )
                ? matchedTargetSignPage
                : targetSignPages.find((tp) => !handwrittenOccupiedPages.has(tp.pageIndex)) ??
                  null;
              if (!targetPageForSign) continue;

              const occupied = occupiedRectsByPage.get(targetPageForSign.pageIndex) ?? [];
              const normalizedRect = normalizeRectToTargetPage(
                img.rect,
                srcPage,
                targetPageForSign,
              );
              if (
                rectArea(normalizedRect) <= 0 ||
                hasSignificantOverlap(normalizedRect, occupied)
              ) {
                continue;
              }
              pageCandidates.push({
                img,
                patchRole: 'signHandwritten',
                matchedTargetPage: targetPageForSign,
                baseRect: normalizedRect,
              });
              neededTargetPageIndices.add(targetPageForSign.pageIndex);
              for (const tsp of targetSignPages) {
                neededTargetPageIndices.add(tsp.pageIndex);
              }
            }
          }
        } else {
          const targetPage = matchHistoryPageToTarget(
            srcPage,
            srcSameKindPages,
            targetNonAcceptancePages,
          );
          if (!targetPage) continue;

          const occupied = occupiedRectsByPage.get(targetPage.pageIndex) ?? [];
          for (const img of validImgs) {
            const targetRect = normalizeRectToTargetPage(img.rect, srcPage, targetPage);
            if (rectArea(targetRect) <= 0 || hasSignificantOverlap(targetRect, occupied)) {
              continue;
            }
            pageCandidates.push({
              img,
              patchRole: 'other',
              matchedTargetPage: targetPage,
              baseRect: targetRect,
            });
            neededTargetPageIndices.add(targetPage.pageIndex);
          }
        }

        if (pageCandidates.length > 0) {
          preFilteredHistoryPages.push({
            histDoc,
            histBytes,
            srcPage,
            candidates: pageCandidates,
          });
        }
      }
    }
  }

  // 3. 阶段一（轻量指纹去重）：仅对有候选匹配的目标页，每页只用极轻分辨率(0.9, 不去背)光栅化 1 次建立 MD5 指纹集合
  const seenImageFingerprints = new Set<string>();

  if (preFilteredHistoryPages.length > 0) {
    for (const pageIndex of neededTargetPageIndices) {
      const validImgs = targetValidImgsByPage.get(pageIndex);
      if (!validImgs || validImgs.length === 0) continue;
      try {
        const extractedList = await extractPageRegionsAsPng(
          targetBytes,
          pageIndex + 1,
          validImgs.map((im) => im.rect),
          LIGHT_FINGERPRINT_OPTIONS,
        );
        for (const ext of extractedList) {
          if (ext.pngBytes.length > 0) {
            seenImageFingerprints.add(computeMd5Hex(ext.pngBytes));
          }
        }
      } catch {
        // 单页底图指纹提取失败时仍保留 occupiedRects 位置占位
      }
      await yieldToMain();
    }
  }

  // 4. 阶段二（按 caseNo 从新到老轻量指纹去重）：
  //    每页历史单仅光栅化 1 次(0.9, 不去背)完成 MD5 去重，筛选出真正需要补入的最终候选
  interface AcceptedPatchCandidate {
    histDoc: AnalyzedPdf;
    histBytes: Uint8Array;
    srcPage: PdfAnalyzedPage;
    img: PdfDetectedImage;
    patchRole: RepairPatchRole;
    targetPage: PdfAnalyzedPage;
    baseRect: CropRectNormalized;
  }

  const acceptedCandidates: AcceptedPatchCandidate[] = [];

  for (const pageEntry of preFilteredHistoryPages) {
    const { histDoc, histBytes, srcPage, candidates } = pageEntry;

    // 在光栅化前按最新占用表二次过滤，避免被更新的历史单已占用的位置重复渲染
    const activeCandidates: Array<{
      img: PdfDetectedImage;
      patchRole: RepairPatchRole;
      targetPage: PdfAnalyzedPage;
      baseRect: CropRectNormalized;
    }> = [];

    for (const cand of candidates) {
      if (cand.patchRole === 'signSlot') {
        activeCandidates.push({
          img: cand.img,
          patchRole: cand.patchRole,
          targetPage: cand.matchedTargetPage,
          baseRect: cand.baseRect,
        });
        continue;
      }

      if (cand.patchRole === 'signHandwritten') {
        const targetPageForSign = !handwrittenOccupiedPages.has(cand.matchedTargetPage.pageIndex)
          ? cand.matchedTargetPage
          : targetSignPages.find((tp) => !handwrittenOccupiedPages.has(tp.pageIndex)) ?? null;
        if (!targetPageForSign) continue;
        const occupied = occupiedRectsByPage.get(targetPageForSign.pageIndex) ?? [];
        occupiedRectsByPage.set(targetPageForSign.pageIndex, occupied);
        const normalizedRect =
          targetPageForSign.pageIndex === cand.matchedTargetPage.pageIndex
            ? cand.baseRect
            : normalizeRectToTargetPage(cand.img.rect, srcPage, targetPageForSign);
        if (rectArea(normalizedRect) <= 0 || hasSignificantOverlap(normalizedRect, occupied)) {
          continue;
        }
        activeCandidates.push({
          img: cand.img,
          patchRole: 'signHandwritten',
          targetPage: targetPageForSign,
          baseRect: normalizedRect,
        });
        continue;
      }

      const occupied = occupiedRectsByPage.get(cand.matchedTargetPage.pageIndex) ?? [];
      occupiedRectsByPage.set(cand.matchedTargetPage.pageIndex, occupied);
      if (hasSignificantOverlap(cand.baseRect, occupied)) continue;
      activeCandidates.push({
        img: cand.img,
        patchRole: 'other',
        targetPage: cand.matchedTargetPage,
        baseRect: cand.baseRect,
      });
    }

    if (activeCandidates.length === 0) continue;

    let lightResults: ExtractedImageResult[];
    try {
      lightResults = await extractPageRegionsAsPng(
        histBytes,
        srcPage.pageIndex + 1,
        activeCandidates.map((c) => c.img.rect),
        LIGHT_FINGERPRINT_OPTIONS,
      );
    } catch {
      await yieldToMain();
      continue;
    }

    for (let i = 0; i < activeCandidates.length; i += 1) {
      const cand = activeCandidates[i];
      const ext = lightResults[i];
      if (!ext || ext.pngBytes.length === 0) continue;

      const lightMd5 = computeMd5Hex(ext.pngBytes);
      if (seenImageFingerprints.has(lightMd5)) continue;

      if (cand.patchRole === 'signHandwritten') {
        const occupied = occupiedRectsByPage.get(cand.targetPage.pageIndex) ?? [];
        occupiedRectsByPage.set(cand.targetPage.pageIndex, occupied);
        if (
          handwrittenOccupiedPages.has(cand.targetPage.pageIndex) ||
          hasSignificantOverlap(cand.baseRect, occupied)
        ) {
          continue;
        }
        handwrittenOccupiedPages.add(cand.targetPage.pageIndex);
        occupied.push(cand.baseRect);
      } else if (cand.patchRole === 'other') {
        const occupied = occupiedRectsByPage.get(cand.targetPage.pageIndex) ?? [];
        occupiedRectsByPage.set(cand.targetPage.pageIndex, occupied);
        if (hasSignificantOverlap(cand.baseRect, occupied)) continue;
        occupied.push(cand.baseRect);
      }

      seenImageFingerprints.add(lightMd5);
      acceptedCandidates.push({
        histDoc,
        histBytes,
        srcPage,
        img: cand.img,
        patchRole: cand.patchRole,
        targetPage: cand.targetPage,
        baseRect: cand.baseRect,
      });
    }

    await yieldToMain();
  }

  // 5. 阶段三（按需高清提取）：仅对最终需要补入的那几张图片按页批量提取高清透明去背 PNG (scale: 2.0, removeWhiteBg: true)
  const items: RepairItemCandidate[] = [];
  let itemSeq = 0;

  if (acceptedCandidates.length > 0) {
    interface HdPageGroup {
      histBytes: Uint8Array;
      srcPage: PdfAnalyzedPage;
      entries: Array<{ orderIdx: number; cand: AcceptedPatchCandidate }>;
    }
    const hdGroups = new Map<string, HdPageGroup>();
    acceptedCandidates.forEach((cand, orderIdx) => {
      const key = `${cand.histDoc.caseNo}::${cand.srcPage.pageIndex}`;
      const existing = hdGroups.get(key);
      if (existing) {
        existing.entries.push({ orderIdx, cand });
      } else {
        hdGroups.set(key, {
          histBytes: cand.histBytes,
          srcPage: cand.srcPage,
          entries: [{ orderIdx, cand }],
        });
      }
    });

    const hdResults = new Array<ExtractedImageResult | undefined>(acceptedCandidates.length);
    for (const group of hdGroups.values()) {
      try {
        const extractedList = await extractPageRegionsAsPng(
          group.histBytes,
          group.srcPage.pageIndex + 1,
          group.entries.map((e) => e.cand.img.rect),
          HD_PATCH_EXTRACT_OPTIONS,
        );
        group.entries.forEach((entry, idx) => {
          hdResults[entry.orderIdx] = extractedList[idx];
        });
      } catch {
        // 单页高清提取异常时跳过对应条目
      }
      await yieldToMain();
    }

    for (let idx = 0; idx < acceptedCandidates.length; idx += 1) {
      const cand = acceptedCandidates[idx];
      const extracted = hdResults[idx];
      if (!extracted || extracted.pngBytes.length === 0) continue;

      const md5 = computeMd5Hex(extracted.pngBytes);
      itemSeq += 1;

      if (cand.patchRole === 'signSlot') {
        items.push({
          id: `patch-slot-${orderNo}-${itemSeq}-${md5.slice(0, 8)}`,
          label: `P${cand.targetPage.pageIndex + 1} · 爱知签字页 · ${cand.img.label?.trim() || '证件图片'}`,
          description: `补自历史单 ${cand.histDoc.caseNo} 第 ${cand.srcPage.pageIndex + 1} 页（签字页图片区）`,
          fixable: true,
          checked: true,
          patchRole: 'signSlot',
          sourceCaseNo: cand.histDoc.caseNo,
          sourceOpTime: cand.histDoc.opTime,
          sourceWork: cand.histDoc.work,
          sourcePage: cand.srcPage.pageIndex + 1,
          sourcePageKind: cand.srcPage.kind,
          sourceRect: cand.img.rect,
          baseTargetPageIndex: cand.targetPage.pageIndex,
          baseTargetRect: cand.baseRect,
          targetPageIndex: cand.targetPage.pageIndex,
          targetRect: cand.baseRect,
          pngBytes: extracted.pngBytes,
          dataUrl: extracted.dataUrl,
          md5,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
          byteSize: extracted.pngBytes.length,
        });
      } else if (cand.patchRole === 'signHandwritten') {
        items.push({
          id: `patch-sign-${orderNo}-${itemSeq}-${md5.slice(0, 8)}`,
          label: `P${cand.targetPage.pageIndex + 1} · 爱知签字页 · 申请人手写签字`,
          description: `补自历史单 ${cand.histDoc.caseNo} 第 ${cand.srcPage.pageIndex + 1} 页（底部签字区）`,
          fixable: true,
          checked: true,
          patchRole: 'signHandwritten',
          sourceCaseNo: cand.histDoc.caseNo,
          sourceOpTime: cand.histDoc.opTime,
          sourceWork: cand.histDoc.work,
          sourcePage: cand.srcPage.pageIndex + 1,
          sourcePageKind: cand.srcPage.kind,
          sourceRect: cand.img.rect,
          baseTargetPageIndex: cand.targetPage.pageIndex,
          baseTargetRect: cand.baseRect,
          targetPageIndex: cand.targetPage.pageIndex,
          targetRect: cand.baseRect,
          pngBytes: extracted.pngBytes,
          dataUrl: extracted.dataUrl,
          md5,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
          byteSize: extracted.pngBytes.length,
        });
      } else {
        const kindLabel = PDF_PAGE_KIND_META[cand.targetPage.kind].label;
        const imgName = cand.img.label?.trim() || '内嵌影像';
        items.push({
          id: `patch-${orderNo}-${itemSeq}-${md5.slice(0, 8)}`,
          label: `P${cand.targetPage.pageIndex + 1} · ${kindLabel} · ${imgName}`,
          description: `补自历史单 ${cand.histDoc.caseNo} 第 ${cand.srcPage.pageIndex + 1} 页（${PDF_PAGE_KIND_META[cand.srcPage.kind].short}）`,
          fixable: true,
          checked: true,
          patchRole: 'other',
          sourceCaseNo: cand.histDoc.caseNo,
          sourceOpTime: cand.histDoc.opTime,
          sourceWork: cand.histDoc.work,
          sourcePage: cand.srcPage.pageIndex + 1,
          sourcePageKind: cand.srcPage.kind,
          sourceRect: cand.img.rect,
          baseTargetPageIndex: cand.targetPage.pageIndex,
          baseTargetRect: cand.baseRect,
          targetPageIndex: cand.targetPage.pageIndex,
          targetRect: cand.baseRect,
          pngBytes: extracted.pngBytes,
          dataUrl: extracted.dataUrl,
          md5,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
          byteSize: extracted.pngBytes.length,
        });
      }
    }
  }

  const skippedSuffix =
    skippedHistory.length > 0 ? `（另跳过 ${skippedHistory.length} 份损坏/404 历史单）` : '';

  if (items.length > 0) {
    const referencedCaseNos = new Set(items.map((it) => it.sourceCaseNo));
    // 仅保留被补图引用的历史单 bytes，其余历史单释放 bytes 但完整保留元数据
    const retainedHistory = historyDocs.map((doc) =>
      referencedCaseNos.has(doc.caseNo) ? doc : { ...doc, bytes: undefined },
    );

    const synthesized = await synthesizeOrderPdf(target, items);
    // 排布后按最终目标页升序、槽位/位置排序，展示顺序与画布一致
    const sortedItems = [...synthesized.items].sort(
      (a, b) =>
        a.targetPageIndex - b.targetPageIndex ||
        (a.slotIndex ?? 99) - (b.slotIndex ?? 99) ||
        a.targetRect.y - b.targetRect.y ||
        a.targetRect.x - b.targetRect.x,
    );
    const expandedCount = synthesized.expandedPageIndices.length;
    const expandText = expandedCount > 0 ? `，自动扩充 ${expandedCount} 页签字页` : '';

    return {
      orderNo,
      status: 'repaired',
      stageText: expandedCount > 0 ? `已合成(+${expandedCount}页)` : '已合成修复件',
      summary: `已从 ${referencedCaseNos.size} 份历史单去重补入 ${sortedItems.length} 张图片至最新单 ${target.caseNo}${expandText}（${formatByteSize(synthesized.bytes.length)}）${skippedSuffix}`,
      target,
      history: retainedHistory,
      skippedHistory: skippedHistory.length > 0 ? skippedHistory : undefined,
      queriedRange: range,
      items: sortedItems,
      repairedBytes: synthesized.bytes,
      repairedPages: synthesized.pages,
      expandedPageIndices: expandedCount > 0 ? synthesized.expandedPageIndices : undefined,
      optimizeInfo: synthesized.optimizeInfo,
    };
  }

  // 无补入项时释放全部历史单 PDF 字节，仅保留元数据供单据信息查看
  const metaOnlyHistory = historyDocs.map((doc) => ({ ...doc, bytes: undefined }));

  if (target.signCount === 0 && targetNonAcceptanceImageCount === 0) {
    return {
      orderNo,
      status: 'unresolved',
      stageText: historyDocs.length === 0 ? '缺源单' : '无可补图',
      summary:
        historyDocs.length === 0
          ? `最新单据 ${target.caseNo} 非受理页无有效签字/图片，且近六月（${startMonth} ~ ${endMonth}）无更早历史源单${skippedSuffix}`
          : `最新单据 ${target.caseNo} 非受理页无有效签字/图片，已核验 ${historyDocs.length} 份历史单均无可补图片${skippedSuffix}`,
      target,
      history: metaOnlyHistory,
      skippedHistory: skippedHistory.length > 0 ? skippedHistory : undefined,
      queriedRange: range,
      items: [],
    };
  }

  return {
    orderNo,
    status: 'ok',
    stageText: '完整',
    summary:
      historyDocs.length > 0
        ? `最新单据 ${target.caseNo}（${target.pageCount} 页 · ${targetNonAcceptanceImageCount} 张非受理页图片）完整，已核验 ${historyDocs.length} 份历史单无新增缺漏${skippedSuffix}`
        : `最新单据 ${target.caseNo}（${target.pageCount} 页 · ${targetNonAcceptanceImageCount} 张非受理页图片）完整，无需修补${skippedSuffix}`,
    target,
    history: metaOnlyHistory,
    skippedHistory: skippedHistory.length > 0 ? skippedHistory : undefined,
    queriedRange: range,
    items: [],
  };
}
