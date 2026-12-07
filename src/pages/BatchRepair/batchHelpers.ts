import type { ConnectionSettings, JsonRecord } from '../../types/ipc';
import {
  downloadObsFile,
  queryWorkLinked,
  queryWorks,
  resolveWorkObsBucket,
} from '../../lib/ipc';
import {
  analyzePdfDocument,
  base64ToBytes,
  composeEditedPdf,
  extractRegionAsPng,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PlacedOverlay,
} from '../../lib/pdfEngine';

export type OrderStatus =
  | 'pending'
  | 'running'
  | 'repaired'
  | 'ok'
  | 'unresolved'
  | 'notFound'
  | 'failed'
  | 'uploaded';

export interface RepairItemCandidate {
  id: string;
  label: string;
  description: string;
  fixable: boolean;
  checked: boolean;
  sourcePage: number; // 1-based
  targetPageIndex: number; // 0-based
  rect: CropRectNormalized;
}

export interface AnalyzedPdf {
  work: JsonRecord;
  caseNo: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  opTime: string;
  bytes: Uint8Array;
  pageCount: number;
  pages: PdfAnalyzedPage[];
  signCount: number;
  picCount: number;
}

export interface BatchOrderItem {
  orderNo: string;
  status: OrderStatus;
  stageText: string;
  summary: string;
  target?: AnalyzedPdf;
  history: AnalyzedPdf[];
  items: RepairItemCandidate[];
  repairedBytes?: Uint8Array;
  repairedPages?: PdfAnalyzedPage[];
  error?: string;
  uploadedAt?: string;
}

