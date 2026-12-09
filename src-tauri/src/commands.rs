use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use chrono::{DateTime, Local};
use serde_json::Value;
use tauri::State;

use crate::api::{self, BackupFileResponse};
use crate::db::{reject_symlink, set_permissions, Database};
use crate::jks::import_key_bytes;
use crate::models::{
    ApiLogEntry, BatchRunItemRecord, BatchRunSummary, BootstrapPayload, CertBatchRunItemRecord,
    CertBatchRunSummary, CertPhotoFileEntry, CertPhotoFolderScanResponse, CertPhotoReadResponse,
    ConnectionSettings, DebugLogStatus, DecryptInterResultResponse, KeyStatus, LogDownloadRequest,
    LogDownloadResponse, LogInstanceEntry, ObsDownloadRequest, ObsDownloadResponse,
    ObsUploadRequest, ObsUploadResponse, OptimizePdfRawMeta, OptimizePdfRequest,
    OptimizePdfResponse, QueryHistoryEntry, ReuploadHistoryEntry, SignPicSaveRequest,
    SignPicSaveResponse, TableQueryRequest, WorkQueryRequest, WorkQueryResponse,
};
use crate::pdf_opt;
use crate::sm4::decrypt_inter_result_rows;

/// Tauri 全局托管状态：共享 SQLite 数据库连接、配置好内网 TLS/重定向策略的 HTTP 客户端以及不可变的应用数据目录。
pub struct AppState {
    pub db: Arc<Mutex<Database>>,
    pub client: reqwest::Client,
    pub app_data_dir: PathBuf,
}

impl AppState {
    pub fn new(db: Database) -> Result<Self, String> {
        let client = api::build_http_client()?;
        let app_data_dir = db
            .db_path()
            .parent()
            .map(Path::to_path_buf)
            .or_else(|| dirs::home_dir().map(|h| h.join(".config").join("npl-maintenance")))
            .ok_or_else(|| "无法定位应用数据目录".to_string())?;
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            client,
            app_data_dir,
        })
    }
}

/// 编码紧凑二进制 IPC 帧：`[u32 大端 JSON 头长度][UTF-8 JSON 头字节][原始二进制负载]`。
pub(crate) fn encode_binary_ipc_frame<T: serde::Serialize>(
    meta: &T,
    payload: &[u8],
) -> Result<Vec<u8>, String> {
    let header_bytes =
        serde_json::to_vec(meta).map_err(|e| format!("序列化二进制响应头失败：{e}"))?;
    let header_len = u32::try_from(header_bytes.len())
        .map_err(|_| "二进制响应元数据头超过长度上限".to_string())?;
    let mut out = Vec::with_capacity(4 + header_bytes.len() + payload.len());
    out.extend_from_slice(&header_len.to_be_bytes());
    out.extend_from_slice(&header_bytes);
    out.extend_from_slice(payload);
    Ok(out)
}

fn lock_db(db: &Arc<Mutex<Database>>) -> Result<std::sync::MutexGuard<'_, Database>, String> {
    db.lock()
        .map_err(|_| "数据库锁已损坏，请重启应用".to_string())
}

async fn run_blocking<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|e| format!("后台任务执行异常：{e}"))?
}

fn check_http_url_optional(value: &str, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    crate::models::check_http_url(trimmed, label)
}

fn validate_settings_for_save(settings: &ConnectionSettings) -> Result<(), String> {
    if settings.environments.is_empty() {
        return Ok(());
    }
    let mut seen_names: HashSet<&str> = HashSet::with_capacity(settings.environments.len());
    for env in &settings.environments {
        let trimmed_name = env.name.trim();
        if trimmed_name.is_empty() {
            return Err("环境名称不能为空".to_string());
        }
        if !seen_names.insert(trimmed_name) {
            return Err(format!("环境名称重复：{}", env.name));
        }
        check_http_url_optional(&env.base_url, &format!("{} 服务地址", env.name))?;
        check_http_url_optional(&env.web_base_url, &format!("{} web 地址", env.name))?;
    }
    Ok(())
}

// ==================== 1. 系统与配置 Commands ====================

