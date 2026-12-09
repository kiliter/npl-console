import React, { useCallback, useMemo } from 'react';
import { Button, Card, Space, Switch, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AlertTriangle,
  CloudUpload,
  Copy,
  Download,
  Eye,
  FolderOpen,
  Images,
  Loader2,
  Play,
  RefreshCw,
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
import { MonthRangePicker } from '../../components/Query/MonthRangePicker';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import type { TableQueryPreset } from '../../store/appStore';
import type { CertBatchRunSummary } from '../../types/ipc';
import {
  certStatusMeta,
  type CertBatchOrderItem,
  type CertOrderStatus,
} from './certBatchHelpers';
import { auditStatusMeta } from './idCardDefectAuditor';

interface CertBatchSidebarProps {
  folderPath: string;
  scannedCount: number;
  ignoredCount: number;
  scanningFolder: boolean;
  startMonth: string;
  endMonth: string;
  rangeMode: boolean;
  concurrency: number;
  onlyAbnormal: boolean;
  running: boolean;
  togglingAbnormal: boolean;
  sideTab: 'queue' | 'history';
  orders: CertBatchOrderItem[];
  filteredOrders: CertBatchOrderItem[];
  counts: Record<CertOrderStatus, number>;
  statusFilter: 'all' | CertOrderStatus;
  selectedOrderNo: string | null;
  uploadableCount: number;
  certBatchRuns: CertBatchRunSummary[];
  selectedHistoryRunId: number | null;
  onPickFolder: () => void;
  onRescanFolder: () => void;
  onStartMonthChange: (ym: string) => void;
  onEndMonthChange: (ym: string) => void;
  onRangeModeChange: (range: boolean) => void;
  onConcurrencyChange: (val: number) => void;
  onToggleOnlyAbnormal: (val: boolean) => void;
  onStartAnalyze: () => void;
  onStopAnalyze: () => void;
  onOpenUploadModal: () => void;
  onChangeSideTab: (tab: 'queue' | 'history') => void;
  onChangeStatusFilter: (filter: 'all' | CertOrderStatus) => void;
  onSelectOrder: (orderNo: string) => void;
  onOpenCompareModal: (order: CertBatchOrderItem) => void;
  onSelectHistoryRun: (run: CertBatchRunSummary) => void;
  onExportSingleRepaired: (order: CertBatchOrderItem) => void;
  onSendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
  onSendToTableQuery: (preset: TableQueryPreset) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const CertBatchSidebar: React.FC<CertBatchSidebarProps> = React.memo(
  ({
    folderPath,
    scannedCount,
    ignoredCount,
    scanningFolder,
    startMonth,
    endMonth,
    rangeMode,
    concurrency,
    onlyAbnormal,
    running,
    togglingAbnormal,
    sideTab,
    orders,
    filteredOrders,
    counts,
    statusFilter,
    selectedOrderNo,
    uploadableCount,
    certBatchRuns,
    selectedHistoryRunId,
    onPickFolder,
    onRescanFolder,
    onStartMonthChange,
    onEndMonthChange,
    onRangeModeChange,
    onConcurrencyChange,
    onToggleOnlyAbnormal,
    onStartAnalyze,
    onStopAnalyze,
    onOpenUploadModal,
    onChangeSideTab,
    onChangeStatusFilter,
    onSelectOrder,
    onOpenCompareModal,
    onSelectHistoryRun,
    onExportSingleRepaired,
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

    const folderBaseName = useMemo(() => {
      if (!folderPath) return '';
      const parts = folderPath.replace(/\\/g, '/').split('/').filter(Boolean);
      return parts[parts.length - 1] ?? folderPath;
    }, [folderPath]);

    const queueColumns: ColumnsType<CertBatchOrderItem> = useMemo(
      () => [
        {
          title: '订单号 / 单据',
          dataIndex: 'orderNo',
          key: 'orderNo',
          ellipsis: { showTitle: false },
          render: (val: string, record) => {
            const localBad = Boolean(record.localAudit?.isAbnormal);
            return (
              <Tooltip title={record.summary || val}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span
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
                    </span>
                    {localBad && (
                      <AlertTriangle size={11} style={{ color: 'var(--warn)', flexShrink: 0 }} />
                    )}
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
                    {record.target ? record.target.caseNo : formatByteSize(record.localFileSize)}
                  </div>
                </div>
              </Tooltip>
            );
          },
        },
        {
          title: '稽核详情',
          key: 'detail',
          width: 92,
          ellipsis: { showTitle: false },
          render: (_, record) => {
            const onlineAudit =
              record.onlinePrimaryAuditStatus && record.onlinePrimaryAuditStatus !== 'NOT_IDCARD'
                ? auditStatusMeta(record.onlinePrimaryAuditStatus)
                : null;
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {record.isPdfOnlyReplace && (
                  <Tooltip title="WO_PIC_INFO（含附加图片）未查到身份证，本单自动仅单侧替换单据 PDF">
                    <Tag
                      color="purple"
                      style={{
                        margin: 0,
                        width: 'fit-content',
                        fontSize: 10,
                        lineHeight: '14px',
                        paddingInline: 4,
                      }}
                    >
                      仅改PDF
                    </Tag>
                  </Tooltip>
                )}
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    color: onlineAudit
                      ? record.hasOnlineDefect
                        ? 'var(--danger)'
                        : 'var(--ok)'
                      : 'var(--muted)',
                    fontWeight: record.hasOnlineDefect ? 700 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {onlineAudit ? onlineAudit.short : record.stageText}
                </span>
              </div>
            );
          },
        },
        {
          title: '状态',
          dataIndex: 'status',
          key: 'status',
          width: 78,
          align: 'right',
          render: (st: CertOrderStatus) => {
            const meta = certStatusMeta(st);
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

    const historyRunColumns: ColumnsType<CertBatchRunSummary> = useMemo(
      () => [
        {
          title: '批次 / 环境',
          key: 'run',
          render: (_, run) => (
            <div>
              <Space size={4} wrap>
                <span style={{ fontWeight: 700, fontSize: 11.5 }}>#{run.id}</span>
                <Tag style={{ margin: 0, fontSize: 10 }}>{run.envName || '默认环境'}</Tag>
                {run.onlyAbnormal && (
                  <Tag color="blue" style={{ margin: 0, fontSize: 10 }}>
                    仅修异常
                  </Tag>
                )}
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

    const filterTags = useMemo<Array<BatchFilterTagItem<'all' | CertOrderStatus>>>(
      () => [
        { key: 'all', label: '全部', count: orders.length },
        { key: 'repaired', label: '可覆盖', count: counts.repaired, color: 'error' },
        { key: 'ok', label: '正常跳过', count: counts.ok, color: 'success' },
        { key: 'unresolved', label: '待核对', count: counts.unresolved, color: 'warning' },
        ...(counts.uploaded > 0
          ? [{ key: 'uploaded' as const, label: '已覆盖', count: counts.uploaded, color: 'green' }]
          : []),
        ...(counts.notFound > 0
          ? [{ key: 'notFound' as const, label: '未查到', count: counts.notFound, color: 'orange' }]
          : []),
        ...(counts.failed > 0
          ? [{ key: 'failed' as const, label: '异常', count: counts.failed, color: 'red' }]
          : []),
      ],
      [orders.length, counts],
    );

    const handleSelectOrderRow = useCallback(
      (record: CertBatchOrderItem) => {
        onSelectOrder(record.orderNo);
      },
      [onSelectOrder],
    );

    const handleOrderContextMenu = useCallback(
      (record: CertBatchOrderItem, e: React.MouseEvent<HTMLElement>) => {
        onSelectOrder(record.orderNo);
        const targetCaseNo = record.target?.caseNo ?? '';
        showContextMenu(e, [
          {
            type: 'header',
            label: `订单 ${record.orderNo} · ${certStatusMeta(record.status).label}`,
          },
          {
            key: 'view',
            label: record.repairedPdfBytes ? '查看问题签字页预览' : '查看单据签字页预览',
            icon: <Eye size={13} />,
            onClick: () => onSelectOrder(record.orderNo),
          },
          record.target
            ? {
                key: 'compare-three',
                label: '三图对比 / 缺陷框与目标改选…',
                icon: <Images size={13} />,
                onClick: () => onOpenCompareModal(record),
              }
            : null,
          record.repairedPdfBytes
            ? {
                key: 'export-pdf',
                label: '导出本单完整替换后 PDF…',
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
                key: 'copy-case',
                label: `复制最新单据号 (${targetCaseNo})`,
                icon: <Copy size={13} />,
                onClick: () => copyText(targetCaseNo, '最新单据号'),
              }
            : null,
          { type: 'divider' },
          targetCaseNo
            ? {
                key: 'go-work',
                label: '在「工单核查」中查看完整单据',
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
            label: '在「五表数据查」中查图片表',
            icon: <Table2 size={13} />,
            onClick: () =>
              onSendToTableQuery({
                table: targetCaseNo ? 'wopicinfo' : 'woinfo',
                caseNo: targetCaseNo || undefined,
                acceptance: targetCaseNo ? undefined : record.orderNo,
                opMonth: record.target?.opMonth
                  ? `${record.target.opMonth.slice(0, 4)}-${record.target.opMonth.slice(4, 6)}`
                  : !rangeMode
                    ? startMonth
                    : endMonth,
                autoRun: true,
              }),
          },
        ]);
      },
      [
        copyText,
        endMonth,
        onExportSingleRepaired,
        onOpenCompareModal,
        onSelectOrder,
        onSendToTableQuery,
        onSendToWorkQuery,
        rangeMode,
        showContextMenu,
        startMonth,
      ],
    );

    const handleHistoryContextMenu = useCallback(
      (record: CertBatchRunSummary, e: React.MouseEvent<HTMLElement>) => {
        onSelectHistoryRun(record);
        showContextMenu(e, [
          {
            type: 'header',
            label: `证件照批次 #${record.id} · ${record.envName || '默认环境'}`,
          },
          {
            key: 'view-run',
            label: '查看批次上传明细',
            icon: <Eye size={13} />,
            onClick: () => onSelectHistoryRun(record),
          },
          {
            key: 'copy-summary',
            label: '复制批次摘要',
            icon: <Copy size={13} />,
            onClick: () =>
              copyText(
                `证件照批次 #${record.id} | 环境: ${record.envName || '默认'} | 目录: ${record.folderPath} | 时间: ${record.createdAt} | 总计 ${record.totalOrders} 笔 / 可修 ${record.repairedCount} 笔 / 已传 ${record.uploadedCount} 笔`,
                '批次摘要',
              ),
          },
        ]);
      },
      [copyText, onSelectHistoryRun, showContextMenu],
    );

    const busy = running || scanningFolder || togglingAbnormal;

    return (
      <aside className="batch-side" style={{ padding: 10, gap: 10, overflow: 'hidden' }}>
        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 800, fontSize: 12 }}>证件照目录与识别策略</span>}
          extra={
            <Tag color="blue" className="mono" style={{ margin: 0 }}>
              JPG {scannedCount} 份
            </Tag>
          }
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 7, padding: 10 } }}
        >
          {/* 1. 证件照文件夹选择框 */}
          <div
            style={{
              padding: '6px 8px',
              borderRadius: 8,
              background: 'var(--bg-subtle)',
              border: '1px solid var(--line)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Tooltip title={folderPath || '选择包含 <订单号>.jpg 的本地文件夹'}>
                <span
                  className="mono"
                  onClick={() => folderPath && copyText(folderPath, '文件夹路径')}
                  style={{
                    fontSize: 11.5,
                    fontWeight: folderPath ? 700 : 500,
                    color: folderPath ? 'var(--ink)' : 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    cursor: folderPath ? 'pointer' : 'default',
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {folderPath ? `📁 ${folderBaseName}` : '尚未选择证件照文件夹…'}
                </span>
              </Tooltip>
              <Space size={4}>
                {folderPath && (
                  <Tooltip title="重新扫描当前文件夹内的 .jpg 文件">
                    <Button
                      size="small"
                      disabled={busy}
                      loading={scanningFolder}
                      icon={<RefreshCw size={12} />}
                      onClick={onRescanFolder}
                    />
                  </Tooltip>
                )}
                <Button
                  size="small"
                  type={folderPath ? 'default' : 'primary'}
                  disabled={busy}
                  icon={<FolderOpen size={12} />}
                  onClick={onPickFolder}
                >
                  {folderPath ? '更换' : '选择文件夹'}
                </Button>
              </Space>
            </div>
            {folderPath && (
              <div
                className="mono"
                style={{
                  fontSize: 10,
                  color: 'var(--muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={folderPath}
              >
                {folderPath}
                {ignoredCount > 0 ? `（忽略 ${ignoredCount} 项非 JPG）` : ''}
              </div>
            )}
          </div>

          {/* 2. 复用「工单核查」公共组件：单月 / 跨月范围选择器 */}
          <MonthRangePicker
            startMonth={startMonth}
            endMonth={endMonth}
            rangeMode={rangeMode}
            disabled={busy}
            onStartMonthChange={onStartMonthChange}
            onEndMonthChange={onEndMonthChange}
            onRangeModeChange={onRangeModeChange}
          />

          {/* 3. 复用批量并发数直接配置组件 */}
          <BatchConcurrencyControl
            value={concurrency}
            disabled={busy}
            onChange={onConcurrencyChange}
          />

          {/* 4. 只修复异常身份证开关 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '5px 8px',
              borderRadius: 7,
              background: onlyAbnormal ? 'var(--accent-soft)' : 'var(--bg-subtle)',
              border: `1px solid ${onlyAbnormal ? 'var(--accent-border)' : 'var(--line)'}`,
            }}
          >
            <Tooltip title="开启后自动稽核线上身份证是否存在空心方框 (□)、问号 (?)、重复乱码或中文空白；正常清晰的身份证自动跳过不覆盖。关闭后强制替换所有匹配单据。">
              <div style={{ display: 'flex', flexDirection: 'column', cursor: 'help', minWidth: 0 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)' }}>
                  仅修复异常身份证
                </span>
                <Typography.Text type="secondary" style={{ fontSize: 10 }}>
                  检测方框 □ / 问号 ? / 乱码缺失
                </Typography.Text>
              </div>
            </Tooltip>
            <Switch
              size="small"
              checked={onlyAbnormal}
              loading={togglingAbnormal}
              disabled={running || scanningFolder}
              onChange={onToggleOnlyAbnormal}
            />
          </div>

          {/* 5. 识别与上传动作按钮 */}
          <Space size={6} style={{ width: '100%' }}>
            {running ? (
              <Button
                size="small"
                type="primary"
                danger
                style={{ flex: 1 }}
                icon={<Square size={12} />}
                onClick={onStopAnalyze}
              >
                停止识别 ({concurrency}路)
              </Button>
            ) : (
              <Button
                size="small"
                type="primary"
                style={{ flex: 1 }}
                disabled={scannedCount === 0 || busy}
                icon={<Play size={12} />}
                onClick={onStartAnalyze}
              >
                开始识别与合成 ({scannedCount})
              </Button>
            )}
            <Button
              size="small"
              type="primary"
              danger
              disabled={busy || uploadableCount === 0}
              icon={<CloudUpload size={13} />}
              onClick={onOpenUploadModal}
            >
              安全覆盖 ({uploadableCount})
            </Button>
          </Space>
        </Card>

        <BatchQueueSidebarCard<CertBatchOrderItem, CertBatchRunSummary, 'all' | CertOrderStatus>
          sideTab={sideTab}
          onChangeSideTab={onChangeSideTab}
          totalOrderCount={orders.length}
          filteredOrders={filteredOrders}
          orderRowKey="orderNo"
          selectedOrderKey={selectedOrderNo}
          queueColumns={queueColumns}
          queueEmptyText={
            orders.length === 0
              ? '点击上方「选择文件夹」读取 <订单号>.jpg'
              : '当前状态筛选下无匹配订单'
          }
          filterTags={filterTags}
          activeFilter={statusFilter}
          onChangeFilter={onChangeStatusFilter}
          onSelectOrder={handleSelectOrderRow}
          onOrderContextMenu={handleOrderContextMenu}
          historyRuns={certBatchRuns}
          selectedHistoryRunId={selectedHistoryRunId}
          historyColumns={historyRunColumns}
          historyEmptyText="暂无证件照批量覆盖历史记录"
          onSelectHistoryRun={onSelectHistoryRun}
          onHistoryContextMenu={handleHistoryContextMenu}
        />
      </aside>
    );
  },
);

CertBatchSidebar.displayName = 'CertBatchSidebar';
