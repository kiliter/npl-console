import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Col, Form, Input, Popconfirm, Row, Space, Tag } from 'antd';
import { KeyRound, Trash2, Upload } from 'lucide-react';
import {
  extractErrorMessage,
  importSigningKey,
  removeSigningKey,
  uint8ArrayToBase64,
} from '../../lib/ipc';
import type { KeyStatus } from '../../types/ipc';

const MAX_KEY_FILE_BYTES = 5 * 1024 * 1024;

interface SettingsKeyTabProps {
  modalOpen: boolean;
  keyStatus: KeyStatus;
  updateKeyStatus: (status: KeyStatus) => void;
  setFormError: (msg: string | null) => void;
  showToast: (msg: string, isError?: boolean) => void;
}

export const SettingsKeyTab: React.FC<SettingsKeyTabProps> = React.memo(
  ({ modalOpen, keyStatus, updateKeyStatus, setFormError, showToast }) => {
    const [keyForm] = Form.useForm<{
      alias: string;
      storePassword: string;
      keyPassword: string;
    }>();
    const [keyFileName, setKeyFileName] = useState('');
    const [keyBytesBase64, setKeyBytesBase64] = useState('');
    const [importingKey, setImportingKey] = useState(false);
    const [removingKey, setRemovingKey] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    // 设置弹窗关闭时立即清空内存中的私钥 Base64 与口令明文
    useEffect(() => {
      if (!modalOpen) {
        setKeyBytesBase64('');
        setKeyFileName('');
        keyForm.resetFields();
      }
    }, [modalOpen, keyForm]);

    const handleKeyFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        if (file.size > MAX_KEY_FILE_BYTES) {
          setFormError(`密钥文件过大（${(file.size / (1024 * 1024)).toFixed(1)} MB），仅允许不超过 5 MB 的密钥文件`);
          return;
        }
        const buf = await file.arrayBuffer();
        const b64 = uint8ArrayToBase64(new Uint8Array(buf));
        setKeyBytesBase64(b64);
        setKeyFileName(`${file.name} (${(file.size / 1024).toFixed(1)} KB)`);
        const currentAlias = keyForm.getFieldValue('alias');
        if (!currentAlias) {
          keyForm.setFieldValue('alias', file.name.replace(/\.[^.]+$/, ''));
        }
        setFormError(null);
      } catch (err) {
        setFormError(`读取密钥文件失败：${extractErrorMessage(err)}`);
      } finally {
        e.target.value = '';
      }
    };

    const handleImportKey = async () => {
      if (!keyBytesBase64) {
        setFormError('请先选择 JKS 或 PKCS#8（PEM / DER）私钥文件');
        return;
      }
      const vals = keyForm.getFieldsValue();
      const storePassword = vals.storePassword || '';
      const keyPassword = vals.keyPassword || storePassword;
      const alias = (vals.alias || '').trim();

      setFormError(null);
      setImportingKey(true);
      try {
        const nextStatus = await importSigningKey({
          bytesBase64: keyBytesBase64,
          password: storePassword,
          keyPassword,
          alias,
        });
        updateKeyStatus(nextStatus);
        setKeyBytesBase64('');
        setKeyFileName('');
        keyForm.resetFields();
        showToast(`签名私钥已安全导入 SQLite（别名：${nextStatus.alias || '默认'}）`);
      } catch (err) {
        setFormError(`私钥导入失败：${extractErrorMessage(err)}`);
      } finally {
        setImportingKey(false);
      }
    };

    const handleRemoveKey = async () => {
      setFormError(null);
      setRemovingKey(true);
      try {
        const nextStatus = await removeSigningKey();
        updateKeyStatus(nextStatus);
        showToast('已从本地 SQLite 移除签名私钥');
      } catch (err) {
        setFormError(`移除私钥失败：${extractErrorMessage(err)}`);
      } finally {
        setRemovingKey(false);
      }
    };

    return (
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        <Alert
          showIcon
          type={keyStatus.loaded ? 'success' : 'warning'}
          title={
            keyStatus.loaded
              ? `签名私钥已就绪（别名：${keyStatus.alias || '默认签名密钥'}）`
              : '尚未导入签名私钥'
          }
          description={
            keyStatus.loaded
              ? `用于签发 RS256 JWT（kkk / agAuthorization）。${keyStatus.updatedAt ? `更新时间：${keyStatus.updatedAt}` : ''}`
              : '请下方导入 OpenJDK JKS 或 PKCS#8（PEM / DER）私钥，否则无法访问需要 JWT 签名的后台接口。'
          }
          action={
            keyStatus.loaded ? (
              <Popconfirm
                title="确认移除已保存的签名私钥？"
                description="移除后需要重新导入私钥才能发起鉴权接口请求。"
                okText="确认移除"
                cancelText="取消"
                onConfirm={() => void handleRemoveKey()}
              >
                <Button
                  size="small"
                  danger
                  loading={removingKey}
                  icon={<Trash2 size={13} />}
                >
                  移除私钥
                </Button>
              </Popconfirm>
            ) : undefined
          }
        />

        <Card size="small" className="v4-card" title="导入 JKS / PKCS#8（PEM / DER）私钥">
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 14 }}
            title="支持 OpenJDK JKS（含 KeyStore 密码与私钥条目密码）及未加密 PKCS#8 PEM / DER 私钥。导入后仅将 RSA 签名参数保存在受限权限 SQLite 中，不会落盘保存密码。"
          />

          <input
            ref={fileInputRef}
            type="file"
            accept=".jks,.keystore,.pem,.der,.key,.p8"
            style={{ display: 'none' }}
            onChange={handleKeyFileSelected}
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 14px',
              marginBottom: 14,
              borderRadius: 10,
              background: 'var(--bg-subtle)',
              border: '1px dashed var(--line-strong)',
            }}
          >
            <span className="mono" style={{ fontSize: 12, color: 'var(--ink-2)' }}>
              {keyFileName ? (
                <Tag color="blue" className="mono">
                  {keyFileName}
                </Tag>
              ) : (
                '尚未选择私钥文件（支持 .jks / .keystore / .pem / .der / .p8）'
              )}
            </span>
            <Button
              icon={<Upload size={13} />}
              onClick={() => fileInputRef.current?.click()}
            >
              选择密钥文件
            </Button>
          </div>

          <Form form={keyForm} layout="vertical">
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="alias"
                  label="私钥别名 (alias，JKS 留空默认取首个条目)"
                >
                  <Input className="mono" placeholder="可选" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="storePassword"
                  label="KeyStore 密码（JKS 必填，PEM/DER 留空）"
                >
                  <Input.Password className="mono" placeholder="输入 KeyStore 密码" />
                </Form.Item>
              </Col>
              <Col span={24}>
                <Form.Item
                  name="keyPassword"
                  label="私钥条目密码（留空默认与 KeyStore 密码一致）"
                >
                  <Input.Password className="mono" placeholder="私钥密码（可选）" />
                </Form.Item>
              </Col>
            </Row>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                type="primary"
                loading={importingKey}
                disabled={!keyBytesBase64}
                icon={<KeyRound size={14} />}
                onClick={() => void handleImportKey()}
              >
                解析并写入本地 SQLite
              </Button>
            </div>
          </Form>
        </Card>
      </Space>
    );
  }
);

SettingsKeyTab.displayName = 'SettingsKeyTab';
