import type {
  CertPhotoFileEntry,
  ConnectionSettings,
  JsonRecord,
  PdfOptimizeSummary,
} from '../../types/ipc';
import type { PdfOverlayHighlight } from '../../components/Pdf';
import {
  createAsyncSemaphore,
  mapWithConcurrency,
  yieldToMain,
} from '../../lib/async';
import {
  compareCaseNoDesc,
  downloadObsFileBytes,
  extractErrorMessage,
  formatByteSize,
  optimizePdfBytesSafely,
  queryWorkExtraPictures,
  queryWorkLinked,
  queryWorks,
  readCertPhotoFileBytes,
  resolvePicObsTarget,
  resolveWorkObsBucket,
} from '../../lib/ipc';
import {
  SIGN_PAGE_SLOTS,
  SIGN_PAGE_SLOT_NAMES,
  analyzePdfForCertPhoto,
  composeEditedPdf,
  extractPageRegionsRawAndPreview,
  fitImageIntoSlot,
  isSignatureSlotImage,
  waitForPdfUiIdle,
  type CropRectNormalized,
  type ErasedRegion,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
  type PlacedOverlay,
} from '../../lib/pdfEngine';
import { rectArea, rectIntersectArea } from '../../lib/pdf/types';
import {
  auditIdCardRgba,
  auditStatusMeta,
  decodeAndAuditImageBytes,
  dotVectors,
  normalizeJpegOrientationBytes,
  type IdCardAuditResult,
  type IdCardAuditStatus,
} from './idCardDefectAuditor';

export { yieldToMain };

/** 批量长队列超过该阈值（> 80 单）时，对正常跳过（status === 'ok'）且非当前选中的订单自动卸载内存大字节 */
export const CERT_QUEUE_OFFLOAD_THRESHOLD = 80;

/** 限制高并发网络流水线中主线程 RGBA 连通域像素稽核的并发上限，确保前台交互 60fps */
const PIXEL_AUDIT_SEMAPHORE = createAsyncSemaphore(3);

export interface CertMonthQuerySpec {
  startMonth: string; // YYYY-MM
  endMonth: string; // YYYY-MM
  rangeMode: boolean;
}

export function formatCertQueryRangeLabel(spec: CertMonthQuerySpec): string {
  return spec.rangeMode && spec.startMonth !== spec.endMonth
    ? `${spec.startMonth} ~ ${spec.endMonth}`
    : spec.startMonth;
}

export type CertOrderStatus =
  | 'pending'
  | 'running'
  | 'repaired'
  | 'ok'
  | 'unresolved'
  | 'notFound'
  | 'failed'
  | 'uploaded';

export interface CertPicCandidate {
  key: string;
  sourceKind: 'picture' | 'extraPicture';
  record: JsonRecord;
  idStr: string;
  picSeq: string;
  title: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  loadError?: string;
  /** 仅被识别为身份证或当前选中的记录保留原图字节，非目标大图在稽核后即刻释放以节省内存 */
  origBytes?: Uint8Array;
  contentType: string;
  byteSize: number;
  audit?: IdCardAuditResult;
  score: number;
}

export interface CertPdfSlotCandidate {
  key: string;
  pageIndex: number; // 0-based
  /** 若落入爱知签字页 4 格标准槽位则为 0..3，否则为 undefined */
  slotIndex?: number;
  label: string;
  detectedImg: PdfDetectedImage;
  /** 擦除旧图使用的精确原生坐标 */
  eraseRect: CropRectNormalized;
  /** 放置新图使用的外框容器（若独占标准槽位则取标准槽位，否则取旧图原框） */
  containerRect: CropRectNormalized;
  /** 保留轻量级槽位裁剪预览字节（JPEG）供三图对比弹窗使用，内存体积较 PNG 降低 90% */
  cropPngBytes?: Uint8Array;
  cropMimeType?: string;
  audit?: IdCardAuditResult;
  crossSimWithPic: number;
  score: number;
}

export interface CertTargetDoc {
  work: JsonRecord;
  caseNo: string;
  opMonth: string;
  opTime: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  totalMatchedWorks: number;
  pdfBytes?: Uint8Array;
  fileSize: number;
  pageCount: number;
  pages: PdfAnalyzedPage[];
  picSeqs: string[];
}

