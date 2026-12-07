import type { ConnectionSettings, JsonRecord } from '../types/ipc';
import { computeMd5Hex } from './pdf/utils';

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
  const raw = String(text ?? '');
  const q = query.trim();
  if (!q) return escapeHtml(raw);
  const escapedQuery = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escapedQuery, 'gi');
  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      out += escapeHtml(raw.slice(lastIndex, match.index));
    }
    out += `<mark class="hl">${escapeHtml(match[0])}</mark>`;
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    out += escapeHtml(raw.slice(lastIndex));
  }
  return out;
}

/**
 * 亮色高对比 JSON 语法高亮（可选带关键词高亮）。
 */
const MAX_HIGHLIGHT_CHARS = 32_000;

export function formatJsonHtml(value: unknown, query = ''): string {
  const q = query.trim();
  let raw: string;
  if (typeof value === 'string') {
    if (value.length > MAX_HIGHLIGHT_CHARS) {
      const snippet = value.slice(0, MAX_HIGHLIGHT_CHARS);
      const body = q ? highlightTextHtml(snippet, q) : escapeHtml(snippet);
      return `${body}\n\n<span class="jm">...（全文共 ${value.length.toLocaleString()} 字符，为防止页面卡顿已截断预览，请点击「复制」查看完整内容）</span>`;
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
    const body = q ? highlightTextHtml(snippet, q) : escapeHtml(snippet);
    return `${body}\n\n<span class="jm">...（格式化后共 ${raw.length.toLocaleString()} 字符，为防止页面卡顿已截断预览，请点击「复制」获取完整内容）</span>`;
  }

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

// ==================== RFC 1321 MD5（复用 pdf/utils.ts 统一实现） ====================

/**
 * 纯客户端 MD5 计算（支持字符串或 Uint8Array），返回 32 位小写 hex。
 * 甩单签字图片补传时对 picContent（Base64 字符串）调用 computeMd5Client(picContent)。
 */
export function computeMd5Client(input: string | Uint8Array): string {
  return computeMd5Hex(input);
}
