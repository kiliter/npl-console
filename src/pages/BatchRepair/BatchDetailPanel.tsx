import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, Card, Empty, Popover, Space, Spin, Tag, Tooltip, Typography,
} from 'antd';
import {
  Download, ExternalLink, FileSearch, ListChecks, RefreshCw, Sparkles, Zap,
} from 'lucide-react';
import type { BatchRunSummary, JsonRecord } from '../../types/ipc';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import { isPerfLogEnabled, perfLog } from '../../lib/perfLogger';
import {
  BatchComparePane,
  computeWheelZoomNext,
  PdfImageInspectModal,
  PdfOptimizeBadges,
  PdfZoomControl,
  useBatchSyncScroll,
  usePdfRegionInspector,
} from '../../components/Pdf';
import {
  getPrimaryHistoryCaseNo,
  getRepairItemBase64,
  getRepairedPageIndices,
  statusMeta,
  type AnalyzedPdf,
  type BatchOrderItem,
  type RepairItemCandidate,
  type SkippedHistoryDoc,
} from './batchHelpers';
import { BatchDocInfoPopoverContent, BatchHistoryRunView, BatchRepairItemsPopoverContent } from './BatchDetailPopovers';
import { BatchPatchedImageModal, BatchWorkDetailModal } from './BatchPatchedImageModal';

