import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  BatchRunSummary,
  BootstrapPayload,
  CertBatchRunSummary,
  ConnectionSettings,
  EnvironmentConfig,
  KeyStatus,
  MigrationReport,
  NavId,
  QueryHistoryEntry,
  ReuploadHistoryEntry,
  TableKind,
  ThemeId,
} from '../types/ipc';
import {
  bootstrapApp,
  createBrowserFallbackBootstrap,
  extractErrorMessage,
  isTauriRuntime,
  listBatchRuns,
  listCertBatchRuns,
  listQueryHistory,
  listReuploadHistory,
  saveSettings,
  selectEnvironment,
} from '../lib/ipc';
import {
  APP_THEMES,
  inferEnvRiskLevel as inferEnvRiskFromText,
  type EnvRiskLevel,
} from '../constants/theme';
import {
  InspectorAndToastProvider,
  useInspectorActions,
  useToastActions,
  type ToastState,
} from './inspectorStore';

export type { ToastState, EnvRiskLevel };
export {
  useInspectorActions,
  useInspectorOpen,
  useInspectorStore,
  useToastActions,
  useToastState,
} from './inspectorStore';

export interface EditorSeedPair {
  oldCaseNo: string;
  newCaseNo: string;
}

export interface ReuploadPreset {
  region?: string;
  picSeq?: string;
  crmId?: string;
}

export interface WorkQueryPreset {
  field: 'caseNo' | 'phoneNo' | 'sysAccept';
  value: string;
  autoRun?: boolean;
}

export interface TableQueryPreset {
  table: TableKind;
  caseNo?: string;
  acceptance?: string;
  opMonth?: string;
  autoRun?: boolean;
}

export interface AppStoreContextValue {
  // 低频业务与全局导航状态（不再包含高频 apiLogs / inspectorOpen / toast，避免触发全树重渲染）
  bootstrap: BootstrapPayload;
  loading: boolean;
  isDesktop: boolean;
  nav: NavId;
  railCollapsed: boolean;
  settingsOpen: boolean;
  cmdPaletteOpen: boolean;
  editorSeedPair: EditorSeedPair | null;
  reuploadPreset: ReuploadPreset | null;
  workQueryPreset: WorkQueryPreset | null;
  tableQueryPreset: TableQueryPreset | null;
  repairDirty: boolean;

  // 便捷派生只读字段
  settings: ConnectionSettings;
  currentEnv: EnvironmentConfig;
  envLevel: EnvRiskLevel;
  theme: ThemeId;
  keyStatus: KeyStatus;
  migration: MigrationReport;
  queryHistory: QueryHistoryEntry[];
  reuploadHistory: ReuploadHistoryEntry[];
  batchRuns: BatchRunSummary[];
  certBatchRuns: CertBatchRunSummary[];

  // 稳定引用动作方法（调用 refreshLogs / showToast / toggleInspector 不触发消费 useAppStore 的业务页重渲染）
  reloadBootstrap: () => Promise<void>;
  refreshLogs: () => Promise<void>;
  clearLogs: () => Promise<void>;
  refreshReuploadHistory: () => Promise<void>;
  refreshBatchRuns: () => Promise<void>;
  refreshCertBatchRuns: () => Promise<void>;
  refreshQueryHistory: () => Promise<void>;
  updateKeyStatus: (next: KeyStatus) => void;
  saveConnectionSettings: (next: ConnectionSettings) => Promise<ConnectionSettings>;
  switchEnvironment: (index: number) => Promise<ConnectionSettings>;
  showToast: (msg: string, isError?: boolean) => void;
  dismissToast: () => void;
  setNav: (id: NavId) => void;
  setTheme: (t: ThemeId) => Promise<void>;
  setRailCollapsed: (v: boolean) => void;
  toggleRail: () => void;
  setInspectorOpen: (v: boolean) => void;
  toggleInspector: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  openCmdPalette: () => void;
  closeCmdPalette: () => void;
  sendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  clearEditorSeedPair: () => void;
  sendToReupload: (preset: ReuploadPreset) => void;
  clearReuploadPreset: () => void;
  sendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
  clearWorkQueryPreset: () => void;
  sendToTableQuery: (preset: TableQueryPreset) => void;
  clearTableQueryPreset: () => void;
  setRepairDirty: (dirty: boolean) => void;
}

