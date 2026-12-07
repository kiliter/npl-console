import React, { useMemo } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import {
  Alert,
  Badge,
  Button,
  DatePicker,
  Empty,
  Input,
  Popover,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import {
  ArrowRight,
  CheckSquare,
  CloudUpload,
  Code2,
  Copy,
  Eye,
  History,
  PenTool,
  RefreshCw,
  Search,
  Square,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { ReuploadPreset, TableQueryPreset } from '../../store/appStore';
import type { JsonRecord, QueryHistoryEntry } from '../../types/ipc';

export type QueryField = 'caseNo' | 'phoneNo' | 'sysAccept';

const QUICK_MONTH_RANGES: Array<{ key: string; label: string; months: number }> = [
  { key: '3m', label: '近 3 个月', months: 3 },
  { key: '6m', label: '近 6 个月', months: 6 },
  { key: '1y', label: '近 1 年', months: 12 },
];

export function currentYearMonth(): string {
  return dayjs().format('YYYY-MM');
}

export function getRecentMonthsRange(months: number): { startMonth: string; endMonth: string } {
  const now = dayjs();
  return {
    startMonth: now.subtract(months - 1, 'month').format('YYYY-MM'),
    endMonth: now.format('YYYY-MM'),
  };
}

export function fieldLabel(field: QueryField): string {
  if (field === 'phoneNo') return '手机号';
  if (field === 'sysAccept') return '受理流水';
  return '单据号';
}

interface WorkOrderSidebarProps {
  field: QueryField;
  value: string;
  startMonth: string;
  endMonth: string;
  rangeMode: boolean;
  historyOpen: boolean;
  loading: boolean;
  works: JsonRecord[];
  failures: string[];
  activeCaseNo: string;
  pickedCases: string[];
  queryHistory: QueryHistoryEntry[];
  onFieldChange: (field: QueryField) => void;
  onValueChange: (val: string) => void;
  onStartMonthChange: (ym: string) => void;
  onEndMonthChange: (ym: string) => void;
  onRangeModeChange: (range: boolean) => void;
  onQuickRange: (months: number) => void;
  onHistoryOpenChange: (open: boolean) => void;
  onExecuteQuery: (forceRefresh?: boolean) => void;
  onApplyHistory: (entry: QueryHistoryEntry) => void;
  onDeleteHistory: (e: React.MouseEvent, id: number) => void;
  onSelectCase: (caseNo: string) => void;
  onTogglePickCase: (caseNo: string) => void;
  onClearPicked: () => void;
  onSendPickedToEditor: () => void;
  onCopyField: (label: string, val: unknown) => void;
  onSendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  onSendToReupload: (preset: ReuploadPreset) => void;
  onSendToTableQuery: (preset: TableQueryPreset) => void;
}

export const WorkOrderSidebar: React.FC<WorkOrderSidebarProps> = React.memo(
  ({
    field,
    value,
    startMonth,
    endMonth,
    rangeMode,
    historyOpen,
    loading,
    works,
    failures,
    activeCaseNo,
    pickedCases,
    queryHistory,
    onFieldChange,
    onValueChange,
    onStartMonthChange,
    onEndMonthChange,
    onRangeModeChange,
    onQuickRange,
    onHistoryOpenChange,
    onExecuteQuery,
    onApplyHistory,
    onDeleteHistory,
    onSelectCase,
    onTogglePickCase,
    onClearPicked,
    onSendPickedToEditor,
    onCopyField,
    onSendToEditor,
    onSendToReupload,
    onSendToTableQuery,
  }) => {
    const { showContextMenu } = useContextMenu();
    const historyColumns: TableColumnsType<QueryHistoryEntry> = useMemo(
      () => [
        {
          title: '类型',
          dataIndex: 'field',
          key: 'field',
          width: 72,
          render: (f: QueryField) => (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {fieldLabel(f)}
            </Tag>
          ),
        },
        {
          title: '查询值',
          dataIndex: 'value',
          key: 'value',
          ellipsis: true,
          render: (v: string) => (
            <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
              {v}
            </span>
          ),
        },
        {
          title: '月份/时间',
          key: 'period',
          width: 146,
          ellipsis: true,
          render: (_, h) => (
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              {h.field === 'caseNo'
                ? h.createdAt
                : `${h.startMonth}${h.rangeMode ? `~${h.endMonth}` : ''}`}
            </span>
          ),
        },
        {
          title: '',
          key: 'del',
          width: 36,
          align: 'center',
          render: (_, h) => (
            <Button
              size="small"
              type="text"
              danger
              icon={<Trash2 size={12} />}
              onClick={(e) => onDeleteHistory(e, h.id)}
            />
          ),
        },
      ],
      [onDeleteHistory]
    );

    const historyPopoverContent = (
      <div style={{ width: 450 }}>
        <Table<QueryHistoryEntry>
          size="small"
          rowKey="id"
          columns={historyColumns}
          dataSource={queryHistory}
          pagination={{ pageSize: 6, simple: true, size: 'small' }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 SQLite 查询历史" />
            ),
          }}
          onRow={(entry) => ({
            onClick: () => onApplyHistory(entry),
            onContextMenu: (e) =>
              showContextMenu(e, [
                { type: 'header', label: `${fieldLabel(entry.field)} · ${entry.value}` },
                {
                  key: 'run',
                  label: '立即重新查询',
                  icon: <Search size={13} />,
                  onClick: () => onApplyHistory(entry),
                },
                {
                  key: 'fill',
                  label: '仅填充到搜索框',
                  icon: <ArrowRight size={13} />,
                  onClick: () => {
                    onFieldChange(entry.field);
                    onValueChange(entry.value);
                    if (entry.startMonth) onStartMonthChange(entry.startMonth);
                    if (entry.endMonth) onEndMonthChange(entry.endMonth);
                    onRangeModeChange(entry.rangeMode);
                    onHistoryOpenChange(false);
                  },
                },
                {
                  key: 'copy',
                  label: `复制${fieldLabel(entry.field)}`,
                  icon: <Copy size={13} />,
                  onClick: () => onCopyField(fieldLabel(entry.field), entry.value),
                },
                { type: 'divider' },
                {
                  key: 'delete',
                  label: '删除该条历史',
                  icon: <Trash2 size={13} />,
                  danger: true,
                  onClick: () => onDeleteHistory(e, entry.id),
                },
              ]),
            style: { cursor: 'pointer' },
          })}
        />
      </div>
    );

    return (
      <aside className="work-sidebar">
        <div className="side-search">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Segmented
              size="small"
              block
              style={{ flex: 1 }}
              value={field}
              onChange={(val) => onFieldChange(val as QueryField)}
              options={[
                { label: '单据号', value: 'caseNo' },
                { label: '手机号', value: 'phoneNo' },
                { label: '受理流水', value: 'sysAccept' },
              ]}
            />
            <Popover
              open={historyOpen}
              onOpenChange={onHistoryOpenChange}
              trigger="click"
              placement="bottomLeft"
              title={
                <Space size={6}>
                  <History size={14} style={{ color: 'var(--accent)' }} />
                  <span>SQLite 查询历史（按首次时间倒排，点击即查）</span>
                </Space>
              }
              content={historyPopoverContent}
            >
              <Tooltip title="查询历史">
                <Badge count={queryHistory.length} size="small" overflowCount={99}>
                  <Button size="small" icon={<History size={13} />} />
                </Badge>
              </Tooltip>
            </Popover>
          </div>

          <Input.Search
            size="small"
            className="mono"
            allowClear
            value={value}
            onChange={(e) => onValueChange(e.target.value)}
            onSearch={() => onExecuteQuery(false)}
            enterButton="查询"
            loading={loading}
            placeholder={
              field === 'caseNo'
                ? '输入单据号 caseNo…'
                : field === 'phoneNo'
                  ? '输入手机号码 phoneNo…'
                  : '输入受理流水 sysAccept…'
            }
          />

          {field !== 'caseNo' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="pill-row">
                <Segmented
                  size="small"
                  value={rangeMode ? 'range' : 'single'}
                  onChange={(val) => {
                    const isRange = val === 'range';
                    onRangeModeChange(isRange);
                    if (!isRange) {
                      onEndMonthChange(startMonth);
                    }
                  }}
                  options={[
                    { label: '单月', value: 'single' },
                    { label: '跨月', value: 'range' },
                  ]}
                />
                {QUICK_MONTH_RANGES.map((preset) => {
                  const target = getRecentMonthsRange(preset.months);
                  const isActive =
                    rangeMode &&
                    startMonth === target.startMonth &&
                    endMonth === target.endMonth;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      className={`mini-pill ${isActive ? 'active' : ''}`}
                      onClick={() => onQuickRange(preset.months)}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {rangeMode ? (
                <DatePicker.RangePicker
                  size="small"
                  picker="month"
                  allowClear={false}
                  style={{ width: '100%' }}
                  value={[dayjs(startMonth, 'YYYY-MM'), dayjs(endMonth, 'YYYY-MM')]}
                  onChange={(dates: [Dayjs | null, Dayjs | null] | null) => {
                    if (dates && dates[0] && dates[1]) {
                      onStartMonthChange(dates[0].format('YYYY-MM'));
                      onEndMonthChange(dates[1].format('YYYY-MM'));
                    }
                  }}
                />
              ) : (
                <DatePicker
                  size="small"
                  picker="month"
                  allowClear={false}
                  style={{ width: '100%' }}
                  value={dayjs(startMonth, 'YYYY-MM')}
                  onChange={(d: Dayjs | null) => {
                    if (d) {
                      const ym = d.format('YYYY-MM');
                      onStartMonthChange(ym);
                      onEndMonthChange(ym);
                    }
                  }}
                />
              )}
            </div>
          )}

          {failures.length > 0 && (
            <Alert
              type="warning"
              showIcon
              closable
              style={{ padding: '4px 8px', fontSize: 11 }}
              title={`部分月份失败：${failures.join('；')}`}
            />
          )}
        </div>

        <div className="work-list-meta">
          <span>
            工单结果 <strong className="mono">{works.length}</strong> 份
            {pickedCases.length > 0 ? ` · 已勾选 ${pickedCases.length}/2` : ''}
          </span>
          <Space size={4}>
            {pickedCases.length > 0 && (
              <Button
                size="small"
                type="link"
                style={{ padding: 0, height: 18, fontSize: 11 }}
                onClick={onClearPicked}
              >
                清空勾选
              </Button>
            )}
            {works.length > 0 && (
              <Tooltip title="绕过缓存强制重新查询">
                <Button
                  size="small"
                  type="text"
                  loading={loading}
                  style={{ width: 22, height: 20, padding: 0 }}
                  icon={<RefreshCw size={11} />}
                  onClick={() => onExecuteQuery(true)}
                />
              </Tooltip>
            )}
          </Space>
        </div>

        <div className="work-list">
          {works.length === 0 ? (
            <div style={{ padding: '32px 12px', textAlign: 'center' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    输入单据号、手机号或受理流水查询；双选 2 单可一键送入「单据修复」
                  </span>
                }
              />
            </div>
          ) : (
            works.map((w, idx) => {
              const cNo = String(w.caseNo ?? '').trim();
              const isSelected = activeCaseNo === cNo;
              const isPicked = pickedCases.includes(cNo);
              const regionCode = String(w.regionCode ?? '').trim();
              const regionName = String(w.regionName ?? '').trim();
              const opTime = String(w.opTime ?? w.createTime ?? '').trim();
              const ext8 =
                w.ext8 !== undefined && w.ext8 !== null && w.ext8 !== '' ? String(w.ext8) : '0';
              const bizName = String(w.bizName ?? w.busiName ?? '').trim();
              const statusText = String(w.status ?? w.woState ?? '').trim();
              const opMonth = String(w.opMonth ?? '').trim();

              const phoneNo = String(w.phoneNo ?? '').trim();
              const sysAccept = String(w.sysAccept ?? '').trim();
              const crmId = String(w.crmId ?? w.sysAccept ?? '').trim();

              return (
                <div
                  key={cNo || `work-${idx}`}
                  className={`w-card ${isSelected ? 'active' : ''}`}
                  onClick={() => onSelectCase(cNo)}
                  onContextMenu={(e) => {
                    if (cNo) onSelectCase(cNo);
                    showContextMenu(e, [
                      { type: 'header', label: cNo ? `工单 ${cNo}` : '工单记录' },
                      {
                        key: 'select',
                        label: '查看工单详情',
                        icon: <Eye size={13} />,
                        onClick: () => onSelectCase(cNo),
                      },
                      {
                        key: 'toggle-pick',
                        label: isPicked ? '取消勾选双单据比对' : '勾选用于双单据比对修复',
                        icon: isPicked ? <CheckSquare size={13} /> : <Square size={13} />,
                        disabled: !cNo,
                        onClick: () => onTogglePickCase(cNo),
                      },
                      pickedCases.length === 2
                        ? {
                            key: 'send-picked',
                            label: '将已双选的 2 单送入双单据修复',
                            icon: <PenTool size={13} />,
                            onClick: onSendPickedToEditor,
                          }
                        : null,
                      { type: 'divider' },
                      {
                        key: 'copy-case',
                        label: '复制单据号 (caseNo)',
                        icon: <Copy size={13} />,
                        disabled: !cNo,
                        onClick: () => onCopyField('单据号', cNo),
                      },
                      phoneNo
                        ? {
                            key: 'copy-phone',
                            label: `复制手机号 (${phoneNo})`,
                            icon: <Copy size={13} />,
                            onClick: () => onCopyField('手机号', phoneNo),
                          }
                        : null,
                      sysAccept
                        ? {
                            key: 'copy-accept',
                            label: '复制受理流水 (sysAccept)',
                            icon: <Copy size={13} />,
                            onClick: () => onCopyField('受理流水', sysAccept),
                          }
                        : null,
                      {
                        key: 'copy-json',
                        label: '复制完整工单 JSON',
                        icon: <Code2 size={13} />,
                        onClick: () => onCopyField('工单 JSON', JSON.stringify(w, null, 2)),
                      },
                      { type: 'divider' },
                      {
                        key: 'as-old-editor',
                        label: '作为老单载入「单据修复」',
                        icon: <PenTool size={13} />,
                        disabled: !cNo,
                        onClick: () => onSendToEditor(cNo, ''),
                      },
                      {
                        key: 'as-new-editor',
                        label: '作为新单载入「单据修复」',
                        icon: <PenTool size={13} />,
                        disabled: !cNo,
                        onClick: () => onSendToEditor('', cNo),
                      },
                      {
                        key: 'to-tables',
                        label: '在「五表数据查」中检索此单',
                        icon: <Table2 size={13} />,
                        disabled: !cNo,
                        onClick: () =>
                          onSendToTableQuery({
                            table: 'woinfo',
                            caseNo: cNo,
                            opMonth: opMonth || undefined,
                            autoRun: true,
                          }),
                      },
                      {
                        key: 'to-reupload',
                        label: '携参跳转「业务补传中心」',
                        icon: <CloudUpload size={13} />,
                        onClick: () =>
                          onSendToReupload({
                            region: regionCode || undefined,
                            crmId: crmId || undefined,
                          }),
                      },
                    ]);
                  }}
                >
                  <div className="w-card-hd">
                    <input
                      type="checkbox"
                      className="w-check"
                      checked={isPicked}
                      title="勾选两份工单送入双单据修复"
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => onTogglePickCase(cNo)}
                    />
                    <span className="w-case">{cNo || '—'}</span>
                  </div>

                  <div className="w-meta">
                    <span>
                      {regionCode ? `地市 ${regionCode}` : '地市 —'}
                      {regionName ? ` · ${regionName}` : ''}
                    </span>
                    <span className="mono">{opTime ? opTime.slice(0, 16) : opMonth || '—'}</span>
                  </div>

                  <div className="w-tags">
                    {statusText && <span className="badge ok">{statusText}</span>}
                    {opMonth && <span className="badge mono">{opMonth}</span>}
                    <span className="badge mono">ext8={ext8}</span>
                    {bizName && (
                      <span
                        className="badge"
                        title={bizName}
                        style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis' }}
                      >
                        {bizName}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {pickedCases.length === 2 && (
          <div className="pair-dock">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)' }}>
                已双选 2 单
              </span>
              <Tooltip title="清空双选">
                <Button
                  size="small"
                  type="text"
                  icon={<X size={12} />}
                  style={{ width: 20, height: 20, padding: 0 }}
                  onClick={onClearPicked}
                />
              </Tooltip>
            </div>
            <Button
              size="small"
              type="primary"
              icon={<ArrowRight size={13} />}
              onClick={onSendPickedToEditor}
            >
              送入双单据修复
            </Button>
          </div>
        )}
      </aside>
    );
  }
);

WorkOrderSidebar.displayName = 'WorkOrderSidebar';
