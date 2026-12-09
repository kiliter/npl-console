import type { JsonRecord } from '../../types/ipc';
import type {
  CropRectNormalized,
  ErasedRegion,
  PdfAnalyzedPage,
  PdfDetectedImage,
  PdfDocumentMeta,
  PdfPageOperation,
  PlacedOverlay,
  SignatureAlignResult,
} from '../../lib/pdfEngine';

export type EditorErasedRegion = ErasedRegion;

export interface EditorOverlay extends PlacedOverlay {
  /** 是否执行过水平镜像（切换透明去背时保持镜像状态） */
  flippedH?: boolean;
  /** 独立原始底色 PNG 字节（共享素材删除后仍支持去背双向切换） */
  rawBytes?: Uint8Array;
  /** 独立去背状态（共享素材删除后作为回退状态） */
  removeWhiteBg?: boolean;
}

export interface EditorHistorySnapshot {
  overlays: EditorOverlay[];
  pageOps: PdfPageOperation[];
  erasedRegions: EditorErasedRegion[];
}

export interface EditorHistoryState {
  past: EditorHistorySnapshot[];
  present: EditorHistorySnapshot;
  future: EditorHistorySnapshot[];
}

export interface SelectedTargetNativeImg {
  pageIndex: number; // 0-based
  image: PdfDetectedImage;
}

export interface LoadedPdfDoc {
  caseNo: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  regionCode: string;
  sourceKind: 'obs' | 'local';
  /** 当前工作基线 PDF 字节（若自动补齐过签字页，则已包含补齐页） */
  bytes: Uint8Array;
  /** 首次加载时的原始 PDF 字节（供覆盖上传前原件备份，不受自动补齐页影响） */
  originalBytes: Uint8Array;
  meta: PdfDocumentMeta;
  analyzedPages: PdfAnalyzedPage[];
  docToken: number;
  work?: JsonRecord;
  /** 签字页自动补齐新增的页数（>0 表示已补齐） */
  alignedAddedPages?: number;
  /** 自动补齐插入的 0-based 页面下标列表（用于在缩略图和页头展示“补”角标） */
  paddedPageIndices?: number[];
}

export type DocState = LoadedPdfDoc;

export interface SharedMaterial {
  id: string;
  label: string;
  sourcePageIndex?: number; // 0-based
  sourceRect?: CropRectNormalized;
  /** 来源唯一键（用于老单据同位置/同对象严格去重） */
  sourceKey?: string;
  /** 原始底色 PNG 字节的 32 位小写 MD5（用于内容级严格去重与元信息展示） */
  contentHash?: string;
  /** 原始底色 PNG（不透明去背） */
  rawBytes: Uint8Array;
  /** 当前生效 PNG（受 removeWhiteBg 控制） */
  pngBytes: Uint8Array;
  dataUrl: string;
  width: number;
  height: number;
  /** 默认 false（不透明去背，保持原图底色），可在共享区按张即时切换 */
  removeWhiteBg: boolean;
}

export type SharedAsset = SharedMaterial;

export interface SelectedSourceImg {
  pageIndex: number; // 0-based
  image: PdfDetectedImage;
}

export interface CropDraftState {
  pageIndex: number; // 0-based
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

export interface BackupResult {
  path: string;
  size: number;
  sha256: string;
}

export interface InspectImageState {
  open: boolean;
  title: string;
  subtitle?: string;
  dataUrl?: string;
  bytes?: Uint8Array;
  mimeType?: string;
  pixelWidth?: number;
  pixelHeight?: number;
  byteSize?: number;
  pageIndex?: number;
  rect?: CropRectNormalized;
  md5?: string;
  loading?: boolean;
  error?: string | null;
}

export type SignatureAlignInfo = SignatureAlignResult;
