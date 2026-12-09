import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Modal, Segmented, Space, Spin, Tag, Tooltip } from 'antd';
import { Copy, Download, Maximize2, Palette, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useToastActions } from '../../store/appStore';
import { useContextMenu } from '../ContextMenu';
import { copyTextToClipboard, sanitizeFileName, saveBytesWithDialog } from '../../lib/ipc';
import {
  base64ToBytes,
  bytesToBase64,
  computeMd5Hex,
  computeSha256Hex,
  detectImageMime,
  type CropRectNormalized,
} from '../../lib/pdfEngine';
import { PdfImageMetaSidebar } from './PdfImageMetaSidebar';
import { clampPdfZoom, computeWheelZoomNext } from './PdfZoomControl';

export interface PdfImageInspectModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  /** 图片 Data URL（如 data:image/png;base64,...） */
  dataUrl?: string;
  /** 纯 Base64 字符串（若未传 dataUrl 会自动拼接；若未传 base64 会自动从 dataUrl 提取） */
  base64?: string;
  /** 可选原始图片字节（存在时优先用于精确体积与哈希计算） */
  bytes?: Uint8Array;
  mimeType?: string;
  pixelWidth?: number;
  pixelHeight?: number;
  byteSize?: number;
  /** 所在页（0-based） */
  pageIndex?: number;
  /** 所在页归一化坐标（0..1） */
  rect?: CropRectNormalized;
  /** 预计算 32 位小写 MD5（未传时自动计算） */
  md5?: string;
  /** 预计算 64 位小写 SHA-256（未传时自动异步计算） */
  sha256?: string;
  /** 提取加载态 */
  loading?: boolean;
  /** 提取错误信息 */
  error?: string | null;
  /** 保存 PNG 时的默认文件名 */
  downloadFileName?: string;
}

type CanvasBgMode = 'checker' | 'white' | 'gray';

const MIN_ZOOM = 50;
const MAX_ZOOM = 400;

const CHECKER_BG: React.CSSProperties = {
  backgroundColor: '#f8fafc',
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};

function parseDataUrl(url?: string): { mime?: string; base64?: string } {
  if (!url) return {};
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim());
  if (!match) return {};
  return { mime: match[1].toLowerCase(), base64: match[2].replace(/\s+/g, '') };
}

function clampZoom(v: number): number {
  return clampPdfZoom(v, MIN_ZOOM, MAX_ZOOM);
}