#[tauri::command]
pub async fn bootstrap_app(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        Ok(BootstrapPayload {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            settings: guard.get_settings()?,
            key_status: guard.get_key_status()?,
            migration: guard.migration_report(),
            query_history: guard.list_query_history(50)?,
            api_logs: guard.list_api_log_summaries(120)?,
            reupload_history: guard.list_reupload_history(100)?,
            batch_runs: guard.list_batch_runs(50)?,
            cert_batch_runs: guard.list_cert_batch_runs(50)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, AppState>,
    settings: ConnectionSettings,
) -> Result<ConnectionSettings, String> {
    validate_settings_for_save(&settings)?;
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        let saved = guard.save_settings(&settings)?;
        api::invalidate_auth_cache();
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn select_environment(
    state: State<'_, AppState>,
    index: usize,
) -> Result<ConnectionSettings, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        let saved = guard.select_environment(index)?;
        api::invalidate_auth_cache();
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn import_signing_key(
    state: State<'_, AppState>,
    bytes_base64: String,
    password: String,
    key_password: String,
    alias: String,
) -> Result<KeyStatus, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let bytes = api::decode_base64_payload(&bytes_base64)?;
        if bytes.is_empty() {
            return Err("密钥文件为空".to_string());
        }
        let material = import_key_bytes(&bytes, &password, &key_password, &alias)?;
        let guard = lock_db(&db)?;
        let status = guard.save_signing_key(&material)?;
        api::invalidate_auth_cache();
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn remove_signing_key(state: State<'_, AppState>) -> Result<KeyStatus, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        let status = guard.delete_signing_key()?;
        api::invalidate_auth_cache();
        Ok(status)
    })
    .await
}

// ==================== 2. 工单与五表查询 Commands ====================

#[tauri::command]
pub async fn query_works(
    state: State<'_, AppState>,
    request: WorkQueryRequest,
) -> Result<WorkQueryResponse, String> {
    api::query_works(&state.db, &state.client, &request).await
}

#[tauri::command]
pub async fn query_work_linked(
    state: State<'_, AppState>,
    category: String,
    case_no: String,
    op_month: Option<String>,
) -> Result<Vec<Value>, String> {
    api::query_work_linked(
        &state.db,
        &state.client,
        &category,
        &case_no,
        op_month.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn query_table(
    state: State<'_, AppState>,
    request: TableQueryRequest,
) -> Result<Vec<Value>, String> {
    api::query_table(&state.db, &state.client, &request).await
}

#[tauri::command]
pub async fn decrypt_inter_result(
    rows: Vec<Value>,
    key: String,
) -> Result<DecryptInterResultResponse, String> {
    run_blocking(move || {
        let (decrypted_rows, failures) = decrypt_inter_result_rows(rows, &key)?;
        Ok(DecryptInterResultResponse {
            rows: decrypted_rows,
            failures,
        })
    })
    .await
}

#[tauri::command]
pub async fn download_full_biz(
    state: State<'_, AppState>,
    case_no: String,
) -> Result<String, String> {
    api::download_full_biz(&state.db, &state.client, &case_no).await
}

#[tauri::command]
pub async fn list_query_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<QueryHistoryEntry>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_query_history(limit.unwrap_or(50))
    })
    .await
}

#[tauri::command]
pub async fn delete_query_history(
    state: State<'_, AppState>,
    id: Option<i64>,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.delete_query_history(id)
    })
    .await
}

// ==================== 3. OBS 与本地文件 Commands ====================

#[tauri::command]
pub async fn download_obs_file(
    state: State<'_, AppState>,
    request: ObsDownloadRequest,
) -> Result<ObsDownloadResponse, String> {
    api::download_obs_file(&state.db, &state.client, &request).await
}

/// OBS 文件二进制直通下载（`tauri::ipc::Response` 二进制通道，彻底消除多 MB 文件 JSON Base64 编解码）。
#[tauri::command]
pub async fn download_obs_file_raw(
    state: State<'_, AppState>,
    request: ObsDownloadRequest,
) -> Result<tauri::ipc::Response, String> {
    let (raw_bytes, meta) = api::download_obs_file_bytes(&state.db, &state.client, &request).await?;
    let frame = encode_binary_ipc_frame(&meta, &raw_bytes)?;
    Ok(tauri::ipc::Response::new(frame))
}

#[tauri::command]
pub async fn upload_obs_file(
    state: State<'_, AppState>,
    request: ObsUploadRequest,
) -> Result<ObsUploadResponse, String> {
    api::upload_obs_file(&state.db, &state.client, &request).await
}

#[tauri::command]
pub async fn save_local_file(path: String, bytes_base64: String) -> Result<String, String> {
    run_blocking(move || api::save_local_file(&path, &bytes_base64)).await
}

#[tauri::command]
pub async fn backup_file_locally(
    file_name: String,
    bytes_base64: String,
    sub_dir: Option<String>,
) -> Result<BackupFileResponse, String> {
    run_blocking(move || api::backup_file_locally(&file_name, &bytes_base64, sub_dir.as_deref()))
        .await
}

// ==================== 4. 补传、双中心日志、监视器与批量修复 Commands ====================

#[tauri::command]
pub async fn save_sign_picture(
    state: State<'_, AppState>,
    request: SignPicSaveRequest,
) -> Result<SignPicSaveResponse, String> {
    api::save_sign_picture(&state.db, &state.client, &request).await
}

#[tauri::command]
pub async fn list_reupload_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ReuploadHistoryEntry>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_reupload_history(limit.unwrap_or(100))
    })
    .await
}

#[tauri::command]
pub async fn list_log_files(
    state: State<'_, AppState>,
    app: String,
    dir: String,
) -> Result<Vec<LogInstanceEntry>, String> {
    api::list_log_files(&state.db, &state.client, &app, &dir).await
}

#[tauri::command]
pub async fn download_log_file(
    state: State<'_, AppState>,
    request: LogDownloadRequest,
) -> Result<LogDownloadResponse, String> {
    api::download_log_file(&state.db, &state.client, &request).await
}

#[tauri::command]
pub async fn list_api_logs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ApiLogEntry>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_api_logs(limit.unwrap_or(200))
    })
    .await
}

#[tauri::command]
pub async fn list_api_log_summaries(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ApiLogEntry>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_api_log_summaries(limit.unwrap_or(120))
    })
    .await
}

