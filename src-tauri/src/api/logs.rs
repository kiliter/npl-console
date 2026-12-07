use std::sync::{Arc, Mutex};
use std::time::Instant;

use reqwest::header::CONTENT_TYPE;
use serde_json::{json, Map, Value};
use url::Url;

use super::client::{
    load_auth_context_async, record_post_log_async, truncate_log_bytes, value_as_string,
    AuthContext,
};
use super::ENDPOINT_LOG_LIST;
use crate::db::Database;
use crate::models::{ConnectionSettings, LogFileEntry, LogInstanceEntry};

pub use super::log_download::download_log_file;

const LARGE_LOG_LIST_SUMMARY_BYTES: usize = 64 * 1024;
const LOG_CENTERS: [&str; 2] = ["N", "Y"];

pub(crate) fn log_app_label_and_base_url(
    settings: &ConnectionSettings,
    app: &str,
) -> Result<(&'static str, String), String> {
    match app.trim() {
        "server" => Ok(("服务", settings.current_base_url()?)),
        "web" => Ok(("web", settings.current_web_base_url()?)),
        other => Err(format!("不支持的日志应用类型：{other}")),
    }
}

pub(crate) fn base_name(path: &str) -> String {
    match path.rfind('/') {
        Some(idx) => path[idx + 1..].to_string(),
        None => path.to_string(),
    }
}

fn extract_host(instance: &str) -> String {
    let text = instance.trim();
    if text.is_empty() {
        return String::new();
    }
    if text.starts_with('[') {
        if let Some(end) = text.find(']') {
            if end > 1 {
                return text[1..end].to_string();
            }
        }
        return text.to_string();
    }
    if let Some(colon) = text.rfind(':') {
        if colon > 0 && text.find(':') == Some(colon) {
            return text[..colon].to_string();
        }
    }
    text.to_string()
}

fn parse_log_file_entry(em: &Map<String, Value>) -> LogFileEntry {
    let path = value_as_string(em.get("path"));
    let name = base_name(&path);
    let entry_type = value_as_string(em.get("type"));
    let is_dir = entry_type == "DIR";
    let size = em
        .get("size")
        .and_then(|v| v.as_u64().or_else(|| v.as_i64().map(|n| n.max(0) as u64)))
        .unwrap_or(0);
    LogFileEntry {
        path,
        name,
        entry_type,
        is_dir,
        size,
        last_modified: value_as_string(em.get("lastModified")),
        file_key: value_as_string(em.get("fileKey")),
    }
}

pub(crate) fn parse_log_list_payload(
    bytes: &[u8],
    status_code: u16,
    app_label: &str,
    center_flag: &str,
) -> Result<Vec<LogInstanceEntry>, String> {
    let center_prefix = if center_flag.is_empty() {
        String::new()
    } else {
        format!("中心 {center_flag} ")
    };
    let non_json_err = || {
        format!(
            "{center_prefix}{app_label}日志接口未返回 JSON（HTTP {status_code}），请检查{app_label}地址是否正确"
        )
    };

    let decoded: Value = serde_json::from_slice(bytes).map_err(|_| non_json_err())?;
    let obj = decoded.as_object().ok_or_else(non_json_err)?;

    if status_code != 200 || value_as_string(obj.get("resultCode")) != "0" {
        let desc = value_as_string(obj.get("resultDesc"));
        let reason = if desc.is_empty() {
            format!("HTTP {status_code}")
        } else {
            desc
        };
        return Err(format!("{center_prefix}{app_label}日志列表查询失败：{reason}"));
    }

    let mut instances = Vec::new();
    if let Some(Value::Array(list)) = obj.get("instances") {
        instances.reserve(list.len());
        let center_label = if center_flag.is_empty() {
            String::new()
        } else {
            format!("中心 {center_flag}")
        };
        for item in list {
            let Some(m) = item.as_object() else { continue };
            let instance = value_as_string(m.get("instance"));
            let host = extract_host(&instance);
            let pod = value_as_string(m.get("pod"));
            let status = value_as_string(m.get("status"));
            let message = value_as_string(m.get("message"));
            let ok = status == "OK";
            let title = if pod.is_empty() {
                instance.clone()
            } else {
                pod.clone()
            };
            let display_title = if center_flag.is_empty() || title == center_label {
                title.clone()
            } else {
                format!("{center_label} · {title}")
            };
            let unique_key = format!("{center_flag}|{instance}");
            let entries = m
                .get("entries")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|raw| raw.as_object())
                        .map(parse_log_file_entry)
                        .collect()
                })
                .unwrap_or_default();

            instances.push(LogInstanceEntry {
                instance,
                host,
                pod,
                status,
                message,
                title,
                center_flag: center_flag.to_string(),
                ok,
                unique_key,
                display_title,
                entries,
            });
        }
    }

    Ok(instances)
}

