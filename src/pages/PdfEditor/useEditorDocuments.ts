import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectionSettings } from '../../types/ipc';
import {
  downloadObsFileBytes,
  extractErrorMessage,
  formatByteSize,
  queryWorks,
  resolveWorkObsBucket,
} from '../../lib/ipc';
import {
  alignSignaturePages,
  analyzePdfDocument,
  composeEditedPdf,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDocumentMeta,
  type PdfPageOperation,
} from '../../lib/pdfEngine';
import { clamp, formatSignatureAlignTagText, rotateRect90Cw } from './editorHelpers';
import type { LoadedPdfDoc, SignatureAlignInfo } from './types';

function deriveMetaFromAnalyzed(pages: PdfAnalyzedPage[]): PdfDocumentMeta {
  return {
    pageCount: pages.length,
    pages: pages.map((p, idx) => ({
      pageNumber: idx + 1,
      width: p.widthPt,
      height: p.heightPt,
      rotation: 0,
    })),
  };
}

function rotateCropRect(rect: CropRectNormalized, deltaDegrees: 90 | -90 | 180): CropRectNormalized {
  if (deltaDegrees === 90) {
    return rotateRect90Cw(rect);
  }
  if (deltaDegrees === 180) {
    return {
      x: clamp(1 - rect.x - rect.width, 0, 1),
      y: clamp(1 - rect.y - rect.height, 0, 1),
      width: rect.width,
      height: rect.height,
    };
  }
  // -90°（逆时针 90° = 连续 3 次顺时针 90°）
  return {
    x: clamp(rect.y, 0, 1),
    y: clamp(1 - rect.x - rect.width, 0, 1),
    width: rect.height,
    height: rect.width,
  };
}

/**
 * 基于已分析页面列表原地派生应用 `pageOps`（旋转/复制/删除）后的页面元数据，
 * 彻底消除合成预览后二次调用 `analyzePdfDocument(composed)` 的整本光栅化开销。
 */
function applyPageOpsToAnalyzedPages(
  sourcePages: PdfAnalyzedPage[],
  ops: PdfPageOperation[],
): PdfAnalyzedPage[] {
  const working = sourcePages.map((p) => ({
    ...p,
    images: p.images.map((img) => ({ ...img, rect: { ...img.rect } })),
  }));

  for (const op of ops) {
    const count = working.length;
    if (op.pageIndex < 0 || op.pageIndex >= count) continue;

    if (op.type === 'rotate') {
      const target = working[op.pageIndex];
      const swapAxes = op.deltaDegrees === 90 || op.deltaDegrees === -90;
      working[op.pageIndex] = {
        ...target,
        widthPt: swapAxes ? target.heightPt : target.widthPt,
        heightPt: swapAxes ? target.widthPt : target.heightPt,
        images: target.images.map((img) => ({
          ...img,
          rect: rotateCropRect(img.rect, op.deltaDegrees),
        })),
      };
    } else if (op.type === 'duplicate') {
      const target = working[op.pageIndex];
      const cloned: PdfAnalyzedPage = {
        ...target,
        images: target.images.map((img) => ({ ...img, rect: { ...img.rect } })),
      };
      working.splice(op.pageIndex + 1, 0, cloned);
    } else if (op.type === 'delete' && count > 1) {
      working.splice(op.pageIndex, 1);
    }
  }

  return working.map((page, nextPageIdx) => ({
    ...page,
    pageIndex: nextPageIdx,
    images: page.images.map((img, objIdx) => ({
      ...img,
      pageIndex: nextPageIdx,
      id: img.id
        ? img.id.replace(/^p\d+-/, `p${nextPageIdx}-`)
        : `p${nextPageIdx}-img-${objIdx}`,
    })),
  }));
}

/**
 * 同步根据 `pageOps`（复制/删除页）追踪自动补齐签字页角标 `paddedPageIndices` 的最新页码位置，
 * 避免在前序页执行「复制本页」或「删除页」后“补”字角标发生页码错位。
 */
function applyPageOpsToPaddedIndices(
  basePaddedIndices: readonly number[] | undefined,
  totalBasePages: number,
  ops: readonly PdfPageOperation[],
): number[] {
  if (!basePaddedIndices || basePaddedIndices.length === 0) return [];
  if (ops.length === 0) return [...basePaddedIndices];
  const baseSet = new Set(basePaddedIndices);
  const flags: boolean[] = Array.from({ length: totalBasePages }, (_, idx) => baseSet.has(idx));

  for (const op of ops) {
    const count = flags.length;
    if (op.pageIndex < 0 || op.pageIndex >= count) continue;
    if (op.type === 'duplicate') {
      flags.splice(op.pageIndex + 1, 0, false);
    } else if (op.type === 'delete' && count > 1) {
      flags.splice(op.pageIndex, 1);
    }
  }

  const out: number[] = [];
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i]) out.push(i);
  }
  return out;
}

