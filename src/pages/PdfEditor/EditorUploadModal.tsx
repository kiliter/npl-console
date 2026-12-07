import React, { useMemo } from 'react';
import { Alert, Button, Card, Checkbox, Col, Input, Modal, Row, Space, Steps, Tag } from 'antd';
import { CheckCircle2, CloudUpload, Download, ShieldAlert } from 'lucide-react';
import { formatByteSize } from '../../lib/ipc';
import type { BackupResult, LoadedPdfDoc } from './types';

export interface EditorUploadModalProps {
  open: boolean;
  newDoc: LoadedPdfDoc | null;
  envName: string;
  envLevel: 'prod' | 'gray' | 'test';
  overlayCount: number;
  erasedCount: number;
  pageOpsCount: number;
  uploadBucket: string;
  uploadObject: string;
  uploadExt8: string;
  uploadTargetsChecked: boolean;
  backupResult: BackupResult | null;
  backingUp: boolean;
  uploadBackupChecked: boolean;
  uploadPhrase: string;
  uploadingObs: boolean;
  uploadError: string | null;
  onChangeBucket: (v: string) => void;
  onChangeObject: (v: string) => void;
  onChangeExt8: (v: string) => void;
  onChangeTargetsChecked: (checked: boolean) => void;
  onBackupOriginal: () => void;
  onChangeBackupChecked: (checked: boolean) => void;
  onChangePhrase: (v: string) => void;
  onPhrasePasteBlocked: () => void;
  onClose: () => void;
  onConfirmUpload: () => void;
}

