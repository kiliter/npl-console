import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import type {
  ApiLogEntry,
  BatchRunItemRecord,
  BatchRunSummary,
  BootstrapPayload,
  ConnectionSettings,
  DecryptInterResultResponse,
  JsonRecord,
  KeyStatus,
  LogAppKind,
  LogDownloadRequest,
  LogDownloadResponse,
  LogInstanceEntry,
  ObsDownloadRequest,
  ObsDownloadResponse,
  ObsUploadRequest,
  ObsUploadResponse,
  QueryHistoryEntry,
  ReuploadHistoryEntry,
  SignPicSaveRequest,
  SignPicSaveResponse,
  TableQueryRequest,
  WorkQueryRequest,
  WorkQueryResponse,
} from '../types/ipc';
import { base64ToUint8Array } from './formatters';
import { sanitizeFileName } from './platform';

export * from './formatters';
export * from './platform';

export interface BackupFileResponse {
  path: string;
  size: number;
  sha256: string;
}

export interface SaveBatchRunInput {
  envName?: string;
  totalOrders: number;
  repairedCount: number;
  uploadedCount: number;
  items: BatchRunItemRecord[];
}

export interface ImportSigningKeyInput {
  bytesBase64: string;
  password: string;
  keyPassword: string;
  alias: string;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string') return rec.message;
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

async function callIpc<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(
      `当前处于纯浏览器预览环境，无法调用桌面原生命令 "${cmd}"。请通过 Tauri 桌面端（npm run tauri dev）运行。`
    );
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw new Error(extractErrorMessage(err));
  }
}

export function createBrowserFallbackBootstrap(): BootstrapPayload {
  return {
    appVersion: '2.1.0-preview',
    settings: {
      environments: [
        {
          id: 1,
          name: '生产环境 · 江苏主中心',
          baseUrl: 'http://10.32.18.10/js/nplmgr',
          webBaseUrl: 'http://10.32.18.11/npl-web',
        },
        {
          id: 2,
          name: '灰度环境 · 江苏灰度',
          baseUrl: 'http://10.32.18.25/js/nplmgr',
          webBaseUrl: 'http://10.32.18.26/npl-web',
        },
        {
          id: 3,
          name: '测试环境 · 联调集群',
          baseUrl: 'http://10.32.99.8/js/nplmgr',
          webBaseUrl: 'http://10.32.99.9/npl-web',
        },
      ],
      active: 0,
      bucket: '',
      loginNo: '',
      channel: 'NPL_MAINT',
      theme: 'crystal-aurora',
      githubProxy: '',
    },
    keyStatus: {
      loaded: false,
      alias: '',
    },
    migration: {
      dbPath: '~/.config/npl-maintenance/npl-maintenance.db (浏览器预览模式)',
      migratedConnection: false,
      migratedKey: false,
      migratedHistoryCount: 0,
      migratedProxy: false,
    },
    queryHistory: [],
    apiLogs: [],
    reuploadHistory: [],
    batchRuns: [],
  };
}

// ==================== 1. 系统与配置 IPC ====================

export async function bootstrapApp(): Promise<BootstrapPayload> {
  if (!isTauriRuntime()) {
    return createBrowserFallbackBootstrap();
  }
  return callIpc<BootstrapPayload>('bootstrap_app');
}

export async function saveSettings(
  settings: ConnectionSettings
): Promise<ConnectionSettings> {
  if (!isTauriRuntime()) {
    return settings;
  }
  return callIpc<ConnectionSettings>('save_settings', { settings });
}

export async function selectEnvironment(index: number): Promise<ConnectionSettings> {
  return callIpc<ConnectionSettings>('select_environment', { index });
}

export async function importSigningKey(input: ImportSigningKeyInput): Promise<KeyStatus> {
  return callIpc<KeyStatus>('import_signing_key', {
    bytesBase64: input.bytesBase64,
    password: input.password,
    keyPassword: input.keyPassword,
    alias: input.alias,
  });
}

export async function removeSigningKey(): Promise<KeyStatus> {
  return callIpc<KeyStatus>('remove_signing_key');
}

// ==================== 2. 工单与五表查询 IPC ====================

export async function queryWorks(request: WorkQueryRequest): Promise<WorkQueryResponse> {
  return callIpc<WorkQueryResponse>('query_works', { request });
}

export async function queryWorkLinked(
  category: 'message' | 'sign' | 'picture',
  caseNo: string,
  opMonth?: string
): Promise<JsonRecord[]> {
  return callIpc<JsonRecord[]>('query_work_linked', {
    category,
    caseNo,
    opMonth: opMonth || undefined,
  });
}

