import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ApiLogEntry } from '../types/ipc';
import {
  clearApiLogs,
  extractErrorMessage,
  getApiLogDetail,
  listApiLogSummaries,
} from '../lib/ipc';

export interface ToastState {
  id: number;
  message: string;
  isError: boolean;
}

export interface InspectorActionsContextValue {
  setInspectorOpen: (v: boolean) => void;
  toggleInspector: () => void;
  refreshLogs: (immediate?: boolean) => Promise<void>;
  ensureLogDetail: (id: number) => Promise<ApiLogEntry | null>;
  clearLogs: () => Promise<void>;
  seedApiLogs: (logs: ApiLogEntry[]) => void;
}

export interface InspectorStoreContextValue extends InspectorActionsContextValue {
  apiLogs: ApiLogEntry[];
  inspectorOpen: boolean;
}

export interface ToastActionsContextValue {
  showToast: (msg: string, isError?: boolean) => void;
  dismissToast: () => void;
}

const InspectorStateContext = createContext<InspectorStoreContextValue | null>(null);
const InspectorOpenContext = createContext<boolean>(false);
const InspectorActionsContext = createContext<InspectorActionsContextValue | null>(null);
const ToastStateContext = createContext<ToastState | null>(null);
const ToastActionsContext = createContext<ToastActionsContextValue | null>(null);