#[tauri::command]
pub async fn get_api_log_detail(
    state: State<'_, AppState>,
    id: i64,
) -> Result<Option<ApiLogEntry>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.get_api_log_detail(id)
    })
    .await
}

#[tauri::command]
pub async fn clear_api_logs(state: State<'_, AppState>) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.clear_api_logs()
    })
    .await
}

fn resolve_env_name(db: &Database, env_name: Option<&str>) -> String {
    match env_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => name.to_string(),
        None => db
            .get_settings()
            .map(|s| s.current_env_name().to_string())
            .unwrap_or_else(|_| "未配置环境".to_string()),
    }
}

#[tauri::command]
pub async fn save_batch_run(
    state: State<'_, AppState>,
    env_name: Option<String>,
    total_orders: i64,
    repaired_count: i64,
    uploaded_count: i64,
    items: Vec<BatchRunItemRecord>,
) -> Result<BatchRunSummary, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        let resolved_env = resolve_env_name(&guard, env_name.as_deref());
        guard.save_batch_run(
            &resolved_env,
            total_orders,
            repaired_count,
            uploaded_count,
            &items,
        )
    })
    .await
}

#[tauri::command]
pub async fn list_batch_runs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<BatchRunSummary>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_batch_runs(limit.unwrap_or(50))
    })
    .await
}

const MAX_CERT_PHOTO_BYTES: u64 = 20 * 1024 * 1024;

fn is_valid_order_stem(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= 64
        && stem.bytes().any(|b| b.is_ascii_digit())
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn validate_single_jpg_filename(file_name: &str) -> Result<&str, String> {
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
        || trimmed == "."
        || trimmed == ".."
    {
        return Err("非法的证件照文件名".to_string());
    }
    let path = Path::new(trimmed);
    if path.components().count() != 1 {
        return Err("证件照文件名不允许包含子路径".to_string());
    }
    let is_jpg = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("jpg"))
        .unwrap_or(false);
    if !is_jpg {
        return Err("仅支持 .jpg 格式的证件照文件".to_string());
    }
    Ok(trimmed)
}

pub(crate) fn scan_cert_photo_folder_in(dir_path: &str) -> Result<CertPhotoFolderScanResponse, String> {
    let trimmed = dir_path.trim();
    if trimmed.is_empty() {
        return Err("请选择证件照文件夹路径".to_string());
    }
    let dir = Path::new(trimmed);
    let dir_meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("无法访问所选证件照文件夹：{e}"))?;
    if dir_meta.file_type().is_symlink() {
        return Err("证件照文件夹不能是符号链接".to_string());
    }
    if !dir_meta.is_dir() {
        return Err("所选路径不是有效的文件夹".to_string());
    }

    let read_dir = fs::read_dir(dir).map_err(|e| format!("读取证件照文件夹失败：{e}"))?;
    let mut by_order: std::collections::BTreeMap<String, CertPhotoFileEntry> =
        std::collections::BTreeMap::new();
    let mut ignored_count = 0usize;

    for entry_res in read_dir {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => {
                ignored_count += 1;
                continue;
            }
        };
        let raw_name = entry.file_name();
        let Some(name_str) = raw_name.to_str() else {
            ignored_count += 1;
            continue;
        };
        // 忽略隐藏文件及 macOS AppleDouble 元数据文件（如 .DS_Store / ._xxx.jpg）
        if name_str.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            ignored_count += 1;
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            ignored_count += 1;
            continue;
        }

        let entry_path = Path::new(name_str);
        let is_jpg = entry_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("jpg"))
            .unwrap_or(false);
        if !is_jpg {
            ignored_count += 1;
            continue;
        }

        let stem = entry_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .unwrap_or("");
        if !is_valid_order_stem(stem) {
            ignored_count += 1;
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            ignored_count += 1;
            continue;
        };
        let size_bytes = meta.len();
        if size_bytes == 0 || size_bytes > MAX_CERT_PHOTO_BYTES {
            ignored_count += 1;
            continue;
        }

        let candidate = CertPhotoFileEntry {
            order_no: stem.to_string(),
            file_name: name_str.to_string(),
            size_bytes,
        };
        match by_order.get(stem) {
            Some(existing) if existing.file_name.ends_with(".jpg") => {}
            _ => {
                by_order.insert(stem.to_string(), candidate);
            }
        }
    }

    Ok(CertPhotoFolderScanResponse {
        dir_path: trimmed.to_string(),
        files: by_order.into_values().collect(),
        ignored_count,
    })
}

pub(crate) fn read_cert_photo_bytes_in(dir_path: &str, file_name: &str) -> Result<Vec<u8>, String> {
    let trimmed_dir = dir_path.trim();
    if trimmed_dir.is_empty() {
        return Err("证件照文件夹路径不能为空".to_string());
    }
    let clean_name = validate_single_jpg_filename(file_name)?;
    let dir = Path::new(trimmed_dir);
    let dir_meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("无法访问证件照文件夹：{e}"))?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("证件照文件夹路径无效".to_string());
    }

    let target = dir.join(clean_name);
    let file_meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("读取本地证件照失败（{clean_name}）：{e}"))?;
    if file_meta.file_type().is_symlink() || !file_meta.is_file() {
        return Err(format!("本地证件照不是常规文件：{clean_name}"));
    }
    let len = file_meta.len();
    if len == 0 {
        return Err(format!("本地证件照文件为空：{clean_name}"));
    }
    if len > MAX_CERT_PHOTO_BYTES {
        return Err(format!("本地证件照超过 20 MiB 上限：{clean_name}"));
    }

    let bytes = fs::read(&target)
        .map_err(|e| format!("读取本地证件照内容失败（{clean_name}）：{e}"))?;
    if bytes.len() < 4 || !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Err(format!("文件 {clean_name} 不是有效的 JPG 图像（魔数校验未通过）"));
    }
    Ok(bytes)
}

