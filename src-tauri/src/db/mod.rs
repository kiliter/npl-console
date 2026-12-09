mod history;
mod migration;
mod records;
mod settings;
#[cfg(test)]
mod tests;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::models::{MigrationReport, DEFAULT_THEME};

static AUTH_REVISION: AtomicU64 = AtomicU64::new(1);

pub(crate) fn bump_auth_revision() {
    AUTH_REVISION.fetch_add(1, Ordering::Release);
}

pub(crate) fn current_auth_revision() -> u64 {
    AUTH_REVISION.load(Ordering::Acquire)
}

pub(crate) const MAX_QUERY_HISTORY: i64 = 50;
pub(crate) const MAX_API_LOGS: i64 = 500;
pub(crate) const MAX_LIST_LIMIT: usize = 1000;

pub(crate) fn clamp_limit(limit: usize, default: usize) -> i64 {
    let effective = if limit == 0 {
        default
    } else {
        limit.min(MAX_LIST_LIMIT)
    };
    effective as i64
}

/// 写入 `api_logs` 表的输入结构（绝不含 JWT / 密钥明文）。
#[derive(Debug, Clone)]
pub struct NewApiLog {
    pub env_name: String,
    pub label: String,
    pub method: String,
    pub url: String,
    pub content_type: String,
    pub request_body: String,
    pub status: Option<u16>,
    pub state: String,
    pub duration_ms: i64,
    pub response_body: String,
}

/// 写入 `reupload_history` 表的输入结构。
#[derive(Debug, Clone)]
pub struct NewReuploadRecord {
    pub env_name: String,
    pub request_url: String,
    pub crm_id: String,
    pub pic_seq: String,
    pub region: String,
    pub cust_type: String,
    pub sign_type: String,
    pub pic_md5: String,
    pub source_label: String,
    pub image_size: i64,
    pub status_code: u16,
    pub success: bool,
    pub message: String,
    pub response_detail: String,
    pub duration_ms: i64,
}

pub struct Database {
    pub(crate) conn: Connection,
    db_path: PathBuf,
    migration: MigrationReport,
}

impl Database {
    /// 打开默认 SQLite 数据库 `~/.config/npl-maintenance/npl-maintenance.db`。
    pub fn open_default() -> Result<Self, String> {
        let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
        let dir = home.join(".config").join("npl-maintenance");
        Self::open_at(dir.join("npl-maintenance.db"))
    }

    /// 打开指定路径的 SQLite 数据库（同时可用于单元测试隔离目录）。
    pub fn open_at(path: impl AsRef<Path>) -> Result<Self, String> {
        let db_path = path.as_ref().to_path_buf();
        let parent = db_path
            .parent()
            .ok_or_else(|| "无效的数据库路径：缺少父目录".to_string())?;

        reject_symlink(parent, "配置目录不能是符号链接")?;
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
        set_permissions(parent, 0o700)?;

        reject_symlink(&db_path, "数据库文件不能是符号链接")?;

        let conn = Connection::open(&db_path).map_err(|e| format!("打开 SQLite 数据库失败：{e}"))?;
        set_permissions(&db_path, 0o600)?;

        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -16000;
            PRAGMA busy_timeout = 5000;
            ",
        )
        .map_err(|e| format!("配置 SQLite 参数失败：{e}"))?;

        let mut db = Self {
            conn,
            db_path: db_path.clone(),
            migration: MigrationReport {
                db_path: db_path.to_string_lossy().into_owned(),
                migrated_connection: false,
                migrated_key: false,
                migrated_history_count: 0,
                migrated_proxy: false,
            },
        };

