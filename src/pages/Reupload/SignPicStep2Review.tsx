import React from 'react';
import { Alert, Button, Card, Space, Switch, Tag, Typography } from 'antd';
import { Copy } from 'lucide-react';
import { formatByteSize } from '../../lib/ipc';
import type { EnvRiskLevel } from '../../store/appStore';

interface SignPicStep2ReviewProps {
  envName: string;
  envLevel: EnvRiskLevel;
  envTagColor: string;
  fullRequestUrl: string;
  imageSize: number;
  picMD5: string;
  sourceLabel: string;
  showFullBase64: boolean;
  previewHtml: string;
  fullPayloadJson: string;
  onToggleFullBase64: (checked: boolean) => void;
  onCopy: (text: string, label: string) => void;
}

export const SignPicStep2Review: React.FC<SignPicStep2ReviewProps> = React.memo(
  ({
    envName,
    envLevel,
    envTagColor,
    fullRequestUrl,
    imageSize,
    picMD5,
    sourceLabel,
    showFullBase64,
    previewHtml,
    fullPayloadJson,
    onToggleFullBase64,
    onCopy,
  }) => {
    return (
      <>
        <Alert
          type={envLevel === 'prod' ? 'warning' : 'info'}
          showIcon
          title={
            <Space size={8} wrap>
              <span>目标推送接口</span>
              <Tag color={envTagColor}>{envName}</Tag>
            </Space>
          }
          description={
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Typography.Text code className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                POST {fullRequestUrl}
              </Typography.Text>
              <Button
                size="small"
                icon={<Copy size={12} />}
                onClick={() => onCopy(fullRequestUrl, '接口 URL')}
              >
                复制 URL
              </Button>
            </div>
          }
        />

        <Card
          size="small"
          className="v4-card"
          title={
            <Space size={8} wrap>
              <span style={{ fontWeight: 700, fontSize: 13 }}>待推送请求体 JSON</span>
              <Tag color="success" className="mono">
                {formatByteSize(imageSize)}
              </Tag>
              <Tag className="mono">picMD5: {picMD5.slice(0, 12)}…</Tag>
            </Space>
          }
          extra={
            <Space size={10}>
              <Space size={6}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  完整 Base64
                </Typography.Text>
                <Switch
                  size="small"
                  checked={showFullBase64}
                  onChange={onToggleFullBase64}
                />
              </Space>
              <Button
                size="small"
                icon={<Copy size={13} />}
                onClick={() => onCopy(fullPayloadJson, '完整请求体 JSON')}
              >
                复制完整 JSON
              </Button>
            </Space>
          }
        >
          <pre
            className="v4-code"
            style={{ maxHeight: 320, margin: 0 }}
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10 }}>
            图片来源：<strong style={{ color: 'var(--ink-2)' }}>{sourceLabel}</strong> ·
            确认无误后点击下方按钮发起正式推送；若服务端返回非 2xx（含 302 重定向），将完整保留 HTTP 状态码、Location 与原始响应体。
          </div>
        </Card>
      </>
    );
  }
);

SignPicStep2Review.displayName = 'SignPicStep2Review';
