use std::collections::HashMap;

use rusqlite::{params, params_from_iter};

use super::{clamp_limit, now_iso, Database, NewReuploadRecord};
use crate::models::{
    BatchRunItemRecord, BatchRunSummary, CertBatchRunItemRecord, CertBatchRunSummary,
    ReuploadHistoryEntry,
};

impl Database {
    pub fn insert_reupload_record(
        &self,
        entry: &NewReuploadRecord,
    ) -> Result<ReuploadHistoryEntry, String> {
        let created_at = now_iso();
        {
            let mut stmt = self
                .conn
                .prepare_cached(
                    "INSERT INTO reupload_history
                     (created_at, env_name, request_url, crm_id, pic_seq, region, cust_type, sign_type,
                      pic_md5, source_label, image_size, status_code, success, message, response_detail, duration_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                )
                .map_err(|e| format!("准备写入补传流水失败：{e}"))?;
            stmt.execute(params![
                created_at,
                entry.env_name,
                entry.request_url,
                entry.crm_id,
                entry.pic_seq,
                entry.region,
                entry.cust_type,
                entry.sign_type,
                entry.pic_md5,
                entry.source_label,
                entry.image_size,
                entry.status_code as i64,
                if entry.success { 1 } else { 0 },
                entry.message,
                entry.response_detail,
                entry.duration_ms,
            ])
            .map_err(|e| format!("写入补传流水失败：{e}"))?;
        }

        let id = self.conn.last_insert_rowid();
        Ok(ReuploadHistoryEntry {
            id,
            created_at,
            env_name: entry.env_name.clone(),
            request_url: entry.request_url.clone(),
            crm_id: entry.crm_id.clone(),
            pic_seq: entry.pic_seq.clone(),
            region: entry.region.clone(),
            cust_type: entry.cust_type.clone(),
            sign_type: entry.sign_type.clone(),
            pic_md5: entry.pic_md5.clone(),
            source_label: entry.source_label.clone(),
            image_size: entry.image_size,
            status_code: entry.status_code,
            success: entry.success,
            message: entry.message.clone(),
            response_detail: entry.response_detail.clone(),
            duration_ms: entry.duration_ms,
        })
    }

    pub fn list_reupload_history(
        &self,
        limit: usize,
    ) -> Result<Vec<ReuploadHistoryEntry>, String> {
        let cap = clamp_limit(limit, 100);
        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, request_url, crm_id, pic_seq, region,
                        cust_type, sign_type, pic_md5, source_label, image_size,
                        status_code, success, message, response_detail, duration_ms
                 FROM reupload_history ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备补传流水查询失败：{e}"))?;

        let rows = stmt
            .query_map(params![cap], |row| {
                Ok(ReuploadHistoryEntry {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    env_name: row.get(2)?,
                    request_url: row.get(3)?,
                    crm_id: row.get(4)?,
                    pic_seq: row.get(5)?,
                    region: row.get(6)?,
                    cust_type: row.get(7)?,
                    sign_type: row.get(8)?,
                    pic_md5: row.get(9)?,
                    source_label: row.get(10)?,
                    image_size: row.get(11)?,
                    status_code: row.get::<_, i64>(12)? as u16,
                    success: row.get::<_, i64>(13)? != 0,
                    message: row.get(14)?,
                    response_detail: row.get(15)?,
                    duration_ms: row.get(16)?,
                })
            })
            .map_err(|e| format!("读取补传流水失败：{e}"))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| format!("解析补传流水失败：{e}"))?);
        }
        Ok(list)
    }

    pub fn save_batch_run(
        &self,
        env_name: &str,
        total_orders: i64,
        repaired_count: i64,
        uploaded_count: i64,
        items: &[BatchRunItemRecord],
    ) -> Result<BatchRunSummary, String> {
        let created_at = now_iso();
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("开启批量修复批次事务失败：{e}"))?;

        tx.execute(
            "INSERT INTO batch_runs (created_at, env_name, total_orders, repaired_count, uploaded_count)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![created_at, env_name, total_orders, repaired_count, uploaded_count],
        )
        .map_err(|e| format!("保存批量修复批次失败：{e}"))?;

        let run_id = tx.last_insert_rowid();
        {
            let mut insert_item = tx
                .prepare_cached(
                    "INSERT INTO batch_items
                     (run_id, sort_order, order_no, status, old_case_no, new_case_no, summary)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(|e| format!("准备保存批量修复明细失败：{e}"))?;
            for (idx, item) in items.iter().enumerate() {
                insert_item
                    .execute(params![
                        run_id,
                        idx as i64,
                        item.order_no,
                        item.status,
                        item.old_case_no,
                        item.new_case_no,
                        item.summary,
                    ])
                    .map_err(|e| format!("保存批量修复明细失败：{e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("提交批量修复批次失败：{e}"))?;

        Ok(BatchRunSummary {
            id: run_id,
            created_at,
            env_name: env_name.to_string(),
            total_orders,
            repaired_count,
            uploaded_count,
            items: items.to_vec(),
        })
    }

    /// 批量拉取修复批次及其明细（合并拉取，消除 N+1 查询并分批规避 SQLite 变量上限）。
    pub fn list_batch_runs(&self, limit: usize) -> Result<Vec<BatchRunSummary>, String> {
        let cap = clamp_limit(limit, 50);
        let mut run_stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, total_orders, repaired_count, uploaded_count
                 FROM batch_runs ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备批量修复批次查询失败：{e}"))?;

        let run_rows = run_stmt
            .query_map(params![cap], |row| {
                Ok(BatchRunSummary {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    env_name: row.get(2)?,
                    total_orders: row.get(3)?,
                    repaired_count: row.get(4)?,
                    uploaded_count: row.get(5)?,
                    items: Vec::new(),
                })
            })
            .map_err(|e| format!("读取批量修复批次失败：{e}"))?;

        let mut runs = Vec::new();
        for row in run_rows {
            runs.push(row.map_err(|e| format!("解析批量修复批次失败：{e}"))?);
        }
        if runs.is_empty() {
            return Ok(runs);
        }

        let run_ids: Vec<i64> = runs.iter().map(|r| r.id).collect();
        let mut items_by_run = self.list_batch_items_for_runs(&run_ids)?;
        for run in &mut runs {
            if let Some(items) = items_by_run.remove(&run.id) {
                run.items = items;
            }
        }
        Ok(runs)
    }

    fn list_batch_items_for_runs(
        &self,
        run_ids: &[i64],
    ) -> Result<HashMap<i64, Vec<BatchRunItemRecord>>, String> {
        let mut grouped: HashMap<i64, Vec<BatchRunItemRecord>> =
            HashMap::with_capacity(run_ids.len());
        for chunk in run_ids.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(", ");
            let sql = format!(
                "SELECT run_id, order_no, status, old_case_no, new_case_no, summary
                 FROM batch_items
                 WHERE run_id IN ({placeholders})
                 ORDER BY run_id DESC, sort_order ASC, id ASC"
            );
            let mut stmt = self
                .conn
                .prepare(&sql)
                .map_err(|e| format!("准备批量修复明细查询失败：{e}"))?;

            let rows = stmt
                .query_map(params_from_iter(chunk.iter().copied()), |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        BatchRunItemRecord {
                            order_no: row.get(1)?,
                            status: row.get(2)?,
                            old_case_no: row.get(3)?,
                            new_case_no: row.get(4)?,
                            summary: row.get(5)?,
                        },
                    ))
                })
                .map_err(|e| format!("读取批量修复明细失败：{e}"))?;

            for item in rows {
                let (run_id, record) = item.map_err(|e| format!("解析批量修复明细失败：{e}"))?;
                grouped.entry(run_id).or_default().push(record);
            }
        }
        Ok(grouped)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_cert_batch_run(
        &self,
        env_name: &str,
        folder_path: &str,
        only_abnormal: bool,
        total_orders: i64,
        repaired_count: i64,
        uploaded_count: i64,
        items: &[CertBatchRunItemRecord],
    ) -> Result<CertBatchRunSummary, String> {
        let created_at = now_iso();
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("开启证件照批量修复批次事务失败：{e}"))?;

        tx.execute(
            "INSERT INTO cert_batch_runs
             (created_at, env_name, folder_path, only_abnormal, total_orders, repaired_count, uploaded_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                created_at,
                env_name,
                folder_path,
                if only_abnormal { 1 } else { 0 },
                total_orders,
                repaired_count,
                uploaded_count,
            ],
        )
        .map_err(|e| format!("保存证件照批量修复批次失败：{e}"))?;

        let run_id = tx.last_insert_rowid();
        {
            let mut insert_item = tx
                .prepare_cached(
                    "INSERT INTO cert_batch_items
                     (run_id, sort_order, order_no, status, case_no, pdf_object, pic_seq, pic_object, audit_status, summary)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                )
                .map_err(|e| format!("准备保存证件照批量修复明细失败：{e}"))?;
            for (idx, item) in items.iter().enumerate() {
                insert_item
                    .execute(params![
                        run_id,
                        idx as i64,
                        item.order_no,
                        item.status,
                        item.case_no,
                        item.pdf_object,
                        item.pic_seq,
                        item.pic_object,
                        item.audit_status,
                        item.summary,
                    ])
                    .map_err(|e| format!("保存证件照批量修复明细失败：{e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("提交证件照批量修复批次失败：{e}"))?;

        Ok(CertBatchRunSummary {
            id: run_id,
            created_at,
            env_name: env_name.to_string(),
            folder_path: folder_path.to_string(),
            only_abnormal,
            total_orders,
            repaired_count,
            uploaded_count,
            items: items.to_vec(),
        })
    }

    /// 批量拉取证件照修复批次及其明细（合并拉取，消除 N+1 查询并分批规避 SQLite 变量上限）。
    pub fn list_cert_batch_runs(&self, limit: usize) -> Result<Vec<CertBatchRunSummary>, String> {
        let cap = clamp_limit(limit, 50);
        let mut run_stmt = self
            .conn
            .prepare_cached(
                "SELECT id, created_at, env_name, folder_path, only_abnormal, total_orders, repaired_count, uploaded_count
                 FROM cert_batch_runs ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| format!("准备证件照批量修复批次查询失败：{e}"))?;

        let run_rows = run_stmt
            .query_map(params![cap], |row| {
                Ok(CertBatchRunSummary {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    env_name: row.get(2)?,
                    folder_path: row.get(3)?,
                    only_abnormal: row.get::<_, i64>(4)? != 0,
                    total_orders: row.get(5)?,
                    repaired_count: row.get(6)?,
                    uploaded_count: row.get(7)?,
                    items: Vec::new(),
                })
            })
            .map_err(|e| format!("读取证件照批量修复批次失败：{e}"))?;

        let mut runs = Vec::new();
        for row in run_rows {
            runs.push(row.map_err(|e| format!("解析证件照批量修复批次失败：{e}"))?);
        }
        if runs.is_empty() {
            return Ok(runs);
        }

        let run_ids: Vec<i64> = runs.iter().map(|r| r.id).collect();
        let mut items_by_run = self.list_cert_batch_items_for_runs(&run_ids)?;
        for run in &mut runs {
            if let Some(items) = items_by_run.remove(&run.id) {
                run.items = items;
            }
        }
        Ok(runs)
    }

    fn list_cert_batch_items_for_runs(
        &self,
        run_ids: &[i64],
    ) -> Result<HashMap<i64, Vec<CertBatchRunItemRecord>>, String> {
        let mut grouped: HashMap<i64, Vec<CertBatchRunItemRecord>> =
            HashMap::with_capacity(run_ids.len());
        for chunk in run_ids.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(", ");
            let sql = format!(
                "SELECT run_id, order_no, status, case_no, pdf_object, pic_seq, pic_object, audit_status, summary
                 FROM cert_batch_items
                 WHERE run_id IN ({placeholders})
                 ORDER BY run_id DESC, sort_order ASC, id ASC"
            );
            let mut stmt = self
                .conn
                .prepare(&sql)
                .map_err(|e| format!("准备证件照批量修复明细查询失败：{e}"))?;

            let rows = stmt
                .query_map(params_from_iter(chunk.iter().copied()), |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        CertBatchRunItemRecord {
                            order_no: row.get(1)?,
                            status: row.get(2)?,
                            case_no: row.get(3)?,
                            pdf_object: row.get(4)?,
                            pic_seq: row.get(5)?,
                            pic_object: row.get(6)?,
                            audit_status: row.get(7)?,
                            summary: row.get(8)?,
                        },
                    ))
                })
                .map_err(|e| format!("读取证件照批量修复明细失败：{e}"))?;

            for item in rows {
                let (run_id, record) =
                    item.map_err(|e| format!("解析证件照批量修复明细失败：{e}"))?;
                grouped.entry(run_id).or_default().push(record);
            }
        }
        Ok(grouped)
    }
}
