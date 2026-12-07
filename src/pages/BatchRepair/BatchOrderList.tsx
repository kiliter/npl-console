import React, { useMemo } from 'react';
import { Button, Card, Empty, Input, Space, Table, Tabs, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ClipboardList,
  CloudUpload,
  History,
  Loader2,
  Play,
  Square,
} from 'lucide-react';
import type { BatchRunSummary } from '../../types/ipc';
import { statusMeta, type BatchOrderItem, type OrderStatus } from './batchHelpers';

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
  }) => {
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
        ...(counts.failed + counts.notFound > 0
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
