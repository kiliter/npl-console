import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AlertTriangle,
  Download,
  FolderOpen,
  IdCard,
  Images,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  BatchComparePane,
  computeWheelZoomNext,
  PdfImageInspectModal,
  PdfOptimizeBadges,
  PdfZoomControl,
  useBatchSyncScroll,
  usePdfRegionInspector,
  type PdfOverlayHighlight,
} from '../../components/Pdf';
import { AppDataTable } from '../../components/Table/AppDataTable';
import type { PdfAnalyzedPage } from '../../lib/pdfEngine';
import { copyTextToClipboard } from '../../lib/platform';
import type { CertBatchRunItemRecord, CertBatchRunSummary } from '../../types/ipc';
import { certStatusMeta, type CertBatchOrderItem } from './certBatchHelpers';
import { auditStatusMeta, type IdCardAuditStatus } from './idCardDefectAuditor';

interface CertBatchDetailPanelProps {
  sideTab: 'queue' | 'history';
  selectedHistoryRun: CertBatchRunSummary | null;
  selectedOrder: CertBatchOrderItem | null;
  rebuilding: boolean;
  certBatchRunCount: number;
  onPickFolder: () => void;
  onOpenCompareModal: (order: CertBatchOrderItem) => void;
  onExportSingleRepaired: (order: CertBatchOrderItem) => void;
  onSendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
  onSwitchToHistory: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}

const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set<number>();
const EMPTY_PATCHED_LIST: readonly PdfOverlayHighlight[] = [];
const HISTORY_TABLE_SCROLL = { x: 1020 } as const;
const HISTORY_TABLE_PAGINATION = {
  defaultPageSize: 50,
  showSizeChanger: true,
  pageSizeOptions: [20, 50, 100],
};

const HISTORY_ITEM_COLUMNS: ColumnsType<CertBatchRunItemRecord> = [
  {
    title: '订单号',
    dataIndex: 'orderNo',
    key: 'orderNo',
    width: 170,
    render: (v: string) => (
      <span className="mono" style={{ fontWeight: 700 }}>
        {v}
      </span>
    ),
  },
  {
    title: '单据号',
    dataIndex: 'caseNo',
    key: 'caseNo',
    width: 172,
    render: (v: string) => <span className="mono">{v || '—'}</span>,
  },
  {
    title: '稽核状态',
    dataIndex: 'auditStatus',
    key: 'auditStatus',
    width: 112,
    render: (v: string) => {
      if (!v) return '—';
      const meta = auditStatusMeta(v as IdCardAuditStatus);
      return <Tag color={meta.color}>{meta.short}</Tag>;
    },
  },
  {
    title: '执行结果',
    dataIndex: 'status',
    key: 'status',
    width: 92,
    render: (st: string) => {
      const color =
        st === 'uploaded'
          ? 'success'
          : st === 'ok'
            ? 'green'
            : st === 'failed'
              ? 'error'
              : 'default';
      return <Tag color={color}>{st}</Tag>;
    },
  },
  {
    title: '覆盖目标 (PDF / picInfo)',
    key: 'targets',
    width: 260,
    ellipsis: true,
    render: (_, r) => (
      <div className="mono" style={{ fontSize: 11 }}>
        <div>PDF: {r.pdfObject || '—'}</div>
        <div style={{ color: 'var(--muted)' }}>PIC: {r.picObject || '—（仅改PDF）'}</div>
      </div>
    ),
  },
  {
    title: '结果摘要',
    dataIndex: 'summary',
    key: 'summary',
    ellipsis: { showTitle: false },
    render: (v: string) => <Tooltip title={v}>{v}</Tooltip>,
  },
];

/**
 * 筛选右侧仅需展示的「问题页 / 签字页」：
 * - 若已匹配到具体证件槽位（selectedPdfSlotKey），仅展示该槽位所在的单页；
 * - 若未匹配到具体槽位（如待核对），仅展示签字页（kind === 'signature'），极端无签字页时兜底展示末页。
 * 注：底层上传/导出的 repairedPdfBytes 始终 100% 保留整份文档的全部原始页。
 */
