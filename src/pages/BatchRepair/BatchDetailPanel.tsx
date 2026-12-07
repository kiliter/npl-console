import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, Card, Empty, Popover, Segmented, Space, Switch, Tag, Tooltip, Typography,
} from 'antd';
import {
  Download, ExternalLink, FileSearch, Link2, ListChecks, RefreshCw, Sparkles, Zap, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { BatchRunSummary } from '../../types/ipc';
import { extractErrorMessage, formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import { extractRegionAsPng, type CropRectNormalized } from '../../lib/pdfEngine';
import { PdfImageInspectModal } from '../../components/Pdf';
import { getRepairedPageIndices, statusMeta, type BatchOrderItem } from './batchHelpers';
import { BatchComparePane, type BatchPdfImageActionPayload } from './BatchComparePane';
import { BatchDocInfoPopoverContent, BatchHistoryRunView, BatchRepairItemsPopoverContent } from './BatchDetailPopovers';
import { useBatchSyncScroll } from './useBatchSyncScroll';

interface BatchDetailPanelProps {
  sideTab: 'queue' | 'history';
  selectedHistoryRun: BatchRunSummary | null;
  selectedOrder: BatchOrderItem | null;
  rebuilding: boolean;
  batchRunCount: number;
  onToggleRepairItem: (order: BatchOrderItem, itemId: string) => void;
  onExportSingleRepaired: (order: BatchOrderItem) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  onSwitchToHistory: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

interface InspectModalState {
  open: boolean;
  loading: boolean;
  error: string | null;
  title: string;
  subtitle: string;
  dataUrl?: string;
  bytes?: Uint8Array;
  pixelWidth?: number;
  pixelHeight?: number;
  pageIndex?: number;
  rect?: CropRectNormalized;
  downloadFileName?: string;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export const BatchDetailPanel: React.FC<BatchDetailPanelProps> = React.memo(
  ({
    sideTab,
    selectedHistoryRun,
    selectedOrder,
    rebuilding,
    batchRunCount,
    onToggleRepairItem,
    onExportSingleRepaired,
    onSendToEditor,
    onSwitchToHistory,
    showToast,
  }) => {
    const [leftSource, setLeftSource] = useState<'target' | 'history'>('target');
    const [syncScroll, setSyncScroll] = useState(true);
    const [zoom, setZoom] = useState(100);
    const [activePageIndex, setActivePageIndex] = useState(0);
    const [inspectState, setInspectState] = useState<InspectModalState>({
      open: false, loading: false, error: null, title: '', subtitle: '',
    });
    const inspectSeqRef = useRef(0);
    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        inspectSeqRef.current += 1;
      };
    }, []);

    const repairedPageIndices = useMemo(() => getRepairedPageIndices(selectedOrder), [selectedOrder]);
    const highlightedPageSet = useMemo(() => new Set<number>(repairedPageIndices), [repairedPageIndices]);

    const effectiveLeftSource = leftSource === 'history' && selectedOrder?.history[0] ? 'history' : 'target';
    const leftDoc = effectiveLeftSource === 'history' ? selectedOrder?.history[0] : selectedOrder?.target;
    const hasRepaired = Boolean(selectedOrder?.repairedBytes && selectedOrder?.repairedPages?.length);

    const {
      leftMainRef, rightMainRef, leftThumbRef, rightThumbRef,
      jumpToPage, syncMainFromSide, handleThumbScroll, registerLeftPage, registerRightPage,
    } = useBatchSyncScroll({
      orderNo: selectedOrder?.orderNo,
      hasTarget: Boolean(selectedOrder?.target),
      hasRepaired,
      repairedPageIndices,
      syncScroll,
      onActivePageChange: setActivePageIndex,
    });

    const handleWheelZoom = useCallback((deltaY: number) => {
      // 兼容 macOS 触控板双指捏合高频微小 deltaY 与鼠标离散滚轮刻度
      const step =
        Math.abs(deltaY) < 40
          ? Math.round(clamp(-deltaY * 0.6, -8, 8))
          : deltaY < 0
            ? 10
            : -10;
      if (step === 0) return;
      setZoom((z) => clamp(z + step, 60, 180));
    }, []);
    const handleResetZoom = useCallback(() => setZoom(100), []);

    const handleInspectImage = useCallback(async (payload: BatchPdfImageActionPayload) => {
      const seq = ++inspectSeqRef.current;
      const safeName = sanitizeFileName(
        `${payload.label.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}_p${payload.pageIndex + 1}.png`,
        `p${payload.pageIndex + 1}.png`,
      );
      setInspectState({
        open: true,
        loading: true,
        error: null,
        title: payload.label,
        subtitle: payload.sourceTitle,
        pageIndex: payload.pageIndex,
        rect: payload.rect,
        pixelWidth: payload.pixelWidth,
        pixelHeight: payload.pixelHeight,
        downloadFileName: safeName,
      });
      try {
        const extracted = await extractRegionAsPng(payload.bytes, payload.pageIndex + 1, payload.rect, {
          scale: 2.6,
          removeWhiteBg: false,
        });
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({
          ...prev,
          loading: false,
          dataUrl: extracted.dataUrl,
          bytes: extracted.pngBytes,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
        }));
      } catch (err) {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({ ...prev, loading: false, error: extractErrorMessage(err) }));
      }
    }, []);

    const handleCopyImageBase64 = useCallback(
      async (payload: BatchPdfImageActionPayload) => {
        try {
          const extracted = await extractRegionAsPng(payload.bytes, payload.pageIndex + 1, payload.rect, {
            scale: 2.6,
            removeWhiteBg: false,
          });
          await copyTextToClipboard(extracted.dataUrl.replace(/^data:[^;]+;base64,/, ''));
          showToast(`已复制图片 Base64（${extracted.width}×${extracted.height} · ${formatByteSize(extracted.pngBytes.length)}）`);
        } catch (err) {
          showToast(`复制图片 Base64 失败：${extractErrorMessage(err)}`, true);
        }
      },
      [showToast],
    );

    if (sideTab === 'history' && selectedHistoryRun) {
      return <BatchHistoryRunView run={selectedHistoryRun} />;
    }

    if (!selectedOrder) {
      return (
        <div className="batch-main">
          <Card
            className="v4-card"
            style={{ margin: '44px auto', maxWidth: 460, textAlign: 'center' }}
            styles={{ body: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: 26 } }}
          >
            <div className="tc-ico"><Zap size={17} /></div>
            <div style={{ fontWeight: 800, fontSize: 15 }}>批量单据自动诊断与对照修复台</div>
            <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.65 }}>
              在左侧粘贴订单号点击「近三月只读分析」，右侧直接大视野双栏对照修复前后 PDF，自动定位到已修复页。
            </Typography.Text>
            <Button size="small" icon={<RefreshCw size={13} />} onClick={onSwitchToHistory}>
              查看 SQLite 历史批次 ({batchRunCount})
            </Button>
          </Card>
        </div>
      );
    }

    const stMeta = statusMeta(selectedOrder.status);
    const checkedItemsCount = selectedOrder.items.filter((i) => i.fixable && i.checked).length;

    return (
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div
          style={{
            minHeight: 44,
            flexShrink: 0,
            padding: '5px 12px',
            background: 'var(--bg-panel-solid)',
            borderBottom: '1px solid var(--line-strong)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap>
            <Tooltip title="点击复制订单号">
              <span
                className="mono"
                onClick={() =>
                  void copyTextToClipboard(selectedOrder.orderNo)
                    .then(() => showToast(`已复制订单号：${selectedOrder.orderNo}`))
                    .catch(() => showToast('复制订单号失败', true))
                }
                style={{ fontWeight: 800, fontSize: 13, color: 'var(--ink)', cursor: 'pointer' }}
              >
                {selectedOrder.orderNo}
              </span>
            </Tooltip>
            <Tag color={stMeta.color} style={{ margin: 0 }}>{stMeta.label}</Tag>
            {repairedPageIndices.map((idx) => (
              <Button
                key={idx}
                size="small"
                type={activePageIndex === idx ? 'primary' : 'default'}
                icon={<Sparkles size={11} />}
                style={{
                  height: 24,
                  fontSize: 11,
                  paddingInline: 7,
                  borderColor: activePageIndex === idx ? undefined : 'var(--warn)',
                  color: activePageIndex === idx ? undefined : 'var(--warn)',
                  background: activePageIndex === idx ? undefined : 'var(--warn-soft)',
                }}
                onClick={() => jumpToPage(idx, 'both')}
              >
                修复 P{idx + 1}
              </Button>
            ))}
          </Space>

          <Space size={6} wrap>
            <Popover
              trigger={['hover', 'click']}
              placement="bottomRight"
              title={<span style={{ fontWeight: 800, fontSize: 12.5 }}>历史源单 vs 最新目标单详情</span>}
              content={<BatchDocInfoPopoverContent order={selectedOrder} />}
            >
              <Button size="small" icon={<FileSearch size={12} />}>单据信息</Button>
            </Popover>

            <Popover
              trigger={['hover', 'click']}
              placement="bottomRight"
              title={<span style={{ fontWeight: 800, fontSize: 12.5 }}>补齐项勾选与实时合成</span>}
              content={<BatchRepairItemsPopoverContent order={selectedOrder} rebuilding={rebuilding} onToggleRepairItem={onToggleRepairItem} />}
            >
              <Badge count={checkedItemsCount} size="small" offset={[-2, 2]}>
                <Button size="small" loading={rebuilding} icon={<ListChecks size={12} />}>
                  补齐项 ({checkedItemsCount}/{selectedOrder.items.length})
                </Button>
              </Badge>
            </Popover>

            {selectedOrder.history[0] && hasRepaired && (
              <Segmented
                size="small"
                value={effectiveLeftSource}
                onChange={(val) => setLeftSource(val as 'target' | 'history')}
                options={[
                  { label: '原目标 vs 修复后', value: 'target' },
                  { label: '历史老单 vs 修复后', value: 'history' },
                ]}
              />
            )}

            {hasRepaired && (
              <Tooltip title="同步滚动左右主画布（纵横双轴）及左右缩略图条">
                <Space size={4} style={{ padding: '1px 7px', borderRadius: 6, background: 'var(--bg-subtle)', border: '1px solid var(--line-strong)' }}>
                  <Link2 size={12} style={{ color: syncScroll ? 'var(--accent)' : 'var(--muted)' }} />
                  <span style={{ fontSize: 11, fontWeight: 600 }}>同步</span>
                  <Switch size="small" checked={syncScroll} onChange={setSyncScroll} />
                </Space>
              </Tooltip>
            )}

            <Space.Compact size="small">
              <Button disabled={zoom <= 60} icon={<ZoomOut size={12} />} onClick={() => setZoom((z) => clamp(z - 15, 60, 180))} />
              <Button className="mono" style={{ minWidth: 44, paddingInline: 4 }} onClick={() => setZoom(100)}>{zoom}%</Button>
              <Button disabled={zoom >= 180} icon={<ZoomIn size={12} />} onClick={() => setZoom((z) => clamp(z + 15, 60, 180))} />
            </Space.Compact>

            {selectedOrder.target && selectedOrder.history[0] && (
              <Tooltip title="送入单据修复页做精细微调">
                <Button size="small" type="primary" icon={<ExternalLink size={12} />} onClick={() => onSendToEditor(selectedOrder.history[0].caseNo, selectedOrder.target!.caseNo)}>
                  精细修复
                </Button>
              </Tooltip>
            )}
            {selectedOrder.repairedBytes && (
              <Tooltip title="导出本单本地修复 PDF">
                <Button size="small" icon={<Download size={12} />} onClick={() => onExportSingleRepaired(selectedOrder)} />
              </Tooltip>
            )}
          </Space>
        </div>

        {leftDoc ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            <BatchComparePane
              title={effectiveLeftSource === 'history' ? '历史源老单' : '原目标单（修复前）'}
              badgeColor={effectiveLeftSource === 'history' ? 'purple' : 'blue'}
              caseNo={leftDoc.caseNo}
              bytes={leftDoc.bytes}
              pages={leftDoc.pages}
              docToken={`L-${selectedOrder.orderNo}-${effectiveLeftSource}-${leftDoc.caseNo}`}
              zoom={zoom}
              activePageIndex={activePageIndex}
              highlightedPages={highlightedPageSet}
              highlightLabel="待补"
              scrollRef={leftMainRef}
              thumbRailRef={leftThumbRef}
              onScrollMain={() => syncMainFromSide('left')}
              onScrollThumb={(ratio) => handleThumbScroll('left', ratio)}
              onSelectPage={(idx) => jumpToPage(idx, 'left')}
              onWheelZoom={handleWheelZoom}
              onResetZoom={handleResetZoom}
              registerPageEl={registerLeftPage}
              onInspectImage={(p) => void handleInspectImage(p)}
              onCopyImageBase64={(p) => void handleCopyImageBase64(p)}
            />

            {hasRepaired && selectedOrder.repairedBytes && selectedOrder.repairedPages && (
              <BatchComparePane
                title="修复后（本地合成）"
                badgeColor="success"
                caseNo={selectedOrder.target?.caseNo ?? selectedOrder.orderNo}
                bytes={selectedOrder.repairedBytes}
                pages={selectedOrder.repairedPages}
                docToken={`R-${selectedOrder.orderNo}-${selectedOrder.repairedBytes.length}`}
                zoom={zoom}
                activePageIndex={activePageIndex}
                highlightedPages={highlightedPageSet}
                highlightLabel="已修"
                scrollRef={rightMainRef}
                thumbRailRef={rightThumbRef}
                onScrollMain={() => syncMainFromSide('right')}
                onScrollThumb={(ratio) => handleThumbScroll('right', ratio)}
                onSelectPage={(idx) => jumpToPage(idx, 'right')}
                onWheelZoom={handleWheelZoom}
                onResetZoom={handleResetZoom}
                registerPageEl={registerRightPage}
                onInspectImage={(p) => void handleInspectImage(p)}
                onCopyImageBase64={(p) => void handleCopyImageBase64(p)}
              />
            )}
          </div>
        ) : (
          <div className="batch-main" style={{ justifyContent: 'center', alignItems: 'center' }}>
            <Alert type={selectedOrder.status === 'failed' ? 'error' : 'warning'} showIcon style={{ maxWidth: 520 }} title={selectedOrder.summary} />
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该订单暂无可对照的 PDF 文档" />
          </div>
        )}

        <PdfImageInspectModal
          open={inspectState.open}
          onClose={() => {
            inspectSeqRef.current += 1;
            setInspectState((prev) => ({ ...prev, open: false }));
          }}
          title={inspectState.title}
          subtitle={inspectState.subtitle}
          dataUrl={inspectState.dataUrl}
          bytes={inspectState.bytes}
          pixelWidth={inspectState.pixelWidth}
          pixelHeight={inspectState.pixelHeight}
          pageIndex={inspectState.pageIndex}
          rect={inspectState.rect}
          loading={inspectState.loading}
          error={inspectState.error}
          downloadFileName={inspectState.downloadFileName}
        />
      </div>
    );
  },
);

BatchDetailPanel.displayName = 'BatchDetailPanel';