export interface CertBatchOrderItem {
  orderNo: string;
  fileName: string;
  localFileSize: number;
  status: CertOrderStatus;
  stageText: string;
  summary: string;
  queriedRange?: { startMonth: string; endMonth: string; label: string };
  /** 本地新身份证 JPG 字节（单份 Uint8Array 存储，严禁在 state 冗余持有 Base64/DataURL 副本） */
  localJpgBytes?: Uint8Array;
  localPixelWidth?: number;
  localPixelHeight?: number;
  localAudit?: IdCardAuditResult;
  target?: CertTargetDoc;
  picCandidates: CertPicCandidate[];
  pdfSlotCandidates: CertPdfSlotCandidate[];
  selectedPicKey: string | null;
  selectedPdfSlotKey: string | null;
  /** 线上两处（WO_PIC_INFO 与 PDF 签字页）综合最严重的稽核结论 */
  onlinePrimaryAuditStatus?: IdCardAuditStatus;
  hasOnlineDefect?: boolean;
  /** 允许在单侧缺失另一侧的情况下强制单侧覆盖（当 WO_PIC_INFO 无图且 PDF 命中时自动放行） */
  allowPartialReplace?: boolean;
  /** 是否为「WO_PIC_INFO 无身份证、仅单侧替换单据 PDF」模式（用于在队列/预览/上传弹窗显著打标） */
  isPdfOnlyReplace?: boolean;
  repairedPdfBytes?: Uint8Array;
  repairedPages?: PdfAnalyzedPage[];
  /** 传给通用单栏 PDF 画布 BatchComparePane 的高亮热区项 */
  overlayHighlightItems?: PdfOverlayHighlight[];
  /** 标记在 > 80 单长队列下该正常跳过单的内存字节是否已卸载（点选或关闭仅修异常时按需重读恢复） */
  bytesOffloaded?: boolean;
  optimizeInfo?: PdfOptimizeSummary;
  error?: string;
  uploadedAt?: string;
}

const PIC_DOWNLOAD_CONCURRENCY = 2;
const MIN_SIGN_SLOT_IMAGE_AREA_PT2 = 80;
const HEADER_BAND_BOTTOM = 0.045;
const PDF_SLOT_AUDIT_EXTRACT_OPTIONS = { scale: 2.0, jpegQuality: 0.85 } as const;

function isValidSignSlotImage(img: PdfDetectedImage, page: PdfAnalyzedPage): boolean {
  const area = rectArea(img.rect);
  if (area <= 0) return false;
  const pageAreaPt = Math.max(1, page.widthPt) * Math.max(1, page.heightPt);
  if (area * pageAreaPt < MIN_SIGN_SLOT_IMAGE_AREA_PT2) return false;
  if (img.rect.y + img.rect.height < HEADER_BAND_BOTTOM) return false;
  return true;
}

export function certStatusMeta(status: CertOrderStatus): { label: string; color: string } {
  switch (status) {
    case 'pending':
      return { label: '待识别', color: 'default' };
    case 'running':
      return { label: '识别中…', color: 'processing' };
    case 'repaired':
      return { label: '可覆盖', color: 'error' };
    case 'ok':
      return { label: '正常跳过', color: 'success' };
    case 'unresolved':
      return { label: '待核对', color: 'warning' };
    case 'notFound':
      return { label: '未查到单据', color: 'warning' };
    case 'uploaded':
      return { label: '已覆盖', color: 'success' };
    case 'failed':
      return { label: '异常', color: 'error' };
  }
}

/** 匹配签字页图片所属的标准 4 格槽位，并判断是否独占该槽位 */
function matchStandardSignSlot(
  img: PdfDetectedImage,
  pageSlotImages: readonly PdfDetectedImage[],
): { slotIndex?: number; containerRect: CropRectNormalized } {
  const cx = img.rect.x + img.rect.width * 0.5;
  const cy = img.rect.y + img.rect.height * 0.5;
  let matchedIdx = -1;
  let bestOverlap = 0;

  for (let i = 0; i < SIGN_PAGE_SLOTS.length; i += 1) {
    const slot = SIGN_PAGE_SLOTS[i];
    const inCenter =
      cx >= slot.x &&
      cx <= slot.x + slot.width &&
      cy >= slot.y &&
      cy <= slot.y + slot.height;
    const inter = rectIntersectArea(img.rect, slot);
    const ratio = inter / Math.max(1e-6, Math.min(rectArea(img.rect), rectArea(slot)));
    if (inCenter || ratio >= 0.35) {
      if (ratio > bestOverlap) {
        bestOverlap = ratio;
        matchedIdx = i;
      }
    }
  }

  if (matchedIdx < 0) {
    return { slotIndex: undefined, containerRect: img.rect };
  }

  const slot = SIGN_PAGE_SLOTS[matchedIdx];
  // 检查同一标准槽位内是否还有其他未擦除图片，若有则限制在旧图原框内缩放，避免遮挡邻图
  const hasSiblingInSameSlot = pageSlotImages.some((other) => {
    if (other.id === img.id) return false;
    const inter = rectIntersectArea(other.rect, slot);
    return inter / Math.max(1e-6, rectArea(other.rect)) > 0.2;
  });

  return {
    slotIndex: matchedIdx,
    containerRect: hasSiblingInSameSlot ? img.rect : slot,
  };
}

const AUDIT_SEVERITY_RANK: Record<IdCardAuditStatus, number> = {
  CONFIRMED_TOFU: 6,
  CONFIRMED_BATCH_QMARK: 5,
  CONFIRMED_GARBLED: 4,
  CONFIRMED_SINGLE_QMARK: 3,
  SUSPECT_DEFECT: 2,
  NORMAL: 1,
  NOT_IDCARD: 0,
};

function pickPrimaryOnlineAuditStatus(
  picAudit?: IdCardAuditResult,
  pdfAudit?: IdCardAuditResult,
): IdCardAuditStatus {
  const s1 = picAudit?.status ?? 'NOT_IDCARD';
  const s2 = pdfAudit?.status ?? 'NOT_IDCARD';
  return AUDIT_SEVERITY_RANK[s1] >= AUDIT_SEVERITY_RANK[s2] ? s1 : s2;
}

