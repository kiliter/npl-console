import React, { useRef } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Image,
  Input,
  Row,
  Segmented,
  Space,
  Tag,
  Tooltip,
  Typography,
  type FormInstance,
} from 'antd';
import {
  CheckCircle2,
  CloudDownload,
  FileImage,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatByteSize } from '../../lib/ipc';

interface SignPicStep1FormProps {
  form: FormInstance;
  busy: boolean;
  loadingImage: boolean;
  sourceMode: 'obs' | 'local';
  resolvedBucket: string;
  bucketOverridden: boolean;
  resolvedObject: string;
  ext8: string;
  picContent: string;
  picMD5: string;
  previewUrl: string;
  sourceLabel: string;
  imageSize: number;
  onValuesChange: (allValues: Record<string, string>) => void;
  onSourceModeChange: (mode: 'obs' | 'local') => void;
  onExt8Change: (val: string) => void;
  onLoadFromObs: () => void;
  onPickLocalFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClearImage: () => void;
}

export const SignPicStep1Form: React.FC<SignPicStep1FormProps> = React.memo(
  ({
    form,
    busy,
    loadingImage,
    sourceMode,
    resolvedBucket,
    bucketOverridden,
    resolvedObject,
    ext8,
    picContent,
    picMD5,
    previewUrl,
    sourceLabel,
    imageSize,
    onValuesChange,
    onSourceModeChange,
    onExt8Change,
    onLoadFromObs,
    onPickLocalFile,
    onClearImage,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    return (
      <>
        <Card
          size="small"
          className="v4-card"
          title={<span style={{ fontWeight: 700, fontSize: 13 }}>接口业务参数</span>}
          styles={{ body: { padding: '14px 16px 4px' } }}
        >
          <Form
            form={form}
            layout="vertical"
            size="middle"
            disabled={busy}
            initialValues={{ custType: '3', signType: '1' }}
            onValuesChange={(_, allValues) => onValuesChange(allValues)}
          >
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  label="crmId"
                  name="crmId"
                  rules={[{ required: true, whitespace: true, message: '请输入 crmId' }]}
                >
                  <Input className="mono" placeholder="例如 CRM2026120401" allowClear />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  label="地市编码 (region)"
                  name="region"
                  rules={[{ required: true, whitespace: true, message: '请输入地市编码' }]}
                >
                  <Input className="mono" placeholder="例如 14（南京）" allowClear />
                </Form.Item>
              </Col>
              <Col span={24}>
                <Form.Item
                  label="图片流水 (picSeq)"
                  name="picSeq"
                  rules={[{ required: true, whitespace: true, message: '请输入图片流水' }]}
                >
                  <Input className="mono" placeholder="例如 202612049981201" allowClear />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  label="客户类型 (custType)"
                  name="custType"
                  rules={[{ required: true, whitespace: true, message: '请输入 custType' }]}
                >
                  <Input className="mono" placeholder="默认 3" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  label="签字类型 (signType)"
                  name="signType"
                  rules={[{ required: true, whitespace: true, message: '请输入 signType' }]}
                >
                  <Input className="mono" placeholder="默认 1" />
                </Form.Item>
              </Col>
            </Row>
          </Form>
        </Card>

        <Card
          size="small"
          className="v4-card"
          title={
            <span style={{ fontWeight: 700, fontSize: 13 }}>
              签字图片数据（自动转 Base64 并计算 32 位小写 picMD5）
            </span>
          }
          extra={
            <Segmented
              size="small"
              disabled={busy}
              value={sourceMode}
              onChange={(val) => onSourceModeChange(val as 'obs' | 'local')}
              options={[
                {
                  value: 'obs',
                  label: (
                    <Space size={4}>
                      <CloudDownload size={13} />
                      <span>加载 OBS</span>
                    </Space>
                  ),
                },
                {
                  value: 'local',
                  label: (
                    <Space size={4}>
                      <FileImage size={13} />
                      <span>本地图片</span>
                    </Space>
                  ),
                },
              ]}
            />
          }
          styles={{ body: { display: 'flex', flexDirection: 'column', gap: 12 } }}
        >
          {sourceMode === 'obs' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Descriptions
                bordered
                size="small"
                column={3}
                items={[
                  {
                    key: 'bucket',
                    label: '目标桶名',
                    children: (
                      <Space size={6} wrap>
                        <Typography.Text code className="mono">
                          {resolvedBucket}
                        </Typography.Text>
                        {bucketOverridden ? <Tag color="warning">全局桶覆盖</Tag> : null}
                      </Space>
                    ),
                  },
                  {
                    key: 'object',
                    label: 'OBS 对象名',
                    children: (
                      <Typography.Text code className="mono">
                        {resolvedObject}
                      </Typography.Text>
                    ),
                  },
                  {
                    key: 'ext8',
                    label: 'ext8（可选）',
                    children: (
                      <Input
                        size="small"
                        className="mono"
                        style={{ width: 84 }}
                        value={ext8}
                        onChange={(e) => onExt8Change(e.target.value)}
                        placeholder="0"
                        disabled={busy}
                      />
                    ),
                  },
                ]}
              />
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  调用只读接口 <Typography.Text code>/test/un_look</Typography.Text>{' '}
                  将图片拉取至内存并自动转换为纯 Base64 字符串
                </Typography.Text>
                <Button
                  type="primary"
                  size="small"
                  loading={loadingImage}
                  disabled={busy}
                  icon={<CloudDownload size={14} />}
                  onClick={onLoadFromObs}
                >
                  从 OBS 加载图片
                </Button>
              </div>
            </div>
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--bg-subtle)',
                border: '1px solid var(--line)',
              }}
            >
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                读取本地 JPG / PNG / WEBP / BMP 文件至内存，自动编码为 Base64 并计算 32 位小写 picMD5
              </Typography.Text>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/bmp"
                style={{ display: 'none' }}
                onChange={onPickLocalFile}
              />
              <Button
                type="primary"
                size="small"
                loading={loadingImage}
                disabled={busy}
                icon={<Upload size={14} />}
                onClick={() => fileInputRef.current?.click()}
              >
                选择本地图片
              </Button>
            </div>
          )}

          {picContent ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--ok-soft)',
                border: '1px solid var(--ok-border)',
              }}
            >
              <div
                style={{
                  width: 92,
                  height: 58,
                  borderRadius: 8,
                  background: '#ffffff',
                  border: '1px solid var(--line)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                <Image
                  src={previewUrl}
                  alt="签字预览"
                  style={{ maxWidth: 90, maxHeight: 56, objectFit: 'contain' }}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
                <Space size={6} wrap>
                  <Tag
                    color="success"
                    icon={<CheckCircle2 size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
                  >
                    图片已就绪
                  </Tag>
                  <Typography.Text strong ellipsis style={{ maxWidth: 260, fontSize: 12 }}>
                    {sourceLabel}
                  </Typography.Text>
                  <Tag className="mono">{formatByteSize(imageSize)}</Tag>
                  <Tag color="blue" className="mono">
                    Base64 {picContent.length.toLocaleString()} 字符
                  </Tag>
                </Space>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                    picMD5:
                  </Typography.Text>
                  <Typography.Text
                    code
                    className="mono"
                    copyable={{
                      text: picMD5,
                      tooltips: ['复制 32 位 picMD5', '已复制'],
                    }}
                    style={{ fontSize: 11.5 }}
                  >
                    {picMD5}
                  </Typography.Text>
                </div>
              </div>
              <Tooltip title="清除已加载图片">
                <Button
                  size="small"
                  danger
                  type="text"
                  disabled={busy}
                  icon={<Trash2 size={14} />}
                  onClick={onClearImage}
                />
              </Tooltip>
            </div>
          ) : (
            <Alert
              type="info"
              showIcon
              title="尚未加载签字图片"
              description="请从 OBS 拉取或选择本地文件后再进入第二步 JSON 请求体审验。"
            />
          )}
        </Card>
      </>
    );
  }
);

SignPicStep1Form.displayName = 'SignPicStep1Form';
