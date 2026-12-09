use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::client::{load_auth_context_async, post_json_logged, value_as_string};
use super::{
    ENDPOINT_BIZ_DOWNLOAD, ENDPOINT_INTER_RESULT_QUERY, ENDPOINT_WOBIZ_QUERY,
    ENDPOINT_WOPIC_QUERY, ENDPOINT_WOSIGN_QUERY, ENDPOINT_WO_QUERY,
};
use crate::db::Database;
use crate::models::{TableQueryRequest, WorkQueryRequest, WorkQueryResponse};

/// 跨月查询并发上限：复用 HTTP 连接池同时避免压垮内网后端。
const MAX_CONCURRENT_MONTH_QUERIES: usize = 4;

fn parse_year_month(text: &str) -> Result<(u32, u32), String> {
    let trimmed = text.trim();
    let bytes = trimmed.as_bytes();
    let (year_str, month_str) = if bytes.len() == 7
        && bytes[4] == b'-'
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
    {
        (&trimmed[0..4], &trimmed[5..7])
    } else if bytes.len() == 6 && bytes.iter().all(u8::is_ascii_digit) {
        (&trimmed[0..4], &trimmed[4..6])
    } else {
        return Err("月份格式应为 YYYY-MM，例如 2026-09".to_string());
    };
    let year: u32 = year_str
        .parse()
        .map_err(|_| "月份格式应为 YYYY-MM，例如 2026-09".to_string())?;
    let month: u32 = month_str
        .parse()
        .map_err(|_| "月份格式应为 YYYY-MM，例如 2026-09".to_string())?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) {
        return Err("月份格式应为 YYYY-MM，例如 2026-09".to_string());
    }
    Ok((year, month))
}

/// 1:1 对照 `lib/core/contracts.dart` 的 `queryBodies`。
pub fn build_work_query_bodies(req: &WorkQueryRequest) -> Result<Vec<Value>, String> {
    let value = req.value.trim();
    if value.is_empty() {
        return Err("请输入查询条件".to_string());
    }
    let field = req.field.trim();
    if field == "caseNo" {
        return Ok(vec![json!({ "caseNo": value })]);
    }
    if field != "phoneNo" && field != "sysAccept" {
        return Err("不支持的查询字段".to_string());
    }

    let start = req.start_month.trim();
    let last = if req.range_mode {
        req.end_month.trim()
    } else {
        start
    };
    let (sy, sm) = parse_year_month(start)?;
    let (ey, em) = parse_year_month(last)?;
    let from = sy * 12 + sm - 1;
    let to = ey * 12 + em - 1;
    if to < from {
        return Err("结束月份不能早于起始月份".to_string());
    }
    if to - from >= 12 {
        return Err("范围最多十二个月（含起止月份）".to_string());
    }

    let mut bodies = Vec::with_capacity((to - from + 1) as usize);
    for m in from..=to {
        let y = m / 12;
        let mo = m % 12 + 1;
        let op_month = format!("{y:04}{mo:02}");
        let mut obj = Map::with_capacity(2);
        obj.insert(field.to_string(), Value::String(value.to_string()));
        obj.insert("opMonth".to_string(), Value::String(op_month));
        bodies.push(Value::Object(obj));
    }
    Ok(bodies)
}

