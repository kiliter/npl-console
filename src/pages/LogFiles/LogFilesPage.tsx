import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Breadcrumb,
  Button,
  Card,
  Input,
  Segmented,
  Select,
  Space,
  Tag,
} from 'antd';
import {
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Filter,
  FolderOpen,
  RefreshCw,
  Server,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { AppDataTable } from '../../components/Table/AppDataTable';
import { useAppConfig } from '../../store/appStore';
import {
  downloadLogFile,
  extractErrorMessage,
  formatByteSize,
  isTauriRuntime,
  listLogFiles,
  pickSaveFilePath,
} from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import type { LogAppKind, LogFileEntry, LogInstanceEntry } from '../../types/ipc';
import { buildLogFileColumns, fastStrCompare, type FlatLogRow } from './logFilesColumns';

type CenterFilter = 'ALL' | 'N' | 'Y';

const LOG_TABLE_SCROLL = { x: 900 } as const;
const LOG_TABLE_PAGINATION = {
  defaultPageSize: 50,
  showSizeChanger: true,
  pageSizeOptions: [50, 100, 200],
  showQuickJumper: true,
  showTotal: (t: number) => `共 ${t} 条`,
};
const DIR_ROW_PROPS = { style: { cursor: 'pointer' } } as const;
const FILE_ROW_PROPS = { style: { cursor: 'default' } } as const;

export const LogFilesPage: React.FC = () => {
  const { refreshLogs, showToast } = useAppConfig();
  const { showContextMenu } = useContextMenu();

  const copyText = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败`, true));
    },
    [showToast]
  );

  const [app, setApp] = useState<LogAppKind>('server');
  const [center, setCenter] = useState<CenterFilter>('ALL');
  const [selectedInstanceKey, setSelectedInstanceKey] = useState<string | undefined>(undefined);
  const [currentDir, setCurrentDir] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');

  const [instances, setInstances] = useState<LogInstanceEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadingKeys, setDownloadingKeys] = useState<Set<string>>(() => new Set());

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  const loadDirectory = useCallback(
    async (targetApp: LogAppKind, targetDir: string) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const list = await listLogFiles(targetApp, targetDir);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        startTransition(() => {
          setInstances(list);
          setSelectedInstanceKey(undefined);
          setHasLoaded(true);
        });
        void refreshLogs();
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setError(extractErrorMessage(err));
        setInstances([]);
        setHasLoaded(true);
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [refreshLogs]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadDirectory(app, currentDir);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [app, currentDir, loadDirectory]);

  const handleSwitchApp = (nextApp: LogAppKind) => {
    setApp(nextApp);
    setCurrentDir('');
    setSelectedInstanceKey(undefined);
  };

  const breadcrumbs = useMemo(() => {
    const clean = currentDir.replace(/^\/+|\/+$/g, '');
    if (!clean) return [];
    const parts = clean.split('/').filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const visibleInstances = useMemo(
    () => instances.filter((inst) => center === 'ALL' || inst.centerFlag.toUpperCase() === center),
    [center, instances]
  );

  const failedInstances = useMemo(
    () => visibleInstances.filter((inst) => !inst.ok),
    [visibleInstances]
  );

  const instanceSelectOptions = useMemo(
    () =>
      visibleInstances.map((inst) => {
        const title = inst.displayTitle || inst.pod || inst.instance;
        return {
          value: inst.uniqueKey,
          searchText: `${inst.centerFlag} ${title} ${inst.pod} ${inst.host} ${inst.instance}`.toLowerCase(),
          label: (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span
                className="mono"
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}
              >
                [{inst.centerFlag || 'N'}] {title}
              </span>
              <Tag
                color={inst.ok ? 'success' : 'error'}
                className="mono"
                style={{ marginInlineEnd: 0, fontSize: 10.5 }}
              >
                {inst.ok ? `${inst.entries.length} 项` : inst.status || '异常'}
              </Tag>
            </div>
          ),
        };
      }),
    [visibleInstances]
  );

  const flatRows = useMemo<FlatLogRow[]>(() => {
    const q = keyword.trim().toLowerCase();
    const out: FlatLogRow[] = [];
    for (const inst of visibleInstances) {
      if (selectedInstanceKey && inst.uniqueKey !== selectedInstanceKey) continue;
      const podLabel = inst.displayTitle || inst.pod || inst.instance;
      const instMatched = q
        ? `${podLabel} ${inst.pod} ${inst.host} ${inst.instance}`.toLowerCase().includes(q)
        : true;
      for (const entry of inst.entries) {
        if (q && !instMatched) {
          if (!entry.name.toLowerCase().includes(q) && !entry.path.toLowerCase().includes(q)) {
            continue;
          }
        }
        out.push({
          rowKey: `${inst.uniqueKey}::${entry.path || entry.name}`,
          instance: inst,
          entry,
          podLabel,
        });
      }
    }
    out.sort((a, b) => {
      if (a.entry.isDir !== b.entry.isDir) return a.entry.isDir ? -1 : 1;
      const am = a.entry.lastModified || '';
      const bm = b.entry.lastModified || '';
      if (bm !== am) return bm > am ? 1 : -1;
      return fastStrCompare(a.entry.name, b.entry.name);
    });
    return out;
  }, [keyword, selectedInstanceKey, visibleInstances]);

  const handleEnterDir = useCallback(
    (entry: LogFileEntry) => {
      const next = entry.path || (currentDir ? `${currentDir}/${entry.name}` : entry.name);
      setCurrentDir(next.replace(/^\/+/, ''));
    },
    [currentDir]
  );

  const handleDownload = useCallback(
    (row: FlatLogRow) => {
      if (downloadingKeys.has(row.rowKey)) return;
      setDownloadingKeys((prev) => {
        const next = new Set(prev);
        next.add(row.rowKey);
        return next;
      });
      void (async () => {
        try {
          const safeName = sanitizeFileName(row.entry.name, 'log.txt');
          const savePath = await pickSaveFilePath(safeName, [
            { name: '日志文件', extensions: ['log', 'txt', 'gz', 'zip'] },
          ]);
          if (isTauriRuntime() && savePath === null) return;
          const res = await downloadLogFile({
            app,
            centerFlag: row.instance.centerFlag,
            instance: row.instance.instance,
            path: row.entry.path,
            fileKey: row.entry.fileKey,
            savePath: savePath ?? undefined,
          });
          void refreshLogs();
          showToast(
            `分片下载完成：${res.fileName} (${formatByteSize(res.size)}) → ${res.savedPath}`
          );
        } catch (err) {
          showToast(`日志下载失败：${extractErrorMessage(err)}`, true);
        } finally {
          if (mountedRef.current) {
            setDownloadingKeys((prev) => {
              if (!prev.has(row.rowKey)) return prev;
              const next = new Set(prev);
              next.delete(row.rowKey);
              return next;
            });
          }
        }
      })();
    },
    [app, downloadingKeys, refreshLogs, showToast]
  );

  const columns = useMemo(
    () =>
      buildLogFileColumns({
        downloadingKeys,
        onEnterDir: handleEnterDir,
        onDownload: handleDownload,
      }),
    [downloadingKeys, handleDownload, handleEnterDir]
  );

  const breadcrumbItems = useMemo(
    () => [
      {
        title: (
          <a
            onClick={(e) => {
              e.preventDefault();
              setCurrentDir('');
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700 }}
          >
            <FolderOpen size={14} style={{ color: 'var(--accent)' }} />
            根目录 /
          </a>
        ),
      },
      ...breadcrumbs.map((crumb, idx) => ({
        title:
          idx === breadcrumbs.length - 1 ? (
            <span className="mono" style={{ fontWeight: 700, color: 'var(--ink)' }}>
              {crumb.name}
            </span>
          ) : (
            <a
              className="mono"
              onClick={(e) => {
                e.preventDefault();
                setCurrentDir(crumb.path);
              }}
            >
              {crumb.name}
            </a>
          ),
      })),
    ],
    [breadcrumbs]
  );

  const handleRowProps = useCallback(
    (row: FlatLogRow) => (row.entry.isDir ? DIR_ROW_PROPS : FILE_ROW_PROPS),
    [],
  );

  const handleRowClick = useCallback(
    (row: FlatLogRow) => {
      if (row.entry.isDir) handleEnterDir(row.entry);
    },
    [handleEnterDir],
  );

  const handleRowContextMenu = useCallback(
    (row: FlatLogRow, _idx: number, e: React.MouseEvent<HTMLElement>) => {
      const fullPath =
        row.entry.path || (currentDir ? `${currentDir}/${row.entry.name}` : row.entry.name);
      const isFilteredToPod = selectedInstanceKey === row.instance.uniqueKey;
      showContextMenu(e, [
        { type: 'header', label: `${row.entry.name} · [${row.instance.centerFlag || 'N'}]` },
        row.entry.isDir
          ? {
              key: 'enter-dir',
              label: '进入目录',
              icon: <ChevronRight size={13} />,
              onClick: () => handleEnterDir(row.entry),
            }
          : {
              key: 'download',
              label: '1.5MB 分片流式下载…',
              icon: <Download size={13} />,
              disabled: downloadingKeys.has(row.rowKey),
              onClick: () => handleDownload(row),
            },
        { type: 'divider' },
        {
          key: 'copy-name',
          label: row.entry.isDir ? '复制目录名' : '复制文件名',
          icon: <Copy size={13} />,
          onClick: () => copyText(row.entry.name, row.entry.isDir ? '目录名' : '文件名'),
        },
        {
          key: 'copy-path',
          label: '复制完整路径',
          icon: <Copy size={13} />,
          onClick: () => copyText(fullPath, '完整路径'),
        },
        {
          key: 'copy-pod',
          label: `复制 Pod 实例 (${row.podLabel})`,
          icon: <Copy size={13} />,
          onClick: () => copyText(row.podLabel, 'Pod 实例名'),
        },
        { type: 'divider' },
        {
          key: 'filter-pod',
          label: isFilteredToPod ? '取消 Pod 实例筛选' : '仅筛选此 Pod 实例',
          icon: <Filter size={13} />,
          onClick: () =>
            setSelectedInstanceKey(isFilteredToPod ? undefined : row.instance.uniqueKey),
        },
        {
          key: 'refresh',
          label: '刷新当前目录',
          icon: <RefreshCw size={13} />,
          onClick: () => void loadDirectory(app, currentDir),
        },
      ]);
    },
    [
      app,
      copyText,
      currentDir,
      downloadingKeys,
      handleDownload,
      handleEnterDir,
      loadDirectory,
      selectedInstanceKey,
      showContextMenu,
    ],
  );

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '14px 20px' }}>
      <div style={{ maxWidth: 1480, width: '100%', flex: 1, minHeight: 0, margin: '0 auto', display: 'flex', flexDirection: 'column' }}>
        <Card
          className="v4-card"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12, padding: 14, overflow: 'hidden' } }}
        >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', flexShrink: 0 }}>
              <Space size={10} wrap>
                <Segmented
                  value={app}
                  onChange={(val) => handleSwitchApp(val as LogAppKind)}
                  options={[
                    {
                      value: 'server',
                      label: (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Server size={13} />
                          服务 (npl-service)
                        </span>
                      ),
                    },
                    {
                      value: 'web',
                      label: (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Server size={13} />
                          前端 (npl-web)
                        </span>
                      ),
                    },
                  ]}
                />

                <Segmented
                  value={center}
                  onChange={(val) => {
                    setCenter(val as CenterFilter);
                    setSelectedInstanceKey(undefined);
                  }}
                  options={[
                    { label: '全部中心', value: 'ALL' },
                    { label: '中心 N', value: 'N' },
                    { label: '中心 Y', value: 'Y' },
                  ]}
                />

                <Select
                  showSearch
                  allowClear
                  style={{ minWidth: 260, maxWidth: 340 }}
                  value={selectedInstanceKey}
                  onChange={(val) => setSelectedInstanceKey(val)}
                  placeholder={`筛选 Pod / 实例（全部 ${visibleInstances.length} 个）`}
                  options={instanceSelectOptions}
                  filterOption={(input, option) =>
                    String((option as { searchText?: string })?.searchText ?? '').includes(
                      input.trim().toLowerCase()
                    )
                  }
                  notFoundContent="无匹配 Pod 实例"
                />
              </Space>

              <Space size={8} wrap>
                <Input.Search
                  allowClear
                  style={{ width: 240 }}
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="按 Pod、节点或日志名过滤…"
                />

                <Button
                  type="primary"
                  loading={loading}
                  icon={<RefreshCw size={13} />}
                  onClick={() => void loadDirectory(app, currentDir)}
                >
                  {hasLoaded ? '刷新日志' : '加载双中心日志'}
                </Button>
              </Space>
            </div>

            <div
              onContextMenu={(e) => {
                const parentPath =
                  breadcrumbs.length > 1
                    ? breadcrumbs[breadcrumbs.length - 2].path
                    : '';
                showContextMenu(e, [
                  { type: 'header', label: `当前目录：/${currentDir || ''}` },
                  {
                    key: 'parent',
                    label: '返回上一级目录',
                    icon: <ArrowUp size={13} />,
                    disabled: !currentDir,
                    onClick: () => setCurrentDir(parentPath),
                  },
                  {
                    key: 'root',
                    label: '返回根目录 /',
                    icon: <FolderOpen size={13} />,
                    disabled: !currentDir,
                    onClick: () => setCurrentDir(''),
                  },
                  { type: 'divider' },
                  {
                    key: 'copy-dir',
                    label: '复制当前目录路径',
                    icon: <Copy size={13} />,
                    onClick: () => copyText(`/${currentDir}`, '目录路径'),
                  },
                  {
                    key: 'refresh-dir',
                    label: '刷新当前目录',
                    icon: <RefreshCw size={13} />,
                    onClick: () => void loadDirectory(app, currentDir),
                  },
                ]);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                padding: '7px 12px',
                borderRadius: 9,
                background: 'var(--bg-subtle)',
                border: '1px solid var(--line)',
              }}
            >
              <Breadcrumb items={breadcrumbItems} />
              <Space size={6}>
                <Tag color="blue" className="mono" style={{ marginInlineEnd: 0 }}>
                  实例 {visibleInstances.length} 个
                </Tag>
                <Tag className="mono" style={{ marginInlineEnd: 0 }}>
                  共 {flatRows.length} 项 · 1.5MB 分片流式下载
                </Tag>
              </Space>
            </div>

            {failedInstances.length > 0 && (
              <Alert
                type="warning"
                showIcon
                closable
                title={`有 ${failedInstances.length} 个 Pod 实例拉取异常：${failedInstances
                  .slice(0, 4)
                  .map((i) => `[${i.centerFlag}] ${i.displayTitle || i.instance} (${i.message || i.status})`)
                  .join('；')}${failedInstances.length > 4 ? ' …' : ''}`}
              />
            )}

            {error && (
              <Alert
                type="error"
                showIcon
                closable={{ onClose: () => setError(null) }}
                title="获取双中心日志列表失败"
                description={<pre className="err-pre" style={{ marginTop: 6 }}>{error}</pre>}
              />
            )}

            <AppDataTable<FlatLogRow>
              flexFill
              minBodyHeight={160}
              loading={loading}
              rowKey="rowKey"
              columns={columns}
              dataSource={flatRows}
              pagination={LOG_TABLE_PAGINATION}
              scroll={LOG_TABLE_SCROLL}
              emptyText={
                hasLoaded
                  ? '当前目录暂无匹配的日志条目'
                  : '点击「加载双中心日志」并发拉取 N / Y 双中心文件列表'
              }
              onRow={handleRowProps}
              onRowClick={handleRowClick}
              onRowContextMenu={handleRowContextMenu}
            />
        </Card>
      </div>
    </div>
  );
};

export default LogFilesPage;
