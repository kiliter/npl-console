/**
 * PDF 核心引擎统一导出入口（Barrel）
 * 100% 向下兼容原单文件 pdfEngine.ts 全部导出符号，并新增左右签字页自动补齐对齐能力。
 */

export type {
  AutoFillSuggestion,
  CropRectNormalized,
  ErasedRegion,
  ExtractedImageResult,
  PdfAnalyzedPage,
  PdfDetectedImage,
  PdfDocumentMeta,
  PdfPageInfo,
  PdfPageKind,
  PdfPageOperation,
  PdfTextSpan,
  PlacedOverlay,
  RenderResult,
  SignatureAlignResult,
} from './pdf/types';

export {
  SIGN_PAGE_SLOTS,
  SIGN_PAGE_SLOT_NAMES,
  SIGN_SLOT_ERASE_REGION,
  fitImageIntoSlot,
  isSignatureSlotImage,
  mapSameSpotRect,
} from './pdf/types';

export {
  base64ToBytes,
  bytesToBase64,
  bytesToDataUrl,
  canvasToPngBytesAsync,
  computeMd5Hex,
  computeSha256Hex,
  dataUrlToBytes,
  detectImageMime,
  formatFileSize,
} from './pdf/utils';

export {
  cancelCanvasRenderTask,
  canUseMacOffscreenGpu,
  clearPdfDocumentCache,
  computePdfBytesFingerprint,
  extractPageRegionsAsPng,
  extractPageRegionsRawAndPreview,
  isPdfUiBusy,
  loadPdfMeta,
  MAC_PRIORITY_ACTIVE_HIGH,
  MAC_PRIORITY_RESIDENT_LOW,
  MAC_PRIORITY_RESIDENT_UPGRADE,
  readPdfPageCountFast,
  renderPdfPageThumbnail,
  renderPdfPageToCanvas,
  requestMacOffscreenRender,
  setPdfScrollBusy,
  waitForPdfUiIdle,
  type MacOffscreenBitmapResult,
  type MacOffscreenRenderHandle,
  type MacOffscreenRenderRequest,
  type MacRenderPriority,
  type RawRegionAuditSlice,
} from './pdf/cache';

export {
  ACCEPTANCE_TITLE_THRESHOLD,
  PAGE_TITLE_BAND,
  PDF_PAGE_KIND_META,
  analyzePdfDocument,
  analyzePdfForCertPhoto,
  classifyPageKind,
  classifyPageKindFromText,
  matchesAcceptanceTitle,
} from './pdf/pageKind';

export {
  REPAIR_TEMPLATES,
  SIGN_SLOT_LABELS,
  assignImageLabels,
  detectPageImages,
  detectPdfImages,
  extractRegionAsPng,
  processImageBytesToPng,
} from './pdf/imageDetect';

export {
  alignSignaturePages,
  buildAutoSignFillPlan,
  composeEditedPdf,
  composeEditedPdfBase64,
  computeTextSimilarity,
  duplicatePdfPageAfter,
} from './pdf/compose';
