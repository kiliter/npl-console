use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tauri::State;

use crate::api::{self, BackupFileResponse};
use crate::db::Database;
use crate::jks::import_key_bytes;
use crate::models::{
    ApiLogEntry, BatchRunItemRecord, BatchRunSummary, BootstrapPayload, ConnectionSettings,
    DecryptInterResultResponse, KeyStatus, LogDownloadRequest, LogDownloadResponse,
    LogInstanceEntry, ObsDownloadRequest, ObsDownloadResponse, ObsUploadRequest,
    ObsUploadResponse, QueryHistoryEntry, ReuploadHistoryEntry, SignPicSaveRequest,
    SignPicSaveResponse, TableQueryRequest, WorkQueryRequest, WorkQueryResponse,
};
use crate::sm4::decrypt_inter_result_rows;

/// Tauri 全局托管状态：共享 SQLite 数据库连接与配置好内网 TLS/重定向策略的 HTTP 客户端。
pub struct AppState {
    pub db: Arc<Mutex<Database>>,
    pub client: reqwest::Client,
}

impl AppState {
    pub fn new(db: Database) -> Result<Self, String> {
        let client = api::build_http_client()?;
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            client,
        })
    }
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
            api_logs: guard.list_api_logs(200)?,
            reupload_history: guard.list_reupload_history(100)?,
            batch_runs: guard.list_batch_runs(50)?,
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
        guard.save_settings(&settings)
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
        guard.select_environment(index)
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
        api::invalidate_jwt_cache();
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
        api::invalidate_jwt_cache();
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
pub async fn clear_api_logs(state: State<'_, AppState>) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let guard = lock_db(&db)?;
        guard.clear_api_logs()
    })
    .await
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
        let resolved_env = match env_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(name) => name.to_string(),
            None => guard
                .get_settings()
                .map(|s| s.current_env_name().to_string())
                .unwrap_or_else(|_| "未配置环境".to_string()),
        };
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
