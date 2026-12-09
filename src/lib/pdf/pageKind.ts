import { pdfjsLib, waitForPdfUiIdle, withCachedPdfDocument } from './cache';
import { ACCEPTANCE_TITLE_THRESHOLD, matchesAcceptanceTitle, rgbaToGray } from './fingerprint';
import { assignImageLabels, detectPageImages } from './imageDetect';
import {
  applyMatrixPoint,
  clampRectNormalized,
  isMatrix6,
  multiplyMatrix,
  type Matrix6,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
  type PdfPageKind,
  type PdfTextSpan,
} from './types';

export { ACCEPTANCE_TITLE_THRESHOLD, matchesAcceptanceTitle };

/* ===================== PDF 页面类型识别（1:1 移植 page_kind.dart） ===================== */

export const PDF_PAGE_KIND_META: Record<
  PdfPageKind,
  { label: string; short: string; color: string }
> = {
  acceptance: { label: '业务受理单', short: '受理', color: 'blue' },
  signature: { label: '爱知签字页', short: '签字', color: 'green' },
  riskTranscript: { label: '风险抄录页', short: '抄录', color: 'orange' },
  cityAgreement: { label: '地市协议页', short: '协议', color: 'purple' },
};

/** 标题区域：页面顶部（排除页眉横线和页码），归一化坐标，原点在左上。 */
export const PAGE_TITLE_BAND = {
  left: 0.25,
  top: 0.05,
  right: 0.80,
  bottom: 0.16,
} as const;

/** 识别标题时认为是“大号字”的最小字高（占页面高度的比例）。 */
const HEADING_HEIGHT = 0.015;
const HEADING_TOP = 0.03;
const HEADING_BOTTOM = 0.20;

function compactText(text: string): string {
  return text.replace(/\s+/g, '');
}