pub(crate) fn read_cert_photo_file_in(
    dir_path: &str,
    file_name: &str,
) -> Result<CertPhotoReadResponse, String> {
    let bytes = read_cert_photo_bytes_in(dir_path, file_name)?;
    Ok(CertPhotoReadResponse {
        size: bytes.len(),
        bytes_base64: STANDARD.encode(&bytes),
    })
}

#[tauri::command]
pub async fn scan_cert_photo_folder(
    dir_path: String,
) -> Result<CertPhotoFolderScanResponse, String> {
    run_blocking(move || scan_cert_photo_folder_in(&dir_path)).await
}

#[tauri::command]
pub async fn read_cert_photo_file(
    dir_path: String,
    file_name: String,
) -> Result<CertPhotoReadResponse, String> {
    run_blocking(move || read_cert_photo_file_in(&dir_path, &file_name)).await
}

#[tauri::command]
pub async fn read_cert_photo_file_raw(
    dir_path: String,
    file_name: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = run_blocking(move || read_cert_photo_bytes_in(&dir_path, &file_name)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn save_cert_batch_run(
    state: State<'_, AppState>,
    env_name: Option<String>,
    folder_path: String,
    only_abnormal: bool,
    total_orders: i64,
    repaired_count: i64,
    uploaded_count: i64,
    items: Vec<CertBatchRunItemRecord>,
) -> Result<CertBatchRunSummary, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        let resolved_env = resolve_env_name(&guard, env_name.as_deref());
        guard.save_cert_batch_run(
            &resolved_env,
            folder_path.trim(),
            only_abnormal,
            total_orders,
            repaired_count,
            uploaded_count,
            &items,
        )
    })
    .await
}

#[tauri::command]
pub async fn list_cert_batch_runs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<CertBatchRunSummary>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.list_cert_batch_runs(limit.unwrap_or(50))
    })
    .await
}

pub(crate) fn run_optimize_pdf(request: &OptimizePdfRequest) -> Result<OptimizePdfResponse, String> {
    let raw_bytes = api::decode_base64_payload(&request.bytes_base64)?;
    let before_size = raw_bytes.len();
    let limit = request.limit_bytes.unwrap_or(pdf_opt::FILE_LIMIT);
    let start_level = request.start_level.unwrap_or(0);
    let omit_unoptimized = request.omit_unoptimized_bytes.unwrap_or(false);

    match pdf_opt::optimize_pdf_sync(&raw_bytes, limit, start_level) {
        Some(res) if res.bytes.len() < before_size => {
            let after_size = res.bytes.len();
            Ok(OptimizePdfResponse {
                bytes_base64: STANDARD.encode(&res.bytes),
                level: res.level,
                label: res.label().to_string(),
                before_size,
                after_size,
                fonts_subset: res.fonts_subset,
                objects_merged: res.objects_merged,
                lossy: res.lossy(),
                fits: res.fits(limit),
                optimized: true,
            })
        }
        Some(_) => Ok(OptimizePdfResponse {
            bytes_base64: if omit_unoptimized {
                String::new()
            } else {
                STANDARD.encode(&raw_bytes)
            },
            level: 0,
            label: "原文件已最优，已保留原件".to_string(),
            before_size,
            after_size: before_size,
            fonts_subset: 0,
            objects_merged: 0,
            lossy: false,
            fits: before_size <= limit,
            optimized: false,
        }),
        None => Ok(OptimizePdfResponse {
            bytes_base64: if omit_unoptimized {
                String::new()
            } else {
                STANDARD.encode(&raw_bytes)
            },
            level: 0,
            label: "无法压缩（已保留原件）".to_string(),
            before_size,
            after_size: before_size,
            fonts_subset: 0,
            objects_merged: 0,
            lossy: false,
            fits: before_size <= limit,
            optimized: false,
        }),
    }
}

