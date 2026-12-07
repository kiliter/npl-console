/**
 * 跨桌面端平台工具（macOS / Windows 双端兼容）：
 * - 快捷键展示（⌘ vs Ctrl+）
 * - Windows / macOS 通用安全文件名清洗
 * - 带 execCommand 兜底的剪贴板写入
 */

export const IS_MAC: boolean = (() => {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
})();

/**
 * 按当前操作系统格式化修饰键快捷键提示：
 * - macOS: `⌘K` / `⌘C`
 * - Windows: `Ctrl+K` / `Ctrl+C`
 */
export function modShortcut(key: string): string {
  const normalized = key.trim();
  if (!normalized) return '';
  return IS_MAC ? `⌘${normalized}` : `Ctrl+${normalized}`;
}

const WIN_ILLEGAL_CHARS_RE = /[\\/:*?"<>|\x00-\x1f]+/g;
const WIN_RESERVED_BASE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_FILENAME_LENGTH = 180;

/**
 * 清洗导出/备份默认文件名，兼容 Windows NTFS 与 macOS APFS：
 * - 替换 Windows 非法字符与控制字符为 `_`
 * - 去除首尾空白与 Windows 禁止的尾随点/空格
 * - 规避 Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）
 * - 超长时在保留扩展名（<= 16 字符）的前提下截断主文件名
 */
export function sanitizeFileName(name: string, fallback = 'export'): string {
  const raw = String(name ?? '').trim();
  const baseFallback = (fallback || 'export')
    .replace(WIN_ILLEGAL_CHARS_RE, '_')
    .replace(/[. ]+$/g, '')
    .trim() || 'export';

  let cleaned = raw
    .replace(WIN_ILLEGAL_CHARS_RE, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');

  if (!cleaned) {
    cleaned = baseFallback;
  }

  // 拆分主文件名与扩展名（仅保留合理长度的扩展名）
  const lastDot = cleaned.lastIndexOf('.');
  const hasExt = lastDot > 0 && lastDot < cleaned.length - 1 && cleaned.length - lastDot <= 16;
  let stem = hasExt ? cleaned.slice(0, lastDot) : cleaned;
  const ext = hasExt ? cleaned.slice(lastDot).replace(/[^.\w-]+/g, '') : '';

  stem = stem.replace(/[\s.]+$/g, '').trim();
  if (!stem) {
    stem = baseFallback;
  }

  if (WIN_RESERVED_BASE_RE.test(stem)) {
    stem = `_${stem}`;
  }

  const maxStemLen = Math.max(8, MAX_FILENAME_LENGTH - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen).replace(/[\s.]+$/g, '');
  }

  return `${stem || baseFallback}${ext}`;
}

/**
 * 安全写入系统剪贴板：
 * 优先调用 `navigator.clipboard.writeText`，在 WebView2/WKWebView 权限受限或非安全上下文失败时
 * 自动降级到临时 `textarea` + `document.execCommand('copy')`。
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 降级尝试 execCommand('copy')
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    throw new Error('当前环境不支持剪贴板写入');
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const ok = document.execCommand('copy');
    if (!ok) {
      throw new Error('execCommand copy 返回 false');
    }
  } finally {
    document.body.removeChild(textarea);
    if (activeEl && activeEl.isConnected) {
      try {
        activeEl.focus({ preventScroll: true });
      } catch {
        // 忽略还原焦点异常
      }
    }
  }
}
