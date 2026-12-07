use rusqlite::params;
use serde_json::Value;
use std::fs;
use std::path::Path;

use super::{now_iso, Database, MAX_QUERY_HISTORY};
use crate::jks::SigningKeyMaterial;
use crate::models::{ConnectionSettings, EnvironmentConfig, MigrationReport, DEFAULT_THEME};

impl Database {
    /// 幂等自动迁移旧 Flutter 配置目录中的 JSON 文件，保留旧文件不删除。
    pub(crate) fn migrate_legacy_files(&self, config_dir: &Path) -> Result<MigrationReport, String> {
        let mut migrated_connection = self.get_meta("migrated_connection")?.as_deref() == Some("1");
        let mut migrated_key = self.get_meta("migrated_key")?.as_deref() == Some("1");
        let mut migrated_history_count: usize = self
            .get_meta("migrated_history_count")?
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let mut migrated_proxy = self.get_meta("migrated_proxy")?.as_deref() == Some("1");

        // 1. connection.json
        if self.get_meta("migrated_connection")?.is_none() {
            let env_count: i64 = self
                .conn
                .query_row("SELECT COUNT(*) FROM environments", [], |r| r.get(0))
                .map_err(|e| format!("检查环境表失败：{e}"))?;
            if env_count == 0 {
                if let Some(raw) = read_legacy_file(&config_dir.join("connection.json")) {
                    if let Ok(parsed) = parse_legacy_connection(&raw) {
                        self.save_settings(&parsed)?;
                        migrated_connection = true;
                        self.set_meta("migrated_connection", "1")?;
                    }
                }
            }
        }

        // 2. signing-key.json
        if self.get_meta("migrated_key")?.is_none() {
            let key_exists = self.get_signing_key()?.is_some();
            if !key_exists {
                if let Some(raw) = read_legacy_file(&config_dir.join("signing-key.json")) {
                    if let Ok(material) = SigningKeyMaterial::from_secure_json(&raw) {
                        self.save_signing_key(&material)?;
                        migrated_key = true;
                        self.set_meta("migrated_key", "1")?;
                    }
                }
            }
        }

        // 3. query_history_v1.json / query_history.json / history.json
        if self.get_meta("migrated_history_done")?.is_none() {
            let history_count: i64 = self
                .conn
                .query_row("SELECT COUNT(*) FROM query_history", [], |r| r.get(0))
                .map_err(|e| format!("检查查询历史表失败：{e}"))?;
            if history_count == 0 {
                let candidates = [
                    "query_history_v1.json",
                    "query_history.json",
                    "history.json",
                ];
                for file_name in candidates {
                    if let Some(raw) = read_legacy_file(&config_dir.join(file_name)) {
                        let entries = parse_legacy_query_history(&raw);
                        if !entries.is_empty() {
                            // 单事务批量迁移旧历史并落标，避免中途失败陷入永久半迁移状态。
                            let tx = self
                                .conn
                                .unchecked_transaction()
                                .map_err(|e| format!("开启查询历史迁移事务失败：{e}"))?;
                            {
                                let mut insert_stmt = tx
                                    .prepare_cached(
                                        "INSERT INTO query_history (field, value, start_month, end_month, range_mode, created_at)
                                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                                    )
                                    .map_err(|e| format!("准备迁移查询历史失败：{e}"))?;
                                // 旧列表按最新在前存储；倒序写入使 ORDER BY created_at DESC, id DESC 保持最新在前。
                                for item in entries.iter().rev() {
                                    insert_stmt
                                        .execute(params![
                                            item.field,
                                            item.value,
                                            item.start_month,
                                            item.end_month,
                                            if item.range_mode { 1 } else { 0 },
                                            item.created_at,
                                        ])
                                        .map_err(|e| format!("迁移查询历史失败：{e}"))?;
                                }
                            }
                            let count_str = entries.len().to_string();
                            tx.execute(
                                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                params!["migrated_history_count", count_str],
                            )
                            .map_err(|e| format!("写入历史迁移计数失败：{e}"))?;
                            tx.execute(
                                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                params!["migrated_history_done", "1"],
                            )
                            .map_err(|e| format!("写入历史迁移标记失败：{e}"))?;
                            tx.commit()
                                .map_err(|e| format!("提交查询历史迁移事务失败：{e}"))?;
                            migrated_history_count = entries.len();
                            break;
                        }
                    }
                }
            }
        }

        // 4. github_proxy_v1.json / github_proxy.json
        if self.get_meta("migrated_proxy")?.is_none() {
            let current_proxy: String = self
                .conn
                .query_row(
                    "SELECT github_proxy FROM app_settings WHERE id = 1",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            if current_proxy.trim().is_empty() {
                for file_name in ["github_proxy_v1.json", "github_proxy.json"] {
                    if let Some(raw) = read_legacy_file(&config_dir.join(file_name)) {
                        if let Some(proxy) = parse_legacy_proxy(&raw) {
                            self.conn
                                .execute(
                                    "UPDATE app_settings SET github_proxy = ?1, updated_at = ?2 WHERE id = 1",
                                    params![proxy, now_iso()],
                                )
                                .map_err(|e| format!("迁移 GitHub 加速代理失败：{e}"))?;
                            migrated_proxy = true;
                            self.set_meta("migrated_proxy", "1")?;
                            break;
                        }
                    }
                }
            }
        }

        Ok(MigrationReport {
            db_path: self.db_path().to_string_lossy().into_owned(),
            migrated_connection,
            migrated_key,
            migrated_history_count,
            migrated_proxy,
        })
    }
}

fn read_legacy_file(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return None;
        }
    }
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim_start_matches('\u{feff}').to_string())
}