/**
 * 基于选定的 WO_PIC_INFO 目标记录、签字页目标槽位以及 onlyAbnormal 开关，
 * 动态评估订单状态并在需要覆盖时合成 + 5 级压缩修复后 PDF。
 */
export async function evaluateAndSynthesizeCertOrder(
  baseOrder: CertBatchOrderItem,
  options: {
    onlyAbnormal: boolean;
    selectedPicKey: string | null;
    selectedPdfSlotKey: string | null;
    allowPartialReplace?: boolean;
  },
): Promise<CertBatchOrderItem> {
  const target = baseOrder.target;
  const localJpgBytes = baseOrder.localJpgBytes;
  if (!target?.pdfBytes || !localJpgBytes) {
    return baseOrder;
  }

  const selectedPic =
    baseOrder.picCandidates.find((p) => p.key === options.selectedPicKey) ?? null;
  const selectedSlot =
    baseOrder.pdfSlotCandidates.find((s) => s.key === options.selectedPdfSlotKey) ?? null;
  const allowPartial = Boolean(options.allowPartialReplace);

  const primaryStatus = pickPrimaryOnlineAuditStatus(selectedPic?.audit, selectedSlot?.audit);
  const hasOnlineDefect = Boolean(
    selectedPic?.audit?.isAbnormal || selectedSlot?.audit?.isAbnormal,
  );

  // 1. 两侧均未选中目标
  if (!selectedPic && !selectedSlot) {
    return {
      ...baseOrder,
      selectedPicKey: null,
      selectedPdfSlotKey: null,
      allowPartialReplace: allowPartial,
      isPdfOnlyReplace: false,
      onlinePrimaryAuditStatus: 'NOT_IDCARD',
      hasOnlineDefect: false,
      repairedPdfBytes: undefined,
      repairedPages: undefined,
      overlayHighlightItems: undefined,
      optimizeInfo: undefined,
      status: 'unresolved',
      stageText: '未检出身份证',
      summary: `单据 ${target.caseNo} 的签字页与 WO_PIC_INFO（含附加图片）均未检出电子身份证，可在右侧「三图对比与目标改选」手动指定`,
    };
  }

  // 2. 仅 picInfo 命中而 PDF 签字页未命中且未开启单侧强制替换 -> 留待人工核对
  //    （注：当 WO_PIC_INFO 无身份证但 PDF 签字页命中时，按业务规则直接自动走单侧仅改 PDF 并在界面醒目标注）
  const autoPdfOnly = Boolean(selectedSlot && !selectedPic);
  const effectiveAllowPartial = allowPartial || autoPdfOnly;
  if (!selectedSlot && selectedPic && !effectiveAllowPartial) {
    return {
      ...baseOrder,
      selectedPicKey: selectedPic.key,
      selectedPdfSlotKey: null,
      allowPartialReplace: false,
      isPdfOnlyReplace: false,
      onlinePrimaryAuditStatus: primaryStatus,
      hasOnlineDefect,
      repairedPdfBytes: undefined,
      repairedPages: undefined,
      overlayHighlightItems: undefined,
      optimizeInfo: undefined,
      status: 'unresolved',
      stageText: 'PDF未命中',
      summary: `已定位 picInfo (${selectedPic.objectName})，但 PDF 签字页未检出身份证槽位；可在右侧「三图对比与目标改选」手动指定槽位或勾选允许单侧替换`,
    };
  }

  // 3. 开启「仅修复异常身份证」开关且线上无任何方框/问号/乱码异常 -> 自动跳过
  if (options.onlyAbnormal && !hasOnlineDefect) {
    return {
      ...baseOrder,
      selectedPicKey: selectedPic?.key ?? null,
      selectedPdfSlotKey: selectedSlot?.key ?? null,
      allowPartialReplace: effectiveAllowPartial,
      isPdfOnlyReplace: false,
      onlinePrimaryAuditStatus: primaryStatus,
      hasOnlineDefect: false,
      repairedPdfBytes: undefined,
      repairedPages: undefined,
      overlayHighlightItems: undefined,
      optimizeInfo: undefined,
      status: 'ok',
      stageText: '正常跳过',
      summary: `单据 ${target.caseNo} 线上身份证稽核正常（无方框 □ / 问号 ? 异常${autoPdfOnly ? ' · WO_PIC_INFO无身份证' : ''}），已按过滤开关自动跳过`,
    };
  }

  // 4. 需要替换：若选中了签字页槽位则合成修复后 PDF 并执行 5 级压缩；若仅替换 picInfo 则不改 PDF
  const defectDesc = hasOnlineDefect
    ? `${auditStatusMeta(primaryStatus).short}（${selectedPic?.audit?.isAbnormal ? selectedPic.audit.reason : selectedSlot?.audit?.reason ?? ''}）`
    : '按全量模式强制替换';

  if (!selectedSlot) {
    return {
      ...baseOrder,
      selectedPicKey: selectedPic?.key ?? null,
      selectedPdfSlotKey: null,
      allowPartialReplace: effectiveAllowPartial,
      isPdfOnlyReplace: false,
      onlinePrimaryAuditStatus: primaryStatus,
      hasOnlineDefect,
      repairedPdfBytes: undefined,
      repairedPages: undefined,
      overlayHighlightItems: undefined,
      optimizeInfo: undefined,
      status: 'repaired',
      stageText: '仅覆盖图片',
      summary: `已就绪（仅覆盖 OBS picInfo ${selectedPic?.objectName ?? ''} · ${defectDesc}）`,
    };
  }

  const targetPage =
    target.pages.find((p) => p.pageIndex === selectedSlot.pageIndex) ??
    target.pages[Math.max(0, target.pages.length - 1)];
  const pageW = targetPage?.widthPt ?? 595.22;
  const pageH = targetPage?.heightPt ?? 842;
  const newPixelW = baseOrder.localPixelWidth ?? 446;
  const newPixelH = baseOrder.localPixelHeight ?? 567;

  const fittedRect = fitImageIntoSlot(
    selectedSlot.containerRect,
    newPixelW,
    newPixelH,
    pageW,
    pageH,
    0.012,
  );

  const erasedRegions: ErasedRegion[] = [
    {
      id: `erase-cert-${baseOrder.orderNo}`,
      pageIndex: selectedSlot.pageIndex,
      x: selectedSlot.eraseRect.x,
      y: selectedSlot.eraseRect.y,
      width: selectedSlot.eraseRect.width,
      height: selectedSlot.eraseRect.height,
      label: `擦除签字页 P${selectedSlot.pageIndex + 1} 原证件照`,
    },
  ];

  const overlays: PlacedOverlay[] = [
    {
      id: `overlay-cert-${baseOrder.orderNo}`,
      assetId: `local-cert-${baseOrder.orderNo}`,
      label: `替换身份证 (${baseOrder.fileName})`,
      pageIndex: selectedSlot.pageIndex,
      x: fittedRect.x,
      y: fittedRect.y,
      width: fittedRect.width,
      height: fittedRect.height,
      pngBytes: localJpgBytes, // composeEditedPdf 内部自动按魔数识别 image/jpeg 并调用 embedJpg
      dataUrl: '',
    },
  ];

  await waitForPdfUiIdle();
  await yieldToMain();
  const composedBytes = await composeEditedPdf(target.pdfBytes, overlays, [], erasedRegions);
  await yieldToMain();
  const optimized = await optimizePdfBytesSafely(composedBytes, {
    expectedPageCount: target.pageCount,
  });
  await yieldToMain();

  // 直接原地派生修复后页面元数据（替换证件照不改变页数、页尺寸与页面类型，彻底省去第二次全本 PDF 重解析）
  const repairedPages: PdfAnalyzedPage[] = target.pages.map((p) => {
    if (p.pageIndex !== selectedSlot.pageIndex) return p;
    return {
      ...p,
      images: p.images.map((im) =>
        im.id === selectedSlot.detectedImg.id
          ? {
              ...im,
              rect: fittedRect,
              pixelWidth: newPixelW,
              pixelHeight: newPixelH,
            }
          : im,
      ),
    };
  });

  const isPdfOnly = !selectedPic;
  const slotTag =
    selectedSlot.slotIndex !== undefined
      ? SIGN_PAGE_SLOT_NAMES[selectedSlot.slotIndex]
      : '证件位置';
  const badgeText = isPdfOnly
    ? selectedSlot.slotIndex !== undefined
      ? `新身份证·格${selectedSlot.slotIndex + 1} (仅改PDF)`
      : '新身份证 · 仅改PDF'
    : selectedSlot.slotIndex !== undefined
      ? `新身份证 · 格${selectedSlot.slotIndex + 1}`
      : '新身份证 · 已替换';

  const highlightItem: PdfOverlayHighlight = {
    id: `cert-patch-${baseOrder.orderNo}`,
    label: `P${selectedSlot.pageIndex + 1} · 爱知签字页 · ${slotTag}`,
    targetPageIndex: selectedSlot.pageIndex,
    targetRect: fittedRect,
    slotIndex: selectedSlot.slotIndex,
    patchBadgeText: badgeText,
    patchHoverText: isPdfOnly
      ? `【单侧替换·仅改PDF（WO_PIC_INFO无身份证）】已替换为本地 ${baseOrder.fileName} · 点击对比新旧身份证与缺陷框`
      : `已替换为本地 ${baseOrder.fileName}｜同步覆盖 OBS ${selectedPic.objectName} · 点击对比新旧身份证与缺陷框`,
  };

  return {
    ...baseOrder,
    bytesOffloaded: false,
    selectedPicKey: selectedPic?.key ?? null,
    selectedPdfSlotKey: selectedSlot.key,
    allowPartialReplace: effectiveAllowPartial,
    isPdfOnlyReplace: isPdfOnly,
    onlinePrimaryAuditStatus: primaryStatus,
    hasOnlineDefect,
    repairedPdfBytes: optimized.bytes,
    repairedPages,
    overlayHighlightItems: [highlightItem],
    optimizeInfo: optimized.summary,
    status: 'repaired',
    stageText: isPdfOnly
      ? `仅改PDF·${hasOnlineDefect ? auditStatusMeta(primaryStatus).short : '已合成'}`
      : hasOnlineDefect
        ? auditStatusMeta(primaryStatus).short
        : '已合成替换件',
    summary: isPdfOnly
      ? `【单侧仅改PDF · WO_PIC_INFO无图】单据 ${target.caseNo}（P${selectedSlot.pageIndex + 1} ${slotTag}）已合成替换件（${formatByteSize(optimized.bytes.length)} · ${defectDesc}）`
      : `单据 ${target.caseNo}（P${selectedSlot.pageIndex + 1} ${slotTag} + OBS ${selectedPic.objectName}）已合成替换件（${formatByteSize(optimized.bytes.length)} · ${defectDesc}）`,
  };
}

