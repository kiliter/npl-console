import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { ExternalLink, Images, RefreshCw } from 'lucide-react';
import { formatByteSize } from '../../lib/ipc';
import type { CertBatchOrderItem, CertPdfSlotCandidate, CertPicCandidate } from './certBatchHelpers';
import { auditStatusMeta, type IdCardAuditResult } from './idCardDefectAuditor';

interface CertBatchCompareModalProps {
  open: boolean;
  order: CertBatchOrderItem | null;
  rebuilding: boolean;
  onClose: () => void;
  onChangeTargets: (
    order: CertBatchOrderItem,
    next: {
      selectedPicKey: string | null;
      selectedPdfSlotKey: string | null;
      allowPartialReplace: boolean;
    },
  ) => void;
  onSendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
}

/**
 * 使用纯矢量 SVG 叠加在原图上方绘制 ROI 蓝虚线框、空心方框 □ 红框与问号 ? 橙框，
 * 零额外离屏位图显存开销，缩放任意尺寸均保持清晰锐利。
 */
const AuditedImagePreview: React.FC<{
  bytes?: Uint8Array;
  mimeType: string;
  audit?: IdCardAuditResult;
  showDefectOverlay: boolean;
  emptyText: string;
}> = React.memo(({ bytes, mimeType, audit, showDefectOverlay, emptyText }) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!bytes || bytes.length === 0) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeType }));
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [bytes, mimeType]);

  if (!objectUrl) {
    return (
      <div
        style={{
          height: 290,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg-subtle)',
          borderRadius: 8,
          border: '1px dashed var(--line-strong)',
        }}
      >
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      </div>
    );
  }

  const hasValidCoords = Boolean(audit && audit.width > 0 && audit.height > 0);
  const fields = audit ? Object.values(audit.fieldDetails) : [];
  const boxes = audit?.defectBoxes ?? [];

  return (
    <div
      style={{
        height: 290,
        background: '#ffffff',
        border: '1px solid var(--line)',
        borderRadius: 8,
        padding: 8,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'relative',
          display: 'inline-flex',
          maxWidth: '100%',
          maxHeight: '100%',
        }}
      >
        <img
          src={objectUrl}
          alt="证件照预览"
          style={{
            display: 'block',
            maxWidth: '100%',
            maxHeight: 272,
            width: 'auto',
            height: 'auto',
            objectFit: 'contain',
          }}
        />
        {showDefectOverlay && hasValidCoords && audit && (
          <svg
            viewBox={`0 0 ${audit.width} ${audit.height}`}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
            }}
          >
            {fields.map((fd) => (
              <rect
                key={`roi-${fd.fieldName}`}
                x={fd.rx}
                y={fd.ry}
                width={fd.rw}
                height={fd.rh}
                fill="none"
                stroke="rgba(37, 99, 235, 0.55)"
                strokeWidth={Math.max(1, audit.width / 360)}
                strokeDasharray="4 3"
              />
            ))}
            {boxes.map((b, idx) => (
              <rect
                key={`def-${idx}`}
                x={Math.max(0, b.x - 1)}
                y={Math.max(0, b.y - 1)}
                width={b.width + 2}
                height={b.height + 2}
                fill={b.type === 'TOFU' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(249, 115, 22, 0.16)'}
                stroke={b.type === 'TOFU' ? '#dc2626' : '#ea580c'}
                strokeWidth={Math.max(1.6, audit.width / 280)}
              />
            ))}
          </svg>
        )}
      </div>
    </div>
  );
});
AuditedImagePreview.displayName = 'AuditedImagePreview';

function renderAuditBadge(audit?: IdCardAuditResult) {
  if (!audit) return <Tag>未检测</Tag>;
  const meta = auditStatusMeta(audit.status);
  return (
    <Space size={4} wrap>
      <Tag color={meta.color} style={{ margin: 0 }}>
        {meta.label}
      </Tag>
      {audit.totalTofu > 0 && (
        <Tag color="red" className="mono" style={{ margin: 0 }}>
          □ {audit.totalTofu}
        </Tag>
      )}
      {audit.totalQmark > 0 && (
        <Tag color="volcano" className="mono" style={{ margin: 0 }}>
          ? {audit.totalQmark}
        </Tag>
      )}
    </Space>
  );
}

