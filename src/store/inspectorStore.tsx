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
import { clearApiLogs, extractErrorMessage, listApiLogs } from '../lib/ipc';

export interface ToastState {
  id: number;
  message: string;
  isError: boolean;
}

export interface InspectorActionsContextValue {
  setInspectorOpen: (v: boolean) => void;
  toggleInspector: () => void;
  refreshLogs: () => Promise<void>;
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

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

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

  const seedApiLogs = useCallback((logs: ApiLogEntry[]) => {
    setApiLogs(logs);
  }, []);

  const refreshLogs = useCallback(async () => {
    try {
      const logs = await listApiLogs(120);
      setApiLogs(logs);
    } catch (err) {
      showToast(`刷新接口日志失败：${extractErrorMessage(err)}`, true);
    }
  }, [showToast]);

  const clearLogs = useCallback(async () => {
    try {
      await clearApiLogs();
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
      clearLogs,
      seedApiLogs,
    }),
    [toggleInspector, refreshLogs, clearLogs, seedApiLogs],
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
