import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Empty, Table, type TablePaginationConfig, type TableProps } from 'antd';

const APP_DATA_TABLE_CSS = `
.npl-app-table-fill {
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.npl-app-table-fill .ant-table-wrapper,
.npl-app-table-fill .ant-spin-nested-loading,
.npl-app-table-fill .ant-spin-container {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.npl-app-table-compact .ant-table-wrapper .ant-table-thead > tr > th {
  padding: 5px 7px !important;
  font-size: 11px !important;
  white-space: nowrap;
}
.npl-app-table-compact .ant-table-wrapper .ant-table-tbody > tr > td {
  padding: 5px 7px !important;
  font-size: 11.5px !important;
}
.npl-app-table-compact .ant-table-wrapper .ant-table-pagination.ant-pagination {
  margin: 7px 0 0 !important;
}
`;

let tableStyleInjected = false;
function ensureAppDataTableStyle(): void {
  if (tableStyleInjected || typeof document === 'undefined') return;
  const el = document.createElement('style');
  el.setAttribute('data-npl-app-table', '1');
  el.textContent = APP_DATA_TABLE_CSS;
  document.head.appendChild(el);
  tableStyleInjected = true;
}

export interface AppDataTableProps<RecordType extends object>
  extends Omit<TableProps<RecordType>, 'locale'> {
  /**
   * 开启后自动撑满父级 flex: 1 容器，通过 ResizeObserver 动态测量扣除表头与分页栏后的真实高度，
   * 自动注入 scroll.y 实现表头永久吸顶固定、仅表体内部滚动（彻底消除表头滚丢与内外双滚动条）。
   */
  flexFill?: boolean;
  /** 表格密度：compact 适用于左侧窄栏与底部监视器，default 适用于主工作区宽表 */
  density?: 'compact' | 'default';
  /** 当前选中行的 rowKey 值（匹配时自动高亮该行） */
  selectedRowKey?: React.Key | null;
  /** 空状态描述文案 */
  emptyText?: React.ReactNode;
  /** scroll.y 最小保底像素高度（默认 96） */
  minBodyHeight?: number;
  /** 单击行回调 */
  onRowClick?: (record: RecordType, index: number, event: React.MouseEvent<HTMLElement>) => void;
  /** 右键行回调 */
  onRowContextMenu?: (
    record: RecordType,
    index: number,
    event: React.MouseEvent<HTMLElement>,
  ) => void;
}

function resolveRecordKey<RecordType extends object>(
  record: RecordType,
  rowKey: TableProps<RecordType>['rowKey'],
  index: number,
): React.Key {
  if (typeof rowKey === 'function') {
    return rowKey(record, index);
  }
  if (typeof rowKey === 'string' && rowKey in record) {
    const val = (record as Record<string, unknown>)[rowKey];
    if (typeof val === 'string' || typeof val === 'number') return val;
  }
  if ('key' in record) {
    const val = (record as Record<string, unknown>).key;
    if (typeof val === 'string' || typeof val === 'number') return val;
  }
  return index;
}

/**
 * 全应用统一数据表格公共组件（供五表数据查、双中心日志、业务补传、接口监视器、批量修复队列/历史及上传核对统一复用）。
 */
