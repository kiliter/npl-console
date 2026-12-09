import React from 'react';
import { Card, Space, Tabs, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ClipboardList, History } from 'lucide-react';
import { AppDataTable } from '../Table/AppDataTable';

export interface BatchFilterTagItem<FilterKey extends string = string> {
  key: FilterKey;
  label: string;
  count: number;
  color?: string;
}

export interface BatchQueueSidebarCardProps<
  OrderRecord extends object,
  HistoryRecord extends { id: number },
  FilterKey extends string = string,
> {
  sideTab: 'queue' | 'history';
  onChangeSideTab: (tab: 'queue' | 'history') => void;
  totalOrderCount: number;
  filteredOrders: OrderRecord[];
  orderRowKey: keyof OrderRecord & string;
  selectedOrderKey: string | null;
  queueColumns: ColumnsType<OrderRecord>;
  queueEmptyText: React.ReactNode;
  filterTags: ReadonlyArray<BatchFilterTagItem<FilterKey>>;
  activeFilter: FilterKey;
  onChangeFilter: (key: FilterKey) => void;
  onSelectOrder: (record: OrderRecord) => void;
  onOrderContextMenu?: (record: OrderRecord, event: React.MouseEvent<HTMLElement>) => void;
  historyRuns: HistoryRecord[];
  selectedHistoryRunId: number | null;
  historyColumns: ColumnsType<HistoryRecord>;
  historyEmptyText: React.ReactNode;
  onSelectHistoryRun: (run: HistoryRecord) => void;
  onHistoryContextMenu?: (run: HistoryRecord, event: React.MouseEvent<HTMLElement>) => void;
}

/**
 * 批量工作台左侧通用「当前队列 + 状态筛选 + SQLite 历史」固定表头表格卡片（供 BatchRepair 与 BatchCertPhoto 共用）。
 * 内部基于 AppDataTable flexFill 实现表头永久吸顶与表体内滚，彻底杜绝表头滚出视口与半行截断。
 */
export function BatchQueueSidebarCard<
  OrderRecord extends object,
  HistoryRecord extends { id: number },
  FilterKey extends string = string,
>({
  sideTab,
  onChangeSideTab,
  totalOrderCount,
  filteredOrders,
  orderRowKey,
  selectedOrderKey,
  queueColumns,
  queueEmptyText,
  filterTags,
  activeFilter,
  onChangeFilter,
  onSelectOrder,
  onOrderContextMenu,
  historyRuns,
  selectedHistoryRunId,
  historyColumns,
  historyEmptyText,
  onSelectHistoryRun,
  onHistoryContextMenu,
}: BatchQueueSidebarCardProps<OrderRecord, HistoryRecord, FilterKey>): React.ReactElement {
  return (
    <Card
      size="small"
      className="v4-card"
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      styles={{
        body: {
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          padding: '6px 10px 10px',
          overflow: 'hidden',
        },
      }}
    >
      <Tabs
        size="small"
        activeKey={sideTab}
        onChange={(key) => onChangeSideTab(key as 'queue' | 'history')}
        items={[
          {
            key: 'queue',
            label: (
              <Space size={4}>
                <ClipboardList size={13} />
                <span>当前队列 ({totalOrderCount})</span>
              </Space>
            ),
          },
          {
            key: 'history',
            label: (
              <Space size={4}>
                <History size={13} />
                <span>SQLite 历史 ({historyRuns.length})</span>
              </Space>
            ),
          },
        ]}
      />

      {sideTab === 'queue' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
          {totalOrderCount > 0 && (
            <Space size={[4, 5]} wrap style={{ flexShrink: 0 }}>
              {filterTags.map((ft) => {
                const active = activeFilter === ft.key;
                return (
                  <Tag
                    key={ft.key}
                    color={active ? ft.color || 'blue' : undefined}
                    style={{
                      cursor: 'pointer',
                      margin: 0,
                      fontWeight: active ? 700 : 500,
                      borderColor: active ? undefined : 'var(--line-strong)',
                    }}
                    onClick={() => onChangeFilter(ft.key)}
                  >
                    {ft.label} {ft.count}
                  </Tag>
                );
              })}
            </Space>
          )}

          <AppDataTable<OrderRecord>
            flexFill
            density="compact"
            rowKey={orderRowKey}
            selectedRowKey={selectedOrderKey}
            columns={queueColumns}
            dataSource={filteredOrders}
            emptyText={queueEmptyText}
            pagination={
              filteredOrders.length > 50
                ? {
                    defaultPageSize: 50,
                    showSizeChanger: true,
                    pageSizeOptions: [20, 50, 100, 200],
                    simple: false,
                    showTotal: (t) => `共 ${t} 笔`,
                  }
                : false
            }
            onRowClick={(record) => onSelectOrder(record)}
            onRowContextMenu={(record, _idx, e) => onOrderContextMenu?.(record, e)}
          />
        </div>
      ) : (
        <AppDataTable<HistoryRecord>
          flexFill
          density="compact"
          rowKey="id"
          selectedRowKey={selectedHistoryRunId}
          columns={historyColumns}
          dataSource={historyRuns}
          emptyText={historyEmptyText}
          pagination={
            historyRuns.length > 20
              ? {
                  defaultPageSize: 20,
                  simple: true,
                }
              : false
          }
          onRowClick={(run) => onSelectHistoryRun(run)}
          onRowContextMenu={(run, _idx, e) => onHistoryContextMenu?.(run, e)}
        />
      )}
    </Card>
  );
}