/// 二进制帧格式 PDF 5 级压缩：
/// 输入帧前 8 字节为 `[u32 limit_bytes BE (0 表示默认 FILE_LIMIT)][u8 start_level][3 bytes reserved]`，后跟原始 PDF 字节；
/// 输出帧为 `[u32 header_json_len BE][OptimizePdfRawMeta JSON][压缩后 PDF 字节（未压缩时为 0 字节，免重传）]`。
pub(crate) fn run_optimize_pdf_raw_frame(input_frame: &[u8]) -> Result<Vec<u8>, String> {
    if input_frame.len() < 8 {
        return Err("PDF 二进制压缩请求帧长度不足".to_string());
    }
    let raw_limit = u32::from_be_bytes([
        input_frame[0],
        input_frame[1],
        input_frame[2],
        input_frame[3],
    ]) as usize;
    let limit = if raw_limit == 0 {
        pdf_opt::FILE_LIMIT
    } else {
        raw_limit
    };
    let start_level = input_frame[4];
    let raw_bytes = &input_frame[8..];
    let before_size = raw_bytes.len();

    match pdf_opt::optimize_pdf_sync(raw_bytes, limit, start_level) {
        Some(res) if res.bytes.len() < before_size => {
            let meta = OptimizePdfRawMeta {
                level: res.level,
                label: res.label().to_string(),
                before_size,
                after_size: res.bytes.len(),
                fonts_subset: res.fonts_subset,
                objects_merged: res.objects_merged,
                lossy: res.lossy(),
                fits: res.fits(limit),
                optimized: true,
                page_count: res.page_count,
            };
            encode_binary_ipc_frame(&meta, &res.bytes)
        }
        Some(res) => {
            let meta = OptimizePdfRawMeta {
                level: 0,
                label: "原文件已最优，已保留原件".to_string(),
                before_size,
                after_size: before_size,
                fonts_subset: 0,
                objects_merged: 0,
                lossy: false,
                fits: before_size <= limit,
                optimized: false,
                page_count: res.page_count,
            };
            encode_binary_ipc_frame(&meta, &[])
        }
        None => {
            let meta = OptimizePdfRawMeta {
                level: 0,
                label: "无法压缩（已保留原件）".to_string(),
                before_size,
                after_size: before_size,
                fonts_subset: 0,
                objects_merged: 0,
                lossy: false,
                fits: before_size <= limit,
                optimized: false,
                page_count: 0,
            };
            encode_binary_ipc_frame(&meta, &[])
        }
    }
}

pub(crate) fn parse_json_byte_array(arr: &[Value]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(v) = item.as_u64() else {
            return Err("二进制字节数组包含非整数元素".to_string());
        };
        let b = u8::try_from(v).map_err(|_| "二进制字节数组元素超出 0..=255 范围".to_string())?;
        out.push(b);
    }
    Ok(out)
}

pub(crate) fn extract_invoke_raw_bytes(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        tauri::ipc::InvokeBody::Json(val) => match val {
            Value::Array(arr) => parse_json_byte_array(arr),
            Value::Object(map) => {
                for key in ["frame", "bytes", "data"] {
                    if let Some(Value::Array(arr)) = map.get(key) {
                        return parse_json_byte_array(arr);
                    }
                }
                Err("optimize_pdf_raw JSON 请求体缺少有效的字节数组负载".to_string())
            }
            _ => Err("optimize_pdf_raw 仅接受原始二进制字节或字节数组请求".to_string()),
        },
    }
}

#[tauri::command]
pub async fn optimize_pdf(request: OptimizePdfRequest) -> Result<OptimizePdfResponse, String> {
    run_blocking(move || run_optimize_pdf(&request)).await
}

#[tauri::command]
pub async fn optimize_pdf_raw(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let input_vec = extract_invoke_raw_bytes(request.body())?;
    let out_frame = run_blocking(move || run_optimize_pdf_raw_frame(&input_vec)).await?;
    Ok(tauri::ipc::Response::new(out_frame))
}

// ==================== 5. 本地调试与性能日志 Commands ====================

const DEBUG_LOGS_DIR_NAME: &str = "debug-logs";
const DEBUG_LOG_FILE_NAME: &str = "perf-debug.jsonl";
const DEBUG_LOG_PREV_FILE_NAME: &str = "perf-debug.prev.jsonl";
const DEBUG_LOG_MAX_BYTES: u64 = 10 * 1024 * 1024;
const DEBUG_LOG_DEFAULT_TAIL_LINES: usize = 200;
const DEBUG_LOG_MAX_TAIL_LINES: usize = 2000;

static DEBUG_LOG_IO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
/// 缓存调试日志路径对应的 `(文件字节数, 非空行数)`，使高频 `append_debug_logs` 按增量 O(1) 更新行数，免除每次从头扫描 10MB 文件。
static DEBUG_LOG_LINE_CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, usize)>>> = OnceLock::new();

fn lock_debug_log_io() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    DEBUG_LOG_IO_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "调试日志写入锁已损坏，请重启应用".to_string())
}

fn debug_line_cache() -> &'static Mutex<HashMap<PathBuf, (u64, usize)>> {
    DEBUG_LOG_LINE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn debug_log_paths(app_data_dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let log_dir = app_data_dir.join(DEBUG_LOGS_DIR_NAME);
    let log_path = log_dir.join(DEBUG_LOG_FILE_NAME);
    let prev_path = log_dir.join(DEBUG_LOG_PREV_FILE_NAME);
    (log_dir, log_path, prev_path)
}

fn count_file_lines(path: &Path) -> Result<usize, String> {
    let file = File::open(path).map_err(|e| format!("读取调试日志文件失败：{e}"))?;
    let mut reader = BufReader::new(file);
    let mut buf = Vec::with_capacity(512);
    let mut count = 0usize;
    loop {
        buf.clear();
        let bytes_read = reader
            .read_until(b'\n', &mut buf)
            .map_err(|e| format!("统计调试日志行数失败：{e}"))?;
        if bytes_read == 0 {
            break;
        }
        if buf.iter().any(|b| !b.is_ascii_whitespace()) {
            count += 1;
        }
    }
    Ok(count)
}