export function AppDataTable<RecordType extends object>({
  flexFill = false,
  density = 'default',
  selectedRowKey,
  emptyText = '暂无数据',
  minBodyHeight = 96,
  onRowClick,
  onRowContextMenu,
  rowKey,
  rowClassName,
  onRow,
  scroll,
  size = 'small',
  pagination,
  className,
  dataSource,
  ...restProps
}: AppDataTableProps<RecordType>): React.ReactElement {
  useEffect(() => {
    ensureAppDataTableStyle();
  }, []);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [measuredBodyY, setMeasuredBodyY] = useState<number | undefined>(undefined);

  const measureBodyHeight = useCallback(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl || !flexFill) return;
    const wrapH = wrapEl.clientHeight;
    // Keep-Alive 隐藏态时忽略 0 尺寸，避免切回模块时高度闪烁塌陷
    if (wrapH <= 0) return;

    const headerEl =
      wrapEl.querySelector<HTMLElement>('.ant-table-header') ??
      wrapEl.querySelector<HTMLElement>('.ant-table-thead');
    const headerH = headerEl ? headerEl.getBoundingClientRect().height : 34;

    const pagEl = wrapEl.querySelector<HTMLElement>('.ant-table-pagination');
    let pagOuterH = 0;
    if (pagEl) {
      const rect = pagEl.getBoundingClientRect();
      if (rect.height > 0) {
        const cs = window.getComputedStyle(pagEl);
        pagOuterH =
          rect.height +
          (Number.parseFloat(cs.marginTop) || 0) +
          (Number.parseFloat(cs.marginBottom) || 0);
      }
    }

    const nextY = Math.max(minBodyHeight, Math.floor(wrapH - headerH - pagOuterH - 4));
    setMeasuredBodyY((prev) => (prev !== undefined && Math.abs(prev - nextY) < 2 ? prev : nextY));
  }, [flexFill, minBodyHeight]);

  const isPagDisabled = pagination === false;
  const pagObj = typeof pagination === 'object' && pagination !== null ? pagination : undefined;
  const pagCurrent = pagObj?.current;
  const pagPageSize = pagObj?.pageSize;
  const pagDefaultPageSize = pagObj?.defaultPageSize;
  const pagTotal = pagObj?.total;
  const pagSimple = Boolean(pagObj?.simple);
  const pagHideOnSinglePage = Boolean(pagObj?.hideOnSinglePage);
  const pagShowSizeChanger = pagObj?.showSizeChanger;
  const pagOnChange = pagObj?.onChange;
  const pagShowTotal = pagObj?.showTotal;
  const scrollX = scroll?.x;
  const scrollY = scroll?.y;
  const scrollToFirstRowOnChange = scroll?.scrollToFirstRowOnChange;

  useLayoutEffect(() => {
    if (!flexFill) return;
    measureBodyHeight();
  }, [
    flexFill,
    measureBodyHeight,
    dataSource?.length,
    isPagDisabled,
    pagCurrent,
    pagPageSize,
    pagDefaultPageSize,
    pagTotal,
    pagSimple,
    pagHideOnSinglePage,
    pagShowSizeChanger,
  ]);

  useEffect(() => {
    if (!flexFill) return;
    const wrapEl = wrapRef.current;
    if (!wrapEl || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measureBodyHeight();
      });
    });
    ro.observe(wrapEl);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [flexFill, measureBodyHeight]);

  const effectiveScroll = useMemo(() => {
    if (!flexFill) {
      if (scrollX === undefined && scrollY === undefined && scrollToFirstRowOnChange === undefined) {
        return undefined;
      }
      return {
        ...(scrollX !== undefined ? { x: scrollX } : undefined),
        ...(scrollY !== undefined ? { y: scrollY } : undefined),
        ...(scrollToFirstRowOnChange !== undefined ? { scrollToFirstRowOnChange } : undefined),
      };
    }
    return {
      ...(scrollX !== undefined ? { x: scrollX } : undefined),
      ...(scrollToFirstRowOnChange !== undefined ? { scrollToFirstRowOnChange } : undefined),
      y: scrollY ?? measuredBodyY ?? 220,
    };
  }, [flexFill, measuredBodyY, scrollX, scrollY, scrollToFirstRowOnChange]);

  const paginationRef = useRef(pagination);
  paginationRef.current = pagination;

  const mergedPagination = useMemo<false | TablePaginationConfig | undefined>(() => {
    if (isPagDisabled) return false;
    const currentPag = paginationRef.current;
    if (currentPag === undefined || currentPag === false) return undefined;
    return {
      size: 'small',
      ...currentPag,
    };
  }, [
    isPagDisabled,
    pagCurrent,
    pagPageSize,
    pagDefaultPageSize,
    pagTotal,
    pagSimple,
    pagHideOnSinglePage,
    pagShowSizeChanger,
    pagOnChange,
    pagShowTotal,
  ]);

  const mergedLocale = useMemo(
    () => ({
      emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />,
    }),
    [emptyText],
  );

  const mergedRowClassName = useCallback(
    (record: RecordType, index: number, indent: number): string => {
      const base =
        typeof rowClassName === 'function'
          ? rowClassName(record, index, indent)
          : rowClassName ?? '';
      if (selectedRowKey !== undefined && selectedRowKey !== null) {
        const key = resolveRecordKey(record, rowKey, index);
        if (key === selectedRowKey) {
          return base ? `${base} ant-table-row-selected` : 'ant-table-row-selected';
        }
      }
      return base;
    },
    [rowClassName, rowKey, selectedRowKey],
  );

  const mergedOnRow = useCallback(
    (record: RecordType, index?: number) => {
      const safeIdx = index ?? 0;
      const external = onRow ? onRow(record, safeIdx) : {};
      const interactive = Boolean(onRowClick || external.onClick);
      return {
        ...external,
        onClick: (e: React.MouseEvent<HTMLElement>) => {
          external.onClick?.(e);
          onRowClick?.(record, safeIdx, e);
        },
        onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
          external.onContextMenu?.(e);
          onRowContextMenu?.(record, safeIdx, e);
        },
        style: {
          ...(interactive ? { cursor: 'pointer' } : undefined),
          ...external.style,
        },
      };
    },
    [onRow, onRowClick, onRowContextMenu],
  );

  const tableNode = (
    <Table<RecordType>
      size={size}
      rowKey={rowKey}
      className={className}
      dataSource={dataSource}
      scroll={effectiveScroll}
      pagination={mergedPagination}
      locale={mergedLocale}
      rowClassName={mergedRowClassName}
      onRow={mergedOnRow}
      {...restProps}
    />
  );

  const wrapperCls = [
    flexFill ? 'npl-app-table-fill' : '',
    density === 'compact' ? 'npl-app-table-compact' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!wrapperCls) {
    return tableNode;
  }

  return (
    <div ref={wrapRef} className={wrapperCls}>
      {tableNode}
    </div>
  );
}