export const EditorUploadModal: React.FC<EditorUploadModalProps> = React.memo(
  ({
    open,
    newDoc,
    envName,
    envLevel,
    overlayCount,
    erasedCount,
    pageOpsCount,
    uploadBucket,
    uploadObject,
    uploadExt8,
    uploadTargetsChecked,
    backupResult,
    backingUp,
    uploadBackupChecked,
    uploadPhrase,
    uploadingObs,
    uploadError,
    onChangeBucket,
    onChangeObject,
    onChangeExt8,
    onChangeTargetsChecked,
    onBackupOriginal,
    onChangeBackupChecked,
    onChangePhrase,
    onPhrasePasteBlocked,
    onClose,
    onConfirmUpload,
  }) => {
    const uploadGuardStep = useMemo(() => {
      if (!uploadTargetsChecked) return 0;
      if (!backupResult || !uploadBackupChecked) return 1;
      return 2;
    }, [uploadTargetsChecked, backupResult, uploadBackupChecked]);

    const envTagColor =
      envLevel === 'prod' ? 'error' : envLevel === 'gray' ? 'warning' : 'success';

    const alignedAdded = newDoc?.alignedAddedPages ?? 0;

    return (
      <Modal
        open={open && Boolean(newDoc)}
        width={680}
        centered
        destroyOnHidden
        mask={{ closable: !uploadingObs && !backingUp }}
        closable={!uploadingObs && !backingUp}
        keyboard={!uploadingObs && !backingUp}
        onCancel={() => {
          if (!uploadingObs && !backingUp) onClose();
        }}
        title={
          <Space size={10}>
            <div
              className="tc-ico"
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: 'var(--danger-solid)',
              }}
            >
              <ShieldAlert size={15} />
            </div>
            <div>
              <Space size={8} wrap>
                <span style={{ fontWeight: 800, fontSize: 15 }}>
                  生产写操作安全确认：覆盖上传 OBS
                </span>
                <Tag color={envTagColor}>{envName}</Tag>
              </Space>
              {newDoc ? (
                <div className="mono" style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)' }}>
                  POST /test/look · 单据 {newDoc.caseNo} · 共 {overlayCount} 处图像补入
                  {erasedCount > 0 ? `，${erasedCount} 处原图删除` : ''}，{pageOpsCount} 次页面操作
                  {alignedAdded > 0 ? `，含自动补齐 ${alignedAdded} 页签字页` : ''}
                </div>
              ) : null}
            </div>
          </Space>
        }
        footer={
          <Space>
            <Button disabled={uploadingObs || backingUp} onClick={onClose}>
              取消
            </Button>
            <Button
              type="primary"
              danger
              loading={uploadingObs}
              disabled={
                !uploadTargetsChecked ||
                !uploadBackupChecked ||
                uploadPhrase.trim() !== '覆盖上传'
              }
              icon={<CloudUpload size={14} />}
              onClick={onConfirmUpload}
            >
              {uploadingObs ? '正在覆盖上传…' : '确认覆盖上传 OBS'}
            </Button>
          </Space>
        }
        styles={{
          body: {
            maxHeight: '72vh',
            overflowY: 'auto',
            paddingTop: 12,
          },
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Steps
            size="small"
            current={uploadGuardStep}
            items={[
              { title: '目标核对', content: '确认桶名与对象名' },
              { title: '原件备份', content: '备份并校验 SHA-256' },
              { title: '口令确认', content: '手输「覆盖上传」' },
            ]}
          />

          {/* 阶段 1：目标核对 */}
          <Card
            size="small"
            className="v4-card"
            title={<span style={{ fontWeight: 700, fontSize: 13 }}>① 核对目标 OBS 桶与对象名</span>}
            styles={{ body: { display: 'flex', flexDirection: 'column', gap: 10 } }}
          >
            <Row gutter={10}>
              <Col span={16}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
                  bucketName *
                </div>
                <Input
                  className="mono"
                  value={uploadBucket}
                  onChange={(e) => onChangeBucket(e.target.value)}
                  placeholder="例如 receipt14"
                  disabled={uploadingObs}
                />
              </Col>
              <Col span={8}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>ext8</div>
                <Input
                  className="mono"
                  value={uploadExt8}
                  onChange={(e) => onChangeExt8(e.target.value)}
                  placeholder="0"
                  disabled={uploadingObs}
                />
              </Col>
            </Row>
            <div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 4 }}>
                objectName *
              </div>
              <Input
                className="mono"
                value={uploadObject}
                onChange={(e) => onChangeObject(e.target.value)}
                placeholder="例如 993581123835666432.pdf"
                disabled={uploadingObs}
              />
            </div>
            <Alert
              type="warning"
              showIcon
              title={
                <Checkbox
                  checked={uploadTargetsChecked}
                  onChange={(e) => onChangeTargetsChecked(e.target.checked)}
                >
                  我已核对环境、bucketName、objectName 与 ext8，确认将覆盖线上对象
                </Checkbox>
              }
            />
          </Card>

          {/* 阶段 2：原件本地备份 */}
          <Card
            size="small"
            className="v4-card"
            title={
              <span style={{ fontWeight: 700, fontSize: 13 }}>
                ② 线上原件本地备份（用于随时回滚）
              </span>
            }
            extra={
              <Button
                size="small"
                type="primary"
                loading={backingUp}
                disabled={uploadingObs}
                icon={<Download size={13} />}
                onClick={onBackupOriginal}
              >
                {backupResult ? '重新备份原件' : '立即备份原件'}
              </Button>
            }
            styles={{ body: { display: 'flex', flexDirection: 'column', gap: 10 } }}
          >
            {backupResult ? (
              <Alert
                type="success"
                showIcon
                icon={<CheckCircle2 size={15} />}
                title={`原件已备份到本地（${formatByteSize(backupResult.size)}）`}
                description={
                  <div className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                    <div>路径：{backupResult.path}</div>
                    <div>SHA-256：{backupResult.sha256.slice(0, 32)}…</div>
                  </div>
                }
              />
            ) : (
              <Alert
                type="info"
                showIcon
                title="请先点击右上角「立即备份原件」，将修改前的原始 PDF 备份到本机「下载/单据修复备份/单据修复/」。"
              />
            )}
            <Checkbox
              disabled={!backupResult}
              checked={uploadBackupChecked}
              onChange={(e) => onChangeBackupChecked(e.target.checked)}
            >
              我已确认原件备份留存完毕
            </Checkbox>
          </Card>

          {/* 阶段 3：手输口令确认 */}
          <Card
            size="small"
            className="v4-card"
            title={
              <Space size={6}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>③ 手动输入确认口令</span>
                <Tag color="error" className="mono" style={{ margin: 0 }}>
                  覆盖上传
                </Tag>
              </Space>
            }
          >
            <Input
              className="mono"
              data-disable-paste="true"
              value={uploadPhrase}
              onChange={(e) => onChangePhrase(e.target.value)}
              onPaste={(e) => {
                e.preventDefault();
                onPhrasePasteBlocked();
              }}
              placeholder="请手动键入：覆盖上传（禁止粘贴）"
              disabled={uploadingObs}
            />
          </Card>

          {uploadError ? <Alert type="error" showIcon title={uploadError} /> : null}
        </div>
      </Modal>
    );
  },
);

EditorUploadModal.displayName = 'EditorUploadModal';
