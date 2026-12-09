import React, { useMemo } from 'react';
import { Button, Drawer, Empty, Space, Tag } from 'antd';
import { Code2, Copy } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useToastActions } from '../../store/appStore';
import { formatJsonHtml } from '../../lib/ipc';
import { copyTextToClipboard, modShortcut } from '../../lib/platform';
import type { JsonRecord, TableKind } from '../../types/ipc';

export interface TableSpec {
  id: TableKind;
  label: string;
  tableName: string;
  endpoint: string;
  preferredCols: string[];
}

export const TABLE_SPECS: TableSpec[] = [
  {
    id: 'woinfo',
    label: 'WO_INFO 工单表',
    tableName: 'WO_INFO',
    endpoint: '/api/wo/queryList',
    preferredCols: ['caseNo', 'sysAccept', 'phoneNo', 'regionCode', 'opMonth', 'ext8', 'opTime'],
  },
  {
    id: 'wobizinfo',
    label: 'WO_BIZ_INFO 报文表',
    tableName: 'WO_BIZ_INFO',
    endpoint: '/api/wobiz/queryList',
    preferredCols: ['caseNo', 'cmdCode', 'sysAccept', 'opMonth', 'createTime'],
  },
  {
    id: 'wosigninfo',
    label: 'WO_SIGN_INFO 签字表',
    tableName: 'WO_SIGN_INFO',
    endpoint: '/api/wosign/queryList',
    preferredCols: ['caseNo', 'signTypeName', 'signPath', 'custType', 'opMonth', 'opTime'],
  },
  {
    id: 'wopicinfo',
    label: 'WO_PIC_INFO 图片表',
    tableName: 'WO_PIC_INFO',
    endpoint: '/api/wopic/queryList',
    preferredCols: ['picSeq', 'caseNo', 'picTypeName', 'picPath', 'ext7', 'opMonth'],
  },
  {
    id: 'interResult',
    label: 'SYS_INTER_RESULT 接口结果表',
    tableName: 'SYS_INTER_RESULT',
    endpoint: '/api/inter/result/queryList',
    preferredCols: ['caseNo', 'sysAccept', 'interUrl', 'retCode', 'retMsg', 'paramInt', 'createTime'],
  },
];

interface TableRowDetailDrawerProps {
  open: boolean;
  tableName: string;
  rowIndex: number;
  totalRows: number;
  row: JsonRecord | null;
  onClose: () => void;
  onCopy: () => void;
}

export const TableRowDetailDrawer: React.FC<TableRowDetailDrawerProps> = React.memo(
  ({ open, tableName, rowIndex, totalRows, row, onClose, onCopy }) => {
    const formattedHtml = useMemo(() => (open && row ? formatJsonHtml(row) : ''), [open, row]);
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();

    return (
      <Drawer
        open={open && Boolean(row)}
        onClose={onClose}
        size={680}
        title={
          <Space size={8}>
            <Code2 size={16} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 800 }}>{tableName} 行完整 JSON 检视</span>
            <Tag color="blue" className="mono" style={{ marginInlineEnd: 0 }}>
              第 {rowIndex + 1} / {totalRows} 行
            </Tag>
          </Space>
        }
        extra={
          <Button
            size="small"
            type="primary"
            icon={<Copy size={13} />}
            disabled={!row}
            onClick={onCopy}
          >
            复制完整 JSON
          </Button>
        }
      >
        {row ? (
          <pre
            className="v4-code"
            style={{ margin: 0, maxHeight: 'calc(100vh - 110px)' }}
            onContextMenu={(e) => {
              const sel = window.getSelection()?.toString().trim() ?? '';
              showContextMenu(e, [
                { type: 'header', label: `${tableName} · 第 ${rowIndex + 1} 行 JSON` },
                sel
                  ? {
                      key: 'copy-sel',
                      label: '复制选中文本',
                      icon: <Copy size={13} />,
                      shortcut: modShortcut('C'),
                      onClick: () =>
                        void copyTextToClipboard(sel)
                          .then(() => showToast('已复制选中文本'))
                          .catch(() => showToast('复制选中文本失败', true)),
                    }
                  : null,
                {
                  key: 'copy-all',
                  label: '复制完整 JSON',
                  icon: <Code2 size={13} />,
                  onClick: onCopy,
                },
              ]);
            }}
            dangerouslySetInnerHTML={{ __html: formattedHtml }}
          />
        ) : (
          <Empty description="未选择记录" />
        )}
      </Drawer>
    );
  }
);

TableRowDetailDrawer.displayName = 'TableRowDetailDrawer';