export const PdfImageInspectModal: React.FC<PdfImageInspectModalProps> = React.memo(
  ({
    open,
    onClose,
    title = '图片放大与元信息审验',
    subtitle,
    dataUrl,
    base64,
    bytes,
    mimeType,
    pixelWidth,
    pixelHeight,
    byteSize,
    pageIndex,
    rect,
    md5,
    sha256,
    loading = false,
    error = null,
    downloadFileName,
  }) => {
    const [zoom, setZoom] = useState(100);
    const [fitMode, setFitMode] = useState(true);
    const [bgMode, setBgMode] = useState<CanvasBgMode>('checker');
    const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
    const [computedSha256, setComputedSha256] = useState('');
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
    const [blobPreviewUrl, setBlobPreviewUrl] = useState<string>('');
    const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
    const panRafRef = useRef<number | null>(null);
    const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
    const copiedTimerRef = useRef<number | null>(null);
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();

    useEffect(() => {
      return () => {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
          copiedTimerRef.current = null;
        }
        if (panRafRef.current !== null) {
          cancelAnimationFrame(panRafRef.current);
          panRafRef.current = null;
        }
      };
    }, []);

    const resolved = useMemo(() => {
      if (!open) {
        return { bytes: undefined as Uint8Array | undefined, base64: '', dataUrl: '', mime: mimeType || 'image/png', byteSize: byteSize ?? 0, md5: md5 || '' };
      }
      const parsed = parseDataUrl(dataUrl);
      const cleanBase64 = (base64 ? base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '') : '') || parsed.base64 || '';
      let rawBytes = bytes;
      if (!rawBytes && cleanBase64) {
        try {
          rawBytes = base64ToBytes(cleanBase64);
        } catch {
          rawBytes = undefined;
        }
      }
      const finalBase64 = cleanBase64 || (rawBytes ? bytesToBase64(rawBytes) : '');
      const finalMime = mimeType || parsed.mime || (rawBytes ? detectImageMime(rawBytes) : 'image/png');
      const finalDataUrl = dataUrl || (finalBase64 ? `data:${finalMime};base64,${finalBase64}` : '');
      const finalByteSize = typeof byteSize === 'number' && byteSize >= 0 ? byteSize : rawBytes ? rawBytes.byteLength : 0;
      const finalMd5 = md5 || (rawBytes && rawBytes.byteLength > 0 ? computeMd5Hex(rawBytes) : '');
      return { bytes: rawBytes, base64: finalBase64, dataUrl: finalDataUrl, mime: finalMime, byteSize: finalByteSize, md5: finalMd5 };
    }, [open, bytes, dataUrl, base64, mimeType, byteSize, md5]);

    // 优先使用 ObjectURL 渲染 <img> 预览（严格在 useEffect 内配对 revoke，兼容 StrictMode 零泄漏）
    useEffect(() => {
      if (!open || !resolved.bytes || resolved.bytes.byteLength === 0) {
        setBlobPreviewUrl('');
        return;
      }
      const url = URL.createObjectURL(
        new Blob([resolved.bytes as BlobPart], { type: resolved.mime }),
      );
      setBlobPreviewUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }, [open, resolved.bytes, resolved.mime]);

    const previewImgSrc = blobPreviewUrl || resolved.dataUrl;

    useEffect(() => {
      if (!open) return;
      if (sha256) {
        setComputedSha256(sha256);
        return;
      }
      if (!resolved.bytes || resolved.bytes.byteLength === 0) {
        setComputedSha256('');
        return;
      }
      let cancelled = false;
      void computeSha256Hex(resolved.bytes)
        .then((hex) => { if (!cancelled) setComputedSha256(hex); })
        .catch(() => { if (!cancelled) setComputedSha256(''); });
      return () => { cancelled = true; };
    }, [open, sha256, resolved.bytes]);

    useEffect(() => {
      if (!open) return;
      setZoom(100);
      setFitMode(true);
      setPan({ x: 0, y: 0 });
      setNaturalSize(null);
      setCopiedKey(null);
    }, [open, resolved.dataUrl]);

    // 通过回调 ref 绑定的元素挂载非 passive 滚轮事件，复用 computeWheelZoomNext
    useEffect(() => {
      if (!open || !viewportEl) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        setFitMode(false);
        setZoom((prev) => computeWheelZoomNext(prev, e.deltaY, MIN_ZOOM, MAX_ZOOM, 15));
      };
      viewportEl.addEventListener('wheel', onWheel, { passive: false });
      return () => viewportEl.removeEventListener('wheel', onWheel);
    }, [open, viewportEl]);

    const handleCopy = useCallback(
      (key: string, text: string, label: string) => {
        if (!text) return;
        void copyTextToClipboard(text)
          .then(() => {
            setCopiedKey(key);
            showToast(`已复制${label}`);
            if (copiedTimerRef.current !== null) {
              window.clearTimeout(copiedTimerRef.current);
            }
            copiedTimerRef.current = window.setTimeout(() => {
              copiedTimerRef.current = null;
              setCopiedKey((prev) => (prev === key ? null : prev));
            }, 1600);
          })
          .catch(() => showToast(`复制${label}失败，请检查剪贴板权限`, true));
      },
      [showToast],
    );

    const fileExt = resolved.mime.includes('jpeg')
      ? 'jpg'
      : resolved.mime.includes('webp')
        ? 'webp'
        : 'png';

    const handleSavePng = useCallback(async () => {
      if (!resolved.base64) return;
      setSaving(true);
      try {
        const safeTitle = sanitizeFileName(title || 'pdf-image', 'pdf-image').slice(0, 36);
        const pagePart = typeof pageIndex === 'number' ? `_P${pageIndex + 1}` : '';
        const rawName = downloadFileName || `${safeTitle}${pagePart}.${fileExt}`;
        const name = sanitizeFileName(rawName, `pdf-image.${fileExt}`);
        const saved = await saveBytesWithDialog(name, resolved.base64, resolved.mime, [
          { name: '图片文件', extensions: [fileExt] },
        ]);
        if (saved) showToast(`已保存图片：${name}`);
      } catch (err) {
        showToast(`保存图片失败：${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setSaving(false);
      }
    }, [resolved.base64, resolved.mime, fileExt, title, pageIndex, downloadFileName, showToast]);

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (fitMode || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
      },
      [fitMode, pan.x, pan.y],
    );

    const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d) return;
      pendingPanRef.current = {
        x: d.origX + (e.clientX - d.startX),
        y: d.origY + (e.clientY - d.startY),
      };
      if (panRafRef.current === null) {
        panRafRef.current = requestAnimationFrame(() => {
          panRafRef.current = null;
          if (pendingPanRef.current) {
            setPan(pendingPanRef.current);
          }
        });
      }
    }, []);

    const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      dragRef.current = null;
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      if (pendingPanRef.current) {
        setPan(pendingPanRef.current);
        pendingPanRef.current = null;
      }
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // 忽略释放捕获异常
        }
      }
    }, []);

    const previewBgStyle: React.CSSProperties =
      bgMode === 'checker' ? CHECKER_BG : { backgroundColor: bgMode === 'white' ? '#ffffff' : '#e2e8f0' };

    return (
      <Modal
        open={open}
        onCancel={onClose}
        footer={null}
        width={980}
        centered
        destroyOnHidden
        styles={{ body: { padding: '12px 16px 16px' } }}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--ink)' }}>{title}</span>
            {typeof pageIndex === 'number' && (
              <Tag color="blue" style={{ margin: 0, fontWeight: 600 }}>第 {pageIndex + 1} 页</Tag>
            )}
            {subtitle && (
              <span style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {subtitle}
              </span>
            )}
          </div>
        }
      >
        {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 10 }} />}

        <div style={{ display: 'flex', gap: 14, height: 540, minHeight: 420 }}>
          {/* 左侧大图预览区 */}
          <div
            style={{
              flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column',
              border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', background: 'var(--bg-panel-solid)',
            }}
          >
            <div
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                padding: '6px 10px', borderBottom: '1px solid var(--line)', background: 'var(--bg-subtle)', flexWrap: 'nowrap',
              }}
            >
              <Space size={4}>
                <Tooltip title="缩小">
                  <Button size="small" icon={<ZoomOut size={13} />} disabled={!resolved.dataUrl || zoom <= MIN_ZOOM}
                    onClick={() => { setFitMode(false); setZoom((z) => clampZoom(z - 25)); }} />
                </Tooltip>
                <span className="mono" style={{ minWidth: 46, textAlign: 'center', fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
                  {fitMode ? '适配' : `${zoom}%`}
                </span>
                <Tooltip title="放大">
                  <Button size="small" icon={<ZoomIn size={13} />} disabled={!resolved.dataUrl || zoom >= MAX_ZOOM}
                    onClick={() => { setFitMode(false); setZoom((z) => clampZoom(z + 25)); }} />
                </Tooltip>
                <Button size="small" type={!fitMode && zoom === 100 ? 'primary' : 'default'} disabled={!resolved.dataUrl}
                  onClick={() => { setFitMode(false); setZoom(100); setPan({ x: 0, y: 0 }); }}>
                  1:1
                </Button>
                <Tooltip title="自适应窗口">
                  <Button size="small" type={fitMode ? 'primary' : 'default'} icon={<Maximize2 size={12} />} disabled={!resolved.dataUrl}
                    onClick={() => { setFitMode(true); setZoom(100); setPan({ x: 0, y: 0 }); }}>
                    适配
                  </Button>
                </Tooltip>
                {!fitMode && (pan.x !== 0 || pan.y !== 0) && (
                  <Tooltip title="重置平移">
                    <Button size="small" icon={<RotateCcw size={12} />} onClick={() => setPan({ x: 0, y: 0 })} />
                  </Tooltip>
                )}
              </Space>

              <Space size={6}>
                <Segmented size="small" value={bgMode} onChange={(v) => setBgMode(v as CanvasBgMode)}
                  options={[{ label: '棋盘', value: 'checker' }, { label: '纯白', value: 'white' }, { label: '浅灰', value: 'gray' }]} />
                <Button size="small" type="primary" icon={<Download size={13} />} loading={saving}
                  disabled={!resolved.base64} onClick={() => void handleSavePng()}>
                  保存 {fileExt.toUpperCase()}
                </Button>
              </Space>
            </div>

            <div
              ref={setViewportEl}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onContextMenu={(e) => {
                if (!resolved.dataUrl) return;
                showContextMenu(e, [
                  { type: 'header', label: `${title} (${fitMode ? '适配' : `${zoom}%`})` },
                  {
                    key: 'zoom-in',
                    label: '放大 (+25%)',
                    icon: <ZoomIn size={13} />,
                    disabled: zoom >= MAX_ZOOM,
                    onClick: () => {
                      setFitMode(false);
                      setZoom((z) => clampZoom(z + 25));
                    },
                  },
                  {
                    key: 'zoom-out',
                    label: '缩小 (-25%)',
                    icon: <ZoomOut size={13} />,
                    disabled: zoom <= MIN_ZOOM,
                    onClick: () => {
                      setFitMode(false);
                      setZoom((z) => clampZoom(z - 25));
                    },
                  },
                  {
                    key: 'zoom-100',
                    label: '原始尺寸 1:1 (100%)',
                    onClick: () => {
                      setFitMode(false);
                      setZoom(100);
                      setPan({ x: 0, y: 0 });
                    },
                  },
                  {
                    key: 'fit',
                    label: '自适应窗口',
                    icon: <Maximize2 size={13} />,
                    onClick: () => {
                      setFitMode(true);
                      setZoom(100);
                      setPan({ x: 0, y: 0 });
                    },
                  },
                  {
                    key: 'bg-sub',
                    label: '切换预览底色',
                    icon: <Palette size={13} />,
                    children: [
                      {
                        key: 'bg-checker',
                        label: '棋盘格（透明通道）',
                        checked: bgMode === 'checker',
                        onClick: () => setBgMode('checker'),
                      },
                      {
                        key: 'bg-white',
                        label: '纯白底色',
                        checked: bgMode === 'white',
                        onClick: () => setBgMode('white'),
                      },
                      {
                        key: 'bg-gray',
                        label: '浅灰底色',
                        checked: bgMode === 'gray',
                        onClick: () => setBgMode('gray'),
                      },
                    ],
                  },
                  { type: 'divider' },
                  {
                    key: 'copy-b64',
                    label: '复制纯 Base64',
                    icon: <Copy size={13} />,
                    disabled: !resolved.base64,
                    onClick: () => handleCopy('base64', resolved.base64, '纯 Base64'),
                  },
                  {
                    key: 'copy-dataurl',
                    label: '复制完整 Data URL',
                    icon: <Copy size={13} />,
                    disabled: !resolved.dataUrl,
                    onClick: () => handleCopy('dataUrl', resolved.dataUrl, 'Data URL'),
                  },
                  resolved.md5
                    ? {
                        key: 'copy-md5',
                        label: '复制 32 位 MD5',
                        icon: <Copy size={13} />,
                        onClick: () => handleCopy('md5', resolved.md5, 'MD5'),
                      }
                    : null,
                  { type: 'divider' },
                  {
                    key: 'save-png',
                    label: '保存图片到本地…',
                    icon: <Download size={13} />,
                    disabled: !resolved.base64 || saving,
                    onClick: () => void handleSavePng(),
                  },
                ]);
              }}
              onDoubleClick={() => {
                const next = !fitMode;
                setFitMode(next);
                setZoom(next ? 100 : 150);
                setPan({ x: 0, y: 0 });
              }}
              style={{
                flex: 1, position: 'relative', overflow: 'hidden', display: 'flex',
                alignItems: 'center', justifyContent: 'center', userSelect: 'none',
                cursor: fitMode ? 'zoom-in' : 'grab', ...previewBgStyle,
              }}
            >
              {loading ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <Spin />
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>正在提取高清图像...</span>
                </div>
              ) : previewImgSrc ? (
                <img
                  src={previewImgSrc}
                  alt={title}
                  draggable={false}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                    }
                  }}
                  style={
                    fitMode
                      ? { maxWidth: '94%', maxHeight: '94%', objectFit: 'contain', boxShadow: '0 4px 16px rgba(15, 23, 42, 0.12)', borderRadius: 2 }
                      : { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`, transformOrigin: 'center center', boxShadow: '0 4px 16px rgba(15, 23, 42, 0.12)', borderRadius: 2 }
                  }
                />
              ) : (
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>暂无可预览图像数据</span>
              )}

              <div
                style={{
                  position: 'absolute', right: 8, bottom: 6, fontSize: 11, color: 'var(--muted)',
                  background: 'rgba(255, 255, 255, 0.88)', border: '1px solid var(--line)', borderRadius: 4,
                  padding: '1px 6px', pointerEvents: 'none',
                }}
              >
                滚轮缩放 · 双击切换 · 放大后可拖拽
              </div>
            </div>
          </div>

          <PdfImageMetaSidebar
            displayW={naturalSize?.w ?? pixelWidth ?? 0}
            displayH={naturalSize?.h ?? pixelHeight ?? 0}
            byteSize={resolved.byteSize}
            mime={resolved.mime}
            pageIndex={pageIndex}
            rect={rect}
            md5={resolved.md5}
            sha256={computedSha256}
            base64={resolved.base64}
            dataUrl={resolved.dataUrl}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      </Modal>
    );
  },
);

PdfImageInspectModal.displayName = 'PdfImageInspectModal';
export default PdfImageInspectModal;
