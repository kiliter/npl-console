import {
  REPAIR_TEMPLATES,
  SIGN_SLOT_LABELS,
  clampRectNormalized,
  isRectInsideRegion,
  rectArea,
  rectIntersectArea,
  type AutoFillSuggestion,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from './types';

/* ===================== 一键自动补齐签字页计划（1:1 移植 RepairTemplates） ===================== */

const TEXT_NOISE_REGEX = /[\s0-9０-９]+/g;

/**
 * 两页正文的三元组 Dice 相似度（0..1，1:1 对齐 repair_rules.dart 的 textSimilarity）。
 */
export function computeTextSimilarity(a: string, b: string): number {
  const ca = a.replace(TEXT_NOISE_REGEX, '');
  const cb = b.replace(TEXT_NOISE_REGEX, '');
  if (ca.length === 0 || cb.length === 0) return 0;
  if (ca.length < 3 || cb.length < 3) {
    return ca === cb ? 1 : 0;
  }
  const minLen = Math.min(ca.length, cb.length);
  const maxLen = Math.max(ca.length, cb.length);
  if (minLen / maxLen < 0.4) return 0;

  const grams = (s: string): Map<string, number> => {
    const out = new Map<string, number>();
    for (let i = 0; i + 3 <= s.length; i++) {
      const g = s.slice(i, i + 3);
      out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
  };

  const ga = grams(ca);
  const gb = grams(cb);
  let both = 0;
  let total = 0;
  for (const [g, n] of ga) {
    both += Math.min(n, gb.get(g) ?? 0);
    total += n;
  }
  for (const n of gb.values()) {
    total += n;
  }
  return total === 0 ? 0 : (2 * both) / total;
}

function imagesInRegion(page: PdfAnalyzedPage, region: CropRectNormalized): PdfDetectedImage[] {
  return page.images.filter((img) => isRectInsideRegion(img.rect, region));
}

function mapSameSpotRect(
  sourceRect: CropRectNormalized,
  fromPage: PdfAnalyzedPage,
  toPage: PdfAnalyzedPage,
): CropRectNormalized {
  const fromW = Math.max(1, fromPage.widthPt);
  const fromH = Math.max(1, fromPage.heightPt);
  const toW = Math.max(1, toPage.widthPt);
  const toH = Math.max(1, toPage.heightPt);
  return clampRectNormalized({
    x: (sourceRect.x * fromW) / toW,
    y: (sourceRect.y * fromH) / toH,
    width: (sourceRect.width * fromW) / toW,
    height: (sourceRect.height * fromH) / toH,
  });
}

function rankMatchingSourcePages(
  targetPage: PdfAnalyzedPage,
  sameKindSources: PdfAnalyzedPage[],
  targetOrderIdx: number,
  targetSameKindCount: number,
): PdfAnalyzedPage[] {
  if (sameKindSources.length <= 1) return sameKindSources;
  const preferred =
    sameKindSources.length === targetSameKindCount ? sameKindSources[targetOrderIdx] : null;
  return [...sameKindSources].sort((a, b) => {
    if (preferred && a === preferred) return -1;
    if (preferred && b === preferred) return 1;
    const sa = computeTextSimilarity(targetPage.fullText, a.fullText);
    const sb = computeTextSimilarity(targetPage.fullText, b.fullText);
    return sb - sa;
  });
}

/**
 * 对比来源老单据与目标新单据的分析结果，按 RepairTemplates 模板与协议文本相似度生成一键自动补齐计划。
 */
export function buildAutoSignFillPlan(
  sourcePages: PdfAnalyzedPage[],
  targetPages: PdfAnalyzedPage[],
): AutoFillSuggestion[] {
  const suggestions: AutoFillSuggestion[] = [];
  let seq = 0;
  const nextId = () => `autofill-${++seq}`;

  const sourceSignPages = sourcePages.filter((p) => p.kind === 'signature');
  const targetSignPages = targetPages.filter((p) => p.kind === 'signature');
  const sourceRiskPages = sourcePages.filter((p) => p.kind === 'riskTranscript');
  const targetRiskPages = targetPages.filter((p) => p.kind === 'riskTranscript');
  const sourceCityPages = sourcePages.filter((p) => p.kind === 'cityAgreement');
  const targetCityPages = targetPages.filter((p) => p.kind === 'cityAgreement');

  // 1. 爱知签字页：底部签字区 + 4 个证件格
  targetSignPages.forEach((targetPage, sigIdx) => {
    const orderedSources = rankMatchingSourcePages(
      targetPage,
      sourceSignPages,
      sigIdx,
      targetSignPages.length,
    );

    // 1a. 底部签字区 signSignature
    if (imagesInRegion(targetPage, REPAIR_TEMPLATES.signSignature).length === 0) {
      let matchedSig = false;
      for (const srcPage of orderedSources) {
        const srcImgs = imagesInRegion(srcPage, REPAIR_TEMPLATES.signSignature);
        if (srcImgs.length === 0) continue;
        for (const img of srcImgs) {
          suggestions.push({
            id: nextId(),
            label: '爱知签字页·签字图片',
            targetPageIndex: targetPage.pageIndex,
            targetKind: 'signature',
            sourcePageIndex: srcPage.pageIndex,
            sourceRect: img.rect,
            targetRect: mapSameSpotRect(img.rect, srcPage, targetPage),
          });
        }
        matchedSig = true;
        break;
      }

      // 若来源签字页未命中严格模板框，放宽到来源签字页底部区域或来源任意页签字区兜底
      if (!matchedSig) {
        for (const srcPage of orderedSources) {
          const fallbackImg = [...srcPage.images]
            .filter((img) => img.rect.y >= 0.65 && img.rect.width <= 0.65 && img.rect.height <= 0.28)
            .sort((a, b) => b.rect.y - a.rect.y)[0];
          if (fallbackImg) {
            suggestions.push({
              id: nextId(),
              label: '爱知签字页·签字图片',
              targetPageIndex: targetPage.pageIndex,
              targetKind: 'signature',
              sourcePageIndex: srcPage.pageIndex,
              sourceRect: fallbackImg.rect,
              targetRect: mapSameSpotRect(fallbackImg.rect, srcPage, targetPage),
            });
            matchedSig = true;
            break;
          }
        }
      }

      if (!matchedSig && orderedSources.length === 0) {
        for (const srcPage of sourcePages) {
          const srcImgs = imagesInRegion(srcPage, REPAIR_TEMPLATES.signSignature);
          if (srcImgs.length === 0) continue;
          for (const img of srcImgs) {
            suggestions.push({
              id: nextId(),
              label: '爱知签字页·签字图片（兜底）',
              targetPageIndex: targetPage.pageIndex,
              targetKind: 'signature',
              sourcePageIndex: srcPage.pageIndex,
              sourceRect: img.rect,
              targetRect: mapSameSpotRect(img.rect, srcPage, targetPage),
            });
          }
          break;
        }
      }
    }

    // 1b. 4 个证件格 signSlots（左上、右上、左下、右下）
    for (let slotIdx = 0; slotIdx < REPAIR_TEMPLATES.signSlots.length; slotIdx++) {
      const slotRect = REPAIR_TEMPLATES.signSlots[slotIdx];
      if (imagesInRegion(targetPage, slotRect).length > 0) continue;
      for (const srcPage of orderedSources) {
        const srcImgs = imagesInRegion(srcPage, slotRect);
        if (srcImgs.length === 0) continue;
        for (const img of srcImgs) {
          suggestions.push({
            id: nextId(),
            label: SIGN_SLOT_LABELS[slotIdx],
            targetPageIndex: targetPage.pageIndex,
            targetKind: 'signature',
            sourcePageIndex: srcPage.pageIndex,
            sourceRect: img.rect,
            targetRect: mapSameSpotRect(img.rect, srcPage, targetPage),
          });
        }
        break;
      }
    }
  });

  // 2. 风险抄录页：抄录签字 riskCopySign + 签字区 riskSignature
  targetRiskPages.forEach((targetPage, riskIdx) => {
    const orderedSources = rankMatchingSourcePages(
      targetPage,
      sourceRiskPages,
      riskIdx,
      targetRiskPages.length,
    );
    const regions: Array<{ rect: CropRectNormalized; label: string }> = [
      { rect: REPAIR_TEMPLATES.riskCopySign, label: '风险抄录页·抄录签字' },
      { rect: REPAIR_TEMPLATES.riskSignature, label: '风险抄录页·签字图片' },
    ];
    for (const { rect, label } of regions) {
      if (imagesInRegion(targetPage, rect).length > 0) continue;
      for (const srcPage of orderedSources) {
        const srcImgs = imagesInRegion(srcPage, rect);
        if (srcImgs.length === 0) continue;
        for (const img of srcImgs) {
          suggestions.push({
            id: nextId(),
            label,
            targetPageIndex: targetPage.pageIndex,
            targetKind: 'riskTranscript',
            sourcePageIndex: srcPage.pageIndex,
            sourceRect: img.rect,
            targetRect: mapSameSpotRect(img.rect, srcPage, targetPage),
          });
        }
        break;
      }
    }
  });

  // 3. 地市协议页：三元组 Dice 文本相似度 >= 0.55 匹配同内容协议页，补齐缺失图片
  for (const targetPage of targetCityPages) {
    let bestMatch: PdfAnalyzedPage | null = null;
    let bestScore = 0;
    for (const candidate of sourceCityPages) {
      const score = computeTextSimilarity(targetPage.fullText, candidate.fullText);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = candidate;
      }
    }
    if (!bestMatch || bestScore < 0.55) continue;

    const srcPageArea = bestMatch.widthPt * bestMatch.heightPt;
    for (const img of bestMatch.images) {
      if (rectArea(img.rect) * srcPageArea < 80) continue;
      if (img.rect.y + img.rect.height < 0.045) continue; // 页眉 Logo

      const spot = mapSameSpotRect(img.rect, bestMatch, targetPage);
      const overlaps = targetPage.images.some((existing) => {
        const inter = rectIntersectArea(spot, existing.rect);
        const minArea = Math.min(rectArea(spot), rectArea(existing.rect));
        return minArea > 0 && inter > 0.3 * minArea;
      });
      if (!overlaps) {
        suggestions.push({
          id: nextId(),
          label: '地市协议页·协议签字',
          targetPageIndex: targetPage.pageIndex,
          targetKind: 'cityAgreement',
          sourcePageIndex: bestMatch.pageIndex,
          sourceRect: img.rect,
          targetRect: spot,
        });
      }
    }
  }

  // 4. 兜底匹配：来源有爱知签字页但目标未能识别出 signature 页且当前无签字补齐项时，智能匹配目标签字区
  const hasSignSuggestion = suggestions.some((s) => s.targetKind === 'signature');
  if (!hasSignSuggestion && sourceSignPages.length > 0 && targetSignPages.length === 0 && targetPages.length > 0) {
    const candidateTarget =
      targetPages.find(
        (p) =>
          imagesInRegion(p, REPAIR_TEMPLATES.signSignature).length === 0 &&
          REPAIR_TEMPLATES.signSlots.some((slot) => imagesInRegion(p, slot).length > 0),
      ) ??
      [...targetPages]
        .reverse()
        .find((p) => imagesInRegion(p, REPAIR_TEMPLATES.signSignature).length === 0);

    if (candidateTarget) {
      for (const srcPage of sourceSignPages) {
        const srcSigImgs = imagesInRegion(srcPage, REPAIR_TEMPLATES.signSignature);
        const fallbackImgs =
          srcSigImgs.length > 0
            ? srcSigImgs
            : [...srcPage.images]
                .filter((img) => img.rect.y >= 0.65 && img.rect.width <= 0.65 && img.rect.height <= 0.28)
                .sort((a, b) => b.rect.y - a.rect.y)
                .slice(0, 1);

        if (fallbackImgs.length === 0) continue;
        for (const img of fallbackImgs) {
          suggestions.push({
            id: nextId(),
            label: '签字图片（智能兜底）',
            targetPageIndex: candidateTarget.pageIndex,
            targetKind: candidateTarget.kind,
            sourcePageIndex: srcPage.pageIndex,
            sourceRect: img.rect,
            targetRect: mapSameSpotRect(img.rect, srcPage, candidateTarget),
          });
        }
        break;
      }
    }
  }

  suggestions.sort((a, b) => a.targetPageIndex - b.targetPageIndex);
  return suggestions;
}
