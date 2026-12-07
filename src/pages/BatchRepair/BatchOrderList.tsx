import React, { useMemo } from 'react';
import { Button, Card, Empty, Input, Space, Table, Tabs, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ClipboardList,
  ClipboardPaste,
  CloudUpload,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  History,
  ListFilter,
  Loader2,
  Play,
  Search,
  Square,
  Table2,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { copyTextToClipboard, modShortcut } from '../../lib/platform';
import type { TableQueryPreset } from '../../store/appStore';
import type { BatchRunSummary } from '../../types/ipc';
import { extractOrderNumbers, statusMeta, type BatchOrderItem, type OrderStatus } from './batchHelpers';

interface BatchOrderListProps {
  rawInput: string;
  parsedCount: number;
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
  onStartAnalyze: () => void;
  onStopAnalyze: () => void;
  onOpenUploadModal: () => void;
  onChangeSideTab: (tab: 'queue' | 'history') => void;
  onChangeStatusFilter: (filter: 'all' | OrderStatus) => void;
  onSelectOrder: (orderNo: string) => void;
  onSelectHistoryRun: (run: BatchRunSummary) => void;
  onExportSingleRepaired: (order: BatchOrderItem) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  onSendToWorkQuery: (field: 'caseNo' | 'phoneNo' | 'sysAccept', value: string, autoRun?: boolean) => void;
  onSendToTableQuery: (preset: TableQueryPreset) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const BatchOrderList: React.FC<BatchOrderListProps> = React.memo(
  ({
    rawInput,
    parsedCount,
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

    const copyText = (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败`, true));
    };
    const queueColumns: ColumnsType<BatchOrderItem> = useMemo(
      () => [
        {
          title: '订单号',
          dataIndex: 'orderNo',
          key: 'orderNo',
          ellipsis: true,
          render: (val: string, record) => (
            <div>
              <div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                {val}
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 10.5,
                  color: 'var(--muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {record.target ? `目标单：${record.target.caseNo}` : record.stageText}
              </div>
            </div>
          ),
        },
        {
          title: '状态',
          dataIndex: 'status',
          key: 'status',
          width: 90,
          align: 'right',
          render: (st: OrderStatus) => {
            const meta = statusMeta(st);
            return (
              <Tag
                color={meta.color}
                style={{ marginInlineEnd: 0 }}
                icon={
                  st === 'running' ? (
                    <Loader2 size={10} className="animate-spin" style={{ marginRight: 3 }} />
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
              <Space size={5}>
                <span style={{ fontWeight: 700, fontSize: 12 }}>批次 #{run.id}</span>
                <Tag style={{ margin: 0, fontSize: 10.5 }}>{run.envName || '默认环境'}</Tag>
              </Space>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                {run.createdAt.replace('T', ' ').slice(0, 19)}
              </div>
            </div>
          ),
        },
        {
          title: '进度',
          key: 'stats',
          width: 98,
          align: 'right',
          render: (_, run) => (
            <Space orientation="vertical" size={2} style={{ alignItems: 'flex-end' }}>
              <Tag color="success" className="mono" style={{ margin: 0 }}>
                传 {run.uploadedCount}/{run.repairedCount}
              </Tag>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                共 {run.totalOrders} 笔
              </span>
            </Space>
          ),
        },
      ],
      [],
    );

    const filterTags = useMemo<
      Array<{ key: 'all' | OrderStatus; label: string; count: number; color?: string }>
    >(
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
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10 } }}
        >
          <Input.TextArea
            rows={4}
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
                      showToast(`当前环境不支持直接读取剪贴板，请使用 ${modShortcut('V')} 粘贴`, true);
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
                      .catch(() => showToast(`读取剪贴板失败，请使用 ${modShortcut('V')} 粘贴`, true));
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
          <Space size={6} style={{ width: '100%' }}>
            <Button size="small" disabled={running || parsedCount === 0} onClick={onNormalizeOrders}>
              自动拆行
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
                停止诊断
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
                近三月只读分析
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

        <Card
          size="small"
          className="v4-card"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
          styles={{
            body: {
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              padding: '6px 10px 10px',
              overflow: 'hidden',
            },
          }}
        >
          <Tabs
            size="small"
            activeKey={sideTab}
            onChange={(key) => onChangeSideTab(key as 'queue' | 'history')}
            items={[
              {
                key: 'queue',
                label: (
                  <Space size={4}>
                    <ClipboardList size={13} />
                    <span>当前队列 ({orders.length})</span>
                  </Space>
                ),
              },
              {
                key: 'history',
                label: (
                  <Space size={4}>
                    <History size={13} />
                    <span>SQLite 历史 ({batchRuns.length})</span>
                  </Space>
                ),
              },
            ]}
          />

          {sideTab === 'queue' ? (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
              {orders.length > 0 && (
                <Space size={[4, 5]} wrap>
                  {filterTags.map((ft) => {
                    const active = statusFilter === ft.key;
                    return (
                      <Tag
                        key={ft.key}
                        color={active ? ft.color || 'blue' : undefined}
                        style={{
                          cursor: 'pointer',
                          margin: 0,
                          fontWeight: active ? 700 : 500,
                          borderColor: active ? undefined : 'var(--line-strong)',
                        }}
                        onClick={() => onChangeStatusFilter(ft.key)}
                      >
                        {ft.label} {ft.count}
                      </Tag>
                    );
                  })}
                </Space>
              )}

              <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <Table<BatchOrderItem>
                  rowKey="orderNo"
                  size="small"
                  columns={queueColumns}
                  dataSource={filteredOrders}
                  pagination={{ pageSize: 15, simple: true, hideOnSinglePage: true }}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={
                          orders.length === 0
                            ? '粘贴订单号后点击「近三月只读分析」'
                            : '当前状态筛选下无匹配订单'
                        }
                      />
                    ),
                  }}
                  rowClassName={(record) =>
                    selectedOrderNo === record.orderNo ? 'ant-table-row-selected' : ''
                  }
                  onRow={(record) => ({
                    onClick: () => onSelectOrder(record.orderNo),
                    onContextMenu: (e) => {
                      onSelectOrder(record.orderNo);
                      const targetCaseNo = record.target?.caseNo ?? '';
                      const historyCaseNo = record.history[0]?.caseNo ?? '';
                      showContextMenu(e, [
                        { type: 'header', label: `订单 ${record.orderNo} · ${statusMeta(record.status).label}` },
                        {
                          key: 'view',
                          label: '查看双栏修复对照',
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
                          label: '在「五表数据查」中检索',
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
                    style: { cursor: 'pointer' },
                  })}
                />
              </div>
            </div>
          ) : (
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
              <Table<BatchRunSummary>
                rowKey="id"
                size="small"
                columns={historyRunColumns}
                dataSource={batchRuns}
                pagination={{ pageSize: 12, simple: true, hideOnSinglePage: true }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="暂无 SQLite 历史批量上传记录"
                    />
                  ),
                }}
                rowClassName={(record) =>
                  selectedHistoryRunId === record.id ? 'ant-table-row-selected' : ''
                }
                onRow={(record) => ({
                  onClick: () => onSelectHistoryRun(record),
                  onContextMenu: (e) => {
                    onSelectHistoryRun(record);
                    showContextMenu(e, [
                      { type: 'header', label: `历史批次 #${record.id} · ${record.envName || '默认环境'}` },
                      {
                        key: 'view-run',
                        label: '查看批次上传明细',
                        icon: <Eye size={13} />,
                        onClick: () => onSelectHistoryRun(record),
                      },
                      {
                        key: 'copy-summary',
                        label: '复制批次摘要信息',
                        icon: <Copy size={13} />,
                        onClick: () =>
                          copyText(
                            `批次 #${record.id} | 环境: ${record.envName || '默认'} | 时间: ${record.createdAt} | 总计 ${record.totalOrders} 笔 / 可修 ${record.repairedCount} 笔 / 已传 ${record.uploadedCount} 笔`,
                            '批次摘要',
                          ),
                      },
                    ]);
                  },
                  style: { cursor: 'pointer' },
                })}
              />
            </div>
          )}
        </Card>
      </aside>
    );
  },
);

BatchOrderList.displayName = 'BatchOrderList';
