pub mod api;
pub mod commands;
pub mod crypto;
pub mod db;
pub mod jks;
pub mod models;
pub mod sm4;

use commands::AppState;
use db::Database;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let database = Database::open_default().expect("无法初始化本地 SQLite 数据库");
    let app_state = AppState::new(database).expect("无法初始化后端应用状态");

    tauri::Builder::default()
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
            commands::upload_obs_file,
            commands::save_local_file,
            commands::backup_file_locally,
            commands::save_sign_picture,
            commands::list_reupload_history,
            commands::list_log_files,
            commands::download_log_file,
            commands::list_api_logs,
            commands::clear_api_logs,
            commands::save_batch_run,
            commands::list_batch_runs,
        ])
        .run(tauri::generate_context!())
        .expect("启动无纸化维护中心桌面端失败");
}
