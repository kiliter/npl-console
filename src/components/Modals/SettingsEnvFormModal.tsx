import React, { useEffect } from 'react';
import { Form, Input, Modal, type FormInstance } from 'antd';
import type { EnvironmentConfig } from '../../types/ipc';

interface SettingsEnvFormModalProps {
  open: boolean;
  isEdit: boolean;
  form: FormInstance<EnvironmentConfig>;
  initialValues: EnvironmentConfig;
  onCancel: () => void;
  onConfirm: () => void;
}

export const SettingsEnvFormModal: React.FC<SettingsEnvFormModalProps> = React.memo(
  ({ open, isEdit, form, initialValues, onCancel, onConfirm }) => {
    useEffect(() => {
      if (!open) return;
      // 等 Modal 内部 Form 挂载后再重置校验错误并填充最新初始值
      form.resetFields();
      form.setFieldsValue(initialValues);
    }, [open, initialValues, form]);

    return (
      <Modal
        open={open}
        title={isEdit ? '编辑后台环境' : '新增后台环境'}
        okText="确定"
        cancelText="取消"
        onCancel={onCancel}
        onOk={onConfirm}
        destroyOnHidden
        width={520}
        centered
      >
        <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
        <Form.Item
          name="name"
          label="环境名称"
          rules={[{ required: true, whitespace: true, message: '请输入环境名称' }]}
        >
          <Input placeholder="例如：生产环境 · 江苏主中心" />
        </Form.Item>
        <Form.Item
          name="baseUrl"
          label="服务基址 (baseUrl)"
          rules={[
            { required: true, whitespace: true, message: '请输入合法的 HTTP/HTTPS 服务地址' },
            { pattern: /^https?:\/\/\S+/, message: '必须以 http:// 或 https:// 开头' },
          ]}
        >
          <Input className="mono" placeholder="http://10.x.x.x/js/nplmgr" />
        </Form.Item>
        <Form.Item
          name="webBaseUrl"
          label="Web 前端地址 (webBaseUrl，用于前端日志查询，可选)"
          rules={[
            {
              validator: (_, val) => {
                if (!val || !String(val).trim()) return Promise.resolve();
                if (/^https?:\/\/\S+/.test(String(val).trim())) return Promise.resolve();
                return Promise.reject(new Error('必须以 http:// 或 https:// 开头'));
              },
            },
          ]}
        >
          <Input className="mono" placeholder="http://10.x.x.x/npl-web" />
        </Form.Item>
        </Form>
      </Modal>
    );
  },
);

SettingsEnvFormModal.displayName = 'SettingsEnvFormModal';
