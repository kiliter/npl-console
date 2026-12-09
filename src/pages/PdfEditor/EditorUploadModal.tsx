import React, { useMemo } from 'react';
import { Alert, Button, Card, Checkbox, Col, Input, Modal, Row, Space, Steps, Tag } from 'antd';
import { CheckCircle2, CloudUpload, Download, FileArchive, Loader2 } from 'lucide-react';
import { formatByteSize, PDF_UPLOAD_LIMIT_BYTES, type PdfOptimizeSummary } from '../../lib/ipc';
import { AntiPastePhraseInput, ObsModalTitleBadge } from '../../components/Modals/ObsWriteGuard';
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
  preparingUpload: boolean;
  optimizeInfo: PdfOptimizeSummary | null;
  prepareError: string | null;
  onRetryPrepare: () => void;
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
    preparingUpload,
    optimizeInfo,
    prepareError,
    onRetryPrepare,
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
          <ObsModalTitleBadge
            title="生产写操作安全确认：覆盖上传 OBS"
            envName={envName}
            envLevel={envLevel}
            subtitle={
              newDoc
                ? `POST /test/look · 单据 ${newDoc.caseNo} · 共 ${overlayCount} 处图像补入${
                    erasedCount > 0 ? `，${erasedCount} 处原图删除` : ''
                  }，${pageOpsCount} 次页面操作${
                    alignedAdded > 0 ? `，含自动补齐 ${alignedAdded} 页签字页` : ''
                  }`
                : undefined
            }
          />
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
                preparingUpload ||
                Boolean(prepareError) ||
                !uploadTargetsChecked ||
                !uploadBackupChecked ||
                uploadPhrase.trim() !== '覆盖上传'
              }
              icon={<CloudUpload size={14} />}
              onClick={onConfirmUpload}
            >
              {uploadingObs
                ? '正在覆盖上传…'
                : preparingUpload
                  ? '正在合成与压缩…'
                  : '确认覆盖上传 OBS'}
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

          {/* 内置 PDF 压缩与体积核验摘要 */}
          {preparingUpload ? (
            <Alert
              type="info"
              showIcon
              icon={<Loader2 size={15} className="animate-spin" />}
              title="正在合成修复 PDF 并执行内置压缩与页数校验…"
              description="上传时将直接使用校验通过的压缩成品，无需重复合成。"
            />
          ) : prepareError ? (
            <Alert
              type="error"
              showIcon
              title={prepareError}
              action={
                <Button size="small" onClick={onRetryPrepare}>
                  重试合成
                </Button>
              }
            />
          ) : optimizeInfo ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Card
                size="small"
                className="v4-card"
                title={
                  <Space size={6}>
                    <FileArchive size={14} style={{ color: 'var(--accent)' }} />
                    <span style={{ fontWeight: 700, fontSize: 12.5 }}>
                      待上传修复件体积与内置压缩校验
                    </span>
                  </Space>
                }
                extra={
                  <Space size={5}>
                    <Tag color={optimizeInfo.fits ? 'success' : 'warning'} className="mono" style={{ margin: 0 }}>
                      {optimizeInfo.fits ? '≤ 2 MiB 达标' : '超 2 MiB 限制'}
                    </Tag>
                    <Tag
                      color={optimizeInfo.optimized ? (optimizeInfo.lossy ? 'orange' : 'blue') : 'default'}
                      style={{ margin: 0 }}
                    >
                      {optimizeInfo.optimized
                        ? optimizeInfo.lossy
                          ? `L${optimizeInfo.level} 有损`
                          : '无损压缩'
                        : '原件未压缩'}
                    </Tag>
                  </Space>
                }
                styles={{ body: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 12px' } }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <span className="mono">
                    体积变化：
                    <strong>{formatByteSize(optimizeInfo.beforeSize)}</strong>
                    {' → '}
                    <strong style={{ color: optimizeInfo.fits ? 'var(--ok, #16a34a)' : 'var(--warn, #d97706)' }}>
                      {formatByteSize(optimizeInfo.afterSize)}
                    </strong>
                    {optimizeInfo.beforeSize > 0 && optimizeInfo.afterSize < optimizeInfo.beforeSize
                      ? `（-${Math.round(((optimizeInfo.beforeSize - optimizeInfo.afterSize) / optimizeInfo.beforeSize) * 100)}%）`
                      : ''}
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    档位：{optimizeInfo.label}
                  </span>
                </div>
                <Space size={6} wrap style={{ fontSize: 11.5 }}>
                  <Tag className="mono" style={{ margin: 0 }}>
                    去重对象 {optimizeInfo.objectsMerged}
                  </Tag>
                  <Tag className="mono" style={{ margin: 0 }}>
                    精简字体 {optimizeInfo.fontsSubset}
                  </Tag>
                  <span style={{ color: 'var(--muted)' }}>
                    {optimizeInfo.verifiedFallback
                      ? '页数核验未通过，已自动回退保留未压缩原件'
                      : '已通过前端页数完整性核验，点击上传将直接复用该成品'}
                  </span>
                </Space>
              </Card>

              {!optimizeInfo.fits && (
                <Alert
                  type="warning"
                  showIcon
                  title={`压缩后体积仍超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}（当前 ${formatByteSize(optimizeInfo.afterSize)}），可能触发接口 413 限制`}
                  description="OBS 覆盖上传网关通常限制单次请求体不超过 2 MiB，如直接上传失败，请检查高分辨率贴图或删减冗余图片后再试。"
                />
              )}
            </div>
          ) : null}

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
          <Card size="small" className="v4-card">
            <AntiPastePhraseInput
              labelPrefix="③ 请手动输入确认口令"
              expectedPhrase="覆盖上传"
              value={uploadPhrase}
              disabled={uploadingObs}
              onChange={onChangePhrase}
              onPasteBlocked={onPhrasePasteBlocked}
            />
          </Card>

          {uploadError ? <Alert type="error" showIcon title={uploadError} /> : null}
        </div>
      </Modal>
    );
  },
);

EditorUploadModal.displayName = 'EditorUploadModal';
