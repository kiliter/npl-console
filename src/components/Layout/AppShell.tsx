import React, { useCallback } from 'react';
import { Badge, Tooltip } from 'antd';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Command,
  Copy,
  FileText,
  Globe,
  IdCard,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  RefreshCw,
  Search,
  Settings,
  Table2,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  useAppStore,
  useInspectorStore,
  useToastActions,
  useToastState,
} from '../../store/appStore';
import { useContextMenu } from '../ContextMenu';
import { DockedInspector } from '../Inspector/DockedInspector';
import { SettingsModal } from '../Modals/SettingsModal';
import { CmdPaletteModal } from '../Modals/CmdPaletteModal';
import { copyTextToClipboard, extractErrorMessage, modShortcut } from '../../lib/ipc';
import type { NavId, ThemeId } from '../../types/ipc';
import { AppTopbar } from './AppTopbar';

const NAV_META: Record<NavId, { title: string; subtitle: string }> = {
  work: { title: '工单核查', subtitle: '只读查询 · 单据影像与报文审计' },
  tables: { title: '五表数据查', subtitle: 'WO_INFO / BIZ / SIGN / PIC / INTER_RESULT · SM4 解密' },
  logs: { title: '双中心服务日志', subtitle: 'npl-service / npl-web · 1.5MB 分片下载' },
  editor: { title: '单据图片修复', subtitle: '新老单据双栏比对 · 实时流光连线' },
  batch: { title: '批量修复工作台', subtitle: '订单号批量诊断 · 三级安全覆盖上传' },
  reupload: { title: '业务补传中心', subtitle: '两步 JSON 审验推送 · 实时响应审计' },
  certBatch: { title: '批量修复证件照', subtitle: '目录 JPG 自动匹配 · 方框异常稽核与双目标安全覆盖' },
};

const InspectorRailButton: React.FC<{ railCollapsed: boolean }> = React.memo(({ railCollapsed }) => {
  const { apiLogs, inspectorOpen, toggleInspector, refreshLogs, clearLogs } = useInspectorStore();
  const { showContextMenu } = useContextMenu();
  return (
    <Tooltip title={railCollapsed ? `接口监视器 (${apiLogs.length})` : ''} placement="right">
      <button
        type="button"
        className="nav-btn"
        onClick={toggleInspector}
        onContextMenu={(e) =>
          showContextMenu(e, [
            { type: 'header', label: `实时接口监视器 (${apiLogs.length})` },
            {
              key: 'toggle',
              label: inspectorOpen ? '收起监视器面板' : '展开监视器面板',
              icon: <Terminal size={13} />,
              onClick: toggleInspector,
            },
            {
              key: 'refresh',
              label: '从 SQLite 刷新日志',
              icon: <RefreshCw size={13} />,
              onClick: () => void refreshLogs(),
            },
            { type: 'divider' },
            {
              key: 'clear',
              label: '清空全部接口日志',
              icon: <Trash2 size={13} />,
              danger: true,
              disabled: apiLogs.length === 0,
              onClick: () => void clearLogs(),
            },
          ])
        }
      >
        <Terminal size={16} />
        <span className="nav-txt">接口监视器</span>
        <span className="nav-pill">{apiLogs.length}</span>
      </button>
    </Tooltip>
  );
});
InspectorRailButton.displayName = 'InspectorRailButton';

