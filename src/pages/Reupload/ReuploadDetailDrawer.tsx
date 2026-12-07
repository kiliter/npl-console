import React, { useMemo } from 'react';
import { Alert, Button, Descriptions, Drawer, Space, Tag, Typography } from 'antd';
import { Copy, FileCode2, RotateCcw } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { ReuploadHistoryEntry } from '../../types/ipc';
import { formatByteSize, formatJsonHtml } from '../../lib/ipc';
import { modShortcut } from '../../lib/platform';
import type { SignPicModalInitialValues } from './SignPicReuploadModal';

interface ReuploadDetailDrawerProps {
  entry: ReuploadHistoryEntry | null;
  onClose: () => void;
  onCopy: (text: string, label: string) => void;
  onRetry: (preset: SignPicModalInitialValues) => void;
}

export const ReuploadDetailDrawer: React.FC<ReuploadDetailDrawerProps> = React.memo(
  ({ entry, onClose, onCopy, onRetry }) => {
    const { showContextMenu } = useContextMenu();
    const responseHtml = useMemo(
      () => (entry ? formatJsonHtml(entry.responseDetail || entry.message) : ''),
      [entry],
    );

    return (
      <Drawer
        open={Boolean(entry)}
        onClose={onClose}
        size={680}
        destroyOnHidden
        title={
          entry ? (
            <Space size={8} wrap>
              <FileCode2 size={16} style={{ color: 'var(--accent)' }} />
              <span>补传流水详情 · #{entry.id}</span>
              <Tag color={entry.success ? 'success' : 'error'}>
                {entry.success ? '成功' : '失败'} · HTTP {entry.statusCode || '—'}
              </Tag>
              <Tag className="mono">{entry.durationMs} ms</Tag>
            </Space>
          ) : null
        }
        extra={
          entry ? (
            <Space size={8}>
              <Button
                size="small"
                icon={<Copy size={13} />}
                onClick={() =>
                  onCopy(
                    `URL: ${entry.requestUrl}\ncrmId: ${entry.crmId}\npicSeq: ${entry.picSeq}\nregion: ${entry.region}\npicMD5: ${entry.picMD5}\n\n${entry.responseDetail || entry.message}`,
                    '流水详情',
                  )
                }
              >
                复制详情
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<RotateCcw size={13} />}
                onClick={() => {
                  const target = entry;
                  onClose();
                  onRetry({
                    crmId: target.crmId,
                    region: target.region,
                    picSeq: target.picSeq,
                    custType: target.custType || '3',
                    signType: target.signType || '1',
                  });
                }}
              >
                复用参数重试
              </Button>
            </Space>
          ) : null
        }
      >
        {entry ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Alert
              type={entry.success ? 'success' : 'error'}
              showIcon
              title={
                <Space size={6} wrap>
                  <span>请求地址</span>
                  <Tag>{entry.envName || '默认环境'}</Tag>
                </Space>
              }
              description={
                <Typography.Text
                  code
                  className="mono"
                  copyable={{ text: entry.requestUrl, tooltips: ['复制请求 URL', '已复制'] }}
                  style={{ wordBreak: 'break-all', fontSize: 12 }}
                >
                  POST {entry.requestUrl || '—'}
                </Typography.Text>
              }
            />

            <Descriptions
              bordered
              size="small"
              column={2}
              title="补传请求参数"
              items={[
                {
                  key: 'crmId',
                  label: 'crmId',
                  children: (
                    <Typography.Text strong className="mono" copyable>
                      {entry.crmId || '—'}
                    </Typography.Text>
                  ),
                },
                {
                  key: 'picSeq',
                  label: 'picSeq',
                  children: (
                    <Typography.Text className="mono" copyable>
                      {entry.picSeq || '—'}
                    </Typography.Text>
                  ),
                },
                {
                  key: 'region',
                  label: '地市 (region)',
                  children: <Tag className="mono">{entry.region || '—'}</Tag>,
                },
                {
                  key: 'types',
                  label: 'custType / signType',
                  children: (
                    <span className="mono">
                      custType={entry.custType || '3'} · signType={entry.signType || '1'}
                    </span>
                  ),
                },
                {
                  key: 'createdAt',
                  label: '推送时间',
                  children: (
                    <span className="mono">
                      {entry.createdAt ? entry.createdAt.replace('T', ' ').slice(0, 19) : '—'}
                    </span>
                  ),
                },
                {
                  key: 'size',
                  label: '图片体积',
                  children: <span className="mono">{formatByteSize(entry.imageSize)}</span>,
                },
                {
                  key: 'sourceLabel',
                  label: '图片来源',
                  span: 2,
                  children: <span className="mono">{entry.sourceLabel || '—'}</span>,
                },
                {
                  key: 'picMD5',
                  label: '32 位 picMD5',
                  span: 2,
                  children: entry.picMD5 ? (
                    <Typography.Text code className="mono" copyable>
                      {entry.picMD5}
                    </Typography.Text>
                  ) : (
                    '—'
                  ),
                },
                {
                  key: 'message',
                  label: '结果摘要',
                  span: 2,
                  children: entry.message || '—',
                },
              ]}
            />

            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <span style={{ fontWeight: 700, fontSize: 13 }}>原始响应详情</span>
                <Button
                  size="small"
                  icon={<Copy size={12} />}
                  onClick={() => onCopy(entry.responseDetail || entry.message, '原始响应')}
                >
                  复制响应
                </Button>
              </div>
              <pre
                className="v4-code"
                style={{ maxHeight: 360, margin: 0 }}
                onContextMenu={(e) => {
                  const sel = window.getSelection()?.toString().trim() ?? '';
                  showContextMenu(e, [
                    { type: 'header', label: `补传响应 · #${entry.id}` },
                    sel
                      ? {
                          key: 'copy-sel',
                          label: '复制选中文本',
                          icon: <Copy size={13} />,
                          shortcut: modShortcut('C'),
                          onClick: () => onCopy(sel, '选中文本'),
                        }
                      : null,
                    {
                      key: 'copy-res',
                      label: '复制原始响应详情',
                      icon: <Copy size={13} />,
                      onClick: () => onCopy(entry.responseDetail || entry.message, '原始响应'),
                    },
                    {
                      key: 'retry',
                      label: '复用参数重新发起补传',
                      icon: <RotateCcw size={13} />,
                      onClick: () => {
                        const target = entry;
                        onClose();
                        onRetry({
                          crmId: target.crmId,
                          region: target.region,
                          picSeq: target.picSeq,
                          custType: target.custType || '3',
                          signType: target.signType || '1',
                        });
                      },
                    },
                  ]);
                }}
                dangerouslySetInnerHTML={{ __html: responseHtml }}
              />
            </div>
          </div>
        ) : null}
      </Drawer>
    );
  },
);

ReuploadDetailDrawer.displayName = 'ReuploadDetailDrawer';