/**
 * 单笔订单全自动识别与合成：
 * 1) 读取并自检本地 <orderNo>.jpg；
 * 2) 按 sysAccept 跨月查最新一笔 caseNo；
 * 3) 并行拉取最新单 PDF + 按 caseNo 图片信息 + 按 picSeq 附加图片信息；
 * 4) 四级漏斗识别 WO_PIC_INFO 与 PDF 签字页中的身份证并执行 □ / ? 缺陷稽核；
 * 5) 按 onlyAbnormal 开关决定跳过或合成 5 级压缩修复件。
 */
export async function analyzeSingleCertOrder(
  folderPath: string,
  entry: CertPhotoFileEntry,
  monthQuery: CertMonthQuerySpec,
  onlyAbnormal: boolean,
  settings: ConnectionSettings,
): Promise<CertBatchOrderItem> {
  const { orderNo, fileName, sizeBytes } = entry;
  const rangeLabel = formatCertQueryRangeLabel(monthQuery);
  const range = {
    startMonth: monthQuery.startMonth,
    endMonth: monthQuery.rangeMode ? monthQuery.endMonth : monthQuery.startMonth,
    rangeMode: monthQuery.rangeMode,
    label: rangeLabel,
  };

  // 1. 并行执行：二进制直通读取本地 <订单号>.jpg 硬件解码稽核 + 按 sysAccept 查询所选月份范围工单（不污染手动查询历史）
  const [decodedLocal, workRes] = await Promise.all([
    readCertPhotoFileBytes(folderPath, fileName).then((rawLocalBytes) =>
      PIXEL_AUDIT_SEMAPHORE.run(() =>
        decodeAndAuditImageBytes(rawLocalBytes, {
          mimeType: 'image/jpeg',
          normalizeJpeg: true,
        }),
      ),
    ),
    queryWorks({
      field: 'sysAccept',
      value: orderNo,
      startMonth: range.startMonth,
      endMonth: range.endMonth,
      rangeMode: range.rangeMode,
      recordHistory: false,
    }),
  ]);
  const localJpgBytes = decodedLocal.normalizedJpegBytes;
  const localRefEmblemVec = decodedLocal.audit.emblemTemplateVec;
  await yieldToMain();

  if (!workRes.works.length) {
    return {
      orderNo,
      fileName,
      localFileSize: sizeBytes,
      status: 'notFound',
      stageText: '未查到单据',
      summary: `${range.label} 未查到订单号 ${orderNo} 的关联工单`,
      queriedRange: {
        startMonth: range.startMonth,
        endMonth: range.endMonth,
        label: range.label,
      },
      localAudit: decodedLocal.audit,
      picCandidates: [],
      pdfSlotCandidates: [],
      selectedPicKey: null,
      selectedPdfSlotKey: null,
    };
  }

  const uniqueWorks = new Map<string, JsonRecord>();
  for (const w of workRes.works) {
    const cn = String(w.caseNo ?? '').trim();
    if (cn && !uniqueWorks.has(cn)) {
      uniqueWorks.set(cn, w);
    }
  }
  const sortedWorks = Array.from(uniqueWorks.entries())
    .sort(([a], [b]) => compareCaseNoDesc(a, b))
    .map(([, w]) => w);

  if (sortedWorks.length === 0) {
    return {
      orderNo,
      fileName,
      localFileSize: sizeBytes,
      status: 'notFound',
      stageText: '缺 caseNo',
      summary: '查询到的工单记录缺少有效 caseNo',
      queriedRange: {
        startMonth: range.startMonth,
        endMonth: range.endMonth,
        label: range.label,
      },
      localAudit: decodedLocal.audit,
      picCandidates: [],
      pdfSlotCandidates: [],
      selectedPicKey: null,
      selectedPdfSlotKey: null,
    };
  }

  const latestWork = sortedWorks[0];
  const caseNo = String(latestWork.caseNo ?? '').trim();
  const opMonth = String(latestWork.opMonth ?? '').trim();
  const opTime = String(latestWork.opTime ?? latestWork.createTime ?? '').trim();
  const ext8 = String(latestWork.ext8 ?? '0').trim() || '0';
  const pdfBucket = resolveWorkObsBucket(latestWork, settings);
  const pdfObject = `${caseNo}.pdf`;

  // 3. 三路同时并行：下载单据 PDF + 查询 caseNo 图片信息 & picSeq 附加图片信息（无需等大体积 PDF 下载完才查附加图片）
  const picsTask = (async () => {
    const casePicRows = await queryWorkLinked('picture', caseNo, opMonth || undefined).catch(
      () => [] as JsonRecord[],
    );
    const extraPicRes = await queryWorkExtraPictures(latestWork, casePicRows).catch(() => ({
      records: [] as JsonRecord[],
      picSeqs: [] as string[],
      casePictures: casePicRows,
    }));
    return { casePicRows, extraPicRes };
  })();

  const [pdfObs, { casePicRows, extraPicRes }] = await Promise.all([
    downloadObsFileBytes({
      bucketName: pdfBucket,
      objectName: pdfObject,
      ext8,
      expectedKind: 'pdf',
    }),
    picsTask,
  ]);

  const pdfBytes = pdfObs.bytes;
  await yieldToMain();
  const analyzedPdf = await analyzePdfForCertPhoto(pdfBytes);
  await yieldToMain();

  // 4. 组装合并后的 WO_PIC_INFO 候选（标注来源为 图片信息 或 附加图片）并有界 2 路并发拉取稽核
  const rawPicEntries: Array<{ sourceKind: 'picture' | 'extraPicture'; rec: JsonRecord }> = [
    ...casePicRows.map((rec) => ({ sourceKind: 'picture' as const, rec })),
    ...extraPicRes.records.map((rec) => ({ sourceKind: 'extraPicture' as const, rec })),
  ];

  const picCandidates = await mapWithConcurrency(
    rawPicEntries,
    PIC_DOWNLOAD_CONCURRENCY,
    async ({ sourceKind, rec }, idx): Promise<CertPicCandidate> => {
      const idStr = rec.id !== undefined && rec.id !== null ? String(rec.id).trim() : '';
      const picSeq = String(rec.picSeq ?? '').trim();
      const baseTitle = String(
        rec.picTypeName ?? rec.picType ?? `${sourceKind === 'extraPicture' ? '附加图片' : '图片'} #${idx + 1}`,
      );
      const key = `${sourceKind}-${idx}-${idStr || String(rec.picPath ?? idx)}`;

      let bucketName = '';
      let objectName = '';
      let targetExt8 = ext8;
      try {
        const resolved = resolvePicObsTarget(rec, latestWork, settings);
        bucketName = resolved.bucketName;
        objectName = resolved.objectName;
        targetExt8 = resolved.ext8;
      } catch (err) {
        return {
          key,
          sourceKind,
          record: rec,
          idStr,
          picSeq,
          title: baseTitle,
          bucketName: '',
          objectName: String(rec.picPath ?? ''),
          ext8: targetExt8,
          loadError: extractErrorMessage(err),
          contentType: 'image/jpeg',
          byteSize: 0,
          score: -1,
        };
      }

      try {
        const dl = await downloadObsFileBytes({
          bucketName,
          objectName,
          ext8: targetExt8,
          expectedKind: 'image',
        });
        const imgBytes = dl.bytes;
        await yieldToMain();
        const audited = await PIXEL_AUDIT_SEMAPHORE.run(() =>
          decodeAndAuditImageBytes(imgBytes, {
            mimeType: dl.contentType || undefined,
            referenceEmblemVec: localRefEmblemVec,
            normalizeJpeg: false,
          }),
        );
        const audit = audited.audit;
        const sourceBonus = sourceKind === 'picture' ? 0.03 : 0;
        const abnormalBonus = audit.isAbnormal ? 0.08 : 0;
        const score = audit.isIdCard
          ? 1.0 + audit.idCardConfidence + sourceBonus + abnormalBonus
          : audit.templateZncc >= 0.62
            ? 0.5 + audit.templateZncc * 0.4 + sourceBonus
            : -1;

        return {
          key,
          sourceKind,
          record: rec,
          idStr,
          picSeq,
          title: baseTitle,
          bucketName,
          objectName,
          ext8: targetExt8,
          // 仅身份证或近似高分项保留原图字节，无关大体积现场照立即释放
          origBytes: score > 0 ? imgBytes : undefined,
          contentType: dl.contentType || 'image/jpeg',
          byteSize: dl.size || imgBytes.length,
          audit,
          score,
        };
      } catch (err) {
        return {
          key,
          sourceKind,
          record: rec,
          idStr,
          picSeq,
          title: baseTitle,
          bucketName,
          objectName,
          ext8: targetExt8,
          loadError: extractErrorMessage(err),
          contentType: 'image/jpeg',
          byteSize: 0,
          score: -1,
        };
      }
    },
  );

  let bestPic: CertPicCandidate | null = null;
  for (const cand of picCandidates) {
    if (cand.score > 0 && (!bestPic || cand.score > bestPic.score)) {
      bestPic = cand;
    }
  }

  // 5. 在 PDF 签字页（kind === 'signature'）中一页一次光栅化提取中间 4 格候选图并执行稽核 + 跨端互证
  const signPages = analyzedPdf.pages.filter((p) => p.kind === 'signature');
  const pdfSlotCandidates: CertPdfSlotCandidate[] = [];

  for (const page of signPages) {
    const slotImgs = page.images.filter(
      (img) => isValidSignSlotImage(img, page) && isSignatureSlotImage(img.rect),
    );
    if (slotImgs.length === 0) continue;

    let extractedSlices = [] as Awaited<ReturnType<typeof extractPageRegionsRawAndPreview>>;
    try {
      extractedSlices = await extractPageRegionsRawAndPreview(
        pdfBytes,
        page.pageIndex + 1,
        slotImgs.map((im) => im.rect),
        PDF_SLOT_AUDIT_EXTRACT_OPTIONS,
      );
    } catch {
      await yieldToMain();
      continue;
    }

    for (let i = 0; i < slotImgs.length; i += 1) {
      const img = slotImgs[i];
      const slice = extractedSlices[i];
      const { slotIndex, containerRect } = matchStandardSignSlot(img, slotImgs);
      const slotName =
        slotIndex !== undefined ? SIGN_PAGE_SLOT_NAMES[slotIndex] : img.label || `图片 #${i + 1}`;
      const key = `pdf-p${page.pageIndex}-img-${img.id}`;

      if (!slice || slice.rgba.length === 0) continue;

      try {
        // 直接基于已光栅化的 RGBA 内存像素稽核（受 PIXEL_AUDIT_SEMAPHORE 有界并发保护），省去 PNG 编码与二次 Image 解码往返
        const audit = await PIXEL_AUDIT_SEMAPHORE.run(() =>
          auditIdCardRgba(slice.rgba, slice.width, slice.height, {
            referenceEmblemVec: localRefEmblemVec,
          }),
        );
        const crossSim =
          bestPic?.audit?.globalFingerVec && audit.globalFingerVec
            ? Math.max(0, dotVectors(bestPic.audit.globalFingerVec, audit.globalFingerVec))
            : 0;

        const isMatched =
          audit.isIdCard || crossSim >= 0.68 || audit.templateZncc >= 0.65;
        const score = isMatched
          ? (audit.isIdCard ? 1.0 + audit.idCardConfidence : 0.45 + audit.templateZncc * 0.4) +
            crossSim * 0.55 +
            (audit.isAbnormal ? 0.08 : 0)
          : -1;

        pdfSlotCandidates.push({
          key,
          pageIndex: page.pageIndex,
          slotIndex,
          label: `P${page.pageIndex + 1} · ${slotName}`,
          detectedImg: img,
          eraseRect: img.rect,
          containerRect,
          cropPngBytes: slice.previewJpegBytes,
          cropMimeType: 'image/jpeg',
          audit,
          crossSimWithPic: crossSim,
          score,
        });
      } catch {
        // 单个异常子图稽核失败时忽略
      }
    }
    await yieldToMain();
  }

  let bestSlot: CertPdfSlotCandidate | null = null;
  for (const slot of pdfSlotCandidates) {
    if (slot.score > 0 && (!bestSlot || slot.score > bestSlot.score)) {
      bestSlot = slot;
    }
  }

  const baseOrder: CertBatchOrderItem = {
    orderNo,
    fileName,
    localFileSize: sizeBytes,
    status: 'running',
    stageText: '合成中…',
    summary: '',
    queriedRange: {
      startMonth: range.startMonth,
      endMonth: range.endMonth,
      label: range.label,
    },
    localJpgBytes,
    localPixelWidth: decodedLocal.pixelWidth,
    localPixelHeight: decodedLocal.pixelHeight,
    localAudit: decodedLocal.audit,
    target: {
      work: latestWork,
      caseNo,
      opMonth,
      opTime,
      bucketName: pdfBucket,
      objectName: pdfObject,
      ext8,
      totalMatchedWorks: sortedWorks.length,
      pdfBytes,
      fileSize: pdfBytes.length,
      pageCount: analyzedPdf.pageCount,
      pages: analyzedPdf.pages,
      picSeqs: extraPicRes.picSeqs,
    },
    picCandidates,
    pdfSlotCandidates,
    selectedPicKey: bestPic?.key ?? null,
    selectedPdfSlotKey: bestSlot?.key ?? null,
  };

  return await evaluateAndSynthesizeCertOrder(baseOrder, {
    onlyAbnormal,
    selectedPicKey: bestPic?.key ?? null,
    selectedPdfSlotKey: bestSlot?.key ?? null,
    allowPartialReplace: false,
  });
}

