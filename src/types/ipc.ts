export type ThemeId = 'crystal-aurora' | 'glacier-mint' | 'swiss-archival';

export type NavId = 'work' | 'tables' | 'logs' | 'editor' | 'batch' | 'reupload';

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
  forceRefresh?: boolean;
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