function selectProblemDisplayPages(
  allPages: readonly PdfAnalyzedPage[] | undefined,
  targetSlotPageIndex: number | null,
): PdfAnalyzedPage[] {
  if (!allPages || allPages.length === 0) return [];
  if (targetSlotPageIndex !== null) {
    const exact = allPages.filter((p) => p.pageIndex === targetSlotPageIndex);
    if (exact.length > 0) return exact;
  }
  const signPages = allPages.filter((p) => p.kind === 'signature');
  if (signPages.length > 0) return signPages;
  return [allPages[allPages.length - 1]];
}

const CertBatchHistoryRunView: React.FC<{ run: CertBatchRunSummary }> = React.memo(({ run }) => (
  <div className="batch-main" style={{ padding: 14, gap: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
    <Card size="small" className="v4-card" style={{ flexShrink: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <Space size={8} wrap>
          <span style={{ fontWeight: 800, fontSize: 14.5 }}>证件照修复历史批次 #{run.id}</span>
          <Tag color="blue">{run.envName || '默认环境'}</Tag>
          <Tag color={run.onlyAbnormal ? 'geekblue' : 'default'}>
            {run.onlyAbnormal ? '仅修复异常身份证' : '全量强制替换'}
          </Tag>
          <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            {run.createdAt.replace('T', ' ').slice(0, 19)}
          </span>
        </Space>
        <Space size={6}>
          <Tag className="mono">总计 {run.totalOrders} 笔</Tag>
          <Tag color="warning" className="mono">
            待传 {run.repairedCount} 笔
          </Tag>
          <Tag color="success" className="mono">
            成功覆盖 {run.uploadedCount} 笔
          </Tag>
        </Space>
      </div>
      {run.folderPath && (
        <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 6 }}>
          来源目录：{run.folderPath}
        </div>
      )}
    </Card>

    <Card
      size="small"
      className="v4-card"
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } }}
      title={<span style={{ fontWeight: 800, fontSize: 13 }}>批次执行明细 ({run.items.length})</span>}
    >
      <AppDataTable<CertBatchRunItemRecord>
        flexFill
        rowKey={(r, idx) => `${r.orderNo}-${idx}`}
        columns={HISTORY_ITEM_COLUMNS}
        dataSource={run.items}
        scroll={HISTORY_TABLE_SCROLL}
        pagination={HISTORY_TABLE_PAGINATION}
      />
    </Card>
  </div>
));
CertBatchHistoryRunView.displayName = 'CertBatchHistoryRunView';

