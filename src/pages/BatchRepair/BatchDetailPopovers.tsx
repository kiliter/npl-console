import React, { useMemo } from 'react';
import { Alert, Card, Checkbox, Descriptions, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { FileSearch, History, Wrench } from 'lucide-react';
import type { BatchRunItemRecord, BatchRunSummary } from '../../types/ipc';
import { formatByteSize } from '../../lib/ipc';
import type { AnalyzedPdf, BatchOrderItem } from './batchHelpers';

const PdfDocMiniDescriptions: React.FC<{ doc: AnalyzedPdf; caseLabel: string }> = ({ doc, caseLabel }) => (
  <Descriptions
    bordered
    size="small"
    column={1}
    styles={{ label: { width: 82, padding: '5px 8px', fontSize: 11.5 }, content: { padding: '5px 8px', fontSize: 11.5 } }}
    items={[
      { key: 'caseNo', label: caseLabel, children: <Typography.Text strong className="mono" copyable>{doc.caseNo}</Typography.Text> },
      { key: 'opTime', label: '受理时间', children: <span className="mono">{doc.opTime || '—'}</span> },
      { key: 'obs', label: 'OBS 定位', children: <Typography.Text code className="mono" style={{ fontSize: 11 }}>{doc.bucketName} / {doc.objectName}</Typography.Text> },
      { key: 'pages', label: '页数 / 体积', children: <span className="mono">{doc.pageCount} 页 · {formatByteSize(doc.bytes.length)}</span> },
      {
        key: 'counts',
        label: '签字 / 图片',
        children: (
          <Space size={5}>
            <Tag color="blue" className="mono" style={{ margin: 0 }}>签字 {doc.signCount}</Tag>
            <Tag className="mono" style={{ margin: 0 }}>图片 {doc.picCount}</Tag>
            <Tag className="mono" style={{ margin: 0 }}>ext8={doc.ext8}</Tag>
          </Space>
        ),
      },
    ]}
  />
);

export const BatchDocInfoPopoverContent: React.FC<{ order: BatchOrderItem }> = React.memo(({ order }) => (
  <div style={{ width: 680, maxWidth: '72vw', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <Space size={5}>
          <FileSearch size={13} style={{ color: 'var(--accent)' }} />
          <span style={{ fontWeight: 700, fontSize: 12 }}>历史来源老单据</span>
        </Space>
        <Tag className="mono" style={{ margin: 0 }}>共 {order.history.length} 份</Tag>
      </div>
      {order.history[0] ? (
        <PdfDocMiniDescriptions doc={order.history[0]} caseLabel="源单据号" />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="近三月无更早历史源单" style={{ margin: '18px 0' }} />
      )}
    </div>

    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <Space size={5}>
          <Wrench size={13} style={{ color: 'var(--accent)' }} />
          <span style={{ fontWeight: 700, fontSize: 12 }}>最新目标单据</span>
        </Space>
        {order.repairedBytes && (
          <Tag color="success" className="mono" style={{ margin: 0 }}>
            修复件 {formatByteSize(order.repairedBytes.length)}
          </Tag>
        )}
      </div>
      {order.target ? (
        <PdfDocMiniDescriptions doc={order.target} caseLabel="目标单据号" />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未查到目标单据" style={{ margin: '18px 0' }} />
      )}
    </div>
  </div>
));
BatchDocInfoPopoverContent.displayName = 'BatchDocInfoPopoverContent';

export const BatchRepairItemsPopoverContent: React.FC<{
  order: BatchOrderItem;
  rebuilding: boolean;
  onToggleRepairItem: (order: BatchOrderItem, itemId: string) => void;
}> = React.memo(({ order, rebuilding, onToggleRepairItem }) => (
  <div style={{ width: 430, maxWidth: '65vw', display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
      {rebuilding ? '正在重新合成修复 PDF…' : '勾选或取消勾选补齐项，将即时重新合成右侧修复件'}
    </div>
    {order.items.length === 0 ? (
      <Alert
        type={order.status === 'ok' ? 'success' : 'info'}
        showIcon
        title={order.status === 'ok' ? '目标单据签字与影像完整，无需补齐' : order.summary}
      />
    ) : (
      order.items.map((it) => (
        <div
          key={it.id}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 9px',
            borderRadius: 7,
            background: 'var(--bg-subtle)',
            border: '1px solid var(--line)',
          }}
        >
          <Checkbox
            checked={it.checked}
            disabled={!it.fixable || rebuilding || order.status === 'uploaded'}
            onChange={() => onToggleRepairItem(order, it.id)}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--ink)' }}>{it.label}</div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>{it.description}</div>
            </div>
          </Checkbox>
          <Tag color={it.fixable ? (it.checked ? 'success' : 'default') : 'warning'} style={{ margin: 0 }}>
            {it.fixable ? (it.checked ? '已勾选' : '未勾选') : '不可自动补'}
          </Tag>
        </div>
      ))
    )}
  </div>
));
BatchRepairItemsPopoverContent.displayName = 'BatchRepairItemsPopoverContent';

export const BatchHistoryRunView: React.FC<{ run: BatchRunSummary }> = React.memo(({ run }) => {
  const columns: ColumnsType<BatchRunItemRecord> = useMemo(
    () => [
      {
        title: '订单号',
        dataIndex: 'orderNo',
        key: 'orderNo',
        width: 170,
        render: (v: string) => <Typography.Text strong className="mono" copyable>{v}</Typography.Text>,
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 96,
        render: (st: string) => (
          <Tag color={st === 'uploaded' || st === 'ok' ? 'success' : st === 'failed' ? 'error' : 'warning'}>
            {st}
          </Tag>
        ),
      },
      { title: '历史老单', dataIndex: 'oldCaseNo', key: 'oldCaseNo', width: 165, render: (v: string) => <span className="mono">{v || '—'}</span> },
      { title: '目标新单', dataIndex: 'newCaseNo', key: 'newCaseNo', width: 165, render: (v: string) => <span className="mono">{v || '—'}</span> },
      { title: '说明', dataIndex: 'summary', key: 'summary', ellipsis: { showTitle: false }, render: (v: string) => <Tooltip title={v}>{v}</Tooltip> },
    ],
    [],
  );

  return (
    <div className="batch-main">
      <div className="v4-hero">
        <div>
          <div style={{ fontSize: 15, fontWeight: 800 }}>历史批量修复批次 #{run.id}</div>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
            执行时间：{run.createdAt.replace('T', ' ').slice(0, 19)} · 环境：{run.envName}
          </div>
        </div>
        <Space size={6} wrap>
          <Tag className="mono">总计 {run.totalOrders} 笔</Tag>
          <Tag color="warning" className="mono">修补 {run.repairedCount} 笔</Tag>
          <Tag color="success" className="mono">已上传 {run.uploadedCount} 笔</Tag>
        </Space>
      </div>
      <Card
        size="small"
        className="v4-card"
        title={
          <Space size={7}>
            <History size={14} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 800 }}>批次处理明细（SQLite 持久化）</span>
          </Space>
        }
      >
        <Table<BatchRunItemRecord>
          rowKey={(r, idx) => `${r.orderNo}-${idx}`}
          size="small"
          columns={columns}
          dataSource={run.items}
          pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 条` }}
          scroll={{ x: 740 }}
        />
      </Card>
    </div>
  );
});
BatchHistoryRunView.displayName = 'BatchHistoryRunView';
