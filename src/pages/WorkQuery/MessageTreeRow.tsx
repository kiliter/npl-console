import React from 'react';
import { Tooltip } from 'antd';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Filter,
  GitBranch,
  Search,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { highlightTextHtml } from '../../lib/ipc';
import { highlightFuzzyKeyHtml, type MessageNode } from './messageParser';

interface MessageTreeRowProps {
  node: MessageNode;
  depth: number;
  expanded: boolean;
  isMatched: boolean;
  hasQuery: boolean;
  keySearch: string;
  valueSearch: string;
  onToggleBranch: (path: string, currentlyExpanded: boolean) => void;
  onCopy: (text: string, label: string) => void;
  onFocus: (node: MessageNode) => void;
  onFilterByKey: (key: string) => void;
  onFilterByValue: (val: string) => void;
}

export const MessageTreeRow: React.FC<MessageTreeRowProps> = React.memo(
  ({
    node,
    depth,
    expanded,
    isMatched,
    hasQuery,
    keySearch,
    valueSearch,
    onToggleBranch,
    onCopy,
    onFocus,
    onFilterByKey,
    onFilterByValue,
  }) => {
    const { showContextMenu } = useContextMenu();
    const indentPx = Math.min(depth, 12) * 16 + 8;
    const embedded = node.embeddedFormat;

    return (
      <div
        className={`msg-tree-row ${isMatched ? 'matched' : ''}`}
        style={{ paddingLeft: indentPx }}
        onContextMenu={(e) => {
          const leafVal = !node.isBranch ? node.source : '';
          showContextMenu(e, [
            {
              type: 'header',
              label: `${node.name}${embedded ? ` (内嵌 ${embedded.toUpperCase()})` : ''}`,
            },
            node.canFocus
              ? {
                  key: 'focus',
                  label: embedded
                    ? `剥壳解析内嵌 ${embedded.toUpperCase()} 并专注进入`
                    : `专注进入「${node.name}」`,
                  icon: <Crosshair size={13} />,
                  onClick: () => onFocus(node),
                }
              : null,
            node.isBranch
              ? {
                  key: 'toggle',
                  label: expanded ? '折叠此分支' : '展开此分支',
                  icon: expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />,
                  onClick: () => onToggleBranch(node.path, expanded),
                }
              : null,
            node.canFocus || node.isBranch ? { type: 'divider' } : null,
            {
              key: 'copy-val',
              label: '复制字段值',
              icon: <Copy size={13} />,
              onClick: () => onCopy(node.source, `字段 ${node.name}`),
            },
            {
              key: 'copy-key',
              label: '复制字段名 (Key)',
              icon: <Copy size={13} />,
              onClick: () => onCopy(node.name, '字段名'),
            },
            {
              key: 'copy-kv',
              label: '复制「Key: Value」',
              icon: <Copy size={13} />,
              onClick: () => onCopy(`${node.name}: ${node.source}`, `字段 ${node.name}`),
            },
            node.displayPath
              ? {
                  key: 'copy-path',
                  label: '复制节点完整路径',
                  icon: <GitBranch size={13} />,
                  onClick: () => onCopy(node.displayPath, '节点路径'),
                }
              : null,
            { type: 'divider' },
            {
              key: 'filter-key',
              label: `按 Key「${node.name}」筛选`,
              icon: <Filter size={13} />,
              onClick: () => onFilterByKey(node.name),
            },
            leafVal && leafVal.length <= 64
              ? {
                  key: 'filter-val',
                  label: `按字段值筛选`,
                  icon: <Search size={13} />,
                  onClick: () => onFilterByValue(leafVal),
                }
              : null,
          ]);
        }}
      >
        {node.isBranch ? (
          <button
            type="button"
            className="msg-tree-toggle"
            title={expanded ? '折叠' : '展开'}
            onClick={() => onToggleBranch(node.path, expanded)}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        ) : (
          <span
            style={{
              width: 20,
              textAlign: 'center',
              color: 'var(--faint)',
              fontSize: 10,
              flexShrink: 0,
            }}
          >
            •
          </span>
        )}

        <div className="msg-tree-main">
          <span
            className="msg-tree-key"
            dangerouslySetInnerHTML={{
              __html: highlightFuzzyKeyHtml(node.name, keySearch),
            }}
          />

          {embedded && <span className="msg-embed-tag">内嵌 {embedded.toUpperCase()}</span>}

          <span
            className={`msg-tree-val val-${node.valueType}`}
            dangerouslySetInnerHTML={{
              __html: highlightTextHtml(node.summary, valueSearch),
            }}
          />

          {hasQuery && isMatched && node.displayPath && (
            <span className="msg-tree-path">({node.displayPath})</span>
          )}
        </div>

        <div className="msg-tree-actions">
          <Tooltip title="复制该字段值">
            <button
              type="button"
              className="msg-tree-toggle"
              onClick={() => onCopy(node.source, `字段 ${node.name}`)}
            >
              <Copy size={12} />
            </button>
          </Tooltip>

          {node.canFocus && (
            <button
              type="button"
              className="msg-focus-btn"
              title={
                embedded
                  ? `剥壳解析内嵌 ${embedded.toUpperCase()} 并专注进入`
                  : `专注进入 ${node.name}`
              }
              onClick={() => onFocus(node)}
            >
              <Crosshair size={11} />
              专注
            </button>
          )}
        </div>
      </div>
    );
  }
);

MessageTreeRow.displayName = 'MessageTreeRow';
