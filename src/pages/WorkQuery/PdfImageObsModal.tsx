import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Input,
  Modal,
  Row,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { CloudUpload, Upload } from 'lucide-react';
import type { ConnectionSettings, JsonRecord } from '../../types/ipc';
import type { EnvRiskLevel } from '../../store/appStore';
import {
  extractErrorMessage,
  queryWorkLinked,
  resolvePicObsTarget,
  uploadObsFile,
  type PicObsTarget,
} from '../../lib/ipc';
import { extractRegionAsPng, type CropRectNormalized } from '../../lib/pdfEngine';

export interface SelectedSourceItem {
  pageIndex: number; // 0-based
  rect: CropRectNormalized;
  label: string;
  isDetected: boolean;
  dimsText: string;
}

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

async function encodeCroppedDataUrl(
  pngDataUrl: string,
  targetObjectName: string,
): Promise<string> {
  const isJpeg = /\.(jpe?g)$/i.test(targetObjectName.trim());
  if (!isJpeg) {
    return pngDataUrl.replace(/^data:[^;]+;base64,/, '');
  }
  const img = new Image();
  img.src = pngDataUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('无法解码裁切图像'));
  });
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('无法创建编码画布');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0);
  return c.toDataURL('image/jpeg', 0.92).replace(/^data:[^;]+;base64,/, '');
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
    const [croppedPngDataUrl, setCroppedPngDataUrl] = useState('');
    const [croppedDims, setCroppedDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const [picRecords, setPicRecords] = useState<JsonRecord[]>([]);
    const [loadingPics, setLoadingPics] = useState(false);
    const [selectedPicIdx, setSelectedPicIdx] = useState(0);
    const [customBucket, setCustomBucket] = useState('');
    const [customObject, setCustomObject] = useState('');
    const [customExt8, setCustomExt8] = useState('0');
    const [confirmOverwrite, setConfirmOverwrite] = useState(false);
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

    useEffect(() => {
      if (!open || !pdfBytes || !selection) return;
      let cancelled = false;

      setConfirmOverwrite(false);
      setCroppedPngDataUrl('');
      setCroppedDims({ w: 0, h: 0 });
      setExtracting(true);

      void extractRegionAsPng(pdfBytes, selection.pageIndex + 1, selection.rect, {
        scale: 2.6,
        removeWhiteBg: false,
      })
        .then((extracted) => {
          if (cancelled) return;
          setCroppedPngDataUrl(extracted.dataUrl);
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
      void queryWorkLinked('picture', caseNo, opMonth || undefined)
        .then((rows) => {
          if (cancelled) return;
          setPicRecords(rows);
          setSelectedPicIdx(0);
          if (rows.length > 0) {
            try {
              const t = resolvePicObsTarget(rows[0], work, settings);
              setCustomBucket(t.bucketName);
              setCustomObject(t.objectName);
              setCustomExt8(t.ext8);
              return;
            } catch { /* fallback */ }
          }
          setCustomBucket(resolvedBucket);
          setCustomObject(`${caseNo}_p${selection.pageIndex + 1}.jpg`);
          setCustomExt8(ext8);
        })
        .catch((err) => {
          if (cancelled) return;
          showToastRef.current(`查询 WO_PIC_INFO 失败，请手动填写目标对象：${extractErrorMessage(err)}`, true);
          setPicRecords([]);
          setCustomBucket(resolvedBucket);
          setCustomObject(`${caseNo}_p${selection.pageIndex + 1}.jpg`);
          setCustomExt8(ext8);
        })
        .finally(() => !cancelled && setLoadingPics(false));

      return () => {
        cancelled = true;
      };
    }, [open, pdfBytes, selection, caseNo, opMonth, work, settings, resolvedBucket, ext8]);

    const selectPicRecord = (idx: number) => {
      setSelectedPicIdx(idx);
      const rec = picRecords[idx];
      if (!rec) return;
      try {
        const t = resolvePicObsTarget(rec, work, settings);
        setCustomBucket(t.bucketName);
        setCustomObject(t.objectName);
        setCustomExt8(t.ext8);
      } catch (err) {
        showToast(extractErrorMessage(err), true);
      }
    };

    const handleUpload = async () => {
      if (!customBucket.trim() || !customObject.trim()) {
        showToast('请填写目标 OBS 桶名和对象名', true);
        return;
      }
      if (!confirmOverwrite) {
        showToast('请先勾选二次确认后再执行 OBS 覆盖上传', true);
        return;
      }
      setUploading(true);
      try {
        const bytesBase64 = await encodeCroppedDataUrl(croppedPngDataUrl, customObject);
        const res = await uploadObsFile({
          bucketName: customBucket.trim(),
          objectName: customObject.trim(),
          ext8: customExt8.trim() || '0',
          fileName: customObject.trim(),
          bytesBase64,
        });
        onUploaded();
        if (!res.success) {
          throw new Error(`OBS 返回未确认成功（HTTP ${res.status}）：${res.body}`);
        }
        showToast(`已成功补传图片至 OBS：${customBucket.trim()} / ${customObject.trim()}`);
        onClose();
      } catch (err) {
        if (mountedRef.current) {
          showToast(`补传 OBS 失败：${extractErrorMessage(err)}`, true);
        }
      } finally {
        if (mountedRef.current) setUploading(false);
      }
    };

    const envTagColor = envLevel === 'prod' ? 'error' : envLevel === 'gray' ? 'warning' : 'success';
    const shortEnv = envName.split(' · ')[0];
    const sourceInfo = selection
      ? `第 ${selection.pageIndex + 1} 页 · ${selection.label}（${selection.isDetected ? '内嵌图片直选' : '手动框选'}）`
      : '';

    return (
      <Modal
        open={open}
        width={650}
        centered
        destroyOnHidden
        mask={{ closable: !uploading }}
        closable={!uploading}
        keyboard={!uploading}
        onCancel={() => {
          if (!uploading) onClose();
        }}
        title={
          <Space size={9}>
            <div className="tc-ico" style={{ width: 30, height: 30, borderRadius: 7 }}>
              <CloudUpload size={15} />
            </div>
            <div>
              <Space size={7} wrap>
                <span style={{ fontWeight: 800, fontSize: 14.5 }}>
                  PDF 图片补传 OBS（关联 WO_PIC_INFO）
                </span>
                <Tag color={envTagColor}>{shortEnv}</Tag>
              </Space>
              <div className="mono" style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)' }}>
                单据 {caseNo} · {sourceInfo}
                {croppedDims.w > 0 ? ` · ${croppedDims.w}×${croppedDims.h}px` : ''}
              </div>
            </div>
          </Space>
        }
        footer={
          <Space>
            <Button disabled={uploading} onClick={onClose}>
              取消
            </Button>
            <Button
              type="primary"
              danger
              loading={uploading}
              disabled={extracting || !croppedPngDataUrl || !confirmOverwrite}
              icon={<Upload size={14} />}
              onClick={() => void handleUpload()}
            >
              {uploading ? '正在上传 OBS…' : `确认覆盖上传至 ${shortEnv}`}
            </Button>
          </Space>
        }
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                <Space size={8}><Spin size="small" /><Typography.Text type="secondary" style={{ fontSize: 12 }}>正在高清提取图片…</Typography.Text></Space>
              ) : croppedPngDataUrl ? (
                <img src={croppedPngDataUrl} alt="待补传图片预览" style={{ maxHeight: 160, maxWidth: '100%', objectFit: 'contain' }} />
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
                ② 选择关联 WO_PIC_INFO 记录（自动解析桶名、对象名与 ext8）
              </span>
            }
            styles={{ body: { display: 'flex', flexDirection: 'column', gap: 9 } }}
          >
            {loadingPics ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' }}>
                <Spin size="small" />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  正在查询 WO_PIC_INFO…
                </Typography.Text>
              </div>
            ) : picRecords.length > 0 ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  maxHeight: 156,
                  overflowY: 'auto',
                }}
              >
                {picRecords.map((rec, idx) => {
                  let target: PicObsTarget | null = null;
                  try {
                    target = resolvePicObsTarget(rec, work, settings);
                  } catch {
                    target = null;
                  }
                  const active = idx === selectedPicIdx;
                  return (
                    <div
                      key={idx}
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
                        }}
                      >
                        <span style={{ fontWeight: 700, fontSize: 12 }}>
                          {String(rec.picTypeName ?? rec.picSeq ?? `图片 #${idx + 1}`)}
                        </span>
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
                title="当前工单未返回 WO_PIC_INFO 记录，请在下方手动确认目标 OBS 位置。"
              />
            )}

            <Row gutter={10}>
              <Col span={16}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>目标桶名 (bucketName) *</div>
                <Input size="small" className="mono" value={customBucket} onChange={(e) => setCustomBucket(e.target.value)} disabled={uploading} />
              </Col>
              <Col span={8}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>加密标识 (ext8)</div>
                <Input size="small" className="mono" value={customExt8} onChange={(e) => setCustomExt8(e.target.value)} disabled={uploading} />
              </Col>
            </Row>
            <div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>目标对象名 (objectName，.jpg/.jpeg 将自动合成白底 RGB JPEG) *</div>
              <Input size="small" className="mono" value={customObject} onChange={(e) => setCustomObject(e.target.value)} disabled={uploading} />
            </div>

            <Alert
              type="warning"
              showIcon
              title={
                <Checkbox
                  checked={confirmOverwrite}
                  onChange={(e) => setConfirmOverwrite(e.target.checked)}
                >
                  我已核对目标桶名、对象名与图片预览，确认将覆盖上传至 {shortEnv} OBS
                </Checkbox>
              }
            />
          </Card>
        </div>
      </Modal>
    );
  },
);

PdfImageObsModal.displayName = 'PdfImageObsModal';
