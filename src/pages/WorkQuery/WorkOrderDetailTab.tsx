import React, { useMemo } from 'react';
import { Input, Space, Tag, Tooltip } from 'antd';
import { Clock, Code2, Copy, FileText, HardDrive, Search, Shield, Table2 } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { TableQueryPreset } from '../../store/appStore';
import { highlightTextHtml } from '../../lib/ipc';
import type { JsonRecord } from '../../types/ipc';
import type { QueryField } from './WorkOrderSidebar';

const PRIMARY_DETAIL_KEYS = new Set([
  'caseNo',
  'sysAccept',
  'phoneNo',
  'custName',
  'opMonth',
  'opTime',
  'createTime',
  'bizName',
  'busiName',
  'regionCode',
  'regionName',
  'channelId',
  'channelCode',
  'loginNo',
  'status',
  'woState',
  'ext8',
  'ext7',
  'crmId',
]);

interface WorkOrderDetailTabProps {
  activeWork: JsonRecord;
  activeCaseNo: string;
  targetBucket: string;
  detailFilter: string;
  onDetailFilterChange: (val: string) => void;
  onCopyField: (label: string, val: unknown) => void;
  onQuickQuery: (field: QueryField, val: string) => void;
  onSendToTableQuery: (preset: TableQueryPreset) => void;
}

