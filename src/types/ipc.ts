export type ThemeId = 'crystal-aurora' | 'glacier-mint' | 'swiss-archival';

export type NavId = 'work' | 'tables' | 'logs' | 'editor' | 'batch' | 'reupload' | 'certBatch';

export type WorkCategory = 'work' | 'message' | 'sign' | 'picture';

export type TableKind =
  | 'woinfo'
  | 'wobizinfo'
  | 'wosigninfo'
  | 'wopicinfo'
  | 'interResult';

export type LogAppKind = 'server' | 'web';

export type JsonRecord = Record<string, unknown>;

export interface EnvironmentConfig {
  id?: number;
  name: string;
  baseUrl: string;
  webBaseUrl: string;
}

export interface ConnectionSettings {
  environments: EnvironmentConfig[];
  active: number;
  bucket: string;
  loginNo: string;
  channel: string;
  theme: ThemeId;
  githubProxy: string;
}

export interface KeyStatus {
  loaded: boolean;
  alias: string;
  updatedAt?: string;
}

export interface MigrationReport {
  dbPath: string;
  migratedConnection: boolean;
  migratedKey: boolean;
  migratedHistoryCount: number;
  migratedProxy: boolean;
}

export interface BootstrapPayload {
  appVersion: string;
  settings: ConnectionSettings;
  keyStatus: KeyStatus;
  migration: MigrationReport;
  queryHistory: QueryHistoryEntry[];
  apiLogs: ApiLogEntry[];
  reuploadHistory: ReuploadHistoryEntry[];
  batchRuns: BatchRunSummary[];
  certBatchRuns: CertBatchRunSummary[];
}

export interface QueryHistoryEntry {
  id: number;
  field: 'caseNo' | 'phoneNo' | 'sysAccept';
  value: string;
  startMonth: string;
  endMonth: string;
  rangeMode: boolean;
  createdAt: string;
}

export interface WorkQueryRequest {
  field: 'caseNo' | 'phoneNo' | 'sysAccept';
  value: string;
  startMonth: string;
  endMonth: string;
  rangeMode: boolean;
  /** 是否写入手工查询历史（默认 true；批量修复与编辑器后台查询传 false 隔离） */
  recordHistory?: boolean;
}

export interface WorkQueryResponse {
  works: JsonRecord[];
  failures: string[];
  totalMonths: number;
}

export interface TableQueryRequest {
  table: TableKind;
  caseNo?: string;
  sysAccept?: string;
  picSeq?: string;
  opMonth?: string;
  interUrl?: string;
  retCode?: string;
}

export interface DecryptInterResultResponse {
  rows: JsonRecord[];
  failures: number;
}

export interface ObsDownloadRequest {
  bucketName: string;
  objectName: string;
  ext8?: string;
  expectedKind?: 'pdf' | 'image' | 'text';
}

export interface ObsDownloadResponse {
  bytesBase64: string;
  size: number;
  detectedType: string;
  contentType: string;
}

export interface ObsDownloadBytesResponse {
  bytes: Uint8Array;
  size: number;
  detectedType: string;
  contentType: string;
}

export interface ObsUploadRequest {
  bucketName: string;
  objectName: string;
  ext8?: string;
  fileName: string;
  bytesBase64: string;
}

export interface ObsUploadResponse {
  status: number;
  body: string;
  durationMs: number;
  success: boolean;
}

export const PDF_UPLOAD_LIMIT_BYTES = 2 * 1024 * 1024;
export const PDF_UPLOAD_FILE_LIMIT = PDF_UPLOAD_LIMIT_BYTES - 8 * 1024; // 2088960

export interface OptimizePdfRequest {
  bytesBase64: string;
  limitBytes?: number;
  startLevel?: number;
  omitUnoptimizedBytes?: boolean;
}

export interface OptimizePdfRawMeta {
  level: number;
  label: string;
  beforeSize: number;
  afterSize: number;
  fontsSubset: number;
  objectsMerged: number;
  lossy: boolean;
  fits: boolean;
  optimized: boolean;
  pageCount: number;
}

