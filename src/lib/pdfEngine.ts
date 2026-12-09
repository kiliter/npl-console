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
  PdfEditHistoryState,
  PdfEditSnapshot,
  PdfPageInfo,
  PdfPageKind,
  PdfPageOperation,
  PdfTextSpan,
  PlacedOverlay,
  RenderResult,
  SignatureAlignResult,
} from './pdf/types';

export {
  base64ToBytes,
  bytesToBase64,
  bytesToDataUrl,
  computeMd5Hex,
  computeSha256Hex,
  dataUrlToBytes,
  detectImageMime,
  formatFileSize,
} from './pdf/utils';

export {
  cancelCanvasRenderTask,
  clearPdfDocumentCache,
  computePdfBytesFingerprint,
  extractPageRegionsAsPng,
  extractPageRegionsRawAndPreview,
  getCachedPdfDocument,
  isPdfUiBusy,
  loadPdfMeta,
  renderPdfPageThumbnail,
  renderPdfPageToCanvas,
  setPdfScrollBusy,
  waitForPdfUiIdle,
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
  commitEditSnapshot,
  composeEditedPdf,
  composeEditedPdfBase64,
  computeTextSimilarity,
  createEditHistory,
  duplicatePdfPageAfter,
  redoEditHistory,
  undoEditHistory,
} from './pdf/compose';
