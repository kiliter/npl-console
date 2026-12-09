import React from 'react';
import { Alert, Input, Modal, Space, Steps, Tag, Typography, type StepsProps } from 'antd';
import { ShieldAlert } from 'lucide-react';
import { getEnvRiskTagColor, type EnvRiskLevel } from '../../constants/theme';

export { getEnvRiskTagColor };

/** 全应用统一 OBS 生产写操作手动确认口令常量（彻底消除多套口令分裂） */
export const OBS_CONFIRM_PHRASE = '确认覆盖上传';

export interface ObsModalTitleBadgeProps {
  title: React.ReactNode;
  envName: string;
  envLevel: EnvRiskLevel;
  subtitle?: React.ReactNode;
}

/**
 * OBS 生产写操作确认弹窗统一高危标题头组件（供工单上传修复件、OBS 图片补传、双栏编辑器上传、批量修复上传、批量修复证件照上传统一复用）。
 */
export const ObsModalTitleBadge: React.FC<ObsModalTitleBadgeProps> = React.memo(
  ({ title, envName, envLevel, subtitle }) => (
    <Space size={9} align={subtitle ? 'start' : 'center'}>
      <div
        className="tc-ico"
        style={{
          width: 28,
          height: 28,
          borderRadius: 7,
          background: 'var(--danger-solid)',
          flexShrink: 0,
        }}
      >
        <ShieldAlert size={14} />
      </div>
      <div>
        <Space size={8} wrap>
          <span style={{ fontWeight: 800, fontSize: 14.5 }}>{title}</span>
          <Tag color={getEnvRiskTagColor(envLevel)} style={{ margin: 0 }}>
            {envName}
          </Tag>
        </Space>
        {subtitle && (
          <div className="mono" style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)' }}>
            {subtitle}
          </div>
        )}
      </div>
    </Space>
  ),
);
ObsModalTitleBadge.displayName = 'ObsModalTitleBadge';

export interface AntiPastePhraseInputProps {
  expectedPhrase?: string;
  value: string;
  disabled?: boolean;
  labelPrefix?: string;
  onChange: (next: string) => void;
  onPasteBlocked: () => void;
}

/**
 * 生产写操作防误触手动口令确认框：
 * 1. 挂载 `data-disable-paste="true"` 阻断全局 `ContextMenuProvider` 右键原生赋值粘贴；
 * 2. 拦截键盘 `onPaste` 与鼠标拖拽文本注入 `onDrop`，满足 AGENTS.md 写操作门禁铁律。
 */
export const AntiPastePhraseInput: React.FC<AntiPastePhraseInputProps> = React.memo(
  ({
    expectedPhrase = OBS_CONFIRM_PHRASE,
    value,
    disabled = false,
    labelPrefix = '请手动输入确认口令',
    onChange,
    onPasteBlocked,
  }) => (
    <div
      data-disable-paste="true"
      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
        {labelPrefix} <Typography.Text code>{expectedPhrase}</Typography.Text>（禁止粘贴）：
      </div>
      <Input
        data-disable-paste="true"
        autoComplete="off"
        value={value}
        disabled={disabled}
        placeholder={`请逐字输入：${expectedPhrase}`}
        status={value && value.trim() !== expectedPhrase ? 'warning' : undefined}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          e.preventDefault();
          onPasteBlocked();
        }}
        onDrop={(e) => {
          e.preventDefault();
          onPasteBlocked();
        }}
        onDragOver={(e) => {
          e.preventDefault();
        }}
      />
    </div>
  ),
);
AntiPastePhraseInput.displayName = 'AntiPastePhraseInput';

export interface ObsStagedUploadModalProps {
  open: boolean;
  width?: number;
  locked?: boolean;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  envName: string;
  envLevel: EnvRiskLevel;
  currentStep?: number;
  stepItems?: StepsProps['items'];
  errorMessage?: string | null;
  footer: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * 通用 OBS 三阶段安全覆盖上传确认弹窗外壳（统一封装高危环境标题头、锁定防误关、步骤条与底部错误告警）。
 */
export const ObsStagedUploadModal: React.FC<ObsStagedUploadModalProps> = React.memo(
  ({
    open,
    width = 720,
    locked = false,
    title,
    subtitle,
    envName,
    envLevel,
    currentStep,
    stepItems,
    errorMessage,
    footer,
    onClose,
    children,
  }) => (
    <Modal
      open={open}
      width={width}
      centered
      destroyOnHidden
      mask={{ closable: !locked }}
      closable={!locked}
      keyboard={!locked}
      onCancel={() => {
        if (!locked) onClose();
      }}
      title={
        <ObsModalTitleBadge
          title={title}
          subtitle={subtitle}
          envName={envName}
          envLevel={envLevel}
        />
      }
      footer={footer}
      styles={{ body: { maxHeight: '74vh', overflowY: 'auto', paddingTop: 10 } }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {stepItems && typeof currentStep === 'number' && (
          <Steps size="small" current={currentStep} items={stepItems} />
        )}
        {children}
        {errorMessage && <Alert type="error" showIcon title={errorMessage} />}
      </div>
    </Modal>
  ),
);
ObsStagedUploadModal.displayName = 'ObsStagedUploadModal';
