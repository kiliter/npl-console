import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Input,
  Segmented,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircle2,
  CloudUpload,
  Code2,
  Copy,
  Eye,
  FileCode2,
  PenTool,
  RefreshCw,
  RotateCcw,
  Search,
  XCircle,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { AppDataTable } from '../../components/Table/AppDataTable';
import { getEnvRiskTagColor } from '../../constants/theme';
import type { ReuploadHistoryEntry } from '../../types/ipc';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import { useAppStore } from '../../store/appStore';
import {
  SignPicReuploadModal,
  type SignPicModalInitialValues,
} from './SignPicReuploadModal';
import { ReuploadDetailDrawer } from './ReuploadDetailDrawer';

const REUPLOAD_TABLE_SCROLL = { x: 1220 } as const;
const REUPLOAD_TABLE_PAGINATION = {
  defaultPageSize: 15,
  showSizeChanger: true,
  pageSizeOptions: [15, 30, 50, 100],
  showTotal: (total: number) => `共 ${total} 条补传记录`,
};

export const ReuploadPage: React.FC = () => {
  const {
    currentEnv,
    envLevel,
    reuploadHistory,
    reuploadPreset,
    clearReuploadPreset,
    refreshReuploadHistory,
    sendToWorkQuery,
    showToast,
  } = useAppStore();
  const { showContextMenu } = useContextMenu();

  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitial, setModalInitial] = useState<SignPicModalInitialValues | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'fail'>('all');
  const [keyword, setKeyword] = useState('');
  const [drawerEntry, setDrawerEntry] = useState<ReuploadHistoryEntry | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!reuploadPreset) return;
    setModalInitial({
      region: reuploadPreset.region ?? '',
      picSeq: reuploadPreset.picSeq ?? '',
      crmId: reuploadPreset.crmId ?? '',
      custType: '3',
      signType: '1',
    });
    setModalOpen(true);
    clearReuploadPreset();
  }, [reuploadPreset, clearReuploadPreset]);

  const filteredHistory = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return reuploadHistory.filter((item) => {
      if (statusFilter === 'ok' && !item.success) return false;
      if (statusFilter === 'fail' && item.success) return false;
      if (!q) return true;
      return [
        item.crmId,
        item.picSeq,
        item.region,
        item.envName,
        item.sourceLabel,
        item.picMD5,
        item.message,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [reuploadHistory, statusFilter, keyword]);

  const openNewSignModal = useCallback((preset?: SignPicModalInitialValues) => {
    setModalInitial(preset ?? null);
    setModalOpen(true);
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshReuploadHistory();
      showToast('已从本地 SQLite 刷新补传流水');
    } finally {
      setRefreshing(false);
    }
  }, [refreshReuploadHistory, showToast]);

  const copyText = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败`, true));
    },
    [showToast],
  );

  const handleCloseDrawer = useCallback(() => setDrawerEntry(null), []);
  const handleCloseModal = useCallback(() => setModalOpen(false), []);
  const handleModalSuccess = useCallback((res: { record?: ReuploadHistoryEntry | null }) => {
    if (res.record) setDrawerEntry(res.record);
  }, []);
  const handleRowClick = useCallback((record: ReuploadHistoryEntry) => {
    setDrawerEntry(record);
  }, []);

  const okCount = useMemo(() => reuploadHistory.filter((r) => r.success).length, [reuploadHistory]);
  const failCount = reuploadHistory.length - okCount;
  const envTagColor = getEnvRiskTagColor(envLevel);

  const handleRowContextMenu = useCallback(
    (record: ReuploadHistoryEntry, _idx: number, e: React.MouseEvent<HTMLElement>) => {
      showContextMenu(e, [
        {
          type: 'header',
          label: `补传记录 #${record.id} · ${record.success ? '成功' : '失败'}`,
        },
        {
          key: 'view',
          label: '查看请求与响应详情',
          icon: <Eye size={13} />,
          onClick: () => setDrawerEntry(record),
        },
        {
          key: 'retry',
          label: '复用参数重新发起补传',
          icon: <RotateCcw size={13} />,
          onClick: () =>
            openNewSignModal({
              crmId: record.crmId,
              region: record.region,
              picSeq: record.picSeq,
              custType: record.custType || '3',
              signType: record.signType || '1',
            }),
        },
        { type: 'divider' },
        record.crmId
          ? {
              key: 'copy-crm',
              label: `复制 crmId (${record.crmId})`,
              icon: <Copy size={13} />,
              onClick: () => copyText(record.crmId, 'crmId'),
            }
          : null,
        record.picSeq
          ? {
              key: 'copy-seq',
              label: `复制 picSeq (${record.picSeq})`,
              icon: <Copy size={13} />,
              onClick: () => copyText(record.picSeq, 'picSeq'),
            }
          : null,
        record.picMD5
          ? {
              key: 'copy-md5',
              label: '复制 32 位 picMD5',
              icon: <Copy size={13} />,
              onClick: () => copyText(record.picMD5, 'picMD5'),
            }
          : null,
        record.requestUrl
          ? {
              key: 'copy-url',
              label: '复制请求 URL',
              icon: <Copy size={13} />,
              onClick: () => copyText(record.requestUrl, '请求 URL'),
            }
          : null,
        record.responseDetail || record.message
          ? {
              key: 'copy-res',
              label: '复制响应详情',
              icon: <Code2 size={13} />,
              onClick: () =>
                copyText(record.responseDetail || record.message, '响应详情'),
            }
          : null,
        { type: 'divider' },
        record.crmId
          ? {
              key: 'go-work',
              label: '在「工单核查」按受理流水查询',
              icon: <Search size={13} />,
              onClick: () => sendToWorkQuery('sysAccept', record.crmId, true),
            }
          : null,
        {
          key: 'refresh',
          label: '刷新 SQLite 补传流水',
          icon: <RefreshCw size={13} />,
          onClick: () => void handleRefresh(),
        },
      ]);
    },
    [copyText, handleRefresh, openNewSignModal, sendToWorkQuery, showContextMenu],
  );

  const columns: ColumnsType<ReuploadHistoryEntry> = useMemo(
    () => [
      {
        title: '状态',
        dataIndex: 'success',
        key: 'success',
        width: 82,
        render: (success: boolean, record) => (
          <Tag
            color={success ? 'success' : 'error'}
            icon={
              success ? (
                <CheckCircle2 size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
              ) : (
                <XCircle size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
              )
            }
          >
            {success ? '成功' : `失败${record.statusCode ? ` ${record.statusCode}` : ''}`}
          </Tag>
        ),
      },
      {
        title: '时间',
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 140,
        render: (val: string) => (
          <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
            {val ? val.replace('T', ' ').slice(5, 19) : '—'}
          </span>
        ),
      },
      {
        title: 'crmId',
        dataIndex: 'crmId',
        key: 'crmId',
        width: 132,
        ellipsis: true,
        render: (val: string) => (
          <Typography.Text
            strong
            className="mono"
            copyable={val ? { text: val, tooltips: ['复制 crmId', '已复制'] } : false}
            style={{ fontSize: 12 }}
          >
            {val || '—'}
          </Typography.Text>
        ),
      },
      {
        title: 'picSeq',
        dataIndex: 'picSeq',
        key: 'picSeq',
        width: 138,
        ellipsis: true,
        render: (val: string) => (
          <Typography.Text
            className="mono"
            copyable={val ? { text: val, tooltips: ['复制 picSeq', '已复制'] } : false}
            style={{ fontSize: 12 }}
          >
            {val || '—'}
          </Typography.Text>
        ),
      },
      {
        title: '地市',
        dataIndex: 'region',
        key: 'region',
        width: 64,
        render: (val: string) => <Tag className="mono">{val || '—'}</Tag>,
      },
      {
        title: '图片来源',
        dataIndex: 'sourceLabel',
        key: 'sourceLabel',
        width: 148,
        ellipsis: { showTitle: false },
        render: (val: string, record) => (
          <Tooltip title={`${val || '—'}（${formatByteSize(record.imageSize)}）`}>
            <span className="mono" style={{ fontSize: 12 }}>
              {val || '—'}
            </span>
          </Tooltip>
        ),
      },
      {
        title: 'picMD5',
        dataIndex: 'picMD5',
        key: 'picMD5',
        width: 126,
        render: (val: string) =>
          val ? (
            <Tooltip title={val}>
              <Typography.Text
                code
                className="mono"
                copyable={{ text: val, tooltips: ['复制 32 位 picMD5', '已复制'] }}
                style={{ fontSize: 11 }}
              >
                {`${val.slice(0, 8)}…`}
              </Typography.Text>
            </Tooltip>
          ) : (
            '—'
          ),
      },
      {
        title: 'HTTP / 耗时',
        dataIndex: 'statusCode',
        key: 'statusCode',
        width: 108,
        render: (code: number, record) => (
          <Space size={4}>
            <Tag
              className="mono"
              style={{ marginInlineEnd: 0 }}
              color={
                record.success
                  ? 'success'
                  : code >= 300 && code < 400
                    ? 'warning'
                    : 'error'
              }
            >
              {code ? `${code}` : '—'}
            </Tag>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              {record.durationMs}ms
            </span>
          </Space>
        ),
      },
      {
        title: '响应摘要',
        dataIndex: 'message',
        key: 'message',
        ellipsis: { showTitle: false },
        render: (msg: string) => (
          <Tooltip title={msg || '—'}>
            <span>{msg || '—'}</span>
          </Tooltip>
        ),
      },
      {
        title: '操作',
        key: 'actions',
        width: 146,
        render: (_, record) => (
          <Space size={4}>
            <Button
              size="small"
              type="link"
              icon={<Eye size={13} />}
              onClick={(e) => {
                e.stopPropagation();
                setDrawerEntry(record);
              }}
            >
              查看详情
            </Button>
            <Button
              size="small"
              icon={<RotateCcw size={12} />}
              onClick={(e) => {
                e.stopPropagation();
                openNewSignModal({
                  crmId: record.crmId,
                  region: record.region,
                  picSeq: record.picSeq,
                  custType: record.custType || '3',
                  signType: record.signType || '1',
                });
              }}
            >
              复用重试
            </Button>
          </Space>
        ),
      },
    ],
    [openNewSignModal],
  );

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '14px 20px' }}>
      <div style={{ maxWidth: 1480, width: '100%', flex: 1, minHeight: 0, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Card className="v4-card" size="small" style={{ flexShrink: 0 }} styles={{ body: { padding: '10px 14px' } }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <Space size={10} wrap>
              <div className="tc-ico" style={{ width: 32, height: 32, borderRadius: 8 }}>
                <PenTool size={15} />
              </div>
              <Space size={7} wrap>
                <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--ink)' }}>甩单签字图片补传</span>
                <Tag color={envTagColor} style={{ margin: 0 }}>{currentEnv.name}</Tag>
                <Tag color="blue" className="mono" style={{ margin: 0 }}>POST /cmdjs00301/agapi/pic/save</Tag>
              </Space>
            </Space>
            <Space size={8}>
              <Button size="small" loading={refreshing} icon={<RefreshCw size={13} />} onClick={() => void handleRefresh()}>
                刷新流水
              </Button>
              <Button size="small" type="primary" icon={<CloudUpload size={13} />} onClick={() => openNewSignModal()}>
                发起签字补传
              </Button>
            </Space>
          </div>
        </Card>

        <Card
          className="v4-card"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } }}
          title={
            <Space size={8} wrap>
              <FileCode2 size={16} style={{ color: 'var(--accent)' }} />
              <span style={{ fontWeight: 800, fontSize: 13.5 }}>历史补传流水（SQLite 持久化）</span>
              <Tag color="success">成功 {okCount}</Tag>
              <Tag color="error">失败 {failCount}</Tag>
            </Space>
          }
          extra={
            <Space size={10} wrap>
              <Segmented
                size="small"
                value={statusFilter}
                onChange={(val) => setStatusFilter(val as 'all' | 'ok' | 'fail')}
                options={[
                  { value: 'all', label: `全部 (${reuploadHistory.length})` },
                  { value: 'ok', label: `成功 (${okCount})` },
                  { value: 'fail', label: `失败 (${failCount})` },
                ]}
              />
              <Input.Search
                size="small"
                allowClear
                style={{ width: 280 }}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选 crmId / picSeq / 地市 / MD5…"
              />
            </Space>
          }
        >
          <AppDataTable<ReuploadHistoryEntry>
            flexFill
            minBodyHeight={160}
            rowKey="id"
            selectedRowKey={drawerEntry?.id ?? null}
            columns={columns}
            dataSource={filteredHistory}
            scroll={REUPLOAD_TABLE_SCROLL}
            pagination={REUPLOAD_TABLE_PAGINATION}
            emptyText={
              reuploadHistory.length === 0
                ? '暂无补传记录，点击上方「甩单签字图片补传」发起首次推送'
                : '当前筛选条件下没有匹配的补传记录'
            }
            onRowClick={handleRowClick}
            onRowContextMenu={handleRowContextMenu}
          />
        </Card>
      </div>

      <ReuploadDetailDrawer
        entry={drawerEntry}
        onClose={handleCloseDrawer}
        onCopy={copyText}
        onRetry={openNewSignModal}
      />

      <SignPicReuploadModal
        open={modalOpen}
        initialValues={modalInitial}
        onClose={handleCloseModal}
        onSuccess={handleModalSuccess}
      />
    </div>
  );
};