/// 1:1 对照 `lib/core/contracts.dart` 的 `tableQueryBody`。
pub fn build_table_query_endpoint_and_body(
    req: &TableQueryRequest,
) -> Result<(&'static str, Value), String> {
    let table = req.table.trim();
    let (endpoint, has_pic_seq) = match table {
        "woinfo" => (ENDPOINT_WO_QUERY, false),
        "wobizinfo" => (ENDPOINT_WOBIZ_QUERY, false),
        "wosigninfo" => (ENDPOINT_WOSIGN_QUERY, false),
        "wopicinfo" => (ENDPOINT_WOPIC_QUERY, true),
        "interResult" => (ENDPOINT_INTER_RESULT_QUERY, false),
        _ => return Err(format!("不支持的查询表：{table}")),
    };

    let case_no = req.case_no.as_deref().unwrap_or("").trim();
    let sys_accept = req.sys_accept.as_deref().unwrap_or("").trim();
    let pic_seq = req.pic_seq.as_deref().unwrap_or("").trim();
    let op_month = req.op_month.as_deref().unwrap_or("").trim();
    let inter_url = req.inter_url.as_deref().unwrap_or("").trim();
    let ret_code = req.ret_code.as_deref().unwrap_or("").trim();

    if table == "interResult" && case_no.is_empty() && sys_accept.is_empty() {
        return Err("接口结果查询请填写单据号或受理流水，避免整月查询".to_string());
    }
    if table != "interResult" && (!inter_url.is_empty() || !ret_code.is_empty()) {
        return Err("接口标识和返回码仅适用于接口结果表".to_string());
    }
    if !pic_seq.is_empty() && !has_pic_seq {
        return Err("picSeq 受理流水仅适用于图片表".to_string());
    }
    if has_pic_seq && !pic_seq.is_empty() && !sys_accept.is_empty() && pic_seq != sys_accept {
        return Err("图片表的受理流水条件不一致".to_string());
    }

    let acceptance = if has_pic_seq && !pic_seq.is_empty() {
        pic_seq
    } else {
        sys_accept
    };
    if case_no.is_empty() && acceptance.is_empty() && op_month.is_empty() {
        return Err("请至少填写一个查询条件".to_string());
    }
    if case_no.is_empty() && !acceptance.is_empty() && op_month.is_empty() {
        return Err("按受理流水查询请选择业务月份".to_string());
    }

    let mut body = Map::new();
    if !inter_url.is_empty() {
        body.insert("interUrl".to_string(), Value::String(inter_url.to_string()));
    }
    if !ret_code.is_empty() {
        body.insert("retCode".to_string(), Value::String(ret_code.to_string()));
    }
    if !case_no.is_empty() {
        body.insert("caseNo".to_string(), Value::String(case_no.to_string()));
    }
    if !acceptance.is_empty() {
        let key = if has_pic_seq { "picSeq" } else { "sysAccept" };
        body.insert(key.to_string(), Value::String(acceptance.to_string()));
    }
    if !op_month.is_empty() {
        let (y, m) = parse_year_month(op_month)?;
        body.insert("opMonth".to_string(), Value::String(format!("{y:04}{m:02}")));
    }

    Ok((endpoint, Value::Object(body)))
}

fn parse_records_array(bytes: &[u8]) -> Result<Vec<Value>, String> {
    let val: Value = serde_json::from_slice(bytes)
        .map_err(|_| "接口未返回预期数组，请查看接口记录".to_string())?;
    match val {
        Value::Array(items) => {
            if items.iter().any(|item| !item.is_object()) {
                return Err("接口未返回预期数组，请查看接口记录".to_string());
            }
            Ok(items)
        }
        _ => Err("接口未返回预期数组，请查看接口记录".to_string()),
    }
}