export const WorkOrderDetailTab: React.FC<WorkOrderDetailTabProps> = React.memo(
  ({
    activeWork,
    activeCaseNo,
    targetBucket,
    detailFilter,
    onDetailFilterChange,
    onCopyField,
    onQuickQuery,
    onSendToTableQuery,
  }) => {
    const { showContextMenu } = useContextMenu();

    const openFieldMenu = (
      e: React.MouseEvent,
      label: string,
      str: string,
      quickField?: QueryField,
    ) => {
      const hasVal = str !== '—' && str !== '';
      const opMonth = String(activeWork.opMonth ?? '').trim() || undefined;
      showContextMenu(e, [
        { type: 'header', label },
        {
          key: 'copy-val',
          label: '复制字段值',
          icon: <Copy size={13} />,
          disabled: !hasVal,
          onClick: () => onCopyField(label, str),
        },
        {
          key: 'copy-kv',
          label: '复制「字段名: 值」',
          icon: <Copy size={13} />,
          disabled: !hasVal,
          onClick: () => onCopyField(label, `${label}: ${str}`),
        },
        quickField && hasVal
          ? {
              key: 'quick-query',
              label: `以此${label}重新查询工单`,
              icon: <Search size={13} />,
              onClick: () => onQuickQuery(quickField, str),
            }
          : null,
        { type: 'divider' },
        activeCaseNo
          ? {
              key: 'to-tables',
              label: '在「五表数据查」中查本单',
              icon: <Table2 size={13} />,
              onClick: () =>
                onSendToTableQuery({
                  table: 'woinfo',
                  caseNo: activeCaseNo,
                  opMonth,
                  autoRun: true,
                }),
            }
          : null,
        {
          key: 'copy-all-json',
          label: '复制整份工单 JSON',
          icon: <Code2 size={13} />,
          onClick: () => onCopyField('整份工单 JSON', JSON.stringify(activeWork, null, 2)),
        },
      ]);
    };
    const extraFields = useMemo(() => {
      const q = detailFilter.trim().toLowerCase();
      return Object.entries(activeWork).filter(([k, v]) => {
        if (PRIMARY_DETAIL_KEYS.has(k)) return false;
        if (!q) return true;
        return `${k} ${String(v ?? '')}`.toLowerCase().includes(q);
      });
    }, [activeWork, detailFilter]);

    const renderKvRow = (
      label: string,
      val: unknown,
      mono = false,
      quickField?: QueryField,
    ) => {
      const str = val === null || val === undefined || val === '' ? '—' : String(val);
      const q = detailFilter.trim().toLowerCase();
      if (q && !`${label} ${str}`.toLowerCase().includes(q)) {
        return null;
      }
      return (
        <React.Fragment key={label}>
          <div
            className="kv-k"
            onContextMenu={(e) => openFieldMenu(e, label, str, quickField)}
            dangerouslySetInnerHTML={{ __html: highlightTextHtml(label, detailFilter) }}
          />
          <Tooltip title={str !== '—' ? '点击复制 · 右键更多操作' : undefined}>
            <div
              className={`kv-v ${mono ? 'mono' : ''}`}
              onClick={() => str !== '—' && onCopyField(label, str)}
              onContextMenu={(e) => openFieldMenu(e, label, str, quickField)}
            >
              <span dangerouslySetInnerHTML={{ __html: highlightTextHtml(str, detailFilter) }} />
              {str !== '—' && (
                <Copy
                  size={11}
                  style={{
                    color: 'var(--faint)',
                    marginLeft: 5,
                    verticalAlign: '-1px',
                    display: 'inline',
                  }}
                />
              )}
            </div>
          </Tooltip>
        </React.Fragment>
      );
    };

    return (
      <div className="sec-body">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <Space size={7} wrap>
            <Tooltip title="点击复制单据号">
              <span
                className="mono"
                onClick={() => onCopyField('单据号', activeCaseNo)}
                onContextMenu={(e) => openFieldMenu(e, '单据号', activeCaseNo || '—', 'caseNo')}
                style={{
                  fontSize: 15,
                  fontWeight: 800,
                  color: 'var(--ink)',
                  cursor: 'pointer',
                }}
              >
                {activeCaseNo || '—'}
              </span>
            </Tooltip>
            {activeWork.regionCode ? (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                地市 {String(activeWork.regionCode)}
                {activeWork.regionName ? ` (${String(activeWork.regionName)})` : ''}
              </Tag>
            ) : null}
            {activeWork.opMonth ? (
              <Tag className="mono" style={{ marginInlineEnd: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Clock size={11} />
                  {String(activeWork.opMonth)}
                </span>
              </Tag>
            ) : null}
            <span className="badge">点击任意字段值即复制</span>
          </Space>

          <Input
            size="small"
            allowClear
            prefix={<Search size={13} style={{ color: 'var(--muted)' }} />}
            style={{ width: 256 }}
            value={detailFilter}
            onChange={(e) => onDetailFilterChange(e.target.value)}
            placeholder="筛选当前工单字段并高亮…"
          />
        </div>

        <div className="detail-grid">
          <div className="glass-card">
            <div className="card-hd">
              <span className="card-title">
                <FileText size={14} />
                核心单据标识
              </span>
              <span className="badge mono">WO_INFO</span>
            </div>
            <div className="kv-table">
              {renderKvRow('单据号', activeWork.caseNo, true, 'caseNo')}
              {renderKvRow('受理流水', activeWork.sysAccept, true, 'sysAccept')}
              {renderKvRow('CRM 单号', activeWork.crmId, true, 'sysAccept')}
              {renderKvRow('手机号码', activeWork.phoneNo, true, 'phoneNo')}
              {renderKvRow('客户姓名', activeWork.custName)}
              {renderKvRow('业务月份', activeWork.opMonth, true)}
              {renderKvRow('受理时间', activeWork.opTime ?? activeWork.createTime, true)}
            </div>
          </div>

          <div className="glass-card">
            <div className="card-hd">
              <span className="card-title">
                <Shield size={14} />
                业务与渠道上下文
              </span>
            </div>
            <div className="kv-table">
              {renderKvRow('业务名称', activeWork.bizName ?? activeWork.busiName)}
              {renderKvRow(
                '地市编码',
                activeWork.regionCode
                  ? `${String(activeWork.regionCode)}${activeWork.regionName ? `（${String(activeWork.regionName)}）` : ''}`
                  : '—',
                true
              )}
              {renderKvRow('受理渠道', activeWork.channelId ?? activeWork.channelCode, true)}
              {renderKvRow('受理员工号', activeWork.loginNo, true)}
              {renderKvRow('工单状态', activeWork.status ?? activeWork.woState)}
            </div>
          </div>

          <div className="glass-card">
            <div className="card-hd">
              <span className="card-title">
                <HardDrive size={14} />
                OBS 归档存储定位
              </span>
            </div>
            <div className="kv-table">
              {renderKvRow('目标桶名', targetBucket, true)}
              {renderKvRow('PDF 对象名', activeCaseNo ? `${activeCaseNo}.pdf` : '—', true)}
              {renderKvRow('加密标识 ext8', activeWork.ext8 ?? '0', true)}
              {renderKvRow('归档索引 ext7', activeWork.ext7, true)}
            </div>
          </div>
        </div>

        {extraFields.length > 0 && (
          <div className="glass-card" style={{ marginTop: 12 }}>
            <div className="card-hd">
              <span className="card-title">
                <Code2 size={14} />
                全部扩展字段（{extraFields.length} 项）
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                gap: '7px 16px',
              }}
            >
              {extraFields.map(([k, v]) => {
                const str =
                  v === null || v === undefined
                    ? '—'
                    : typeof v === 'object'
                      ? JSON.stringify(v)
                      : String(v);
                return (
                  <div
                    key={k}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '108px 1fr',
                      gap: 8,
                      fontSize: 12,
                      padding: '2px 0',
                      borderBottom: '1px dashed var(--line)',
                    }}
                  >
                    <div
                      className="kv-k mono"
                      style={{ fontSize: 11 }}
                      dangerouslySetInnerHTML={{ __html: highlightTextHtml(k, detailFilter) }}
                    />
                    <Tooltip title={str !== '—' ? '点击复制 · 右键更多操作' : undefined}>
                      <div
                        className="kv-v mono"
                        style={{ fontSize: 11.5 }}
                        onClick={() => str !== '—' && onCopyField(k, str)}
                        onContextMenu={(e) => openFieldMenu(e, k, str)}
                        dangerouslySetInnerHTML={{
                          __html: highlightTextHtml(str, detailFilter),
                        }}
                      />
                    </Tooltip>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }
);

WorkOrderDetailTab.displayName = 'WorkOrderDetailTab';
