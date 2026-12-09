import { useCallback, useEffect, useRef, useState } from 'react';
import {
  backupFileLocally,
  extractErrorMessage,
  formatByteSize,
  formatPdfOptimizeBrief,
  isTauriRuntime,
  optimizePdfBytesSafely,
  saveBytesWithDialog,
  uploadObsFile,
  type PdfOptimizeSummary,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import {
  bytesToBase64,
  composeEditedPdfBase64,
  computeSha256Hex,
  type ErasedRegion,
  type PdfPageOperation,
  type PlacedOverlay,
} from '../../lib/pdfEngine';
import type { BackupResult, LoadedPdfDoc } from './types';

export interface UseEditorExportUploadOptions {
  newDoc: LoadedPdfDoc | null;
  defaultBucket: string;
  overlays: PlacedOverlay[];
  pageOps: PdfPageOperation[];
  erasedRegions: ErasedRegion[];
  setRepairDirty: (dirty: boolean) => void;
  refreshLogs: () => Promise<void>;
  showToast: (text: string, isError?: boolean) => void;
}

interface PreparedUploadArtifact {
  bytesBase64: string;
  size: number;
  summary: PdfOptimizeSummary;
}

/**
 * 管理单据修复的本地副本导出与 3 级安全确认覆盖上传 OBS 弹窗逻辑。
 */
export function useEditorExportUpload({
  newDoc,
  defaultBucket,
  overlays,
  pageOps,
  erasedRegions,
  setRepairDirty,
  refreshLogs,
  showToast,
}: UseEditorExportUploadOptions) {
  const [exporting, setExporting] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadBucket, setUploadBucket] = useState('');
  const [uploadObject, setUploadObject] = useState('');
  const [uploadExt8, setUploadExt8] = useState('0');
  const [uploadTargetsChecked, setUploadTargetsChecked] = useState(false);
  const [backupResult, setBackupResult] = useState<BackupResult | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [uploadBackupChecked, setUploadBackupChecked] = useState(false);
  const [uploadPhrase, setUploadPhrase] = useState('');
  const [uploadingObs, setUploadingObs] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [preparingUpload, setPreparingUpload] = useState(false);
  const [preparedUpload, setPreparedUpload] = useState<PreparedUploadArtifact | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);

  const prepareSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      prepareSeqRef.current += 1;
    };
  }, []);

  const runPrepareUpload = useCallback(async () => {
    if (!newDoc) {
      setPreparedUpload(null);
      setPrepareError(null);
      setPreparingUpload(false);
      return;
    }
    const seq = ++prepareSeqRef.current;
    setPreparingUpload(true);
    setPreparedUpload(null);
    setPrepareError(null);
    try {
      const { base64, bytes } = await composeEditedPdfBase64(
        newDoc.bytes,
        overlays,
        pageOps,
        erasedRegions,
      );
      if (!mountedRef.current || seq !== prepareSeqRef.current) return;
      const optimized = await optimizePdfBytesSafely(bytes, { rawBase64: base64 });
      if (!mountedRef.current || seq !== prepareSeqRef.current) return;
      setPreparedUpload({
        bytesBase64: optimized.bytesBase64,
        size: optimized.bytes.length,
        summary: optimized.summary,
      });
    } catch (err) {
      if (!mountedRef.current || seq !== prepareSeqRef.current) return;
      setPrepareError(`合成与内置压缩失败：${extractErrorMessage(err)}`);
    } finally {
      if (mountedRef.current && seq === prepareSeqRef.current) {
        setPreparingUpload(false);
      }
    }
  }, [newDoc, overlays, pageOps, erasedRegions]);

  // 弹窗打开或编辑态变化时自动预合成与内置压缩；弹窗关闭时清理缓存释放大字节
  useEffect(() => {
    if (!uploadModalOpen || !newDoc) {
      prepareSeqRef.current += 1;
      setPreparingUpload(false);
      setPreparedUpload(null);
      setPrepareError(null);
      return;
    }
    void runPrepareUpload();
  }, [uploadModalOpen, newDoc, runPrepareUpload]);

  const handleExportLocalPdf = useCallback(async () => {
    if (!newDoc) {
      showToast('请先加载目标新单据 PDF', true);
      return;
    }
    setExporting(true);
    try {
      const { base64, bytes } = await composeEditedPdfBase64(
        newDoc.bytes,
        overlays,
        pageOps,
        erasedRegions,
      );
      const optimized = await optimizePdfBytesSafely(bytes, { rawBase64: base64 });
      const safeName = sanitizeFileName(`${newDoc.caseNo}_repaired.pdf`, 'repaired.pdf');
      const savedPath = await saveBytesWithDialog(
        safeName,
        optimized.bytesBase64,
        'application/pdf',
        [{ name: 'PDF 文档', extensions: ['pdf'] }],
      );
      if (savedPath) {
        setRepairDirty(false);
        showToast(
          `已导出修复件（${formatPdfOptimizeBrief(optimized.summary)}）：${savedPath}`,
        );
      }
    } catch (err) {
      showToast(`导出本地 PDF 失败：${extractErrorMessage(err)}`, true);
    } finally {
      setExporting(false);
    }
  }, [newDoc, overlays, pageOps, erasedRegions, setRepairDirty, showToast]);

  const openUploadModal = useCallback(() => {
    if (!newDoc) {
      showToast('请先加载目标新单据 PDF', true);
      return;
    }
    setUploadBucket(
      newDoc.bucketName ||
        defaultBucket.trim() ||
        (newDoc.regionCode ? `receipt${newDoc.regionCode}` : ''),
    );
    setUploadObject(newDoc.objectName || `${newDoc.caseNo}.pdf`);
    setUploadExt8(newDoc.ext8 || '0');
    setUploadTargetsChecked(false);
    setBackupResult(null);
    setUploadBackupChecked(false);
    setUploadPhrase('');
    setUploadError(null);
    setUploadModalOpen(true);
  }, [newDoc, defaultBucket, showToast]);

  const handleBackupOriginal = useCallback(async () => {
    if (!newDoc || backingUp) return;
    setBackingUp(true);
    setUploadError(null);
    try {
      // 始终备份加载时的原始线上原件（未受签字页自动补齐影响）
      const origBytes = newDoc.originalBytes;
      const origBase64 = bytesToBase64(origBytes);
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const fileName = sanitizeFileName(`${newDoc.caseNo}_orig_${stamp}.pdf`, `orig_${stamp}.pdf`);
      try {
        const res = await backupFileLocally(fileName, origBase64, '单据修复');
        setBackupResult(res);
      } catch (backupErr) {
        if (isTauriRuntime()) {
          throw new Error(`原件本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`);
        }
        const sha256 = await computeSha256Hex(origBytes);
        setBackupResult({
          path: `下载/单据修复备份/单据修复/${fileName}`,
          size: origBytes.length,
          sha256,
        });
      }
      showToast('已完成原始线上原件本地备份并校验 SHA-256');
    } catch (err) {
      setUploadError(`本地备份失败：${extractErrorMessage(err)}`);
    } finally {
      setBackingUp(false);
    }
  }, [newDoc, backingUp, showToast]);

  const handleConfirmUploadObs = useCallback(async () => {
    if (!newDoc || uploadingObs || preparingUpload) return;
    if (!uploadBucket.trim() || !uploadObject.trim()) {
      setUploadError('目标 OBS 桶名与对象名不能为空');
      return;
    }
    if (!uploadTargetsChecked || !uploadBackupChecked) {
      setUploadError('请先完成目标核对与原件备份确认');
      return;
    }
    if (uploadPhrase.trim() !== '覆盖上传') {
      setUploadError('请手动输入确认口令「覆盖上传」');
      return;
    }
    setUploadingObs(true);
    setUploadError(null);
    try {
      let bytesBase64: string;
      let finalSize: number;
      if (preparedUpload) {
        bytesBase64 = preparedUpload.bytesBase64;
        finalSize = preparedUpload.size;
      } else {
        const composed = await composeEditedPdfBase64(
          newDoc.bytes,
          overlays,
          pageOps,
          erasedRegions,
        );
        const optimized = await optimizePdfBytesSafely(composed.bytes, {
          rawBase64: composed.base64,
        });
        bytesBase64 = optimized.bytesBase64;
        finalSize = optimized.bytes.length;
      }
      const res = await uploadObsFile({
        bucketName: uploadBucket.trim(),
        objectName: uploadObject.trim(),
        ext8: uploadExt8.trim() || '0',
        fileName: uploadObject.trim(),
        bytesBase64,
      });
      void refreshLogs();
      if (!res.success) {
        setUploadError(`上传失败：HTTP ${res.status} · 响应：${res.body || '<空>'}`);
        return;
      }
      setRepairDirty(false);
      setUploadModalOpen(false);
      showToast(
        `覆盖上传 OBS 成功（${uploadBucket.trim()} / ${uploadObject.trim()} · ${formatByteSize(finalSize)} · ${res.durationMs}ms）`,
      );
    } catch (err) {
      setUploadError(`覆盖上传 OBS 异常：${extractErrorMessage(err)}`);
      void refreshLogs();
    } finally {
      setUploadingObs(false);
    }
  }, [
    newDoc,
    uploadingObs,
    preparingUpload,
    preparedUpload,
    uploadBucket,
    uploadObject,
    uploadExt8,
    uploadTargetsChecked,
    uploadBackupChecked,
    uploadPhrase,
    overlays,
    pageOps,
    erasedRegions,
    refreshLogs,
    setRepairDirty,
    showToast,
  ]);

  return {
    exporting,
    handleExportLocalPdf,
    uploadModalOpen,
    setUploadModalOpen,
    uploadBucket,
    setUploadBucket,
    uploadObject,
    setUploadObject,
    uploadExt8,
    setUploadExt8,
    uploadTargetsChecked,
    setUploadTargetsChecked,
    backupResult,
    backingUp,
    uploadBackupChecked,
    setUploadBackupChecked,
    uploadPhrase,
    setUploadPhrase,
    uploadingObs,
    uploadError,
    preparingUpload,
    optimizeInfo: preparedUpload?.summary ?? null,
    prepareError,
    retryPrepareUpload: runPrepareUpload,
    openUploadModal,
    handleBackupOriginal,
    handleConfirmUploadObs,
  };
}
