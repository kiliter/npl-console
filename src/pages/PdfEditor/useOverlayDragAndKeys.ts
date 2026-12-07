import { useCallback, useEffect, useRef, useState } from 'react';
import type { PdfDetectedImage, PlacedOverlay } from '../../lib/pdfEngine';
import {
  clamp,
  commitEditorSnapshot,
  redoEditorHistory,
  undoEditorHistory,
} from './editorHelpers';
import type { EditorHistoryState, SelectedTargetNativeImg } from './types';

export interface UseOverlayDragAndKeysOptions {
  hasNewDoc: boolean;
  history: EditorHistoryState;
  setHistory: React.Dispatch<React.SetStateAction<EditorHistoryState>>;
  selectedOverlayId: string | null;
  setSelectedOverlayId: React.Dispatch<React.SetStateAction<string | null>>;
  selectedTargetNativeImg: SelectedTargetNativeImg | null;
  setSelectedTargetNativeImg: React.Dispatch<React.SetStateAction<SelectedTargetNativeImg | null>>;
  setActiveAssetId: React.Dispatch<React.SetStateAction<string | null>>;
  clearSourceSelection: () => void;
  onDeleteOverlay: (id: string) => void;
  onDeleteTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  newPaperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  showToast: (text: string, isError?: boolean) => void;
}

/**
 * 管理目标页补入叠加层的拖拽移动/缩放、单页旋转/复制、撤销/重做及 PC 全局快捷键。
 */
export function useOverlayDragAndKeys({
  hasNewDoc,
  history,
  setHistory,
  selectedOverlayId,
  setSelectedOverlayId,
  selectedTargetNativeImg,
  setSelectedTargetNativeImg,
  setActiveAssetId,
  clearSourceSelection,
  onDeleteOverlay,
  onDeleteTargetImage,
  newPaperRefs,
  showToast,
}: UseOverlayDragAndKeysOptions) {
  const [liveOverlays, setLiveOverlays] = useState<PlacedOverlay[] | null>(null);
  const liveOverlaysRef = useRef<PlacedOverlay[] | null>(null);
  const dragMovedRef = useRef<boolean>(false);
  const dragStateRef = useRef<{
    mode: 'move' | 'resize';
    overlayId: string;
    startClientX: number;
    startClientY: number;
    origin: PlacedOverlay;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const displayedOverlays = liveOverlays ?? history.present.overlays;

  const startOverlayDrag = useCallback(
    (e: React.PointerEvent, overlay: PlacedOverlay, mode: 'move' | 'resize') => {
      e.stopPropagation();
      e.preventDefault();
      const container = newPaperRefs.current.get(overlay.pageIndex);
      if (!container) return;
      const rect = container.getBoundingClientRect();
      setSelectedOverlayId(overlay.id);
      setActiveAssetId(overlay.assetId);
      liveOverlaysRef.current = history.present.overlays;
      dragMovedRef.current = false;
      setLiveOverlays(history.present.overlays);
      dragStateRef.current = {
        mode,
        overlayId: overlay.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origin: { ...overlay },
        containerWidth: Math.max(1, rect.width),
        containerHeight: Math.max(1, rect.height),
      };
    },
    [history.present.overlays, newPaperRefs, setSelectedOverlayId, setActiveAssetId],
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const deltaPxX = e.clientX - drag.startClientX;
      const deltaPxY = e.clientY - drag.startClientY;
      if (!dragMovedRef.current && Math.abs(deltaPxX) < 1 && Math.abs(deltaPxY) < 1) {
        return;
      }
      dragMovedRef.current = true;
      const dx = deltaPxX / drag.containerWidth;
      const dy = deltaPxY / drag.containerHeight;
      const baseList = liveOverlaysRef.current ?? history.present.overlays;
      const nextList = baseList.map((item) => {
        if (item.id !== drag.overlayId) return item;
        if (drag.mode === 'move') {
          return {
            ...item,
            x: clamp(drag.origin.x + dx, 0, 1 - item.width),
            y: clamp(drag.origin.y + dy, 0, 1 - item.height),
          };
        }
        return {
          ...item,
          width: clamp(drag.origin.width + dx, 0.04, 1 - drag.origin.x),
          height: clamp(drag.origin.height + dy, 0.025, 1 - drag.origin.y),
        };
      });
      liveOverlaysRef.current = nextList;
      setLiveOverlays(nextList);
    };

    const onUp = () => {
      if (!dragStateRef.current) return;
      const moved = dragMovedRef.current;
      const finalOverlays = liveOverlaysRef.current;
      dragStateRef.current = null;
      dragMovedRef.current = false;
      liveOverlaysRef.current = null;
      setLiveOverlays(null);
      if (moved && finalOverlays) {
        setHistory((prev) =>
          commitEditorSnapshot(prev, { ...prev.present, overlays: finalOverlays }),
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [history.present.overlays, setHistory]);

  const handleRotateTargetPage = useCallback(
    (idx: number) => {
      if (!hasNewDoc) return;
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          pageOps: [...prev.present.pageOps, { type: 'rotate', pageIndex: idx, deltaDegrees: 90 }],
        }),
      );
      showToast(`已将目标单据第 ${idx + 1} 页顺时针旋转 90°`);
    },
    [hasNewDoc, setHistory, showToast],
  );

  const handleDuplicateTargetPage = useCallback(
    (idx: number) => {
      if (!hasNewDoc) return;
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          overlays: prev.present.overlays.map((ov) =>
            ov.pageIndex > idx ? { ...ov, pageIndex: ov.pageIndex + 1 } : ov,
          ),
          erasedRegions: prev.present.erasedRegions.map((r) => {
            if (r.pageIndex <= idx) return r;
            const nextPageIndex = r.pageIndex + 1;
            const nextSourceId = r.sourceImageId
              ? r.sourceImageId.replace(/^p\d+-/, `p${nextPageIndex}-`)
              : undefined;
            return { ...r, pageIndex: nextPageIndex, sourceImageId: nextSourceId };
          }),
          pageOps: [...prev.present.pageOps, { type: 'duplicate', pageIndex: idx }],
        }),
      );
      showToast(`已复制目标单据第 ${idx + 1} 页至第 ${idx + 2} 页`);
    },
    [hasNewDoc, setHistory, showToast],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      showToast('已撤销上一步 PDF 编辑操作');
      return undoEditorHistory(prev);
    });
  }, [setHistory, showToast]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      showToast('已重做 PDF 编辑操作');
      return redoEditorHistory(prev);
    });
  }, [setHistory, showToast]);

  // 全局 PC 快捷键：Esc 清空选择、Ctrl/⌘+Z 撤销重做、Delete/Backspace 删除选中补入图或目标原生图
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (e.key === 'Escape') {
        clearSourceSelection();
        setSelectedOverlayId(null);
        setSelectedTargetNativeImg(null);
        return;
      }
      if (inInput) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedOverlayId) {
          e.preventDefault();
          onDeleteOverlay(selectedOverlayId);
        } else if (selectedTargetNativeImg) {
          e.preventDefault();
          onDeleteTargetImage(selectedTargetNativeImg.pageIndex, selectedTargetNativeImg.image);
          setSelectedTargetNativeImg(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    clearSourceSelection,
    setSelectedOverlayId,
    selectedTargetNativeImg,
    setSelectedTargetNativeImg,
    handleUndo,
    handleRedo,
    selectedOverlayId,
    onDeleteOverlay,
    onDeleteTargetImage,
  ]);

  return {
    displayedOverlays,
    startOverlayDrag,
    handleRotateTargetPage,
    handleDuplicateTargetPage,
    handleUndo,
    handleRedo,
  };
}
