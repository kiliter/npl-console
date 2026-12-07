import { useCallback, useEffect, useRef, useState } from 'react';
import { extractErrorMessage } from '../../lib/ipc';
import {
  computeMd5Hex,
  processImageBytesToPng,
  type AutoFillSuggestion,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import { clamp, commitEditorSnapshot, flipPngHorizontally } from './editorHelpers';
import { runBatchExtraction, type ExtractBatchItem } from './extractHelpers';
import { useTargetItemActions } from './useTargetItemActions';
import type {
  EditorHistoryState,
  EditorOverlay,
  LoadedPdfDoc,
  SelectedSourceImg,
  SharedMaterial,
} from './types';

export interface UseEditorOverlayOpsOptions {
  oldDoc: LoadedPdfDoc | null;
  newDoc: LoadedPdfDoc | null;
  workingTargetBytes: Uint8Array | null;
  workingTargetPages: PdfAnalyzedPage[];
  workingTargetToken: number;
  newPage: number;
  history: EditorHistoryState;
  setHistory: React.Dispatch<React.SetStateAction<EditorHistoryState>>;
  autoFillSuggestions: AutoFillSuggestion[];
  scrollToPage: (side: 'old' | 'new', pageNumber: number, respectSync?: boolean) => void;
  showToast: (text: string, isError?: boolean) => void;
}

/**
 * 管理老图多选批量提取（严格去重 + 默认不去背 + 自动插入右侧对应页）、
 * 共享素材导入/去背/定位/删除，并组合右侧补入图与原生图单体操作。
 */
export function useEditorOverlayOps({
  oldDoc,
  newDoc,
  workingTargetBytes,
  workingTargetPages,
  workingTargetToken,
  newPage,
  history,
  setHistory,
  autoFillSuggestions,
  scrollToPage,
  showToast,
}: UseEditorOverlayOpsOptions) {
  const [assets, setAssets] = useState<SharedMaterial[]>([]);
  const assetsRef = useRef<SharedMaterial[]>([]);
  assetsRef.current = assets;

  const overlaysRef = useRef<EditorOverlay[]>(history.present.overlays);
  overlaysRef.current = history.present.overlays;

  const docVersionRef = useRef({ oldToken: oldDoc?.docToken ?? 0, newToken: newDoc?.docToken ?? 0 });
  docVersionRef.current = { oldToken: oldDoc?.docToken ?? 0, newToken: newDoc?.docToken ?? 0 };
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [manualCropMode, setManualCropMode] = useState(false);
  const [selectedSourceImgs, setSelectedSourceImgs] = useState<SelectedSourceImg[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [autoFilling, setAutoFilling] = useState(false);

  const handleClickSourceImage = useCallback(
    (pageIndex: number, image: PdfDetectedImage, multiKey: boolean) => {
      setSelectedSourceImgs((prev) => {
        if (!multiKey) return [{ pageIndex, image }];
        const exists = prev.some((item) => item.image.id === image.id);
        return exists
          ? prev.filter((item) => item.image.id !== image.id)
          : [...prev, { pageIndex, image }];
      });
    },
    [],
  );

  const extractItemsAndAutoInsert = useCallback(
    async (
      items: ExtractBatchItem[],
      options: { removeWhiteBg: boolean; autoInsert: boolean },
    ) => {
      if (items.length === 0 || extracting) return;
      const startOldToken = oldDoc?.docToken ?? 0;
      const startNewToken = newDoc?.docToken ?? 0;
      setExtracting(true);
      try {
        const result = await runBatchExtraction(items, options, {
          oldDoc,
          newDoc,
          workingTargetBytes,
          workingTargetPages,
          workingTargetToken,
          existingAssets: assetsRef.current,
          existingOverlays: overlaysRef.current,
        });
        if (!mountedRef.current) return;
        const docChanged =
          docVersionRef.current.oldToken !== startOldToken ||
          docVersionRef.current.newToken !== startNewToken;
        if (docChanged) return;

        if (result.createdAssets.length > 0) {
          setAssets((prev) => [...result.createdAssets, ...prev]);
        }
        setSelectedSourceImgs([]);
        if (result.focusAssetId) setActiveAssetId(result.focusAssetId);

        if (result.createdOverlays.length > 0) {
          setHistory((prev) =>
            commitEditorSnapshot(prev, {
              ...prev.present,
              overlays: [...prev.present.overlays, ...result.createdOverlays],
            }),
          );
          if (result.focusOverlayId) setSelectedOverlayId(result.focusOverlayId);
          const reuseHint =
            result.reusedAssetCount > 0 ? `（复用已有素材 ${result.reusedAssetCount} 项）` : '';
          showToast(`已补入 ${result.createdOverlays.length} 项至右侧对应页${reuseHint}`);
        } else if (result.reusedAssetCount > 0) {
          if (result.focusOverlayId) setSelectedOverlayId(result.focusOverlayId);
          showToast(
            result.skippedOverlapCount > 0
              ? '共享区与右侧同位置已存在该图片，已直接高亮定位（避免重复叠加）'
              : '共享区已存在相同素材，已高亮定位已有卡片',
          );
        } else if (result.createdAssets.length > 0) {
          showToast(
            `已提取 ${result.createdAssets.length} 张图片至共享区${!newDoc ? '（右侧尚未载入新单据）' : ''}`,
          );
        }
      } catch (err) {
        if (mountedRef.current) {
          showToast(`提取图片失败：${extractErrorMessage(err)}`, true);
        }
      } finally {
        if (mountedRef.current) setExtracting(false);
      }
    },
    [
      oldDoc,
      newDoc,
      workingTargetBytes,
      workingTargetPages,
      workingTargetToken,
      extracting,
      setHistory,
      showToast,
    ],
  );

  const handleExtractSingleImage = useCallback(
    (
      pageIndex: number,
      rect: CropRectNormalized,
      label: string,
      options: { removeWhiteBg: boolean; autoInsert: boolean; sourceKey?: string },
    ) => {
      void extractItemsAndAutoInsert(
        [{ pageIndex, rect, label, sourceKey: options.sourceKey, sourceSide: 'old' }],
        options,
      );
    },
    [extractItemsAndAutoInsert],
  );

  const handleExtractTargetImageToShared = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => {
      void extractItemsAndAutoInsert(
        [
          {
            pageIndex,
            rect: image.rect,
            label: `新单 P${pageIndex + 1} · ${image.label}`,
            sourceKey: `new-img:${pageIndex}:${image.id}`,
            sourceSide: 'new',
          },
        ],
        { removeWhiteBg: false, autoInsert: false },
      );
    },
    [extractItemsAndAutoInsert],
  );

  const handleBatchExtractSelected = useCallback(
    (removeWhiteBg: boolean) => {
      if (selectedSourceImgs.length === 0) return;
      const items: ExtractBatchItem[] = selectedSourceImgs.map((sel) => ({
        pageIndex: sel.pageIndex,
        rect: sel.image.rect,
        label: `P${sel.pageIndex + 1} · ${sel.image.label}`,
        sourceKey: `old-img:${sel.pageIndex}:${sel.image.id}`,
        sourceSide: 'old',
      }));
      void extractItemsAndAutoInsert(items, { removeWhiteBg, autoInsert: true });
    },
    [selectedSourceImgs, extractItemsAndAutoInsert],
  );

  const handleAutoSignFill = useCallback(async () => {
    if (!oldDoc || !newDoc) {
      showToast('请先分别载入左侧「来源老单据」与右侧「目标新单据」', true);
      return;
    }
    if (autoFillSuggestions.length === 0) {
      showToast('未检测到需要自动补齐的缺失图片（或目标单据已完整）');
      return;
    }
    if (autoFilling) return;
    setAutoFilling(true);
    try {
      const items: ExtractBatchItem[] = autoFillSuggestions.map((s) => ({
        pageIndex: s.sourcePageIndex,
        rect: s.sourceRect,
        label: `${s.label} (P${s.sourcePageIndex + 1}→P${s.targetPageIndex + 1})`,
        sourceSide: 'old',
        targetOverride: { pageIndex: s.targetPageIndex, rect: s.targetRect },
      }));
      await extractItemsAndAutoInsert(items, { removeWhiteBg: false, autoInsert: true });
      scrollToPage('new', autoFillSuggestions[0].targetPageIndex + 1);
    } finally {
      setAutoFilling(false);
    }
  }, [oldDoc, newDoc, autoFillSuggestions, autoFilling, extractItemsAndAutoInsert, scrollToPage, showToast]);

  const handleImportAssetImage = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const processed = await processImageBytesToPng(rawBytes, false);
        const contentHash = computeMd5Hex(processed.pngBytes);
        const existing = assetsRef.current.find((a) => a.contentHash === contentHash);
        if (existing) {
          setActiveAssetId(existing.id);
          showToast(`共享区已存在相同图片「${existing.label}」，已直接高亮定位`);
          return;
        }
        const id = `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setAssets((prev) => [
          {
            id,
            label: file.name,
            contentHash,
            rawBytes: processed.pngBytes,
            pngBytes: processed.pngBytes,
            dataUrl: processed.dataUrl,
            width: processed.width,
            height: processed.height,
            removeWhiteBg: false,
          },
          ...prev,
        ]);
        setActiveAssetId(id);
        showToast(`已导入本地素材「${file.name}」（保留原底色）`);
      } catch (err) {
        showToast(`导入图片失败：${extractErrorMessage(err)}`, true);
      }
    },
    [showToast],
  );

  const handleToggleAssetWhiteBg = useCallback(
    async (assetId: string, nextFlag: boolean) => {
      const target = assetsRef.current.find((a) => a.id === assetId);
      if (!target) return;
      try {
        const res = await processImageBytesToPng(target.rawBytes, nextFlag);
        // 若已有叠层做过水平镜像，预先计算镜像版本，防止去背切换静默抹掉镜像方向
        const hasFlippedOverlay = overlaysRef.current.some(
          (ov) => ov.assetId === assetId && ov.flippedH,
        );
        const flippedRes = hasFlippedOverlay ? await flipPngHorizontally(res.pngBytes) : null;
        if (!mountedRef.current) return;
        setAssets((prev) =>
          prev.map((a) =>
            a.id === assetId
              ? { ...a, removeWhiteBg: nextFlag, pngBytes: res.pngBytes, dataUrl: res.dataUrl }
              : a,
          ),
        );
        const affected = overlaysRef.current.some((ov) => ov.assetId === assetId);
        if (affected) {
          setHistory((prev) =>
            commitEditorSnapshot(prev, {
              ...prev.present,
              overlays: prev.present.overlays.map((ov) => {
                if (ov.assetId !== assetId) return ov;
                const applied = ov.flippedH && flippedRes ? flippedRes : res;
                return {
                  ...ov,
                  pngBytes: applied.pngBytes,
                  dataUrl: applied.dataUrl,
                  rawBytes: target.rawBytes,
                  removeWhiteBg: nextFlag,
                };
              }),
            }),
          );
        }
        showToast(nextFlag ? '已开启透明去背并同步右侧' : '已关闭透明去背，恢复原底色');
      } catch (err) {
        if (mountedRef.current) {
          showToast(`切换透明背景失败：${extractErrorMessage(err)}`, true);
        }
      }
    },
    [setHistory, showToast],
  );

  const handleInsertAssetToTarget = useCallback(
    (asset: SharedMaterial) => {
      if (!newDoc || workingTargetPages.length === 0) {
        showToast('请先在右侧加载目标新单据 PDF', true);
        return;
      }
      const aspect = asset.width > 0 && asset.height > 0 ? asset.height / asset.width : 0.45;
      const defaultW = asset.sourceRect ? clamp(asset.sourceRect.width, 0.08, 0.68) : 0.28;
      const defaultH = asset.sourceRect
        ? clamp(asset.sourceRect.height, 0.04, 0.5)
        : clamp(defaultW * aspect * 0.72, 0.07, 0.32);
      const targetPageIdx = clamp(newPage - 1, 0, workingTargetPages.length - 1);

      const newOverlay: EditorOverlay = {
        id: `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        assetId: asset.id,
        label: asset.label,
        pageIndex: targetPageIdx,
        x: asset.sourceRect ? clamp(asset.sourceRect.x, 0.02, 1 - defaultW - 0.02) : 0.14,
        y: asset.sourceRect ? clamp(asset.sourceRect.y, 0.02, 1 - defaultH - 0.02) : 0.72,
        width: defaultW,
        height: defaultH,
        pngBytes: asset.pngBytes,
        dataUrl: asset.dataUrl,
        flippedH: false,
        rawBytes: asset.rawBytes,
        removeWhiteBg: asset.removeWhiteBg,
      };
      setHistory((prev) =>
        commitEditorSnapshot(prev, {
          ...prev.present,
          overlays: [...prev.present.overlays, newOverlay],
        }),
      );
      setSelectedOverlayId(newOverlay.id);
      setActiveAssetId(asset.id);
      showToast(`已将「${asset.label}」补入右侧第 ${targetPageIdx + 1} 页`);
    },
    [newDoc, workingTargetPages.length, newPage, setHistory, showToast],
  );

  const handleLocateAsset = useCallback(
    (asset: SharedMaterial) => {
      setActiveAssetId(asset.id);
      if (asset.sourcePageIndex !== undefined) {
        scrollToPage('old', asset.sourcePageIndex + 1, false);
      }
      const linkedOv = overlaysRef.current.find((ov) => ov.assetId === asset.id);
      if (linkedOv) {
        setSelectedOverlayId(linkedOv.id);
        scrollToPage('new', linkedOv.pageIndex + 1, false);
      }
    },
    [scrollToPage],
  );

  const handleRemoveAsset = useCallback((assetId: string) => {
    setAssets((prev) => prev.filter((a) => a.id !== assetId));
    setActiveAssetId((cur) => (cur === assetId ? null : cur));
  }, []);

  const handleClearAssets = useCallback(() => {
    setAssets([]);
    setActiveAssetId(null);
    showToast('已清空共享素材');
  }, [showToast]);

  const targetItemActions = useTargetItemActions({
    assets,
    overlays: history.present.overlays,
    setHistory,
    setSelectedOverlayId,
    onToggleAssetWhiteBg: handleToggleAssetWhiteBg,
    showToast,
  });

  return {
    assets,
    selectedOverlayId,
    setSelectedOverlayId,
    activeAssetId,
    setActiveAssetId,
    manualCropMode,
    setManualCropMode,
    selectedSourceImgs,
    setSelectedSourceImgs,
    extracting,
    autoFilling,
    handleExtractTargetImageToShared,
    handleClickSourceImage,
    handleExtractSingleImage,
    handleBatchExtractSelected,
    handleAutoSignFill,
    handleImportAssetImage,
    handleToggleAssetWhiteBg,
    handleInsertAssetToTarget,
    handleLocateAsset,
    handleRemoveAsset,
    handleClearAssets,
    ...targetItemActions,
  };
}
