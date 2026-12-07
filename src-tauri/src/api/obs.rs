use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::header::CONTENT_TYPE;
use reqwest::multipart::{Form, Part};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::client::{
    default_downloads_dir, load_auth_context, record_post_log, sanitize_path_component,
    truncate_log_bytes,
};
use super::{BackupFileResponse, ENDPOINT_OBS_DOWNLOAD, ENDPOINT_OBS_UPLOAD};
use crate::crypto::detect_file_type;
use crate::db::Database;
use crate::models::{
    ObsDownloadRequest, ObsDownloadResponse, ObsUploadRequest, ObsUploadResponse,
};

/// 解码 Base64（兼容 `data:...;base64,` 前缀与换行空白）；无空白时零额外字符串拷贝。
pub fn decode_base64_payload(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let without_prefix = if let Some(rest) = trimmed.strip_prefix("data:") {
        match rest.find(";base64,") {
            Some(idx) => &rest[idx + 8..],
            None => trimmed,
        }
    } else {
        trimmed
    };

    if !without_prefix.bytes().any(|b| b.is_ascii_whitespace()) {
        return STANDARD
            .decode(without_prefix.as_bytes())
            .map_err(|e| format!("Base64 解码失败：{e}"));
    }

    let compact: String = without_prefix
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    STANDARD
        .decode(compact.as_bytes())
        .map_err(|e| format!("Base64 解码失败：{e}"))
}

/// OBS 文件读取（POST `/test/un_look`，`application/x-www-form-urlencoded;charset=UTF-8`）。
pub async fn download_obs_file(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &ObsDownloadRequest,
) -> Result<ObsDownloadResponse, String> {
    let bucket = req.bucket_name.trim();
    let object = req.object_name.trim();
    if bucket.is_empty() || object.is_empty() {
        return Err("OBS 桶名与文件名不能为空".to_string());
    }
    let ext8 = req
        .ext8
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0");
    let expected_kind = req
        .expected_kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("binary");

    let auth = load_auth_context(db)?;
    let url = format!(
        "{}{}",
        auth.base_url.trim_end_matches('/'),
        ENDPOINT_OBS_DOWNLOAD
    );
    let form_body = format!(
        "bucketName={}&objectName={}&ext8={}",
        urlencoding::encode(bucket),
        urlencoding::encode(object),
        urlencoding::encode(ext8)
    );
    let started = Instant::now();

    let send_result = client
        .post(&url)
        .header(
            CONTENT_TYPE,
            "application/x-www-form-urlencoded;charset=UTF-8",
        )
        .header("kkk", &auth.token)
        .header("agAuthorization", &auth.token)
        .body(form_body.clone())
        .send()
        .await;

    match send_result {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let resp_ct = resp
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| format!("读取 OBS 文件响应失败：{e}"))?;
            let duration_ms = started.elapsed().as_millis() as i64;
            let ok = (200..300).contains(&status);
            let log_response = if ok {
                let ct_label = if resp_ct.is_empty() {
                    "未声明类型"
                } else {
                    resp_ct.as_str()
                };
                format!("二进制文件 · {} 字节 · {ct_label}", bytes.len())
            } else {
                truncate_log_bytes(&bytes)
            };
            record_post_log(
                db,
                &auth.env_name,
                url,
                "application/x-www-form-urlencoded;charset=UTF-8",
                form_body,
                Some(status),
                ok,
                duration_ms,
                log_response,
            );
            if !ok {
                return Err(format!(
                    "HTTP {status}：{ENDPOINT_OBS_DOWNLOAD}，请查看接口记录"
                ));
            }
            if bytes.is_empty() {
                return Err("OBS 返回空文件".to_string());
            }
            let detected = detect_file_type(&bytes, expected_kind)?;
            Ok(ObsDownloadResponse {
                bytes_base64: STANDARD.encode(&bytes),
                size: bytes.len(),
                detected_type: detected.to_string(),
                content_type: resp_ct,
            })
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i64;
            let err_msg = format!("请求未完成：{err}");
            record_post_log(
                db,
                &auth.env_name,
                url,
                "application/x-www-form-urlencoded;charset=UTF-8",
                form_body,
                None,
                false,
                duration_ms,
                err_msg.clone(),
            );
            Err(err_msg)
        }
    }
}

