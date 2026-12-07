import React from 'react';
import { Tooltip } from 'antd';
import { ChevronDown, ChevronRight, Copy, Crosshair } from 'lucide-react';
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
  }) => {
    const indentPx = Math.min(depth, 12) * 16 + 8;
    const embedded = node.embeddedFormat;

    return (
      <div
        className={`msg-tree-row ${isMatched ? 'matched' : ''}`}
        style={{ paddingLeft: indentPx }}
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
