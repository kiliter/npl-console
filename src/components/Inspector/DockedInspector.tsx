import React, { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Empty,
  Input,
  Space,
  Table,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useInspectorStore, useToastActions } from '../../store/appStore';
import { formatJsonHtml } from '../../lib/ipc';
import type { ApiLogEntry } from '../../types/ipc';

function statusTagColor(status: number | null, state: string): string {
  if (status === null) {
    return state === 'ok' || state === 'success' ? 'success' : 'error';
  }
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'warning';
  return 'error';
}

function shortPath(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

export const DockedInspector: React.FC = React.memo(() => {
  const {
    apiLogs,
    inspectorOpen,
    toggleInspector,
    refreshLogs,
    clearLogs,
  } = useInspectorStore();
  const { showToast } = useToastActions();

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const filteredLogs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return apiLogs;
    return apiLogs.filter((item) =>
      `${item.label} ${item.method} ${item.url} ${item.status ?? ''} ${item.envName}`
        .toLowerCase()
        .includes(q)
    );
  }, [apiLogs, filter]);

  const activeLog: ApiLogEntry | undefined = useMemo(() => {
    if (!filteredLogs.length) return undefined;
    if (selectedId !== null) {
      const found = filteredLogs.find((item) => item.id === selectedId);
      if (found) return found;
    }
    return filteredLogs[0];
  }, [filteredLogs, selectedId]);

  const latest = apiLogs[0];

  const handleRefresh = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setRefreshing(true);
    try {
      await refreshLogs();
    } finally {
      setRefreshing(false);
    }
  };

  const handleClear = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await clearLogs();
    setSelectedId(null);
  };

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => showToast(`已复制${label}`))
      .catch(() => showToast('复制失败，请手动选中复制', true));
  };

  const buildFullCopyText = (log: ApiLogEntry) => {
    return [
      `[${log.createdAt}] ${log.method} ${log.url}`,
      `环境：${log.envName} | HTTP ${log.status ?? log.state} | ${log.durationMs}ms | Content-Type: ${log.contentType || '—'}`,
      '',
      '── 请求体 ──',
      log.requestBody || '(空)',
      '',
      '── 响应体 ──',
      log.responseBody || '(空)',
    ].join('\n');
  };

  const columns: TableColumnsType<ApiLogEntry> = useMemo(
    () => [
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 70,
        render: (_, rec) => (
          <Tag
            color={statusTagColor(rec.status, rec.state)}
            className="mono"
            style={{ marginInlineEnd: 0, fontSize: 11 }}
          >
            {rec.status ?? rec.state}
          </Tag>
        ),
      },
      {
        title: '接口',
        dataIndex: 'label',
        key: 'label',
        width: 112,
        ellipsis: { showTitle: false },
        render: (val: string) => (
          <Tooltip title={val}>
            <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--ink)' }}>{val}</span>
          </Tooltip>
        ),
      },
      {
        title: '路径',
        dataIndex: 'url',
        key: 'url',
        ellipsis: { showTitle: false },
        render: (val: string) => {
          const sp = shortPath(val);
          return (
            <Tooltip title={val}>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {sp}
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: '耗时',
        dataIndex: 'durationMs',
        key: 'durationMs',
        width: 68,
        align: 'right',
        render: (ms: number) => (
          <span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>
            {ms}ms
          </span>
        ),
      },
    ],
    []
  );

  return (
    <section
      className={`inspector ${inspectorOpen ? 'open' : ''}`}
      style={inspectorOpen ? { height: 320 } : undefined}
    >
      <div className="insp-head" onClick={toggleInspector}>
        <Space size={6} style={{ flexShrink: 0 }}>
          <Terminal size={14} style={{ color: 'var(--accent)' }} />
          <span style={{ fontWeight: 800, fontSize: 12, color: 'var(--ink)' }}>
            实时接口监视器
          </span>
          <Badge
            count={apiLogs.length}
            showZero
            overflowCount={999}
            color="var(--accent)"
            size="small"
          />
        </Space>

        <span
          className="mono"
          style={{
            fontSize: 11.5,
            color: 'var(--muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
          }}
        >
          {latest
            ? `最近：${latest.method} ${shortPath(latest.url)} · HTTP ${latest.status ?? latest.state} · ${latest.durationMs}ms`
            : '暂无接口调用记录（SQLite 持久化）'}
        </span>

        <Space size={6} onClick={(e) => e.stopPropagation()}>
          <Tooltip title="从 SQLite 刷新接口日志">
            <Button
              size="small"
              loading={refreshing}
              icon={<RefreshCw size={12} />}
              onClick={handleRefresh}
            >
              刷新
            </Button>
          </Tooltip>
          <Tooltip title="清空接口日志">
            <Button
              size="small"
              danger
              disabled={apiLogs.length === 0}
              icon={<Trash2 size={12} />}
              onClick={handleClear}
            >
              清空
            </Button>
          </Tooltip>
          <Button
            size="small"
            type="text"
            onClick={toggleInspector}
            icon={inspectorOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          >
            {inspectorOpen ? '收起' : '展开检视'}
          </Button>
        </Space>
      </div>

      {inspectorOpen && (
        <div className="insp-body">
          <div className="insp-stream" style={{ width: 476 }}>
            <div
              style={{
                padding: '6px 8px',
                borderBottom: '1px solid var(--line)',
                background: 'var(--bg-subtle)',
              }}
            >
              <Input.Search
                size="small"
                allowClear
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="筛选接口名、路径、状态码、环境…"
              />
            </div>

            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '4px 6px' }}>
              <Table<ApiLogEntry>
                size="small"
                rowKey="id"
                columns={columns}
                dataSource={filteredLogs}
                pagination={{
                  pageSize: 15,
                  simple: true,
                  size: 'small',
                  showSizeChanger: false,
                }}
                scroll={{ y: 170 }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        apiLogs.length === 0 ? '暂无 SQLite 接口记录' : '没有匹配的日志条目'
                      }
                    />
                  ),
                }}
                onRow={(record) => ({
                  onClick: () => setSelectedId(record.id),
                  style: {
                    cursor: 'pointer',
                    background:
                      activeLog?.id === record.id ? 'var(--accent-soft)' : undefined,
                  },
                })}
              />
            </div>
          </div>

          <div className="insp-detail">
            {activeLog ? (
              <>
                <div
                  style={{
                    padding: '6px 12px',
                    borderBottom: '1px solid var(--line)',
                    background: 'var(--bg-subtle)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div
                    className="mono"
                    style={{
                      fontSize: 11.5,
                      color: 'var(--ink-2)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <Tag
                      color={statusTagColor(activeLog.status, activeLog.state)}
                      className="mono"
                      style={{ marginInlineEnd: 0, flexShrink: 0 }}
                    >
                      {activeLog.method} · {activeLog.status ?? activeLog.state}
                    </Tag>
                    <Tooltip title={activeLog.url}>
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontWeight: 700,
                          color: 'var(--ink)',
                        }}
                      >
                        {activeLog.url}
                      </span>
                    </Tooltip>
                    <Tag style={{ marginInlineEnd: 0, flexShrink: 0 }} className="mono">
                      {activeLog.durationMs}ms · {activeLog.envName}
                    </Tag>
                  </div>

                  <Space size={6}>
                    <Button
                      size="small"
                      icon={<Copy size={12} />}
                      onClick={() => handleCopy(activeLog.requestBody || '', '请求体')}
                    >
                      复制请求
                    </Button>
                    <Button
                      size="small"
                      icon={<Copy size={12} />}
                      onClick={() => handleCopy(activeLog.responseBody || '', '响应体')}
                    >
                      复制响应
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<Copy size={12} />}
                      onClick={() => handleCopy(buildFullCopyText(activeLog), '完整日志')}
                    >
                      复制全部
                    </Button>
                  </Space>
                </div>

                <div className="insp-code">
                  <div
                    style={{
                      color: 'var(--muted)',
                      marginBottom: 8,
                      fontSize: 11,
                    }}
                  >
                    [{activeLog.createdAt}] Content-Type: {activeLog.contentType || '—'} ·
                    认证头（kkk / agAuthorization）已安全脱敏
                  </div>

                  <div
                    style={{
                      fontWeight: 700,
                      color: 'var(--accent)',
                      marginBottom: 4,
                    }}
                  >
                    ── 请求体 ──
                  </div>
                  <pre
                    style={{
                      margin: '0 0 12px 0',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                    }}
                    dangerouslySetInnerHTML={{
                      __html: activeLog.requestBody
                        ? formatJsonHtml(activeLog.requestBody)
                        : '<span style="color:var(--faint)">(空)</span>',
                    }}
                  />

                  <div
                    style={{
                      fontWeight: 700,
                      color: 'var(--ok)',
                      marginBottom: 4,
                    }}
                  >
                    ── 响应体 ──
                  </div>
                  <pre
                    style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
                    dangerouslySetInnerHTML={{
                      __html: activeLog.responseBody
                        ? formatJsonHtml(activeLog.responseBody)
                        : '<span style="color:var(--faint)">(空)</span>',
                    }}
                  />
                </div>
              </>
            ) : (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="选择左侧接口记录查看请求与响应详情"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
});

DockedInspector.displayName = 'DockedInspector';