/// OBS 文件覆盖上传（POST `/test/look`，`multipart/form-data`）。
/// 仅当 HTTP 2xx 且响应正文 trim 后为 `"true"` 才视为成功。
pub async fn upload_obs_file(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &ObsUploadRequest,
) -> Result<ObsUploadResponse, String> {
    let bucket = req.bucket_name.trim().to_string();
    let object = req.object_name.trim().to_string();
    let ext8 = req
        .ext8
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0")
        .to_string();
    let file_name = if req.file_name.trim().is_empty() {
        object.clone()
    } else {
        req.file_name.trim().to_string()
    };
    if bucket.is_empty() || object.is_empty() {
        return Err("OBS 桶与对象名不能为空".to_string());
    }
    let bytes = decode_base64_payload(&req.bytes_base64)?;
    if bytes.is_empty() {
        return Err("所选文件为空，无法上传".to_string());
    }
    let byte_len = bytes.len();

    let auth = load_auth_context(db)?;
    let url = format!(
        "{}{}",
        auth.base_url.trim_end_matches('/'),
        ENDPOINT_OBS_UPLOAD
    );
    let log_request_body = json!({
        "bucketName": bucket,
        "objectName": object,
        "ext8": ext8,
        "file": format!("{file_name}（{byte_len} 字节）"),
    })
    .to_string();

    let part = Part::bytes(bytes).file_name(file_name);
    let form = Form::new()
        .text("bucketName", bucket)
        .text("objectName", object)
        .text("ext8", ext8)
        .part("file", part);

    let started = Instant::now();
    let send_result = client
        .post(&url)
        .header("kkk", &auth.token)
        .header("agAuthorization", &auth.token)
        .multipart(form)
        .send()
        .await;

    match send_result {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let raw_bytes = resp
                .bytes()
                .await
                .map_err(|e| format!("读取上传响应失败：{e}"))?;
            let duration_ms = started.elapsed().as_millis() as i64;
            let body = String::from_utf8_lossy(&raw_bytes).into_owned();
            let success = (200..300).contains(&status) && body.trim() == "true";

            record_post_log(
                db,
                &auth.env_name,
                url,
                "multipart/form-data",
                log_request_body,
                Some(status),
                success,
                duration_ms,
                truncate_log_bytes(&raw_bytes),
            );

            Ok(ObsUploadResponse {
                status,
                body,
                duration_ms,
                success,
            })
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i64;
            let err_msg = format!("请求未完成：{err}");
            record_post_log(
                db,
                &auth.env_name,
                url,
                "multipart/form-data",
                log_request_body,
                None,
                false,
                duration_ms,
                err_msg.clone(),
            );
            Err(err_msg)
        }
    }
}

/// 将 Base64 数据写入指定本地路径，返回绝对路径。
pub fn save_local_file(path: &str, bytes_base64: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("保存路径不能为空".to_string());
    }
    let bytes = decode_base64_payload(bytes_base64)?;
    let target = PathBuf::from(trimmed);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
    }
    fs::write(&target, &bytes).map_err(|e| format!("写入本地文件失败：{e}"))?;
    let abs = fs::canonicalize(&target).unwrap_or(target);
    Ok(abs.to_string_lossy().into_owned())
}

/// 将线上原件备份到系统 `下载/单据修复备份/[sub_dir]/` 目录，并返回路径、大小与 SHA-256。
pub fn backup_file_locally_in(
    root_dir: &Path,
    file_name: &str,
    bytes_base64: &str,
    sub_dir: Option<&str>,
) -> Result<BackupFileResponse, String> {
    let safe_name = sanitize_path_component(file_name);
    let bytes = decode_base64_payload(bytes_base64)?;
    if bytes.is_empty() {
        return Err("备份文件内容为空".to_string());
    }

    let mut dir = root_dir.to_path_buf();
    if let Some(sub) = sub_dir.map(str::trim).filter(|s| !s.is_empty()) {
        for segment in sub.split(['/', '\\']) {
            let trimmed = segment.trim();
            if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
                continue;
            }
            dir = dir.join(sanitize_path_component(trimmed));
        }
    }
    fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;

    let target = dir.join(safe_name);
    fs::write(&target, &bytes).map_err(|e| format!("写入本地备份文件失败：{e}"))?;

    let digest = Sha256::digest(&bytes);
    let mut sha256 = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut sha256, "{b:02x}");
    }

    let abs = fs::canonicalize(&target).unwrap_or(target);
    Ok(BackupFileResponse {
        path: abs.to_string_lossy().into_owned(),
        size: bytes.len(),
        sha256,
    })
}

pub fn backup_file_locally(
    file_name: &str,
    bytes_base64: &str,
    sub_dir: Option<&str>,
) -> Result<BackupFileResponse, String> {
    let backup_root = default_downloads_dir().join("单据修复备份");
    backup_file_locally_in(&backup_root, file_name, bytes_base64, sub_dir)
}
