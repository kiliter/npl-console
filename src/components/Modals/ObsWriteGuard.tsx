import React from 'react';
import { Input, Space, Tag, Typography } from 'antd';
import { ShieldAlert } from 'lucide-react';
import type { EnvRiskLevel } from '../../store/appStore';

export function getEnvRiskTagColor(envLevel: EnvRiskLevel): 'error' | 'warning' | 'success' {
  return envLevel === 'prod' ? 'error' : envLevel === 'gray' ? 'warning' : 'success';
}

export interface ObsModalTitleBadgeProps {
  title: React.ReactNode;
  envName: string;
  envLevel: EnvRiskLevel;
  subtitle?: React.ReactNode;
}

/**
 * OBS 生产写操作确认弹窗统一高危标题头组件（供工单上传修复件、双栏编辑器上传、批量修复上传、批量修复证件照上传统一复用）。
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
  expectedPhrase: string;
  value: string;
  disabled?: boolean;
  labelPrefix?: string;
  onChange: (next: string) => void;
  onPasteBlocked: () => void;
}

/**
 * 生产写操作防误触手动口令确认框（强制拦截剪贴板粘贴，满足 AGENTS.md 写操作门禁铁律）。
 */
export const AntiPastePhraseInput: React.FC<AntiPastePhraseInputProps> = React.memo(
  ({
    expectedPhrase,
    value,
    disabled = false,
    labelPrefix = '请手动输入确认口令',
    onChange,
    onPasteBlocked,
  }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
        {labelPrefix} <Typography.Text code>{expectedPhrase}</Typography.Text>（禁止粘贴）：
      </div>
      <Input
        value={value}
        disabled={disabled}
        placeholder={`请逐字输入：${expectedPhrase}`}
        status={value && value.trim() !== expectedPhrase ? 'warning' : undefined}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          e.preventDefault();
          onPasteBlocked();
        }}
      />
    </div>
  ),
);
AntiPastePhraseInput.displayName = 'AntiPastePhraseInput';