export const InspectorAndToastProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [apiLogs, setApiLogs] = useState<ApiLogEntry[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef<number>(1);
  const refreshTimerRef = useRef<number | null>(null);
  const pendingRefreshResolversRef = useRef<Array<() => void>>([]);
  const lastRefreshAtRef = useRef<number>(0);
  const refreshInflightRef = useRef<Promise<void> | null>(null);
  const detailCacheRef = useRef<Map<number, ApiLogEntry>>(new Map());
  const detailInflightRef = useRef<Map<number, Promise<ApiLogEntry | null>>>(new Map());

  const flushPendingRefreshResolvers = useCallback(() => {
    const resolvers = pendingRefreshResolversRef.current;
    if (resolvers.length === 0) return;
    pendingRefreshResolversRef.current = [];
    for (const resolve of resolvers) {
      resolve();
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      flushPendingRefreshResolvers();
    };
  }, [flushPendingRefreshResolvers]);

  const showToast = useCallback((msg: string, isError = false) => {
    const id = toastSeqRef.current++;
    setToast({ id, message: msg, isError });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, isError ? 4200 : 2800);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const toggleInspector = useCallback(() => {
    setInspectorOpen((prev) => !prev);
  }, []);

  const mergeCachedDetails = useCallback((rows: ApiLogEntry[]): ApiLogEntry[] => {
    const cache = detailCacheRef.current;
    if (cache.size === 0) return rows;
    return rows.map((row) => {
      if (!row.bodyOmitted) return row;
      const hit = cache.get(row.id);
      return hit ?? row;
    });
  }, []);

  const seedApiLogs = useCallback(
    (logs: ApiLogEntry[]) => {
      for (const item of logs) {
        if (!item.bodyOmitted) {
          detailCacheRef.current.set(item.id, item);
        }
      }
      setApiLogs(mergeCachedDetails(logs));
    },
    [mergeCachedDetails],
  );

  const doRefreshNow = useCallback(async () => {
    if (refreshInflightRef.current) {
      return refreshInflightRef.current;
    }
    const task = (async () => {
      try {
        lastRefreshAtRef.current = Date.now();
        const logs = await listApiLogSummaries(120);
        // 清理已不在最新列表中的旧缓存，控制内存恒定有界
        if (detailCacheRef.current.size > 160) {
          const keepIds = new Set(logs.map((l) => l.id));
          for (const id of detailCacheRef.current.keys()) {
            if (!keepIds.has(id)) {
              detailCacheRef.current.delete(id);
            }
          }
        }
        setApiLogs(mergeCachedDetails(logs));
      } catch (err) {
        showToast(`刷新接口日志失败：${extractErrorMessage(err)}`, true);
      } finally {
        refreshInflightRef.current = null;
      }
    })();
    refreshInflightRef.current = task;
    return task;
  }, [mergeCachedDetails, showToast]);

  const refreshLogs = useCallback(
    async (immediate = false) => {
      const REFRESH_THROTTLE_MS = 250;
      const elapsed = Date.now() - lastRefreshAtRef.current;
      if (immediate || elapsed >= REFRESH_THROTTLE_MS) {
        if (refreshTimerRef.current !== null) {
          window.clearTimeout(refreshTimerRef.current);
          refreshTimerRef.current = null;
        }
        try {
          await doRefreshNow();
        } finally {
          flushPendingRefreshResolvers();
        }
        return;
      }
      await new Promise<void>((resolve) => {
        pendingRefreshResolversRef.current.push(resolve);
        if (refreshTimerRef.current === null) {
          refreshTimerRef.current = window.setTimeout(() => {
            refreshTimerRef.current = null;
            void doRefreshNow().finally(flushPendingRefreshResolvers);
          }, Math.max(16, REFRESH_THROTTLE_MS - elapsed));
        }
      });
    },
    [doRefreshNow, flushPendingRefreshResolvers],
  );

  const ensureLogDetail = useCallback(async (id: number): Promise<ApiLogEntry | null> => {
    const cached = detailCacheRef.current.get(id);
    if (cached) return cached;
    const inflight = detailInflightRef.current.get(id);
    if (inflight) return inflight;

    const task = getApiLogDetail(id)
      .then((detail) => {
        detailInflightRef.current.delete(id);
        if (detail) {
          detailCacheRef.current.set(id, detail);
          setApiLogs((prev) => prev.map((item) => (item.id === id ? detail : item)));
        }
        return detail;
      })
      .catch(() => {
        detailInflightRef.current.delete(id);
        return null;
      });
    detailInflightRef.current.set(id, task);
    return task;
  }, []);

  const clearLogs = useCallback(async () => {
    try {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      flushPendingRefreshResolvers();
      await clearApiLogs();
      detailCacheRef.current.clear();
      detailInflightRef.current.clear();
      setApiLogs([]);
      showToast('已清空本地接口监视日志');
    } catch (err) {
      showToast(`清空接口日志失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const inspectorActionsValue = useMemo<InspectorActionsContextValue>(
    () => ({
      setInspectorOpen,
      toggleInspector,
      refreshLogs,
      ensureLogDetail,
      clearLogs,
      seedApiLogs,
    }),
    [toggleInspector, refreshLogs, ensureLogDetail, clearLogs, seedApiLogs],
  );

  const inspectorValue = useMemo<InspectorStoreContextValue>(
    () => ({
      apiLogs,
      inspectorOpen,
      ...inspectorActionsValue,
    }),
    [apiLogs, inspectorOpen, inspectorActionsValue],
  );

  const toastActionsValue = useMemo<ToastActionsContextValue>(
    () => ({ showToast, dismissToast }),
    [showToast, dismissToast],
  );

  return (
    <ToastActionsContext.Provider value={toastActionsValue}>
      <ToastStateContext.Provider value={toast}>
        <InspectorActionsContext.Provider value={inspectorActionsValue}>
          <InspectorOpenContext.Provider value={inspectorOpen}>
            <InspectorStateContext.Provider value={inspectorValue}>
              {children}
            </InspectorStateContext.Provider>
          </InspectorOpenContext.Provider>
        </InspectorActionsContext.Provider>
      </ToastStateContext.Provider>
    </ToastActionsContext.Provider>
  );
};

export function useInspectorOpen(): boolean {
  return useContext(InspectorOpenContext);
}

export function useInspectorStore(): InspectorStoreContextValue {
  const ctx = useContext(InspectorStateContext);
  if (!ctx) {
    throw new Error('useInspectorStore 必须在 AppStoreProvider 内部使用');
  }
  return ctx;
}

export function useInspectorActions(): InspectorActionsContextValue {
  const ctx = useContext(InspectorActionsContext);
  if (!ctx) {
    throw new Error('useInspectorActions 必须在 AppStoreProvider 内部使用');
  }
  return ctx;
}

export function useToastState(): ToastState | null {
  return useContext(ToastStateContext);
}

export function useToastActions(): ToastActionsContextValue {
  const ctx = useContext(ToastActionsContext);
  if (!ctx) {
    throw new Error('useToastActions 必须在 AppStoreProvider 内部使用');
  }
  return ctx;
}