        db.init_schema()?;
        db.migration = db.migrate_legacy_files(parent)?;
        bump_auth_revision();
        Ok(db)
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn migration_report(&self) -> MigrationReport {
        self.migration.clone()
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS app_settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    active_index INTEGER NOT NULL DEFAULT 0,
                    bucket TEXT NOT NULL DEFAULT '',
                    login_no TEXT NOT NULL DEFAULT '',
                    channel TEXT NOT NULL DEFAULT '',
                    theme TEXT NOT NULL DEFAULT 'crystal-aurora',
                    github_proxy TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS environments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sort_order INTEGER NOT NULL,
                    name TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    web_base_url TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS signing_keys (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    version INTEGER NOT NULL,
                    alias TEXT NOT NULL,
                    n TEXT NOT NULL,
                    d TEXT NOT NULL,
                    p TEXT NOT NULL,
                    q TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS query_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    field TEXT NOT NULL,
                    value TEXT NOT NULL,
                    start_month TEXT NOT NULL,
                    end_month TEXT NOT NULL,
                    range_mode INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS api_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    env_name TEXT NOT NULL,
                    label TEXT NOT NULL,
                    method TEXT NOT NULL,
                    url TEXT NOT NULL,
                    content_type TEXT NOT NULL,
                    request_body TEXT NOT NULL,
                    status INTEGER,
                    state TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL,
                    response_body TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS reupload_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    env_name TEXT NOT NULL,
                    request_url TEXT NOT NULL,
                    crm_id TEXT NOT NULL,
                    pic_seq TEXT NOT NULL,
                    region TEXT NOT NULL,
                    cust_type TEXT NOT NULL,
                    sign_type TEXT NOT NULL,
                    pic_md5 TEXT NOT NULL,
                    source_label TEXT NOT NULL,
                    image_size INTEGER NOT NULL,
                    status_code INTEGER NOT NULL,
                    success INTEGER NOT NULL,
                    message TEXT NOT NULL,
                    response_detail TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS batch_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    env_name TEXT NOT NULL,
                    total_orders INTEGER NOT NULL,
                    repaired_count INTEGER NOT NULL,
                    uploaded_count INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS batch_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id INTEGER NOT NULL REFERENCES batch_runs(id) ON DELETE CASCADE,
                    sort_order INTEGER NOT NULL,
                    order_no TEXT NOT NULL,
                    status TEXT NOT NULL,
                    old_case_no TEXT NOT NULL,
                    new_case_no TEXT NOT NULL,
                    summary TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS cert_batch_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    env_name TEXT NOT NULL,
                    folder_path TEXT NOT NULL DEFAULT '',
                    only_abnormal INTEGER NOT NULL DEFAULT 1,
                    total_orders INTEGER NOT NULL,
                    repaired_count INTEGER NOT NULL,
                    uploaded_count INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS cert_batch_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id INTEGER NOT NULL REFERENCES cert_batch_runs(id) ON DELETE CASCADE,
                    sort_order INTEGER NOT NULL,
                    order_no TEXT NOT NULL,
                    status TEXT NOT NULL,
                    case_no TEXT NOT NULL DEFAULT '',
                    pdf_object TEXT NOT NULL DEFAULT '',
                    pic_seq TEXT NOT NULL DEFAULT '',
                    pic_object TEXT NOT NULL DEFAULT '',
                    audit_status TEXT NOT NULL DEFAULT '',
                    summary TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_environments_sort ON environments(sort_order);
                CREATE INDEX IF NOT EXISTS idx_query_history_created ON query_history(created_at DESC, id DESC);
                CREATE INDEX IF NOT EXISTS idx_query_history_lookup
                    ON query_history(field, value, start_month, end_month, range_mode);
                CREATE INDEX IF NOT EXISTS idx_batch_items_run ON batch_items(run_id, sort_order);
                CREATE INDEX IF NOT EXISTS idx_cert_batch_items_run ON cert_batch_items(run_id, sort_order);
                DROP INDEX IF EXISTS idx_query_history_id;
                DROP INDEX IF EXISTS idx_api_logs_id;
                DROP INDEX IF EXISTS idx_reupload_history_id;
                ",
            )
            .map_err(|e| format!("初始化 SQLite 表结构失败：{e}"))?;

        let now = now_iso();
        self.conn
            .execute(
                "INSERT OR IGNORE INTO app_settings
                 (id, active_index, bucket, login_no, channel, theme, github_proxy, updated_at)
                 VALUES (1, 0, '', '', '', ?1, '', ?2)",
                params![DEFAULT_THEME, now],
            )
            .map_err(|e| format!("初始化默认设置失败：{e}"))?;
        self.set_meta_if_absent("schema_version", "1")?;
        Ok(())
    }

    pub(crate) fn get_meta(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| format!("读取元数据失败：{e}"))
    }

    pub(crate) fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| format!("写入元数据失败：{e}"))?;
        Ok(())
    }

    fn set_meta_if_absent(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, ?2)",
                params![key, value],
            )
            .map_err(|e| format!("写入元数据失败：{e}"))?;
        Ok(())
    }
}

pub(crate) fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

pub(crate) fn reject_symlink(path: &Path, message: &str) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(message.to_string());
        }
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn set_permissions(path: &Path, mode: u32) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let perms = fs::Permissions::from_mode(mode);
    fs::set_permissions(path, perms).map_err(|e| format!("设置文件权限失败：{e}"))
}

#[cfg(not(unix))]
pub(crate) fn set_permissions(_path: &Path, _mode: u32) -> Result<(), String> {
    Ok(())
}
