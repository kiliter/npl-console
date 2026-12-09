use rusqlite::{params, OptionalExtension, Row};

use super::{clamp_limit, now_iso, Database, NewApiLog, MAX_API_LOGS, MAX_QUERY_HISTORY};
use crate::models::{ApiLogEntry, QueryHistoryEntry};

fn map_query_history_row(row: &Row<'_>) -> rusqlite::Result<QueryHistoryEntry> {
    Ok(QueryHistoryEntry {
        id: row.get(0)?,
        field: row.get(1)?,
        value: row.get(2)?,
        start_month: row.get(3)?,
        end_month: row.get(4)?,
        range_mode: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
    })
}

impl Database {
    /// 添加查询历史：
    /// - `caseNo` 查询不使用月份与范围标记：仅按 `(field='caseNo', value)` 查重（兼容旧库带月份记录），
    ///   仅不存在时以 `start_month=""`、`end_month=""`、`range_mode=false` 插入。
    /// - 非 `caseNo` 单月查询（`!range_mode`）：规范化 `end_month = start_month` 后按
    ///   `(field, value, start_month, range_mode=0)` 查重与插入。
    /// - 非 `caseNo` 跨月查询（`range_mode`）：按完整五元组查重与插入。
    /// - 若已存在匹配记录，绝不删除旧记录、不更新 `created_at`、不新插记录，直接返回原记录，
    ///   确保历史记录始终按首次插入时间倒排且彻底杜绝重复插入。
    pub fn add_query_history(
        &self,
        field: &str,
        value: &str,
        start_month: &str,
        end_month: &str,
        range_mode: bool,
    ) -> Result<QueryHistoryEntry, String> {
        let field = field.trim();
        let value = value.trim();
        let start_month = start_month.trim();
        let end_month = end_month.trim();

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("开启查询历史事务失败：{e}"))?;

        let (norm_start, norm_end, norm_range, existing) = if field == "caseNo" {
            let found = tx
                .query_row(
                    "SELECT id, field, value, start_month, end_month, range_mode, created_at
                     FROM query_history
                     WHERE field = 'caseNo' AND value = ?1
                     ORDER BY created_at DESC, id DESC
                     LIMIT 1",
                    params![value],
                    map_query_history_row,
                )
                .optional()
                .map_err(|e| format!("检查重复查询历史失败：{e}"))?;
            ("", "", false, found)
        } else if !range_mode {
            let found = tx
                .query_row(
                    "SELECT id, field, value, start_month, end_month, range_mode, created_at
                     FROM query_history
                     WHERE field = ?1 AND value = ?2 AND start_month = ?3 AND range_mode = 0
                     ORDER BY created_at DESC, id DESC
                     LIMIT 1",
                    params![field, value, start_month],
                    map_query_history_row,
                )
                .optional()
                .map_err(|e| format!("检查重复查询历史失败：{e}"))?;
            (start_month, start_month, false, found)
        } else {
            let found = tx
                .query_row(
                    "SELECT id, field, value, start_month, end_month, range_mode, created_at
                     FROM query_history
                     WHERE field = ?1 AND value = ?2 AND start_month = ?3 AND end_month = ?4 AND range_mode = 1
                     ORDER BY created_at DESC, id DESC
                     LIMIT 1",
                    params![field, value, start_month, end_month],
                    map_query_history_row,
                )
                .optional()
                .map_err(|e| format!("检查重复查询历史失败：{e}"))?;
            (start_month, end_month, true, found)
        };

        if let Some(entry) = existing {
            return Ok(entry);
        }