fn inspect_debug_log_status_in(app_data_dir: &Path) -> Result<DebugLogStatus, String> {
    let (log_dir, log_path, _) = debug_log_paths(app_data_dir);
    reject_symlink(&log_dir, "调试日志目录不能是符号链接")?;
    reject_symlink(&log_path, "调试日志文件不能是符号链接")?;

    let log_dir_str = log_dir.to_string_lossy().into_owned();
    let log_path_str = log_path.to_string_lossy().into_owned();

    let meta = match fs::metadata(&log_path) {
        Ok(m) if m.is_file() => m,
        Ok(_) => return Err("调试日志路径不是常规文件".to_string()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if let Ok(mut guard) = debug_line_cache().lock() {
                guard.remove(&log_path);
            }
            return Ok(DebugLogStatus {
                log_path: log_path_str,
                log_dir: log_dir_str,
                exists: false,
                size_bytes: 0,
                line_count: 0,
                updated_at: None,
            });
        }
        Err(err) => return Err(format!("读取调试日志元信息失败：{err}")),
    };

    let size_bytes = meta.len();
    let line_count = if size_bytes == 0 {
        if let Ok(mut guard) = debug_line_cache().lock() {
            guard.insert(log_path.clone(), (0, 0));
        }
        0
    } else {
        let cached = debug_line_cache()
            .lock()
            .ok()
            .and_then(|guard| guard.get(&log_path).copied())
            .filter(|&(cached_size, _)| cached_size == size_bytes)
            .map(|(_, lines)| lines);
        match cached {
            Some(lines) => lines,
            None => {
                let counted = count_file_lines(&log_path)?;
                if let Ok(mut guard) = debug_line_cache().lock() {
                    if guard.len() >= 16 {
                        guard.clear();
                    }
                    guard.insert(log_path.clone(), (size_bytes, counted));
                }
                counted
            }
        }
    };
    let updated_at = meta.modified().ok().map(|st| {
        let dt: DateTime<Local> = st.into();
        dt.format("%Y-%m-%d %H:%M:%S").to_string()
    });

    Ok(DebugLogStatus {
        log_path: log_path_str,
        log_dir: log_dir_str,
        exists: true,
        size_bytes,
        line_count,
        updated_at,
    })
}

fn append_debug_logs_in(
    app_data_dir: &Path,
    entries: &[String],
    max_bytes: u64,
) -> Result<DebugLogStatus, String> {
    let (log_dir, log_path, prev_path) = debug_log_paths(app_data_dir);
    reject_symlink(&log_dir, "调试日志目录不能是符号链接")?;
    fs::create_dir_all(&log_dir).map_err(|e| format!("创建调试日志目录失败：{e}"))?;
    let _ = set_permissions(&log_dir, 0o700);

    reject_symlink(&log_path, "调试日志文件不能是符号链接")?;
    reject_symlink(&prev_path, "轮转调试日志文件不能是符号链接")?;

    let filtered: Vec<String> = entries
        .iter()
        .filter_map(|raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.contains('\n') || trimmed.contains('\r') {
                Some(trimmed.replace(['\r', '\n'], " "))
            } else {
                Some(trimmed.to_string())
            }
        })
        .collect();

    if !filtered.is_empty() {
        let mut prev_size_before_write: u64 = 0;
        let mut rotated = false;
        if let Ok(meta) = fs::metadata(&log_path) {
            if meta.is_file() {
                if meta.len() > max_bytes {
                    if prev_path.exists() {
                        fs::remove_file(&prev_path)
                            .map_err(|e| format!("清理旧轮转调试日志失败：{e}"))?;
                    }
                    fs::rename(&log_path, &prev_path)
                        .map_err(|e| format!("轮转调试日志文件失败：{e}"))?;
                    rotated = true;
                } else {
                    prev_size_before_write = meta.len();
                }
            }
        } else {
            rotated = true;
        }

        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("打开调试日志文件失败：{e}"))?;
        let _ = set_permissions(&log_path, 0o600);

        let mut appended_bytes: u64 = 0;
        let mut writer = BufWriter::new(file);
        for line in &filtered {
            writer
                .write_all(line.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .map_err(|e| format!("写入调试日志失败：{e}"))?;
            appended_bytes += (line.len() + 1) as u64;
        }
        writer
            .flush()
            .map_err(|e| format!("刷新调试日志落盘失败：{e}"))?;

        if let Ok(mut guard) = debug_line_cache().lock() {
            if rotated {
                guard.insert(log_path.clone(), (appended_bytes, filtered.len()));
            } else if let Some(&(cached_size, cached_lines)) = guard.get(&log_path) {
                if cached_size == prev_size_before_write {
                    guard.insert(
                        log_path.clone(),
                        (prev_size_before_write + appended_bytes, cached_lines + filtered.len()),
                    );
                }
            }
        }
    }

    inspect_debug_log_status_in(app_data_dir)
}

