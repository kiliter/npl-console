import React from 'react';
import { Button } from 'antd';
import { RefreshCw } from 'lucide-react';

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
}

export const MessageListSidebar: React.FC<MessageListSidebarProps> = React.memo(
  ({ items, activeId, loadingList, listError, onSelect, onRefresh }) => (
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
  )
);

MessageListSidebar.displayName = 'MessageListSidebar';