export const CertBatchCompareModal: React.FC<CertBatchCompareModalProps> = React.memo(
  ({ open, order, rebuilding, onClose, onChangeTargets, onSendToWorkQuery }) => {
    const [showDefectOverlay, setShowDefectOverlay] = useState(true);

    if (!order) return null;

    const selectedPic: CertPicCandidate | null =
      order.picCandidates.find((p) => p.key === order.selectedPicKey) ?? null;
    const selectedSlot: CertPdfSlotCandidate | null =
      order.pdfSlotCandidates.find((s) => s.key === order.selectedPdfSlotKey) ?? null;

    const picOptions = [
      { value: '__NONE__', label: '不覆盖 WO_PIC_INFO 图片（未选中）' },
      ...order.picCandidates.map((p) => {
        const srcTag = p.sourceKind === 'extraPicture' ? '[附加图片]' : '[图片信息]';
        const auditText = p.audit ? auditStatusMeta(p.audit.status).short : p.loadError ? '加载失败' : '未检测';
        return {
          value: p.key,
          label: `${srcTag} ${p.objectName || p.title}（${auditText}）`,
        };
      }),
    ];

    const slotOptions = [
      { value: '__NONE__', label: '不修改 PDF 签字页槽位（未选中）' },
      ...order.pdfSlotCandidates.map((s) => {
        const auditText = s.audit ? auditStatusMeta(s.audit.status).short : '未检测';
        return {
          value: s.key,
          label: `${s.label} · ${s.detectedImg.pixelWidth}×${s.detectedImg.pixelHeight}（${auditText}）`,
        };
      }),
    ];

    const oneSideMissing = Boolean(selectedPic) !== Boolean(selectedSlot);

    return (
      <Modal
        open={open}
        width={980}
        centered
        destroyOnHidden
        onCancel={onClose}
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 28, gap: 10, flexWrap: 'wrap' }}>
            <Space size={8} wrap>
              <div className="tc-ico" style={{ width: 28, height: 28, borderRadius: 7 }}>
                <Images size={14} />
              </div>
              <span style={{ fontWeight: 800, fontSize: 14.5 }}>
                身份证三方对比、方框缺陷检视与替换目标微调
              </span>
              <Tag color="blue" className="mono" style={{ margin: 0 }}>
                订单 {order.orderNo}
              </Tag>
              {order.target && (
                <Tag className="mono" style={{ margin: 0 }}>
                  单据 {order.target.caseNo}
                </Tag>
              )}
              {order.isPdfOnlyReplace && (
                <Tag color="purple" style={{ margin: 0 }}>
                  单侧替换 · 仅改PDF
                </Tag>
              )}
            </Space>
            <Space size={8}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>显示缺陷红/橙框</span>
              <Switch size="small" checked={showDefectOverlay} onChange={setShowDefectOverlay} />
            </Space>
          </div>
        }
        footer={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              {oneSideMissing && (
                <Checkbox
                  checked={Boolean(order.allowPartialReplace)}
                  disabled={rebuilding || order.status === 'uploaded'}
                  onChange={(e) =>
                    onChangeTargets(order, {
                      selectedPicKey: order.selectedPicKey,
                      selectedPdfSlotKey: order.selectedPdfSlotKey,
                      allowPartialReplace: e.target.checked,
                    })
                  }
                >
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    允许单侧替换（仅覆盖当前已选中的一处目标）
                  </span>
                </Checkbox>
              )}
            </div>
            <Space>
              {order.target && (
                <Button
                  icon={<ExternalLink size={13} />}
                  onClick={() => {
                    onClose();
                    onSendToWorkQuery('caseNo', order.target!.caseNo, true);
                  }}
                >
                  在工单核查中打开
                </Button>
              )}
              <Button type="primary" onClick={onClose}>
                完成核验
              </Button>
            </Space>
          </div>
        }
        styles={{ body: { maxHeight: '76vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {order.bytesOffloaded && (
            <Alert
              type="info"
              icon={<RefreshCw size={14} className="animate-spin" />}
              showIcon
              title="长队列已自动释放该正常单的原图缓存，正在按需重新加载原图与签字页槽位预览…"
            />
          )}
          {order.isPdfOnlyReplace && (
            <Alert
              type="info"
              showIcon
              title="当前工单在 WO_PIC_INFO（含附加图片）中未检出身份证，已自动启用「单侧替换（仅修改单据 PDF 签字页）」，上传时将仅备份并覆盖 PDF。"
            />
          )}
          {order.localAudit?.isAbnormal && (
            <Alert
              type="warning"
              showIcon
              title={`注意：本地替换新图 ${order.fileName} 自检疑似仍存在异常（${order.localAudit.reason}），请仔细核对右侧新图文字是否清晰！`}
            />
          )}

          <Row gutter={12}>
            {/* 左栏：PDF 签字页旧图 */}
            <Col span={8}>
              <Card
                size="small"
                className="v4-card"
                title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>① 原 PDF 签字页槽位</span>}
                extra={renderAuditBadge(selectedSlot?.audit)}
                styles={{ body: { display: 'flex', flexDirection: 'column', gap: 8 } }}
              >
                <AuditedImagePreview
                  bytes={selectedSlot?.cropPngBytes}
                  mimeType={selectedSlot?.cropMimeType ?? 'image/jpeg'}
                  audit={selectedSlot?.audit}
                  showDefectOverlay={showDefectOverlay}
                  emptyText={
                    order.pdfSlotCandidates.length === 0
                      ? '签字页无中间槽位图片'
                      : '未选中签字页槽位，可在下方选择'
                  }
                />
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  disabled={rebuilding || order.status === 'uploaded'}
                  value={order.selectedPdfSlotKey ?? '__NONE__'}
                  options={slotOptions}
                  onChange={(val) =>
                    onChangeTargets(order, {
                      selectedPicKey: order.selectedPicKey,
                      selectedPdfSlotKey: val === '__NONE__' ? null : val,
                      allowPartialReplace: Boolean(order.allowPartialReplace),
                    })
                  }
                />
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {selectedSlot?.audit?.reason ?? '选择需要擦除并替换的签字页图片槽位'}
                </Typography.Text>
              </Card>
            </Col>

            {/* 中栏：OBS WO_PIC_INFO 旧图 */}
            <Col span={8}>
              <Card
                size="small"
                className="v4-card"
                title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>② 原 OBS picInfo 图片</span>}
                extra={renderAuditBadge(selectedPic?.audit)}
                styles={{ body: { display: 'flex', flexDirection: 'column', gap: 8 } }}
              >
                <AuditedImagePreview
                  bytes={selectedPic?.origBytes}
                  mimeType={selectedPic?.contentType || 'image/jpeg'}
                  audit={selectedPic?.audit}
                  showDefectOverlay={showDefectOverlay}
                  emptyText={
                    order.picCandidates.length === 0
                      ? '该单无 WO_PIC_INFO（含附加图片）记录'
                      : selectedPic?.loadError
                        ? `OBS 加载失败：${selectedPic.loadError}`
                        : '未选中 picInfo 记录，可在下方选择'
                  }
                />
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  disabled={rebuilding || order.status === 'uploaded'}
                  value={order.selectedPicKey ?? '__NONE__'}
                  options={picOptions}
                  onChange={(val) =>
                    onChangeTargets(order, {
                      selectedPicKey: val === '__NONE__' ? null : val,
                      selectedPdfSlotKey: order.selectedPdfSlotKey,
                      allowPartialReplace: Boolean(order.allowPartialReplace),
                    })
                  }
                />
                <Typography.Text
                  type="secondary"
                  className="mono"
                  ellipsis={{ tooltip: selectedPic ? `${selectedPic.bucketName}/${selectedPic.objectName}` : '' }}
                  style={{ fontSize: 11 }}
                >
                  {selectedPic
                    ? `${selectedPic.sourceKind === 'extraPicture' ? '[附加图片] ' : '[图片信息] '}${selectedPic.bucketName}/${selectedPic.objectName} (ext8=${selectedPic.ext8})`
                    : '选择需要覆盖的 OBS WO_PIC_INFO 对象'}
                </Typography.Text>
              </Card>
            </Col>

            {/* 右栏：本地文件夹新图 */}
            <Col span={8}>
              <Card
                size="small"
                className="v4-card"
                title={<span style={{ fontWeight: 700, fontSize: 12.5 }}>③ 本地替换新图 (.jpg)</span>}
                extra={renderAuditBadge(order.localAudit)}
                styles={{ body: { display: 'flex', flexDirection: 'column', gap: 8 } }}
              >
                <AuditedImagePreview
                  bytes={order.localJpgBytes}
                  mimeType="image/jpeg"
                  audit={order.localAudit}
                  showDefectOverlay={showDefectOverlay}
                  emptyText="尚未加载本地 JPG 文件"
                />
                <div
                  className="mono"
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: 'var(--ok-soft)',
                    border: '1px solid var(--ok-border)',
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={order.fileName}
                >
                  {order.fileName} · {order.localPixelWidth ?? 0}×{order.localPixelHeight ?? 0} ·{' '}
                  {formatByteSize(order.localJpgBytes?.length ?? order.localFileSize)}
                </div>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {order.localAudit?.reason ?? '将同时嵌入 PDF 签字页并覆盖 OBS picInfo 图片'}
                </Typography.Text>
              </Card>
            </Col>
          </Row>

          {rebuilding && (
            <Alert
              type="info"
              icon={<RefreshCw size={14} className="animate-spin" />}
              showIcon
              title="正在按新选定的目标实时重新合成并执行 5 级 PDF 压缩…"
            />
          )}
        </div>
      </Modal>
    );
  },
);

CertBatchCompareModal.displayName = 'CertBatchCompareModal';