function normalizeHeadingText(text: string): string {
  return text.replace(/[\s《》〈〉“”"『』「」【】（）()·•:：]/g, '');
}

/**
 * 标题区内的大号文字按行拼接（1:1 对齐 page_kind.dart 的 pageHeadingLines）。
 */
function extractPageHeadingLines(spans: PdfTextSpan[]): string[] {
  const items = spans
    .filter((s) => {
      const centerY = s.rect.y + s.rect.height * 0.5;
      return (
        s.text.trim().length > 0 &&
        s.rect.height >= HEADING_HEIGHT &&
        centerY >= HEADING_TOP &&
        centerY <= HEADING_BOTTOM
      );
    })
    .sort((a, b) => a.rect.y + a.rect.height * 0.5 - (b.rect.y + b.rect.height * 0.5));

  const lines: PdfTextSpan[][] = [];
  for (const item of items) {
    const last = lines.length > 0 ? lines[lines.length - 1] : null;
    if (last) {
      const itemCy = item.rect.y + item.rect.height * 0.5;
      const firstCy = last[0].rect.y + last[0].rect.height * 0.5;
      if (Math.abs(itemCy - firstCy) < Math.max(item.rect.height, last[0].rect.height) * 0.5) {
        last.push(item);
        continue;
      }
    }
    lines.push([item]);
  }

  return lines
    .map((line) =>
      normalizeHeadingText(
        [...line]
          .sort((a, b) => a.rect.x - b.rect.x)
          .map((s) => s.text)
          .join(''),
      ),
    )
    .filter((line) => line.length > 0);
}

/**
 * 纯文本规则分类页面类型（不渲染标题图）。
 */
export function classifyPageKindFromText(
  fullText: string,
  headingLines: string[],
  titleImageMatched = false,
): PdfPageKind {
  const text = compactText(fullText);
  if (
    text.includes('本人已经阅读并理解以上业务受理单相关内容') ||
    text.includes('本人同意所办理的业务采用电子协议模式')
  ) {
    return 'signature';
  }
  if (headingLines.includes('反电信网络诈骗提示书')) {
    return 'riskTranscript';
  }
  if (headingLines.includes('业务受理单') || titleImageMatched) {
    return 'acceptance';
  }
  return 'cityAgreement';
}

function hasImageInTitleBand(images: PdfDetectedImage[]): boolean {
  return images.some((img) => {
    const r = img.rect;
    return (
      r.y + r.height > PAGE_TITLE_BAND.top &&
      r.y < PAGE_TITLE_BAND.bottom &&
      r.x + r.width > PAGE_TITLE_BAND.left &&
      r.x < PAGE_TITLE_BAND.right
    );
  });
}

async function extractPageTextAndSpans(
  page: pdfjsLib.PDFPageProxy,
): Promise<{ fullText: string; textSpans: PdfTextSpan[] }> {
  const vp = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const textSpans: PdfTextSpan[] = [];
  const textParts: string[] = [];

  for (const rawItem of textContent.items) {
    if (!('str' in rawItem)) continue;
    const str = rawItem.str ?? '';
    if (str.length > 0) textParts.push(str);
    if (rawItem.hasEOL) textParts.push('\n');

    if (str.trim().length === 0 || !isMatrix6(rawItem.transform)) continue;
    const m = multiplyMatrix(vp.transform as Matrix6, rawItem.transform);
    const p0 = applyMatrixPoint(m, 0, 0);
    const pTop = applyMatrixPoint(m, 0, 1);
    const vecH = Math.hypot(pTop.x - p0.x, pTop.y - p0.y);
    const heightPx = Math.max(vecH, Math.abs(rawItem.height || 0));
    const widthPx = Math.abs(rawItem.width || 0);
    const topPx = vecH >= heightPx * 0.8 ? Math.min(p0.y, pTop.y) : p0.y - heightPx;
    const leftPx = Math.min(p0.x, pTop.x);

    textSpans.push({
      text: str,
      rect: clampRectNormalized({
        x: leftPx / Math.max(1, vp.width),
        y: topPx / Math.max(1, vp.height),
        width: widthPx / Math.max(1, vp.width),
        height: heightPx / Math.max(1, vp.height),
      }),
    });
  }

  return { fullText: textParts.join(''), textSpans };
}

async function matchTitleBandImageOnPage(page: pdfjsLib.PDFPageProxy): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  const baseVp = page.getViewport({ scale: 1 });
  if (baseVp.width <= 0 || baseVp.height <= 0) return false;

  const fullWidth = Math.min(baseVp.width * 1.8, 1500);
  const scale = fullWidth / baseVp.width;
  const renderVp = page.getViewport({ scale });
  const pageW = Math.floor(renderVp.width);
  const pageH = Math.floor(renderVp.height);

  const bx = Math.floor(PAGE_TITLE_BAND.left * pageW);
  const by = Math.floor(PAGE_TITLE_BAND.top * pageH);
  const bw = Math.ceil(PAGE_TITLE_BAND.right * pageW) - bx;
  const bh = Math.ceil(PAGE_TITLE_BAND.bottom * pageH) - by;
  if (bw <= 0 || bh <= 0) return false;

  const canvas = document.createElement('canvas');
  canvas.width = bw;
  canvas.height = bh;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, bw, bh);

    await page.render({
      canvas,
      canvasContext: ctx,
      viewport: renderVp,
      transform: [1, 0, 0, 1, -bx, -by],
      background: '#ffffff',
    }).promise;

    const imgData = ctx.getImageData(0, 0, bw, bh);
    const gray = rgbaToGray(imgData.data, bw, bh);
    return matchesAcceptanceTitle(gray, bw, bh);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 识别单页 PDF 类型（1:1 移植 page_kind.dart：签字页 → 风险抄录页 → 业务受理单文字/图片指纹 → 地市协议页）。
 */
export async function classifyPageKind(
  page: pdfjsLib.PDFPageProxy,
  precomputed?: {
    fullText?: string;
    textSpans?: PdfTextSpan[];
    images?: PdfDetectedImage[];
  },
): Promise<PdfPageKind> {
  let fullText = precomputed?.fullText;
  let textSpans = precomputed?.textSpans;
  if (fullText === undefined || textSpans === undefined) {
    const extracted = await extractPageTextAndSpans(page);
    fullText = extracted.fullText;
    textSpans = extracted.textSpans;
  }

  const headingLines = extractPageHeadingLines(textSpans);
  const initialKind = classifyPageKindFromText(fullText, headingLines, false);
  if (initialKind !== 'cityAgreement') return initialKind;

  const images = precomputed?.images ?? (await detectPageImages(page, 0));
  const needsTitleCheck = headingLines.length === 0 || hasImageInTitleBand(images);
  if (!needsTitleCheck) return 'cityAgreement';

  const matched = await matchTitleBandImageOnPage(page);
  return matched ? 'acceptance' : 'cityAgreement';
}

/**
 * 单次打开（并复用缓存）分析整份 PDF：以有限并发（2 页批次 + 让出主线程）提取每页尺寸、正文文本、页面类型与真实内嵌图片坐标。
 */
export async function analyzePdfDocument(
  bytes: Uint8Array,
): Promise<{ pageCount: number; pages: PdfAnalyzedPage[] }> {
  await waitForPdfUiIdle();
  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const pages: PdfAnalyzedPage[] = new Array(doc.numPages);
    const BATCH_SIZE = 2;

    const analyzeOne = async (pageNum: number): Promise<void> => {
      const pageIndex = pageNum - 1;
      const page = await doc.getPage(pageNum);
      try {
        const vp = page.getViewport({ scale: 1 });

        const [{ fullText, textSpans }, detectedImages] = await Promise.all([
          extractPageTextAndSpans(page),
          detectPageImages(page, pageIndex),
        ]);

        const kind = await classifyPageKind(page, {
          fullText,
          textSpans,
          images: detectedImages,
        });

        pages[pageIndex] = {
          pageIndex,
          widthPt: vp.width,
          heightPt: vp.height,
          kind,
          fullText,
          images: assignImageLabels(detectedImages, kind),
        };
      } finally {
        if (canCleanupPage()) {
          try {
            page.cleanup();
          } catch {
            // 忽略清理异常
          }
        }
      }
    };

    for (let start = 1; start <= doc.numPages; start += BATCH_SIZE) {
      const batch: Promise<void>[] = [];
      const end = Math.min(doc.numPages, start + BATCH_SIZE - 1);
      for (let p = start; p <= end; p++) {
        batch.push(analyzeOne(p));
      }
      await Promise.all(batch);
      if (end < doc.numPages) {
        await new Promise<void>((r) => setTimeout(r, 0));
        await waitForPdfUiIdle();
      }
    }

    return { pageCount: doc.numPages, pages };
  });
}

