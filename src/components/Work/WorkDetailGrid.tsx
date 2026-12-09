import React, { useMemo, useState } from 'react';
import { Descriptions, Empty, Space, Switch, Tag, Tooltip } from 'antd';
import { Check, Copy } from 'lucide-react';
import type { JsonRecord } from '../../types/ipc';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';

export interface CoreWorkFieldDef {
  key: string;
  altKeys?: string[];
  label: string;
  mono?: boolean;
}

export const CORE_WORK_FIELDS: readonly CoreWorkFieldDef[] = [
  { key: 'caseNo', label: '单据号', mono: true },
  { key: 'sysAccept', label: '受理流水', mono: true },
  { key: 'crmId', label: 'CRM 单号', mono: true },
  { key: 'phoneNo', label: '手机号码', mono: true },
  { key: 'custName', label: '客户姓名' },
  { key: 'opMonth', label: '受理月份', mono: true },
  { key: 'opTime', altKeys: ['createTime'], label: '受理时间', mono: true },
  { key: 'bizName', altKeys: ['busiName'], label: '业务名称' },
  { key: 'regionCode', altKeys: ['regionName'], label: '地市编码', mono: true },
  { key: 'channelId', altKeys: ['channelCode'], label: '渠道编码', mono: true },
  { key: 'loginNo', label: '操作工号', mono: true },
  { key: 'status', altKeys: ['woState'], label: '状态', mono: true },
  { key: 'ext8', label: 'OBS 分片 ext8', mono: true },
  { key: 'ext7', label: '扩展字段 ext7', mono: true },
];

export const CORE_WORK_KEY_SET: ReadonlySet<string> = new Set<string>(
  CORE_WORK_FIELDS.flatMap((f) => [f.key, ...(f.altKeys ?? [])]),
);

export function formatWorkFieldValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val).trim();
}

export function resolveCoreWorkFieldValue(work: JsonRecord, def: CoreWorkFieldDef): string {
  const direct = formatWorkFieldValue(work[def.key]);
  if (direct) return direct;
  if (def.altKeys) {
    for (const k of def.altKeys) {
      const alt = formatWorkFieldValue(work[k]);
      if (alt) return alt;
    }
  }
  return '';
}

export interface WorkDocMetaSummary {
  bucketName: string;
  objectName: string;
  pageCount: number;
  fileSize: number;
  signCount?: number;
  picCount?: number;
}

export interface WorkDetailGridProps {
  work: JsonRecord | null | undefined;
  doc?: WorkDocMetaSummary | null;
  roleTag?: { label: string; color: string };
  showToast: (msg: string, isError?: boolean) => void;
}

/**
 * 通用工单核心字段 + 全部扩展字段键值详情网格（支持点击一键复制与空字段折叠）。
 */
export const WorkDetailGrid: React.FC<WorkDetailGridProps> = React.memo(
  ({ work, doc, roleTag, showToast }) => {
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [showEmptyExt, setShowEmptyExt] = useState(false);

    const extraEntries = useMemo(() => {
      if (!work) return [];
      return Object.keys(work)
        .filter((k) => !CORE_WORK_KEY_SET.has(k))
        .sort((a, b) => a.localeCompare(b))
        .map((k) => ({ key: k, value: formatWorkFieldValue(work[k]) }))
        .filter((entry) => showEmptyExt || entry.value.length > 0);
    }, [work, showEmptyExt]);

    if (!work) {
      return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无单据详情数据" />;
    }

    const handleCopyValue = (fieldKey: string, label: string, value: string) => {
      if (!value) return;
      void copyTextToClipboard(value)
        .then(() => {
          setCopiedKey(fieldKey);
          showToast(`已复制 ${label}：${value.length > 48 ? `${value.slice(0, 48)}…` : value}`);
          window.setTimeout(() => {
            setCopiedKey((prev) => (prev === fieldKey ? null : prev));
          }, 1200);
        })
        .catch(() => showToast(`复制 ${label} 失败`, true));
    };

    const renderClickableVal = (fieldKey: string, label: string, val: string, mono?: boolean) => {
      if (!val) {
        return <span style={{ color: 'var(--muted)' }}>—</span>;
      }
      const isCopied = copiedKey === fieldKey;
      return (
        <Tooltip title="点击复制字段值">
          <span
            onClick={() => handleCopyValue(fieldKey, label, val)}
            className={mono ? 'mono' : undefined}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              wordBreak: 'break-all',
              color: isCopied ? '#059669' : 'var(--ink)',
              transition: 'color 0.15s',
            }}
          >
            <span>{val}</span>
            {isCopied ? (
              <Check size={11} style={{ flexShrink: 0, color: '#059669' }} />
            ) : (
              <Copy size={11} style={{ flexShrink: 0, opacity: 0.45 }} />
            )}
          </span>
        </Tooltip>
      );
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {doc && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 7,
              background: 'var(--bg-subtle)',
              border: '1px solid var(--line)',
            }}
          >
            <Space size={6} wrap>
              {roleTag && (
                <Tag color={roleTag.color} style={{ margin: 0, fontWeight: 700 }}>
                  {roleTag.label}
                </Tag>
              )}
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                OBS：{doc.bucketName} / {doc.objectName}
              </span>
            </Space>
            <Space size={5} wrap>
              <Tag className="mono" style={{ margin: 0 }}>
                {doc.pageCount} 页 · {formatByteSize(doc.fileSize)}
              </Tag>
              {typeof doc.signCount === 'number' && (
                <Tag color="blue" className="mono" style={{ margin: 0 }}>
                  签字 {doc.signCount}
                </Tag>
              )}
              {typeof doc.picCount === 'number' && (
                <Tag className="mono" style={{ margin: 0 }}>
                  图片 {doc.picCount}
                </Tag>
              )}
            </Space>
          </div>
        )}

        <div>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
            核心工单字段（点击任意值复制）
          </div>
          <Descriptions
            bordered
            size="small"
            column={2}
            styles={{
              label: { width: 118, padding: '5px 8px', fontSize: 11.5, background: 'var(--bg-subtle)' },
              content: { padding: '5px 8px', fontSize: 11.5 },
            }}
            items={CORE_WORK_FIELDS.map((def) => {
              const val = resolveCoreWorkFieldValue(work, def);
              return {
                key: def.key,
                label: (
                  <Tooltip title={def.key}>
                    <span>{def.label}</span>
                  </Tooltip>
                ),
                children: renderClickableVal(def.key, def.label, val, def.mono),
              };
            })}
          />
        </div>

        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 5,
            }}
          >
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              全部扩展字段 ({extraEntries.length})
            </span>
            <Space size={5}>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>显示空字段</span>
              <Switch size="small" checked={showEmptyExt} onChange={setShowEmptyExt} />
            </Space>
          </div>
          {extraEntries.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--muted)', padding: '6px 0' }}>
              暂无其他非空扩展字段
            </div>
          ) : (
            <Descriptions
              bordered
              size="small"
              column={2}
              styles={{
                label: { width: 138, padding: '4px 8px', fontSize: 11, background: 'var(--bg-subtle)' },
                content: { padding: '4px 8px', fontSize: 11 },
              }}
              items={extraEntries.map((entry) => ({
                key: entry.key,
                label: <span className="mono">{entry.key}</span>,
                children: renderClickableVal(`ext:${entry.key}`, entry.key, entry.value, true),
              }))}
            />
          )}
        </div>
      </div>
    );
  },
);
WorkDetailGrid.displayName = 'WorkDetailGrid';
