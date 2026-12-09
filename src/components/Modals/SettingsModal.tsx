import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Space, Tabs, Tag } from 'antd';
import { Activity, Check, Database, KeyRound, Server, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import { extractErrorMessage } from '../../lib/ipc';
import { isPerfLogEnabled, subscribePerfLogEnabled } from '../../lib/perfLogger';
import type { ConnectionSettings, ThemeId } from '../../types/ipc';
import { SettingsDebugTab } from './SettingsDebugTab';
import { SettingsEnvTab } from './SettingsEnvTab';
import { SettingsKeyTab } from './SettingsKeyTab';
import { SettingsStorageTab } from './SettingsStorageTab';

type SettingsTab = 'env' | 'key' | 'storage' | 'debug';

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    closeSettings,
    settings,
    keyStatus,
    migration,
    saveConnectionSettings,
    updateKeyStatus,
    reloadBootstrap,
    setTheme,
    showToast,
  } = useAppStore();

  const [tab, setTab] = useState<SettingsTab>('env');
  const [draft, setDraft] = useState<ConnectionSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [perfLogEnabled, setPerfLogEnabledState] = useState<boolean>(() => isPerfLogEnabled());
  const wasOpenRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    return subscribePerfLogEnabled((next) => {
      setPerfLogEnabledState(next);
    });
  }, []);

  // 仅在弹窗从关闭 -> 打开边沿初始化 draft，避免编辑期间切主题/刷新存储状态清空未保存草稿
  useEffect(() => {
    const justOpened = settingsOpen && !wasOpenRef.current;
    wasOpenRef.current = settingsOpen;
    if (justOpened) {
      const current = settingsRef.current;
      setDraft({
        ...current,
        environments: current.environments.map((e) => ({ ...e })),
      });
      setFormError(null);
    }
  }, [settingsOpen]);

  const handleSelectTheme = useCallback(
    (theme: ThemeId) => {
      setDraft((prev) => ({ ...prev, theme }));
      void setTheme(theme);
    },
    [setTheme]
  );

  const handleReloadBootstrap = useCallback(() => {
    void reloadBootstrap();
  }, [reloadBootstrap]);

  const handleSaveSettings = async () => {
    setFormError(null);
    if (draft.environments.length === 0) {
      setFormError('请至少配置一个环境');
      return;
    }
    const seen = new Set<string>();
    for (const env of draft.environments) {
      const name = env.name.trim();
      if (!name) {
        setFormError('环境名称不能为空');
        return;
      }
      if (seen.has(name)) {
        setFormError(`环境名称重复：${name}`);
        return;
      }
      seen.add(name);
      if (!/^https?:\/\/\S+/.test(env.baseUrl.trim())) {
        setFormError(`「${name}」服务地址必须是合法的 HTTP/HTTPS 地址`);
        return;
      }
      if (env.webBaseUrl.trim() && !/^https?:\/\/\S+/.test(env.webBaseUrl.trim())) {
        setFormError(`「${name}」Web 地址必须是合法的 HTTP/HTTPS 地址`);
        return;
      }
    }
    if (!draft.loginNo.trim() || !draft.channel.trim()) {
      setFormError('请填写 JWT 工号 (loginNo) 和 JWT 渠道 (channel)');
      return;
    }

    setSaving(true);
    try {
      const cleanDraft: ConnectionSettings = {
        ...draft,
        environments: draft.environments.map((e) => ({
          ...e,
          name: e.name.trim(),
          baseUrl: e.baseUrl.trim().replace(/\/+$/, ''),
          webBaseUrl: e.webBaseUrl.trim().replace(/\/+$/, ''),
        })),
        bucket: draft.bucket.trim(),
        loginNo: draft.loginNo.trim(),
        channel: draft.channel.trim(),
        githubProxy: draft.githubProxy.trim(),
      };
      await saveConnectionSettings(cleanDraft);
      showToast('连接环境与全局参数已持久化到 SQLite');
      closeSettings();
    } catch (err) {
      setFormError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const tabItems = [
    {
      key: 'env',
      label: (
        <Space size={6}>
          <Server size={14} />
          <span>环境管理与全局参数</span>
        </Space>
      ),
      children: (
        <SettingsEnvTab
          draft={draft}
          setDraft={setDraft}
          onSelectTheme={handleSelectTheme}
          showToast={showToast}
        />
      ),
    },
    {
      key: 'key',
      label: (
        <Space size={6}>
          <ShieldCheck size={14} />
          <span>JWT 与密钥库</span>
          <Tag
            color={keyStatus.loaded ? 'success' : 'warning'}
            style={{ marginInlineEnd: 0, fontSize: 11 }}
          >
            {keyStatus.loaded ? '已就绪' : '未导入'}
          </Tag>
        </Space>
      ),
      children: (
        <SettingsKeyTab
          modalOpen={settingsOpen}
          keyStatus={keyStatus}
          updateKeyStatus={updateKeyStatus}
          setFormError={setFormError}
          showToast={showToast}
        />
      ),
    },
    {
      key: 'storage',
      label: (
        <Space size={6}>
          <Database size={14} />
          <span>SQLite 存储与迁移状态</span>
        </Space>
      ),
      children: (
        <SettingsStorageTab
          migration={migration}
          onReloadBootstrap={handleReloadBootstrap}
          showToast={showToast}
        />
      ),
    },
    {
      key: 'debug',
      label: (
        <Space size={6}>
          <Activity size={14} />
          <span>调试与性能日志</span>
          {perfLogEnabled && (
            <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 11 }}>
              录制中
            </Tag>
          )}
        </Space>
      ),
      children: (
        <SettingsDebugTab
          active={settingsOpen && tab === 'debug'}
          showToast={showToast}
        />
      ),
    },
  ];

  return (
    <Modal
      open={settingsOpen}
      onCancel={closeSettings}
      width={840}
      centered
      title={
        <Space size={10}>
          <div className="tc-ico" style={{ width: 32, height: 32 }}>
            <KeyRound size={16} />
          </div>
          <div>
            <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--ink)' }}>
              连接环境、签名密钥与本地存储设置
            </div>
            <div style={{ fontSize: 11.5, fontWeight: 400, color: 'var(--muted)' }}>
              多环境隔离 · 私钥与配置持久化于本地受限权限 SQLite 数据库
            </div>
          </div>
        </Space>
      }
      footer={
        <Space>
          <Button onClick={closeSettings}>关闭</Button>
          {tab === 'env' && (
            <Button
              type="primary"
              loading={saving}
              icon={<Check size={14} />}
              onClick={() => void handleSaveSettings()}
            >
              保存环境与全局配置
            </Button>
          )}
        </Space>
      }
      styles={{
        body: {
          maxHeight: '70vh',
          overflowY: 'auto',
          paddingTop: 8,
        },
      }}
    >
      {formError && (
        <Alert
          type="error"
          showIcon
          closable={{ onClose: () => setFormError(null) }}
          title={formError}
          style={{ marginBottom: 12 }}
        />
      )}

      <Tabs
        activeKey={tab}
        onChange={(k) => {
          setTab(k as SettingsTab);
          setFormError(null);
        }}
        items={tabItems}
      />
    </Modal>
  );
};
