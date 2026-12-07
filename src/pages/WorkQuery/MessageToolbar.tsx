import React from 'react';
import { Button, Input, Segmented, Select, Space, Switch, Tag, Tooltip } from 'antd';
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  Download,
  KeyRound,
  Layers,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { MessageFormat, ParseMode } from './messageParser';

export interface FocusFrame {
  name: string;
  path: string;
  value: unknown;
}

export type MessageViewMode = 'tree' | 'formatted' | 'raw';

interface MessageToolbarProps {
  focusStack: FocusFrame[];
  docFormat: MessageFormat;
  docStructured: boolean;
  docSource: string;
  docError?: string;
  parseMode: ParseMode;
  effectiveViewMode: MessageViewMode;
  keySearch: string;
  valueSearch: string;
  onlyMatchedPaths: boolean;
  collapseAll: boolean;
  hasTreeQuery: boolean;
  treeMatchedCount: number;
  textMatchCount: number;
  canReload: boolean;
  reloading: boolean;
  onJumpToFrame: (idx: number) => void;
  onParseModeChange: (mode: ParseMode) => void;
  onViewModeChange: (mode: MessageViewMode) => void;
  onKeySearchChange: (val: string) => void;
  onValueSearchChange: (val: string) => void;
  onOnlyMatchedChange: (val: boolean) => void;
  onToggleAllCollapse: () => void;
  onCopyCurrent: () => void;
  onSaveCurrent: () => void;
  onReloadCurrent: () => void;
}

export const MessageToolbar: React.FC<MessageToolbarProps> = React.memo(
  ({
    focusStack,
    docFormat,
    docStructured,
    docSource,
    docError,
    parseMode,
    effectiveViewMode,
    keySearch,
    valueSearch,
    onlyMatchedPaths,
    collapseAll,
    hasTreeQuery,
    treeMatchedCount,
    textMatchCount,
    canReload,
    reloading,
    onJumpToFrame,
    onParseModeChange,
    onViewModeChange,
    onKeySearchChange,
    onValueSearchChange,
    onOnlyMatchedChange,
    onToggleAllCollapse,
    onCopyCurrent,
    onSaveCurrent,
    onReloadCurrent,
  }) => (
    <>
      <div className="msg-focus-bar">
        <Tooltip title="返回上一专注层">
          <Button
            size="small"
            disabled={focusStack.length <= 1}
            icon={<ArrowLeft size={13} />}
            onClick={() => onJumpToFrame(focusStack.length - 2)}
          >
            返回
          </Button>
        </Tooltip>

        <Layers size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />

        <div className="msg-crumbs">
          {focusStack.map((frame, idx) => {
            const isCurrent = idx === focusStack.length - 1;
            return (
              <React.Fragment key={`${idx}-${frame.path}`}>
                {idx > 0 && (
                  <ChevronRight size={13} style={{ color: 'var(--faint)', flexShrink: 0 }} />
                )}
                <button
                  type="button"
                  disabled={isCurrent}
                  className={`msg-crumb-btn ${isCurrent ? 'current' : ''}`}
                  onClick={() => onJumpToFrame(idx)}
                >
                  {frame.name}
                </button>
              </React.Fragment>
            );
          })}
        </div>

        <Space size={6} style={{ flexShrink: 0 }}>
          <Tag
            color={docFormat === 'json' ? 'blue' : docFormat === 'xml' ? 'purple' : 'default'}
            className="mono"
            style={{ margin: 0, fontWeight: 700 }}
          >
            {docFormat.toUpperCase()}
          </Tag>

          <Select<ParseMode>
            size="small"
            value={parseMode}
            style={{ width: 88 }}
            onChange={onParseModeChange}
            options={[
              { value: 'auto', label: '自动识别' },
              { value: 'json', label: 'JSON' },
              { value: 'xml', label: 'XML' },
              { value: 'text', label: '纯文本' },
            ]}
          />

          <Segmented
            size="small"
            value={effectiveViewMode}
            onChange={(val) => onViewModeChange(val as MessageViewMode)}
            options={[
              { label: '结构树', value: 'tree', disabled: !docStructured },
              { label: '格式化', value: 'formatted' },
              { label: '原始文本', value: 'raw' },
            ]}
          />

          <Tooltip title="复制当前专注层内容">
            <Button
              size="small"
              disabled={!docSource}
              icon={<Copy size={12} />}
              onClick={onCopyCurrent}
            >
              复制
            </Button>
          </Tooltip>

          <Tooltip title="保存当前专注层为文件">
            <Button
              size="small"
              disabled={!docSource}
              icon={<Download size={12} />}
              onClick={onSaveCurrent}
            />
          </Tooltip>

          <Tooltip title="重新拉取该报文">
            <Button
              size="small"
              loading={reloading}
              disabled={!canReload}
              icon={<RefreshCw size={12} />}
              onClick={onReloadCurrent}
            />
          </Tooltip>
        </Space>
      </div>

      <div className="msg-toolbar">
        <Space size={8} wrap>
          <Input
            size="small"
            allowClear
            className="mono"
            style={{ width: 228 }}
            disabled={!docStructured || effectiveViewMode !== 'tree'}
            prefix={<KeyRound size={13} style={{ color: 'var(--accent)' }} />}
            value={keySearch}
            onChange={(e) => onKeySearchChange(e.target.value)}
            placeholder="模糊搜索 Key（如 picseq / sign）…"
          />

          <Input
            size="small"
            allowClear
            className="mono"
            style={{ width: 218 }}
            prefix={<Search size={13} style={{ color: 'var(--muted)' }} />}
            value={valueSearch}
            onChange={(e) => onValueSearchChange(e.target.value)}
            placeholder={
              effectiveViewMode === 'tree' ? '搜索字段值关键字…' : '全文关键词搜索并高亮…'
            }
          />

          {effectiveViewMode === 'tree' && hasTreeQuery && (
            <Space size={6}>
              <Tag
                color={treeMatchedCount > 0 ? 'success' : 'warning'}
                className="mono"
                style={{ margin: 0 }}
              >
                命中 {treeMatchedCount} 项
              </Tag>
              <span
                style={{
                  fontSize: 11.5,
                  color: 'var(--muted)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                仅看命中路径
                <Switch
                  size="small"
                  checked={onlyMatchedPaths}
                  onChange={onOnlyMatchedChange}
                />
              </span>
            </Space>
          )}

          {effectiveViewMode !== 'tree' && valueSearch.trim() && (
            <Tag color="blue" className="mono" style={{ margin: 0 }}>
              全文匹配 {textMatchCount} 处
            </Tag>
          )}
        </Space>

        {effectiveViewMode === 'tree' && docStructured && (
          <Space size={6}>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>
              点击行右侧「专注」可逐层剥壳进入嵌套对象或内嵌 JSON/XML
            </span>
            <Button size="small" onClick={onToggleAllCollapse}>
              {collapseAll ? '全部展开' : '全部折叠'}
            </Button>
          </Space>
        )}
      </div>

      {docError && (
        <div
          style={{
            padding: '5px 12px',
            background: 'var(--warn-soft)',
            borderBottom: '1px solid var(--warn-border)',
            color: 'var(--warn)',
            fontSize: 11.5,
          }}
        >
          {docError}
        </div>
      )}
    </>
  )
);

MessageToolbar.displayName = 'MessageToolbar';