/// 按单据号 / 手机号 / 受理流水（含跨月范围）查询工单列表，并按 `record_history` 开关决定是否记录手工查询历史。
pub async fn query_works(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &WorkQueryRequest,
) -> Result<WorkQueryResponse, String> {
    let bodies = build_work_query_bodies(req)?;
    let auth = load_auth_context_async(db).await?;

    // 仅在手工查询（record_history 默认为 true）时异步并发持久化查询历史，既不阻塞 HTTP 发包，
    // 又避免批量自动修复流水线（record_history = Some(false)）冲毁手工历史或争抢全局 DB 锁。
    let history_handle = if req.record_history.unwrap_or(true) {
        let db_hist = Arc::clone(db);
        let field = req.field.trim().to_string();
        let value = req.value.trim().to_string();
        let start_month = req.start_month.trim().to_string();
        let end_month = req.end_month.trim().to_string();
        let range_mode = req.range_mode;
        Some(tokio::task::spawn_blocking(move || {
            if let Ok(guard) = db_hist.lock() {
                let _ = guard.add_query_history(
                    &field,
                    &value,
                    &start_month,
                    &end_month,
                    range_mode,
                );
            }
        }))
    } else {
        None
    };

    let total_months = bodies.len();
    let mut works: Vec<Value> = Vec::new();
    let mut seen_case_nos: HashSet<String> = HashSet::new();
    let mut failures: Vec<String> = Vec::new();

    if total_months == 1 {
        let body = &bodies[0];
        let month_label = body
            .get("opMonth")
            .and_then(|v| v.as_str())
            .unwrap_or("单据号");
        match post_json_logged(db, client, &auth, ENDPOINT_WO_QUERY, body).await {
            Ok(bytes) => match parse_records_array(bytes.as_ref()) {
                Ok(rows) => merge_work_rows(rows, &mut seen_case_nos, &mut works),
                Err(e) => failures.push(format!("{month_label}：{e}")),
            },
            Err(e) => failures.push(format!("{month_label}：{e}")),
        }
    } else {
        // 多月查询有界并发（最多 4 路）复用 Keep-Alive 连接池，最后按原始月份顺序归并去重保证输出稳定。
        let auth_shared = Arc::new(auth);
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_MONTH_QUERIES));
        let mut join_set: JoinSet<(usize, String, Result<Vec<Value>, String>)> = JoinSet::new();

        for (idx, body) in bodies.into_iter().enumerate() {
            let db_cloned = Arc::clone(db);
            let client_cloned = client.clone();
            let auth_cloned = Arc::clone(&auth_shared);
            let sem_cloned = Arc::clone(&semaphore);
            let month_label = body
                .get("opMonth")
                .and_then(|v| v.as_str())
                .unwrap_or("单据号")
                .to_string();

            join_set.spawn(async move {
                let _permit = sem_cloned.acquire_owned().await;
                let res = match post_json_logged(
                    &db_cloned,
                    &client_cloned,
                    &auth_cloned,
                    ENDPOINT_WO_QUERY,
                    &body,
                )
                .await
                {
                    Ok(bytes) => parse_records_array(bytes.as_ref()),
                    Err(e) => Err(e),
                };
                (idx, month_label, res)
            });
        }

        let mut ordered: Vec<(usize, String, Result<Vec<Value>, String>)> =
            Vec::with_capacity(total_months);
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(item) => ordered.push(item),
                Err(err) => failures.push(format!("跨月查询任务异常：{err}")),
            }
        }
        ordered.sort_by_key(|(idx, _, _)| *idx);

        for (_, month_label, res) in ordered {
            match res {
                Ok(rows) => merge_work_rows(rows, &mut seen_case_nos, &mut works),
                Err(e) => failures.push(format!("{month_label}：{e}")),
            }
        }
    }

    if let Some(handle) = history_handle {
        let _ = handle.await;
    }

    Ok(WorkQueryResponse {
        works,
        failures,
        total_months,
    })
}

