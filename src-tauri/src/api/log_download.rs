use std::fs;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use reqwest::header::CONTENT_TYPE;
use serde_json::{json, Map, Value};
use url::Url;

use super::client::{
    default_downloads_dir, header_str, header_str_by_name, load_auth_context, record_post_log,
    sanitize_path_component, truncate_log_bytes, value_as_string,
};
use super::logs::{base_name, list_log_center, log_app_label_and_base_url};
use super::ENDPOINT_LOG_DOWNLOAD;
use crate::db::Database;
use crate::models::{LogDownloadRequest, LogDownloadResponse};

const MAX_LOG_RELOCATE: usize = 3;
const FORM_CONTENT_TYPE: &str = "application/x-www-form-urlencoded;charset=UTF-8";

fn resolve_log_target_path(
    save_path: Option<&str>,
    center_flag: &str,
    instance: &str,
    file_name: &str,
) -> PathBuf {
    if let Some(custom) = save_path.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    let prefix = if center_flag.is_empty() {
        sanitize_path_component(instance)
    } else {
        format!("中心{}_{}", center_flag, sanitize_path_component(instance))
    };
    default_downloads_dir().join(format!("{prefix}_{}", sanitize_path_component(file_name)))
}

fn build_download_chunk_url(
    base_download_url: &str,
    instance: &str,
    path: &str,
    offset: u64,
    file_key: &str,
    center_flag: &str,
) -> Result<(Url, String), String> {
    let mut url =
        Url::parse(base_download_url).map_err(|e| format!("构造日志下载地址失败：{e}"))?;
    let mut query_summary = Map::with_capacity(5);
    let offset_str = offset.to_string();
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("instance", instance);
        query_summary.insert("instance".to_string(), json!(instance));
        pairs.append_pair("path", path);
        query_summary.insert("path".to_string(), json!(path));
        pairs.append_pair("offset", &offset_str);
        query_summary.insert("offset".to_string(), json!(offset_str));
        if !file_key.is_empty() {
            pairs.append_pair("fileKey", file_key);
            query_summary.insert("fileKey".to_string(), json!(file_key));
        }
        if !center_flag.is_empty() {
            pairs.append_pair("centerflag", center_flag);
            query_summary.insert("centerflag".to_string(), json!(center_flag));
        }
    }
    Ok((url, Value::Object(query_summary).to_string()))
}

