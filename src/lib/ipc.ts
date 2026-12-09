import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  PDF_UPLOAD_FILE_LIMIT,
  PDF_UPLOAD_LIMIT_BYTES,
  type ApiLogEntry,
  type BatchRunItemRecord,
  type BatchRunSummary,
  type BootstrapPayload,
  type CertBatchRunItemRecord,
  type CertBatchRunSummary,
  type CertPhotoFolderScanResponse,
  type CertPhotoReadResponse,
  type ConnectionSettings,
  type DebugLogStatus,
  type DecryptInterResultResponse,
  type JsonRecord,
  type KeyStatus,
  type LogAppKind,
  type LogDownloadRequest,
  type LogDownloadResponse,
  type LogInstanceEntry,
  type ObsDownloadBytesResponse,
  type ObsDownloadRequest,
  type ObsDownloadResponse,
  type ObsUploadRequest,
  type ObsUploadResponse,
  type OptimizePdfRawMeta,
  type OptimizePdfRequest,
  type OptimizePdfResponse,
  type PdfOptimizeSummary,
  type QueryHistoryEntry,
  type ReuploadHistoryEntry,
  type SignPicSaveRequest,
  type SignPicSaveResponse,
  type TableQueryRequest,
  type WorkQueryRequest,
  type WorkQueryResponse,
} from '../types/ipc';
import { base64ToUint8Array, formatByteSize, uint8ArrayToBase64 } from './formatters';
import { readPdfPageCountFast } from './pdf/cache';
import { sanitizeFileName } from './platform';

export { PDF_UPLOAD_FILE_LIMIT, PDF_UPLOAD_LIMIT_BYTES };
export type { OptimizePdfRequest, OptimizePdfResponse, PdfOptimizeSummary };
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

export interface SaveCertBatchRunInput {
  envName?: string;
  folderPath: string;
  onlyAbnormal: boolean;
  totalOrders: number;
  repairedCount: number;
  uploadedCount: number;
  items: CertBatchRunItemRecord[];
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

async function callIpc<T>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
): Promise<T> {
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

function normalizeIpcBinaryBuffer(raw: ArrayBuffer | Uint8Array | number[]): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  return new Uint8Array(raw);
}

/**
 * 解码 Rust `encode_binary_ipc_frame` 返回的紧凑二进制帧：
 * `[u32 big-endian header_json_len][UTF-8 JSON header][raw payload bytes]`
 */
function decodeBinaryIpcFrame<T>(raw: ArrayBuffer | Uint8Array | number[]): {
  meta: T;
  payload: Uint8Array;
} {
  const bytes = normalizeIpcBinaryBuffer(raw);
  if (bytes.byteLength < 4) {
    throw new Error('二进制 IPC 响应帧损坏（长度不足 4 字节）');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, false);
  if (4 + headerLen > bytes.byteLength) {
    throw new Error('二进制 IPC 响应帧头长度越界');
  }
  const headerBytes = bytes.subarray(4, 4 + headerLen);
  const headerJson = new TextDecoder('utf-8').decode(headerBytes);
  const meta = JSON.parse(headerJson) as T;
  const payload = bytes.subarray(4 + headerLen);
  return { meta, payload };
}