/**
 * 若用户在核对面板手动改选了一条之前被判定为非身份证（已释放 origBytes）的 WO_PIC_INFO 记录，
 * 按需从 OBS 补拉该条记录的原始图片字节以确保备份与对比可用。
 */
export async function ensurePicCandidateBytesLoaded(
  cand: CertPicCandidate,
): Promise<CertPicCandidate> {
  if (cand.origBytes && cand.origBytes.length > 0) return cand;
  if (!cand.bucketName || !cand.objectName) return cand;
  const dl = await downloadObsFileBytes({
    bucketName: cand.bucketName,
    objectName: cand.objectName,
    ext8: cand.ext8,
    expectedKind: 'image',
  });
  return {
    ...cand,
    origBytes: dl.bytes,
    contentType: dl.contentType || cand.contentType,
    byteSize: dl.size || cand.byteSize,
    loadError: undefined,
  };
}

/**
 * 批量长队列（> 80 单）内存回收：对正常跳过（status === 'ok'）的订单释放 PDF、本地 JPG 与缩略图等大字节缓冲区，
 * 保留全部稽核结论与候选元数据。
 */
export function offloadNormalCertOrderBytes(order: CertBatchOrderItem): CertBatchOrderItem {
  if (order.status !== 'ok' || order.bytesOffloaded) return order;
  return {
    ...order,
    bytesOffloaded: true,
    localJpgBytes: undefined,
    repairedPdfBytes: undefined,
    target: order.target ? { ...order.target, pdfBytes: undefined } : undefined,
    picCandidates: order.picCandidates.map((p) =>
      p.origBytes ? { ...p, origBytes: undefined } : p,
    ),
    pdfSlotCandidates: order.pdfSlotCandidates.map((s) =>
      s.cropPngBytes ? { ...s, cropPngBytes: undefined } : s,
    ),
  };
}

