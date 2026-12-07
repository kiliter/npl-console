import React from 'react';
import { Button } from 'antd';
import { Copy, Download, Eye, RefreshCw } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';

export interface MessageDescriptor {
  id: string;
  name: string;
  fileName: string;
  tag: string;
  kind: 'obs' | 'full';
}

interface MessageListSidebarProps {
  items: MessageDescriptor[];
  activeId: string | undefined;
  loadingList: boolean;
  listError: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
  onReloadItem: (item: MessageDescriptor) => void;
  onSaveItem: (item: MessageDescriptor) => void;
  onCopyText: (text: string, label: string) => void;
}

export const MessageListSidebar: React.FC<MessageListSidebarProps> = React.memo(
  ({
    items,
    activeId,
    loadingList,
    listError,
    onSelect,
    onRefresh,
    onReloadItem,
    onSaveItem,
    onCopyText,
  }) => {
    const { showContextMenu } = useContextMenu();

    return (
    <div className="msg-list">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 4,
          padding: '0 2px',
        }}
      >
        <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-2)' }}>
          报文清单 ({items.length})
        </span>
        <Button
          size="small"
          type="text"
          loading={loadingList}
          icon={<RefreshCw size={12} />}
          onClick={onRefresh}
        />
      </div>

      {listError && (
        <div className="err-panel" style={{ padding: 7, fontSize: 11 }}>
          查询 WO_BIZ_INFO 失败：{listError}
        </div>
      )}

      {items.map((item) => {
        const isActive = activeId === item.id;
        return (
          <div
            key={item.id}
            className={`msg-item ${isActive ? 'active' : ''}`}
            onClick={() => onSelect(item.id)}
            onContextMenu={(e) => {
              onSelect(item.id);
              showContextMenu(e, [
                { type: 'header', label: item.name },
                {
                  key: 'open',
                  label: '查看此报文',
                  icon: <Eye size={13} />,
                  onClick: () => onSelect(item.id),
                },
                {
                  key: 'reload',
                  label: '重新从远端加载',
                  icon: <RefreshCw size={13} />,
                  onClick: () => onReloadItem(item),
                },
                { type: 'divider' },
                {
                  key: 'copy-name',
                  label: '复制报文文件名',
                  icon: <Copy size={13} />,
                  onClick: () => onCopyText(item.fileName, '报文文件名'),
                },
                {
                  key: 'save',
                  label: '保存此报文到本地…',
                  icon: <Download size={13} />,
                  onClick: () => onSaveItem(item),
                },
                { type: 'divider' },
                {
                  key: 'refresh-list',
                  label: '刷新报文清单',
                  icon: <RefreshCw size={13} />,
                  onClick: onRefresh,
                },
              ]);
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--ink)' }}>
                {item.name}
              </span>
              <span className="badge accent">{item.tag}</span>
            </div>
            <div
              className="mono"
              style={{
                fontSize: 10.5,
                color: 'var(--muted)',
                marginTop: 3,
                wordBreak: 'break-all',
              }}
            >
              {item.fileName}
            </div>
          </div>
        );
      })}
    </div>
    );
  }
);

MessageListSidebar.displayName = 'MessageListSidebar';
