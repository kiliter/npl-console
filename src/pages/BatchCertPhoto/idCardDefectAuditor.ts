import { dataUrlToBytes, detectImageMime } from '../../lib/pdf/utils';

/**
 * 电子合成/读卡身份证版式识别与字体缺失（□）/ 问号（?）异常稽核引擎。
 * 1:1 移植并加固自 IdCardDefectAuditor.java 四级漏斗架构：
 * - 零外部重依赖，单次 ROI 扫描直方图自适应双阈值 + 一维整型队列 BFS；
 * - 所有临时离屏 Canvas 均在 finally 中置 width = 0; height = 0 立即回收位图显存。
 */

export type IdCardAuditStatus =
  | 'NOT_IDCARD'
  | 'NORMAL'
  | 'CONFIRMED_TOFU'
  | 'CONFIRMED_BATCH_QMARK'
  | 'CONFIRMED_SINGLE_QMARK'
  | 'CONFIRMED_GARBLED'
  | 'SUSPECT_DEFECT';

export interface IdCardDefectBox {
  fieldName: string;
  type: 'TOFU' | 'QMARK';
  /** 相对原始输入图像左上角的像素坐标 */
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

export interface IdCardFieldDetail {
  fieldName: string;
  rx: number;
  ry: number;
  rw: number;
  rh: number;
  charCount: number;
  tofuCount: number;
  qmarkCount: number;
  darkPixelRatio: number;
}

export interface IdCardAuditResult {
  status: IdCardAuditStatus;
  isIdCard: boolean;
  isAbnormal: boolean;
  /** 身份证版式置信度（0..1），用于多张候选图排序择优 */
  idCardConfidence: number;
  reason: string;
  width: number;
  height: number;
  splitY: number;
  emblemRedRatio: number;
  titleDarkRatio: number;
  frontBlueRatio: number;
  templateZncc: number;
  totalTofu: number;
  tofuHitFields: number;
  totalQmark: number;
  qmarkHitFields: number;
  maxQmarkNcc: number;
  maxRepeatedCluster: number;
  repeatedRatio: number;
  elapsedMs: number;
  fieldDetails: Record<string, IdCardFieldDetail>;
  defectBoxes: IdCardDefectBox[];
  /** 紧缩白边后的全图 32×40 零均值单位灰度向量，用于 picInfo 与 PDF 签字页槽位跨端同源比对 */
  globalFingerVec: Float64Array | null;
  /** 国徽+标题固定版式区 48×24 零均值单位灰度向量，可作为同订单参考模板 */
  emblemTemplateVec: Float64Array | null;
}

interface RoiSpec {
  name: string;
  isBackSide: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  includeInRepeatCluster: boolean;
}

interface IntRect {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

const QMARK_TMPL_W = 16;
const QMARK_TMPL_H = 24;
const CLUSTER_PATCH_SIZE = 16;
const MAX_CLUSTER_VECTORS = 120;
const EMBLEM_VEC_W = 48;
const EMBLEM_VEC_H = 24;
const GLOBAL_VEC_W = 32;
const GLOBAL_VEC_H = 40;

const CHINESE_ROIS: readonly RoiSpec[] = [
  { name: 'name', isBackSide: false, x1: 0.16, y1: 0.12, x2: 0.48, y2: 0.25, includeInRepeatCluster: true },
  { name: 'sex', isBackSide: false, x1: 0.16, y1: 0.24, x2: 0.27, y2: 0.37, includeInRepeatCluster: true },
  { name: 'nation', isBackSide: false, x1: 0.38, y1: 0.24, x2: 0.54, y2: 0.37, includeInRepeatCluster: true },
  { name: 'address', isBackSide: false, x1: 0.16, y1: 0.48, x2: 0.66, y2: 0.72, includeInRepeatCluster: true },
  { name: 'issue_org', isBackSide: true, x1: 0.36, y1: 0.68, x2: 0.72, y2: 0.80, includeInRepeatCluster: true },
  // 有效期限前段固定为 YYYY.MM.DD- 数字，仅关注后半段截止日期/“长期”区域
  { name: 'valid_period', isBackSide: true, x1: 0.55, y1: 0.80, x2: 0.76, y2: 0.93, includeInRepeatCluster: false },
];

export function isAbnormalIdCardStatus(status: IdCardAuditStatus): boolean {
  return (
    status === 'CONFIRMED_TOFU' ||
    status === 'CONFIRMED_BATCH_QMARK' ||
    status === 'CONFIRMED_SINGLE_QMARK' ||
    status === 'CONFIRMED_GARBLED' ||
    status === 'SUSPECT_DEFECT'
  );
}

export function auditStatusMeta(status: IdCardAuditStatus): {
  label: string;
  short: string;
  color: string;
} {
  switch (status) {
    case 'CONFIRMED_TOFU':
      return { label: '方框缺失异常 (□)', short: '方框异常', color: 'error' };
    case 'CONFIRMED_BATCH_QMARK':
      return { label: '批量问号异常 (?)', short: '批量问号', color: 'error' };
    case 'CONFIRMED_SINGLE_QMARK':
      return { label: '局部问号异常 (?)', short: '单字问号', color: 'volcano' };
    case 'CONFIRMED_GARBLED':
      return { label: '重复占位乱码', short: '乱码异常', color: 'error' };
    case 'SUSPECT_DEFECT':
      return { label: '疑似缺字/空白', short: '疑似异常', color: 'warning' };
    case 'NORMAL':
      return { label: '身份证正常', short: '正常', color: 'success' };
    case 'NOT_IDCARD':
      return { label: '非电子身份证', short: '非身份证', color: 'default' };
  }
}

function clampInt(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function dotVectors(a: Float64Array | null | undefined, b: Float64Array | null | undefined): number {
  if (!a || !b || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    s += a[i] * b[i];
  }
  return s;
}

/* ===================== 多字体 '?' / '？' 模板库（惰性单次初始化） ===================== */

let cachedQmarkTemplates: Float64Array[] | null = null;

function normalizeBinaryMaskToVector(
  mask: Uint8Array,
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
): Float64Array | null {
  if (srcW <= 0 || srcH <= 0) return null;
  const vec = new Float64Array(targetW * targetH);
  let sum = 0;

  for (let y = 0; y < targetH; y += 1) {
    const sy = ((y + 0.5) * srcH) / targetH - 0.5;
    const y0 = clampInt(Math.floor(sy), 0, srcH - 1);
    const y1 = clampInt(y0 + 1, 0, srcH - 1);
    const wy = Math.max(0, sy - y0);
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;

    for (let x = 0; x < targetW; x += 1) {
      const sx = ((x + 0.5) * srcW) / targetW - 0.5;
      const x0 = clampInt(Math.floor(sx), 0, srcW - 1);
      const x1 = clampInt(x0 + 1, 0, srcW - 1);
      const wx = Math.max(0, sx - x0);

      const v00 = mask[row0 + x0] ? 1 : 0;
      const v01 = mask[row0 + x1] ? 1 : 0;
      const v10 = mask[row1 + x0] ? 1 : 0;
      const v11 = mask[row1 + x1] ? 1 : 0;
      const val = (v00 * (1 - wx) + v01 * wx) * (1 - wy) + (v10 * (1 - wx) + v11 * wx) * wy;
      vec[y * targetW + x] = val;
      sum += val;
    }
  }

  const mean = sum / vec.length;
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    vec[i] -= mean;
    normSq += vec[i] * vec[i];
  }
  if (normSq < 1e-6) return null;
  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < vec.length; i += 1) {
    vec[i] *= invNorm;
  }
  return vec;
}

function getQuestionMarkTemplates(): Float64Array[] {
  if (cachedQmarkTemplates) return cachedQmarkTemplates;
  const templates: Float64Array[] = [];

  if (typeof document !== 'undefined') {
    const families = [
      'sans-serif',
      'serif',
      'monospace',
      '"PingFang SC", "Microsoft YaHei", sans-serif',
      'SimSun, Songti SC, serif',
    ];
    const weights = ['normal', 'bold'];
    const chars = ['?', '？'];
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        for (const family of families) {
          for (const weight of weights) {
            for (const ch of chars) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, size, size);
              ctx.fillStyle = '#000000';
              ctx.font = `${weight} 38px ${family}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(ch, size / 2, size / 2);

              const imgData = ctx.getImageData(0, 0, size, size).data;
              let r0 = size;
              let r1 = -1;
              let c0 = size;
              let c1 = -1;
              for (let r = 0; r < size; r += 1) {
                for (let c = 0; c < size; c += 1) {
                  const idx = (r * size + c) * 4;
                  const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
                  if (lum < 170) {
                    if (r < r0) r0 = r;
                    if (r > r1) r1 = r;
                    if (c < c0) c0 = c;
                    if (c > c1) c1 = c;
                  }
                }
              }
              if (r1 >= r0 + 5 && c1 >= c0 + 2) {
                const mw = c1 - c0 + 1;
                const mh = r1 - r0 + 1;
                const mask = new Uint8Array(mw * mh);
                for (let r = r0; r <= r1; r += 1) {
                  for (let c = c0; c <= c1; c += 1) {
                    const idx = (r * size + c) * 4;
                    const lum =
                      0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
                    mask[(r - r0) * mw + (c - c0)] = lum < 170 ? 1 : 0;
                  }
                }
                const vec = normalizeBinaryMaskToVector(mask, mw, mh, QMARK_TMPL_W, QMARK_TMPL_H);
                if (vec) templates.push(vec);
              }
            }
          }
        }
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  cachedQmarkTemplates = templates;
  return templates;
}

/* ===================== RGB 纯白底合成与四周白边紧缩 ===================== */

interface RgbSurface {
  width: number;
  height: number;
  /** 紧凑 RGB 缓冲区：长度 width * height * 3 */
  rgb: Uint8Array;
}

function compositeWhiteRgb(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): RgbSurface {
  const total = width * height;
  const rgb = new Uint8Array(total * 3);
  for (let i = 0, s = 0, d = 0; i < total; i += 1, s += 4, d += 3) {
    const a = rgba[s + 3];
    if (a === 255) {
      rgb[d] = rgba[s];
      rgb[d + 1] = rgba[s + 1];
      rgb[d + 2] = rgba[s + 2];
    } else if (a === 0) {
      rgb[d] = 255;
      rgb[d + 1] = 255;
      rgb[d + 2] = 255;
    } else {
      const inv = 255 - a;
      rgb[d] = Math.round((rgba[s] * a + 255 * inv) / 255);
      rgb[d + 1] = Math.round((rgba[s + 1] * a + 255 * inv) / 255);
      rgb[d + 2] = Math.round((rgba[s + 2] * a + 255 * inv) / 255);
    }
  }
  return { width, height, rgb };
}

function findContentTrimBounds(surface: RgbSurface): {
  tx: number;
  ty: number;
  tw: number;
  th: number;
} {
  const { width, height, rgb } = surface;
  if (width < 32 || height < 32) {
    return { tx: 0, ty: 0, tw: width, th: height };
  }

  const rowNonWhiteThreshold = Math.max(2, Math.floor(width * 0.015));
  const colNonWhiteThreshold = Math.max(2, Math.floor(height * 0.015));

  const isRowContent = (y: number): boolean => {
    let cnt = 0;
    const base = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      const p = base + x * 3;
      if (rgb[p] <= 246 || rgb[p + 1] <= 246 || rgb[p + 2] <= 246) {
        cnt += 1;
        if (cnt >= rowNonWhiteThreshold) return true;
      }
    }
    return false;
  };

  let top = 0;
  while (top < height - 1 && !isRowContent(top)) top += 1;
  let bottom = height - 1;
  while (bottom > top && !isRowContent(bottom)) bottom -= 1;

  const isColContent = (x: number): boolean => {
    let cnt = 0;
    for (let y = top; y <= bottom; y += 1) {
      const p = (y * width + x) * 3;
      if (rgb[p] <= 246 || rgb[p + 1] <= 246 || rgb[p + 2] <= 246) {
        cnt += 1;
        if (cnt >= colNonWhiteThreshold) return true;
      }
    }
    return false;
  };

  let left = 0;
  while (left < width - 1 && !isColContent(left)) left += 1;
  let right = width - 1;
  while (right > left && !isColContent(right)) right -= 1;

  const tw = right - left + 1;
  const th = bottom - top + 1;
  if (tw < width * 0.35 || th < height * 0.35) {
    return { tx: 0, ty: 0, tw: width, th: height };
  }
  return { tx: left, ty: top, tw, th };
}

/** 提取指定归一化子矩形（相对 trimBounds）的零均值单位灰度向量 */
function extractRegionGrayUnitVector(
  surface: RgbSurface,
  tx: number,
  ty: number,
  tw: number,
  th: number,
  nx1: number,
  ny1: number,
  nx2: number,
  ny2: number,
  outW: number,
  outH: number,
): Float64Array | null {
  const rx1 = clampInt(tx + Math.floor(tw * nx1), 0, surface.width - 1);
  const ry1 = clampInt(ty + Math.floor(th * ny1), 0, surface.height - 1);
  const rx2 = clampInt(tx + Math.ceil(tw * nx2), rx1 + 1, surface.width);
  const ry2 = clampInt(ty + Math.ceil(th * ny2), ry1 + 1, surface.height);
  const rw = rx2 - rx1;
  const rh = ry2 - ry1;
  if (rw < 4 || rh < 4) return null;

  const vec = new Float64Array(outW * outH);
  let sum = 0;
  const { width, rgb } = surface;

  for (let oy = 0; oy < outH; oy += 1) {
    const sy = clampInt(ry1 + Math.floor(((oy + 0.5) * rh) / outH), ry1, ry2 - 1);
    for (let ox = 0; ox < outW; ox += 1) {
      const sx = clampInt(rx1 + Math.floor(((ox + 0.5) * rw) / outW), rx1, rx2 - 1);
      const p = (sy * width + sx) * 3;
      const lum = 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2];
      vec[oy * outW + ox] = lum;
      sum += lum;
    }
  }

  const mean = sum / vec.length;
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    vec[i] -= mean;
    normSq += vec[i] * vec[i];
  }
  if (normSq < 1e-4) return null;
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < vec.length; i += 1) {
    vec[i] *= inv;
  }
  return vec;
}

/* ===================== 版式特征计算助手 ===================== */

function findHorizontalSplitLine(
  surface: RgbSurface,
  tx: number,
  ty: number,
  tw: number,
  th: number,
): number {
  const startLocalY = Math.floor(th * 0.40);
  const endLocalY = Math.floor(th * 0.60);
  if (endLocalY <= startLocalY + 2) return -1;

  const stepX = Math.max(1, Math.floor(tw / 160));
  const { width, rgb } = surface;
  let minRowMean = Number.POSITIVE_INFINITY;
  let minLocalY = -1;
  let maxRowMean = -1;
  let maxLocalY = -1;
  let bandMeanSum = 0;
  let bandRows = 0;

  for (let ly = startLocalY; ly < endLocalY; ly += 1) {
    const y = ty + ly;
    let sum = 0;
    let cnt = 0;
    for (let lx = 0; lx < tw; lx += stepX) {
      const p = (y * width + (tx + lx)) * 3;
      sum += 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2];
      cnt += 1;
    }
    const mean = cnt > 0 ? sum / cnt : 0;
    bandMeanSum += mean;
    bandRows += 1;
    if (mean < minRowMean) {
      minRowMean = mean;
      minLocalY = ly;
    }
    if (mean > maxRowMean) {
      maxRowMean = mean;
      maxLocalY = ly;
    }
  }

  if (minRowMean < 45.0) {
    return minLocalY;
  }
  const bandAvg = bandRows > 0 ? bandMeanSum / bandRows : 255;
  // 白缝需亮度 > 245 且高于中部平均带亮度（排除全空白纯白纸产生假中缝）
  if (maxRowMean > 245.0 && maxRowMean - bandAvg >= 3.5) {
    return maxLocalY;
  }
  return -1;
}

function computeRedRatio(
  surface: RgbSurface,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const { width, height, rgb } = surface;
  const sx1 = Math.max(0, x1);
  const sy1 = Math.max(0, y1);
  const sx2 = Math.min(width, x2);
  const sy2 = Math.min(height, y2);
  let total = 0;
  let red = 0;
  for (let y = sy1; y < sy2; y += 1) {
    const row = y * width * 3;
    for (let x = sx1; x < sx2; x += 1) {
      const p = row + x * 3;
      total += 1;
      if (rgb[p] > 145 && rgb[p + 1] < 95 && rgb[p + 2] < 95) {
        red += 1;
      }
    }
  }
  return total === 0 ? 0 : red / total;
}

function computeDarkNeutralRatio(
  surface: RgbSurface,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const { width, height, rgb } = surface;
  const sx1 = Math.max(0, x1);
  const sy1 = Math.max(0, y1);
  const sx2 = Math.min(width, x2);
  const sy2 = Math.min(height, y2);
  let total = 0;
  let dark = 0;
  for (let y = sy1; y < sy2; y += 1) {
    const row = y * width * 3;
    for (let x = sx1; x < sx2; x += 1) {
      const p = row + x * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      total += 1;
      if (lum < 115 && chroma < 45) {
        dark += 1;
      }
    }
  }
  return total === 0 ? 0 : dark / total;
}

function computeCyanBlueRatio(
  surface: RgbSurface,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const { width, height, rgb } = surface;
  const sx1 = Math.max(0, x1);
  const sy1 = Math.max(0, y1);
  const sx2 = Math.min(width, x2);
  const sy2 = Math.min(height, y2);
  let total = 0;
  let blue = 0;
  for (let y = sy1; y < sy2; y += 1) {
    const row = y * width * 3;
    for (let x = sx1; x < sx2; x += 1) {
      const p = row + x * 3;
      const r = rgb[p];
      const g = rgb[p + 1];
      const b = rgb[p + 2];
      total += 1;
      if (b - r > 18 && g - r > 8 && b > 80) {
        blue += 1;
      }
    }
  }
  return total === 0 ? 0 : blue / total;
}

/* ===================== 单次扫描双阈值掩码提取与四类缺陷检测器 ===================== */

function denoiseIsolatedSinglePixels(raw: Uint8Array, rw: number, rh: number): Uint8Array {
  const clean = new Uint8Array(rw * rh);
  for (let r = 0; r < rh; r += 1) {
    const rowOff = r * rw;
    for (let c = 0; c < rw; c += 1) {
      if (!raw[rowOff + c]) continue;
      let hasNeighbor = false;
      for (let dr = -1; dr <= 1 && !hasNeighbor; dr += 1) {
        const nr = r + dr;
        if (nr < 0 || nr >= rh) continue;
        const nRowOff = nr * rw;
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const nc = c + dc;
          if (nc >= 0 && nc < rw && raw[nRowOff + nc]) {
            hasNeighbor = true;
            break;
          }
        }
      }
      if (hasNeighbor) clean[rowOff + c] = 1;
    }
  }
  return clean;
}

function extractDualForegroundMasks(
  surface: RgbSurface,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): { tofuMask: Uint8Array; textMask: Uint8Array; darkRatio: number } {
  const total = rw * rh;
  const gray = new Float32Array(total);
  const chroma = new Uint8Array(total);
  const hist = new Int32Array(256);
  const { width, rgb } = surface;

  for (let r = 0; r < rh; r += 1) {
    const srcRow = (ry + r) * width * 3;
    const dstRow = r * rw;
    for (let c = 0; c < rw; c += 1) {
      const p = srcRow + (rx + c) * 3;
      const rv = rgb[p];
      const gv = rgb[p + 1];
      const bv = rgb[p + 2];
      const lum = 0.299 * rv + 0.587 * gv + 0.114 * bv;
      const idx = dstRow + c;
      gray[idx] = lum;
      chroma[idx] = Math.max(rv, gv, bv) - Math.min(rv, gv, bv);
      hist[clampInt(Math.round(lum), 0, 255)] += 1;
    }
  }

  const targetCount = Math.floor(total * 0.85);
  let acc = 0;
  let bg85 = 230;
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i];
    if (acc >= targetCount) {
      bg85 = i;
      break;
    }
  }

  const tofuThresh = Math.min(210.0, bg85 - 35.0);
  const textThresh = Math.min(130.0, bg85 - 68.0);
  const rawTofu = new Uint8Array(total);
  const rawText = new Uint8Array(total);

  for (let i = 0; i < total; i += 1) {
    const g = gray[i];
    const ch = chroma[i];
    if (g < tofuThresh && ch < 42) rawTofu[i] = 1;
    if (g < textThresh && ch < 38) rawText[i] = 1;
  }

  const tofuMask = denoiseIsolatedSinglePixels(rawTofu, rw, rh);
  const textMask = denoiseIsolatedSinglePixels(rawText, rw, rh);

  let darkCount = 0;
  for (let i = 0; i < total; i += 1) {
    if (textMask[i]) darkCount += 1;
  }

  return {
    tofuMask,
    textMask,
    darkRatio: total === 0 ? 0 : darkCount / total,
  };
}

function edgeCoverageHorizontal(
  mask: Uint8Array,
  w: number,
  rStart: number,
  rEnd: number,
  cStart: number,
  cEnd: number,
): number {
  let covered = 0;
  const total = cEnd - cStart;
  for (let c = cStart; c < cEnd; c += 1) {
    for (let r = rStart; r < rEnd; r += 1) {
      if (mask[r * w + c]) {
        covered += 1;
        break;
      }
    }
  }
  return total === 0 ? 0 : covered / total;
}

function edgeCoverageVertical(
  mask: Uint8Array,
  w: number,
  rStart: number,
  rEnd: number,
  cStart: number,
  cEnd: number,
): number {
  let covered = 0;
  const total = rEnd - rStart;
  for (let r = rStart; r < rEnd; r += 1) {
    const rowOff = r * w;
    for (let c = cStart; c < cEnd; c += 1) {
      if (mask[rowOff + c]) {
        covered += 1;
        break;
      }
    }
  }
  return total === 0 ? 0 : covered / total;
}

/** 检测空心矩形方框 □（4-邻域一维整型队列 BFS + 四边覆盖 + 内部空心 + 四外角实心直角校验） */
function detectTofuBoxes(
  mask: Uint8Array,
  w: number,
  h: number,
  fieldName: string,
  rx: number,
  ry: number,
  cardWidth: number,
): IdCardDefectBox[] {
  const total = w * h;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const boxes: IdCardDefectBox[] = [];

  const minW = Math.max(5, Math.round(cardWidth * 0.013));
  const maxW = Math.max(18, Math.round(cardWidth * 0.050));
  const minH = Math.max(6, Math.round(cardWidth * 0.015));
  const maxH = Math.max(20, Math.round(cardWidth * 0.055));

  for (let r = 0; r < h; r += 1) {
    for (let c = 0; c < w; c += 1) {
      const startIdx = r * w + c;
      if (!mask[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let r0 = r;
      let r1 = r;
      let c0 = c;
      let c1 = c;

      while (head < tail) {
        const cur = queue[head++];
        const cr = Math.floor(cur / w);
        const cc = cur - cr * w;
        if (cr < r0) r0 = cr;
        if (cr > r1) r1 = cr;
        if (cc < c0) c0 = cc;
        if (cc > c1) c1 = cc;

        if (cr > 0) {
          const ni = cur - w;
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cr + 1 < h) {
          const ni = cur + w;
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cc > 0) {
          const ni = cur - 1;
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cc + 1 < w) {
          const ni = cur + 1;
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }

      const bw = c1 - c0 + 1;
      const bh = r1 - r0 + 1;
      const hwRatio = bh / bw;
      if (bw < minW || bw > maxW || bh < minH || bh > maxH || hwRatio < 0.80 || hwRatio > 1.50) {
        continue;
      }

      const border = Math.max(2, Math.round(Math.min(bw, bh) * 0.22));
      if (bw <= border * 2 || bh <= border * 2) continue;

      const top = edgeCoverageHorizontal(mask, w, r0, r0 + border, c0, c1 + 1);
      const bot = edgeCoverageHorizontal(mask, w, r1 - border + 1, r1 + 1, c0, c1 + 1);
      const left = edgeCoverageVertical(mask, w, r0, r1 + 1, c0, c0 + border);
      const right = edgeCoverageVertical(mask, w, r0, r1 + 1, c1 - border + 1, c1 + 1);

      let innerTotal = 0;
      let innerDark = 0;
      for (let ir = r0 + border; ir <= r1 - border; ir += 1) {
        const rowOff = ir * w;
        for (let ic = c0 + border; ic <= c1 - border; ic += 1) {
          innerTotal += 1;
          if (mask[rowOff + ic]) innerDark += 1;
        }
      }
      const innerRatio = innerTotal === 0 ? 1 : innerDark / innerTotal;

      // 直角角点校验：真正的空心方框 □ 四个最外角为实心直角，彻底排除椭圆数字 '0'
      let cornerHits = 0;
      if (mask[r0 * w + c0]) cornerHits += 1;
      if (mask[r0 * w + c1]) cornerHits += 1;
      if (mask[r1 * w + c0]) cornerHits += 1;
      if (mask[r1 * w + c1]) cornerHits += 1;

      if (
        cornerHits >= 3 &&
        top >= 0.80 &&
        bot >= 0.80 &&
        left >= 0.80 &&
        right >= 0.80 &&
        innerRatio <= 0.15
      ) {
        const score = ((top + bot + left + right) / 4) * (1 - innerRatio);
        boxes.push({
          fieldName,
          type: 'TOFU',
          x: rx + c0,
          y: ry + r0,
          width: bw,
          height: bh,
          score,
        });
      }
    }
  }

  return boxes;
}

function sliceCharsByProjection(
  mask: Uint8Array,
  w: number,
  h: number,
  minH: number,
  maxH: number,
  maxW: number,
  cardWidth: number,
): IntRect[] {
  const rowHas = new Uint8Array(h);
  for (let r = 0; r < h; r += 1) {
    const rowOff = r * w;
    for (let c = 0; c < w; c += 1) {
      if (mask[rowOff + c]) {
        rowHas[r] = 1;
        break;
      }
    }
  }

  const maxIntraLineGap = Math.max(2, Math.round(cardWidth * 0.006));
  const lines: Array<[number, number]> = [];
  let r = 0;
  while (r < h) {
    if (!rowHas[r]) {
      r += 1;
      continue;
    }
    const r0 = r;
    let gap = 0;
    while (r < h) {
      if (rowHas[r]) {
        gap = 0;
      } else {
        gap += 1;
        if (gap > maxIntraLineGap) break;
      }
      r += 1;
    }
    const r1 = r - gap - 1;
    if (r1 - r0 + 1 >= minH) {
      lines.push([r0, r1]);
    }
  }

  const result: IntRect[] = [];
  const colHas = new Uint8Array(w);
  for (const [lr0, lr1] of lines) {
    colHas.fill(0);
    for (let c = 0; c < w; c += 1) {
      for (let y = lr0; y <= lr1; y += 1) {
        if (mask[y * w + c]) {
          colHas[c] = 1;
          break;
        }
      }
    }

    let c = 0;
    while (c < w) {
      if (!colHas[c]) {
        c += 1;
        continue;
      }
      const c0 = c;
      while (c < w && colHas[c]) c += 1;
      const c1 = c - 1;

      let tr0 = lr1;
      let tr1 = lr0;
      for (let y = lr0; y <= lr1; y += 1) {
        const rowOff = y * w;
        for (let x = c0; x <= c1; x += 1) {
          if (mask[rowOff + x]) {
            if (y < tr0) tr0 = y;
            if (y > tr1) tr1 = y;
          }
        }
      }
      const ch = tr1 - tr0 + 1;
      const cw = c1 - c0 + 1;
      if (ch >= minH && ch <= maxH && cw >= 3 && cw <= maxW) {
        result.push({ r0: tr0, c0, r1: tr1, c1 });
      }
    }
  }
  return result;
}

/** 统一半开区间 [x, x+width) 碰撞检测（已修正原型闭区间漏 +1 的 1px 边界瑕疵） */
function overlapsAnyDefect(
  rect: IntRect,
  rx: number,
  ry: number,
  existing: readonly IdCardDefectBox[],
): boolean {
  const ax1 = rx + rect.c0;
  const ay1 = ry + rect.r0;
  const ax2 = rx + rect.c1 + 1;
  const ay2 = ry + rect.r1 + 1;
  for (const b of existing) {
    const bx2 = b.x + b.width;
    const by2 = b.y + b.height;
    if (Math.min(ax2, bx2) > Math.max(ax1, b.x) && Math.min(ay2, by2) > Math.max(ay1, b.y)) {
      return true;
    }
  }
  return false;
}

function cropSubMask(mask: Uint8Array, maskW: number, rect: IntRect): {
  data: Uint8Array;
  w: number;
  h: number;
} {
  const pw = rect.c1 - rect.c0 + 1;
  const ph = rect.r1 - rect.r0 + 1;
  const out = new Uint8Array(pw * ph);
  for (let r = 0; r < ph; r += 1) {
    const srcOff = (rect.r0 + r) * maskW + rect.c0;
    out.set(mask.subarray(srcOff, srcOff + pw), r * pw);
  }
  return { data: out, w: pw, h: ph };
}

function isQuestionMarkStructure(patch: Uint8Array, bw: number, bh: number): boolean {
  const ratio = bh / bw;
  if (bh < 8 || bw < 4 || ratio < 1.15 || ratio > 2.85) return false;

  const rowCounts = new Int32Array(bh);
  for (let r = 0; r < bh; r += 1) {
    const rowOff = r * bw;
    let cnt = 0;
    for (let c = 0; c < bw; c += 1) {
      if (patch[rowOff + c]) cnt += 1;
    }
    rowCounts[r] = cnt;
  }

  let dotEnd = bh - 1;
  while (dotEnd >= 0 && rowCounts[dotEnd] === 0) dotEnd -= 1;
  let dotStart = dotEnd;
  while (dotStart >= 0 && rowCounts[dotStart] > 0) dotStart -= 1;
  const dotH = dotEnd - dotStart;
  if (dotH < 1 || dotH > Math.max(3, Math.round(bh * 0.28))) return false;

  let gapStart = dotStart;
  while (gapStart >= 0 && rowCounts[gapStart] === 0) gapStart -= 1;
  const gapH = dotStart - gapStart;
  const upperH = gapStart + 1;
  if (gapH < 1 || upperH < Math.round(bh * 0.48)) return false;

  let minDotC = bw;
  let maxDotC = -1;
  for (let r = dotStart + 1; r <= dotEnd; r += 1) {
    const rowOff = r * bw;
    for (let c = 0; c < bw; c += 1) {
      if (patch[rowOff + c]) {
        if (c < minDotC) minDotC = c;
        if (c > maxDotC) maxDotC = c;
      }
    }
  }
  if (maxDotC < minDotC) return false;
  const dotW = maxDotC - minDotC + 1;
  const dotCenter = (minDotC + maxDotC) / 2 / bw;
  return dotW <= Math.max(3, Math.round(bw * 0.55)) && dotCenter >= 0.20 && dotCenter <= 0.80;
}

function matchQuestionMarkTemplates(patch: Uint8Array, bw: number, bh: number): number {
  const templates = getQuestionMarkTemplates();
  if (templates.length === 0) return 0.68; // 无 Canvas 环境时仅凭严格几何结构通过
  const vec = normalizeBinaryMaskToVector(patch, bw, bh, QMARK_TMPL_W, QMARK_TMPL_H);
  if (!vec) return 0;
  let best = -1;
  for (const tmpl of templates) {
    const s = dotVectors(vec, tmpl);
    if (s > best) best = s;
  }
  return best;
}

function computeMaxRepeatedCluster(vectors: readonly Float64Array[], simThresh: number): number {
  const n = Math.min(vectors.length, MAX_CLUSTER_VECTORS);
  if (n < 5) return 0;
  const counts = new Int32Array(n);
  counts.fill(1);
  for (let i = 0; i < n; i += 1) {
    const vi = vectors[i];
    for (let j = i + 1; j < n; j += 1) {
      if (dotVectors(vi, vectors[j]) >= simThresh) {
        counts[i] += 1;
        counts[j] += 1;
      }
    }
  }
  let maxCluster = 0;
  for (let i = 0; i < n; i += 1) {
    if (counts[i] > maxCluster) maxCluster = counts[i];
  }
  return maxCluster;
}

/* ===================== 四级漏斗主入口 ===================== */

export interface AuditIdCardOptions {
  /** 同订单本地新身份证图提取的国徽+标题固定版式模板，用于增强灰度/低清身份证识别 */
  referenceEmblemVec?: Float64Array | null;
}

export function auditIdCardRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: AuditIdCardOptions,
): IdCardAuditResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const fieldDetails: Record<string, IdCardFieldDetail> = {};
  const defectBoxes: IdCardDefectBox[] = [];

  const buildNotIdCard = (
    reason: string,
    extra?: Partial<
      Pick<
        IdCardAuditResult,
        | 'splitY'
        | 'emblemRedRatio'
        | 'titleDarkRatio'
        | 'frontBlueRatio'
        | 'templateZncc'
        | 'idCardConfidence'
        | 'globalFingerVec'
        | 'emblemTemplateVec'
      >
    >,
  ): IdCardAuditResult => {
    const elapsed = Math.max(
      0,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
    );
    return {
      status: 'NOT_IDCARD',
      isIdCard: false,
      isAbnormal: false,
      idCardConfidence: extra?.idCardConfidence ?? 0,
      reason,
      width,
      height,
      splitY: extra?.splitY ?? -1,
      emblemRedRatio: extra?.emblemRedRatio ?? 0,
      titleDarkRatio: extra?.titleDarkRatio ?? 0,
      frontBlueRatio: extra?.frontBlueRatio ?? 0,
      templateZncc: extra?.templateZncc ?? 0,
      totalTofu: 0,
      tofuHitFields: 0,
      totalQmark: 0,
      qmarkHitFields: 0,
      maxQmarkNcc: 0,
      maxRepeatedCluster: 0,
      repeatedRatio: 0,
      elapsedMs: elapsed,
      fieldDetails: {},
      defectBoxes: [],
      globalFingerVec: extra?.globalFingerVec ?? null,
      emblemTemplateVec: extra?.emblemTemplateVec ?? null,
    };
  };

  if (width < 64 || height < 64 || rgba.length < width * height * 4) {
    return buildNotIdCard('图像尺寸过小或缓冲区无效');
  }

  const surface = compositeWhiteRgb(rgba, width, height);
  const { tx, ty, tw, th } = findContentTrimBounds(surface);
  const globalFingerVec = extractRegionGrayUnitVector(
    surface,
    tx,
    ty,
    tw,
    th,
    0,
    0,
    1,
    1,
    GLOBAL_VEC_W,
    GLOBAL_VEC_H,
  );
  const lowerEmblemVec = extractRegionGrayUnitVector(
    surface,
    tx,
    ty,
    tw,
    th,
    0.04,
    0.52,
    0.96,
    0.76,
    EMBLEM_VEC_W,
    EMBLEM_VEC_H,
  );
  const upperEmblemVec = extractRegionGrayUnitVector(
    surface,
    tx,
    ty,
    tw,
    th,
    0.04,
    0.02,
    0.96,
    0.26,
    EMBLEM_VEC_W,
    EMBLEM_VEC_H,
  );

  const refVec = options?.referenceEmblemVec ?? null;
  const znccLower = refVec ? dotVectors(refVec, lowerEmblemVec) : 0;
  const znccUpper = refVec ? dotVectors(refVec, upperEmblemVec) : 0;
  const bestTemplateZncc = Math.max(0, znccLower, znccUpper);

  // 第一关：紧缩白边后的有效宽高比初筛
  const aspectRatio = tw / Math.max(1, th);
  if (tw < 180 || th < 230 || aspectRatio < 0.63 || aspectRatio > 0.94) {
    return buildNotIdCard(
      `宽高比不符合上下二合一身份证 (${tw}×${th}, ratio=${aspectRatio.toFixed(3)})`,
      {
        templateZncc: bestTemplateZncc,
        idCardConfidence: bestTemplateZncc * 0.4,
        globalFingerVec,
      },
    );
  }

  // 第二关：定位水平中缝 + 核验国徽红色指纹、标题黑字密度、正面青蓝标签（自动兼容正反面上下顺序及灰度模板回退）
  let splitLocalY = findHorizontalSplitLine(surface, tx, ty, tw, th);
  if (splitLocalY < 0 && bestTemplateZncc >= 0.72) {
    splitLocalY = Math.round(th * 0.5);
  }
  if (splitLocalY < 0) {
    return buildNotIdCard('未检测到上下二合一身份证中缝分隔带', {
      templateZncc: bestTemplateZncc,
      idCardConfidence: bestTemplateZncc * 0.45,
      globalFingerVec,
    });
  }

  const evalOrientation = (backOnBottom: boolean) => {
    const frontY = backOnBottom ? ty : ty + splitLocalY;
    const frontH = backOnBottom ? splitLocalY : th - splitLocalY;
    const backY = backOnBottom ? ty + splitLocalY : ty;
    const backH = backOnBottom ? th - splitLocalY : splitLocalY;

    const emblemRed = computeRedRatio(
      surface,
      tx + Math.floor(tw * 0.04),
      backY + Math.floor(backH * 0.06),
      tx + Math.floor(tw * 0.26),
      backY + Math.floor(backH * 0.46),
    );
    const titleDark = computeDarkNeutralRatio(
      surface,
      tx + Math.floor(tw * 0.30),
      backY + Math.floor(backH * 0.08),
      tx + Math.floor(tw * 0.95),
      backY + Math.floor(backH * 0.45),
    );
    const frontBlue = computeCyanBlueRatio(
      surface,
      tx + Math.floor(tw * 0.05),
      frontY + Math.floor(frontH * 0.10),
      tx + Math.floor(tw * 0.17),
      frontY + Math.floor(frontH * 0.65),
    );
    const orientZncc = backOnBottom ? Math.max(0, znccLower) : Math.max(0, znccUpper);

    const colorPass =
      emblemRed >= 0.08 && titleDark >= 0.04 && titleDark <= 0.35 && frontBlue >= 0.02;
    const grayTemplatePass =
      orientZncc >= 0.72 && titleDark >= 0.035 && titleDark <= 0.38;

    return {
      backOnBottom,
      frontY,
      frontH,
      backY,
      backH,
      emblemRed,
      titleDark,
      frontBlue,
      orientZncc,
      passed: colorPass || grayTemplatePass,
    };
  };

  const normalOrient = evalOrientation(true);
  const chosen = normalOrient.passed
    ? normalOrient
    : (() => {
        const flipped = evalOrientation(false);
        return flipped.passed ? flipped : normalOrient;
      })();

  if (!chosen.passed) {
    return buildNotIdCard(
      `版式指纹未通过 (red=${chosen.emblemRed.toFixed(3)}, titleDark=${chosen.titleDark.toFixed(3)}, blue=${chosen.frontBlue.toFixed(3)})`,
      {
        splitY: ty + splitLocalY,
        emblemRedRatio: chosen.emblemRed,
        titleDarkRatio: chosen.titleDark,
        frontBlueRatio: chosen.frontBlue,
        templateZncc: bestTemplateZncc,
        idCardConfidence: Math.min(0.48, bestTemplateZncc * 0.5),
        globalFingerVec,
      },
    );
  }

  const emblemTemplateVec = chosen.backOnBottom ? lowerEmblemVec : upperEmblemVec;
  const idCardConfidence = Math.min(
    1,
    0.55 +
      Math.min(0.18, chosen.emblemRed) +
      Math.min(0.12, chosen.frontBlue * 0.3) +
      Math.min(0.15, chosen.orientZncc * 0.15),
  );

  // 第三关：遍历 6 个动态中文 ROI，同步执行 □ / ? / 重复字形簇 / 中文区空白检测
  let totalTofu = 0;
  let tofuHitFields = 0;
  let totalQmark = 0;
  let qmarkHitFields = 0;
  let maxQmarkNcc = 0;
  const clusterVectors: Float64Array[] = [];

  const minCharH = Math.max(6, Math.round(tw * 0.015));
  const maxCharH = Math.max(20, Math.round(tw * 0.065));
  const maxCharW = Math.max(20, Math.round(tw * 0.065));

  for (const spec of CHINESE_ROIS) {
    const sideY = spec.isBackSide ? chosen.backY : chosen.frontY;
    const sideH = spec.isBackSide ? chosen.backH : chosen.frontH;
    const rx1 = clampInt(tx + Math.round(tw * spec.x1), 0, width - 1);
    const ry1 = clampInt(sideY + Math.round(sideH * spec.y1), 0, height - 1);
    const rx2 = clampInt(tx + Math.round(tw * spec.x2), rx1 + 1, width);
    const ry2 = clampInt(sideY + Math.round(sideH * spec.y2), ry1 + 1, height);
    const rw = rx2 - rx1;
    const rh = ry2 - ry1;

    const { tofuMask, textMask, darkRatio } = extractDualForegroundMasks(
      surface,
      rx1,
      ry1,
      rw,
      rh,
    );

    const roiTofus = detectTofuBoxes(tofuMask, rw, rh, spec.name, rx1, ry1, tw);
    const roiTofuCount = roiTofus.length;
    for (const box of roiTofus) defectBoxes.push(box);
    if (roiTofuCount > 0) {
      totalTofu += roiTofuCount;
      tofuHitFields += 1;
    }

    const charRects = sliceCharsByProjection(textMask, rw, rh, minCharH, maxCharH, maxCharW, tw);
    let roiQmarkCount = 0;

    for (const rect of charRects) {
      if (overlapsAnyDefect(rect, rx1, ry1, roiTofus)) continue;
      const patch = cropSubMask(textMask, rw, rect);
      if (spec.includeInRepeatCluster && clusterVectors.length < MAX_CLUSTER_VECTORS) {
        const vec = normalizeBinaryMaskToVector(
          patch.data,
          patch.w,
          patch.h,
          CLUSTER_PATCH_SIZE,
          CLUSTER_PATCH_SIZE,
        );
        if (vec) clusterVectors.push(vec);
      }
      if (isQuestionMarkStructure(patch.data, patch.w, patch.h)) {
        const ncc = matchQuestionMarkTemplates(patch.data, patch.w, patch.h);
        if (ncc >= 0.58) {
          roiQmarkCount += 1;
          if (ncc > maxQmarkNcc) maxQmarkNcc = ncc;
          defectBoxes.push({
            fieldName: spec.name,
            type: 'QMARK',
            x: rx1 + rect.c0,
            y: ry1 + rect.r0,
            width: patch.w,
            height: patch.h,
            score: ncc,
          });
        }
      }
    }

    if (roiQmarkCount > 0) {
      totalQmark += roiQmarkCount;
      qmarkHitFields += 1;
    }

    fieldDetails[spec.name] = {
      fieldName: spec.name,
      rx: rx1,
      ry: ry1,
      rw,
      rh,
      charCount: charRects.length,
      tofuCount: roiTofuCount,
      qmarkCount: roiQmarkCount,
      darkPixelRatio: darkRatio,
    };
  }

  const maxRepeatedCluster = computeMaxRepeatedCluster(clusterVectors, 0.85);
  const repeatedRatio =
    clusterVectors.length === 0
      ? 0
      : maxRepeatedCluster / Math.min(clusterVectors.length, MAX_CLUSTER_VECTORS);

  const idNoDarkRatio = computeDarkNeutralRatio(
    surface,
    tx + Math.floor(tw * 0.30),
    chosen.frontY + Math.floor(chosen.frontH * 0.76),
    tx + Math.floor(tw * 0.85),
    chosen.frontY + Math.floor(chosen.frontH * 0.90),
  );
  const chineseAvgDark =
    ((fieldDetails.name?.darkPixelRatio ?? 0) +
      (fieldDetails.address?.darkPixelRatio ?? 0) +
      (fieldDetails.issue_org?.darkPixelRatio ?? 0)) /
    3;
  const blankChinese = idNoDarkRatio >= 0.025 && chineseAvgDark < 0.004;

  // 第四关：分层判定结论
  let status: IdCardAuditStatus;
  let reason: string;
  if (totalTofu >= 6 && tofuHitFields >= 2) {
    status = 'CONFIRMED_TOFU';
    reason = `跨 ${tofuHitFields} 个字段检出 ${totalTofu} 个空心方框 (□)`;
  } else if (totalQmark >= 4 && qmarkHitFields >= 2) {
    status = 'CONFIRMED_BATCH_QMARK';
    reason = `跨 ${qmarkHitFields} 个字段检出 ${totalQmark} 个问号 (?)，最高匹配度 ${maxQmarkNcc.toFixed(2)}`;
  } else if (totalQmark >= 1 && maxQmarkNcc >= 0.66) {
    status = 'CONFIRMED_SINGLE_QMARK';
    reason = `在 ${qmarkHitFields} 个中文字段检出 ${totalQmark} 个问号 (?)，最高匹配度 ${maxQmarkNcc.toFixed(2)}`;
  } else if (maxRepeatedCluster >= 6 && repeatedRatio >= 0.40) {
    status = 'CONFIRMED_GARBLED';
    reason = `重复字形乱码簇命中：${maxRepeatedCluster}/${clusterVectors.length} (${(repeatedRatio * 100).toFixed(1)}%)`;
  } else if (totalTofu >= 3 || totalQmark >= 1 || blankChinese) {
    status = 'SUSPECT_DEFECT';
    reason = blankChinese
      ? '动态中文区全空白疑似缺字'
      : `疑似字符异常 (□=${totalTofu}, ?=${totalQmark})`;
  } else {
    status = 'NORMAL';
    reason = '身份证文字清晰正常，无方框或问号异常';
  }

  const elapsedMs = Math.max(
    0,
    Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
  );

  return {
    status,
    isIdCard: true,
    isAbnormal: isAbnormalIdCardStatus(status),
    idCardConfidence,
    reason,
    width,
    height,
    splitY: ty + splitLocalY,
    emblemRedRatio: chosen.emblemRed,
    titleDarkRatio: chosen.titleDark,
    frontBlueRatio: chosen.frontBlue,
    templateZncc: chosen.orientZncc,
    totalTofu,
    tofuHitFields,
    totalQmark,
    qmarkHitFields,
    maxQmarkNcc,
    maxRepeatedCluster,
    repeatedRatio,
    elapsedMs,
    fieldDetails,
    defectBoxes,
    globalFingerVec,
    emblemTemplateVec,
  };
}

/* ===================== JPEG EXIF 方向快速嗅探与字节解码封装 ===================== */

/**
 * 扫描 JPEG APP1 EXIF 段的 Orientation 标签（1 表示正常正向，2..8 表示存在旋转/镜像）。
 * 若为正常正向（1 或无 EXIF），上传 OBS 与嵌入 PDF 时可直接复用原始 JPG 字节，避免无谓有损重编码。
 */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    const segLen = view.getUint16(offset + 2, false);
    if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

    // APP1: Exif\0\0
    if (
      marker === 0xe1 &&
      segLen >= 14 &&
      bytes[offset + 4] === 0x45 &&
      bytes[offset + 5] === 0x78 &&
      bytes[offset + 6] === 0x69 &&
      bytes[offset + 7] === 0x66 &&
      bytes[offset + 8] === 0x00 &&
      bytes[offset + 9] === 0x00
    ) {
      const tiffStart = offset + 10;
      const littleEndian =
        bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49
          ? true
          : bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d
            ? false
            : null;
      if (littleEndian === null) return 1;
      const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
      const dirStart = tiffStart + ifdOffset;
      if (dirStart + 2 > offset + 2 + segLen) return 1;
      const entries = view.getUint16(dirStart, littleEndian);
      for (let i = 0; i < entries; i += 1) {
        const entryOff = dirStart + 2 + i * 12;
        if (entryOff + 12 > offset + 2 + segLen) break;
        const tag = view.getUint16(entryOff, littleEndian);
        if (tag === 0x0112) {
          const val = view.getUint16(entryOff + 8, littleEndian);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    }
    offset += 2 + segLen;
  }
  return 1;
}

export interface DecodedAuditedImage {
  audit: IdCardAuditResult;
  pixelWidth: number;
  pixelHeight: number;
  /** 若开启 normalizeJpeg 且原图存在非 1 的 EXIF Orientation 或非 JPEG 格式，返回摆正后的标准 RGB JPEG 字节；否则原样复用输入字节 */
  normalizedJpegBytes: Uint8Array;
}

async function encodeCanvasJpegAsync(
  canvas: HTMLCanvasElement,
  quality = 0.94,
): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
    });
    if (blob) {
      const buf = await blob.arrayBuffer();
      return new Uint8Array(buf);
    }
  }
  return dataUrlToBytes(canvas.toDataURL('image/jpeg', quality));
}

/**
 * 优先使用 createImageBitmap 在浏览器 C++ 后台线程完成图像解码（零主线程 Base64 拼接开销），
 * 不支持或异常时回退到 ObjectURL + HTMLImageElement。
 */
async function drawBytesToCanvas(
  bytes: Uint8Array,
  mime: string,
): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; w: number; h: number }> {
  const blob = new Blob([bytes as BlobPart], { type: mime });

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const w = Math.max(1, bitmap.width);
        const h = Math.max(1, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          canvas.width = 0;
          canvas.height = 0;
          throw new Error('无法创建图像稽核离屏画布');
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
        return { canvas, ctx, w, h };
      } finally {
        bitmap.close();
      }
    } catch {
      // 回退到 ObjectURL + HTMLImageElement 解码
    }
  }

  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解码失败，文件可能已损坏'));
      el.src = objUrl;
    });
    const w = Math.max(1, img.naturalWidth || img.width);
    const h = Math.max(1, img.naturalHeight || img.height);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error('无法创建图像稽核离屏画布');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { canvas, ctx, w, h };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * 轻量级本地 JPG EXIF Orientation 摆正（用于按需恢复已稽核过的卸载订单字节）：
 * - 99%+ 正常正向 JPG（EXIF Orientation <= 1）仅扫描头部数十字节后 0 拷贝直返，0 画布分配、0 像素稽核；
 * - 仅当存在旋转/镜像 EXIF 或非 JPEG 格式时才解码并异步重编为正向 JPEG。
 */
export async function normalizeJpegOrientationBytes(
  bytes: Uint8Array,
): Promise<{ normalizedJpegBytes: Uint8Array; pixelWidth?: number; pixelHeight?: number }> {
  const mime = detectImageMime(bytes);
  const isJpeg = mime === 'image/jpeg';
  const exifOrient = isJpeg ? readJpegExifOrientation(bytes) : 0;
  if (isJpeg && exifOrient <= 1) {
    return { normalizedJpegBytes: bytes };
  }
  const { canvas, w, h } = await drawBytesToCanvas(bytes, mime);
  try {
    const normalizedJpegBytes = await encodeCanvasJpegAsync(canvas, 0.94);
    return { normalizedJpegBytes, pixelWidth: w, pixelHeight: h };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 在浏览器离屏画布中单次硬件解码图像字节、完成四级漏斗稽核，并在需要时摆正 EXIF Orientation。
 * 遵循显存回收铁律：finally 块中强制将临时 Canvas 尺寸归零释放位图显存。
 */
export async function decodeAndAuditImageBytes(
  bytes: Uint8Array,
  options?: {
    mimeType?: string;
    referenceEmblemVec?: Float64Array | null;
    normalizeJpeg?: boolean;
  },
): Promise<DecodedAuditedImage> {
  const mime = options?.mimeType || detectImageMime(bytes);
  const { canvas, ctx, w, h } = await drawBytesToCanvas(bytes, mime);

  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const audit = auditIdCardRgba(imgData.data, w, h, {
      referenceEmblemVec: options?.referenceEmblemVec,
    });

    let normalizedJpegBytes = bytes;
    if (options?.normalizeJpeg) {
      const isJpeg = mime === 'image/jpeg';
      const exifOrient = isJpeg ? readJpegExifOrientation(bytes) : 0;
      if (!isJpeg || exifOrient > 1) {
        normalizedJpegBytes = await encodeCanvasJpegAsync(canvas, 0.94);
      }
    }

    return {
      audit,
      pixelWidth: w,
      pixelHeight: h,
      normalizedJpegBytes,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