export const CertBatchDetailPanel: React.FC<CertBatchDetailPanelProps> = React.memo(
  ({
    sideTab,
    selectedHistoryRun,
    selectedOrder,
    rebuilding,
    certBatchRunCount,
    onPickFolder,
    onOpenCompareModal,
    onExportSingleRepaired,
    onSendToWorkQuery,
    onSwitchToHistory,
    showToast,
  }) => {
    const [zoom, setZoom] = useState(100);
    const { inspectState, inspectRegion, copyRegionBase64, closeInspect } =
      usePdfRegionInspector(showToast);

    const selectedSlot = useMemo(
      () =>
        selectedOrder?.pdfSlotCandidates.find((s) => s.key === selectedOrder.selectedPdfSlotKey) ??
        null,
      [selectedOrder?.pdfSlotCandidates, selectedOrder?.selectedPdfSlotKey],
    );

    const hasRepairedPdf = Boolean(
      selectedOrder?.repairedPdfBytes && selectedOrder?.repairedPages?.length,
    );

    const problemDisplayPages = useMemo(
      () =>
        selectProblemDisplayPages(
          hasRepairedPdf ? selectedOrder?.repairedPages : selectedOrder?.target?.pages,
          selectedSlot ? selectedSlot.pageIndex : null,
        ),
      [
        hasRepairedPdf,
        selectedOrder?.repairedPages,
        selectedOrder?.target?.pages,
        selectedSlot,
      ],
    );

    const highlightedPageIndices = useMemo(
      () => problemDisplayPages.map((p) => p.pageIndex),
      [problemDisplayPages],
    );

    const [pageState, setPageState] = useState<{
      orderNo: string | undefined;
      visitSeq: number;
      pageIndex: number;
    }>({
      orderNo: undefined,
      visitSeq: -1,
      pageIndex: 0,
    });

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

    const defaultOrderPageIndex =
      highlightedPageIndices.length > 0 ? highlightedPageIndices[0] : 0;
    const activePageIndex =
      pageState.orderNo === selectedOrder?.orderNo &&
      pageState.visitSeq === currentVisitSeq &&
      highlightedPageIndices.includes(pageState.pageIndex)
        ? pageState.pageIndex
        : defaultOrderPageIndex;

    const handleActivePageChange = useCallback((pageIndex: number) => {
      const { orderNo: currentOrderNo, seq: visitSeq } = orderVisitRef.current;
      setPageState((prev) =>
        prev.orderNo === currentOrderNo &&
        prev.visitSeq === visitSeq &&
        prev.pageIndex === pageIndex
          ? prev
          : { orderNo: currentOrderNo, visitSeq, pageIndex },
      );
    }, []);

    const highlightedKey = highlightedPageIndices.join(',');
    const highlightedPageSet = useMemo<ReadonlySet<number>>(
      () =>
        highlightedPageIndices.length > 0
          ? new Set<number>(highlightedPageIndices)
          : EMPTY_NUMBER_SET,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [highlightedKey],
    );

    const activePatchedItems = useMemo(
      () => selectedOrder?.overlayHighlightItems ?? EMPTY_PATCHED_LIST,
      [selectedOrder?.overlayHighlightItems],
    );

    const hasDoc = Boolean(hasRepairedPdf || selectedOrder?.target?.pdfBytes);

    const repairedDocToken = useMemo(() => {
      if (!selectedOrder?.repairedPdfBytes) return '';
      return `CR-${selectedOrder.orderNo}-${selectedOrder.repairedPdfBytes.length}-${selectedOrder.selectedPdfSlotKey ?? ''}`;
    }, [selectedOrder?.orderNo, selectedOrder?.repairedPdfBytes, selectedOrder?.selectedPdfSlotKey]);

    const targetDocToken = useMemo(() => {
      if (!selectedOrder?.target) return '';
      return `CT-${selectedOrder.orderNo}-${selectedOrder.target.caseNo}`;
    }, [selectedOrder?.orderNo, selectedOrder?.target]);

    const activeDocToken = hasRepairedPdf ? repairedDocToken : targetDocToken;
    const scrollLayoutVersion = `${activeDocToken}|${zoom}|${problemDisplayPages.length}`;

    const {
      mainRef,
      thumbRef,
      jumpToPage,
      handleMainScroll,
      handleThumbScroll,
      registerPage,
    } = useBatchSyncScroll({
      orderNo: selectedOrder?.orderNo,
      hasDoc,
      hasRepaired: hasRepairedPdf,
      repairedPageIndices: highlightedPageIndices,
      activePageIndex,
      layoutVersion: scrollLayoutVersion,
      onActivePageChange: handleActivePageChange,
    });

    const handleWheelZoom = useCallback((deltaY: number) => {
      setZoom((z) => computeWheelZoomNext(z, deltaY, 60, 180));
    }, []);
    const handleResetZoom = useCallback(() => setZoom(100), []);
    const handleSelectPage = useCallback((idx: number) => jumpToPage(idx), [jumpToPage]);

    const handleSelectPatchedItem = useCallback(() => {
      if (selectedOrder) {
        onOpenCompareModal(selectedOrder);
      }
    }, [onOpenCompareModal, selectedOrder]);

    if (sideTab === 'history' && selectedHistoryRun) {
      return <CertBatchHistoryRunView run={selectedHistoryRun} />;
    }

    if (!selectedOrder) {
      return (
        <div className="batch-main">
          <Card
            className="v4-card"
            style={{ margin: '44px auto', maxWidth: 510, textAlign: 'center' }}
            styles={{
              body: {
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 11,
                padding: 28,
              },
            }}
          >
            <div className="tc-ico">
              <IdCard size={17} />
            </div>
            <div style={{ fontWeight: 800, fontSize: 15 }}>批量修复证件照工作台</div>
            <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.68 }}>
              选择包含 <Typography.Text code>&lt;订单号&gt;.jpg</Typography.Text> 的本地文件夹后自动提取订单队列；支持单月 / 跨月范围查询最新一笔单据与自定义并发数，通过四级漏斗纯像素算法识别单据签字页与{' '}
              <Typography.Text code>WO_PIC_INFO</Typography.Text>（含附加图片）中的身份证，右侧仅聚焦展示问题签字页，经双原件本地备份后安全覆盖 OBS。
            </Typography.Text>
            <Space size={8}>
              <Button
                type="primary"
                size="small"
                icon={<FolderOpen size={13} />}
                onClick={onPickFolder}
              >
                选择证件照文件夹 (.jpg)
              </Button>
              <Button size="small" icon={<RefreshCw size={13} />} onClick={onSwitchToHistory}>
                查看 SQLite 历史批次 ({certBatchRunCount})
              </Button>
            </Space>
          </Card>
        </div>
      );
    }

    const stMeta = certStatusMeta(selectedOrder.status);
    const optInfo = selectedOrder.optimizeInfo;
    const repairedSize = selectedOrder.repairedPdfBytes?.length ?? optInfo?.afterSize ?? 0;
    const onlineAuditMeta =
      selectedOrder.onlinePrimaryAuditStatus &&
      selectedOrder.onlinePrimaryAuditStatus !== 'NOT_IDCARD'
        ? auditStatusMeta(selectedOrder.onlinePrimaryAuditStatus)
        : null;
    const selectedPic =
      selectedOrder.picCandidates.find((p) => p.key === selectedOrder.selectedPicKey) ?? null;
    const fullDocPageCount = selectedOrder.target?.pageCount ?? problemDisplayPages.length;

    return (
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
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
            <Tag color={stMeta.color} style={{ margin: 0 }}>
              {stMeta.label}
            </Tag>
            {onlineAuditMeta && (
              <Tag color={onlineAuditMeta.color} style={{ margin: 0 }}>
                线上：{onlineAuditMeta.label}
              </Tag>
            )}
            {selectedOrder.localAudit?.isAbnormal && (
              <Tooltip title={`本地替换新图自检发现异常：${selectedOrder.localAudit.reason}`}>
                <Tag
                  color="warning"
                  icon={<AlertTriangle size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
                  style={{ margin: 0 }}
                >
                  新图疑似异常
                </Tag>
              </Tooltip>
            )}
            {selectedPic ? (
              <Tooltip
                title={`将同步覆盖 OBS ${selectedPic.sourceKind === 'extraPicture' ? '附加图片' : '图片信息'}：${selectedPic.bucketName}/${selectedPic.objectName} (ext8=${selectedPic.ext8})`}
              >
                <Tag color="cyan" className="mono" style={{ margin: 0 }}>
                  {selectedPic.sourceKind === 'extraPicture' ? '附加图' : 'picInfo'}:{' '}
                  {selectedPic.objectName}
                </Tag>
              </Tooltip>
            ) : selectedOrder.isPdfOnlyReplace ? (
              <Tooltip title="WO_PIC_INFO（含附加图片）未查到身份证记录，本单已自动采用单侧替换模式（仅覆盖单据 PDF）">
                <Tag color="purple" style={{ margin: 0, fontWeight: 700 }}>
                  单侧替换 · 仅改PDF（wopic无图）
                </Tag>
              </Tooltip>
            ) : null}
            {repairedSize > 0 && (
              <PdfOptimizeBadges optimizeInfo={optInfo} byteSize={repairedSize} prefix="PDF " />
            )}
          </Space>

          <Space size={6} wrap>
            {selectedOrder.target && (
              <Button
                size="small"
                loading={rebuilding}
                icon={<Images size={12} />}
                onClick={() => onOpenCompareModal(selectedOrder)}
              >
                三图对比与目标改选
              </Button>
            )}

            <PdfZoomControl zoom={zoom} min={60} max={180} onChange={setZoom} />

            {selectedOrder.target && (
              <Tooltip title={`在「工单核查」中查看完整 ${fullDocPageCount} 页单据 ${selectedOrder.target.caseNo}`}>
                <Button
                  size="small"
                  icon={<Search size={12} />}
                  onClick={() =>
                    onSendToWorkQuery('caseNo', selectedOrder.target!.caseNo, true)
                  }
                >
                  工单核查
                </Button>
              </Tooltip>
            )}
            {selectedOrder.repairedPdfBytes && (
              <Tooltip title="导出本单完整替换后 PDF 到本地">
                <Button
                  size="small"
                  icon={<Download size={12} />}
                  onClick={() => onExportSingleRepaired(selectedOrder)}
                />
              </Tooltip>
            )}
          </Space>
        </div>

        {hasRepairedPdf && selectedOrder.repairedPdfBytes && problemDisplayPages.length > 0 ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            <BatchComparePane
              title="问题签字页替换后（本地合成）"
              badgeColor="success"
              caseNo={selectedOrder.target?.caseNo ?? selectedOrder.orderNo}
              bytes={selectedOrder.repairedPdfBytes}
              pages={problemDisplayPages}
              documentTotalPages={fullDocPageCount}
              docToken={repairedDocToken}
              zoom={zoom}
              activePageIndex={activePageIndex}
              highlightedPages={highlightedPageSet}
              highlightLabel="已替"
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
            />
          </div>
        ) : selectedOrder.target?.pdfBytes && problemDisplayPages.length > 0 ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {(selectedOrder.status === 'ok' || selectedOrder.status === 'unresolved') && (
              <div style={{ padding: '6px 12px', background: 'var(--bg-panel)', borderBottom: '1px solid var(--line)' }}>
                <Alert
                  type={selectedOrder.status === 'ok' ? 'success' : 'warning'}
                  showIcon
                  title={selectedOrder.summary}
                  action={
                    <Button
                      size="small"
                      type="link"
                      onClick={() => onOpenCompareModal(selectedOrder)}
                    >
                      查看三图对比 / 手动指定
                    </Button>
                  }
                />
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
              <BatchComparePane
                title="线上原单据 · 签字页"
                badgeColor="blue"
                caseNo={selectedOrder.target.caseNo}
                bytes={selectedOrder.target.pdfBytes}
                pages={problemDisplayPages}
                documentTotalPages={fullDocPageCount}
                docToken={targetDocToken}
                zoom={zoom}
                activePageIndex={activePageIndex}
                highlightedPages={highlightedPageSet}
                highlightLabel="签字"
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
          </div>
        ) : selectedOrder.bytesOffloaded ? (
          <div
            className="batch-main"
            style={{ justifyContent: 'center', alignItems: 'center', gap: 12 }}
          >
            <Spin size="large" />
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>
              长队列已自动释放该正常跳过单的内存缓存，正在按需恢复签字页预览…
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {selectedOrder.summary}
            </Typography.Text>
          </div>
        ) : selectedOrder.status === 'running' || selectedOrder.status === 'pending' ? (
          <div
            className="batch-main"
            style={{ justifyContent: 'center', alignItems: 'center', gap: 12 }}
          >
            {selectedOrder.status === 'running' ? <Spin size="large" /> : null}
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>
              {selectedOrder.status === 'running'
                ? '正在识别该订单单据与身份证缺陷…'
                : '已加载本地 JPG 条目，点击左侧「开始识别与合成」启动'}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {selectedOrder.summary}
            </Typography.Text>
          </div>
        ) : (
          <div className="batch-main" style={{ justifyContent: 'center', alignItems: 'center' }}>
            <Alert
              type={selectedOrder.status === 'failed' ? 'error' : 'warning'}
              showIcon
              style={{ maxWidth: 540 }}
              title={selectedOrder.summary}
            />
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该订单暂无可预览的 PDF 文档" />
          </div>
        )}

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

CertBatchDetailPanel.displayName = 'CertBatchDetailPanel';