export interface OptimizePdfResponse {
  bytesBase64: string;
  level: number;
  label: string;
  beforeSize: number;
  afterSize: number;
  fontsSubset: number;
  objectsMerged: number;
  lossy: boolean;
  fits: boolean;
  optimized: boolean;
}

export interface PdfOptimizeSummary {
  level: number;
  label: string;
  beforeSize: number;
  afterSize: number;
  fontsSubset: number;
  objectsMerged: number;
  lossy: boolean;
  fits: boolean;
  optimized: boolean;
  /** 前端页数/解析核验失败后是否触发了安全回退 */
  verifiedFallback?: boolean;
}

export interface SignPicSaveRequest {
  crmId: string;
  picSeq: string;
  region: string;
  picContent: string;
  custType: string;
  signType: string;
  sourceLabel: string;
  imageSize: number;
}

export interface SignPicSaveResponse {
  statusCode: number;
  rawBody: string;
  location: string;
  success: boolean;
  message: string;
  detail: string;
  durationMs: number;
  picMD5: string;
  requestUrl: string;
  record: ReuploadHistoryEntry;
}

export interface ReuploadHistoryEntry {
  id: number;
  createdAt: string;
  envName: string;
  requestUrl: string;
  crmId: string;
  picSeq: string;
  region: string;
  custType: string;
  signType: string;
  picMD5: string;
  sourceLabel: string;
  imageSize: number;
  statusCode: number;
  success: boolean;
  message: string;
  responseDetail: string;
  durationMs: number;
}

export interface ApiLogEntry {
  id: number;
  createdAt: string;
  envName: string;
  label: string;
  method: string;
  url: string;
  contentType: string;
  requestBody: string;
  status: number | null;
  state: string;
  durationMs: number;
  responseBody: string;
  /** 列表摘要查询省略了最大 64KB 的 requestBody / responseBody，点击详情或复制时按 id 懒加载 */
  bodyOmitted?: boolean;
}

export interface LogFileEntry {
  path: string;
  name: string;
  entryType: string;
  isDir: boolean;
  size: number;
  lastModified: string;
  fileKey: string;
}

export interface LogInstanceEntry {
  instance: string;
  host: string;
  pod: string;
  status: string;
  message: string;
  title: string;
  centerFlag: string;
  ok: boolean;
  uniqueKey: string;
  displayTitle: string;
  entries: LogFileEntry[];
}

export interface LogDownloadRequest {
  app: LogAppKind;
  centerFlag: string;
  instance: string;
  path: string;
  fileKey: string;
  savePath?: string;
}

export interface LogDownloadResponse {
  fileName: string;
  savedPath: string;
  size: number;
}

export interface BatchRunItemRecord {
  orderNo: string;
  status: string;
  oldCaseNo: string;
  newCaseNo: string;
  summary: string;
}

export interface BatchRunSummary {
  id: number;
  createdAt: string;
  envName: string;
  totalOrders: number;
  repairedCount: number;
  uploadedCount: number;
  items: BatchRunItemRecord[];
}

export interface DebugLogStatus {
  logPath: string;
  logDir: string;
  exists: boolean;
  sizeBytes: number;
  lineCount: number;
  updatedAt?: string | null;
}

export interface CertPhotoFileEntry {
  orderNo: string;
  fileName: string;
  sizeBytes: number;
}

export interface CertPhotoFolderScanResponse {
  dirPath: string;
  files: CertPhotoFileEntry[];
  ignoredCount: number;
}

export interface CertPhotoReadResponse {
  bytesBase64: string;
  size: number;
}

export interface CertBatchRunItemRecord {
  orderNo: string;
  status: string;
  caseNo: string;
  pdfObject: string;
  picSeq: string;
  picObject: string;
  auditStatus: string;
  summary: string;
}

export interface CertBatchRunSummary {
  id: number;
  createdAt: string;
  envName: string;
  folderPath: string;
  onlyAbnormal: boolean;
  totalOrders: number;
  repairedCount: number;
  uploadedCount: number;
  items: CertBatchRunItemRecord[];
}