fn clear_debug_logs_in(app_data_dir: &Path) -> Result<DebugLogStatus, String> {
    let (log_dir, log_path, prev_path) = debug_log_paths(app_data_dir);
    reject_symlink(&log_dir, "调试日志目录不能是符号链接")?;
    reject_symlink(&log_path, "调试日志文件不能是符号链接")?;
    reject_symlink(&prev_path, "轮转调试日志文件不能是符号链接")?;

    for target in [&log_path, &prev_path] {
        match fs::remove_file(target) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("删除调试日志文件失败：{err}")),
        }
    }
    if let Ok(mut guard) = debug_line_cache().lock() {
        guard.remove(&log_path);
    }

    inspect_debug_log_status_in(app_data_dir)
}

fn read_debug_logs_in(app_data_dir: &Path, tail_lines: Option<usize>) -> Result<String, String> {
    let (log_dir, log_path, _) = debug_log_paths(app_data_dir);
    reject_symlink(&log_dir, "调试日志目录不能是符号链接")?;
    reject_symlink(&log_path, "调试日志文件不能是符号链接")?;

    let limit = match tail_lines {
        None | Some(0) => DEBUG_LOG_DEFAULT_TAIL_LINES,
        Some(n) => n.min(DEBUG_LOG_MAX_TAIL_LINES),
    };

    let file = match File::open(&log_path) {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(err) => return Err(format!("读取调试日志文件失败：{err}")),
    };

    let mut reader = BufReader::new(file);
    let mut ring: VecDeque<String> = VecDeque::with_capacity(limit.min(256));
    let mut buf = Vec::with_capacity(512);

    loop {
        buf.clear();
        let bytes_read = reader
            .read_until(b'\n', &mut buf)
            .map_err(|e| format!("读取调试日志内容失败：{e}"))?;
        if bytes_read == 0 {
            break;
        }
        while matches!(buf.last(), Some(b'\n' | b'\r')) {
            buf.pop();
        }
        let line = String::from_utf8_lossy(&buf).into_owned();
        if line.trim().is_empty() {
            continue;
        }
        if ring.len() == limit {
            ring.pop_front();
        }
        ring.push_back(line);
    }

    Ok(ring.into_iter().collect::<Vec<_>>().join("\n"))
}

#[tauri::command]
pub async fn append_debug_logs(
    state: State<'_, AppState>,
    entries: Vec<String>,
) -> Result<DebugLogStatus, String> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking(move || {
        let _guard = lock_debug_log_io()?;
        append_debug_logs_in(&app_data_dir, &entries, DEBUG_LOG_MAX_BYTES)
    })
    .await
}

#[tauri::command]
pub async fn get_debug_log_status(state: State<'_, AppState>) -> Result<DebugLogStatus, String> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking(move || {
        let _guard = lock_debug_log_io()?;
        inspect_debug_log_status_in(&app_data_dir)
    })
    .await
}

#[tauri::command]
pub async fn clear_debug_logs(state: State<'_, AppState>) -> Result<DebugLogStatus, String> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking(move || {
        let _guard = lock_debug_log_io()?;
        clear_debug_logs_in(&app_data_dir)
    })
    .await
}