fn center_error_instance(center_flag: &str, message: String) -> LogInstanceEntry {
    let label = format!("中心 {center_flag}");
    let instance = format!("center-{center_flag}");
    LogInstanceEntry {
        unique_key: format!("{center_flag}|{instance}"),
        display_title: label.clone(),
        instance,
        host: String::new(),
        pod: label.clone(),
        status: "FAIL".to_string(),
        message,
        title: label,
        center_flag: center_flag.to_string(),
        ok: false,
        entries: Vec::new(),
    }
}

pub(crate) async fn list_log_center(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    auth: &AuthContext,
    app_label: &str,
    app_base_url: &str,
    dir: &str,
    center_flag: &str,
) -> Result<Vec<LogInstanceEntry>, String> {
    let mut url = Url::parse(&format!(
        "{}{}",
        app_base_url.trim_end_matches('/'),
        ENDPOINT_LOG_LIST
    ))
    .map_err(|e| format!("构造日志列表地址失败：{e}"))?;
    if !center_flag.is_empty() {
        url.query_pairs_mut().append_pair("centerflag", center_flag);
    }
    let url_str = url.to_string();
    let payload = json!({ "dir": dir }).to_string();
    let started = Instant::now();

    let send_result = client
        .post(url)
        .header(CONTENT_TYPE, "application/json")
        .header("kkk", &auth.token)
        .header("agAuthorization", &auth.token)
        .body(payload.clone())
        .send()
        .await;

    match send_result {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => {
                    let duration_ms = started.elapsed().as_millis() as i64;
                    let err_msg = format!("读取日志列表响应失败：{e}");
                    record_post_log_async(
                        db,
                        &auth.env_name,
                        url_str,
                        "application/json",
                        payload,
                        Some(status),
                        false,
                        duration_ms,
                        err_msg.clone(),
                    )
                    .await;
                    return Err(err_msg);
                }
            };
            let duration_ms = started.elapsed().as_millis() as i64;
            let ok = status == 200;
            let log_response = if ok && bytes.len() >= LARGE_LOG_LIST_SUMMARY_BYTES {
                format!(
                    "日志列表响应 · {:.1} KB（已解析，跳过整段落盘以避免卡顿）",
                    bytes.len() as f64 / 1024.0
                )
            } else {
                truncate_log_bytes(&bytes)
            };
            record_post_log_async(
                db,
                &auth.env_name,
                url_str,
                "application/json",
                payload,
                Some(status),
                ok,
                duration_ms,
                log_response,
            )
            .await;
            let app_label_owned = app_label.to_string();
            let center_owned = center_flag.to_string();
            tokio::task::spawn_blocking(move || {
                parse_log_list_payload(&bytes, status, &app_label_owned, &center_owned)
            })
            .await
            .map_err(|e| format!("解析日志列表线程异常：{e}"))?
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i64;
            let err_msg = format!("中心 {center_flag} 请求失败：{err}");
            record_post_log_async(
                db,
                &auth.env_name,
                url_str,
                "application/json",
                payload,
                None,
                false,
                duration_ms,
                err_msg.clone(),
            )
            .await;
            Err(err_msg)
        }
    }
}

/// 并发拉取双中心（`centerflag=N` 与 `centerflag=Y`）日志目录列表并合并。
pub async fn list_log_files(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    app: &str,
    dir: &str,
) -> Result<Vec<LogInstanceEntry>, String> {
    let auth = load_auth_context_async(db).await?;
    let (app_label, app_base_url) = log_app_label_and_base_url(&auth.settings, app)?;

    let (res_n, res_y) = tokio::join!(
        list_log_center(db, client, &auth, app_label, &app_base_url, dir, LOG_CENTERS[0]),
        list_log_center(db, client, &auth, app_label, &app_base_url, dir, LOG_CENTERS[1]),
    );

    if let (Err(err_n), Err(err_y)) = (&res_n, &res_y) {
        return Err(if err_n == err_y {
            err_n.clone()
        } else {
            format!("{err_n}\n{err_y}")
        });
    }

    let mut merged = Vec::new();
    match res_n {
        Ok(list) => merged.extend(list),
        Err(err) => merged.push(center_error_instance(LOG_CENTERS[0], err)),
    }
    match res_y {
        Ok(list) => merged.extend(list),
        Err(err) => merged.push(center_error_instance(LOG_CENTERS[1], err)),
    }
    Ok(merged)
}