export interface UseEditorDocumentsOptions {
  settings: ConnectionSettings;
  editorSeedPair: { oldCaseNo: string; newCaseNo: string } | null;
  clearEditorSeedPair: () => void;
  pageOps: PdfPageOperation[];
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  onResetOldSide: () => void;
  onResetNewSide: () => void;
  setNewPage: React.Dispatch<React.SetStateAction<number>>;
  refreshLogs: () => Promise<void>;
  showToast: (text: string, isError?: boolean) => void;
}

/**
 * 管理左右双单据的 OBS/本地加载、签字页自动补齐对齐（需求 #4）与 pageOps 预览构建。
 */
export function useEditorDocuments({
  settings,
  editorSeedPair,
  clearEditorSeedPair,
  pageOps,
  oldColBodyRef,
  newColBodyRef,
  onResetOldSide,
  onResetNewSide,
  setNewPage,
  refreshLogs,
  showToast,
}: UseEditorDocumentsOptions) {
  const [oldCaseInput, setOldCaseInput] = useState('');
  const [newCaseInput, setNewCaseInput] = useState('');
  const [oldDoc, setOldDoc] = useState<LoadedPdfDoc | null>(null);
  const [newDoc, setNewDoc] = useState<LoadedPdfDoc | null>(null);
  const [loadingOld, setLoadingOld] = useState(false);
  const [loadingNew, setLoadingNew] = useState(false);

  const docTokenCounterRef = useRef<number>(1);
  const oldLoadSeqRef = useRef<number>(0);
  const newLoadSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const [alignResult, setAlignResult] = useState<SignatureAlignInfo | null>(null);
  const alignedPairKeyRef = useRef<string>('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      oldLoadSeqRef.current += 1;
      newLoadSeqRef.current += 1;
    };
  }, []);

  const [workingTargetBytes, setWorkingTargetBytes] = useState<Uint8Array | null>(null);
  const [workingTargetPages, setWorkingTargetPages] = useState<PdfAnalyzedPage[]>([]);
  const [workingTargetToken, setWorkingTargetToken] = useState<number>(0);

  // 需求第 4 条：双单据加载并分析完成后，自动调用 alignSignaturePages 对齐签字页
  useEffect(() => {
    if (!oldDoc || !newDoc) return;
    const pairKey = `${oldDoc.docToken}:${newDoc.docToken}`;
    if (alignedPairKeyRef.current === pairKey) return;

    let cancelled = false;
    const runAlign = async () => {
      try {
        const aligned = await alignSignaturePages(
          oldDoc.bytes,
          newDoc.bytes,
          oldDoc.analyzedPages,
          newDoc.analyzedPages,
        );
        if (cancelled) return;

        if (!aligned.result) {
          alignedPairKeyRef.current = pairKey;
          setAlignResult(null);
          return;
        }

        const res = aligned.result;
        const paddedIndices = Array.from(
          { length: res.addedPages },
          (_, i) => res.insertAtIndex + i,
        );
        const nextToken = ++docTokenCounterRef.current;

        if (res.paddedOld) {
          alignedPairKeyRef.current = `${nextToken}:${newDoc.docToken}`;
          setOldDoc((prev) =>
            prev && prev.docToken === oldDoc.docToken
              ? {
                  ...prev,
                  bytes: aligned.oldBytes,
                  analyzedPages: aligned.oldPages,
                  meta: deriveMetaFromAnalyzed(aligned.oldPages),
                  docToken: nextToken,
                  alignedAddedPages: (prev.alignedAddedPages ?? 0) + res.addedPages,
                  paddedPageIndices: paddedIndices,
                }
              : prev,
          );
        } else {
          alignedPairKeyRef.current = `${oldDoc.docToken}:${nextToken}`;
          setNewDoc((prev) =>
            prev && prev.docToken === newDoc.docToken
              ? {
                  ...prev,
                  bytes: aligned.newBytes,
                  analyzedPages: aligned.newPages,
                  meta: deriveMetaFromAnalyzed(aligned.newPages),
                  docToken: nextToken,
                  alignedAddedPages: (prev.alignedAddedPages ?? 0) + res.addedPages,
                  paddedPageIndices: paddedIndices,
                }
              : prev,
          );
        }

        setAlignResult(res);
        showToast(formatSignatureAlignTagText(res));
      } catch (err) {
        if (!cancelled) {
          alignedPairKeyRef.current = pairKey;
          showToast(`签字页自动对齐失败：${extractErrorMessage(err)}`, true);
        }
      }
    };
    void runAlign();
    return () => {
      cancelled = true;
    };
  }, [oldDoc, newDoc, showToast]);

  const applyLoadedDoc = useCallback(
    (side: 'old' | 'new', loaded: LoadedPdfDoc) => {
      alignedPairKeyRef.current = '';
      setAlignResult(null);
      if (side === 'old') {
        setOldDoc(loaded);
        setOldCaseInput(loaded.caseNo);
        onResetOldSide();
        if (oldColBodyRef.current) oldColBodyRef.current.scrollTop = 0;
      } else {
        setNewDoc(loaded);
        setNewCaseInput(loaded.caseNo);
        onResetNewSide();
        if (newColBodyRef.current) newColBodyRef.current.scrollTop = 0;
      }
    },
    [oldColBodyRef, newColBodyRef, onResetOldSide, onResetNewSide],
  );

  const loadPdfByCaseNo = useCallback(
    async (side: 'old' | 'new', rawCaseNo: string) => {
      const caseNo = rawCaseNo.trim();
      if (!caseNo) {
        showToast(`请输入${side === 'old' ? '来源老单' : '目标新单'}单据号`, true);
        return;
      }
      const setBusy = side === 'old' ? setLoadingOld : setLoadingNew;
      const seqRef = side === 'old' ? oldLoadSeqRef : newLoadSeqRef;
      const seq = ++seqRef.current;
      setBusy(true);
      try {
        const res = await queryWorks({
          field: 'caseNo',
          value: caseNo,
          startMonth: '',
          endMonth: '',
          rangeMode: false,
          recordHistory: false,
        });
        if (!mountedRef.current || seq !== seqRef.current) return;
        const work = res.works[0];
        if (!work) throw new Error(`未查询到单据号 ${caseNo} 对应的工单记录`);

        const bucketName = resolveWorkObsBucket(work, settings);
        const objectName = `${String(work.caseNo ?? caseNo)}.pdf`;
        const ext8 = String(work.ext8 ?? '0').trim() || '0';
        const regionCode = String(work.regionCode ?? '').trim();

        const obs = await downloadObsFileBytes({
          bucketName,
          objectName,
          ext8,
          expectedKind: 'pdf',
        });
        if (!mountedRef.current || seq !== seqRef.current) return;
        // 单次调用 analyzePdfDocument（不与 loadPdfMeta 并发抢占引用计数，确保每页 page.cleanup() 100% 生效）
        const analyzed = await analyzePdfDocument(obs.bytes);
        if (!mountedRef.current || seq !== seqRef.current) return;
        const meta = deriveMetaFromAnalyzed(analyzed.pages);
        const loaded: LoadedPdfDoc = {
          caseNo: String(work.caseNo ?? caseNo),
          bucketName,
          objectName,
          ext8,
          regionCode,
          sourceKind: 'obs',
          bytes: obs.bytes,
          originalBytes: obs.bytes,
          meta,
          analyzedPages: analyzed.pages,
          docToken: ++docTokenCounterRef.current,
          work,
        };
        applyLoadedDoc(side, loaded);
        const totalImgs = analyzed.pages.reduce((sum, p) => sum + p.images.length, 0);
        showToast(
          `已加载${side === 'old' ? '老单' : '新单'} ${loaded.caseNo}（${meta.pageCount} 页 · ${totalImgs} 张内嵌图 · ${formatByteSize(obs.bytes.length)}）`,
        );
        void refreshLogs();
      } catch (err) {
        if (!mountedRef.current || seq !== seqRef.current) return;
        showToast(`加载${side === 'old' ? '老单' : '新单'}失败：${extractErrorMessage(err)}`, true);
        void refreshLogs();
      } finally {
        if (mountedRef.current && seq === seqRef.current) {
          setBusy(false);
        }
      }
    },
    [settings, showToast, refreshLogs, applyLoadedDoc],
  );

  // 响应从工单核查单侧或双选送入的单据对（仅对非空侧赋值与加载，避免清空对侧并误弹空单号报错）
  useEffect(() => {
    if (!editorSeedPair) return;
    const oldCaseNo = editorSeedPair.oldCaseNo.trim();
    const newCaseNo = editorSeedPair.newCaseNo.trim();
    clearEditorSeedPair();
    if (oldCaseNo) {
      setOldCaseInput(oldCaseNo);
      void loadPdfByCaseNo('old', oldCaseNo);
    }
    if (newCaseNo) {
      setNewCaseInput(newCaseNo);
      void loadPdfByCaseNo('new', newCaseNo);
    }
  }, [editorSeedPair, clearEditorSeedPair, loadPdfByCaseNo]);

  const handleImportLocalPdf = useCallback(
    async (side: 'old' | 'new', e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const setBusy = side === 'old' ? setLoadingOld : setLoadingNew;
      const seqRef = side === 'old' ? oldLoadSeqRef : newLoadSeqRef;
      const seq = ++seqRef.current;
      setBusy(true);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!mountedRef.current || seq !== seqRef.current) return;
        const analyzed = await analyzePdfDocument(bytes);
        if (!mountedRef.current || seq !== seqRef.current) return;
        const meta = deriveMetaFromAnalyzed(analyzed.pages);
        const baseName = file.name.replace(/\.pdf$/i, '');
        const loaded: LoadedPdfDoc = {
          caseNo: baseName,
          bucketName: settings.bucket.trim() || '',
          objectName: file.name,
          ext8: '0',
          regionCode: '',
          sourceKind: 'local',
          bytes,
          originalBytes: bytes,
          meta,
          analyzedPages: analyzed.pages,
          docToken: ++docTokenCounterRef.current,
        };
        applyLoadedDoc(side, loaded);
        const totalImgs = analyzed.pages.reduce((sum, p) => sum + p.images.length, 0);
        showToast(`已导入本地 PDF「${file.name}」（${meta.pageCount} 页 · ${totalImgs} 张内嵌图）`);
      } catch (err) {
        if (!mountedRef.current || seq !== seqRef.current) return;
        showToast(`解析本地 PDF 失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current && seq === seqRef.current) {
          setBusy(false);
        }
      }
    },
    [settings.bucket, applyLoadedDoc, showToast],
  );

  // 应用 pageOps 生成目标预览字节并原地派生页面列表（零二次 analyzePdfDocument）
  useEffect(() => {
    let cancelled = false;
    if (!newDoc) {
      setWorkingTargetBytes(null);
      setWorkingTargetPages([]);
      setWorkingTargetToken(0);
      return;
    }
    const buildPreview = async () => {
      try {
        if (pageOps.length === 0) {
          if (!cancelled) {
            setWorkingTargetBytes(newDoc.bytes);
            setWorkingTargetPages(newDoc.analyzedPages);
            setWorkingTargetToken(newDoc.docToken);
          }
          return;
        }
        const composed = await composeEditedPdf(newDoc.bytes, [], pageOps);
        const transformedPages = applyPageOpsToAnalyzedPages(newDoc.analyzedPages, pageOps);
        if (!cancelled) {
          setWorkingTargetBytes(composed);
          setWorkingTargetPages(transformedPages);
          setWorkingTargetToken(++docTokenCounterRef.current);
          setNewPage((prev) => Math.min(prev, Math.max(1, transformedPages.length)));
        }
      } catch (err) {
        if (!cancelled) {
          showToast(`更新目标页预览失败：${extractErrorMessage(err)}`, true);
        }
      }
    };
    void buildPreview();
    return () => {
      cancelled = true;
    };
  }, [newDoc, pageOps, setNewPage, showToast]);

  const loadOldDoc = useCallback(
    () => void loadPdfByCaseNo('old', oldCaseInput),
    [loadPdfByCaseNo, oldCaseInput],
  );
  const loadNewDoc = useCallback(
    () => void loadPdfByCaseNo('new', newCaseInput),
    [loadPdfByCaseNo, newCaseInput],
  );
  const importOldLocalPdf = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => void handleImportLocalPdf('old', e),
    [handleImportLocalPdf],
  );
  const importNewLocalPdf = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => void handleImportLocalPdf('new', e),
    [handleImportLocalPdf],
  );

  const workingPaddedPageIndices = useMemo(
    () =>
      newDoc
        ? applyPageOpsToPaddedIndices(
            newDoc.paddedPageIndices,
            newDoc.analyzedPages.length,
            pageOps,
          )
        : [],
    [newDoc, pageOps],
  );

  return {
    oldCaseInput,
    setOldCaseInput,
    newCaseInput,
    setNewCaseInput,
    oldDoc,
    newDoc,
    loadingOld,
    loadingNew,
    alignResult,
    workingTargetBytes,
    workingTargetPages,
    workingTargetToken,
    workingPaddedPageIndices,
    loadOldDoc,
    loadNewDoc,
    importOldLocalPdf,
    importNewLocalPdf,
  };
}
