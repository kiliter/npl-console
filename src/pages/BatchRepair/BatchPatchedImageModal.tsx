import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Modal,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ArrowRight,
  Copy,
  Download,
  ExternalLink,
  FileSearch,
  Image as ImageIcon,
  Layers,
  MapPin,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  WorkDetailGrid,
  type WorkDetailGridProps,
} from '../../components/Work/WorkDetailGrid';
import type { JsonRecord } from '../../types/ipc';
import { extractErrorMessage, formatByteSize, saveBytesWithDialog } from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import { PDF_PAGE_KIND_META, renderPdfPageThumbnail } from '../../lib/pdfEngine';
import {
  getRepairItemBase64,
  SIGN_PAGE_SLOT_NAMES,
  type AnalyzedPdf,
  type BatchOrderItem,
  type RepairItemCandidate,
} from './batchHelpers';

const CHECKER_BG: React.CSSProperties = {
  backgroundColor: '#f8fafc',
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '14px 14px',
  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0px',
};

export type BatchWorkDetailGridProps = WorkDetailGridProps;
export const BatchWorkDetailGrid = WorkDetailGrid;

/* ===================== 补入图片溯源与单据详情弹窗 ===================== */

export interface BatchPatchedImageModalProps {
  open: boolean;
  item: RepairItemCandidate | null;
  order: BatchOrderItem | null;
  sourceDoc: AnalyzedPdf | null;
  onClose: () => void;
  onSendToWorkQuery: (field: 'caseNo' | 'phoneNo' | 'sysAccept', value: string, autoRun?: boolean) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const BatchPatchedImageModal: React.FC<BatchPatchedImageModalProps> = React.memo(
  ({
    open,
    item,
    order,
    sourceDoc,
    onClose,
    onSendToWorkQuery,
    onSendToEditor,
    showToast,
  }) => {
    const [detailTab, setDetailTab] = useState<'source' | 'target'>('source');
    const [thumbUrl, setThumbUrl] = useState<string | null>(null);
    const [thumbLoading, setThumbLoading] = useState(false);
    const [thumbError, setThumbError] = useState<string | null>(null);
    const [savingPng, setSavingPng] = useState(false);

    useEffect(() => {
      if (open) {
        setDetailTab('source');
      }
    }, [open, item?.id]);

    useEffect(() => {
      if (!open || !item || !sourceDoc?.bytes) {
        setThumbUrl(null);
        setThumbLoading(false);
        setThumbError(null);
        return;
      }
      let cancelled = false;
      setThumbLoading(true);
      setThumbError(null);
      void renderPdfPageThumbnail(sourceDoc.bytes, Math.max(0, item.sourcePage - 1), 380)
        .then((url) => {
          if (cancelled) return;
          setThumbUrl(url);
          setThumbLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setThumbError(extractErrorMessage(err));
          setThumbLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }, [open, item, sourceDoc?.bytes]);

    if (!item || !order) {
      return (
        <Modal open={open} onCancel={onClose} footer={null} destroyOnHidden width={960}>
          <Empty description="未选中补入图片" />
        </Modal>
      );
    }

    const targetDoc = order.target ?? null;
    const sourceKindMeta = PDF_PAGE_KIND_META[item.sourcePageKind];
    const targetPage =
      order.repairedPages?.[item.targetPageIndex] ?? targetDoc?.pages[item.targetPageIndex];
    const targetKindMeta = targetPage ? PDF_PAGE_KIND_META[targetPage.kind] : null;
    const slotTitle =
      item.slotIndex !== undefined ? SIGN_PAGE_SLOT_NAMES[item.slotIndex] : null;

    const handleCopyBase64 = () => {
      void copyTextToClipboard(getRepairItemBase64(item))
        .then(() =>
          showToast(
            `已复制补入图片 Base64（${item.pixelWidth}×${item.pixelHeight} · ${formatByteSize(item.byteSize)}）`,
          ),
        )
        .catch(() => showToast('复制 Base64 失败', true));
    };

    const handleCopyMd5 = () => {
      void copyTextToClipboard(item.md5)
        .then(() => showToast(`已复制 MD5：${item.md5}`))
        .catch(() => showToast('复制 MD5 失败', true));
    };

    const handleSavePng = async () => {
      if (savingPng) return;
      setSavingPng(true);
      try {
        const safeName = sanitizeFileName(
          `patch_${item.sourceCaseNo}_p${item.sourcePage}_to_p${item.targetPageIndex + 1}.png`,
          'patched_image.png',
        );
        const saved = await saveBytesWithDialog(
          safeName,
          getRepairItemBase64(item),
          'image/png',
          [{ name: 'PNG 图片', extensions: ['png'] }],
        );
        if (saved) {
          showToast(`已保存补入图片：${saved}`);
        }
      } catch (err) {
        showToast(`保存图片失败：${extractErrorMessage(err)}`, true);
      } finally {
        setSavingPng(false);
      }
    };

    return (
      <Modal
        open={open}
        onCancel={onClose}
        width={980}
        centered
        destroyOnHidden
        title={
          <Space size={8} wrap>
            <div
              className="tc-ico"
              style={{ width: 26, height: 26, borderRadius: 7, background: '#d97706' }}
            >
              <Sparkles size={13} />
            </div>
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>补入图片溯源与单据详情</span>
            <Tag color="gold" style={{ margin: 0, fontWeight: 700 }}>
              {item.label}
            </Tag>
          </Space>
        }
        footer={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Space size={8} wrap>
              <Button
                icon={<Search size={13} />}
                onClick={() => {
                  onClose();
                  onSendToWorkQuery('caseNo', item.sourceCaseNo, true);
                }}
              >
                在工单核查中查看此源单
              </Button>
              {targetDoc && (
                <Button
                  type="primary"
                  icon={<ExternalLink size={13} />}
                  onClick={() => {
                    onClose();
                    onSendToEditor(item.sourceCaseNo, targetDoc.caseNo);
                  }}
                >
                  送入单据修复精细微调
                </Button>
              )}
            </Space>
            <Button onClick={onClose}>关闭</Button>
          </div>
        }
        styles={{ body: { maxHeight: '76vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 上半区：左图高清预览 + 右侧精准溯源与来源页实景定位 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(280px, 1fr) minmax(340px, 1.18fr)',
              gap: 14,
              alignItems: 'stretch',
            }}
          >
            {/* 左：补入图片高清预览 */}
            <div
              style={{
                borderRadius: 10,
                border: '1px solid var(--line-strong)',
                background: 'var(--bg-panel-solid)',
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Space size={6}>
                  <ImageIcon size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ fontWeight: 700, fontSize: 12.5 }}>补入图片高清预览（透明去白底）</span>
                </Space>
                <Tag color="green" className="mono" style={{ margin: 0 }}>
                  {item.pixelWidth} × {item.pixelHeight}
                </Tag>
              </div>

              <div
                style={{
                  ...CHECKER_BG,
                  flex: 1,
                  minHeight: 210,
                  maxHeight: 280,
                  borderRadius: 8,
                  border: '1px solid var(--line)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 12,
                  overflow: 'hidden',
                }}
              >
                <img
                  src={item.dataUrl}
                  alt={item.label}
                  style={{
                    maxWidth: '100%',
                    maxHeight: 250,
                    objectFit: 'contain',
                    display: 'block',
                  }}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '7px 9px',
                  borderRadius: 7,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--line)',
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--muted)' }}>像素尺寸 / 体积</span>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {item.pixelWidth} × {item.pixelHeight} px · {formatByteSize(item.byteSize)}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: 'var(--muted)' }}>内容 MD5 指纹</span>
                  <Tooltip title="点击复制完整 MD5">
                    <span
                      className="mono"
                      onClick={handleCopyMd5}
                      style={{ cursor: 'pointer', color: 'var(--accent)', fontWeight: 600 }}
                    >
                      {item.md5}
                    </span>
                  </Tooltip>
                </div>
              </div>

              <Space size={8} wrap>
                <Button size="small" type="primary" icon={<Copy size={12} />} onClick={handleCopyBase64}>
                  复制 Base64
                </Button>
                <Button
                  size="small"
                  loading={savingPng}
                  icon={<Download size={12} />}
                  onClick={() => void handleSavePng()}
                >
                  保存 PNG
                </Button>
              </Space>
            </div>

            {/* 右：精准溯源信息 + 来源页实时缩略图及提取位置红框 */}
            <div
              style={{
                borderRadius: 10,
                border: '1px solid var(--line-strong)',
                background: 'var(--bg-panel-solid)',
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Space size={6}>
                  <MapPin size={14} style={{ color: '#dc2626' }} />
                  <span style={{ fontWeight: 700, fontSize: 12.5 }}>精准来源溯源与提取定位</span>
                </Space>
                <Tag color="red" style={{ margin: 0, fontSize: 11 }}>
                  红框标示提取原位
                </Tag>
              </div>

              {/* 溯源流向条 */}
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--line)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                  <Tag color="purple" style={{ margin: 0, fontWeight: 700 }}>来源历史单</Tag>
                  <Typography.Text strong className="mono" copyable style={{ fontSize: 12 }}>
                    {item.sourceCaseNo}
                  </Typography.Text>
                  {item.sourceOpTime && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      ({item.sourceOpTime})
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                  <Tag color="blue" className="mono" style={{ margin: 0, fontWeight: 700 }}>
                    第 {item.sourcePage} 页
                  </Tag>
                  <Tag color={sourceKindMeta.color} style={{ margin: 0 }}>
                    {sourceKindMeta.label}
                  </Tag>
                  <ArrowRight size={13} style={{ color: '#d97706' }} />
                  <Tag color="success" style={{ margin: 0, fontWeight: 700 }}>
                    最新单 {targetDoc?.caseNo ?? order.orderNo}
                  </Tag>
                  <Tag color="gold" className="mono" style={{ margin: 0, fontWeight: 700 }}>
                    第 {item.targetPageIndex + 1} 页
                  </Tag>
                  {item.isExpandedPage && (
                    <Tag color="purple" style={{ margin: 0, fontWeight: 700 }}>
                      扩充第 {item.expandedPageNo ?? 1} 页{slotTitle ? ` · ${slotTitle}` : ''}
                    </Tag>
                  )}
                  {!item.isExpandedPage && slotTitle && (
                    <Tag color="cyan" style={{ margin: 0, fontWeight: 700 }}>
                      {slotTitle}
                    </Tag>
                  )}
                  {targetKindMeta && (
                    <Tag color={targetKindMeta.color} style={{ margin: 0 }}>
                      {targetKindMeta.short}
                    </Tag>
                  )}
                </div>
              </div>

              {/* 来源页实时渲染缩略图 + 红/蓝高亮提取框 */}
              <div
                style={{
                  flex: 1,
                  minHeight: 220,
                  borderRadius: 8,
                  border: '1px solid var(--line)',
                  background: 'var(--bg-well)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 10,
                  overflow: 'hidden',
                }}
              >
                {!sourceDoc?.bytes ? (
                  <Alert
                    type="info"
                    showIcon
                    title="来源单 PDF 字节已释放"
                    description={`坐标定位：来源第 ${item.sourcePage} 页 (${(item.sourceRect.x * 100).toFixed(1)}%, ${(item.sourceRect.y * 100).toFixed(1)}%, ${(item.sourceRect.width * 100).toFixed(1)}%×${(item.sourceRect.height * 100).toFixed(1)}%)`}
                  />
                ) : thumbLoading ? (
                  <Space orientation="vertical" align="center" size={6}>
                    <Spin size="small" />
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      正在渲染来源单第 {item.sourcePage} 页定位实景…
                    </span>
                  </Space>
                ) : thumbError ? (
                  <Alert type="warning" showIcon title={`来源页预览渲染失败：${thumbError}`} />
                ) : thumbUrl ? (
                  <div
                    style={{
                      position: 'relative',
                      display: 'inline-block',
                      lineHeight: 0,
                      boxShadow: '0 4px 14px rgba(15, 23, 42, 0.16)',
                      borderRadius: 4,
                      background: '#ffffff',
                    }}
                  >
                    <img
                      src={thumbUrl}
                      alt={`来源单 ${item.sourceCaseNo} 第 ${item.sourcePage} 页`}
                      style={{
                        display: 'block',
                        maxHeight: 260,
                        maxWidth: '100%',
                        width: 'auto',
                        height: 'auto',
                        borderRadius: 4,
                      }}
                    />
                    {/* 来源提取位置红框 */}
                    <div
                      style={{
                        position: 'absolute',
                        left: `${item.sourceRect.x * 100}%`,
                        top: `${item.sourceRect.y * 100}%`,
                        width: `${item.sourceRect.width * 100}%`,
                        height: `${item.sourceRect.height * 100}%`,
                        border: '2px solid #ef4444',
                        background: 'rgba(239, 68, 68, 0.18)',
                        boxShadow: '0 0 0 2px rgba(37, 99, 235, 0.45)',
                        borderRadius: 3,
                        pointerEvents: 'none',
                      }}
                    >
                      <span
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: item.sourceRect.y < 0.12 ? '100%' : undefined,
                          bottom: item.sourceRect.y < 0.12 ? undefined : '100%',
                          transform: item.sourceRect.y < 0.12 ? 'translateY(3px)' : 'translateY(-3px)',
                          background: '#dc2626',
                          color: '#ffffff',
                          fontSize: 10,
                          fontWeight: 700,
                          lineHeight: '15px',
                          padding: '1px 5px',
                          borderRadius: 3,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        提取来源 P{item.sourcePage}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* 下半区：来源单据详情 / 最新目标单据详情 Tab 切换 */}
          <div
            style={{
              borderRadius: 10,
              border: '1px solid var(--line-strong)',
              background: 'var(--bg-panel-solid)',
              padding: '4px 12px 12px',
            }}
          >
            <Tabs
              size="small"
              activeKey={detailTab}
              onChange={(k) => setDetailTab(k as 'source' | 'target')}
              items={[
                {
                  key: 'source',
                  label: (
                    <Space size={5}>
                      <FileSearch size={13} />
                      <span>来源单据详情 ({item.sourceCaseNo})</span>
                    </Space>
                  ),
                  children: (
                    <BatchWorkDetailGrid
                      work={item.sourceWork}
                      doc={sourceDoc}
                      roleTag={{ label: '历史来源单', color: 'purple' }}
                      showToast={showToast}
                    />
                  ),
                },
                {
                  key: 'target',
                  label: (
                    <Space size={5}>
                      <Layers size={13} />
                      <span>最新目标单据详情 ({targetDoc?.caseNo ?? '—'})</span>
                    </Space>
                  ),
                  children: (
                    <BatchWorkDetailGrid
                      work={targetDoc?.work}
                      doc={targetDoc}
                      roleTag={{ label: '最新目标单', color: 'blue' }}
                      showToast={showToast}
                    />
                  ),
                },
              ]}
            />
          </div>
        </div>
      </Modal>
    );
  },
);
BatchPatchedImageModal.displayName = 'BatchPatchedImageModal';

/* ===================== 任意版本单据完整详情弹窗 ===================== */

export interface BatchWorkDetailModalProps {
  open: boolean;
  doc: AnalyzedPdf | null;
  workOverride?: JsonRecord | null;
  caseNoOverride?: string;
  isTarget: boolean;
  contributedCount?: number;
  onClose: () => void;
  onSendToWorkQuery: (field: 'caseNo' | 'phoneNo' | 'sysAccept', value: string, autoRun?: boolean) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const BatchWorkDetailModal: React.FC<BatchWorkDetailModalProps> = React.memo(
  ({
    open,
    doc,
    workOverride,
    caseNoOverride,
    isTarget,
    contributedCount,
    onClose,
    onSendToWorkQuery,
    showToast,
  }) => {
    const work = doc?.work ?? workOverride ?? null;
    const caseNo = doc?.caseNo ?? caseNoOverride ?? String(work?.caseNo ?? '');

    return (
      <Modal
        open={open}
        onCancel={onClose}
        width={780}
        centered
        destroyOnHidden
        title={
          <Space size={8} wrap>
            <FileSearch size={15} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 800, fontSize: 14 }}>单据完整详情</span>
            {caseNo && <Tag className="mono" style={{ margin: 0 }}>{caseNo}</Tag>}
            <Tag color={isTarget ? 'blue' : 'purple'} style={{ margin: 0 }}>
              {isTarget ? '最新目标单' : '历史源单'}
            </Tag>
            {!isTarget && typeof contributedCount === 'number' && contributedCount > 0 && (
              <Tag color="gold" style={{ margin: 0 }}>
                贡献 {contributedCount} 图
              </Tag>
            )}
          </Space>
        }
        footer={
          <Space>
            {caseNo && (
              <Button
                icon={<Search size={13} />}
                onClick={() => {
                  onClose();
                  onSendToWorkQuery('caseNo', caseNo, true);
                }}
              >
                在工单核查中查看此单
              </Button>
            )}
            <Button type="primary" onClick={onClose}>
              关闭
            </Button>
          </Space>
        }
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <BatchWorkDetailGrid
          work={work}
          doc={doc}
          roleTag={isTarget ? { label: '最新目标单', color: 'blue' } : { label: '历史源单', color: 'purple' }}
          showToast={showToast}
        />
      </Modal>
    );
  },
);
BatchWorkDetailModal.displayName = 'BatchWorkDetailModal';