export async function queryTable(request: TableQueryRequest): Promise<JsonRecord[]> {
  return callIpc<JsonRecord[]>('query_table', { request });
}

export async function decryptInterResult(
  rows: JsonRecord[],
  key: string
): Promise<DecryptInterResultResponse> {
  return callIpc<DecryptInterResultResponse>('decrypt_inter_result', { rows, key });
}

export async function downloadFullBiz(caseNo: string): Promise<string> {
  return callIpc<string>('download_full_biz', { caseNo });
}

export async function listQueryHistory(limit?: number): Promise<QueryHistoryEntry[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<QueryHistoryEntry[]>('list_query_history', { limit });
}

export async function deleteQueryHistory(id: number): Promise<void> {
  return callIpc<void>('delete_query_history', { id });
}

// ==================== 3. OBS 与本地文件 IPC ====================

export async function downloadObsFile(
  request: ObsDownloadRequest
): Promise<ObsDownloadResponse> {
  return callIpc<ObsDownloadResponse>('download_obs_file', { request });
}

export async function uploadObsFile(
  request: ObsUploadRequest
): Promise<ObsUploadResponse> {
  return callIpc<ObsUploadResponse>('upload_obs_file', { request });
}

export async function saveLocalFile(path: string, bytesBase64: string): Promise<string> {
  return callIpc<string>('save_local_file', { path, bytesBase64 });
}

export async function backupFileLocally(
  fileName: string,
  bytesBase64: string,
  subDir?: string
): Promise<BackupFileResponse> {
  return callIpc<BackupFileResponse>('backup_file_locally', {
    fileName,
    bytesBase64,
    subDir,
  });
}

// ==================== 4. 补传、日志、监视器、批量修复 IPC ====================

export async function saveSignPicture(
  request: SignPicSaveRequest
): Promise<SignPicSaveResponse> {
  return callIpc<SignPicSaveResponse>('save_sign_picture', { request });
}

export async function listReuploadHistory(limit?: number): Promise<ReuploadHistoryEntry[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<ReuploadHistoryEntry[]>('list_reupload_history', { limit });
}

export async function listLogFiles(
  app: LogAppKind,
  dir = ''
): Promise<LogInstanceEntry[]> {
  return callIpc<LogInstanceEntry[]>('list_log_files', { app, dir });
}

export async function downloadLogFile(
  request: LogDownloadRequest
): Promise<LogDownloadResponse> {
  return callIpc<LogDownloadResponse>('download_log_file', { request });
}

export async function listApiLogs(limit?: number): Promise<ApiLogEntry[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<ApiLogEntry[]>('list_api_logs', { limit });
}

export async function clearApiLogs(): Promise<void> {
  return callIpc<void>('clear_api_logs');
}

export async function saveBatchRun(input: SaveBatchRunInput): Promise<BatchRunSummary> {
  return callIpc<BatchRunSummary>('save_batch_run', {
    envName: input.envName,
    totalOrders: input.totalOrders,
    repairedCount: input.repairedCount,
    uploadedCount: input.uploadedCount,
    items: input.items,
  });
}

export async function listBatchRuns(limit?: number): Promise<BatchRunSummary[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<BatchRunSummary[]>('list_batch_runs', { limit });
}

// ==================== 5. 对话框与本地文件保存助手 ====================

export interface FileFilter {
  name: string;
  extensions: string[];
}

export async function pickSaveFilePath(
  defaultPath: string,
  filters?: FileFilter[]
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const safeDefaultPath = sanitizeFileName(defaultPath, 'download');
  const selected = await saveDialog({
    defaultPath: safeDefaultPath,
    filters,
  });
  return typeof selected === 'string' && selected.length > 0 ? selected : null;
}

export async function pickOpenFilePath(
  filters?: FileFilter[],
  title?: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    multiple: false,
    title,
    filters,
  });
  return typeof selected === 'string' && selected.length > 0 ? selected : null;
}

/**
 * 弹出保存路径对话框并将 Base64 内容写入磁盘；在纯浏览器下自动降级为 Blob 下载。
 * 返回保存路径，若用户取消则返回 null。
 */
export async function saveBytesWithDialog(
  defaultFileName: string,
  bytesBase64: string,
  mimeType = 'application/octet-stream',
  filters?: FileFilter[]
): Promise<string | null> {
  const safeName = sanitizeFileName(defaultFileName, 'download');
  if (!isTauriRuntime()) {
    const bytes = base64ToUint8Array(bytesBase64);
    const blob = new Blob([bytes as BlobPart], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return safeName;
  }
  const target = await pickSaveFilePath(safeName, filters);
  if (!target) return null;
  return saveLocalFile(target, bytesBase64);
}
