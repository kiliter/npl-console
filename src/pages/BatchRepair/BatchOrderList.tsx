import React, { useCallback, useMemo } from 'react';
import { Button, Card, Input, Space, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ClipboardPaste,
  CloudUpload,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  ListFilter,
  Loader2,
  Play,
  Search,
  Square,
  Table2,
} from 'lucide-react';
import { BatchConcurrencyControl } from '../../components/Batch/BatchConcurrencyControl';
import {
  BatchQueueSidebarCard,
  type BatchFilterTagItem,
} from '../../components/Batch/BatchQueueSidebarCard';
import { useContextMenu } from '../../components/ContextMenu';
import { copyTextToClipboard, modShortcut } from '../../lib/platform';
import type { TableQueryPreset } from '../../store/appStore';
import type { BatchRunSummary } from '../../types/ipc';
import {
  extractOrderNumbers,
  getPrimaryHistoryCaseNo,
  statusMeta,
  type BatchOrderItem,
  type OrderStatus,
} from './batchHelpers';

interface BatchOrderListProps {
  rawInput: string;
  parsedCount: number;
  concurrency: number;
  running: boolean;
  sideTab: 'queue' | 'history';
  orders: BatchOrderItem[];
  filteredOrders: BatchOrderItem[];
  counts: Record<OrderStatus, number>;
  statusFilter: 'all' | OrderStatus;
  selectedOrderNo: string | null;
  uploadableCount: number;
  batchRuns: BatchRunSummary[];
  selectedHistoryRunId: number | null;
  onChangeRawInput: (val: string) => void;
  onPasteOrders: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onNormalizeOrders: () => void;
  onConcurrencyChange: (val: number) => void;
  onStartAnalyze: () => void;
  onStopAnalyze: () => void;
  onOpenUploadModal: () => void;
  onChangeSideTab: (tab: 'queue' | 'history') => void;
  onChangeStatusFilter: (filter: 'all' | OrderStatus) => void;
  onSelectOrder: (orderNo: string) => void;
  onSelectHistoryRun: (run: BatchRunSummary) => void;
  onExportSingleRepaired: (order: BatchOrderItem) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  onSendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
  onSendToTableQuery: (preset: TableQueryPreset) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const BatchOrderList: React.FC<BatchOrderListProps> = React.memo(
  ({
    rawInput,
    parsedCount,
    concurrency,
    running,
    sideTab,
    orders,
    filteredOrders,
    counts,
    statusFilter,
    selectedOrderNo,
    uploadableCount,
    batchRuns,
    selectedHistoryRunId,
    onChangeRawInput,
    onPasteOrders,
    onNormalizeOrders,
    onConcurrencyChange,
    onStartAnalyze,
    onStopAnalyze,
    onOpenUploadModal,
    onChangeSideTab,
    onChangeStatusFilter,
    onSelectOrder,
    onSelectHistoryRun,
    onExportSingleRepaired,
    onSendToEditor,
    onSendToWorkQuery,
    onSendToTableQuery,
    showToast,
  }) => {
    const { showContextMenu } = useContextMenu();

    const copyText = useCallback(
      (text: string, label: string) => {
        if (!text) return;
        void copyTextToClipboard(text)
          .then(() => showToast(`已复制${label}`))
          .catch(() => showToast(`复制${label}失败`, true));
      },
      [showToast],
    );

    const queueColumns: ColumnsType<BatchOrderItem> = useMemo(
      () => [
        {
          title: '订单号 / 目标单',
          dataIndex: 'orderNo',
          key: 'orderNo',
          ellipsis: { showTitle: false },
          render: (val: string, record) => (
            <Tooltip title={record.summary || val}>
              <div style={{ minWidth: 0 }}>
                <div
                  className="mono"
                  style={{
                    fontWeight: 700,
                    fontSize: 11.5,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {val}
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: 10,
                    color: 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {record.target ? record.target.caseNo : '—'}
                </div>
              </div>
            </Tooltip>
          ),
        },
        {
          title: '诊断摘要',
          key: 'detail',
          width: 82,
          ellipsis: true,
          render: (_, record) => {
            const patchedCnt = record.items.filter((i) => i.fixable && i.checked).length;
            return (
              <span
                className="mono"
                style={{
                  fontSize: 10.5,
                  color: patchedCnt > 0 ? 'var(--accent)' : 'var(--muted)',
                  fontWeight: patchedCnt > 0 ? 700 : 500,
                }}
              >
                {patchedCnt > 0 ? `补 ${patchedCnt} 图` : record.stageText}
              </span>
            );
          },
        },
        {
          title: '状态',
          dataIndex: 'status',
          key: 'status',
          width: 78,
          align: 'right',
          render: (st: OrderStatus) => {
            const meta = statusMeta(st);
            return (
              <Tag
                color={meta.color}
                style={{ marginInlineEnd: 0, fontSize: 10.5, paddingInline: 5 }}
                icon={
                  st === 'running' ? (
                    <Loader2 size={10} className="animate-spin" style={{ marginRight: 2 }} />
                  ) : undefined
                }
              >
                {meta.label}
              </Tag>
            );
          },
        },
      ],
      [],
    );

    const historyRunColumns: ColumnsType<BatchRunSummary> = useMemo(
      () => [
        {
          title: '批次 / 时间',
          key: 'run',
          render: (_, run) => (
            <div>
              <Space size={4}>
                <span style={{ fontWeight: 700, fontSize: 11.5 }}>#{run.id}</span>
                <Tag style={{ margin: 0, fontSize: 10 }}>{run.envName || '默认环境'}</Tag>
              </Space>
              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                {run.createdAt.replace('T', ' ').slice(0, 19)}
              </div>
            </div>
          ),
        },
        {
          title: '进度',
          key: 'stats',
          width: 92,
          align: 'right',
          render: (_, run) => (
            <Space orientation="vertical" size={2} style={{ alignItems: 'flex-end' }}>
              <Tag color="success" className="mono" style={{ margin: 0, fontSize: 10.5 }}>
                传 {run.uploadedCount}/{run.repairedCount}
              </Tag>
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                共 {run.totalOrders} 笔
              </span>
            </Space>
          ),
        },
      ],
      [],
    );

    const filterTags = useMemo<Array<BatchFilterTagItem<'all' | OrderStatus>>>(
      () => [
        { key: 'all', label: '全部', count: orders.length },
        { key: 'repaired', label: '可上传', count: counts.repaired, color: 'error' },
        { key: 'ok', label: '无需修补', count: counts.ok, color: 'success' },
        { key: 'unresolved', label: '无法补齐', count: counts.unresolved, color: 'warning' },
        ...(counts.uploaded > 0
          ? [{ key: 'uploaded' as const, label: '已上传', count: counts.uploaded, color: 'green' }]
          : []),
        ...(counts.notFound > 0
          ? [{ key: 'notFound' as const, label: '未查到', count: counts.notFound, color: 'orange' }]
          : []),
        ...(counts.failed > 0
          ? [{ key: 'failed' as const, label: '失败', count: counts.failed, color: 'red' }]
          : []),
      ],
      [orders.length, counts],
    );

    const handleSelectOrderRow = useCallback(
      (record: BatchOrderItem) => {
        onSelectOrder(record.orderNo);
      },
      [onSelectOrder],
    );

    const handleOrderContextMenu = useCallback(
      (record: BatchOrderItem, e: React.MouseEvent<HTMLElement>) => {
        onSelectOrder(record.orderNo);
        const targetCaseNo = record.target?.caseNo ?? '';
        const historyCaseNo = getPrimaryHistoryCaseNo(record);
        showContextMenu(e, [
          { type: 'header', label: `订单 ${record.orderNo} · ${statusMeta(record.status).label}` },
          {
            key: 'view',
            label: record.repairedBytes ? '查看修复后预览' : '查看单据预览',
            icon: <Eye size={13} />,
            onClick: () => onSelectOrder(record.orderNo),
          },
          targetCaseNo && historyCaseNo
            ? {
                key: 'to-editor',
                label: '送入「单据修复」精细微调',
                icon: <ExternalLink size={13} />,
                onClick: () => onSendToEditor(historyCaseNo, targetCaseNo),
              }
            : null,
          record.repairedBytes
            ? {
                key: 'export-pdf',
                label: '导出本单本地修复 PDF…',
                icon: <Download size={13} />,
                onClick: () => onExportSingleRepaired(record),
              }
            : null,
          { type: 'divider' },
          {
            key: 'copy-order',
            label: `复制订单号 (${record.orderNo})`,
            icon: <Copy size={13} />,
            onClick: () => copyText(record.orderNo, '订单号'),
          },
          targetCaseNo
            ? {
                key: 'copy-target',
                label: `复制目标单据号 (${targetCaseNo})`,
                icon: <Copy size={13} />,
                onClick: () => copyText(targetCaseNo, '目标单据号'),
              }
            : null,
          historyCaseNo
            ? {
                key: 'copy-history',
                label: `复制历史源单据号 (${historyCaseNo})`,
                icon: <Copy size={13} />,
                onClick: () => copyText(historyCaseNo, '历史源单据号'),
              }
            : null,
          { type: 'divider' },
          targetCaseNo
            ? {
                key: 'go-work',
                label: '在「工单核查」中查看目标单',
                icon: <Search size={13} />,
                onClick: () => onSendToWorkQuery('caseNo', targetCaseNo, true),
              }
            : {
                key: 'go-work-order',
                label: '在「工单核查」按受理流水查',
                icon: <Search size={13} />,
                onClick: () => onSendToWorkQuery('sysAccept', record.orderNo, true),
              },
          {
            key: 'go-tables',
            label: '在「五表数据查」中检索工单',
            icon: <Table2 size={13} />,
            onClick: () =>
              onSendToTableQuery({
                table: 'woinfo',
                caseNo: targetCaseNo || undefined,
                acceptance: targetCaseNo ? undefined : record.orderNo,
                autoRun: true,
              }),
          },
        ]);
      },
      [
        copyText,
        onExportSingleRepaired,
        onSelectOrder,
        onSendToEditor,
        onSendToTableQuery,
        onSendToWorkQuery,
        showContextMenu,
      ],
    );

    const handleHistoryContextMenu = useCallback(
      (record: BatchRunSummary, e: React.MouseEvent<HTMLElement>) => {
        onSelectHistoryRun(record);
        showContextMenu(e, [
          {
            type: 'header',
            label: `历史批次 #${record.id} · ${record.envName || '默认环境'}`,
          },
          {
            key: 'view-run',
            label: '查看批次执行明细',
            icon: <Eye size={13} />,
            onClick: () => onSelectHistoryRun(record),
          },
          {
            key: 'copy-summary',
            label: '复制批次摘要',
            icon: <Copy size={13} />,
            onClick: () =>
              copyText(
                `批次 #${record.id} | 环境: ${record.envName || '默认'} | 时间: ${record.createdAt} | 总计 ${record.totalOrders} 笔 / 可修 ${record.repairedCount} 笔 / 已传 ${record.uploadedCount} 笔`,
                '批次摘要',
              ),
          },
        ]);
      },
      [copyText, onSelectHistoryRun, showContextMenu],
    );

    return (
      <aside className="batch-side" style={{ padding: 10, gap: 10, overflow: 'hidden' }}>
        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 800, fontSize: 12 }}>批量订单号输入（粘贴自动拆行）</span>}
          extra={
            <Tag color="blue" className="mono" style={{ margin: 0 }}>
              识别 {parsedCount} 笔
            </Tag>
          }
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 7, padding: 10 } }}
        >
          <Input.TextArea
            rows={3}
            className="mono"
            style={{ fontSize: 12 }}
            value={rawInput}
            onChange={(e) => onChangeRawInput(e.target.value)}
            onPaste={onPasteOrders}
            onContextMenu={(e) => {
              showContextMenu(e, [
                { type: 'header', label: `批量订单输入框（已识别 ${parsedCount} 笔）` },
                {
                  key: 'paste-extract',
                  label: '从剪贴板粘贴并自动去重拆行',
                  icon: <ClipboardPaste size={13} />,
                  disabled: running,
                  onClick: () => {
                    if (!navigator.clipboard?.readText) {
                      showToast(
                        `当前环境不支持直接读取剪贴板，请使用 ${modShortcut('V')} 粘贴`,
                        true,
                      );
                      return;
                    }
                    void navigator.clipboard
                      .readText()
                      .then((clip) => {
                        if (!clip) return;
                        const extracted = extractOrderNumbers(clip);
                        if (extracted.length > 0) {
                          const merged = Array.from(
                            new Set([...extractOrderNumbers(rawInput), ...extracted]),
                          );
                          onChangeRawInput(merged.join('\n'));
                          showToast(`已从剪贴板提取并去重拆行：共 ${merged.length} 笔订单`);
                        } else {
                          onChangeRawInput(rawInput ? `${rawInput}\n${clip}` : clip);
                        }
                      })
                      .catch(() =>
                        showToast(`读取剪贴板失败，请使用 ${modShortcut('V')} 粘贴`, true),
                      );
                  },
                },
                {
                  key: 'normalize',
                  label: '规范化提取并去重拆行',
                  icon: <ListFilter size={13} />,
                  disabled: running || parsedCount === 0,
                  onClick: onNormalizeOrders,
                },
                {
                  key: 'copy-all',
                  label: '复制全部已识别订单号',
                  icon: <Copy size={13} />,
                  disabled: parsedCount === 0,
                  onClick: () => copyText(extractOrderNumbers(rawInput).join('\n'), '全部订单号'),
                },
                { type: 'divider' },
                {
                  key: 'clear-input',
                  label: '清空输入框',
                  icon: <Eraser size={13} />,
                  danger: true,
                  disabled: running || !rawInput,
                  onClick: () => onChangeRawInput(''),
                },
              ]);
            }}
            placeholder="粘贴任意包含订单号/受理流水的文本（如 2 开头的 18 位数字），粘贴后自动提取并去重拆行…"
            disabled={running}
          />

          <BatchConcurrencyControl
            value={concurrency}
            disabled={running}
            label="分析并发"
            onChange={onConcurrencyChange}
          />

          <Space size={6} style={{ width: '100%' }}>
            <Button size="small" disabled={running || parsedCount === 0} onClick={onNormalizeOrders}>
              拆行
            </Button>
            {running ? (
              <Button
                size="small"
                type="primary"
                danger
                style={{ flex: 1 }}
                icon={<Square size={12} />}
                onClick={onStopAnalyze}
              >
                停止诊断 ({concurrency}路)
              </Button>
            ) : (
              <Button
                size="small"
                type="primary"
                style={{ flex: 1 }}
                disabled={parsedCount === 0}
                icon={<Play size={12} />}
                onClick={onStartAnalyze}
              >
                近六月只读分析
              </Button>
            )}
          </Space>
          <Button
            size="small"
            type="primary"
            danger
            block
            disabled={running || uploadableCount === 0}
            icon={<CloudUpload size={13} />}
            onClick={onOpenUploadModal}
          >
            安全覆盖上传修复件 ({uploadableCount})
          </Button>
        </Card>

        <BatchQueueSidebarCard<BatchOrderItem, BatchRunSummary, 'all' | OrderStatus>
          sideTab={sideTab}
          onChangeSideTab={onChangeSideTab}
          totalOrderCount={orders.length}
          filteredOrders={filteredOrders}
          orderRowKey="orderNo"
          selectedOrderKey={selectedOrderNo}
          queueColumns={queueColumns}
          queueEmptyText={
            orders.length === 0
              ? '粘贴订单号后点击「近六月只读分析」'
              : '当前状态筛选下无匹配订单'
          }
          filterTags={filterTags}
          activeFilter={statusFilter}
          onChangeFilter={onChangeStatusFilter}
          onSelectOrder={handleSelectOrderRow}
          onOrderContextMenu={handleOrderContextMenu}
          historyRuns={batchRuns}
          selectedHistoryRunId={selectedHistoryRunId}
          historyColumns={historyRunColumns}
          historyEmptyText="暂无批量修复历史记录"
          onSelectHistoryRun={onSelectHistoryRun}
          onHistoryContextMenu={handleHistoryContextMenu}
        />
      </aside>
    );
  },
);

BatchOrderList.displayName = 'BatchOrderList';
