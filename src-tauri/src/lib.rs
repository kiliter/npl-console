pub mod api;
pub mod commands;
pub mod crypto;
pub mod db;
pub mod jks;
pub mod models;
pub mod pdf_opt;
pub mod sm4;

use std::fs::OpenOptions;
use std::io::Write as _;

use chrono::Utc;
use commands::AppState;
use db::Database;

fn record_startup_error(context: &str, err: &str) {
    let line = format!("[{}] {}: {}\n", Utc::now().to_rfc3339(), context, err);
    eprint!("{line}");
    let log_dir = dirs::home_dir()
        .map(|h| h.join(".config").join("npl-maintenance"))
        .unwrap_or_else(std::env::temp_dir);
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("startup-error.log");
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = file.write_all(line.as_bytes());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let database = match Database::open_default() {
        Ok(db) => db,
        Err(err) => {
            record_startup_error("无法初始化本地 SQLite 数据库", &err);
            std::process::exit(1);
        }
    };
    let app_state = match AppState::new(database) {
        Ok(state) => state,
        Err(err) => {
            record_startup_error("无法初始化后端应用状态", &err);
            std::process::exit(1);
        }
    };

    if let Err(err) = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap_app,
            commands::save_settings,
            commands::select_environment,
            commands::import_signing_key,
            commands::remove_signing_key,
            commands::query_works,
            commands::query_work_linked,
            commands::query_table,
            commands::decrypt_inter_result,
            commands::download_full_biz,
            commands::list_query_history,
            commands::delete_query_history,
            commands::download_obs_file,
            commands::download_obs_file_raw,
            commands::upload_obs_file,
            commands::save_local_file,
            commands::backup_file_locally,
            commands::save_sign_picture,
            commands::list_reupload_history,
            commands::list_log_files,
            commands::download_log_file,
            commands::list_api_logs,
            commands::list_api_log_summaries,
            commands::get_api_log_detail,
            commands::clear_api_logs,
            commands::save_batch_run,
            commands::list_batch_runs,
            commands::scan_cert_photo_folder,
            commands::read_cert_photo_file,
            commands::read_cert_photo_file_raw,
            commands::save_cert_batch_run,
            commands::list_cert_batch_runs,
            commands::optimize_pdf,
            commands::optimize_pdf_raw,
            commands::append_debug_logs,
            commands::get_debug_log_status,
            commands::clear_debug_logs,
            commands::read_debug_logs,
        ])
        .run(tauri::generate_context!())
    {
        record_startup_error("启动无纸化维护中心桌面端失败", &err.to_string());
        std::process::exit(1);
    }
}
