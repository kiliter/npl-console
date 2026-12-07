import {
  computeMd5Hex,
  extractRegionAsPng,
  type CropRectNormalized,
  type PdfAnalyzedPage,
} from '../../lib/pdfEngine';
import { clamp, computeAutoTargetPlacement } from './editorHelpers';
import type { EditorOverlay, LoadedPdfDoc, SharedMaterial } from './types';

export interface ExtractBatchItem {
  pageIndex: number;
  rect: CropRectNormalized;
  label: string;
  sourceKey?: string;
  sourceSide?: 'old' | 'new';
  targetOverride?: { pageIndex: number; rect: CropRectNormalized };
}

export interface ExtractBatchContext {
  oldDoc: LoadedPdfDoc | null;
  newDoc: LoadedPdfDoc | null;
  workingTargetBytes: Uint8Array | null;
  workingTargetPages: PdfAnalyzedPage[];
  workingTargetToken: number;
  existingAssets: SharedMaterial[];
  existingOverlays: EditorOverlay[];
}

export interface ExtractBatchOutcome {
  createdAssets: SharedMaterial[];
  createdOverlays: EditorOverlay[];
  reusedAssetCount: number;
  skippedOverlapCount: number;
  focusAssetId: string | null;
  focusOverlayId: string | null;
}

export function makeRectSourceKey(
  side: 'old' | 'new',
  pageIndex: number,
  rect: CropRectNormalized,
): string {
  const f = (n: number) => Math.round(n * 1000);
  return `${side}-rect:${pageIndex}:${f(rect.x)}:${f(rect.y)}:${f(rect.width)}:${f(rect.height)}`;
}

/**
 * 批量提取 PDF 区域图片并执行双重去重（文档作用域 sourceKey + 原始 PNG MD5 contentHash），
 * 同时计算自动插入目标新单据对应页的落点并防同位置重复叠加。
 */
export async function runBatchExtraction(
  items: ExtractBatchItem[],
  options: { removeWhiteBg: boolean; autoInsert: boolean },
  ctx: ExtractBatchContext,
): Promise<ExtractBatchOutcome> {
  const {
    oldDoc,
    newDoc,
    workingTargetBytes,
    workingTargetPages,
    workingTargetToken,
    existingAssets,
    existingOverlays,
  } = ctx;

  const workingPool: SharedMaterial[] = [...existingAssets];
  const createdAssets: SharedMaterial[] = [];
  const createdOverlays: EditorOverlay[] = [];
  let reusedAssetCount = 0;
  let skippedOverlapCount = 0;
  let focusAssetId: string | null = null;
  let focusOverlayId: string | null = null;

  for (const item of items) {
    const srcSide = item.sourceSide ?? 'old';
    const srcBytes = srcSide === 'old' ? oldDoc?.bytes : workingTargetBytes;
    const srcPages = srcSide === 'old' ? (oldDoc?.analyzedPages ?? []) : workingTargetPages;
    if (!srcBytes) continue;

    // 拼接当前文档作用域前缀，确保同一单据内严格去重，跨单据切换绝不串图
    const docScope =
      srcSide === 'old'
        ? `old#${oldDoc?.docToken ?? 0}:${oldDoc?.caseNo ?? ''}`
        : `new#${workingTargetToken}:${newDoc?.caseNo ?? ''}`;
    const rawKey = item.sourceKey ?? makeRectSourceKey(srcSide, item.pageIndex, item.rect);
    const sourceKey = `${docScope}::${rawKey}`;

    let resolvedAsset = workingPool.find((a) => a.sourceKey && a.sourceKey === sourceKey);

    if (!resolvedAsset) {
      const rawRes = await extractRegionAsPng(srcBytes, item.pageIndex + 1, item.rect, {
        scale: 2.5,
        removeWhiteBg: false,
      });
      const contentHash = computeMd5Hex(rawRes.pngBytes);

      resolvedAsset = workingPool.find((a) => a.contentHash && a.contentHash === contentHash);

      if (!resolvedAsset) {
        const chosen = options.removeWhiteBg
          ? await extractRegionAsPng(srcBytes, item.pageIndex + 1, item.rect, {
              scale: 2.5,
              removeWhiteBg: true,
            })
          : rawRes;

        const newAsset: SharedMaterial = {
          id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label: item.label,
          sourcePageIndex: srcSide === 'old' ? item.pageIndex : undefined,
          sourceRect: srcSide === 'old' ? item.rect : undefined,
          sourceKey,
          contentHash,
          rawBytes: rawRes.pngBytes,
          pngBytes: chosen.pngBytes,
          dataUrl: chosen.dataUrl,
          width: chosen.width,
          height: chosen.height,
          removeWhiteBg: options.removeWhiteBg,
        };
        workingPool.unshift(newAsset);
        createdAssets.push(newAsset);
        resolvedAsset = newAsset;
      } else {
        reusedAssetCount++;
      }
    } else {
      reusedAssetCount++;
    }

    if (!focusAssetId) focusAssetId = resolvedAsset.id;

    if (options.autoInsert && newDoc && workingTargetPages.length > 0) {
      const spot = item.targetOverride
        ? {
            pageIndex: clamp(item.targetOverride.pageIndex, 0, workingTargetPages.length - 1),
            x: item.targetOverride.rect.x,
            y: item.targetOverride.rect.y,
            width: item.targetOverride.rect.width,
            height: item.targetOverride.rect.height,
          }
        : computeAutoTargetPlacement(item.pageIndex, item.rect, srcPages, workingTargetPages);

      const allPlanned = [...existingOverlays, ...createdOverlays];
      const duplicateOv = allPlanned.find(
        (ov) =>
          ov.assetId === resolvedAsset!.id &&
          ov.pageIndex === spot.pageIndex &&
          Math.abs(ov.x - spot.x) < 0.025 &&
          Math.abs(ov.y - spot.y) < 0.025,
      );

      if (duplicateOv) {
        skippedOverlapCount++;
        if (!focusOverlayId) focusOverlayId = duplicateOv.id;
      } else {
        const nextOv: EditorOverlay = {
          id: `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          assetId: resolvedAsset.id,
          label: resolvedAsset.label,
          pageIndex: spot.pageIndex,
          x: spot.x,
          y: spot.y,
          width: spot.width,
          height: spot.height,
          pngBytes: resolvedAsset.pngBytes,
          dataUrl: resolvedAsset.dataUrl,
          flippedH: false,
          rawBytes: resolvedAsset.rawBytes,
          removeWhiteBg: resolvedAsset.removeWhiteBg,
        };
        createdOverlays.push(nextOv);
        if (!focusOverlayId) focusOverlayId = nextOv.id;
      }
    }
  }

  return {
    createdAssets,
    createdOverlays,
    reusedAssetCount,
    skippedOverlapCount,
    focusAssetId,
    focusOverlayId,
  };
}
