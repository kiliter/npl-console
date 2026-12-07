import React from 'react';
import { Button, Tag, Tooltip, type TableColumnsType } from 'antd';
import { ChevronRight, Download, FileText, Folder } from 'lucide-react';
import { formatByteSize } from '../../lib/ipc';
import type { LogFileEntry, LogInstanceEntry } from '../../types/ipc';

export interface FlatLogRow {
  rowKey: string;
  instance: LogInstanceEntry;
  entry: LogFileEntry;
  podLabel: string;
}

export function fastStrCompare(a: string, b: string): number {
  return a > b ? 1 : a < b ? -1 : 0;
}

export function buildLogFileColumns(opts: {
  downloadingKeys: ReadonlySet<string>;
  onEnterDir: (entry: LogFileEntry) => void;
  onDownload: (row: FlatLogRow) => void;
}): TableColumnsType<FlatLogRow> {
  const { downloadingKeys, onEnterDir, onDownload } = opts;
  return [
    {
      title: '中心',
      key: 'center',
      width: 92,
      sorter: (a, b) => fastStrCompare(a.instance.centerFlag, b.instance.centerFlag),
      render: (_, row) => {
        const isCenterY = row.instance.centerFlag.toUpperCase() === 'Y';
        return (
          <Tag
            color={isCenterY ? 'purple' : 'blue'}
            className="mono"
            style={{ marginInlineEnd: 0 }}
          >
            中心 {row.instance.centerFlag || 'N'}
          </Tag>
        );
      },
    },
    {
      title: 'Pod / 实例',
      dataIndex: 'podLabel',
      key: 'podLabel',
      width: 230,
      ellipsis: { showTitle: false },
      sorter: (a, b) => fastStrCompare(a.podLabel, b.podLabel),
      render: (val: string, row) => (
        <Tooltip title={row.instance.host ? `${val} (${row.instance.host})` : val}>
          <span className="mono" style={{ fontSize: 12 }}>
            {val}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '文件 / 目录名',
      key: 'name',
      ellipsis: { showTitle: false },
      sorter: (a, b) => {
        if (a.entry.isDir !== b.entry.isDir) return a.entry.isDir ? -1 : 1;
        return fastStrCompare(a.entry.name, b.entry.name);
      },
      render: (_, row) => (
        <Tooltip title={row.entry.path || row.entry.name}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            {row.entry.isDir ? (
              <Folder size={15} style={{ color: 'var(--warn)', flexShrink: 0 }} />
            ) : (
              <FileText size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            )}
            <span
              className="mono"
              style={{
                fontWeight: 700,
                color: row.entry.isDir ? 'var(--accent)' : 'var(--ink)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {row.entry.name}
            </span>
          </div>
        </Tooltip>
      ),
    },
    {
      title: '体积',
      key: 'size',
      width: 108,
      sorter: (a, b) =>
        (a.entry.isDir ? -1 : a.entry.size) - (b.entry.isDir ? -1 : b.entry.size),
      render: (_, row) => (
        <span className="mono" style={{ fontSize: 12 }}>
          {row.entry.isDir ? '目录' : formatByteSize(row.entry.size)}
        </span>
      ),
    },
    {
      title: '最后更新',
      key: 'lastModified',
      width: 175,
      sorter: (a, b) => fastStrCompare(a.entry.lastModified || '', b.entry.lastModified || ''),
      render: (_, row) => (
        <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
          {row.entry.lastModified || '—'}
        </span>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 126,
      render: (_, row) => {
        const isDownloading = downloadingKeys.has(row.rowKey);
        return row.entry.isDir ? (
          <Button
            size="small"
            icon={<ChevronRight size={13} />}
            onClick={(e) => {
              e.stopPropagation();
              onEnterDir(row.entry);
            }}
          >
            进入目录
          </Button>
        ) : (
          <Button
            size="small"
            type="primary"
            ghost
            loading={isDownloading}
            icon={<Download size={13} />}
            onClick={(e) => {
              e.stopPropagation();
              onDownload(row);
            }}
          >
            {isDownloading ? '下载中' : '分片下载'}
          </Button>
        );
      },
    },
  ];
}