/// 分片流式下载日志文件（1.5MB 分片，支持 HTTP 409 轮转按 `fileKey` 重新定位）。
pub async fn download_log_file(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &LogDownloadRequest,
) -> Result<LogDownloadResponse, String> {
    let auth = load_auth_context(db)?;
    let (app_label, app_base_url) = log_app_label_and_base_url(&auth.settings, &req.app)?;

    let instance = req.instance.trim();
    if instance.is_empty() {
        return Err("缺少日志实例标识（instance）".to_string());
    }
    let initial_path = req.path.trim();
    if initial_path.is_empty() {
        return Err("缺少日志文件路径（path）".to_string());
    }

    let mut path = initial_path.to_string();
    let mut file_key = req.file_key.trim().to_string();
    let mut file_name = base_name(&path);
    let center_flag = req.center_flag.trim();
    let target_path =
        resolve_log_target_path(req.save_path.as_deref(), center_flag, instance, &file_name);

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
    }

    let part_path = PathBuf::from(format!("{}.part", target_path.to_string_lossy()));
    let mut sink = fs::File::create(&part_path).map_err(|e| format!("创建临时分片文件失败：{e}"))?;

    let download_result: Result<(String, u64), String> = async {
        let mut offset: u64 = 0;
        let mut total: Option<u64> = None;
        let mut relocations: usize = 0;
        let base_download_url = format!(
            "{}{}",
            app_base_url.trim_end_matches('/'),
            ENDPOINT_LOG_DOWNLOAD
        );

        while total.map(|t| offset < t).unwrap_or(true) {
            let (url, req_log_body) = build_download_chunk_url(
                &base_download_url,
                instance,
                &path,
                offset,
                &file_key,
                center_flag,
            )?;
            let url_str = url.to_string();
            let started = Instant::now();

            let resp = match client
                .post(url)
                .header(CONTENT_TYPE, FORM_CONTENT_TYPE)
                .header("kkk", &auth.token)
                .header("agAuthorization", &auth.token)
                .send()
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    let msg = format!("请求未完成：{err}");
                    record_post_log(
                        db,
                        &auth.env_name,
                        url_str,
                        FORM_CONTENT_TYPE,
                        req_log_body,
                        None,
                        false,
                        started.elapsed().as_millis() as i64,
                        msg.clone(),
                    );
                    return Err(msg);
                }
            };

            let status = resp.status().as_u16();
            let resp_ct = header_str(resp.headers(), CONTENT_TYPE);
            let x_file_size = header_str_by_name(resp.headers(), "x-file-size");
            let x_chunk_offset = header_str_by_name(resp.headers(), "x-chunk-offset");
            let raw_key = header_str_by_name(resp.headers(), "x-file-key");
            let raw_name = header_str_by_name(resp.headers(), "x-file-name");

            let bytes = resp
                .bytes()
                .await
                .map_err(|e| format!("读取日志分片字节失败：{e}"))?;
            let duration_ms = started.elapsed().as_millis() as i64;
            let is_binary = resp_ct.starts_with("application/octet-stream");
            let log_response = if is_binary {
                format!(
                    "日志分片 · {} 字节 · offset {} / 文件 {} 字节",
                    bytes.len(),
                    if x_chunk_offset.is_empty() {
                        "—"
                    } else {
                        x_chunk_offset.as_str()
                    },
                    if x_file_size.is_empty() {
                        "—"
                    } else {
                        x_file_size.as_str()
                    }
                )
            } else {
                truncate_log_bytes(&bytes)
            };

            record_post_log(
                db,
                &auth.env_name,
                url_str,
                FORM_CONTENT_TYPE,
                req_log_body,
                Some(status),
                status == 200,
                duration_ms,
                log_response,
            );

            // 文件轮转（409）：按 fileKey 重新定位同副本同目录中的新文件名，从当前 offset 续传。
            if status == 409 && !file_key.is_empty() && relocations < MAX_LOG_RELOCATE {
                relocations += 1;
                let dir = path.rfind('/').map(|idx| &path[..idx]).unwrap_or("");
                let instances = list_log_center(
                    db,
                    client,
                    &auth,
                    app_label,
                    &app_base_url,
                    dir,
                    center_flag,
                )
                .await?;
                let relocated = instances
                    .iter()
                    .filter(|item| item.instance == instance)
                    .flat_map(|item| item.entries.iter())
                    .find(|entry| !entry.is_dir && entry.file_key == file_key)
                    .map(|entry| entry.path.clone());
                match relocated {
                    Some(new_path) => {
                        path = new_path;
                        continue;
                    }
                    None => {
                        let dir_label = if dir.is_empty() { "根目录" } else { dir };
                        return Err(format!(
                            "文件已轮转，且在 {dir_label} 中找不到原文件，请刷新列表后重新下载"
                        ));
                    }
                }
            }

            if status != 200 {
                let desc = serde_json::from_slice::<Value>(&bytes)
                    .ok()
                    .and_then(|v| v.get("resultDesc").cloned())
                    .map(|v| value_as_string(Some(&v)))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "服务端未说明原因，请查看接口记录".to_string());
                return Err(format!("日志下载失败（HTTP {status}）：{desc}"));
            }
            if !is_binary {
                return Err(format!(
                    "下载接口未返回文件分片，请检查{app_label}地址或登录状态"
                ));
            }

            let header_err = "分片响应缺少文件大小或偏移，请确认网关透传 X-File-* 响应头";
            let file_size: u64 = x_file_size.parse().map_err(|_| header_err.to_string())?;
            let chunk_offset: u64 = x_chunk_offset.parse().map_err(|_| header_err.to_string())?;
            if chunk_offset != offset {
                return Err(header_err.to_string());
            }

            let expected_total = *total.get_or_insert(file_size);
            if file_key.is_empty() && !raw_key.is_empty() {
                file_key = urlencoding::decode(&raw_key)
                    .map(|c| c.into_owned())
                    .unwrap_or(raw_key);
            }
            if !raw_name.is_empty() {
                file_name = urlencoding::decode(&raw_name)
                    .map(|c| c.into_owned())
                    .unwrap_or(raw_name);
            }

            if bytes.is_empty() {
                if offset >= expected_total {
                    break;
                }
                return Err(format!(
                    "文件在下载期间被截断，已下载 {offset} / {expected_total} 字节，请重新下载"
                ));
            }

            let take = bytes.len().min((expected_total - offset) as usize);
            sink.write_all(&bytes[..take])
                .map_err(|e| format!("写入本地日志分片失败：{e}"))?;
            offset += take as u64;
        }

        sink.flush()
            .map_err(|e| format!("刷新日志文件缓冲失败：{e}"))?;
        Ok((file_name, offset))
    }
    .await;

    drop(sink);
    match download_result {
        Ok((final_name, size)) => {
            if target_path.exists() {
                let _ = fs::remove_file(&target_path);
            }
            fs::rename(&part_path, &target_path).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                format!("保存最终日志文件失败：{e}")
            })?;
            Ok(LogDownloadResponse {
                file_name: final_name,
                saved_path: target_path.to_string_lossy().into_owned(),
                size,
            })
        }
        Err(err) => {
            let _ = fs::remove_file(&part_path);
            Err(err)
        }
    }
}
