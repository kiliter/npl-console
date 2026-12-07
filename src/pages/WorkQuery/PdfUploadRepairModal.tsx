import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Input, Modal, Space, Steps, Tag, Typography } from 'antd';
import { CheckCircle2, Download, FileUp, ShieldAlert, Upload } from 'lucide-react';
import type { EnvRiskLevel } from '../../store/appStore';
import {
  backupFileLocally,
  extractErrorMessage,
  formatByteSize,
  isTauriRuntime,
  uint8ArrayToBase64,
  uploadObsFile,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';

interface PdfUploadRepairModalProps {
  open: boolean;
  caseNo: string;
  resolvedBucket: string;
  objectName: string;
  ext8: string;
  pdfBase64: string | null;
  envName: string;
  envLevel: EnvRiskLevel;
  onClose: () => void;
  onUploaded: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const PdfUploadRepairModal: React.FC<PdfUploadRepairModalProps> = React.memo(
  ({
    open,
    caseNo,
    resolvedBucket,
    objectName,
    ext8,
    pdfBase64,
    envName,
    envLevel,
    onClose,
    onUploaded,
    showToast,
  }) => {
    const [repairFile, setRepairFile] = useState<{
      name: string;
      size: number;
      base64: string;
    } | null>(null);
    const [backupDonePath, setBackupDonePath] = useState<string | null>(null);
    const [backingUp, setBackingUp] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [confirmText, setConfirmText] = useState('');
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const wasOpenRef = useRef(false);

    // 每次重新打开弹窗或切换单据时重置状态，防止旧确认口令与已选文件残留
    useEffect(() => {
      const opening = open && !wasOpenRef.current;
      wasOpenRef.current = open;
      if (!opening) return;
      setRepairFile(null);
      setBackupDonePath(null);
      setConfirmText('');
    }, [open, caseNo]);

    const handleSelectRepairPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        setRepairFile({
          name: file.name,
          size: file.size,
          base64: uint8ArrayToBase64(new Uint8Array(buf)),
        });
      } catch (err) {
        showToast(`读取本地 PDF 失败：${extractErrorMessage(err)}`, true);
      } finally {
        e.target.value = '';
      }
    };

    const handleBackupOriginalPdf = async () => {
      if (!pdfBase64) {
        showToast('当前尚未加载线上原件 PDF，请先加载或刷新单据 PDF', true);
        return;
      }
      setBackingUp(true);
      try {
        const safeObjectName = sanitizeFileName(objectName, 'original.pdf');
        const safeSubDir = sanitizeFileName(caseNo, 'work');
        const res = await backupFileLocally(safeObjectName, pdfBase64, safeSubDir);
        setBackupDonePath(res.path);
        showToast(`线上原件已本地备份：${res.path}`);
      } catch (err) {
        showToast(`本地备份失败：${extractErrorMessage(err)}`, true);
      } finally {
        setBackingUp(false);
      }
    };

    const handleConfirmUpload = async () => {
      if (!repairFile) {
        showToast('请先选择待覆盖上传的本地修复 PDF 文件', true);
        return;
      }
      if (confirmText.trim() !== '确认上传') {
        showToast('请输入确认口令「确认上传」后再执行写入', true);
        return;
      }
      setUploading(true);
      try {
        if (!backupDonePath && pdfBase64) {
          const safeObjectName = sanitizeFileName(objectName, 'original.pdf');
          const safeSubDir = sanitizeFileName(caseNo, 'work');
          try {
            const bk = await backupFileLocally(safeObjectName, pdfBase64, safeSubDir);
            setBackupDonePath(bk.path);
          } catch (backupErr) {
            if (isTauriRuntime()) {
              throw new Error(`线上原件本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`);
            }
          }
        }
        const res = await uploadObsFile({
          bucketName: resolvedBucket,
          objectName,
          ext8,
          fileName: repairFile.name,
          bytesBase64: repairFile.base64,
        });
        if (!res.success) {
          throw new Error(`覆盖上传返回异常（HTTP ${res.status}）：${res.body}`);
        }
        showToast(`修复件已覆盖上传至 OBS：${resolvedBucket} / ${objectName}`);
        setRepairFile(null);
        setConfirmText('');
        onClose();
        onUploaded();
      } catch (err) {
        showToast(`上传修复件失败：${extractErrorMessage(err)}`, true);
      } finally {
        setUploading(false);
      }
    };

    const stepCurrent = useMemo(() => {
      if (!backupDonePath) return 0;
      if (!repairFile) return 1;
      return 2;
    }, [backupDonePath, repairFile]);

    const envTagColor = envLevel === 'prod' ? 'error' : envLevel === 'gray' ? 'warning' : 'success';

    return (
      <Modal
        open={open}
        width={620}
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
            <div
              className="tc-ico"
              style={{ width: 30, height: 30, borderRadius: 7, background: 'var(--danger-solid)' }}
            >
              <ShieldAlert size={15} />
            </div>
            <div>
              <Space size={7} wrap>
                <span style={{ fontWeight: 800, fontSize: 14.5 }}>
                  上传单据修复件：覆盖 OBS 原件 PDF
                </span>
                <Tag color={envTagColor}>{envName}</Tag>
              </Space>
              <div className="mono" style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)' }}>
                目标：{resolvedBucket} / {objectName} · ext8={ext8}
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
              disabled={!repairFile || confirmText.trim() !== '确认上传'}
              icon={<Upload size={14} />}
              onClick={() => void handleConfirmUpload()}
            >
              {uploading ? '正在覆盖上传…' : '确认覆盖上传 OBS'}
            </Button>
          </Space>
        }
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Alert
            type="error"
            showIcon
            title="写操作安全护栏：覆盖操作将直接替换 OBS 上的单据 PDF"
            description="请先备份线上原件至本地，再选择修复后的 PDF 并输入确认口令「确认上传」。"
          />

          <Steps
            size="small"
            current={stepCurrent}
            items={[
              { title: '备份原件', content: '留存回滚副本' },
              { title: '选择修复件', content: '载入本地 PDF' },
              { title: '口令确认', content: '键入「确认上传」' },
            ]}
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
                disabled={!pdfBase64 || uploading}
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
              <span className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                {repairFile
                  ? `${repairFile.name} (${formatByteSize(repairFile.size)})`
                  : '尚未选择本地修复 PDF 文件'}
              </span>
              <Button
                size="small"
                icon={<FileUp size={12} />}
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                选择 PDF
              </Button>
            </div>
          </Card>

          <Card
            size="small"
            className="v4-card"
            title={
              <Space size={6}>
                <span style={{ fontWeight: 700, fontSize: 12.5 }}>③ 请输入确认口令</span>
                <Tag color="error" className="mono" style={{ margin: 0 }}>
                  确认上传
                </Tag>
              </Space>
            }
          >
            <Input
              className="mono"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="请输入：确认上传"
              disabled={uploading}
            />
          </Card>
        </div>
      </Modal>
    );
  },
);

PdfUploadRepairModal.displayName = 'PdfUploadRepairModal';