fn parse_legacy_connection(raw: &str) -> Result<ConnectionSettings, String> {
    let data: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let obj = data
        .as_object()
        .ok_or_else(|| "connection.json 格式无效".to_string())?;

    let environments: Vec<EnvironmentConfig> =
        if let Some(arr) = obj.get("environments").and_then(|v| v.as_array()) {
            arr.iter()
                .filter_map(|item| item.as_object())
                .map(|m| EnvironmentConfig {
                    id: None,
                    name: json_string(m.get("name")),
                    base_url: json_string(m.get("baseUrl")),
                    web_base_url: json_string(m.get("webBaseUrl")),
                })
                .collect()
        } else {
            let base_url = json_string(obj.get("baseUrl"));
            let web_base_url = json_string(obj.get("webBaseUrl"));
            if base_url.is_empty() && web_base_url.is_empty() {
                Vec::new()
            } else {
                vec![EnvironmentConfig {
                    id: None,
                    name: "默认环境".to_string(),
                    base_url,
                    web_base_url,
                }]
            }
        };

    let active_raw = obj.get("active").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let active = if environments.is_empty() {
        0
    } else {
        active_raw.min(environments.len() - 1)
    };

    let theme_raw = json_string(obj.get("theme"));
    let theme = if theme_raw.trim().is_empty() {
        DEFAULT_THEME.to_string()
    } else {
        theme_raw
    };

    Ok(ConnectionSettings {
        environments,
        active,
        bucket: json_string(obj.get("bucket")),
        login_no: json_string(obj.get("loginNo")),
        channel: json_string(obj.get("channel")),
        theme,
        github_proxy: json_string(obj.get("githubProxy")),
    })
}

struct LegacyHistoryItem {
    field: String,
    value: String,
    start_month: String,
    end_month: String,
    range_mode: bool,
    created_at: String,
}

fn parse_legacy_query_history(raw: &str) -> Vec<LegacyHistoryItem> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let fallback_time = now_iso();
    for item in items.into_iter().take(MAX_QUERY_HISTORY as usize) {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let field = json_string(obj.get("field"));
        let value = json_string(obj.get("value"));
        if field.trim().is_empty() || value.trim().is_empty() {
            continue;
        }
        let start_month = {
            let s = json_string(obj.get("startMonth"));
            if !s.is_empty() {
                s
            } else {
                json_string(obj.get("start"))
            }
        };
        let end_month = {
            let s = json_string(obj.get("endMonth"));
            if !s.is_empty() {
                s
            } else {
                json_string(obj.get("end"))
            }
        };
        let range_mode = obj
            .get("rangeMode")
            .or_else(|| obj.get("range"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let created_at = {
            let s = json_string(obj.get("createdAt"));
            if !s.is_empty() {
                s
            } else {
                fallback_time.clone()
            }
        };
        out.push(LegacyHistoryItem {
            field,
            value,
            start_month,
            end_month,
            range_mode,
            created_at,
        });
    }
    out
}

fn parse_legacy_proxy(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        match val {
            Value::String(s) => {
                let s = s.trim();
                return if s.is_empty() {
                    None
                } else {
                    Some(s.to_string())
                };
            }
            Value::Object(map) => {
                for key in ["githubProxy", "proxy", "url", "prefix"] {
                    if let Some(s) = map.get(key).and_then(|v| v.as_str()) {
                        let s = s.trim();
                        if !s.is_empty() {
                            return Some(s.to_string());
                        }
                    }
                }
                return None;
            }
            _ => {}
        }
    }
    Some(trimmed.to_string())
}

fn json_string(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}