        let created_at = now_iso();
        tx.execute(
            "INSERT INTO query_history (field, value, start_month, end_month, range_mode, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                field,
                value,
                norm_start,
                norm_end,
                if norm_range { 1 } else { 0 },
                created_at
            ],
        )
        .map_err(|e| format!("写入查询历史失败：{e}"))?;
        let id = tx.last_insert_rowid();

        tx.execute(
            "DELETE FROM query_history
             WHERE id NOT IN (
               SELECT id FROM query_history ORDER BY created_at DESC, id DESC LIMIT ?1
             )",
            params![MAX_QUERY_HISTORY],
        )
        .map_err(|e| format!("裁剪查询历史失败：{e}"))?;

        tx.commit()
            .map_err(|e| format!("提交查询历史事务失败：{e}"))?;

        Ok(QueryHistoryEntry {
            id,
            field: field.to_string(),
            value: value.to_string(),
            start_month: norm_start.to_string(),
            end_month: norm_end.to_string(),
            range_mode: norm_range,
            created_at,
        })
    }

    #[cfg(test)]
    pub(crate) fn insert_query_history_raw(
        &self,
        field: &str,
        value: &str,
        start_month: &str,
        end_month: &str,
        range_mode: bool,
        created_at: &str,
    ) -> Result<QueryHistoryEntry, String> {
        self.conn
            .execute(
                "INSERT INTO query_history (field, value, start_month, end_month, range_mode, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    field,
                    value,
                    start_month,
                    end_month,
                    if range_mode { 1 } else { 0 },
                    created_at
                ],
            )
            .map_err(|e| format!("写入查询历史失败：{e}"))?;

        let id = self.conn.last_insert_rowid();
        Ok(QueryHistoryEntry {
            id,
            field: field.to_string(),
            value: value.to_string(),
            start_month: start_month.to_string(),
            end_month: end_month.to_string(),
            range_mode,
            created_at: created_at.to_string(),
        })
    }

    /// 严格按首次插入时间倒排（`ORDER BY created_at DESC, id DESC`）返回查询历史。
    pub fn list_query_history(&self, limit: usize) -> Result<Vec<QueryHistoryEntry>, String> {
        let cap = clamp_limit(limit, 50);
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, field, value, start_month, end_month, range_mode, created_at
                 FROM query_history ORDER BY created_at DESC, id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备查询历史语句失败：{e}"))?;
        let rows = stmt
            .query_map(params![cap], map_query_history_row)
            .map_err(|e| format!("读取查询历史失败：{e}"))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| format!("解析查询历史失败：{e}"))?);
        }
        Ok(list)
    }

    pub fn delete_query_history(&self, id: Option<i64>) -> Result<(), String> {
        match id {
            Some(row_id) => {
                self.conn
                    .execute("DELETE FROM query_history WHERE id = ?1", params![row_id])
                    .map_err(|e| format!("删除查询历史失败：{e}"))?;
            }
            None => {
                self.conn
                    .execute("DELETE FROM query_history", [])
                    .map_err(|e| format!("清空查询历史失败：{e}"))?;
            }
        }
        let _ = self.set_meta("migrated_history_done", "1");
        Ok(())
    }

    fn insert_api_log_row(&self, entry: &NewApiLog, created_at: &str) -> Result<i64, String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("开启接口日志写入事务失败：{e}"))?;
        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO api_logs
                     (created_at, env_name, label, method, url, content_type, request_body, status, state, duration_ms, response_body)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                )
                .map_err(|e| format!("准备写入接口日志失败：{e}"))?;
            stmt.execute(params![
                created_at,
                entry.env_name,
                entry.label,
                entry.method,
                entry.url,
                entry.content_type,
                entry.request_body,
                entry.status.map(|s| s as i64),
                entry.state,
                entry.duration_ms,
                entry.response_body,
            ])
            .map_err(|e| format!("写入接口日志失败：{e}"))?;
        }

        let id = tx.last_insert_rowid();
        // 基于 rowid B-Tree 直接范围裁剪，并与 INSERT 合并单次事务减少 WAL 写放大。
        if let Ok(mut prune) = tx.prepare_cached(
            "DELETE FROM api_logs
             WHERE id <= (SELECT id FROM api_logs ORDER BY id DESC LIMIT 1 OFFSET ?1)",
        ) {
            let _ = prune.execute(params![MAX_API_LOGS]);
        }
        tx.commit()
            .map_err(|e| format!("提交接口日志写入事务失败：{e}"))?;
        Ok(id)
    }

    /// 仅落库接口日志并返回自增 ID，避免不需要返回值时重复克隆请求/响应体。
    pub fn record_api_log_row(&self, entry: &NewApiLog) -> Result<i64, String> {
        let created_at = now_iso();
        self.insert_api_log_row(entry, &created_at)
    }

    pub fn insert_api_log(&self, entry: &NewApiLog) -> Result<ApiLogEntry, String> {
        let created_at = now_iso();
        let id = self.insert_api_log_row(entry, &created_at)?;

        Ok(ApiLogEntry {
            id,
            created_at,
            env_name: entry.env_name.clone(),
            label: entry.label.clone(),
            method: entry.method.clone(),
            url: entry.url.clone(),
            content_type: entry.content_type.clone(),
            request_body: entry.request_body.clone(),
            status: entry.status,
            state: entry.state.clone(),
            duration_ms: entry.duration_ms,
            response_body: entry.response_body.clone(),
            body_omitted: false,
        })
    }

    pub fn list_api_logs(&self, limit: usize) -> Result<Vec<ApiLogEntry>, String> {
        let cap = clamp_limit(limit, 200);
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, label, method, url, content_type,
                        request_body, status, state, duration_ms, response_body
                 FROM api_logs ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备接口日志查询失败：{e}"))?;

        let rows = stmt
            .query_map(params![cap], |row| {
                let status_raw: Option<i64> = row.get(8)?;
                Ok(ApiLogEntry {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    env_name: row.get(2)?,
                    label: row.get(3)?,
                    method: row.get(4)?,
                    url: row.get(5)?,
                    content_type: row.get(6)?,
                    request_body: row.get(7)?,
                    status: status_raw.map(|v| v as u16),
                    state: row.get(9)?,
                    duration_ms: row.get(10)?,
                    response_body: row.get(11)?,
                    body_omitted: false,
                })
            })
            .map_err(|e| format!("读取接口日志失败：{e}"))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| format!("解析接口日志失败：{e}"))?);
        }
        Ok(list)
    }

    /// 查询轻量级接口日志列表摘要（不读取每行最大 64KB 的 `request_body` / `response_body` 溢出页，大幅降低 SQLite 读放大与跨 IPC JSON 体积）。
    pub fn list_api_log_summaries(&self, limit: usize) -> Result<Vec<ApiLogEntry>, String> {
        let cap = clamp_limit(limit, 120);
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, label, method, url, content_type,
                        status, state, duration_ms
                 FROM api_logs ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备接口日志摘要查询失败：{e}"))?;

        let rows = stmt
            .query_map(params![cap], |row| {
                let status_raw: Option<i64> = row.get(7)?;
                Ok(ApiLogEntry {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    env_name: row.get(2)?,
                    label: row.get(3)?,
                    method: row.get(4)?,
                    url: row.get(5)?,
                    content_type: row.get(6)?,
                    request_body: String::new(),
                    status: status_raw.map(|v| v as u16),
                    state: row.get(8)?,
                    duration_ms: row.get(9)?,
                    response_body: String::new(),
                    body_omitted: true,
                })
            })
            .map_err(|e| format!("读取接口日志摘要失败：{e}"))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| format!("解析接口日志摘要失败：{e}"))?);
        }
        Ok(list)
    }

    /// 按主键查询单条接口日志完整请求/响应正文。
    pub fn get_api_log_detail(&self, id: i64) -> Result<Option<ApiLogEntry>, String> {
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, label, method, url, content_type,
                        request_body, status, state, duration_ms, response_body
                 FROM api_logs WHERE id = ?1",
            )
            .map_err(|e| format!("准备接口日志详情查询失败：{e}"))?;

        stmt.query_row(params![id], |row| {
            let status_raw: Option<i64> = row.get(8)?;
            Ok(ApiLogEntry {
                id: row.get(0)?,
                created_at: row.get(1)?,
                env_name: row.get(2)?,
                label: row.get(3)?,
                method: row.get(4)?,
                url: row.get(5)?,
                content_type: row.get(6)?,
                request_body: row.get(7)?,
                status: status_raw.map(|v| v as u16),
                state: row.get(9)?,
                duration_ms: row.get(10)?,
                response_body: row.get(11)?,
                body_omitted: false,
            })
        })
        .optional()
        .map_err(|e| format!("读取接口日志详情失败：{e}"))
    }

    pub fn clear_api_logs(&self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM api_logs", [])
            .map_err(|e| format!("清空接口日志失败：{e}"))?;
        Ok(())
    }
}