fn merge_work_rows(rows: Vec<Value>, seen_case_nos: &mut HashSet<String>, works: &mut Vec<Value>) {
    for row in rows {
        let key = row
            .get("caseNo")
            .and_then(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .unwrap_or_default();
        if key.is_empty() || seen_case_nos.insert(key) {
            works.push(row);
        }
    }
}

/// 查询工单关联记录（报文 / 签字 / 图片）。
pub async fn query_work_linked(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    category: &str,
    case_no: &str,
    op_month: Option<&str>,
) -> Result<Vec<Value>, String> {
    let endpoint = match category.trim() {
        "work" => ENDPOINT_WO_QUERY,
        "message" => ENDPOINT_WOBIZ_QUERY,
        "sign" => ENDPOINT_WOSIGN_QUERY,
        "picture" => ENDPOINT_WOPIC_QUERY,
        other => return Err(format!("不支持的关联类别：{other}")),
    };
    let case_no = case_no.trim();
    if case_no.is_empty() {
        return Err("工单缺少单据号，无法查询关联记录".to_string());
    }
    let auth = load_auth_context_async(db).await?;

    let mut body = Map::with_capacity(2);
    body.insert("caseNo".to_string(), Value::String(case_no.to_string()));
    if let Some(raw_month) = op_month {
        let trimmed = raw_month.trim();
        if !trimmed.is_empty() {
            let normalized = if trimmed.len() == 7 && trimmed.as_bytes()[4] == b'-' {
                trimmed.replace('-', "")
            } else {
                trimmed.to_string()
            };
            body.insert("opMonth".to_string(), Value::String(normalized));
        }
    }

    let bytes = post_json_logged(db, client, &auth, endpoint, &Value::Object(body)).await?;
    parse_records_array(bytes.as_ref())
}

/// 五表通用条件查询（WO_INFO / WO_BIZ_INFO / WO_SIGN_INFO / WO_PIC_INFO / SYS_INTER_RESULT）。
pub async fn query_table(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &TableQueryRequest,
) -> Result<Vec<Value>, String> {
    let (endpoint, body) = build_table_query_endpoint_and_body(req)?;
    let auth = load_auth_context_async(db).await?;
    let bytes = post_json_logged(db, client, &auth, endpoint, &body).await?;
    parse_records_array(bytes.as_ref())
}

fn is_biz_envelope(map: &Map<String, Value>) -> bool {
    map.contains_key("result")
        && map.contains_key("data")
        && (map.contains_key("desc") || map.contains_key("details"))
}

/// 1:1 移植 `lib/core/maintenance_controller.dart` `downloadFullBiz` 中的多层 `{result, data}` 信封递归还原。
pub fn unwrap_full_biz_response(bytes: &[u8]) -> Result<String, String> {
    let decoded: Value = serde_json::from_slice(bytes)
        .map_err(|_| "全量报文接口未返回预期 JSON，请查看接口记录".to_string())?;
    let mut obj = match decoded {
        Value::Object(map) => map,
        _ => return Err("全量报文接口未返回预期 JSON，请查看接口记录".to_string()),
    };

    if value_as_string(obj.get("result")) != "0" {
        let desc = value_as_string(obj.get("desc"));
        let reason = if desc.is_empty() {
            "服务端未说明原因".to_string()
        } else {
            desc
        };
        return Err(format!("下载全量报文失败：{reason}"));
    }

    // 原地移出 `data`，避免对大型嵌套报文树反复 `.clone()`。
    let mut content = obj.remove("data").unwrap_or(Value::Null);
    loop {
        match content {
            Value::String(s) => {
                let text = s.trim();
                if !text.starts_with('{') && !text.starts_with('[') && !text.starts_with('"') {
                    content = Value::String(s);
                    break;
                }
                match serde_json::from_str::<Value>(text) {
                    Ok(next) => {
                        content = next;
                        continue;
                    }
                    Err(_) => {
                        content = Value::String(s);
                        break;
                    }
                }
            }
            Value::Object(mut map) if is_biz_envelope(&map) => {
                content = map.remove("data").unwrap_or(Value::Null);
                continue;
            }
            other => {
                content = other;
                break;
            }
        }
    }

    if content.is_null() {
        return Err("服务端返回的全量报文为空".to_string());
    }
    let data = match content {
        Value::String(s) => s,
        other => serde_json::to_string(&other).map_err(|e| format!("序列化全量报文失败：{e}"))?,
    };
    if data.is_empty() {
        return Err("服务端返回的全量报文为空".to_string());
    }
    Ok(data)
}

/// 下载全量报文（POST `/agapi/biz/downloadBiz`）。
pub async fn download_full_biz(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    case_no: &str,
) -> Result<String, String> {
    let case_no = case_no.trim();
    if case_no.is_empty() {
        return Err("请先选择一份工单，再下载全量报文".to_string());
    }
    let auth = load_auth_context_async(db).await?;
    let bytes = post_json_logged(
        db,
        client,
        &auth,
        ENDPOINT_BIZ_DOWNLOAD,
        &json!({ "caseNo": case_no }),
    )
    .await?;
    let raw = bytes.as_ref().to_vec();
    tokio::task::spawn_blocking(move || unwrap_full_biz_response(&raw))
        .await
        .map_err(|e| format!("解析全量报文线程异常：{e}"))?
}
