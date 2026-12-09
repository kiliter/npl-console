import { useCallback, useEffect, useRef, useState } from 'react';
import { extractErrorMessage } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import {
  bytesToBase64,
  computeMd5Hex,
  extractRegionAsPng,
  type PdfDetectedImage,
  type PlacedOverlay,
} from '../../lib/pdfEngine';
import type { InspectImageState, SharedMaterial } from './types';

export interface UseEditorImageInspectOptions {
  oldBytes: Uint8Array | null;
  newBytes: Uint8Array | null;
  showToast: (text: string, isError?: boolean) => void;
}

/**
 * 统一驱动单据修复页内所有图片（共享素材、目标补入叠加图、左右两侧任意 PDF 内嵌图）的
 * 放大审验弹窗与一键复制 Base64 能力。
 */
export function useEditorImageInspect({
  oldBytes,
  newBytes,
  showToast,
}: UseEditorImageInspectOptions) {
  const [inspectState, setInspectState] = useState<InspectImageState>({
    open: false,
    title: '',
  });
  const inspectSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inspectSeqRef.current += 1;
    };
  }, []);

  const handleCloseInspect = useCallback(() => {
    inspectSeqRef.current += 1;
    // 关闭检视器瞬间清空高清图像字节与 DataURL，杜绝大对象滞留
    setInspectState({
      open: false,
      title: '',
      dataUrl: undefined,
      bytes: undefined,
      error: null,
      loading: false,
    });
  }, []);

  const handleInspectMaterial = useCallback((asset: SharedMaterial) => {
    inspectSeqRef.current += 1;
    setInspectState({
      open: true,
      title: asset.label,
      subtitle:
        asset.sourcePageIndex !== undefined
          ? `共享素材 · 来源老单 P${asset.sourcePageIndex + 1}`
          : '共享素材 · 本地导入',
      bytes: asset.pngBytes,
      mimeType: 'image/png',
      pixelWidth: asset.width,
      pixelHeight: asset.height,
      byteSize: asset.pngBytes.length,
      pageIndex: asset.sourcePageIndex,
      rect: asset.sourceRect,
      md5: asset.contentHash ?? computeMd5Hex(asset.pngBytes),
      loading: false,
      error: null,
    });
  }, []);

  const handleInspectOverlay = useCallback((ov: PlacedOverlay) => {
    inspectSeqRef.current += 1;
    setInspectState({
      open: true,
      title: ov.label,
      subtitle: `目标新单补入图层 · 第 ${ov.pageIndex + 1} 页`,
      bytes: ov.pngBytes,
      mimeType: 'image/png',
      byteSize: ov.pngBytes.length,
      pageIndex: ov.pageIndex,
      rect: { x: ov.x, y: ov.y, width: ov.width, height: ov.height },
      md5: computeMd5Hex(ov.pngBytes),
      loading: false,
      error: null,
    });
  }, []);

  const handleInspectPdfImage = useCallback(
    async (side: 'old' | 'new', pageIndex: number, image: PdfDetectedImage) => {
      const pdfBytes = side === 'old' ? oldBytes : newBytes;
      if (!pdfBytes) return;
      const seq = ++inspectSeqRef.current;
      const sideTitle = side === 'old' ? '来源老单' : '目标新单';
      setInspectState({
        open: true,
        title: `${sideTitle} P${pageIndex + 1} · ${image.label}`,
        subtitle: `${sideTitle} PDF 内嵌图 · 原始标注 ${image.pixelWidth}×${image.pixelHeight}`,
        pageIndex,
        rect: image.rect,
        loading: true,
        error: null,
      });
      try {
        const res = await extractRegionAsPng(pdfBytes, pageIndex + 1, image.rect, {
          scale: 2.5,
          removeWhiteBg: false,
          includeDataUrl: false,
        });
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState({
          open: true,
          title: `${sideTitle} P${pageIndex + 1} · ${image.label}`,
          subtitle: `${sideTitle} PDF 内嵌图 · 第 ${pageIndex + 1} 页`,
          bytes: res.pngBytes,
          mimeType: 'image/png',
          pixelWidth: res.width,
          pixelHeight: res.height,
          byteSize: res.pngBytes.length,
          pageIndex,
          rect: image.rect,
          md5: computeMd5Hex(res.pngBytes),
          loading: false,
          error: null,
        });
      } catch (err) {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({
          ...prev,
          loading: false,
          error: `提取图片失败：${extractErrorMessage(err)}`,
        }));
      }
    },
    [oldBytes, newBytes],
  );

  const handleCopyPdfImageBase64 = useCallback(
    async (side: 'old' | 'new', pageIndex: number, image: PdfDetectedImage) => {
      const pdfBytes = side === 'old' ? oldBytes : newBytes;
      if (!pdfBytes) return;
      try {
        const res = await extractRegionAsPng(pdfBytes, pageIndex + 1, image.rect, {
          scale: 2.5,
          removeWhiteBg: false,
          includeDataUrl: false,
        });
        const b64 = bytesToBase64(res.pngBytes);
        await copyTextToClipboard(b64);
        showToast(`已复制「P${pageIndex + 1} · ${image.label}」Base64（${b64.length} 字符）`);
      } catch (err) {
        showToast(`复制 Base64 失败：${extractErrorMessage(err)}`, true);
      }
    },
    [oldBytes, newBytes, showToast],
  );

  return {
    inspectState,
    handleCloseInspect,
    handleInspectMaterial,
    handleInspectOverlay,
    handleInspectPdfImage,
    handleCopyPdfImageBase64,
  };
}