export function getRepairedPageIndices(order: BatchOrderItem | null | undefined): number[] {
  if (!order) return [];
  const maxIdx = Math.max(0, (order.target?.pageCount ?? 1) - 1);
  const set = new Set<number>();
  for (const it of order.items) {
    if (it.fixable && it.checked) {
      set.add(Math.min(it.targetPageIndex, maxIdx));
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

export interface UploadProgressItem {
  orderNo: string;
  caseNo: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  size: number;
  backupPath: string;
  backupSize: number;
  backupSha: string;
  status: 'ready' | 'uploading' | 'uploaded' | 'failed' | 'cancelled';
  httpStatus?: number;
  durationMs?: number;
  message: string;
}

export function extractOrderNumbers(text: string): string[] {
  const seen = new Set<string>();
  const strict = text.match(/(?<!\d)2\d{17}(?!\d)/g) ?? [];
  for (const n of strict) seen.add(n);
  if (seen.size > 0) return Array.from(seen);
  const fallback = text.match(/\b\d{8,24}\b/g) ?? [];
  for (const n of fallback) seen.add(n);
  return Array.from(seen);
}

export function getRecentThreeMonthsRange(): { startMonth: string; endMonth: string } {
  const now = new Date();
  const endIdx = now.getFullYear() * 12 + now.getMonth();
  const startIdx = endIdx - 2;
  const fmt = (idx: number) =>
    `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  return { startMonth: fmt(startIdx), endMonth: fmt(endIdx) };
}

export function statusMeta(status: OrderStatus): { label: string; color: string } {
  switch (status) {
    case 'pending':
      return { label: '等待查询', color: 'default' };
    case 'running':
      return { label: '诊断中…', color: 'processing' };
    case 'repaired':
      return { label: '可上传', color: 'error' };
    case 'uploaded':
      return { label: '已上传', color: 'success' };
    case 'ok':
      return { label: '无需修补', color: 'success' };
    case 'unresolved':
      return { label: '无法补齐', color: 'warning' };
    case 'notFound':
      return { label: '未查到单据', color: 'warning' };
    case 'failed':
      return { label: '查询失败', color: 'error' };
  }
}

export async function synthesizeOrderPdf(
  target: AnalyzedPdf,
  historyDocs: AnalyzedPdf[],
  items: RepairItemCandidate[],
): Promise<{ bytes: Uint8Array; pages: PdfAnalyzedPage[] }> {
  const checkedItems = items.filter((it) => it.fixable && it.checked);
  if (checkedItems.length === 0 || historyDocs.length === 0) {
    return { bytes: target.bytes, pages: target.pages };
  }
  const sourceDoc = historyDocs[0];
  const overlays: PlacedOverlay[] = [];
  for (const it of checkedItems) {
    const extracted = await extractRegionAsPng(sourceDoc.bytes, it.sourcePage, it.rect, {
      scale: 2.2,
      removeWhiteBg: true,
    });
    overlays.push({
      id: it.id,
      assetId: it.id,
      label: it.label,
      pageIndex: Math.min(it.targetPageIndex, Math.max(0, target.pageCount - 1)),
      x: it.rect.x,
      y: it.rect.y,
      width: it.rect.width,
      height: it.rect.height,
      pngBytes: extracted.pngBytes,
      dataUrl: extracted.dataUrl,
    });
  }
  const bytes = await composeEditedPdf(target.bytes, overlays, []);
  const analyzed = await analyzePdfDocument(bytes);
  return { bytes, pages: analyzed.pages };
}

export async function analyzeSingleOrder(
  orderNo: string,
  settings: ConnectionSettings,
): Promise<BatchOrderItem> {
  const { startMonth, endMonth } = getRecentThreeMonthsRange();
  const res = await queryWorks({
    field: 'sysAccept',
    value: orderNo,
    startMonth,
    endMonth,
    rangeMode: true,
  });

  if (!res.works.length) {
    return {
      orderNo,
      status: 'notFound',
      stageText: '完成',
      summary: `近三月（${startMonth} ~ ${endMonth}）未查到关联工单`,
      history: [],
      items: [],
    };
  }

  const sortedWorks = [...res.works].sort((a, b) =>
    String(b.opTime ?? b.createTime ?? '').localeCompare(String(a.opTime ?? a.createTime ?? '')),
  );

  const analyzedList: AnalyzedPdf[] = [];
  let firstError: unknown = null;
  const candidates = sortedWorks.slice(0, 4);
  for (let idx = 0; idx < candidates.length; idx += 1) {
    const w = candidates[idx];
    const caseNo = String(w.caseNo ?? '').trim();
    if (!caseNo) continue;
    const bucketName = resolveWorkObsBucket(w, settings);
    const objectName = `${caseNo}.pdf`;
    const ext8 = String(w.ext8 ?? '0').trim() || '0';
    const opMonth = String(w.opMonth ?? '').trim();

    try {
      const [pdfObs, signRows, picRows] = await Promise.all([
        downloadObsFile({ bucketName, objectName, ext8, expectedKind: 'pdf' }),
        queryWorkLinked('sign', caseNo, opMonth).catch(() => []),
        queryWorkLinked('picture', caseNo, opMonth).catch(() => []),
      ]);
      const bytes = base64ToBytes(pdfObs.bytesBase64);
      const analyzed = await analyzePdfDocument(bytes);
      analyzedList.push({
        work: w,
        caseNo,
        bucketName,
        objectName,
        ext8,
        opTime: String(w.opTime ?? w.createTime ?? ''),
        bytes,
        pageCount: analyzed.pageCount,
        pages: analyzed.pages,
        signCount: signRows.length,
        picCount: picRows.length,
      });
    } catch (err) {
      // 最新目标单据下载失败记录异常；历史老单单份 404/损坏仅降级跳过，不拖垮整笔订单诊断
      if (idx === 0) firstError = err;
    }
  }

  if (analyzedList.length === 0) {
    if (firstError) throw firstError;
    return {
      orderNo,
      status: 'notFound',
      stageText: '完成',
      summary: '工单记录缺少有效 caseNo，无法拉取 PDF',
      history: [],
      items: [],
    };
  }

  const target = analyzedList[0];
  const historyDocs = analyzedList.slice(1);
  const items: RepairItemCandidate[] = [];

  if (historyDocs.length > 0) {
    const oldestOrBetter =
      historyDocs.find(
        (d) => d.signCount > target.signCount || d.bytes.length > target.bytes.length,
      ) ?? historyDocs[0];
    // 仅保留最优一份历史源单字节，释放其余未使用历史单 PDF 字节以控制内存占用
    const keptHistory = [oldestOrBetter];

    const missingMainSign =
      target.signCount === 0 ||
      oldestOrBetter.signCount > target.signCount ||
      oldestOrBetter.bytes.length > target.bytes.length * 1.05;

    if (missingMainSign) {
      items.push({
        id: `sign-p1-${orderNo}`,
        label: '第 1 页 · 客户手写签字区域补齐',
        description: `从历史源单 ${oldestOrBetter.caseNo} 第 1 页提取签字区并合成至最新单据`,
        fixable: true,
        checked: true,
        sourcePage: 1,
        targetPageIndex: 0,
        rect: { x: 0.1, y: 0.72, width: 0.36, height: 0.14 },
      });
      if (oldestOrBetter.pageCount >= 2 && target.pageCount >= 2) {
        items.push({
          id: `sign-p2-${orderNo}`,
          label: '第 2 页 · 地市协议页签字补齐',
          description: `从历史源单 ${oldestOrBetter.caseNo} 第 2 页提取协议页签字区`,
          fixable: true,
          checked: true,
          sourcePage: 2,
          targetPageIndex: 1,
          rect: { x: 0.54, y: 0.76, width: 0.36, height: 0.13 },
        });
      }

      const synthesized = await synthesizeOrderPdf(target, keptHistory, items);
      return {
        orderNo,
        status: 'repaired',
        stageText: '已合成修复件',
        summary: `检测到 ${items.length} 处可从历史单 ${oldestOrBetter.caseNo} 补齐项，已在本地合成修复 PDF`,
        target,
        history: keptHistory,
        items,
        repairedBytes: synthesized.bytes,
        repairedPages: synthesized.pages,
      };
    }

    return {
      orderNo,
      status: 'ok',
      stageText: '完整',
      summary: `最新单据 ${target.caseNo}（${target.pageCount} 页 · ${target.signCount} 条签字）完整，无需修补`,
      target,
      history: [],
      items: [],
    };
  }

  if (target.signCount === 0) {
    return {
      orderNo,
      status: 'unresolved',
      stageText: '缺源单',
      summary: `最新单据 ${target.caseNo} 未查到签字记录，且近三月无更早历史源单可供补齐`,
      target,
      history: [],
      items: [
        {
          id: `unfixable-${orderNo}`,
          label: '客户签字缺失 · 无历史源单可回溯',
          description:
            '请确认是否需前往「业务补传中心」补传签字图，或在「单据修复」导入本地图片手动补齐',
          fixable: false,
          checked: false,
          sourcePage: 1,
          targetPageIndex: 0,
          rect: { x: 0.1, y: 0.72, width: 0.36, height: 0.14 },
        },
      ],
    };
  }

  return {
    orderNo,
    status: 'ok',
    stageText: '完整',
    summary: `最新单据 ${target.caseNo} 签字与影像完整，无需修补`,
    target,
    history: [],
    items: [],
  };
}
