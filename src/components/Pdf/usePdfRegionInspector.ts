import { useCallback, useEffect, useRef, useState } from 'react';
import { extractErrorMessage, formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import { bytesToBase64, extractRegionAsPng, type CropRectNormalized } from '../../lib/pdfEngine';

export interface PdfRegionActionPayload {
  bytes: Uint8Array;
  pageIndex: number;
  rect: CropRectNormalized;
  label: string;
  pixelWidth?: number;
  pixelHeight?: number;
  sourceTitle: string;
}

export interface PdfRegionInspectState {
  open: boolean;
  loading: boolean;
  error: string | null;
  title: string;
  subtitle: string;
  dataUrl?: string;
  bytes?: Uint8Array;
  pixelWidth?: number;
  pixelHeight?: number;
  pageIndex?: number;
  rect?: CropRectNormalized;
  downloadFileName?: string;
}

/**
 * PDF 页面内嵌图片高清提取检视与 Base64 复制公共 Hook（供 BatchRepair、BatchCertPhoto 等 PDF 预览面板统一复用）。
 */
export function usePdfRegionInspector(showToast: (msg: string, isError?: boolean) => void) {
  const [inspectState, setInspectState] = useState<PdfRegionInspectState>({
    open: false,
    loading: false,
    error: null,
    title: '',
    subtitle: '',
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

  const closeInspect = useCallback(() => {
    inspectSeqRef.current += 1;
    // 关闭检视器瞬间清空数 MB 高清图像字节与 DataURL，彻底杜绝后台常驻滞留
    setInspectState({
      open: false,
      loading: false,
      error: null,
      title: '',
      subtitle: '',
      dataUrl: undefined,
      bytes: undefined,
    });
  }, []);

  const inspectRegion = useCallback((payload: PdfRegionActionPayload) => {
    const seq = ++inspectSeqRef.current;
    const safeName = sanitizeFileName(
      `${payload.label.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}_p${payload.pageIndex + 1}.png`,
      `p${payload.pageIndex + 1}.png`,
    );
    setInspectState({
      open: true,
      loading: true,
      error: null,
      title: payload.label,
      subtitle: payload.sourceTitle,
      pageIndex: payload.pageIndex,
      rect: payload.rect,
      pixelWidth: payload.pixelWidth,
      pixelHeight: payload.pixelHeight,
      downloadFileName: safeName,
    });

    void extractRegionAsPng(payload.bytes, payload.pageIndex + 1, payload.rect, {
      scale: 2.6,
      removeWhiteBg: false,
      includeDataUrl: false,
    })
      .then((extracted) => {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({
          ...prev,
          loading: false,
          dataUrl: undefined,
          bytes: extracted.pngBytes,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
        }));
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({
          ...prev,
          loading: false,
          error: extractErrorMessage(err),
        }));
      });
  }, []);

  const copyRegionBase64 = useCallback(
    (payload: PdfRegionActionPayload) => {
      void extractRegionAsPng(payload.bytes, payload.pageIndex + 1, payload.rect, {
        scale: 2.6,
        removeWhiteBg: false,
        includeDataUrl: false,
      })
        .then(async (extracted) => {
          await copyTextToClipboard(bytesToBase64(extracted.pngBytes));
          showToast(
            `已复制图片 Base64（${extracted.width}×${extracted.height} · ${formatByteSize(extracted.pngBytes.length)}）`,
          );
        })
        .catch((err) => {
          showToast(`复制图片 Base64 失败：${extractErrorMessage(err)}`, true);
        });
    },
    [showToast],
  );

  return {
    inspectState,
    inspectRegion,
    copyRegionBase64,
    closeInspect,
  };
}
