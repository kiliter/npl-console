import React, { useCallback } from 'react';
import { Badge, Tag, Tooltip } from 'antd';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  FileText,
  PenTool,
  Search,
  Settings,
  Table2,
  Terminal,
  Zap,
} from 'lucide-react';
import {
  useAppStore,
  useInspectorStore,
  useToastActions,
  useToastState,
} from '../../store/appStore';
import { DockedInspector } from '../Inspector/DockedInspector';
import { SettingsModal } from '../Modals/SettingsModal';
import { CmdPaletteModal } from '../Modals/CmdPaletteModal';
import { extractErrorMessage } from '../../lib/ipc';
import type { NavId, ThemeId } from '../../types/ipc';
import { AppTopbar } from './AppTopbar';

const NAV_META: Record<NavId, { title: string; subtitle: string }> = {
  work: { title: '工单核查', subtitle: '只读查询 · 单据影像与报文审计' },
  tables: { title: '五表数据查', subtitle: 'WO_INFO / BIZ / SIGN / PIC / INTER_RESULT · SM4 解密' },
  logs: { title: '双中心服务日志', subtitle: 'npl-service / npl-web · 1.5MB 分片下载' },
  editor: { title: '单据图片修复', subtitle: '新老单据双栏比对 · 实时流光连线' },
  batch: { title: '批量修复工作台', subtitle: '订单号批量诊断 · 三级安全覆盖上传' },
  reupload: { title: '业务补传中心', subtitle: '两步 JSON 审验推送 · 实时响应审计' },
};

const InspectorRailButton: React.FC<{ railCollapsed: boolean }> = React.memo(({ railCollapsed }) => {
  const { apiLogs, toggleInspector } = useInspectorStore();
  return (
    <Tooltip title={railCollapsed ? `接口监视器 (${apiLogs.length})` : ''} placement="right">
      <button type="button" className="nav-btn" onClick={toggleInspector}>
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
    reuploadHistory,
    repairDirty,
    openSettings,
    openCmdPalette,
    switchEnvironment,
    showToast,
  } = useAppStore();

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
      <button type="button" className={`nav-btn ${nav === id ? 'active' : ''}`} onClick={() => setNav(id)}>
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
            <div className="rail-brand">
              <img className="brand-logo" src="/app-icon.png" alt="NPL" />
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
                    ) : (
                      <Tag
                        color="red"
                        className="nav-pill"
                        style={{ marginInlineEnd: 0, lineHeight: '16px', fontSize: 10, padding: '0 6px', borderRadius: 999 }}
                      >
                        NEW
                      </Tag>
                    )
                  )}
                </div>
              </div>
            </div>

            <div className="rail-foot">
              <InspectorRailButton railCollapsed={railCollapsed} />
              <Tooltip title={railCollapsed ? '连接与密钥设置' : ''} placement="right">
                <button type="button" className="nav-btn" onClick={openSettings}>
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

      <SettingsModal />
      <CmdPaletteModal />
      <ToastBanner />
    </>
  );
};