/**
 * 面向「批量修复证件照」的极速倒序签字页扫描：
 * - 爱知无纸化单据的签字页位于文档末尾（末 1~2 页）。从末页倒序扫描：一旦定位到连续签字页并遇到其前方的非签字页，
 *   前方所有冗余协议/受理页仅读取 0 开销的 getViewport 尺寸（0 次 getTextContent、0 次 OperatorList、0 次标题带光栅化）；
 * - 若末尾 3 页未检出签字页，自动继续倒序扫描全书兜底，确保异构单据零漏检；
 * - 批次间调用 waitForPdfUiIdle() 为右侧预览主动让路。
 */
export async function analyzePdfForCertPhoto(
  bytes: Uint8Array,
): Promise<{ pageCount: number; pages: PdfAnalyzedPage[] }> {
  await waitForPdfUiIdle();
  return await withCachedPdfDocument(bytes, async (doc, canCleanupPage) => {
    const total = doc.numPages;
    const pages: PdfAnalyzedPage[] = new Array(total);

    const inspectFullTextPage = async (pageNum: number): Promise<PdfPageKind> => {
      const pageIndex = pageNum - 1;
      const page = await doc.getPage(pageNum);
      try {
        const vp = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        const textParts: string[] = [];
        for (const rawItem of textContent.items) {
          if ('str' in rawItem && rawItem.str) {
            textParts.push(rawItem.str);
          }
        }
        const fullText = textParts.join('');
        const compact = compactText(fullText);

        let kind: PdfPageKind;
        if (
          compact.includes('本人已经阅读并理解以上业务受理单相关内容') ||
          compact.includes('本人同意所办理的业务采用电子协议模式')
        ) {
          kind = 'signature';
        } else if (compact.includes('反电信网络诈骗提示书')) {
          kind = 'riskTranscript';
        } else if (compact.includes('业务受理单')) {
          kind = 'acceptance';
        } else {
          kind = 'cityAgreement';
        }

        const images =
          kind === 'signature' ? await detectPageImages(page, pageIndex, 'signature') : [];

        pages[pageIndex] = {
          pageIndex,
          widthPt: vp.width,
          heightPt: vp.height,
          kind,
          fullText: kind === 'signature' ? fullText : '',
          images,
        };
        return kind;
      } finally {
        if (canCleanupPage()) {
          try {
            page.cleanup();
          } catch {
            // 忽略清理异常
          }
        }
      }
    };

    const fillMetaOnlyPage = async (pageNum: number): Promise<void> => {
      const pageIndex = pageNum - 1;
      const page = await doc.getPage(pageNum);
      try {
        const vp = page.getViewport({ scale: 1 });
        pages[pageIndex] = {
          pageIndex,
          widthPt: vp.width,
          heightPt: vp.height,
          kind: 'cityAgreement',
          fullText: '',
          images: [],
        };
      } finally {
        if (canCleanupPage()) {
          try {
            page.cleanup();
          } catch {
            // 忽略清理异常
          }
        }
      }
    };

    let foundSignature = false;
    let stopTextScanFrom = 0;
    for (let p = total; p >= 1; p -= 1) {
      await waitForPdfUiIdle();
      const kind = await inspectFullTextPage(p);
      if (kind === 'signature') {
        foundSignature = true;
      } else if (foundSignature) {
        // 已越过末尾连续签字页区间，前方剩余页面无需再解析文本或 OperatorList
        stopTextScanFrom = p - 1;
        break;
      }
      if ((total - p + 1) % 3 === 0) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    if (stopTextScanFrom >= 1) {
      const META_BATCH = 6;
      for (let p = stopTextScanFrom; p >= 1; p -= META_BATCH) {
        const batch: Promise<void>[] = [];
        const low = Math.max(1, p - META_BATCH + 1);
        for (let k = p; k >= low; k -= 1) {
          batch.push(fillMetaOnlyPage(k));
        }
        await Promise.all(batch);
      }
    }

    return { pageCount: total, pages };
  });
}