export interface AppConfigContextValue {
  isDesktop: boolean;
  settings: ConnectionSettings;
  currentEnv: EnvironmentConfig;
  envLevel: EnvRiskLevel;
  theme: ThemeId;
  keyStatus: KeyStatus;
  reloadBootstrap: () => Promise<void>;
  refreshLogs: () => Promise<void>;
  clearLogs: () => Promise<void>;
  refreshReuploadHistory: () => Promise<void>;
  refreshBatchRuns: () => Promise<void>;
  refreshCertBatchRuns: () => Promise<void>;
  refreshQueryHistory: () => Promise<void>;
  updateKeyStatus: (next: KeyStatus) => void;
  saveConnectionSettings: (next: ConnectionSettings) => Promise<ConnectionSettings>;
  switchEnvironment: (index: number) => Promise<ConnectionSettings>;
  showToast: (msg: string, isError?: boolean) => void;
  dismissToast: () => void;
  setNav: (id: NavId) => void;
  setTheme: (t: ThemeId) => Promise<void>;
  setRailCollapsed: (v: boolean) => void;
  toggleRail: () => void;
  setInspectorOpen: (v: boolean) => void;
  toggleInspector: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  openCmdPalette: () => void;
  closeCmdPalette: () => void;
  sendToEditor: (oldCaseNo: string, newCaseNo: string) => void;
  clearEditorSeedPair: () => void;
  sendToReupload: (preset: ReuploadPreset) => void;
  clearReuploadPreset: () => void;
  sendToWorkQuery: (
    field: 'caseNo' | 'phoneNo' | 'sysAccept',
    value: string,
    autoRun?: boolean,
  ) => void;
  clearWorkQueryPreset: () => void;
  sendToTableQuery: (preset: TableQueryPreset) => void;
  clearTableQueryPreset: () => void;
  setRepairDirty: (dirty: boolean) => void;
}

const VALID_THEMES: ThemeId[] = APP_THEMES.map((t) => t.id);

export function inferEnvRiskLevel(env: EnvironmentConfig | undefined): EnvRiskLevel {
  return inferEnvRiskFromText(`${env?.name ?? ''} ${env?.baseUrl ?? ''}`);
}

const AppStoreContext = createContext<AppStoreContextValue | null>(null);
const AppConfigContext = createContext<AppConfigContextValue | null>(null);
const ActiveNavContext = createContext<NavId>('work');

const AppStoreInnerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { showToast, dismissToast } = useToastActions();
  const {
    refreshLogs,
    clearLogs,
    setInspectorOpen,
    toggleInspector,
    seedApiLogs,
  } = useInspectorActions();

  const [bootstrap, setBootstrap] = useState<BootstrapPayload>(() =>
    createBrowserFallbackBootstrap(),
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [nav, setNavState] = useState<NavId>('work');
  const [railCollapsed, setRailCollapsed] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState<boolean>(false);
  const [editorSeedPair, setEditorSeedPair] = useState<EditorSeedPair | null>(null);
  const [reuploadPreset, setReuploadPreset] = useState<ReuploadPreset | null>(null);
  const [workQueryPreset, setWorkQueryPreset] = useState<WorkQueryPreset | null>(null);
  const [tableQueryPreset, setTableQueryPreset] = useState<TableQueryPreset | null>(null);
  const [repairDirty, setRepairDirty] = useState<boolean>(false);

  const isDesktop = isTauriRuntime();
  const settingsRef = useRef<ConnectionSettings>(bootstrap.settings);
  settingsRef.current = bootstrap.settings;
  const bootstrapSeqRef = useRef<number>(0);
  const settingsMutationSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reloadBootstrap = useCallback(async () => {
    const reqSeq = ++bootstrapSeqRef.current;
    setLoading(true);
    try {
      const payload = await bootstrapApp();
      if (!mountedRef.current || reqSeq !== bootstrapSeqRef.current) return;
      const safeTheme = VALID_THEMES.includes(payload.settings.theme)
        ? payload.settings.theme
        : 'crystal-aurora';
      seedApiLogs(payload.apiLogs);
      setBootstrap({
        ...payload,
        certBatchRuns: payload.certBatchRuns ?? [],
        apiLogs: [],
        settings: {
          ...payload.settings,
          theme: safeTheme,
        },
      });
    } catch (err) {
      if (!mountedRef.current || reqSeq !== bootstrapSeqRef.current) return;
      showToast(`初始化加载失败：${extractErrorMessage(err)}`, true);
    } finally {
      if (mountedRef.current && reqSeq === bootstrapSeqRef.current) {
        setLoading(false);
      }
    }
  }, [seedApiLogs, showToast]);

  useEffect(() => {
    void reloadBootstrap();
  }, [reloadBootstrap]);

  const settings = bootstrap.settings;
  const currentEnv: EnvironmentConfig = useMemo(() => {
    const envs = settings.environments;
    if (!envs.length) {
      return { name: '未配置环境', baseUrl: '', webBaseUrl: '' };
    }
    const idx = Math.max(0, Math.min(settings.active, envs.length - 1));
    return envs[idx];
  }, [settings]);

  const envLevel = useMemo(() => inferEnvRiskLevel(currentEnv), [currentEnv]);
  const theme: ThemeId = VALID_THEMES.includes(settings.theme)
    ? settings.theme
    : 'crystal-aurora';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.body.setAttribute('data-env', envLevel);
  }, [envLevel]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setCmdPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshReuploadHistory = useCallback(async () => {
    try {
      const rows = await listReuploadHistory(100);
      setBootstrap((prev) => ({ ...prev, reuploadHistory: rows }));
    } catch (err) {
      showToast(`刷新补传流水失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const refreshBatchRuns = useCallback(async () => {
    try {
      const runs = await listBatchRuns(50);
      setBootstrap((prev) => ({ ...prev, batchRuns: runs }));
    } catch (err) {
      showToast(`刷新批量修复批次失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const refreshCertBatchRuns = useCallback(async () => {
    try {
      const runs = await listCertBatchRuns(50);
      setBootstrap((prev) => ({ ...prev, certBatchRuns: runs }));
    } catch (err) {
      showToast(`刷新批量证件照批次失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const refreshQueryHistory = useCallback(async () => {
    try {
      const rows = await listQueryHistory(30);
      setBootstrap((prev) => ({ ...prev, queryHistory: rows }));
    } catch (err) {
      showToast(`刷新查询历史失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const updateKeyStatus = useCallback((next: KeyStatus) => {
    setBootstrap((prev) => ({ ...prev, keyStatus: next }));
  }, []);

  const saveConnectionSettings = useCallback(
    async (next: ConnectionSettings): Promise<ConnectionSettings> => {
      const mutationSeq = ++settingsMutationSeqRef.current;
      const saved = await saveSettings(next);
      if (mountedRef.current && mutationSeq === settingsMutationSeqRef.current) {
        settingsRef.current = saved;
        setBootstrap((prev) => ({ ...prev, settings: saved }));
      }
      return saved;
    },
    [],
  );

  const switchEnvironment = useCallback(
    async (index: number): Promise<ConnectionSettings> => {
      const mutationSeq = ++settingsMutationSeqRef.current;
      if (!isDesktop) {
        const next: ConnectionSettings = {
          ...settingsRef.current,
          active: index,
        };
        settingsRef.current = next;
        setBootstrap((prev) => ({ ...prev, settings: next }));
        const targetEnv = next.environments[index];
        showToast(`已切换至「${targetEnv?.name ?? '目标环境'}」`);
        return next;
      }
      const saved = await selectEnvironment(index);
      if (mountedRef.current && mutationSeq === settingsMutationSeqRef.current) {
        settingsRef.current = saved;
        setBootstrap((prev) => ({ ...prev, settings: saved }));
      }
      const targetEnv = saved.environments[saved.active];
      showToast(`已切换至「${targetEnv?.name ?? '目标环境'}」`);
      return saved;
    },
    [isDesktop, showToast],
  );

  const setTheme = useCallback(
    async (t: ThemeId) => {
      if (!VALID_THEMES.includes(t)) return;
      const mutationSeq = ++settingsMutationSeqRef.current;
      document.documentElement.setAttribute('data-theme', t);
      const nextSettings: ConnectionSettings = {
        ...settingsRef.current,
        theme: t,
      };
      settingsRef.current = nextSettings;
      setBootstrap((prev) => ({ ...prev, settings: { ...prev.settings, theme: t } }));
      if (isDesktop) {
        try {
          const saved = await saveSettings(nextSettings);
          if (mountedRef.current && mutationSeq === settingsMutationSeqRef.current) {
            settingsRef.current = saved;
            setBootstrap((prev) => ({ ...prev, settings: saved }));
          }
        } catch {
          // 主题已即时应用
        }
      }
    },
    [isDesktop],
  );

  const setNav = useCallback((id: NavId) => setNavState(id), []);
  const toggleRail = useCallback(() => setRailCollapsed((prev) => !prev), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const openCmdPalette = useCallback(() => setCmdPaletteOpen(true), []);
  const closeCmdPalette = useCallback(() => setCmdPaletteOpen(false), []);

  const sendToEditor = useCallback(
    (oldCaseNo: string, newCaseNo: string) => {
      setEditorSeedPair({ oldCaseNo, newCaseNo });
      setNavState('editor');
      showToast(`已载入双单据修复：老单 ${oldCaseNo} → 新单 ${newCaseNo}`);
    },
    [showToast],
  );

  const clearEditorSeedPair = useCallback(() => setEditorSeedPair(null), []);

  const sendToReupload = useCallback(
    (preset: ReuploadPreset) => {
      setReuploadPreset(preset);
      setNavState('reupload');
      showToast('已携带工单参数跳转至业务补传中心');
    },
    [showToast],
  );

  const clearReuploadPreset = useCallback(() => setReuploadPreset(null), []);

  const sendToWorkQuery = useCallback(
    (field: 'caseNo' | 'phoneNo' | 'sysAccept', value: string, autoRun = true) => {
      const clean = value.trim();
      if (!clean) return;
      setWorkQueryPreset({ field, value: clean, autoRun });
      setNavState('work');
    },
    [],
  );

  const clearWorkQueryPreset = useCallback(() => setWorkQueryPreset(null), []);

  const sendToTableQuery = useCallback((preset: TableQueryPreset) => {
    setTableQueryPreset(preset);
    setNavState('tables');
  }, []);

  const clearTableQueryPreset = useCallback(() => setTableQueryPreset(null), []);

  const value = useMemo<AppStoreContextValue>(
    () => ({
      bootstrap,
      loading,
      isDesktop,
      nav,
      railCollapsed,
      settingsOpen,
      cmdPaletteOpen,
      editorSeedPair,
      reuploadPreset,
      workQueryPreset,
      tableQueryPreset,
      repairDirty,
      settings,
      currentEnv,
      envLevel,
      theme,
      keyStatus: bootstrap.keyStatus,
      migration: bootstrap.migration,
      queryHistory: bootstrap.queryHistory,
      reuploadHistory: bootstrap.reuploadHistory,
      batchRuns: bootstrap.batchRuns,
      certBatchRuns: bootstrap.certBatchRuns ?? [],
      reloadBootstrap,
      refreshLogs,
      clearLogs,
      refreshReuploadHistory,
      refreshBatchRuns,
      refreshCertBatchRuns,
      refreshQueryHistory,
      updateKeyStatus,
      saveConnectionSettings,
      switchEnvironment,
      showToast,
      dismissToast,
      setNav,
      setTheme,
      setRailCollapsed,
      toggleRail,
      setInspectorOpen,
      toggleInspector,
      openSettings,
      closeSettings,
      openCmdPalette,
      closeCmdPalette,
      sendToEditor,
      clearEditorSeedPair,
      sendToReupload,
      clearReuploadPreset,
      sendToWorkQuery,
      clearWorkQueryPreset,
      sendToTableQuery,
      clearTableQueryPreset,
      setRepairDirty,
    }),
    [
      bootstrap,
      loading,
      isDesktop,
      nav,
      railCollapsed,
      settingsOpen,
      cmdPaletteOpen,
      editorSeedPair,
      reuploadPreset,
      workQueryPreset,
      tableQueryPreset,
      repairDirty,
      settings,
      currentEnv,
      envLevel,
      theme,
      reloadBootstrap,
      refreshLogs,
      clearLogs,
      refreshReuploadHistory,
      refreshBatchRuns,
      refreshCertBatchRuns,
      refreshQueryHistory,
      updateKeyStatus,
      saveConnectionSettings,
      switchEnvironment,
      showToast,
      dismissToast,
      setNav,
      setTheme,
      toggleRail,
      setInspectorOpen,
      toggleInspector,
      openSettings,
      closeSettings,
      openCmdPalette,
      closeCmdPalette,
      sendToEditor,
      clearEditorSeedPair,
      sendToReupload,
      clearReuploadPreset,
      sendToWorkQuery,
      clearWorkQueryPreset,
      sendToTableQuery,
      clearTableQueryPreset,
    ],
  );

  const configValue = useMemo<AppConfigContextValue>(
    () => ({
      isDesktop,
      settings,
      currentEnv,
      envLevel,
      theme,
      keyStatus: bootstrap.keyStatus,
      reloadBootstrap,
      refreshLogs,
      clearLogs,
      refreshReuploadHistory,
      refreshBatchRuns,
      refreshCertBatchRuns,
      refreshQueryHistory,
      updateKeyStatus,
      saveConnectionSettings,
      switchEnvironment,
      showToast,
      dismissToast,
      setNav,
      setTheme,
      setRailCollapsed,
      toggleRail,
      setInspectorOpen,
      toggleInspector,
      openSettings,
      closeSettings,
      openCmdPalette,
      closeCmdPalette,
      sendToEditor,
      clearEditorSeedPair,
      sendToReupload,
      clearReuploadPreset,
      sendToWorkQuery,
      clearWorkQueryPreset,
      sendToTableQuery,
      clearTableQueryPreset,
      setRepairDirty,
    }),
    [
      isDesktop,
      settings,
      currentEnv,
      envLevel,
      theme,
      bootstrap.keyStatus,
      reloadBootstrap,
      refreshLogs,
      clearLogs,
      refreshReuploadHistory,
      refreshBatchRuns,
      refreshCertBatchRuns,
      refreshQueryHistory,
      updateKeyStatus,
      saveConnectionSettings,
      switchEnvironment,
      showToast,
      dismissToast,
      setNav,
      setTheme,
      toggleRail,
      setInspectorOpen,
      toggleInspector,
      openSettings,
      closeSettings,
      openCmdPalette,
      closeCmdPalette,
      sendToEditor,
      clearEditorSeedPair,
      sendToReupload,
      clearReuploadPreset,
      sendToWorkQuery,
      clearWorkQueryPreset,
      sendToTableQuery,
      clearTableQueryPreset,
    ],
  );

  return (
    <ActiveNavContext.Provider value={nav}>
      <AppConfigContext.Provider value={configValue}>
        <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>
      </AppConfigContext.Provider>
    </ActiveNavContext.Provider>
  );
};

export const AppStoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <InspectorAndToastProvider>
    <AppStoreInnerProvider>{children}</AppStoreInnerProvider>
  </InspectorAndToastProvider>
);

export function useActiveNav(): NavId {
  return useContext(ActiveNavContext);
}

/**
 * 仅订阅低频全局连接配置与稳定动作回调（不随 nav / queryHistory / repairDirty / settingsOpen / cmdPaletteOpen 波动），
 * 供重型 PDF / 报文 / 画廊与 Keep-Alive 保活子模块使用，彻底隔绝高频 UI 状态广播触发的隐藏树重渲染。
 */
export function useAppConfig(): AppConfigContextValue {
  const ctx = useContext(AppConfigContext);
  if (!ctx) {
    throw new Error('useAppConfig 必须在 AppStoreProvider 内部使用');
  }
  return ctx;
}

export function useAppStore(): AppStoreContextValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) {
    throw new Error('useAppStore 必须在 AppStoreProvider 内部使用');
  }
  return ctx;
}
