import type { ConnectionSettings, JsonRecord } from '../types/ipc';

export interface PicObsTarget {
  bucketName: string;
  objectName: string;
  ext8: string;
  picPath: string;
  isObsComposite: boolean;
  isBesdate: boolean;
  bucketOverridden: boolean;
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function highlightTextHtml(text: string, query: string): string {
  const safe = escapeHtml(text);
  const q = query.trim();
  if (!q) return safe;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return safe.replace(new RegExp(`(${escaped})`, 'gi'), '<mark class="hl">$1</mark>');
}

/**
 * 亮色高对比 JSON 语法高亮（可选带关键词高亮）。
 */
const MAX_HIGHLIGHT_CHARS = 32_000;

export function formatJsonHtml(value: unknown, query = ''): string {
  let raw: string;
  if (typeof value === 'string') {
    if (value.length > MAX_HIGHLIGHT_CHARS) {
      const snippet = value.slice(0, MAX_HIGHLIGHT_CHARS);
      return `${escapeHtml(snippet)}\n\n<span class="jm">...（全文共 ${value.length.toLocaleString()} 字符，为防止页面卡顿已截断预览，请点击「复制」查看完整内容）</span>`;
    }
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        raw = JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        raw = value;
      }
    } else {
      raw = value;
    }
  } else {
    try {
      raw = JSON.stringify(value, null, 2);
    } catch {
      raw = String(value ?? '');
    }
  }

  if (raw.length > MAX_HIGHLIGHT_CHARS) {
    const snippet = raw.slice(0, MAX_HIGHLIGHT_CHARS);
    return `${escapeHtml(snippet)}\n\n<span class="jm">...（格式化后共 ${raw.length.toLocaleString()} 字符，为防止页面卡顿已截断预览，请点击「复制」获取完整内容）</span>`;
  }

  const q = query.trim();
  if (q) {
    return highlightTextHtml(raw, q);
  }

  const safe = escapeHtml(raw);
  return safe.replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      let cls = 'jn';
      if (match.startsWith('"')) {
        cls = match.endsWith(':') ? 'jk' : 'js';
      } else if (/^(true|false|null)$/.test(match)) {
        cls = 'jb';
      }
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function stringToBase64Utf8(text: string): string {
  return uint8ArrayToBase64(new TextEncoder().encode(text));
}

export function base64ToUtf8String(base64: string): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(base64ToUint8Array(base64));
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 按原 npl-js 规则解析图片记录（WO_PIC_INFO）对应的 OBS 桶名、对象名和 ext8。
 */
export function resolvePicObsTarget(
  picRecord: JsonRecord,
  work: JsonRecord,
  settings: ConnectionSettings
): PicObsTarget {
  const picPath = String(picRecord.picPath ?? '').trim();
  if (!picPath) {
    throw new Error('图片记录缺少 picPath，无法确定 OBS 目标');
  }
  const bucketOverridden = settings.bucket.trim().length > 0;
  const isBesdate = picPath.startsWith('/besdate');

  if (picPath.includes('&')) {
    const idx = picPath.indexOf('&');
    const rawBucket = picPath.slice(0, idx).trim();
    const rawObject = picPath.slice(idx + 1).trim();
    if (!rawBucket || !rawObject || rawObject.includes('&')) {
      throw new Error('图片 picPath 格式无效，无法解析 OBS 桶与对象名');
    }
    return {
      bucketName: bucketOverridden ? settings.bucket.trim() : rawBucket,
      objectName: rawObject,
      ext8: '0',
      picPath,
      isObsComposite: true,
      isBesdate,
      bucketOverridden,
    };
  }

  const parts = picPath.replace(/\\/g, '/').split('/');
  const objectName = (parts[parts.length - 1] ?? '').trim();
  if (!objectName) {
    throw new Error('无法从 picPath 解析文件名');
  }
  const region = String(work.regionCode ?? '').trim();
  if (!bucketOverridden && !region) {
    throw new Error('工单缺少 regionCode，无法确定 OBS 桶');
  }
  const rawExt8 = String(work.ext8 ?? '').trim();
  return {
    bucketName: bucketOverridden ? settings.bucket.trim() : `receipt${region}`,
    objectName,
    ext8: rawExt8 || '0',
    picPath,
    isObsComposite: false,
    isBesdate,
    bucketOverridden,
  };
}

export function resolveWorkObsBucket(
  work: JsonRecord,
  settings: ConnectionSettings
): string {
  if (settings.bucket.trim()) return settings.bucket.trim();
  const region = String(work.regionCode ?? '').trim();
  if (!region) {
    throw new Error('工单缺少 regionCode，无法确定 OBS 桶名（可在设置中指定桶覆盖）');
  }
  return `receipt${region}`;
}

// ==================== 纯 TypeScript RFC 1321 MD5（32 位小写 hex） ====================

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i += 1) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

function leftRotate(x: number, c: number): number {
  return ((x << c) | (x >>> (32 - c))) >>> 0;
}

/**
 * 纯客户端 MD5 计算（支持字符串或 Uint8Array），返回 32 位小写 hex。
 * 甩单签字图片补传时对 picContent（Base64 字符串）调用 computeMd5Client(picContent)。
 */
export function computeMd5Client(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const origLen = data.length;
  const bitLen = origLen * 8;

  const padLen = ((origLen + 8) % 64 === 0 ? 0 : 64 - ((origLen + 8) % 64)) + 8;
  const totalLen = origLen + padLen;
  const padded = new Uint8Array(totalLen);
  padded.set(data);
  padded[origLen] = 0x80;

  const view = new DataView(padded.buffer);
  const lowBits = bitLen >>> 0;
  const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
  view.setUint32(totalLen - 8, lowBits, true);
  view.setUint32(totalLen - 4, highBits, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let j = 0; j < 16; j += 1) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i += 1) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + MD5_K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + leftRotate(F, MD5_S[i])) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);

  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}