interface BatchDetailPanelProps {
  sideTab: 'queue' | 'history';
  selectedHistoryRun: BatchRunSummary | null;
  selectedOrder: BatchOrderItem | null;
  rebuilding: boolean;
  batchRunCount: number;
  onToggleRepairItem: (order: BatchOrderItem, itemId: string) => void;
  onExportSingleRepaired: (order: BatchOrderItem) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  onSendToWorkQuery: (field: 'caseNo' | 'phoneNo' | 'sysAccept', value: string, autoRun?: boolean) => void;
  onSwitchToHistory: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

interface DocDetailModalState {
  open: boolean;
  doc: AnalyzedPdf | null;
  workOverride?: JsonRecord | null;
  caseNoOverride?: string;
  isTarget: boolean;
  contributedCount?: number;
}

const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set<number>();
const EMPTY_PATCHED_LIST: RepairItemCandidate[] = [];

interface DetailRenderTrackSnapshot {
  orderNo: string;
  activePageIndex: number;
  zoom: number;
  sideTab: 'queue' | 'history';
  rebuilding: boolean;
  docInfoOpen: boolean;
  repairItemsOpen: boolean;
  inspectOpen: boolean;
  patchedModalId: string | null;
  docDetailOpen: boolean;
}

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
    onSendToWorkQuery,
    onSwitchToHistory,
    showToast,
  }) => {
    const [zoom, setZoom] = useState(100);
    const { inspectState, inspectRegion, copyRegionBase64, closeInspect } =
      usePdfRegionInspector(showToast);
    const [pageState, setPageState] = useState<{
      orderNo: string | undefined;
      visitSeq: number;
      pageIndex: number;
    }>({
      orderNo: undefined,
      visitSeq: -1,
      pageIndex: 0,
    });
    const [patchedModalItem, setPatchedModalItem] = useState<RepairItemCandidate | null>(null);
    const [docDetailModal, setDocDetailModal] = useState<DocDetailModalState>({
      open: false, doc: null, isTarget: true,
    });
    const [docInfoOpen, setDocInfoOpen] = useState(false);
    const [repairItemsOpen, setRepairItemsOpen] = useState(false);

    const prevTrackRef = useRef<DetailRenderTrackSnapshot | null>(null);

    // 每次切换订单递增访问序号，保证 A → B → A 切回时也能在首帧同步派生默认目标页、杜绝旧页码错页抢跑渲染
    const orderVisitRef = useRef<{ orderNo: string | undefined; seq: number }>({
      orderNo: selectedOrder?.orderNo,
      seq: 0,
    });
    if (orderVisitRef.current.orderNo !== selectedOrder?.orderNo) {
      orderVisitRef.current = {
        orderNo: selectedOrder?.orderNo,
        seq: orderVisitRef.current.seq + 1,
      };
    }
    const currentVisitSeq = orderVisitRef.current.seq;

    const repairedPageIndices = useMemo(() => getRepairedPageIndices(selectedOrder), [selectedOrder]);
    const defaultOrderPageIndex = repairedPageIndices.length > 0 ? repairedPageIndices[0] : 0;
    const activePageIndex =
      pageState.orderNo === selectedOrder?.orderNo && pageState.visitSeq === currentVisitSeq
        ? pageState.pageIndex
        : defaultOrderPageIndex;

    const handleActivePageChange = useCallback((pageIndex: number) => {
      const { orderNo: currentOrderNo, seq: visitSeq } = orderVisitRef.current;
      setPageState((prev) =>
        prev.orderNo === currentOrderNo && prev.visitSeq === visitSeq && prev.pageIndex === pageIndex
          ? prev
          : { orderNo: currentOrderNo, visitSeq, pageIndex },
      );
    }, []);

    if (isPerfLogEnabled()) {
      const cur: DetailRenderTrackSnapshot = {
        orderNo: selectedOrder?.orderNo ?? '',
        activePageIndex,
        zoom,
        sideTab,
        rebuilding,
        docInfoOpen,
        repairItemsOpen,
        inspectOpen: inspectState.open,
        patchedModalId: patchedModalItem?.id ?? null,
        docDetailOpen: docDetailModal.open,
      };
      const prev = prevTrackRef.current;
      const triggers: string[] = [];
      if (!prev) {
        triggers.push('mount');
      } else {
        if (prev.orderNo !== cur.orderNo) triggers.push('orderNo');
        if (prev.activePageIndex !== cur.activePageIndex) triggers.push('activePageIndex');
        if (prev.zoom !== cur.zoom) triggers.push('zoom');
        if (prev.sideTab !== cur.sideTab) triggers.push('sideTab');
        if (prev.rebuilding !== cur.rebuilding) triggers.push('rebuilding');
        if (prev.docInfoOpen !== cur.docInfoOpen) triggers.push('docInfoOpen');
        if (prev.repairItemsOpen !== cur.repairItemsOpen) triggers.push('repairItemsOpen');
        if (prev.inspectOpen !== cur.inspectOpen) triggers.push('inspectOpen');
        if (prev.patchedModalId !== cur.patchedModalId) triggers.push('patchedModal');
        if (prev.docDetailOpen !== cur.docDetailOpen) triggers.push('docDetailModal');
      }
      prevTrackRef.current = cur;
      perfLog('react', 'BatchDetailPanel_render', {
        orderNo: cur.orderNo,
        activePageIndex,
        zoom,
        triggers: triggers.length > 0 ? triggers.join(',') : 'props',
      });
    }

    // 切换选中订单时重置溯源与详情弹窗状态
    useEffect(() => {
      setPatchedModalItem(null);
      setDocDetailModal({ open: false, doc: null, isTarget: true });
    }, [selectedOrder?.orderNo]);

    const repairedPagesKey = repairedPageIndices.join(',');
    const highlightedPageSet = useMemo<ReadonlySet<number>>(
      () => (repairedPageIndices.length > 0 ? new Set<number>(repairedPageIndices) : EMPTY_NUMBER_SET),
      // 按内容签名稳定 Set 引用，防止无关状态刷新击穿 BatchComparePane 的 React.memo
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [repairedPagesKey],
    );

    const expandedIndices = selectedOrder?.expandedPageIndices;
    const expandedPagesKey = expandedIndices?.join(',') ?? '';
    const expandedPageSet = useMemo<ReadonlySet<number>>(
      () =>
        expandedIndices && expandedIndices.length > 0
          ? new Set<number>(expandedIndices)
          : EMPTY_NUMBER_SET,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [expandedPagesKey],
    );

    const activePatchedItems = useMemo(() => {
      const items = selectedOrder?.items;
      if (!items || items.length === 0) return EMPTY_PATCHED_LIST;
      const filtered = items.filter((it) => it.fixable && it.checked);
      return filtered.length > 0 ? filtered : EMPTY_PATCHED_LIST;
    }, [selectedOrder?.items]);

    const hasRepaired = Boolean(selectedOrder?.repairedBytes && selectedOrder?.repairedPages?.length);
    const hasDoc = Boolean(hasRepaired || selectedOrder?.target?.bytes);

    const repairedDocToken = useMemo(() => {
      if (!selectedOrder?.repairedBytes) return '';
      return `R-${selectedOrder.orderNo}-${selectedOrder.repairedBytes.length}-${activePatchedItems.map((i) => i.id).join(',')}`;
    }, [selectedOrder?.orderNo, selectedOrder?.repairedBytes, activePatchedItems]);

    const targetDocToken = useMemo(() => {
      if (!selectedOrder?.target) return '';
      return `T-${selectedOrder.orderNo}-${selectedOrder.target.caseNo}`;
    }, [selectedOrder?.orderNo, selectedOrder?.target]);

    const activeDocToken = hasRepaired ? repairedDocToken : targetDocToken;
    const activePageCount = hasRepaired
      ? (selectedOrder?.repairedPages?.length ?? 0)
      : (selectedOrder?.target?.pages?.length ?? 0);
    const scrollLayoutVersion = `${activeDocToken}|${zoom}|${activePageCount}`;

    const {
      mainRef, thumbRef, jumpToPage, handleMainScroll, handleThumbScroll, registerPage,
    } = useBatchSyncScroll({
      orderNo: selectedOrder?.orderNo,
      hasDoc,
      hasRepaired,
      repairedPageIndices,
      activePageIndex,
      layoutVersion: scrollLayoutVersion,
      onActivePageChange: handleActivePageChange,
    });

    const handleWheelZoom = useCallback((deltaY: number) => {
      setZoom((z) => computeWheelZoomNext(z, deltaY, 60, 180));
    }, []);
    const handleResetZoom = useCallback(() => setZoom(100), []);

    const handleCopyPatchedImageBase64 = useCallback(
      (item: RepairItemCandidate) => {
        void copyTextToClipboard(getRepairItemBase64(item))
          .then(() =>
            showToast(
              `已复制补入图片 Base64（${item.pixelWidth}×${item.pixelHeight} · ${formatByteSize(item.byteSize)}）`,
            ),
          )
          .catch(() => showToast('复制补入图片 Base64 失败', true));
      },
      [showToast],
    );

    const handleSelectPage = useCallback((idx: number) => jumpToPage(idx), [jumpToPage]);

    const handleSelectPatchedItem = useCallback((item: RepairItemCandidate) => {
      setRepairItemsOpen(false);
      setPatchedModalItem(item);
    }, []);

    const handleJumpFromPopover = useCallback(
      (pageIdx: number) => {
        setRepairItemsOpen(false);
        jumpToPage(pageIdx);
      },
      [jumpToPage],
    );

    const handleClosePatchedModal = useCallback(() => setPatchedModalItem(null), []);
    const handleCloseDocDetailModal = useCallback(
      () => setDocDetailModal((prev) => ({ ...prev, open: false })),
      [],
    );

    const handleViewDocDetail = useCallback(
      (doc: AnalyzedPdf, isTarget: boolean, contributedCount: number) => {
        setDocInfoOpen(false);
        setDocDetailModal({
          open: true,
          doc,
          isTarget,
          contributedCount,
        });
      },
      [],
    );

    const handleViewSkippedDetail = useCallback((skipped: SkippedHistoryDoc) => {
      setDocInfoOpen(false);
      setDocDetailModal({
        open: true,
        doc: null,
        workOverride: skipped.work,
        caseNoOverride: skipped.caseNo,
        isTarget: false,
        contributedCount: 0,
      });
    }, []);

    const patchedModalSourceDoc = useMemo(() => {
      if (!patchedModalItem || !selectedOrder) return null;
      return (
        selectedOrder.history.find((h) => h.caseNo === patchedModalItem.sourceCaseNo) ?? null
      );
    }, [patchedModalItem, selectedOrder]);

    if (sideTab === 'history' && selectedHistoryRun) {
      return <BatchHistoryRunView run={selectedHistoryRun} />;
    }

    if (!selectedOrder) {
      return (
        <div className="batch-main">
          <Card
            className="v4-card"
            style={{ margin: '44px auto', maxWidth: 480, textAlign: 'center' }}
            styles={{ body: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: 26 } }}
          >
            <div className="tc-ico"><Zap size={17} /></div>
            <div style={{ fontWeight: 800, fontSize: 15 }}>批量单据自动诊断与修复预览台</div>
            <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.65 }}>
              在左侧粘贴订单号点击「近六月只读分析」，自动按 caseNo 区分新老、过滤受理页并基于图片 Base64 去重补入最新单据；主视图直接展示修复后 PDF 并高亮新补入图片，点击即可查看来源页实景与完整单据详情。
            </Typography.Text>
            <Button size="small" icon={<RefreshCw size={13} />} onClick={onSwitchToHistory}>
              查看 SQLite 历史批次 ({batchRunCount})
            </Button>
          </Card>
        </div>
      );
    }

    const stMeta = statusMeta(selectedOrder.status);
    const checkedItemsCount = activePatchedItems.length;
    const optInfo = selectedOrder.optimizeInfo;
    const repairedSize = selectedOrder.repairedBytes?.length ?? optInfo?.afterSize ?? 0;
    const primaryHistoryCaseNo = getPrimaryHistoryCaseNo(selectedOrder);
    const totalVersions =
      (selectedOrder.target ? 1 : 0) +
      selectedOrder.history.length +
      (selectedOrder.skippedHistory?.length ?? 0);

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
            {repairedSize > 0 && (
              <PdfOptimizeBadges optimizeInfo={optInfo} byteSize={repairedSize} prefix="压缩 " />
            )}
            {expandedPageSet.size > 0 && (
              <Tag color="purple" className="mono" style={{ margin: 0, fontWeight: 700 }}>
                扩页 +{expandedPageSet.size}
              </Tag>
            )}
            {repairedPageIndices.map((idx) => {
              const isExpanded = expandedPageSet.has(idx);
              return (
                <Button
                  key={idx}
                  size="small"
                  type={activePageIndex === idx ? 'primary' : 'default'}
                  icon={<Sparkles size={11} />}
                  style={{
                    height: 24,
                    fontSize: 11,
                    paddingInline: 7,
                    borderColor: activePageIndex === idx ? undefined : isExpanded ? '#7c3aed' : 'var(--warn)',
                    color: activePageIndex === idx ? undefined : isExpanded ? '#7c3aed' : 'var(--warn)',
                    background: activePageIndex === idx ? undefined : isExpanded ? 'rgba(124, 58, 237, 0.08)' : 'var(--warn-soft)',
                  }}
                  onClick={() => jumpToPage(idx)}
                >
                  {isExpanded ? `扩页 P${idx + 1}` : `修复 P${idx + 1}`}
                </Button>
              );
            })}
          </Space>

          <Space size={6} wrap>
            <Popover
              open={docInfoOpen}
              onOpenChange={setDocInfoOpen}
              trigger={['click']}
              placement="bottomRight"
              title={<span style={{ fontWeight: 800, fontSize: 12.5 }}>近六月单据版本清单（点击任意行查看完整详情）</span>}
              content={
                <BatchDocInfoPopoverContent
                  order={selectedOrder}
                  onViewDocDetail={handleViewDocDetail}
                  onViewSkippedDetail={handleViewSkippedDetail}
                />
              }
            >
              <Button size="small" icon={<FileSearch size={12} />}>
                单据信息{totalVersions > 0 ? ` (${totalVersions})` : ''}
              </Button>
            </Popover>

            <Popover
              open={repairItemsOpen}
              onOpenChange={setRepairItemsOpen}
              trigger={['click']}
              placement="bottomRight"
              title={<span style={{ fontWeight: 800, fontSize: 12.5 }}>补齐项勾选、溯源与实时合成</span>}
              content={
                <BatchRepairItemsPopoverContent
                  order={selectedOrder}
                  rebuilding={rebuilding}
                  onToggleRepairItem={onToggleRepairItem}
                  onInspectPatchedItem={handleSelectPatchedItem}
                  onJumpToPage={handleJumpFromPopover}
                />
              }
            >
              <Badge count={checkedItemsCount} size="small" offset={[-2, 2]}>
                <Button size="small" loading={rebuilding} icon={<ListChecks size={12} />}>
                  补齐项 ({checkedItemsCount}/{selectedOrder.items.length})
                </Button>
              </Badge>
            </Popover>

            <PdfZoomControl zoom={zoom} min={60} max={180} onChange={setZoom} />

            {selectedOrder.target && primaryHistoryCaseNo && (
              <Tooltip title={`送入单据修复页做精细微调（源单 ${primaryHistoryCaseNo} → 新单 ${selectedOrder.target.caseNo}）`}>
                <Button
                  size="small"
                  type="primary"
                  icon={<ExternalLink size={12} />}
                  onClick={() => onSendToEditor(primaryHistoryCaseNo, selectedOrder.target!.caseNo)}
                >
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

        {hasRepaired && selectedOrder.repairedBytes && selectedOrder.repairedPages ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            <BatchComparePane
              title="修复后（本地合成）"
              badgeColor="success"
              caseNo={selectedOrder.target?.caseNo ?? selectedOrder.orderNo}
              bytes={selectedOrder.repairedBytes}
              pages={selectedOrder.repairedPages}
              docToken={repairedDocToken}
              zoom={zoom}
              activePageIndex={activePageIndex}
              highlightedPages={highlightedPageSet}
              highlightLabel="已修"
              expandedPages={expandedPageSet}
              patchedItems={activePatchedItems}
              scrollRef={mainRef}
              thumbRailRef={thumbRef}
              onScrollMain={handleMainScroll}
              onScrollThumb={handleThumbScroll}
              onSelectPage={handleSelectPage}
              onWheelZoom={handleWheelZoom}
              onResetZoom={handleResetZoom}
              registerPageEl={registerPage}
              onInspectImage={inspectRegion}
              onCopyImageBase64={copyRegionBase64}
              onSelectPatchedItem={handleSelectPatchedItem}
              onCopyPatchedImageBase64={handleCopyPatchedImageBase64}
            />
          </div>
        ) : selectedOrder.target?.bytes ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            <BatchComparePane
              title="最新目标单"
              badgeColor="blue"
              caseNo={selectedOrder.target.caseNo}
              bytes={selectedOrder.target.bytes}
              pages={selectedOrder.target.pages}
              docToken={targetDocToken}
              zoom={zoom}
              activePageIndex={activePageIndex}
              highlightedPages={highlightedPageSet}
              highlightLabel="待补"
              scrollRef={mainRef}
              thumbRailRef={thumbRef}
              onScrollMain={handleMainScroll}
              onScrollThumb={handleThumbScroll}
              onSelectPage={handleSelectPage}
              onWheelZoom={handleWheelZoom}
              onResetZoom={handleResetZoom}
              registerPageEl={registerPage}
              onInspectImage={inspectRegion}
              onCopyImageBase64={copyRegionBase64}
            />
          </div>
        ) : selectedOrder.status === 'running' || selectedOrder.status === 'pending' ? (
          <div className="batch-main" style={{ justifyContent: 'center', alignItems: 'center', gap: 12 }}>
            <Spin size="large" />
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>
              {selectedOrder.status === 'running' ? '正在诊断该订单…' : '等待排队诊断…'}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {selectedOrder.summary}
            </Typography.Text>
          </div>
        ) : (
          <div className="batch-main" style={{ justifyContent: 'center', alignItems: 'center' }}>
            <Alert type={selectedOrder.status === 'failed' ? 'error' : 'warning'} showIcon style={{ maxWidth: 520 }} title={selectedOrder.summary} />
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该订单暂无可预览的 PDF 文档" />
          </div>
        )}

        <BatchPatchedImageModal
          open={Boolean(patchedModalItem)}
          item={patchedModalItem}
          order={selectedOrder}
          sourceDoc={patchedModalSourceDoc}
          onClose={handleClosePatchedModal}
          onSendToWorkQuery={onSendToWorkQuery}
          onSendToEditor={onSendToEditor}
          showToast={showToast}
        />

        <BatchWorkDetailModal
          open={docDetailModal.open}
          doc={docDetailModal.doc}
          workOverride={docDetailModal.workOverride}
          caseNoOverride={docDetailModal.caseNoOverride}
          isTarget={docDetailModal.isTarget}
          contributedCount={docDetailModal.contributedCount}
          onClose={handleCloseDocDetailModal}
          onSendToWorkQuery={onSendToWorkQuery}
          showToast={showToast}
        />

        <PdfImageInspectModal
          open={inspectState.open}
          onClose={closeInspect}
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
