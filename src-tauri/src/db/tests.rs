use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use super::{Database, NewApiLog, NewReuploadRecord};
use crate::jks::import_key_bytes;
use crate::models::{BatchRunItemRecord, ConnectionSettings, EnvironmentConfig};

fn unique_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("npl_maintenance_test_{tag}_{nanos}"));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn migrates_legacy_flutter_config_idempotently_without_deleting_files() {
    let dir = unique_temp_dir("migrate");
    let jks_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("sample.jks");
    let key_material = import_key_bytes(
        &fs::read(&jks_path).unwrap(),
        "fixture-password",
        "",
        "",
    )
    .unwrap();

    let conn_file = dir.join("connection.json");
    fs::write(
        &conn_file,
        r#"{
          "environments": [
            {"name": "生产环境", "baseUrl": "https://prod.example.com/npl", "webBaseUrl": "https://prod-web.example.com"},
            {"name": "灰度环境", "baseUrl": "https://gray.example.com/npl", "webBaseUrl": ""}
          ],
          "active": 1,
          "bucket": "receipt250",
          "loginNo": "admin01",
          "channel": "az"
        }"#,
    )
    .unwrap();

    let key_file = dir.join("signing-key.json");
    fs::write(&key_file, key_material.to_secure_json().unwrap()).unwrap();

    let hist_file = dir.join("query_history_v1.json");
    fs::write(
        &hist_file,
        r#"[
          {"field": "phoneNo", "value": "13800138000", "start": "2026-11", "end": "2026-12", "range": true},
          {"field": "caseNo", "value": "CASE123", "start": "2026-10", "end": "2026-10", "range": false}
        ]"#,
    )
    .unwrap();

    let proxy_file = dir.join("github_proxy_v1.json");
    fs::write(&proxy_file, "https://ghproxy.example.com/").unwrap();

    let db_path = dir.join("npl-maintenance.db");
    let db = Database::open_at(&db_path).expect("open db");

    let report = db.migration_report();
    assert!(report.migrated_connection);
    assert!(report.migrated_key);
    assert_eq!(report.migrated_history_count, 2);
    assert!(report.migrated_proxy);

    // 旧文件必须保留
    assert!(conn_file.exists());
    assert!(key_file.exists());
    assert!(hist_file.exists());
    assert!(proxy_file.exists());

    let settings = db.get_settings().unwrap();
    assert_eq!(settings.environments.len(), 2);
    assert_eq!(settings.active, 1);
    assert_eq!(settings.environments[0].name, "生产环境");
    assert_eq!(settings.bucket, "receipt250");
    assert_eq!(settings.login_no, "admin01");
    assert_eq!(settings.channel, "az");
    assert_eq!(settings.github_proxy, "https://ghproxy.example.com/");

    let loaded_key = db.get_signing_key().unwrap().unwrap();
    assert_eq!(loaded_key, key_material);

    let history = db.list_query_history(20).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].value, "13800138000");
    assert_eq!(history[1].value, "CASE123");

    // 二次打开保持幂等，不重复写入历史
    drop(db);
    let db2 = Database::open_at(&db_path).expect("reopen db");
    assert_eq!(db2.list_query_history(20).unwrap().len(), 2);
    assert_eq!(db2.migration_report().migrated_history_count, 2);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn crud_operations_roundtrip() {
    let dir = unique_temp_dir("crud");
    let db = Database::open_at(dir.join("npl-maintenance.db")).unwrap();

    // settings + select_environment
    let saved = db
        .save_settings(&ConnectionSettings {
            environments: vec![
                EnvironmentConfig {
                    id: None,
                    name: "生产".into(),
                    base_url: "https://a.test".into(),
                    web_base_url: "https://a-web.test".into(),
                },
                EnvironmentConfig {
                    id: None,
                    name: "测试".into(),
                    base_url: "https://b.test".into(),
                    web_base_url: String::new(),
                },
            ],
            active: 0,
            bucket: String::new(),
            login_no: "u1".into(),
            channel: "c1".into(),
            theme: "glacier-mint".into(),
            github_proxy: String::new(),
        })
        .unwrap();
    assert_eq!(saved.active, 0);
    let switched = db.select_environment(1).unwrap();
    assert_eq!(switched.active, 1);
    assert!(db.select_environment(5).is_err());

    // query history
    let h1 = db
        .add_query_history("caseNo", "C001", "2026-12", "2026-12", false)
        .unwrap();
    let h2 = db
        .add_query_history("phoneNo", "13900000000", "2026-10", "2026-12", true)
        .unwrap();
    assert_eq!(db.list_query_history(10).unwrap().len(), 2);
    db.delete_query_history(Some(h1.id)).unwrap();
    let remaining = db.list_query_history(10).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, h2.id);

    // api logs
    let log = db
        .insert_api_log(&NewApiLog {
            env_name: "测试".into(),
            label: "工单信息查询".into(),
            method: "POST".into(),
            url: "https://b.test/api/wo/queryList".into(),
            content_type: "application/json".into(),
            request_body: r#"{"caseNo":"C001"}"#.into(),
            status: Some(200),
            state: "成功".into(),
            duration_ms: 42,
            response_body: r#"{"result":0}"#.into(),
        })
        .unwrap();
    assert_eq!(db.list_api_logs(10).unwrap()[0].id, log.id);
    db.clear_api_logs().unwrap();
    assert!(db.list_api_logs(10).unwrap().is_empty());

    // reupload history
    let rec = db
        .insert_reupload_record(&NewReuploadRecord {
            env_name: "测试".into(),
            request_url: "https://b.test/cmdjs00301/agapi/pic/save".into(),
            crm_id: "CRM1".into(),
            pic_seq: "PIC1".into(),
            region: "250".into(),
            cust_type: "3".into(),
            sign_type: "1".into(),
            pic_md5: "0123456789abcdef0123456789abcdef".into(),
            source_label: "本地图片".into(),
            image_size: 1234,
            status_code: 200,
            success: true,
            message: "补传成功".into(),
            response_detail: "HTTP 200".into(),
            duration_ms: 88,
        })
        .unwrap();
    assert_eq!(db.list_reupload_history(10).unwrap()[0].id, rec.id);

    // batch runs
    let run = db
        .save_batch_run(
            "测试",
            2,
            1,
            1,
            &[
                BatchRunItemRecord {
                    order_no: "ORD1".into(),
                    status: "uploaded".into(),
                    old_case_no: "OLD1".into(),
                    new_case_no: "NEW1".into(),
                    summary: "已补齐签字".into(),
                },
                BatchRunItemRecord {
                    order_no: "ORD2".into(),
                    status: "skipped".into(),
                    old_case_no: String::new(),
                    new_case_no: "NEW2".into(),
                    summary: "未发现缺失".into(),
                },
            ],
        )
        .unwrap();
    let runs = db.list_batch_runs(10).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run.id);
    assert_eq!(runs[0].items.len(), 2);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn query_history_deduplicates_without_updating_created_at_or_bumping_order() {
    let dir = unique_temp_dir("history_dedup");
    let db = Database::open_at(dir.join("npl-maintenance.db")).unwrap();

    // 使用递增的首次插入时间模拟三条按时间先后写入的历史记录
    let first = db
        .insert_query_history_raw(
            "caseNo",
            "CASE_OLD",
            "2026-10",
            "2026-10",
            false,
            "2026-12-01T08:00:00+00:00",
        )
        .unwrap();
    let second = db
        .insert_query_history_raw(
            "phoneNo",
            "13800138000",
            "2026-10",
            "2026-12",
            true,
            "2026-12-02T08:00:00+00:00",
        )
        .unwrap();
    let third = db
        .insert_query_history_raw(
            "sysAccept",
            "ACC_NEW",
            "2026-11",
            "2026-12",
            true,
            "2026-12-03T08:00:00+00:00",
        )
        .unwrap();

    let before = db.list_query_history(10).unwrap();
    assert_eq!(
        before.iter().map(|e| e.id).collect::<Vec<_>>(),
        vec![third.id, second.id, first.id]
    );

    // 重复查询第一条（含前后空格）：不新增行、不修改 created_at、不顶到顶部
    let repeated = db
        .add_query_history(" caseNo ", " CASE_OLD ", " 2026-10 ", " 2026-10 ", false)
        .unwrap();
    assert_eq!(repeated.id, first.id);
    assert_eq!(repeated.created_at, first.created_at);

    let after = db.list_query_history(10).unwrap();
    assert_eq!(after.len(), 3);
    assert_eq!(
        after.iter().map(|e| e.id).collect::<Vec<_>>(),
        vec![third.id, second.id, first.id]
    );
    assert_eq!(after[2].created_at, "2026-12-01T08:00:00+00:00");

    // 仅在条件不存在时才插入新记录并排在最前
    let fourth = db
        .add_query_history("caseNo", "CASE_BRAND_NEW", "2026-12", "2026-12", false)
        .unwrap();
    assert_ne!(fourth.id, first.id);
    let final_list = db.list_query_history(10).unwrap();
    assert_eq!(final_list.len(), 4);
    assert_eq!(
        final_list.iter().map(|e| e.id).collect::<Vec<_>>(),
        vec![fourth.id, third.id, second.id, first.id]
    );

    // 验证 list_query_history 严格按 created_at DESC, id DESC 排序
    let older_time_high_id = db
        .insert_query_history_raw(
            "caseNo",
            "CASE_BACKDATED",
            "2026-09",
            "2026-09",
            false,
            "2026-11-15T08:00:00+00:00",
        )
        .unwrap();
    let ordered = db.list_query_history(10).unwrap();
    assert_eq!(ordered.last().unwrap().id, older_time_high_id.id);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn query_history_normalizes_caseno_and_single_month_dedup() {
    let dir = unique_temp_dir("history_norm_dedup");
    let db = Database::open_at(dir.join("npl-maintenance.db")).unwrap();

    // 1. 兼容旧库中带月份/range_mode=true 的 caseNo 记录：后续无论传空月份或其它月份均命中旧记录，不重复插入、不改 created_at
    let legacy_case = db
        .insert_query_history_raw(
            "caseNo",
            "CASE_LEGACY",
            "2026-10",
            "2026-12",
            true,
            "2026-12-01T08:00:00+00:00",
        )
        .unwrap();
    let other_case = db
        .add_query_history("caseNo", "CASE_FRESH", "2026-12", "2026-12", true)
        .unwrap();
    // 新插入的 caseNo 必须规范化为空月份 + range_mode=false
    assert_eq!(other_case.start_month, "");
    assert_eq!(other_case.end_month, "");
    assert!(!other_case.range_mode);

    // 模拟单据修复页传空月份再次查询 CASE_LEGACY
    let from_editor = db
        .add_query_history("caseNo", "CASE_LEGACY", "", "", false)
        .unwrap();
    assert_eq!(from_editor.id, legacy_case.id);
    assert_eq!(from_editor.created_at, legacy_case.created_at);

    // 模拟切换月份后再查 CASE_LEGACY
    let from_other_month = db
        .add_query_history("caseNo", "CASE_LEGACY", "2027-01", "2027-01", false)
        .unwrap();
    assert_eq!(from_other_month.id, legacy_case.id);
    assert_eq!(from_other_month.created_at, legacy_case.created_at);

    // 顺序仍保持 [CASE_FRESH, CASE_LEGACY]，不新增行、不顶置
    let list_after_case = db.list_query_history(10).unwrap();
    assert_eq!(list_after_case.len(), 2);
    assert_eq!(list_after_case[0].id, other_case.id);
    assert_eq!(list_after_case[1].id, legacy_case.id);

    // 2. 非 caseNo 单月查询规范化 end_month = start_month 且忽略残留 end_month 去重
    let single = db
        .add_query_history("phoneNo", "13800138000", "2026-10", "2026-12", false)
        .unwrap();
    assert_eq!(single.start_month, "2026-10");
    assert_eq!(single.end_month, "2026-10");
    assert!(!single.range_mode);

    let single_again = db
        .add_query_history("phoneNo", "13800138000", "2026-10", "2026-10", false)
        .unwrap();
    assert_eq!(single_again.id, single.id);
    assert_eq!(single_again.created_at, single.created_at);

    // 跨月查询（range_mode=true）与单月查询互不冲突
    let range = db
        .add_query_history("phoneNo", "13800138000", "2026-10", "2026-12", true)
        .unwrap();
    assert_ne!(range.id, single.id);
    assert_eq!(range.start_month, "2026-10");
    assert_eq!(range.end_month, "2026-12");
    assert!(range.range_mode);

    assert_eq!(db.list_query_history(10).unwrap().len(), 4);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn batch_runs_grouped_without_n_plus_one_and_api_logs_pruned_at_cap() {
    let dir = unique_temp_dir("batch_and_log_prune");
    let db = Database::open_at(dir.join("npl-maintenance.db")).unwrap();

    // 写入 2 个批次，验证批量拉取按 run_id 正确分组且不串行混入
    let run1 = db
        .save_batch_run(
            "生产",
            2,
            1,
            1,
            &[
                BatchRunItemRecord {
                    order_no: "R1-A".into(),
                    status: "uploaded".into(),
                    old_case_no: "O1".into(),
                    new_case_no: "N1".into(),
                    summary: "ok".into(),
                },
                BatchRunItemRecord {
                    order_no: "R1-B".into(),
                    status: "skipped".into(),
                    old_case_no: String::new(),
                    new_case_no: "N2".into(),
                    summary: "skip".into(),
                },
            ],
        )
        .unwrap();
    let run2 = db
        .save_batch_run(
            "灰度",
            1,
            1,
            0,
            &[BatchRunItemRecord {
                order_no: "R2-A".into(),
                status: "repaired".into(),
                old_case_no: "O3".into(),
                new_case_no: "N3".into(),
                summary: "repaired".into(),
            }],
        )
        .unwrap();

    let runs = db.list_batch_runs(10).unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].id, run2.id);
    assert_eq!(runs[0].items.len(), 1);
    assert_eq!(runs[0].items[0].order_no, "R2-A");
    assert_eq!(runs[1].id, run1.id);
    assert_eq!(runs[1].items.len(), 2);
    assert_eq!(runs[1].items[0].order_no, "R1-A");
    assert_eq!(runs[1].items[1].order_no, "R1-B");

    // 写入超过 MAX_API_LOGS（500）条日志，验证 rowid 范围裁剪精确保留最新 500 条
    for i in 0..505 {
        db.record_api_log_row(&NewApiLog {
            env_name: "测试".into(),
            label: format!("req-{i}"),
            method: "POST".into(),
            url: "https://b.test/api/wo/queryList".into(),
            content_type: "application/json".into(),
            request_body: "{}".into(),
            status: Some(200),
            state: "成功".into(),
            duration_ms: 1,
            response_body: "[]".into(),
        })
        .unwrap();
    }
    let logs = db.list_api_logs(600).unwrap();
    assert_eq!(logs.len(), 500);
    assert_eq!(logs[0].label, "req-504");
    assert_eq!(logs[499].label, "req-5");

    // 验证超大 limit（含 usize::MAX）被安全钳制，不回绕为 SQLite LIMIT -1
    assert_eq!(db.list_api_logs(usize::MAX).unwrap().len(), 500);
    assert_eq!(db.list_batch_runs(usize::MAX).unwrap().len(), 2);
    assert!(db.list_query_history(usize::MAX).unwrap().is_empty());
    assert!(db.list_reupload_history(usize::MAX).unwrap().is_empty());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn migrates_legacy_files_with_windows_utf8_bom() {
    let dir = unique_temp_dir("migrate_bom");
    fs::write(
        dir.join("connection.json"),
        "\u{feff}{\"baseUrl\":\"https://bom.example.com/npl\",\"loginNo\":\"u1\",\"channel\":\"az\"}",
    )
    .unwrap();
    fs::write(
        dir.join("query_history_v1.json"),
        "\u{feff}[{\"field\":\"caseNo\",\"value\":\"BOM001\",\"start\":\"2026-12\",\"end\":\"2026-12\",\"range\":false}]",
    )
    .unwrap();
    fs::write(
        dir.join("github_proxy_v1.json"),
        "\u{feff}\"https://proxy.example.com/\"",
    )
    .unwrap();

    let db = Database::open_at(dir.join("npl-maintenance.db")).expect("open bom db");
    let report = db.migration_report();
    assert!(report.migrated_connection);
    assert_eq!(report.migrated_history_count, 1);
    assert!(report.migrated_proxy);

    let settings = db.get_settings().unwrap();
    assert_eq!(settings.environments.len(), 1);
    assert_eq!(settings.environments[0].base_url, "https://bom.example.com/npl");
    assert_eq!(settings.github_proxy, "https://proxy.example.com/");
    assert_eq!(db.list_query_history(10).unwrap()[0].value, "BOM001");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn api_log_summaries_omit_large_bodies_and_detail_fetches_by_id() {
    let dir = unique_temp_dir("api_log_summary_detail");
    let db = Database::open_at(dir.join("npl-maintenance.db")).unwrap();

    let large_req = "R".repeat(32_000);
    let large_resp = "S".repeat(48_000);
    let inserted = db
        .insert_api_log(&NewApiLog {
            env_name: "生产".into(),
            label: "OBS 文件读取".into(),
            method: "POST".into(),
            url: "https://prod.test/test/un_look".into(),
            content_type: "application/x-www-form-urlencoded".into(),
            request_body: large_req.clone(),
            status: Some(200),
            state: "成功".into(),
            duration_ms: 65,
            response_body: large_resp.clone(),
        })
        .unwrap();

    let summaries = db.list_api_log_summaries(10).unwrap();
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].id, inserted.id);
    assert!(summaries[0].body_omitted);
    assert!(summaries[0].request_body.is_empty());
    assert!(summaries[0].response_body.is_empty());

    let detail = db
        .get_api_log_detail(inserted.id)
        .unwrap()
        .expect("detail exists");
    assert!(!detail.body_omitted);
    assert_eq!(detail.request_body, large_req);
    assert_eq!(detail.response_body, large_resp);
    assert!(db.get_api_log_detail(inserted.id + 9999).unwrap().is_none());

    let _ = fs::remove_dir_all(&dir);
}
