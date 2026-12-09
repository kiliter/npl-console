import React, { useMemo } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  Crosshair,
  Eye,
  FileArchive,
  FileSearch,
  History,
  Sparkles,
} from 'lucide-react';
import { AppDataTable } from '../../components/Table/AppDataTable';
import type { BatchRunItemRecord, BatchRunSummary } from '../../types/ipc';
import { formatByteSize, PDF_UPLOAD_FILE_LIMIT, PDF_UPLOAD_LIMIT_BYTES } from '../../lib/ipc';
import { PDF_PAGE_KIND_META } from '../../lib/pdfEngine';
import {
  SIGN_PAGE_SLOT_NAMES,
  type AnalyzedPdf,
  type BatchOrderItem,
  type RepairItemCandidate,
  type SkippedHistoryDoc,
} from './batchHelpers';

export interface BatchDocInfoPopoverContentProps {
  order: BatchOrderItem;
  onViewDocDetail: (doc: AnalyzedPdf, isTarget: boolean, contributedCount: number) => void;
  onViewSkippedDetail?: (skipped: SkippedHistoryDoc) => void;
}

export const BatchDocInfoPopoverContent: React.FC<BatchDocInfoPopoverContentProps> = React.memo(
  ({ order, onViewDocDetail, onViewSkippedDetail }) => {
    const opt = order.optimizeInfo;
    const repairedSize = order.repairedBytes?.length ?? opt?.afterSize ?? 0;
    const exceedsLimit = opt ? !opt.fits : repairedSize > PDF_UPLOAD_FILE_LIMIT;

    const contributedMap = useMemo(() => {
      const map = new Map<string, number>();
      for (const it of order.items) {
        if (!it.fixable || !it.sourceCaseNo) continue;
        map.set(it.sourceCaseNo, (map.get(it.sourceCaseNo) ?? 0) + 1);
      }
      return map;
    }, [order.items]);

    const allDocs = useMemo<Array<{ doc: AnalyzedPdf; isTarget: boolean }>>(() => {
      const list: Array<{ doc: AnalyzedPdf; isTarget: boolean }> = [];
      if (order.target) list.push({ doc: order.target, isTarget: true });
      for (const h of order.history) {
        list.push({ doc: h, isTarget: false });
      }
      return list;
    }, [order.target, order.history]);

    const skippedList = order.skippedHistory ?? [];
    const totalFound = allDocs.length + skippedList.length;

    return (
      <div style={{ width: 720, maxWidth: '76vw', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <Space size={6}>
            <FileSearch size={13} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 700, fontSize: 12 }}>
              近六月全部版本单据（按 caseNo 降序 · 共 {totalFound} 份）
            </span>
            {order.queriedRange && (
              <Tag className="mono" style={{ margin: 0, fontSize: 10.5 }}>
                {order.queriedRange.startMonth} ~ {order.queriedRange.endMonth}
              </Tag>
            )}
          </Space>
          {repairedSize > 0 && (
            <Space size={4}>
              <Tag color={exceedsLimit ? 'warning' : 'success'} className="mono" style={{ margin: 0 }}>
                修复件 {formatByteSize(repairedSize)}
              </Tag>
              {exceedsLimit && (
                <Tag color="error" className="mono" style={{ margin: 0 }}>
                  超 2 MiB
                </Tag>
              )}
            </Space>
          )}
        </div>

        {allDocs.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="近六月未查到有效单据" style={{ margin: '14px 0' }} />
        ) : (
          <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {allDocs.map(({ doc, isTarget }) => {
              const contributed = isTarget ? order.items.length : (contributedMap.get(doc.caseNo) ?? 0);
              return (
                <div
                  key={doc.caseNo}
                  onClick={() => onViewDocDetail(doc, isTarget, contributed)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 8,
                    cursor: 'pointer',
                    background: isTarget ? 'rgba(37, 99, 235, 0.06)' : 'var(--bg-subtle)',
                    border: `1px solid ${isTarget ? 'var(--accent-border)' : 'var(--line)'}`,
                    transition: 'border-color 0.15s',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Tag color={isTarget ? 'blue' : 'purple'} style={{ margin: 0, fontWeight: 700, fontSize: 10.5 }}>
                        {isTarget ? '最新目标单' : '历史源单'}
                      </Tag>
                      <span className="mono" style={{ fontWeight: 700, fontSize: 12, color: 'var(--ink)' }}>
                        {doc.caseNo}
                      </span>
                      {!isTarget && contributed > 0 && (
                        <Tag
                          color="gold"
                          icon={<Sparkles size={10} style={{ verticalAlign: '-1px', marginRight: 2 }} />}
                          style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}
                        >
                          贡献 {contributed} 图
                        </Tag>
                      )}
                      {isTarget && contributed > 0 && (
                        <Tag color="success" style={{ margin: 0, fontSize: 10.5 }}>
                          已补入 {contributed} 图
                        </Tag>
                      )}
                    </div>
                    <div
                      className="mono"
                      style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3, display: 'flex', gap: 10, flexWrap: 'wrap' }}
                    >
                      <span>时间：{doc.opTime || '—'}</span>
                      <span>
                        {doc.pageCount} 页 · {formatByteSize(doc.fileSize)}
                      </span>
                      <span>
                        签字 {doc.signCount} / 图片 {doc.picCount}
                      </span>
                      <span>
                        {doc.bucketName}/{doc.objectName}
                      </span>
                    </div>
                  </div>
                  <Space size={4} style={{ flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="small"
                      type="text"
                      icon={<Eye size={12} />}
                      style={{ fontSize: 11, height: 24, paddingInline: 6 }}
                      onClick={() => onViewDocDetail(doc, isTarget, contributed)}
                    >
                      详情
                    </Button>
                  </Space>
                </div>
              );
            })}

            {skippedList.map((sk) => (
              <div
                key={`skip-${sk.caseNo}`}
                onClick={() => onViewSkippedDetail?.(sk)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 10px',
                  borderRadius: 8,
                  cursor: onViewSkippedDetail ? 'pointer' : 'default',
                  background: 'rgba(245, 158, 11, 0.06)',
                  border: '1px dashed var(--warn)',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Space size={6} wrap>
                    <Tag color="warning" style={{ margin: 0, fontSize: 10.5 }}>跳过（下载/解析失败）</Tag>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>{sk.caseNo}</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{sk.opTime || '—'}</span>
                  </Space>
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    原因：{sk.reason}
                  </div>
                </div>
                {onViewSkippedDetail && (
                  <Button
                    size="small"
                    type="text"
                    icon={<Eye size={12} />}
                    style={{ fontSize: 11, height: 24 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onViewSkippedDetail(sk);
                    }}
                  >
                    详情
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        {opt && (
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
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <Space size={6}>
                <FileArchive size={13} style={{ color: 'var(--accent)' }} />
                <span style={{ fontWeight: 700, fontSize: 12 }}>修复件内置压缩详情</span>
              </Space>
              <Space size={5}>
                <Tag
                  color={opt.optimized ? (opt.lossy ? 'orange' : 'blue') : 'default'}
                  style={{ margin: 0 }}
                >
                  {opt.optimized ? (opt.lossy ? `L${opt.level} 有损` : '无损') : '未压缩'}
                </Tag>
                <Tag color={opt.fits ? 'success' : 'warning'} className="mono" style={{ margin: 0 }}>
                  {opt.fits ? '≤ 2 MiB 达标' : '超 2 MiB 限制'}
                </Tag>
              </Space>
            </div>
            <div className="mono" style={{ fontSize: 11.5, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <span>
                体积：{formatByteSize(opt.beforeSize)} → <strong>{formatByteSize(opt.afterSize)}</strong>
                {opt.optimized && opt.afterSize < opt.beforeSize
                  ? `（压缩 -${Math.round(((opt.beforeSize - opt.afterSize) / Math.max(1, opt.beforeSize)) * 100)}%）`
                  : ''}
              </span>
              <span style={{ color: 'var(--muted)' }}>
                去重对象 {opt.objectsMerged} · 精简字体 {opt.fontsSubset} · {opt.label}
              </span>
            </div>
            {!opt.fits && (
              <Alert
                type="warning"
                showIcon
                title={`最终体积 ${formatByteSize(opt.afterSize)} 仍超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}，上传时可能触发 HTTP 413 限制`}
              />
            )}
          </div>
        )}
      </div>
    );
  },
);
BatchDocInfoPopoverContent.displayName = 'BatchDocInfoPopoverContent';

export interface BatchRepairItemsPopoverContentProps {
  order: BatchOrderItem;
  rebuilding: boolean;
  onToggleRepairItem: (order: BatchOrderItem, itemId: string) => void;
  onInspectPatchedItem: (item: RepairItemCandidate) => void;
  onJumpToPage: (pageIndex: number) => void;
}

export const BatchRepairItemsPopoverContent: React.FC<BatchRepairItemsPopoverContentProps> = React.memo(
  ({ order, rebuilding, onToggleRepairItem, onInspectPatchedItem, onJumpToPage }) => (
    <div style={{ width: 520, maxWidth: '72vw', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
        {rebuilding
          ? '正在重新合成修复 PDF…'
          : '勾选或取消补入项将即时重合成修复后 PDF；点击「查看溯源」可查看来源页实景与单据详情'}
      </div>
      {order.items.length === 0 ? (
        <Alert
          type={order.status === 'ok' ? 'success' : 'info'}
          showIcon
          title={order.status === 'ok' ? '目标单据非受理页签字与影像完整，无需补齐' : order.summary}
        />
      ) : (
        <div style={{ maxHeight: 340, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 7 }}>
          {order.items.map((it) => {
            const srcKind = PDF_PAGE_KIND_META[it.sourcePageKind];
            return (
              <div
                key={it.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 9px',
                  borderRadius: 8,
                  background: it.checked ? 'rgba(245, 158, 11, 0.07)' : 'var(--bg-subtle)',
                  border: `1px solid ${it.checked ? 'rgba(217, 119, 6, 0.35)' : 'var(--line)'}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <Checkbox
                    checked={it.checked}
                    disabled={!it.fixable || rebuilding || order.status === 'uploaded'}
                    onChange={() => onToggleRepairItem(order, it.id)}
                  />
                  {it.dataUrl && (
                    <div
                      onClick={() => onInspectPatchedItem(it)}
                      title="点击查看溯源与高清大图"
                      style={{
                        width: 38,
                        height: 30,
                        flexShrink: 0,
                        borderRadius: 4,
                        border: '1px solid var(--line-strong)',
                        backgroundColor: '#f8fafc',
                        backgroundImage:
                          'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
                        backgroundSize: '8px 8px',
                        backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        overflow: 'hidden',
                      }}
                    >
                      <img
                        src={it.dataUrl}
                        alt={it.label}
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                      />
                    </div>
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: 12,
                        color: 'var(--ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={it.label}
                    >
                      {it.label}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 2 }}>
                      <Tag color="purple" className="mono" style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                        源 {it.sourceCaseNo} · P{it.sourcePage}
                      </Tag>
                      <Tag color={srcKind.color} style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                        {srcKind.short}
                      </Tag>
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        → {it.isExpandedPage
                          ? `扩充第 ${it.expandedPageNo ?? 1} 页 (P${it.targetPageIndex + 1})`
                          : `目标 P${it.targetPageIndex + 1}`}
                        {it.slotIndex !== undefined ? ` · ${SIGN_PAGE_SLOT_NAMES[it.slotIndex]}` : ''}
                        {` · ${it.pixelWidth}×${it.pixelHeight}`}
                      </span>
                    </div>
                  </div>
                </div>

                <Space size={4} style={{ flexShrink: 0 }}>
                  <Tooltip title={`跳转到目标单第 ${it.targetPageIndex + 1} 页`}>
                    <Button
                      size="small"
                      type="text"
                      icon={<Crosshair size={12} />}
                      style={{ height: 24, paddingInline: 5, fontSize: 11 }}
                      onClick={() => onJumpToPage(it.targetPageIndex)}
                    />
                  </Tooltip>
                  <Button
                    size="small"
                    type="link"
                    icon={<FileSearch size={12} />}
                    style={{ height: 24, paddingInline: 5, fontSize: 11.5 }}
                    onClick={() => onInspectPatchedItem(it)}
                  >
                    查看溯源
                  </Button>
                </Space>
              </div>
            );
          })}
        </div>
      )}
    </div>
  ),
);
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
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } }}
        title={
          <Space size={7}>
            <History size={14} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 800 }}>批次处理明细（SQLite 持久化）</span>
          </Space>
        }
      >
        <AppDataTable<BatchRunItemRecord>
          flexFill
          rowKey={(r, idx) => `${r.orderNo}-${idx}`}
          columns={columns}
          dataSource={run.items}
          pagination={{ defaultPageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100], showTotal: (t) => `共 ${t} 条` }}
          scroll={{ x: 740 }}
        />
      </Card>
    </div>
  );
});
BatchHistoryRunView.displayName = 'BatchHistoryRunView';