/**
 * 当用户点选已卸载内存的正常跳过单、打开其三图对比弹窗或关闭「仅修复异常身份证」触发全量重算时，
 * 按需重读本地 JPG、远端单据 PDF 与选中槽位预览字节，无缝恢复预览与合成能力。
 */
export async function reloadOffloadedCertOrderBytes(
  folderPath: string,
  order: CertBatchOrderItem,
): Promise<CertBatchOrderItem> {
  if (
    !order.bytesOffloaded &&
    order.localJpgBytes &&
    (!order.target || order.target.pdfBytes)
  ) {
    return order;
  }

  const [reloadedLocal, reloadedPdfBytes] = await Promise.all([
    !order.localJpgBytes && folderPath && order.fileName
      ? readCertPhotoFileBytes(folderPath, order.fileName).then((rawBytes) =>
          order.localAudit
            ? normalizeJpegOrientationBytes(rawBytes)
            : PIXEL_AUDIT_SEMAPHORE.run(() =>
                decodeAndAuditImageBytes(rawBytes, {
                  mimeType: 'image/jpeg',
                  normalizeJpeg: true,
                }),
              ),
        )
      : Promise.resolve(null),
    order.target && !order.target.pdfBytes
      ? downloadObsFileBytes({
          bucketName: order.target.bucketName,
          objectName: order.target.objectName,
          ext8: order.target.ext8,
          expectedKind: 'pdf',
        }).then((res) => res.bytes)
      : Promise.resolve(order.target?.pdfBytes),
  ]);

  let nextPicCandidates = order.picCandidates;
  if (order.selectedPicKey) {
    const picIdx = nextPicCandidates.findIndex((p) => p.key === order.selectedPicKey);
    if (picIdx >= 0 && !nextPicCandidates[picIdx].origBytes) {
      const loadedPic = await ensurePicCandidateBytesLoaded(nextPicCandidates[picIdx]).catch(
        () => nextPicCandidates[picIdx],
      );
      nextPicCandidates = [...nextPicCandidates];
      nextPicCandidates[picIdx] = loadedPic;
    }
  }

  let nextPdfSlotCandidates = order.pdfSlotCandidates;
  if (reloadedPdfBytes && nextPdfSlotCandidates.some((s) => !s.cropPngBytes)) {
    const byPage = new Map<number, number[]>();
    nextPdfSlotCandidates.forEach((slot, idx) => {
      if (slot.cropPngBytes) return;
      const list = byPage.get(slot.pageIndex) ?? [];
      list.push(idx);
      byPage.set(slot.pageIndex, list);
    });
    if (byPage.size > 0) {
      const clonedSlots = [...nextPdfSlotCandidates];
      for (const [pageIndex, slotIndices] of byPage.entries()) {
        try {
          await waitForPdfUiIdle();
          const slices = await extractPageRegionsRawAndPreview(
            reloadedPdfBytes,
            pageIndex + 1,
            slotIndices.map((idx) => clonedSlots[idx].eraseRect),
            PDF_SLOT_AUDIT_EXTRACT_OPTIONS,
          );
          slotIndices.forEach((slotIdx, sliceIdx) => {
            const previewBytes = slices[sliceIdx]?.previewJpegBytes;
            if (previewBytes && previewBytes.length > 0) {
              clonedSlots[slotIdx] = {
                ...clonedSlots[slotIdx],
                cropPngBytes: previewBytes,
                cropMimeType: 'image/jpeg',
              };
            }
          });
        } catch {
          // 缩略预览恢复失败不阻断单据主预览
        }
        await yieldToMain();
      }
      nextPdfSlotCandidates = clonedSlots;
    }
  }

  return {
    ...order,
    bytesOffloaded: false,
    localJpgBytes: reloadedLocal?.normalizedJpegBytes ?? order.localJpgBytes,
    localPixelWidth: reloadedLocal?.pixelWidth ?? order.localPixelWidth,
    localPixelHeight: reloadedLocal?.pixelHeight ?? order.localPixelHeight,
    target: order.target
      ? {
          ...order.target,
          pdfBytes: reloadedPdfBytes ?? order.target.pdfBytes,
        }
      : undefined,
    picCandidates: nextPicCandidates,
    pdfSlotCandidates: nextPdfSlotCandidates,
  };
}
