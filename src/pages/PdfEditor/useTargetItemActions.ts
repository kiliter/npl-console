import { useCallback, useRef } from 'react';
import { extractErrorMessage } from '../../lib/ipc';
import {
  processImageBytesToPng,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import { clamp, commitEditorSnapshot, flipPngHorizontally } from './editorHelpers';
import type { EditorErasedRegion, EditorHistoryState, EditorOverlay, SharedMaterial } from './types';

export interface UseTargetItemActionsOptions {
  assets: SharedMaterial[];
  overlays: EditorOverlay[];
  setHistory: React.Dispatch<React.SetStateAction<EditorHistoryState>>;
  setSelectedOverlayId: React.Dispatch<React.SetStateAction<string | null>>;
  onToggleAssetWhiteBg: (assetId: string, nextFlag: boolean) => Promise<void>;
  showToast: (text: string, isError?: boolean) => void;
}

/**
 * 封装右侧目标新单据上针对补入叠加层与目标原生图片的单体操作：
 * 水平镜像、复制一份、切换透明去背、删除补入图、删除目标原生图、恢复擦除原图。
 */
export function useTargetItemActions({
  assets,
  overlays,
  setHistory,
  setSelectedOverlayId,
  onToggleAssetWhiteBg,
  showToast,
}: UseTargetItemActionsOptions) {
  const assetsRef = useRef<SharedMaterial[]>(assets);
  assetsRef.current = assets;
  const overlaysRef = useRef<EditorOverlay[]>(overlays);
  overlaysRef.current = overlays;

  const handleFlipOverlayHorizontal = useCallback(
    async (overlayId: string) => {
      const target = overlaysRef.current.find((o) => o.id === overlayId);
      if (!target) return;
      try {
        const flipped = await flipPngHorizontally(target.pngBytes);
        setHistory((prev) =>
          commitEditorSnapshot(prev, {
            ...prev.present,
            overlays: prev.present.overlays.map((o) =>
              o.id === overlayId
                ? {
                    ...o,
                    pngBytes: flipped.pngBytes,
                    dataUrl: flipped.dataUrl,
                    flippedH: !o.flippedH,
                  }
                : o,
            ),
          }),
        );
        showToast(`已对「${target.label}」执行水平镜像`);
      } catch (err) {
        showToast(extractErrorMessage(err), true);
      }
    },
    [setHistory, showToast],
  );

  const handleDuplicateOverlay = useCallback(
    (overlayId: string) => {
      const target = overlaysRef.current.find((o) => o.id === overlayId);
      if (!target) return;
      const copy: EditorOverlay = {
        ...target,
        id: `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        x: clamp(target.x + 0.025, 0.01, Math.max(0.01, 1 - target.width - 0.01)),
        y: clamp(target.y + 0.025, 0.01, Math.max(0.01, 1 - target.height - 0.01)),
      };
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          overlays: [...prev.present.overlays, copy],
        }),
      );
      setSelectedOverlayId(copy.id);
      showToast(`已复制补入图「${target.label}」`);
    },
    [setHistory, setSelectedOverlayId, showToast],
  );

  const handleToggleOverlayWhiteBg = useCallback(
    (ov: EditorOverlay) => {
      const linked = assetsRef.current.find((a) => a.id === ov.assetId);
      if (linked) {
        void onToggleAssetWhiteBg(linked.id, !linked.removeWhiteBg);
        return;
      }
      // 共享素材已被删除时，依据叠层独立 rawBytes 与 flippedH 实现双向去背切换
      const nextFlag = !ov.removeWhiteBg;
      const baseBytes = ov.rawBytes ?? ov.pngBytes;
      void (async () => {
        try {
          const processed = await processImageBytesToPng(baseBytes, nextFlag);
          const applied = ov.flippedH
            ? await flipPngHorizontally(processed.pngBytes)
            : processed;
          setHistory((prev) =>
            commitEditorSnapshot(prev, {
              ...prev.present,
              overlays: prev.present.overlays.map((item) =>
                item.id === ov.id
                  ? {
                      ...item,
                      pngBytes: applied.pngBytes,
                      dataUrl: applied.dataUrl,
                      rawBytes: baseBytes,
                      removeWhiteBg: nextFlag,
                    }
                  : item,
              ),
            }),
          );
          showToast(nextFlag ? '已对该补入图应用透明去背' : '已恢复该补入图原始底色');
        } catch (err) {
          showToast(`切换透明去背失败：${extractErrorMessage(err)}`, true);
        }
      })();
    },
    [onToggleAssetWhiteBg, setHistory, showToast],
  );

  const handleDeleteOverlay = useCallback(
    (id: string) => {
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          overlays: prev.present.overlays.filter((ov) => ov.id !== id),
        }),
      );
      setSelectedOverlayId((cur) => (cur === id ? null : cur));
    },
    [setHistory, setSelectedOverlayId],
  );

  const handleDeleteTargetImage = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => {
      setHistory((prev) => {
        const exists = prev.present.erasedRegions.some(
          (r) => r.pageIndex === pageIndex && r.sourceImageId === image.id,
        );
        if (exists) return prev;
        const region: EditorErasedRegion = {
          id: `erase-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          pageIndex,
          x: image.rect.x,
          y: image.rect.y,
          width: image.rect.width,
          height: image.rect.height,
          label: `P${pageIndex + 1} · ${image.label}`,
          sourceImageId: image.id,
        };
        return commitEditorSnapshot(prev, {
          ...prev.present,
          erasedRegions: [...prev.present.erasedRegions, region],
        });
      });
      showToast(`已删除右侧 P${pageIndex + 1}「${image.label}」（可 Ctrl/⌘+Z 撤销或悬停白区恢复）`);
    },
    [setHistory, showToast],
  );

  const handleRestoreErasedRegion = useCallback(
    (regionId: string) => {
      setHistory((prev) => {
        const target = prev.present.erasedRegions.find((r) => r.id === regionId);
        if (!target) return prev;
        return commitEditorSnapshot(prev, {
          ...prev.present,
          erasedRegions: prev.present.erasedRegions.filter((r) => r.id !== regionId),
        });
      });
      showToast('已恢复被删除的目标原图');
    },
    [setHistory, showToast],
  );

  const handleRestorePageErasedRegions = useCallback(
    (pageIndex: number) => {
      setHistory((prev) => {
        const hasAny = prev.present.erasedRegions.some((r) => r.pageIndex === pageIndex);
        if (!hasAny) return prev;
        return commitEditorSnapshot(prev, {
          ...prev.present,
          erasedRegions: prev.present.erasedRegions.filter((r) => r.pageIndex !== pageIndex),
        });
      });
      showToast(`已恢复第 ${pageIndex + 1} 页全部被删除的目标原图`);
    },
    [setHistory, showToast],
  );

  return {
    handleFlipOverlayHorizontal,
    handleDuplicateOverlay,
    handleToggleOverlayWhiteBg,
    handleDeleteOverlay,
    handleDeleteTargetImage,
    handleRestoreErasedRegion,
    handleRestorePageErasedRegions,
  };
}
