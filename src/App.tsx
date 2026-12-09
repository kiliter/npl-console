import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { App as AntdApp, Button, ConfigProvider, Result, Space, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import type { NavId } from './types/ipc';
import { AppStoreProvider, useAppStore } from './store/appStore';
import { buildAntdTheme } from './styles/antdTheme';
import { AppShell } from './components/Layout/AppShell';
import { ContextMenuProvider } from './components/ContextMenu';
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
const BatchCertPhotoPage = lazy(() =>
  import('./pages/BatchCertPhoto/BatchCertPhotoPage').then((m) => ({
    default: m.BatchCertPhotoPage,
  })),
);

interface AppErrorBoundaryProps {
  scopeName: string;
  onResetToHome?: () => void;
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends React.Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.scopeName}]`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        style={{
          flex: 1,
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          overflow: 'auto',
          background: 'var(--bg-root)',
        }}
      >
        <Result
          status="error"
          title={`${this.props.scopeName}发生异常`}
          subTitle={error.message || '发生了未预期的渲染或模块加载错误，可点击重试恢复。'}
          extra={
            <Space>
              <Button type="primary" onClick={this.handleRetry}>
                重新加载本模块
              </Button>
              {this.props.onResetToHome && (
                <Button
                  onClick={() => {
                    this.setState({ error: null });
                    this.props.onResetToHome?.();
                  }}
                >
                  返回工单核查
                </Button>
              )}
              <Button onClick={() => window.location.reload()}>刷新整个应用</Button>
            </Space>
          }
        />
      </div>
    );
  }
}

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

const NAV_LABELS: Record<NavId, string> = {
  work: '工单核查模块',
  tables: '五表数据查模块',
  logs: '双中心日志模块',
  editor: '单据图片修复模块',
  batch: '批量修复工作台',
  reupload: '业务补传中心',
  certBatch: '批量修复证件照工作台',
};

const WorkspaceRouter: React.FC = () => {
  const { nav, setNav } = useAppStore();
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
    const content = lazyWrap ? <Suspense fallback={<RouteLoadingFallback />}>{node}</Suspense> : node;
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
        <AppErrorBoundary
          scopeName={NAV_LABELS[id]}
          onResetToHome={id !== 'work' ? () => setNav('work') : undefined}
        >
          {content}
        </AppErrorBoundary>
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
      {slot('certBatch', <BatchCertPhotoPage />, true)}
    </>
  );
};

const ThemedAppShell: React.FC = () => {
  const { theme } = useAppStore();
  const antdTheme = useMemo(() => buildAntdTheme(theme), [theme]);

  return (
    <ConfigProvider locale={zhCN} theme={antdTheme}>
      <AntdApp style={{ width: '100%', height: '100%' }}>
        <AppErrorBoundary scopeName="无纸化维护工作台">
          <ContextMenuProvider>
            <AppShell>
              <WorkspaceRouter />
            </AppShell>
          </ContextMenuProvider>
        </AppErrorBoundary>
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