export function createBrowserFallbackBootstrap(): BootstrapPayload {
  return {
    appVersion: '2.2.0-preview',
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
    certBatchRuns: [],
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

function normalizeValidPicSeqs(raw: unknown): string[] {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const out: string[] = [];
  for (const part of text.split(/[,;\s]+/)) {
    const clean = part.trim();
    if (!clean || clean === '0' || /^0+$/.test(clean)) continue;
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function inferOpMonthFromTime(raw: unknown): string {
  const text = String(raw ?? '').trim();
  const m = text.match(/^(\d{4})[-/]?(0[1-9]|1[0-2])/);
  return m ? `${m[1]}${m[2]}` : '';
}

export interface ExtraPicturesQueryResult {
  records: JsonRecord[];
  picSeqs: string[];
  casePictures: JsonRecord[];
}

/**
 * 查询工单「附加图片信息」：
 * 取 WO_INFO 的受理流水 sysAccept（兼容 work.picSeq）作为 WO_PIC_INFO 的 picSeq 查询，
 * 并排除 id 已在按 caseNo 查询的「图片信息」结果中的记录。
 */
export async function queryWorkExtraPictures(
  work: JsonRecord,
  preloadedCasePictures?: JsonRecord[]
): Promise<ExtraPicturesQueryResult> {
  const caseNo = String(work.caseNo ?? '').trim();
  const rawMonth =
    String(work.opMonth ?? '').trim() ||
    inferOpMonthFromTime(work.opTime) ||
    inferOpMonthFromTime(work.createTime);

  const picSeqSet = new Set<string>([
    ...normalizeValidPicSeqs(work.sysAccept),
    ...normalizeValidPicSeqs(work.picSeq),
  ]);

  let casePictures: JsonRecord[] | undefined = preloadedCasePictures;

  // 仅当工单自身未带 sysAccept / picSeq 时，才回退从按 caseNo 查询的图片记录里提取 picSeq
  if (picSeqSet.size === 0 && caseNo) {
    if (!casePictures) {
      casePictures = await queryWorkLinked('picture', caseNo, rawMonth || undefined);
    }
    for (const row of casePictures) {
      for (const seq of normalizeValidPicSeqs(row.picSeq)) {
        picSeqSet.add(seq);
      }
    }
  }

  const picSeqs = Array.from(picSeqSet);
  const effectiveMonth =
    rawMonth ||
    String(casePictures?.find((r) => String(r.opMonth ?? '').trim())?.opMonth ?? '').trim();

  if (picSeqs.length === 0 || !effectiveMonth) {
    return { records: [], picSeqs, casePictures: casePictures ?? [] };
  }

  // 1. 先按 { picSeq, opMonth } 查询 WO_PIC_INFO
  const seqRowLists = await Promise.all(
    picSeqs.map((seq) =>
      queryTable({
        table: 'wopicinfo',
        picSeq: seq,
        opMonth: effectiveMonth,
      })
    )
  );
  const allSeqRows = seqRowLists.flat();
  if (allSeqRows.length === 0) {
    return { records: [], picSeqs, casePictures: casePictures ?? [] };
  }

  // 2. 按 picSeq 查到记录后，复用或拉取按 caseNo 查询的「图片信息」并按 id 排除
  if (!casePictures) {
    casePictures = caseNo
      ? await queryWorkLinked('picture', caseNo, effectiveMonth)
      : [];
  }

  const caseIdSet = new Set<string>();
  const caseFallbackPathSet = new Set<string>();
  for (const rec of casePictures) {
    const idStr = rec.id !== undefined && rec.id !== null ? String(rec.id).trim() : '';
    if (idStr) {
      caseIdSet.add(idStr);
    }
    const pathStr = String(rec.picPath ?? '').trim();
    if (pathStr) {
      caseFallbackPathSet.add(pathStr);
    }
  }

  const seenOutKeys = new Set<string>();
  const records: JsonRecord[] = [];
  for (const row of allSeqRows) {
    const idStr = row.id !== undefined && row.id !== null ? String(row.id).trim() : '';
    const pathStr = String(row.picPath ?? '').trim();
    if (idStr) {
      if (caseIdSet.has(idStr) || seenOutKeys.has(`id:${idStr}`)) continue;
      seenOutKeys.add(`id:${idStr}`);
      records.push(row);
    } else {
      const fallbackKey = pathStr || JSON.stringify(row);
      if (
        (pathStr && caseFallbackPathSet.has(pathStr)) ||
        seenOutKeys.has(`path:${fallbackKey}`)
      ) {
        continue;
      }
      seenOutKeys.add(`path:${fallbackKey}`);
      records.push(row);
    }
  }

  return { records, picSeqs, casePictures };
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

/**
 * OBS 文件原始二进制直通下载（走 `tauri::ipc::Response` 二进制通道，彻底消除多 MB Base64 编解码）。
 */
export async function downloadObsFileBytes(
  request: ObsDownloadRequest
): Promise<ObsDownloadBytesResponse> {
  const rawBuf = await callIpc<ArrayBuffer>('download_obs_file_raw', { request });
  const { meta, payload } = decodeBinaryIpcFrame<{
    size: number;
    detectedType: string;
    contentType: string;
  }>(rawBuf);
  return {
    bytes: payload,
    size: meta.size,
    detectedType: meta.detectedType,
    contentType: meta.contentType,
  };
}

export async function downloadObsFile(
  request: ObsDownloadRequest
): Promise<ObsDownloadResponse> {
  const res = await downloadObsFileBytes(request);
  let cachedB64: string | undefined;
  const out: ObsDownloadResponse = {
    bytesBase64: '',
    size: res.size,
    detectedType: res.detectedType,
    contentType: res.contentType,
  };
  Object.defineProperty(out, 'bytesBase64', {
    enumerable: true,
    configurable: true,
    get() {
      if (cachedB64 === undefined) {
        cachedB64 = uint8ArrayToBase64(res.bytes);
      }
      return cachedB64;
    },
  });
  return out;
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

export async function optimizePdf(
  request: OptimizePdfRequest
): Promise<OptimizePdfResponse> {
  if (!isTauriRuntime()) {
    const rawBytes = base64ToUint8Array(request.bytesBase64);
    const size = rawBytes.length;
    const limit = request.limitBytes ?? PDF_UPLOAD_FILE_LIMIT;
    return {
      bytesBase64: request.bytesBase64,
      level: 0,
      label: '浏览器预览模式未压缩',
      beforeSize: size,
      afterSize: size,
      fontsSubset: 0,
      objectsMerged: 0,
      lossy: false,
      fits: size <= limit,
      optimized: false,
    };
  }
  return callIpc<OptimizePdfResponse>('optimize_pdf', { request });
}

export interface OptimizePdfSafelyOptions {
  /** 已知的压缩前页数；传入可避免重复解析原件页数 */
  expectedPageCount?: number;
  /** 已知的原件 Base64；传入可避免重复编码 */
  rawBase64?: string;
  limitBytes?: number;
  startLevel?: number;
}

export interface OptimizePdfSafelyResult {
  bytes: Uint8Array;
  bytesBase64: string;
  summary: PdfOptimizeSummary;
}

function createLazyBase64Result(
  bytes: Uint8Array,
  summary: PdfOptimizeSummary,
  knownBase64?: string,
): OptimizePdfSafelyResult {
  let cachedBase64 = knownBase64;
  const result: OptimizePdfSafelyResult = {
    bytes,
    bytesBase64: '',
    summary,
  };
  Object.defineProperty(result, 'bytesBase64', {
    enumerable: true,
    configurable: true,
    get() {
      if (cachedBase64 === undefined) {
        cachedBase64 = uint8ArrayToBase64(bytes);
      }
      return cachedBase64;
    },
  });
  return result;
}

/**
 * 调用 Rust 内置 PDF 5 级压缩引擎（走二进制 `optimize_pdf_raw` 通道）：
 * - 零 Base64 请求/响应编解码，当未压缩（`optimized === false`）时后端回传 0 字节负载，前端直接复用原 `rawBytes`；
 * - 直接复用 Rust 页树解析出的 `pageCount`（仅在缺失时用不入主 `pdfDocumentCache` 且 0 次 `getPage` 的 `readPdfPageCountFast` 兜底），
 *   彻底杜绝 `loadPdfMeta` 串行 `getPage` 抢占单线程 `pdf.js` Worker 与挤爆 10 槽位文档缓存；
 * - `bytesBase64` 采用按需惰性派生，仅在调用方真正访问 `.bytesBase64` 时编码一次。
 */
export async function optimizePdfBytesSafely(
  rawBytes: Uint8Array,
  options?: OptimizePdfSafelyOptions
): Promise<OptimizePdfSafelyResult> {
  const limitBytes = options?.limitBytes ?? PDF_UPLOAD_FILE_LIMIT;
  const startLevel = options?.startLevel ?? 0;

  const buildFallback = (
    label: string,
    verifiedFallback = false
  ): OptimizePdfSafelyResult =>
    createLazyBase64Result(
      rawBytes,
      {
        level: 0,
        label,
        beforeSize: rawBytes.length,
        afterSize: rawBytes.length,
        fontsSubset: 0,
        objectsMerged: 0,
        lossy: false,
        fits: rawBytes.length <= limitBytes,
        optimized: false,
        verifiedFallback,
      },
      options?.rawBase64,
    );

  if (!isTauriRuntime()) {
    return buildFallback('浏览器预览模式未压缩');
  }

  let beforePageCount: number | null =
    options?.expectedPageCount && options.expectedPageCount > 0
      ? options.expectedPageCount
      : null;

  if (beforePageCount === null) {
    try {
      beforePageCount = await readPdfPageCountFast(rawBytes);
    } catch {
      beforePageCount = null;
    }
  }

  let meta: OptimizePdfRawMeta;
  let optimizedPayload: Uint8Array;
  try {
    const reqFrame = new Uint8Array(8 + rawBytes.byteLength);
    const reqView = new DataView(reqFrame.buffer, reqFrame.byteOffset, reqFrame.byteLength);
    reqView.setUint32(0, Math.max(0, Math.floor(limitBytes)) >>> 0, false);
    reqFrame[4] = Math.max(0, Math.min(255, Math.floor(startLevel)));
    reqFrame.set(rawBytes, 8);

    const rawResp = await callIpc<ArrayBuffer>('optimize_pdf_raw', reqFrame);
    const decoded = decodeBinaryIpcFrame<OptimizePdfRawMeta>(rawResp);
    meta = decoded.meta;
    optimizedPayload = decoded.payload;
  } catch {
    // 二进制通道异常时优雅回退 JSON 压缩通道（传 omitUnoptimizedBytes=true 避免未压缩原样回传），遵守 AGENTS.md §5.1 强制 5 级压缩红线
    try {
      const reqB64 = options?.rawBase64 ?? uint8ArrayToBase64(rawBytes);
      const jsonResp = await optimizePdf({
        bytesBase64: reqB64,
        limitBytes,
        startLevel,
        omitUnoptimizedBytes: true,
      });
      meta = {
        level: jsonResp.level,
        label: jsonResp.label,
        beforeSize: jsonResp.beforeSize,
        afterSize: jsonResp.afterSize,
        fontsSubset: jsonResp.fontsSubset,
        objectsMerged: jsonResp.objectsMerged,
        lossy: jsonResp.lossy,
        fits: jsonResp.fits,
        optimized: jsonResp.optimized,
        pageCount: 0,
      };
      optimizedPayload =
        jsonResp.optimized && jsonResp.bytesBase64
          ? base64ToUint8Array(jsonResp.bytesBase64)
          : new Uint8Array(0);
    } catch {
      return buildFallback('内置压缩调用异常，已保留原件', true);
    }
  }

  if (!meta.optimized || optimizedPayload.byteLength === 0) {
    return createLazyBase64Result(
      rawBytes,
      {
        level: meta.level,
        label: meta.label || '无需压缩，已保留原件',
        beforeSize: meta.beforeSize || rawBytes.length,
        afterSize: rawBytes.length,
        fontsSubset: meta.fontsSubset,
        objectsMerged: meta.objectsMerged,
        lossy: meta.lossy,
        fits: rawBytes.length <= limitBytes,
        optimized: false,
      },
      options?.rawBase64,
    );
  }

  try {
    const afterPageCount =
      meta.pageCount > 0 ? meta.pageCount : await readPdfPageCountFast(optimizedPayload);
    const pageCountValid =
      afterPageCount > 0 && (beforePageCount === null || afterPageCount === beforePageCount);
    if (!pageCountValid) {
      return buildFallback('压缩校验未通过，已保留原件', true);
    }
    // 拷贝为独立 ArrayBuffer 的紧凑 Uint8Array，让含 JSON 头的临时 IPC ArrayBuffer 可被 GC 立即回收
    const cleanOptimizedBytes = new Uint8Array(optimizedPayload.byteLength);
    cleanOptimizedBytes.set(optimizedPayload);

    return createLazyBase64Result(cleanOptimizedBytes, {
      level: meta.level,
      label: meta.label,
      beforeSize: meta.beforeSize || rawBytes.length,
      afterSize: cleanOptimizedBytes.length,
      fontsSubset: meta.fontsSubset,
      objectsMerged: meta.objectsMerged,
      lossy: meta.lossy,
      fits: cleanOptimizedBytes.length <= limitBytes,
      optimized: true,
    });
  } catch {
    return buildFallback('压缩校验未通过，已保留原件', true);
  }
}

/**
 * 格式化 PDF 压缩结果简述，供 Toast 与紧凑标签复用。
 */
export function formatPdfOptimizeBrief(summary: PdfOptimizeSummary): string {
  if (summary.optimized && summary.afterSize < summary.beforeSize) {
    return `${formatByteSize(summary.beforeSize)} → ${formatByteSize(summary.afterSize)} · ${summary.label}`;
  }
  return `${formatByteSize(summary.afterSize)} · ${summary.label}`;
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

export async function listApiLogSummaries(limit?: number): Promise<ApiLogEntry[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<ApiLogEntry[]>('list_api_log_summaries', { limit });
}

export async function getApiLogDetail(id: number): Promise<ApiLogEntry | null> {
  if (!isTauriRuntime()) return null;
  return callIpc<ApiLogEntry | null>('get_api_log_detail', { id });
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

export async function scanCertPhotoFolder(
  dirPath: string
): Promise<CertPhotoFolderScanResponse> {
  return callIpc<CertPhotoFolderScanResponse>('scan_cert_photo_folder', { dirPath });
}

export async function readCertPhotoFileBytes(
  dirPath: string,
  fileName: string
): Promise<Uint8Array> {
  const rawBuf = await callIpc<ArrayBuffer>('read_cert_photo_file_raw', { dirPath, fileName });
  const view = normalizeIpcBinaryBuffer(rawBuf);
  if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) {
    return view;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

export async function readCertPhotoFile(
  dirPath: string,
  fileName: string
): Promise<CertPhotoReadResponse> {
  const bytes = await readCertPhotoFileBytes(dirPath, fileName);
  return {
    size: bytes.byteLength,
    bytesBase64: uint8ArrayToBase64(bytes),
  };
}

export async function saveCertBatchRun(
  input: SaveCertBatchRunInput
): Promise<CertBatchRunSummary> {
  return callIpc<CertBatchRunSummary>('save_cert_batch_run', {
    envName: input.envName,
    folderPath: input.folderPath,
    onlyAbnormal: input.onlyAbnormal,
    totalOrders: input.totalOrders,
    repairedCount: input.repairedCount,
    uploadedCount: input.uploadedCount,
    items: input.items,
  });
}

export async function listCertBatchRuns(limit?: number): Promise<CertBatchRunSummary[]> {
  if (!isTauriRuntime()) return [];
  return callIpc<CertBatchRunSummary[]>('list_cert_batch_runs', { limit });
}

// ==================== 4.5 调试与性能日志 IPC ====================

const BROWSER_FALLBACK_DEBUG_LOG_STATUS: DebugLogStatus = {
  logPath: '~/.config/npl-maintenance/debug-logs/perf-debug.jsonl (浏览器预览模式)',
  logDir: '~/.config/npl-maintenance/debug-logs',
  exists: false,
  sizeBytes: 0,
  lineCount: 0,
  updatedAt: null,
};

export async function appendDebugLogs(entries: string[]): Promise<DebugLogStatus> {
  if (!isTauriRuntime()) {
    return BROWSER_FALLBACK_DEBUG_LOG_STATUS;
  }
  return callIpc<DebugLogStatus>('append_debug_logs', { entries });
}

export async function getDebugLogStatus(): Promise<DebugLogStatus> {
  if (!isTauriRuntime()) {
    return BROWSER_FALLBACK_DEBUG_LOG_STATUS;
  }
  return callIpc<DebugLogStatus>('get_debug_log_status');
}

export async function clearDebugLogs(): Promise<DebugLogStatus> {
  if (!isTauriRuntime()) {
    return BROWSER_FALLBACK_DEBUG_LOG_STATUS;
  }
  return callIpc<DebugLogStatus>('clear_debug_logs');
}

export async function readDebugLogs(tailLines?: number): Promise<string> {
  if (!isTauriRuntime()) {
    return '';
  }
  return callIpc<string>('read_debug_logs', { tailLines });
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

export async function pickDirectoryPath(title?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title,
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
