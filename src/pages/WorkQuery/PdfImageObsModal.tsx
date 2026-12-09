import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Row,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { CheckCircle2, Download, Upload } from 'lucide-react';
import type { ConnectionSettings, JsonRecord } from '../../types/ipc';
import type { EnvRiskLevel } from '../../store/appStore';
import {
  AntiPastePhraseInput,
  OBS_CONFIRM_PHRASE,
  ObsStagedUploadModal,
} from '../../components/Modals/ObsWriteGuard';
import {
  backupFileLocally,
  downloadObsFileBytes,
  extractErrorMessage,
  isTauriRuntime,
  queryWorkExtraPictures,
  queryWorkLinked,
  resolvePicObsTarget,
  uint8ArrayToBase64,
  uploadObsFile,
  type PicObsTarget,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { extractRegionAsPng, type CropRectNormalized } from '../../lib/pdfEngine';

export interface SelectedSourceItem {
  pageIndex: number; // 0-based
  rect: CropRectNormalized;
  label: string;
  isDetected: boolean;
  dimsText: string;
}

interface LinkedPicCandidate {
  record: JsonRecord;
  sourceKind: 'case' | 'extra';
}

type RemoteBackupState =
  | { targetKey: string; status: 'backed_up'; path: string }
  | { targetKey: string; status: 'remote_not_found' }
  | { targetKey: string; status: 'browser_preview' };

interface PdfImageObsModalProps {
  open: boolean;
  work: JsonRecord;
  settings: ConnectionSettings;
  envName: string;
  envLevel: EnvRiskLevel;
  resolvedBucket: string;
  ext8: string;
  pdfBytes: Uint8Array | null;
  selection: SelectedSourceItem | null;
  onClose: () => void;
  onUploaded: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

function isObsHttp404Error(message: string): boolean {
  if (/NoSuchBucket|桶不存在/i.test(message)) {
    return false;
  }
  return (
    /\bHTTP\s+404\b/i.test(message) ||
    /\b404\s+Not\s+Found\b/i.test(message) ||
    /\bNoSuchKey\b/i.test(message) ||
    /\bObjectNotFound\b/i.test(message) ||
    /(?:key|object|file)\s+does\s+not\s+exist/i.test(message) ||
    /(?:对象|文件)不存在/.test(message)
  );
}

async function encodeCroppedBytesToBase64(
  pngBytes: Uint8Array,
  targetObjectName: string,
): Promise<string> {
  const isJpeg = /\.(jpe?g)$/i.test(targetObjectName.trim());
  if (!isJpeg) {
    return uint8ArrayToBase64(pngBytes);
  }

  const blob = new Blob([pngBytes as BlobPart], { type: 'image/png' });
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | null = null;
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(blob);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建编码画布');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
    } else {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('无法解码裁切图像'));
        });
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建编码画布');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('JPEG 图像异步编码失败'));
        },
        'image/jpeg',
        0.92,
      );
    });
    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return uint8ArrayToBase64(jpegBytes);
  } finally {
    bitmap?.close?.();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export const PdfImageObsModal: React.FC<PdfImageObsModalProps> = React.memo(
  ({
    open,
    work,
    settings,
    envName,
    envLevel,
    resolvedBucket,
    ext8,
    pdfBytes,
    selection,
    onClose,
    onUploaded,
    showToast,
  }) => {
    const caseNo = String(work.caseNo ?? '').trim();
    const opMonth = String(work.opMonth ?? '').trim();

    const [extracting, setExtracting] = useState(false);
    const [croppedPngBytes, setCroppedPngBytes] = useState<Uint8Array | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [croppedDims, setCroppedDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const [picCandidates, setPicCandidates] = useState<LinkedPicCandidate[]>([]);
    const [loadingPics, setLoadingPics] = useState(false);
    const [selectedPicIdx, setSelectedPicIdx] = useState(0);
    const [customBucket, setCustomBucket] = useState('');
    const [customObject, setCustomObject] = useState('');
    const [customExt8, setCustomExt8] = useState('0');
    const [backupState, setBackupState] = useState<RemoteBackupState | null>(null);
    const [backingUp, setBackingUp] = useState(false);
    const [confirmText, setConfirmText] = useState('');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);

    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const showToastRef = useRef(showToast);
    showToastRef.current = showToast;
    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    // 通过 ObjectURL 预览裁切结果，关闭弹窗或切换选区立即释放，避免常驻大 Base64 字符串
    useEffect(() => {
      if (!open || !croppedPngBytes || croppedPngBytes.byteLength === 0) {
        setPreviewUrl(null);
        return;
      }
      const url = URL.createObjectURL(new Blob([croppedPngBytes as BlobPart], { type: 'image/png' }));
      setPreviewUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }, [open, croppedPngBytes]);

    useEffect(() => {
      if (!open || !pdfBytes || !selection) {
        if (!open) {
          setCroppedPngBytes(null);
          setConfirmText('');
          setErrorMessage(null);
          setBackupState(null);
        }
        return;
      }
      let cancelled = false;

      setConfirmText('');
      setErrorMessage(null);
      setBackupState(null);
      setCroppedPngBytes(null);
      setCroppedDims({ w: 0, h: 0 });
      setExtracting(true);

      void extractRegionAsPng(pdfBytes, selection.pageIndex + 1, selection.rect, {
        scale: 2.6,
        removeWhiteBg: false,
        includeDataUrl: false,
      })
        .then((extracted) => {
          if (cancelled) return;
          setCroppedPngBytes(extracted.pngBytes);
          setCroppedDims({ w: extracted.width, h: extracted.height });
        })
        .catch((err) => {
          if (cancelled) return;
          showToastRef.current(`提取高清图片失败：${extractErrorMessage(err)}`, true);
          onCloseRef.current();
        })
        .finally(() => {
          if (!cancelled) setExtracting(false);
        });

      setLoadingPics(true);
      void (async () => {
        const caseRows = caseNo
          ? await queryWorkLinked('picture', caseNo, opMonth || undefined)
          : [];
        let extraRows: JsonRecord[] = [];
        try {
          const extraRes = await queryWorkExtraPictures(work, caseRows);
          extraRows = extraRes.records;
        } catch {
          // 附加图片查询异常时不阻断本单图片列表展示
          extraRows = [];
        }
        const merged: LinkedPicCandidate[] = [
          ...caseRows.map((record) => ({ record, sourceKind: 'case' as const })),
          ...extraRows.map((record) => ({ record, sourceKind: 'extra' as const })),
        ];
        if (cancelled) return;
        setPicCandidates(merged);
        setSelectedPicIdx(0);
        if (merged.length > 0) {
          try {
            const t = resolvePicObsTarget(merged[0].record, work, settings);
            setCustomBucket(t.bucketName);
            setCustomObject(t.objectName);
            setCustomExt8(t.ext8);
            return;
          } catch {
            // fallback
          }
        }
        setCustomBucket(resolvedBucket);
        setCustomObject(`${caseNo || 'work'}_p${selection.pageIndex + 1}.jpg`);
        setCustomExt8(ext8);
      })()
        .catch((err) => {
          if (cancelled) return;
          showToastRef.current(
            `查询 WO_PIC_INFO 失败，请手动填写目标对象：${extractErrorMessage(err)}`,
            true,
          );
          setPicCandidates([]);
          setCustomBucket(resolvedBucket);
          setCustomObject(`${caseNo || 'work'}_p${selection.pageIndex + 1}.jpg`);
          setCustomExt8(ext8);
        })
        .finally(() => {
          if (!cancelled) setLoadingPics(false);
        });

      return () => {
        cancelled = true;
      };
    }, [open, pdfBytes, selection, caseNo, opMonth, work, settings, resolvedBucket, ext8]);

    const currentTargetKey = useMemo(
      () => `${customBucket.trim()}/${customObject.trim()}#${customExt8.trim() || '0'}`,
      [customBucket, customObject, customExt8],
    );

    const activeBackup =
      backupState && backupState.targetKey === currentTargetKey ? backupState : null;

    const selectPicRecord = (idx: number) => {
      setSelectedPicIdx(idx);
      const item = picCandidates[idx];
      if (!item) return;
      try {
        const t = resolvePicObsTarget(item.record, work, settings);
        setCustomBucket(t.bucketName);
        setCustomObject(t.objectName);
        setCustomExt8(t.ext8);
        setErrorMessage(null);
      } catch (err) {
        showToast(extractErrorMessage(err), true);
      }
    };

    const runRemoteBackupCheck = async (): Promise<RemoteBackupState> => {
      const bucketName = customBucket.trim();
      const objectName = customObject.trim();
      const targetExt8 = customExt8.trim() || '0';
      if (!bucketName || !objectName) {
        throw new Error('请先填写目标 OBS 桶名和对象名');
      }
      if (!isTauriRuntime()) {
        const previewState: RemoteBackupState = {
          targetKey: currentTargetKey,
          status: 'browser_preview',
        };
        setBackupState(previewState);
        return previewState;
      }

      let remoteBytes: Uint8Array | null = null;
      try {
        const dl = await downloadObsFileBytes({
          bucketName,
          objectName,
          ext8: targetExt8,
          expectedKind: 'image',
        });
        remoteBytes = dl.bytes;
      } catch (dlErr) {
        const msg = extractErrorMessage(dlErr);
        if (isObsHttp404Error(msg)) {
          const notFoundState: RemoteBackupState = {
            targetKey: currentTargetKey,
            status: 'remote_not_found',
          };
          if (mountedRef.current) setBackupState(notFoundState);
          return notFoundState;
        }
        throw new Error(`拉取远端原图备份失败，已阻断覆盖上传：${msg}`);
      }

      try {
        const safeName = sanitizeFileName(objectName, 'original_pic.jpg');
        const safeSubDir = sanitizeFileName(caseNo ? `${caseNo}_pics` : 'work_pics', 'work_pics');
        const bk = await backupFileLocally(safeName, uint8ArrayToBase64(remoteBytes), safeSubDir);
        const doneState: RemoteBackupState = {
          targetKey: currentTargetKey,
          status: 'backed_up',
          path: bk.path,
        };
        if (mountedRef.current) setBackupState(doneState);
        return doneState;
      } catch (bkErr) {
        throw new Error(`远端原图本地备份落盘失败，已阻断覆盖上传：${extractErrorMessage(bkErr)}`);
      }
    };

    const handleManualBackup = async () => {
      if (backingUp || uploading) return;
      setBackingUp(true);
      setErrorMessage(null);
      try {
        const res = await runRemoteBackupCheck();
        if (res.status === 'backed_up') {
          showToast(`远端原图已本地备份：${res.path}`);
        } else if (res.status === 'remote_not_found') {
          showToast('检测完成：远端无原件（HTTP 404，属新增补传）');
        }
      } catch (err) {
        const msg = extractErrorMessage(err);
        setErrorMessage(msg);
        showToast(msg, true);
      } finally {
        if (mountedRef.current) setBackingUp(false);
      }
    };

    const handleUpload = async () => {
      if (!croppedPngBytes) {
        showToast('待补传图片尚未提取完成', true);
        return;
      }
      if (!customBucket.trim() || !customObject.trim()) {
        showToast('请填写目标 OBS 桶名和对象名', true);
        return;
      }
      if (confirmText.trim() !== OBS_CONFIRM_PHRASE) {
        showToast(`请输入确认口令「${OBS_CONFIRM_PHRASE}」后再执行写入`, true);
        return;
      }
      setUploading(true);
      setErrorMessage(null);
      try {
        if (!activeBackup) {
          await runRemoteBackupCheck();
        }
        const bytesBase64 = await encodeCroppedBytesToBase64(croppedPngBytes, customObject);
        const res = await uploadObsFile({
          bucketName: customBucket.trim(),
          objectName: customObject.trim(),
          ext8: customExt8.trim() || '0',
          fileName: customObject.trim(),
          bytesBase64,
        });
        if (!res.success) {
          onUploaded();
          throw new Error(`OBS 返回未确认成功（HTTP ${res.status}）：${res.body}`);
        }
        onUploaded();
        showToast(`已成功补传图片至 OBS：${customBucket.trim()} / ${customObject.trim()}`);
        onClose();
      } catch (err) {
        if (mountedRef.current) {
          const msg = extractErrorMessage(err);
          setErrorMessage(msg);
          showToast(`补传 OBS 失败：${msg}`, true);
        }
      } finally {
        if (mountedRef.current) setUploading(false);
      }
    };

    const shortEnv = envName.split(' · ')[0];
    const locked = uploading || backingUp;
    const sourceInfo = selection
      ? `第 ${selection.pageIndex + 1} 页 · ${selection.label}（${selection.isDetected ? '内嵌图片直选' : '手动框选'}）`
      : '';

    const currentStep = useMemo(() => {
      if (!customBucket.trim() || !customObject.trim()) return 0;
      if (!activeBackup) return 1;
      return 2;
    }, [activeBackup, customBucket, customObject]);

    return (
      <ObsStagedUploadModal
        open={open}
        width={680}
        locked={locked}
        title="PDF 图片补传 OBS（关联 WO_PIC_INFO / 附加图片）"
        subtitle={
          <>
            单据 {caseNo || '—'} · {sourceInfo}
            {croppedDims.w > 0 ? ` · ${croppedDims.w}×${croppedDims.h}px` : ''}
          </>
        }
        envName={envName}
        envLevel={envLevel}
        currentStep={currentStep}
        stepItems={[
          { title: '选择目标对象', content: '图片信息 / 附加图片' },
          { title: '原图备份核验', content: '备份原件或 404 新增' },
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
              disabled={
                extracting ||
                !croppedPngBytes ||
                backingUp ||
                !customBucket.trim() ||
                !customObject.trim() ||
                confirmText.trim() !== OBS_CONFIRM_PHRASE
              }
              icon={<Upload size={14} />}
              onClick={() => void handleUpload()}
            >
              {uploading ? '正在备份核验并上传 OBS…' : `确认覆盖上传至 ${shortEnv}`}
            </Button>
          </Space>
        }
      >
        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>① 待补传高清图像预览</span>}
          extra={
            croppedDims.w > 0 ? (
              <Tag className="mono" color="blue" style={{ margin: 0 }}>
                {croppedDims.w} × {croppedDims.h} px
              </Tag>
            ) : null
          }
        >
          <div
            style={{
              background: '#ffffff',
              border: '1px solid var(--line)',
              borderRadius: 7,
              padding: 10,
              minHeight: 108,
              maxHeight: 184,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            {extracting ? (
              <Space size={8}>
                <Spin size="small" />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  正在高清提取图片…
                </Typography.Text>
              </Space>
            ) : previewUrl ? (
              <img
                src={previewUrl}
                alt="待补传图片预览"
                style={{ maxHeight: 160, maxWidth: '100%', objectFit: 'contain' }}
              />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无预览" />
            )}
          </div>
        </Card>

        <Card
          size="small"
          className="v4-card"
          title={
            <span style={{ fontWeight: 700, fontSize: 12.5 }}>
              ② 选择关联 WO_PIC_INFO 记录（含本单图片信息与 picSeq=sysAccept 附加图片）
            </span>
          }
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 9 } }}
        >
          {loadingPics ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' }}>
              <Spin size="small" />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                正在联合查询图片信息与附加图片（WO_PIC_INFO）…
              </Typography.Text>
            </div>
          ) : picCandidates.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                maxHeight: 164,
                overflowY: 'auto',
              }}
            >
              {picCandidates.map((cand, idx) => {
                const rec = cand.record;
                let target: PicObsTarget | null = null;
                try {
                  target = resolvePicObsTarget(rec, work, settings);
                } catch {
                  target = null;
                }
                const active = idx === selectedPicIdx;
                return (
                  <div
                    key={`${cand.sourceKind}-${String(rec.id ?? idx)}-${String(rec.picPath ?? '')}`}
                    onClick={() => selectPicRecord(idx)}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 7,
                      cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--accent)' : 'var(--line)'}`,
                      background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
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
                      <Space size={6}>
                        <Tag
                          color={cand.sourceKind === 'extra' ? 'purple' : 'cyan'}
                          style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}
                        >
                          {cand.sourceKind === 'extra' ? '附加图片' : '图片信息'}
                        </Tag>
                        <span style={{ fontWeight: 700, fontSize: 12 }}>
                          {String(rec.picTypeName ?? rec.picSeq ?? `图片 #${idx + 1}`)}
                        </span>
                      </Space>
                      {target && (
                        <Tag color="blue" className="mono" style={{ margin: 0, fontSize: 11 }}>
                          {target.bucketName} / ext8={target.ext8}
                        </Tag>
                      )}
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: 'var(--muted)',
                        marginTop: 2,
                        wordBreak: 'break-all',
                      }}
                    >
                      {String(rec.picPath ?? '')}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <Alert
              type="info"
              showIcon
              title="当前工单未返回 WO_PIC_INFO 及附加图片记录，请在下方手动确认目标 OBS 位置。"
            />
          )}

          <Row gutter={10}>
            <Col span={16}>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
                目标桶名 (bucketName) *
              </div>
              <Input
                size="small"
                className="mono"
                value={customBucket}
                onChange={(e) => setCustomBucket(e.target.value)}
                disabled={locked}
              />
            </Col>
            <Col span={8}>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
                加密标识 (ext8)
              </div>
              <Input
                size="small"
                className="mono"
                value={customExt8}
                onChange={(e) => setCustomExt8(e.target.value)}
                disabled={locked}
              />
            </Col>
          </Row>
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
              目标对象名 (objectName，.jpg/.jpeg 将自动合成白底 RGB JPEG) *
            </div>
            <Input
              size="small"
              className="mono"
              value={customObject}
              onChange={(e) => setCustomObject(e.target.value)}
              disabled={locked}
            />
          </div>
        </Card>

        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>③ 远端原图备份与安全口令确认</span>}
          extra={
            <Button
              size="small"
              loading={backingUp}
              disabled={!customBucket.trim() || !customObject.trim() || locked}
              icon={<Download size={12} />}
              onClick={() => void handleManualBackup()}
            >
              {activeBackup ? '重新核验/备份原图' : '预检并备份远端原图'}
            </Button>
          }
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 10 } }}
        >
          {activeBackup?.status === 'backed_up' ? (
            <Alert
              type="success"
              showIcon
              icon={<CheckCircle2 size={14} />}
              title="远端原图已备份至本地"
              description={<span className="mono">{activeBackup.path}</span>}
            />
          ) : activeBackup?.status === 'remote_not_found' ? (
            <Alert
              type="info"
              showIcon
              title="远端无原件（HTTP 404，新增补传）"
              description="目标 OBS 路径当前不存在历史图片，本次上传将作为新增补传写入，无覆盖风险。"
            />
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              点击右上角「预检并备份远端原图」或在提交上传时自动执行：若远端存在原图将强制备份到本地（失败即阻断），若返回 HTTP 404 则标记「远端无原件」放行新增补传。
            </Typography.Text>
          )}

          <AntiPastePhraseInput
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

PdfImageObsModal.displayName = 'PdfImageObsModal';
