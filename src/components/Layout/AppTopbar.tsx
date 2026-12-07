import React, { useMemo } from 'react';
import { Badge, Button, Dropdown, Segmented, Space, Tag, Tooltip, type MenuProps } from 'antd';
import { Check, ChevronDown, Copy, Globe, KeyRound, Menu, Search, Settings } from 'lucide-react';
import { inferEnvRiskLevel, useToastActions } from '../../store/appStore';
import { copyTextToClipboard, modShortcut } from '../../lib/ipc';
import { useContextMenu } from '../ContextMenu';
import type { ConnectionSettings, EnvironmentConfig, KeyStatus, ThemeId } from '../../types/ipc';

const LIGHT_THEMES: Array<{ id: ThemeId; short: string; color: string; title: string }> = [
  { id: 'crystal-aurora', short: '极光', color: '#2563eb', title: '晶透极光白（默认）' },
  { id: 'glacier-mint', short: '青釉', color: '#0d9488', title: '冰川青釉' },
  { id: 'swiss-archival', short: '朱印', color: '#c8372d', title: '瑞士朱印' },
];

function envRiskMeta(level: 'prod' | 'gray' | 'test') {
  if (level === 'test') return { color: 'success' as const, text: '测试安全' };
  if (level === 'gray') return { color: 'warning' as const, text: '灰度验证' };
  return { color: 'error' as const, text: '写操作警示' };
}

interface AppTopbarProps {
  title: string;
  subtitle: string;
  railCollapsed: boolean;
  theme: ThemeId;
  settings: ConnectionSettings;
  currentEnv: EnvironmentConfig;
  envLevel: 'prod' | 'gray' | 'test';
  keyStatus: KeyStatus;
  onToggleRail: () => void;
  onOpenCmdPalette: () => void;
  onSelectTheme: (theme: ThemeId) => void;
  onOpenSettings: () => void;
  onSwitchEnv: (idx: number) => void;
}

