import {
  computeMd5Hex,
  extractPageRegionsAsPng,
  processImageBytesToPng,
  type CropRectNormalized,
  type ExtractedImageResult,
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
 * 批量提取 PDF 区域图片并执行双重去重（文档作用域 sourceKey + 原始 PNG MD5 contentHash）：
 * - 按 `(sourceSide, pageIndex)` 分组单次调用 `extractPageRegionsAsPng`（一页仅一次 `pdf.js` 整页光栅化）；
 * - 开启透明去背时直接对已裁切小图调用 `processImageBytesToPng(rawBytes, true)`，零二次 PDF 光栅化；
 * - 自动计算插入目标新单据对应页的落点并防同位置重复叠加。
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

  interface PreparedEntry {
    index: number;
    item: ExtractBatchItem;
    srcSide: 'old' | 'new';
    srcBytes: Uint8Array;
    srcPages: PdfAnalyzedPage[];
    sourceKey: string;
  }

  const preparedList: PreparedEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const srcSide = item.sourceSide ?? 'old';
    const srcBytes = srcSide === 'old' ? oldDoc?.bytes : workingTargetBytes;
    const srcPages = srcSide === 'old' ? (oldDoc?.analyzedPages ?? []) : workingTargetPages;
    if (!srcBytes) continue;

    const docScope =
      srcSide === 'old'
        ? `old#${oldDoc?.docToken ?? 0}:${oldDoc?.caseNo ?? ''}`
        : `new#${workingTargetToken}:${newDoc?.caseNo ?? ''}`;
    const rawKey = item.sourceKey ?? makeRectSourceKey(srcSide, item.pageIndex, item.rect);
    const sourceKey = `${docScope}::${rawKey}`;

    preparedList.push({
      index: i,
      item,
      srcSide,
      srcBytes,
      srcPages,
      sourceKey,
    });
  }

  // 第一步：筛选尚未命中 sourceKey 的待光栅化区域，并按 (srcSide, pageIndex) 分组一页一次光栅化
  const seenBatchSourceKeys = new Set<string>();
  const pageGroups = new Map<
    string,
    { srcBytes: Uint8Array; pageIndex: number; entries: PreparedEntry[] }
  >();

  for (const entry of preparedList) {
    const inPool = workingPool.some((a) => a.sourceKey && a.sourceKey === entry.sourceKey);
    if (inPool || seenBatchSourceKeys.has(entry.sourceKey)) continue;
    seenBatchSourceKeys.add(entry.sourceKey);

    const groupKey = `${entry.srcSide}:${entry.item.pageIndex}`;
    let group = pageGroups.get(groupKey);
    if (!group) {
      group = {
        srcBytes: entry.srcBytes,
        pageIndex: entry.item.pageIndex,
        entries: [],
      };
      pageGroups.set(groupKey, group);
    }
    group.entries.push(entry);
  }

  const rawExtractedBySourceKey = new Map<string, ExtractedImageResult>();
  for (const group of pageGroups.values()) {
    const rects = group.entries.map((e) => e.item.rect);
    const results = await extractPageRegionsAsPng(
      group.srcBytes,
      group.pageIndex + 1,
      rects,
      {
        scale: 2.5,
        removeWhiteBg: false,
        includeDataUrl: !options.removeWhiteBg,
      },
    );
    for (let idx = 0; idx < group.entries.length; idx++) {
      const res = results[idx];
      if (res) {
        rawExtractedBySourceKey.set(group.entries[idx].sourceKey, res);
      }
    }
  }

  // 第二步：按原始点击/规划顺序完成内容 MD5 去重、按需小图透明去背与目标页落点规划
  for (const entry of preparedList) {
    const { item, srcSide, srcPages, sourceKey } = entry;

    let resolvedAsset = workingPool.find((a) => a.sourceKey && a.sourceKey === sourceKey);

    if (!resolvedAsset) {
      const rawRes = rawExtractedBySourceKey.get(sourceKey);
      if (!rawRes) continue;
      const contentHash = computeMd5Hex(rawRes.pngBytes);

      resolvedAsset = workingPool.find((a) => a.contentHash && a.contentHash === contentHash);

      if (!resolvedAsset) {
        const chosen = options.removeWhiteBg
          ? await processImageBytesToPng(rawRes.pngBytes, true)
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