#[tauri::command]
pub async fn read_debug_logs(
    state: State<'_, AppState>,
    tail_lines: Option<usize>,
) -> Result<String, String> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking(move || {
        let _guard = lock_debug_log_io()?;
        read_debug_logs_in(&app_data_dir, tail_lines)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "npl-debug-log-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn debug_logs_append_status_and_tail_read() {
        let root = make_temp_dir("append-tail");
        let empty = inspect_debug_log_status_in(&root).expect("initial status");
        assert!(!empty.exists);
        assert_eq!(empty.size_bytes, 0);
        assert_eq!(empty.line_count, 0);
        assert!(empty.updated_at.is_none());

        let entries = vec![
            "".to_string(),
            "   \n\t  ".to_string(),
            r#"{"cat":"frame","evt":"a"}"#.to_string(),
            r#"{"cat":"frame","evt":"b"}"#.to_string(),
            r#"{"cat":"frame","evt":"c"}"#.to_string(),
        ];
        let status = append_debug_logs_in(&root, &entries, DEBUG_LOG_MAX_BYTES)
            .expect("append debug logs");
        assert!(status.exists);
        assert_eq!(status.line_count, 3);
        assert!(status.size_bytes > 0);
        assert!(status.updated_at.is_some());
        assert!(status.log_path.ends_with("debug-logs/perf-debug.jsonl")
            || status.log_path.ends_with("debug-logs\\perf-debug.jsonl"));

        let tail2 = read_debug_logs_in(&root, Some(2)).expect("read tail 2");
        assert_eq!(
            tail2,
            format!("{}\n{}", r#"{"cat":"frame","evt":"b"}"#, r#"{"cat":"frame","evt":"c"}"#)
        );

        let all = read_debug_logs_in(&root, None).expect("read default tail");
        assert_eq!(all.lines().count(), 3);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn debug_logs_rotate_and_clear() {
        let root = make_temp_dir("rotate-clear");
        let (_, log_path, prev_path) = debug_log_paths(&root);

        // 先写入超过小阈值（40 字节）的第一批日志
        let first_batch = vec![
            r#"{"cat":"scroll","evt":"first_line_1234567890"}"#.to_string(),
            r#"{"cat":"scroll","evt":"second_line_1234567890"}"#.to_string(),
        ];
        let s1 = append_debug_logs_in(&root, &first_batch, 40).expect("write first batch");
        assert_eq!(s1.line_count, 2);
        assert!(!prev_path.exists());

        // 再次写入应触发轮转：旧文件重命名为 perf-debug.prev.jsonl，新文件只含新批次
        let second_batch = vec![r#"{"cat":"scroll","evt":"after_rotate_1"}"#.to_string()];
        let s2 = append_debug_logs_in(&root, &second_batch, 40).expect("write second batch");
        assert!(prev_path.exists());
        assert_eq!(s2.line_count, 1);
        let prev_content = fs::read_to_string(&prev_path).expect("read prev log");
        assert!(prev_content.contains("first_line_1234567890"));
        assert_eq!(
            read_debug_logs_in(&root, Some(10)).expect("read rotated current"),
            r#"{"cat":"scroll","evt":"after_rotate_1"}"#
        );

        // 清空应同时移除当前与轮转日志文件
        let cleared = clear_debug_logs_in(&root).expect("clear debug logs");
        assert!(!cleared.exists);
        assert_eq!(cleared.size_bytes, 0);
        assert_eq!(cleared.line_count, 0);
        assert!(!log_path.exists());
        assert!(!prev_path.exists());
        assert_eq!(read_debug_logs_in(&root, None).expect("read after clear"), "");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cert_photo_folder_scan_and_safe_read_enforce_jpg_and_boundaries() {
        let root = make_temp_dir("cert-photos");
        let valid_jpg = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
        fs::write(root.join("202611222918278671.jpg"), &valid_jpg).unwrap();
        fs::write(root.join("202611222918278767.JPG"), &valid_jpg).unwrap();
        // AppleDouble 隐藏文件、PNG、非订单文件名、空文件均应被安全忽略
        fs::write(root.join("._202611222918278671.jpg"), &valid_jpg).unwrap();
        fs::write(root.join("202611222918278999.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(root.join("readme.txt"), b"notes").unwrap();
        fs::write(root.join("empty123.jpg"), b"").unwrap();
        fs::write(root.join("fake999.jpg"), b"<html>not a jpg</html>").unwrap();

        let dir_str = root.to_string_lossy().into_owned();
        let scanned = scan_cert_photo_folder_in(&dir_str).expect("scan cert folder");
        assert_eq!(scanned.files.len(), 3);
        assert_eq!(scanned.files[0].order_no, "202611222918278671");
        assert_eq!(scanned.files[1].order_no, "202611222918278767");
        assert_eq!(scanned.files[2].order_no, "fake999");
        assert_eq!(scanned.ignored_count, 3);

        let ok_read =
            read_cert_photo_file_in(&dir_str, "202611222918278671.jpg").expect("read valid jpg");
        assert_eq!(ok_read.size, valid_jpg.len());
        assert_eq!(STANDARD.decode(&ok_read.bytes_base64).unwrap(), valid_jpg);

        // 伪造后缀非 JPEG 魔数必须被拒绝
        assert!(read_cert_photo_file_in(&dir_str, "fake999.jpg").is_err());
        // 路径穿越、非 jpg 后缀、隐藏文件必须被拒绝
        assert!(read_cert_photo_file_in(&dir_str, "../202611222918278671.jpg").is_err());
        assert!(read_cert_photo_file_in(&dir_str, "sub/202611222918278671.jpg").is_err());
        assert!(read_cert_photo_file_in(&dir_str, "202611222918278999.png").is_err());
        assert!(read_cert_photo_file_in(&dir_str, "._202611222918278671.jpg").is_err());

        // 验证 SQLite cert_batch_runs 写入与读取回环
        let db = Database::open_at(root.join("cert-test.db")).expect("open test db");
        let saved_run = db
            .save_cert_batch_run(
                "生产环境",
                &dir_str,
                true,
                2,
                1,
                1,
                &[
                    CertBatchRunItemRecord {
                        order_no: "202611222918278671".to_string(),
                        status: "uploaded".to_string(),
                        case_no: "997605922652155904".to_string(),
                        pdf_object: "receipt20/997605922652155904.pdf".to_string(),
                        pic_seq: "20261122001".to_string(),
                        pic_object: "receipt20/id_001.jpg".to_string(),
                        audit_status: "CONFIRMED_TOFU".to_string(),
                        summary: "双目标覆盖成功".to_string(),
                    },
                    CertBatchRunItemRecord {
                        order_no: "202611222918278767".to_string(),
                        status: "ok".to_string(),
                        case_no: "997605922652155905".to_string(),
                        pdf_object: "".to_string(),
                        pic_seq: "".to_string(),
                        pic_object: "".to_string(),
                        audit_status: "NORMAL".to_string(),
                        summary: "身份证正常，跳过修复".to_string(),
                    },
                ],
            )
            .expect("save cert batch run");
        assert_eq!(saved_run.total_orders, 2);
        assert!(saved_run.only_abnormal);

        let listed = db.list_cert_batch_runs(10).expect("list cert batch runs");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].items.len(), 2);
        assert_eq!(listed[0].items[0].audit_status, "CONFIRMED_TOFU");
        assert_eq!(listed[0].items[1].status, "ok");

        let _ = fs::remove_dir_all(&root);
    }
}