export const AppTopbar: React.FC<AppTopbarProps> = React.memo(
  ({
    title,
    subtitle,
    railCollapsed,
    theme,
    settings,
    currentEnv,
    envLevel,
    keyStatus,
    onToggleRail,
    onOpenCmdPalette,
    onSelectTheme,
    onOpenSettings,
    onSwitchEnv,
  }) => {
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();

    const copyText = (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败`, true));
    };

    const envMenuItems: MenuProps['items'] = useMemo(() => {
      const curRisk = envRiskMeta(envLevel);
      return [
        {
          key: '__header',
          type: 'group',
          label: (
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
              切换后台环境（当前：{curRisk.text}）
            </span>
          ),
          children: settings.environments.map((env, idx) => {
            const risk = envRiskMeta(inferEnvRiskLevel(env));
            const isActive = idx === settings.active;
            return {
              key: `env-${idx}`,
              label: (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minWidth: 260, padding: '2px 0' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: isActive ? 800 : 600, fontSize: 12.5, color: isActive ? 'var(--accent)' : 'var(--ink)', display: 'flex', alignItems: 'center', gap: 5 }}>
                      {isActive && <Check size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{env.name}</span>
                    </div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200 }}>
                      {env.baseUrl}
                    </div>
                  </div>
                  <Tag color={risk.color} style={{ marginInlineEnd: 0, flexShrink: 0 }}>{risk.text}</Tag>
                </div>
              ),
              onClick: () => onSwitchEnv(idx),
            };
          }),
        },
        { type: 'divider' },
        {
          key: '__manage',
          icon: <Settings size={14} />,
          label: <span style={{ fontWeight: 600 }}>管理环境与密钥配置…</span>,
          onClick: onOpenSettings,
        },
      ];
    }, [envLevel, onOpenSettings, onSwitchEnv, settings.active, settings.environments]);

    const themeOptions = useMemo(
      () =>
        LIGHT_THEMES.map((item) => ({
          value: item.id,
          label: (
            <Tooltip title={item.title} placement="bottom">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: item.color, display: 'inline-block' }} />
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>{item.short}</span>
              </span>
            </Tooltip>
          ),
        })),
      []
    );

    return (
      <header className="topbar">
        <Tooltip title={railCollapsed ? '展开导航轨' : '折叠导航轨'}>
          <Button
            type="text"
            size="small"
            icon={<Menu size={15} />}
            onClick={onToggleRail}
            style={{
              width: 29,
              height: 29,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--bg-subtle)',
              border: '1px solid var(--line)',
            }}
          />
        </Tooltip>

        <div className="crumb-box">
          <span className="crumb-title">{title}</span>
          <span className="crumb-sub">{subtitle}</span>
        </div>

        <Tooltip title={`快捷键 ${modShortcut('K')} 打开命令面板`}>
          <button type="button" className="cmd-box" onClick={onOpenCmdPalette}>
            <Search size={14} />
            <span className="cmd-hint">直达模块、切主题或补传…</span>
            <span className="kbd">{modShortcut('K')}</span>
          </button>
        </Tooltip>

        <Space size={8} className="top-actions">
          <Segmented
            size="small"
            value={theme}
            options={themeOptions}
            onChange={(val) => onSelectTheme(val as ThemeId)}
          />

          <Tooltip
            title={
              keyStatus.loaded
                ? `已加载签名私钥：${keyStatus.alias || '默认'}`
                : '尚未导入签名私钥，点击打开设置导入'
            }
          >
            <Button
              size="small"
              onClick={onOpenSettings}
              onContextMenu={(e) =>
                showContextMenu(e, [
                  { type: 'header', label: keyStatus.loaded ? 'JWT 签名私钥已就绪' : '尚未导入私钥' },
                  {
                    key: 'open-key-settings',
                    label: '打开密钥与连接设置',
                    icon: <KeyRound size={13} />,
                    onClick: onOpenSettings,
                  },
                  keyStatus.loaded && keyStatus.alias
                    ? {
                        key: 'copy-alias',
                        label: `复制私钥别名 (${keyStatus.alias})`,
                        icon: <Copy size={13} />,
                        onClick: () => copyText(keyStatus.alias, '私钥别名'),
                      }
                    : null,
                ])
              }
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 28, borderRadius: 7 }}
            >
              <Badge status={keyStatus.loaded ? 'success' : 'warning'} />
              <span style={{ fontSize: 12, fontWeight: 600 }}>
                {keyStatus.loaded ? 'JWT 就绪' : '未导私钥'}
              </span>
            </Button>
          </Tooltip>

          <Dropdown menu={{ items: envMenuItems }} trigger={['click']} placement="bottomRight">
            <Tooltip title={`当前环境：${currentEnv.name} (${currentEnv.baseUrl || '未配置'})`}>
              <button
                type="button"
                className="env-btn"
                onContextMenu={(e) =>
                  showContextMenu(e, [
                    { type: 'header', label: currentEnv.name },
                    currentEnv.baseUrl
                      ? {
                          key: 'copy-base',
                          label: '复制服务基址 (baseUrl)',
                          icon: <Copy size={13} />,
                          onClick: () => copyText(currentEnv.baseUrl, '服务基址'),
                        }
                      : null,
                    currentEnv.webBaseUrl
                      ? {
                          key: 'copy-web',
                          label: '复制 Web 日志地址 (webBaseUrl)',
                          icon: <Copy size={13} />,
                          onClick: () => copyText(currentEnv.webBaseUrl, 'Web 地址'),
                        }
                      : null,
                    { type: 'divider' },
                    {
                      key: 'switch-env',
                      label: '切换后台环境',
                      icon: <Globe size={13} />,
                      children: settings.environments.map((env, idx) => ({
                        key: `ctx-env-${idx}`,
                        label: env.name,
                        checked: idx === settings.active,
                        onClick: () => onSwitchEnv(idx),
                      })),
                    },
                    { type: 'divider' },
                    {
                      key: 'manage-env',
                      label: '管理环境与密钥配置…',
                      icon: <Settings size={13} />,
                      onClick: onOpenSettings,
                    },
                  ])
                }
              >
                <span className="pulse-dot env" />
                <span>{currentEnv.name.split(' · ')[0]}</span>
                <ChevronDown size={14} />
              </button>
            </Tooltip>
          </Dropdown>
        </Space>
      </header>
    );
  }
);

AppTopbar.displayName = 'AppTopbar';
