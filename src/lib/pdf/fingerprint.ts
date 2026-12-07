/* ===================== 64×16 标题图像指纹匹配（1:1 移植 page_kind.dart） ===================== */

const FINGERPRINT_COLUMNS = 64;
const FINGERPRINT_ROWS = 16;

/** 判定为“业务受理单”标题的最低相似度（Jaccard 交并比）。 */
export const ACCEPTANCE_TITLE_THRESHOLD = 0.65;

/** “业务受理单”标题模板（64×16，每行 16 位十六进制，与 page_kind.dart 1:1 一致）。 */
const ACCEPTANCE_TITLE_TEMPLATE: readonly string[] = [
  '0980600078000118',
  '0d80fc0ff83fc198',
  '0d80fe1ff9ffe1f4',
  '0d81ec0d39fbc7fe',
  'cdb1fc0df0dfc7fe',
  '4db3381ff8dfc7fe',
  '6df27c1ffdfbc7fe',
  '7de0ff3039ffc66e',
  '3de3f7fff0dfc7fe',
  '3dc7ff8ff0cfc7fc',
  '3dc1fe03e0ffcfff',
  '1d806603c0ffffff',
  '0d906603c3c30060',
  'fff8fe07f99fe060',
  'fffb9c1e7c3fe060',
  '00030c38183fe060',
];
const ACCEPTANCE_TITLE_ASPECT = 5.071;

function decodeTemplateBits(rows: readonly string[]): Uint8Array {
  const bits = new Uint8Array(FINGERPRINT_COLUMNS * FINGERPRINT_ROWS);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let col = 0; col < FINGERPRINT_COLUMNS; col++) {
      const nibble = parseInt(row[col >> 2], 16);
      bits[r * FINGERPRINT_COLUMNS + col] = (nibble >> (3 - (col & 3))) & 1;
    }
  }
  return bits;
}

const ACCEPTANCE_TITLE_BITS = decodeTemplateBits(ACCEPTANCE_TITLE_TEMPLATE);

export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    // 对应 Dart bgraToGray: (B * 29 + G * 150 + R * 77) >> 8
    gray[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return gray;
}

function rowSegments(
  gray: Uint8Array,
  width: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): Array<{ top: number; bottom: number }> {
  const inked = (y: number): boolean => {
    let n = 0;
    const rowOffset = y * width;
    for (let x = left; x <= right; x++) {
      if (gray[rowOffset + x] < 140 && ++n >= 2) return true;
    }
    return false;
  };

  const segments: Array<{ top: number; bottom: number }> = [];
  let start: number | null = null;
  let end = 0;
  let gap = 0;
  for (let y = top; y <= bottom; y++) {
    if (inked(y)) {
      if (start === null) start = y;
      end = y;
      gap = 0;
    } else if (start !== null && ++gap > 3) {
      segments.push({ top: start, bottom: end });
      start = null;
    }
  }
  if (start !== null) segments.push({ top: start, bottom: end });
  return segments;
}

function columnRuns(
  gray: Uint8Array,
  width: number,
  from: number,
  to: number,
  top: number,
  bottom: number,
): Array<{ left: number; right: number }> {
  const limit = Math.max(4, Math.floor((bottom - top + 1) / 3));
  const runs: Array<{ left: number; right: number }> = [];
  let left: number | null = null;
  let right = 0;
  let gap = 0;
  for (let x = from; x <= to; x++) {
    let ink = false;
    for (let y = top; y <= bottom; y++) {
      if (gray[y * width + x] < 140) {
        ink = true;
        break;
      }
    }
    if (ink) {
      if (left === null) left = x;
      right = x;
      gap = 0;
    } else if (left !== null && ++gap > limit) {
      runs.push({ left, right });
      left = null;
    }
  }
  if (left !== null) runs.push({ left, right });
  return runs;
}

function buildFingerprintGrid(
  gray: Uint8Array,
  width: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): { bits: Uint8Array; aspect: number } {
  const w = right - left + 1;
  const h = bottom - top + 1;
  const bits = new Uint8Array(FINGERPRINT_COLUMNS * FINGERPRINT_ROWS);
  for (let row = 0; row < FINGERPRINT_ROWS; row++) {
    const y0 = top + Math.floor((row * h) / FINGERPRINT_ROWS);
    const y1 = top + Math.ceil(((row + 1) * h) / FINGERPRINT_ROWS);
    for (let col = 0; col < FINGERPRINT_COLUMNS; col++) {
      const x0 = left + Math.floor((col * w) / FINGERPRINT_COLUMNS);
      const x1 = left + Math.ceil(((col + 1) * w) / FINGERPRINT_COLUMNS);
      let ink = 0;
      let total = 0;
      for (let y = y0; y < y1 && y <= bottom; y++) {
        const rowOffset = y * width;
        for (let x = x0; x < x1 && x <= right; x++) {
          total++;
          if (gray[rowOffset + x] < 140) ink++;
        }
      }
      bits[row * FINGERPRINT_COLUMNS + col] = total > 0 && ink / total > 0.25 ? 1 : 0;
    }
  }
  return { bits, aspect: w / h };
}

function fingerprintJaccardSimilarity(a: Uint8Array, b: Uint8Array): number {
  let both = 0;
  let any = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] !== 0;
    const bi = b[i] !== 0;
    if (ai && bi) both++;
    if (ai || bi) any++;
  }
  return any === 0 ? 0 : both / any;
}

/**
 * 标题区域灰度渲染图是否为“业务受理单”标题（64×16 模板 + Jaccard >= 0.65，1:1 对齐 page_kind.dart）。
 */
export function matchesAcceptanceTitle(gray: Uint8Array, width: number, height: number): boolean {
  if (width <= 0 || height <= 0 || ACCEPTANCE_TITLE_TEMPLATE.length === 0) return false;

  const candidates: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const split = (left: number, right: number, top: number, bottom: number, depth: number): void => {
    for (const row of rowSegments(gray, width, left, right, top, bottom)) {
      if (row.bottom - row.top + 1 < 8) continue;
      for (const run of columnRuns(gray, width, left, right, row.top, row.bottom)) {
        if (run.right - run.left < 8) continue;
        const rows = rowSegments(gray, width, run.left, run.right, row.top, row.bottom);
        if (rows.length > 1 && depth < 3) {
          split(run.left, run.right, row.top, row.bottom, depth + 1);
        } else if (rows.length > 0) {
          const rTop = rows[0].top;
          const rBottom = rows[rows.length - 1].bottom;
          if (rBottom - rTop + 1 >= 8) {
            candidates.push({ left: run.left, right: run.right, top: rTop, bottom: rBottom });
          }
        }
      }
    }
  };

  split(0, width - 1, 0, height - 1, 0);

  for (const c of candidates) {
    const aspect = (c.right - c.left + 1) / (c.bottom - c.top + 1);
    if (Math.abs(aspect / ACCEPTANCE_TITLE_ASPECT - 1) > 0.25) continue;
    const grid = buildFingerprintGrid(gray, width, c.left, c.right, c.top, c.bottom);
    if (fingerprintJaccardSimilarity(grid.bits, ACCEPTANCE_TITLE_BITS) >= ACCEPTANCE_TITLE_THRESHOLD) {
      return true;
    }
  }
  return false;
}