const ToastBanner: React.FC = React.memo(() => {
  const toast = useToastState();
  const { dismissToast } = useToastActions();
  if (!toast) return null;
  return (
    <div
      className={`toast-banner ${toast.isError ? 'error' : ''}`}
      role="status"
      onClick={dismissToast}
      style={{ cursor: 'pointer' }}
    >
      {toast.isError ? (
        <AlertCircle size={16} style={{ flexShrink: 0 }} />
      ) : (
        <CheckCircle2 size={16} style={{ color: 'var(--ok)', flexShrink: 0 }} />
      )}
      <span>{toast.message}</span>
    </div>
  );
});
ToastBanner.displayName = 'ToastBanner';

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    bootstrap,
    nav,
    setNav,
    railCollapsed,
    toggleRail,
    theme,
    setTheme,
    settings,
    currentEnv,
    envLevel,
    keyStatus,
    batchRuns,
    certBatchRuns,
    reuploadHistory,
    repairDirty,
    settingsOpen,
    cmdPaletteOpen,
    openSettings,
    openCmdPalette,
    switchEnvironment,
    reloadBootstrap,
    showToast,
  } = useAppStore();
  const { showContextMenu } = useContextMenu();

  const copyText = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败`, true));
    },
    [showToast]
  );

  const meta = NAV_META[nav];

  const handleSwitchEnv = useCallback(
    (idx: number) => {
      void switchEnvironment(idx).catch((err) => {
        showToast(`切换环境失败：${extractErrorMessage(err)}`, true);
      });
    },
    [showToast, switchEnvironment]
  );

  const handleSelectTheme = useCallback(
    (nextTheme: ThemeId) => {
      void setTheme(nextTheme);
    },
    [setTheme]
  );

  const navBtn = (id: NavId, label: string, icon: React.ReactNode, pill?: React.ReactNode) => {
    const button = (
      <button
        type="button"
        className={`nav-btn ${nav === id ? 'active' : ''}`}
        onClick={() => setNav(id)}
        onContextMenu={(e) =>
          showContextMenu(e, [
            { type: 'header', label: NAV_META[id].title },
            {
              key: 'open-nav',
              label: nav === id ? `当前位于「${label}」` : `切换到「${label}」`,
              icon,
              disabled: nav === id,
              onClick: () => setNav(id),
            },
            { type: 'divider' },
            {
              key: 'toggle-rail',
              label: railCollapsed ? '展开导航轨' : '折叠导航轨',
              icon: railCollapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />,
              onClick: toggleRail,
            },
            {
              key: 'cmd',
              label: '打开命令面板',
              icon: <Command size={13} />,
              shortcut: modShortcut('K'),
              onClick: openCmdPalette,
            },
          ])
        }
      >
        {icon}
        <span className="nav-txt">{label}</span>
        {pill}
      </button>
    );
    return railCollapsed ? (
      <Tooltip title={label} placement="right" key={id}>
        {button}
      </Tooltip>
    ) : (
      <React.Fragment key={id}>{button}</React.Fragment>
    );
  };

  return (
    <>
      <div className="ambient-bg" aria-hidden="true">
        <div className="ambient-grid" />
      </div>

      <div className="app-root">
        <Tooltip
          title={`当前环境：${currentEnv.name} (${currentEnv.baseUrl || '未配置'})`}
          placement="bottom"
        >
          <div className="env-rail-line" />
        </Tooltip>

        <div className="app-frame">
          <aside className={`rail ${railCollapsed ? 'collapsed' : ''}`}>
            <div
              className="rail-brand"
              onContextMenu={(e) =>
                showContextMenu(e, [
                  { type: 'header', label: `NPL Console · v${bootstrap.appVersion}` },
                  {
                    key: 'copy-ver',
                    label: '复制应用版本号',
                    icon: <Copy size={13} />,
                    onClick: () => copyText(`v${bootstrap.appVersion}`, '版本号'),
                  },
                  {
                    key: 'reload-app',
                    label: '重载本地配置与历史',
                    icon: <RefreshCw size={13} />,
                    onClick: () => void reloadBootstrap(),
                  },
                  { type: 'divider' },
                  {
                    key: 'toggle-rail',
                    label: railCollapsed ? '展开左侧导航轨' : '折叠左侧导航轨',
                    icon: railCollapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />,
                    onClick: toggleRail,
                  },
                  {
                    key: 'settings',
                    label: '连接与密钥设置…',
                    icon: <Settings size={13} />,
                    onClick: openSettings,
                  },
                ])
              }
            >
              <img className="brand-logo" src="/app-icon-64.png" alt="NPL" />
              <div className="brand-meta">
                <div className="brand-name">无纸化维护中心</div>
                <div
                  className="brand-ver"
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
                  title={`NPL CONSOLE · v${bootstrap.appVersion}`}
                >
                  NPL · v{bootstrap.appVersion.replace('-preview', '')}
                </div>
              </div>
            </div>

            <div className="rail-body">
              <div>
                <div className="nav-section-title">核查诊断</div>
                <div className="nav-group">
                  {navBtn('work', '工单核查', <Search size={16} />)}
                  {navBtn('tables', '五表数据查', <Table2 size={16} />)}
                  {navBtn('logs', '双中心日志', <FileText size={16} />)}
                </div>
              </div>

              <div>
                <div className="nav-section-title">修复与补传</div>
                <div className="nav-group">
                  {navBtn(
                    'editor',
                    '单据修复',
                    <PenTool size={16} />,
                    repairDirty ? (
                      <Tooltip title="有未上传的本地修复件">
                        <span className="nav-pill" style={{ background: 'transparent', border: 'none', padding: 0 }}>
                          <Badge status="warning" />
                        </span>
                      </Tooltip>
                    ) : null
                  )}
                  {navBtn(
                    'batch',
                    '批量修复',
                    <Zap size={16} />,
                    batchRuns.length > 0 ? <span className="nav-pill">{batchRuns.length}</span> : null
                  )}
                  {navBtn(
                    'reupload',
                    '业务补传',
                    <CloudUpload size={16} />,
                    reuploadHistory.length > 0 ? (
                      <span className="nav-pill">{reuploadHistory.length}</span>
                    ) : null
                  )}
                  {navBtn(
                    'certBatch',
                    '批量修复证件照',
                    <IdCard size={16} />,
                    certBatchRuns.length > 0 ? <span className="nav-pill">{certBatchRuns.length}</span> : null
                  )}
                </div>
              </div>
            </div>

            <div className="rail-foot">
              <InspectorRailButton railCollapsed={railCollapsed} />
              <Tooltip title={railCollapsed ? '连接与密钥设置' : ''} placement="right">
                <button
                  type="button"
                  className="nav-btn"
                  onClick={openSettings}
                  onContextMenu={(e) =>
                    showContextMenu(e, [
                      { type: 'header', label: `当前环境：${currentEnv.name}` },
                      {
                        key: 'open-settings',
                        label: '打开连接与密钥设置',
                        icon: <Settings size={13} />,
                        onClick: openSettings,
                      },
                      currentEnv.baseUrl
                        ? {
                            key: 'copy-base',
                            label: '复制当前服务基址 (baseUrl)',
                            icon: <Copy size={13} />,
                            onClick: () => copyText(currentEnv.baseUrl, '服务基址'),
                          }
                        : null,
                      settings.environments.length > 0
                        ? {
                            key: 'env-sub',
                            label: '快速切换后台环境',
                            icon: <Globe size={13} />,
                            children: settings.environments.map((env, idx) => ({
                              key: `env-${idx}`,
                              label: env.name,
                              checked: idx === settings.active,
                              onClick: () => handleSwitchEnv(idx),
                            })),
                          }
                        : null,
                    ])
                  }
                >
                  <Settings size={16} />
                  <span className="nav-txt">连接与密钥</span>
                </button>
              </Tooltip>
            </div>
          </aside>

          <div className="content-col">
            <AppTopbar
              title={meta.title}
              subtitle={meta.subtitle}
              railCollapsed={railCollapsed}
              theme={theme}
              settings={settings}
              currentEnv={currentEnv}
              envLevel={envLevel}
              keyStatus={keyStatus}
              onToggleRail={toggleRail}
              onOpenCmdPalette={openCmdPalette}
              onSelectTheme={handleSelectTheme}
              onOpenSettings={openSettings}
              onSwitchEnv={handleSwitchEnv}
            />

            <main className="workspace">{children}</main>
            <DockedInspector />
          </div>
        </div>
      </div>

      {settingsOpen && <SettingsModal />}
      {cmdPaletteOpen && <CmdPaletteModal />}
      <ToastBanner />
    </>
  );
};
