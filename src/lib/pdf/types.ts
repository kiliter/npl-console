/* ===================== PDF 引擎共享类型与 2D 几何辅助 ===================== */

export interface PdfPageInfo {
  pageNumber: number; // 1-based
  width: number;
  height: number;
  rotation: number;
}

export interface PdfDocumentMeta {
  pageCount: number;
  pages: PdfPageInfo[];
}

export interface CropRectNormalized {
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
}

export interface ExtractedImageResult {
  pngBytes: Uint8Array;
  dataUrl: string;
  width: number;
  height: number;
}

export interface RenderResult {
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
}

export type PdfPageKind = 'acceptance' | 'signature' | 'riskTranscript' | 'cityAgreement';

export interface PdfTextSpan {
  text: string;
  rect: CropRectNormalized;
}

export interface PdfDetectedImage {
  id: string;
  pageIndex: number;
  objectIndex: number;
  rect: CropRectNormalized;
  pixelWidth: number;
  pixelHeight: number;
  label: string;
}

export interface PdfAnalyzedPage {
  pageIndex: number; // 0-based
  widthPt: number;
  heightPt: number;
  kind: PdfPageKind;
  fullText: string;
  images: PdfDetectedImage[];
}

export interface PlacedOverlay {
  id: string;
  assetId: string;
  label: string;
  /** 0-based 目标页索引 */
  pageIndex: number;
  /** 归一化 0..1，相对目标页左上角 */
  x: number;
  y: number;
  width: number;
  height: number;
  pngBytes: Uint8Array;
  dataUrl: string;
}

/** 目标 PDF 上待擦除（纯白遮罩删除）的区域，坐标相对目标页左上角归一化 [0, 1]。 */
export interface ErasedRegion {
  id: string;
  /** 0-based 目标页索引 */
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
  sourceImageId?: string;
}

export type PdfPageOperation =
  | { type: 'rotate'; pageIndex: number; deltaDegrees: 90 | -90 | 180 }
  | { type: 'duplicate'; pageIndex: number }
  | { type: 'delete'; pageIndex: number };

export interface PdfEditSnapshot {
  overlays: PlacedOverlay[];
  pageOps: PdfPageOperation[];
  erasedRegions?: ErasedRegion[];
}

export interface PdfEditHistoryState {
  past: PdfEditSnapshot[];
  present: PdfEditSnapshot;
  future: PdfEditSnapshot[];
}

export interface AutoFillSuggestion {
  id: string;
  label: string;
  targetPageIndex: number;
  targetKind: PdfPageKind;
  sourcePageIndex: number;
  sourceRect: CropRectNormalized;
  targetRect: CropRectNormalized;
}

/** 左右单据签字页自动补齐对齐结果（1:1 移植 edit_session.dart SignatureAlignResult）。 */
export interface SignatureAlignResult {
  oldCount: number;
  newCount: number;
  /** true 表示旧单据签字页少，已在旧单据末页签字页后补齐；false 表示新单据少，已在新单据末页签字页后补齐 */
  paddedOld: boolean;
  /** 被复制的末页签字页（0-based） */
  sourcePageIndex: number;
  /** 插入起始页下标（0-based） */
  insertAtIndex: number;
  /** 补充的页数 */
  addedPages: number;
  /** 人类可读的结果摘要 */
  summary: string;
}

/* ===================== 2D 仿射矩阵与归一化矩形工具 ===================== */

export type Matrix6 = [number, number, number, number, number, number];

export const IDENTITY_MATRIX: Matrix6 = [1, 0, 0, 1, 0, 0];

export function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function applyMatrixPoint(m: Matrix6, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

export function isMatrix6(val: unknown): val is Matrix6 {
  return (
    Array.isArray(val) &&
    val.length >= 6 &&
    typeof val[0] === 'number' &&
    typeof val[1] === 'number' &&
    typeof val[2] === 'number' &&
    typeof val[3] === 'number' &&
    typeof val[4] === 'number' &&
    typeof val[5] === 'number'
  );
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function clampRectNormalized(r: CropRectNormalized): CropRectNormalized {
  const x = clamp01(r.x);
  const y = clamp01(r.y);
  const x2 = clamp01(r.x + r.width);
  const y2 = clamp01(r.y + r.height);
  return {
    x,
    y,
    width: Math.max(0, x2 - x),
    height: Math.max(0, y2 - y),
  };
}

export function rectArea(r: CropRectNormalized): number {
  return r.width > 0 && r.height > 0 ? r.width * r.height : 0;
}

export function rectIntersectArea(a: CropRectNormalized, b: CropRectNormalized): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

export function isRectInsideRegion(rect: CropRectNormalized, region: CropRectNormalized): boolean {
  const area = rectArea(rect);
  if (area <= 0) return false;
  const cross = rectIntersectArea(rect, region);
  return cross / area >= 0.5;
}

export function fromLTRBNormalized(
  left: number,
  top: number,
  right: number,
  bottom: number,
  pageW: number,
  pageH: number,
): CropRectNormalized {
  return {
    x: left / pageW,
    y: top / pageH,
    width: (right - left) / pageW,
    height: (bottom - top) / pageH,
  };
}

/** 爱知签字页 / 风险抄录页模板归一化坐标（1:1 移植 repair_rules.dart RepairTemplates）。 */
const SIGN_TEMPLATE_W = 595.22;
const SIGN_TEMPLATE_H = 842.0;
const RISK_TEMPLATE_W = 595.3;
const RISK_TEMPLATE_H = 841.9;

export const REPAIR_TEMPLATES = {
  signSignature: fromLTRBNormalized(161.32, 733.71, 341.47, 838.5, SIGN_TEMPLATE_W, SIGN_TEMPLATE_H),
  signSlots: [
    fromLTRBNormalized(66.76, 143.13, 319.33, 400.1, SIGN_TEMPLATE_W, SIGN_TEMPLATE_H), // 左上
    fromLTRBNormalized(325.02, 142.54, 577.59, 400.3, SIGN_TEMPLATE_W, SIGN_TEMPLATE_H), // 右上
    fromLTRBNormalized(66.28, 405.14, 318.85, 662.12, SIGN_TEMPLATE_W, SIGN_TEMPLATE_H), // 左下
    fromLTRBNormalized(324.54, 403.47, 577.11, 662.31, SIGN_TEMPLATE_W, SIGN_TEMPLATE_H), // 右下
  ] as readonly CropRectNormalized[],
  riskCopySign: fromLTRBNormalized(152.92, 584.06, 199.17, 609.51, RISK_TEMPLATE_W, RISK_TEMPLATE_H),
  riskSignature: fromLTRBNormalized(152.92, 696.07, 287.14, 790.82, RISK_TEMPLATE_W, RISK_TEMPLATE_H),
} as const;

export const SIGN_SLOT_LABELS = [
  '证件图片（左上）',
  '证件图片（右上）',
  '证件图片（左下）',
  '证件图片（右下）',
] as const;
