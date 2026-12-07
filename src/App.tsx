import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { App as AntdApp, ConfigProvider, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import type { NavId } from './types/ipc';
import { AppStoreProvider, useAppStore } from './store/appStore';
import { buildAntdTheme } from './styles/antdTheme';
import { AppShell } from './components/Layout/AppShell';
import { WorkQueryPage } from './pages/WorkQuery/WorkQueryPage';

dayjs.locale('zh-cn');

const TableQueryPage = lazy(() =>
  import('./pages/TableQuery/TableQueryPage').then((m) => ({ default: m.TableQueryPage })),
);
const LogFilesPage = lazy(() =>
  import('./pages/LogFiles/LogFilesPage').then((m) => ({ default: m.LogFilesPage })),
);
const PdfEditorPage = lazy(() =>
  import('./pages/PdfEditor/PdfEditorPage').then((m) => ({ default: m.PdfEditorPage })),
);
const BatchRepairPage = lazy(() =>
  import('./pages/BatchRepair/BatchRepairPage').then((m) => ({ default: m.BatchRepairPage })),
);
const ReuploadPage = lazy(() =>
  import('./pages/Reupload/ReuploadPage').then((m) => ({ default: m.ReuploadPage })),
);

const RouteLoadingFallback: React.FC = () => (
  <div
    style={{
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
      minHeight: 240,
      color: 'var(--muted)',
    }}
  >
    <Spin size="large" />
    <span style={{ fontSize: 12.5 }}>正在按需加载工作台模块…</span>
  </div>
);

const WorkspaceRouter: React.FC = () => {
  const { nav } = useAppStore();
  // 首次访问后保活，跨模块切换时保留工单查询结果、PDF 修复画布与批量分析队列状态
  const [visited, setVisited] = useState<Set<NavId>>(() => new Set<NavId>(['work']));

  useEffect(() => {
    setVisited((prev) => {
      if (prev.has(nav)) return prev;
      const next = new Set(prev);
      next.add(nav);
      return next;
    });
  }, [nav]);

  const slot = (id: NavId, node: React.ReactNode, lazyWrap = false) => {
    if (!visited.has(id) && nav !== id) return null;
    return (
      <div
        key={id}
        style={{
          display: nav === id ? 'flex' : 'none',
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          width: '100%',
          height: '100%',
        }}
      >
        {lazyWrap ? <Suspense fallback={<RouteLoadingFallback />}>{node}</Suspense> : node}
      </div>
    );
  };

  return (
    <>
      {slot('work', <WorkQueryPage />)}
      {slot('tables', <TableQueryPage />, true)}
      {slot('logs', <LogFilesPage />, true)}
      {slot('editor', <PdfEditorPage />, true)}
      {slot('batch', <BatchRepairPage />, true)}
      {slot('reupload', <ReuploadPage />, true)}
    </>
  );
};

const ThemedAppShell: React.FC = () => {
  const { theme } = useAppStore();
  const antdTheme = useMemo(() => buildAntdTheme(theme), [theme]);

  return (
    <ConfigProvider locale={zhCN} theme={antdTheme}>
      <AntdApp style={{ width: '100%', height: '100%' }}>
        <AppShell>
          <WorkspaceRouter />
        </AppShell>
      </AntdApp>
    </ConfigProvider>
  );
};

export const App: React.FC = () => {
  return (
    <AppStoreProvider>
      <ThemedAppShell />
    </AppStoreProvider>
  );
};

export default App;
