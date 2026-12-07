import { useCallback, useEffect, useRef, useState } from 'react';
import type { PdfDetectedImage } from '../../lib/pdfEngine';
import {
  clamp,
  commitEditorSnapshot,
  redoEditorHistory,
  rotateRect90Cw,
  undoEditorHistory,
} from './editorHelpers';
import type { EditorHistoryState, EditorOverlay, SelectedTargetNativeImg } from './types';

export interface UseOverlayDragAndKeysOptions {
  hasNewDoc: boolean;
  modalOpen: boolean;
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
  modalOpen,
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
  const [liveOverlays, setLiveOverlays] = useState<EditorOverlay[] | null>(null);
  const liveOverlaysRef = useRef<EditorOverlay[] | null>(null);
  const historyRef = useRef<EditorHistoryState>(history);
  historyRef.current = history;
  const dragMovedRef = useRef<boolean>(false);
  const dragStateRef = useRef<{
    mode: 'move' | 'resize';
    overlayId: string;
    startClientX: number;
    startClientY: number;
    origin: EditorOverlay;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const displayedOverlays = liveOverlays ?? history.present.overlays;

  const startOverlayDrag = useCallback(
    (e: React.PointerEvent, overlay: EditorOverlay, mode: 'move' | 'resize') => {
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
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, [history.present.overlays, setHistory]);

  const handleRotateTargetPage = useCallback(
    (idx: number) => {
      if (!hasNewDoc) return;
      // 顺时针旋转页面 90° 时，同步将同页已有补入叠层与纯白擦除遮罩坐标旋转到新视觉坐标系
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          overlays: prev.present.overlays.map((ov) =>
            ov.pageIndex === idx ? rotateRect90Cw(ov) : ov,
          ),
          erasedRegions: prev.present.erasedRegions.map((r) =>
            r.pageIndex === idx ? rotateRect90Cw(r) : r,
          ),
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
    if (historyRef.current.past.length === 0) return;
    setHistory((prev) => undoEditorHistory(prev));
    showToast('已撤销上一步 PDF 编辑操作');
  }, [setHistory, showToast]);

  const handleRedo = useCallback(() => {
    if (historyRef.current.future.length === 0) return;
    setHistory((prev) => redoEditorHistory(prev));
    showToast('已重做 PDF 编辑操作');
  }, [setHistory, showToast]);

  // 全局 PC 快捷键：弹窗打开时屏蔽底层快捷键；支持 Ctrl/⌘+Z、Ctrl/⌘+Shift+Z、Windows Ctrl+Y 及 Delete/Backspace
  useEffect(() => {
    if (modalOpen) return;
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

      const lower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && lower === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && lower === 'y') {
        e.preventDefault();
        handleRedo();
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
    modalOpen,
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
