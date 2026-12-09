import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Space, Switch, Tag, Typography } from 'antd';
import { CheckCircle2, Download, FileArchive, FileUp, Sparkles, Upload } from 'lucide-react';
import type { EnvRiskLevel } from '../../store/appStore';
import {
  AntiPastePhraseInput,
  OBS_CONFIRM_PHRASE,
  ObsStagedUploadModal,
} from '../../components/Modals/ObsWriteGuard';
import { PdfOptimizeBadges } from '../../components/Pdf';
import {
  backupFileLocally,
  extractErrorMessage,
  formatByteSize,
  formatPdfOptimizeBrief,
  isTauriRuntime,
  optimizePdfBytesSafely,
  PDF_UPLOAD_FILE_LIMIT,
  PDF_UPLOAD_LIMIT_BYTES,
  uint8ArrayToBase64,
  uploadObsFile,
  type PdfOptimizeSummary,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';

interface PdfUploadRepairModalProps {
  open: boolean;
  caseNo: string;
  resolvedBucket: string;
  objectName: string;
  ext8: string;
  pdfBytes: Uint8Array | null;
  envName: string;
  envLevel: EnvRiskLevel;
  onClose: () => void;
  onUploaded: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

interface SelectedRepairPdf {
  name: string;
  size: number;
  bytes: Uint8Array;
}

interface OptimizedRepairPdf {
  bytes: Uint8Array;
  size: number;
  summary: PdfOptimizeSummary;
}

export const PdfUploadRepairModal: React.FC<PdfUploadRepairModalProps> = React.memo(
  ({
    open,
    caseNo,
    resolvedBucket,
    objectName,
    ext8,
    pdfBytes,
    envName,
    envLevel,
    onClose,
    onUploaded,
    showToast,
  }) => {
    const [repairFile, setRepairFile] = useState<SelectedRepairPdf | null>(null);
    const [autoOptimize, setAutoOptimize] = useState(true);
    const [optimizing, setOptimizing] = useState(false);
    const [optimizedResult, setOptimizedResult] = useState<OptimizedRepairPdf | null>(null);
    const [backupDonePath, setBackupDonePath] = useState<string | null>(null);
    const [backingUp, setBackingUp] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [confirmText, setConfirmText] = useState('');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const wasOpenRef = useRef(false);
    const optimizeSeqRef = useRef(0);
    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        optimizeSeqRef.current += 1;
      };
    }, []);

    // 每次重新打开弹窗或切换单据时重置状态，防止旧确认口令与已选文件残留
    useEffect(() => {
      const opening = open && !wasOpenRef.current;
      wasOpenRef.current = open;
      if (!open) {
        optimizeSeqRef.current += 1;
        return;
      }
      if (!opening) return;
      optimizeSeqRef.current += 1;
      setRepairFile(null);
      setAutoOptimize(true);
      setOptimizing(false);
      setOptimizedResult(null);
      setBackupDonePath(null);
      setConfirmText('');
      setErrorMessage(null);
    }, [open, caseNo]);

    const handleSelectRepairPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        optimizeSeqRef.current += 1;
        setOptimizing(false);
        setOptimizedResult(null);
        setErrorMessage(null);
        setRepairFile({
          name: file.name,
          size: bytes.length,
          bytes,
        });
      } catch (err) {
        showToast(`读取本地 PDF 失败：${extractErrorMessage(err)}`, true);
      } finally {
        e.target.value = '';
      }
    };

    const handlePreOptimize = async () => {
      if (!repairFile || optimizing || uploading) return;
      const seq = ++optimizeSeqRef.current;
      setOptimizing(true);
      try {
        const res = await optimizePdfBytesSafely(repairFile.bytes);
        if (!mountedRef.current || seq !== optimizeSeqRef.current) return;
        setOptimizedResult({
          bytes: res.bytes,
          size: res.bytes.length,
          summary: res.summary,
        });
        showToast(`预压缩检查完成：${formatPdfOptimizeBrief(res.summary)}`);
      } catch (err) {
        if (!mountedRef.current || seq !== optimizeSeqRef.current) return;
        showToast(`预压缩检查失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current && seq === optimizeSeqRef.current) {
          setOptimizing(false);
        }
      }
    };

    const handleBackupOriginalPdf = async () => {
      if (!pdfBytes) {
        showToast('当前尚未加载线上原件 PDF，请先加载或刷新单据 PDF', true);
        return;
      }
      setBackingUp(true);
      setErrorMessage(null);
      try {
        const safeObjectName = sanitizeFileName(objectName, 'original.pdf');
        const safeSubDir = sanitizeFileName(caseNo, 'work');
        const res = await backupFileLocally(
          safeObjectName,
          uint8ArrayToBase64(pdfBytes),
          safeSubDir,
        );
        setBackupDonePath(res.path);
        showToast(`线上原件已本地备份：${res.path}`);
      } catch (err) {
        const msg = `本地备份失败：${extractErrorMessage(err)}`;
        setErrorMessage(msg);
        showToast(msg, true);
      } finally {
        setBackingUp(false);
      }
    };

    const handleConfirmUpload = async () => {
      if (!repairFile) {
        showToast('请先选择待覆盖上传的本地修复 PDF 文件', true);
        return;
      }
      if (confirmText.trim() !== OBS_CONFIRM_PHRASE) {
        showToast(`请输入确认口令「${OBS_CONFIRM_PHRASE}」后再执行写入`, true);
        return;
      }
      setUploading(true);
      setErrorMessage(null);
      try {
        if (!backupDonePath) {
          if (!pdfBytes && isTauriRuntime()) {
            throw new Error('当前尚未加载线上原件 PDF，无法完成覆盖前强制备份，请先加载单据 PDF');
          }
          if (pdfBytes) {
            const safeObjectName = sanitizeFileName(objectName, 'original.pdf');
            const safeSubDir = sanitizeFileName(caseNo, 'work');
            try {
              const bk = await backupFileLocally(
                safeObjectName,
                uint8ArrayToBase64(pdfBytes),
                safeSubDir,
              );
              setBackupDonePath(bk.path);
            } catch (backupErr) {
              if (isTauriRuntime()) {
                throw new Error(
                  `线上原件本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`,
                );
              }
            }
          }
        }

        let uploadBytes = repairFile.bytes;
        let finalSummary: PdfOptimizeSummary | null = null;
        if (autoOptimize) {
          if (optimizedResult) {
            uploadBytes = optimizedResult.bytes;
            finalSummary = optimizedResult.summary;
          } else {
            const seq = ++optimizeSeqRef.current;
            setOptimizing(true);
            try {
              const opt = await optimizePdfBytesSafely(repairFile.bytes);
              if (mountedRef.current && seq === optimizeSeqRef.current) {
                setOptimizedResult({
                  bytes: opt.bytes,
                  size: opt.bytes.length,
                  summary: opt.summary,
                });
              }
              uploadBytes = opt.bytes;
              finalSummary = opt.summary;
            } finally {
              if (mountedRef.current) {
                setOptimizing(false);
              }
            }
          }
        }

        const res = await uploadObsFile({
          bucketName: resolvedBucket,
          objectName,
          ext8,
          fileName: repairFile.name,
          bytesBase64: uint8ArrayToBase64(uploadBytes),
        });
        if (!res.success) {
          throw new Error(`覆盖上传返回异常（HTTP ${res.status}）：${res.body}`);
        }
        showToast(
          finalSummary
            ? `修复件已覆盖上传至 OBS：${resolvedBucket} / ${objectName}（${formatPdfOptimizeBrief(finalSummary)}）`
            : `修复件已覆盖上传至 OBS：${resolvedBucket} / ${objectName}（${formatByteSize(repairFile.size)}）`,
        );
        setRepairFile(null);
        setOptimizedResult(null);
        setConfirmText('');
        onClose();
        onUploaded();
      } catch (err) {
        const msg = extractErrorMessage(err);
        setErrorMessage(msg);
        showToast(`上传修复件失败：${msg}`, true);
      } finally {
        setUploading(false);
      }
    };

    const stepCurrent = useMemo(() => {
      if (!backupDonePath) return 0;
      if (!repairFile) return 1;
      return 2;
    }, [backupDonePath, repairFile]);

    const rawExceedsLimit = Boolean(repairFile && repairFile.size > PDF_UPLOAD_FILE_LIMIT);
    const locked = uploading || optimizing || backingUp;

    return (
      <ObsStagedUploadModal
        open={open}
        width={640}
        locked={locked}
        title="上传单据修复件：覆盖 OBS 原件 PDF"
        subtitle={`目标：${resolvedBucket} / ${objectName} · ext8=${ext8}`}
        envName={envName}
        envLevel={envLevel}
        currentStep={stepCurrent}
        stepItems={[
          { title: '备份原件', content: '留存回滚副本' },
          { title: '选择修复件', content: '载入并检查体积' },
          { title: '口令确认', content: `键入「${OBS_CONFIRM_PHRASE}」` },
        ]}
        errorMessage={errorMessage}
        onClose={onClose}
        footer={
          <Space>
            <Button disabled={locked} onClick={onClose}>
              取消
            </Button>
            <Button
              type="primary"
              danger
              loading={uploading}
              disabled={!repairFile || optimizing || backingUp || confirmText.trim() !== OBS_CONFIRM_PHRASE}
              icon={<Upload size={14} />}
              onClick={() => void handleConfirmUpload()}
            >
              {uploading
                ? optimizing
                  ? '正在压缩并上传…'
                  : '正在覆盖上传…'
                : '确认覆盖上传 OBS'}
            </Button>
          </Space>
        }
      >
        <Alert
          type="error"
          showIcon
          title="写操作安全护栏：覆盖操作将直接替换 OBS 上的单据 PDF"
          description={`请先备份线上原件至本地，再选择修复后的 PDF 并输入确认口令「${OBS_CONFIRM_PHRASE}」。`}
        />

        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>① 备份线上原件 PDF</span>}
          extra={
            <Button
              size="small"
              type="primary"
              loading={backingUp}
              disabled={!pdfBytes || locked}
              icon={<Download size={12} />}
              onClick={() => void handleBackupOriginalPdf()}
            >
              {backupDonePath ? '重新备份原件' : '立即备份至本地'}
            </Button>
          }
        >
          {backupDonePath ? (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircle2 size={14} />}
              title="线上原件已备份到本地"
              description={<span className="mono">{backupDonePath}</span>}
            />
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              建议先点击右上角「立即备份至本地」，确保覆盖异常时可快速回滚。
            </Typography.Text>
          )}
        </Card>

        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>② 选择本地修复 PDF 文件</span>}
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 10 } }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={handleSelectRepairPdf}
          />
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 7,
              background: 'var(--bg-subtle)',
              border: '1px dashed var(--line-strong)',
            }}
          >
            <Space size={6} wrap style={{ minWidth: 0 }}>
              <span className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                {repairFile
                  ? `${repairFile.name} (${formatByteSize(repairFile.size)})`
                  : '尚未选择本地修复 PDF 文件'}
              </span>
              {repairFile && (
                <Tag
                  color={rawExceedsLimit ? 'warning' : 'success'}
                  className="mono"
                  style={{ margin: 0 }}
                >
                  {rawExceedsLimit ? '原始超 2 MiB' : '原始 ≤ 2 MiB'}
                </Tag>
              )}
            </Space>
            <Button
              size="small"
              icon={<FileUp size={12} />}
              disabled={locked}
              onClick={() => fileInputRef.current?.click()}
            >
              选择 PDF
            </Button>
          </div>

          {repairFile && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--bg-subtle)',
                border: '1px solid var(--line)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Space size={7}>
                  <FileArchive size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    上传前自动内置压缩（适配 2 MiB 限制）
                  </span>
                  <Switch
                    size="small"
                    checked={autoOptimize}
                    disabled={locked}
                    onChange={setAutoOptimize}
                  />
                </Space>
                {autoOptimize && (
                  <Button
                    size="small"
                    loading={optimizing}
                    disabled={uploading}
                    icon={<Sparkles size={12} />}
                    onClick={() => void handlePreOptimize()}
                  >
                    {optimizedResult ? '重新预压缩检查' : '预压缩检查'}
                  </Button>
                )}
              </div>

              {autoOptimize && optimizedResult && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    paddingTop: 4,
                    borderTop: '1px dashed var(--line)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                      fontSize: 12,
                    }}
                  >
                    <Space size={6} wrap>
                      <span>压缩结果：</span>
                      <PdfOptimizeBadges
                        optimizeInfo={optimizedResult.summary}
                        byteSize={optimizedResult.size}
                      />
                    </Space>
                    <Tag
                      color={optimizedResult.summary.fits ? 'success' : 'warning'}
                      className="mono"
                      style={{ margin: 0 }}
                    >
                      {optimizedResult.summary.fits ? '≤ 2 MiB 达标' : '仍超 2 MiB'}
                    </Tag>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    档位：{optimizedResult.summary.label} · 去重对象{' '}
                    {optimizedResult.summary.objectsMerged} · 精简字体{' '}
                    {optimizedResult.summary.fontsSubset}（上传时将直接复用此压缩成品）
                  </div>
                </div>
              )}

              {autoOptimize && !optimizedResult && (
                <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                  {rawExceedsLimit
                    ? '当前文件超过 2 MiB，建议先点击「预压缩检查」确认达标，或在点击确认上传时自动内置压缩并做页数核验。'
                    : '可点击「预压缩检查」预览压缩体积，或在确认上传时自动执行内置无损压缩与页数核验。'}
                </Typography.Text>
              )}

              {autoOptimize && optimizedResult && !optimizedResult.summary.fits && (
                <Alert
                  type="warning"
                  showIcon
                  title={`压缩后体积仍超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}（当前 ${formatByteSize(optimizedResult.summary.afterSize)}），可能触发接口 413 限制`}
                  description="请确认该 PDF 是否包含超大扫描图或多余页面；如接口返回 413，请在单据修复中精简后重试。"
                />
              )}

              {!autoOptimize && rawExceedsLimit && (
                <Alert
                  type="warning"
                  showIcon
                  title={`已关闭自动压缩，当前原件 ${formatByteSize(repairFile.size)} 超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}，上传可能触发接口 413 限制`}
                />
              )}
            </div>
          )}
        </Card>

        <Card size="small" className="v4-card">
          <AntiPastePhraseInput
            labelPrefix="③ 请手动输入确认口令"
            expectedPhrase={OBS_CONFIRM_PHRASE}
            value={confirmText}
            disabled={locked}
            onChange={setConfirmText}
            onPasteBlocked={() =>
              showToast(`安全策略禁止粘贴口令，请手动键入「${OBS_CONFIRM_PHRASE}」`, true)
            }
          />
        </Card>
      </ObsStagedUploadModal>
    );
  },
);

PdfUploadRepairModal.displayName = 'PdfUploadRepairModal';
