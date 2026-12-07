use std::sync::{Arc, Mutex};
use std::time::Instant;

use reqwest::header::{CONTENT_TYPE, LOCATION};
use serde::Serialize;
use serde_json::{json, Value};

use super::client::{
    header_str, load_auth_context_async, lock_db, record_post_log_async, truncate_log_body,
    value_as_string,
};
use super::obs::decode_base64_payload;
use super::ENDPOINT_SIGN_PIC_SAVE;
use crate::crypto::compute_pic_md5;
use crate::db::{Database, NewReuploadRecord};
use crate::models::{SignPicSaveRequest, SignPicSaveResponse};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSignPicResponse {
    pub status_code: u16,
    pub raw_body: String,
    pub location: String,
    pub success: bool,
    pub message: String,
    pub detail: String,
    pub duration_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignPicItem<'a> {
    #[serde(rename = "picMD5")]
    pic_md5: &'a str,
    cust_type: &'a str,
    pic_content: &'a str,
    sign_type: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignPicPayload<'a> {
    crm_id: &'a str,
    pic_seq: &'a str,
    wo_sign_list: [SignPicItem<'a>; 1],
    region: &'a str,
}

/// 1:1 移植 `lib/core/sign_pic_reupload.dart` 的 `parseSignPicSaveResponse`。
pub fn parse_sign_pic_save_response(
    status_code: u16,
    raw_body: &str,
    duration_ms: i64,
    location: &str,
) -> ParsedSignPicResponse {
    let trimmed = raw_body.trim();
    let location = location.trim().to_string();

    let mut detail = format!("HTTP {status_code} · {duration_ms}ms");
    if !location.is_empty() {
        detail.push_str("\nLocation: ");
        detail.push_str(&location);
    }
    if !trimmed.is_empty() {
        detail.push_str("\n\n");
        detail.push_str(trimmed);
    } else {
        detail.push_str("\n\n<空响应体>");
    }

    if !(200..300).contains(&status_code) {
        let message = if !location.is_empty() {
            format!("HTTP {status_code}（重定向至 {location}）")
        } else {
            format!("HTTP {status_code}：接口调用失败")
        };
        return ParsedSignPicResponse {
            status_code,
            raw_body: raw_body.to_string(),
            location,
            success: false,
            message,
            detail,
            duration_ms,
        };
    }

    if trimmed.is_empty() {
        return ParsedSignPicResponse {
            status_code,
            raw_body: raw_body.to_string(),
            location,
            success: true,
            message: format!("补传成功（HTTP {status_code}）"),
            detail,
            duration_ms,
        };
    }

    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) {
        let code_val = map
            .get("result")
            .or_else(|| map.get("retCode"))
            .or_else(|| map.get("code"))
            .filter(|v| !v.is_null());

        if let Some(code_v) = code_val {
            let code_str = value_as_string(Some(code_v)).trim().to_string();
            let desc = map
                .get("desc")
                .or_else(|| map.get("retMsg"))
                .or_else(|| map.get("message"))
                .or_else(|| map.get("msg"))
                .map(|v| value_as_string(Some(v)).trim().to_string())
                .unwrap_or_default();

            let ok = matches!(
                code_str.to_lowercase().as_str(),
                "0" | "200" | "0000" | "000000" | "true" | "success"
            );
            let message = if ok {
                if desc.is_empty() {
                    format!("补传成功（返回码 {code_str}）")
                } else {
                    format!("补传成功：{desc}")
                }
            } else if desc.is_empty() {
                format!("服务端返回失败（返回码 {code_str}）")
            } else {
                format!("补传失败（{code_str}）：{desc}")
            };

            return ParsedSignPicResponse {
                status_code,
                raw_body: raw_body.to_string(),
                location,
                success: ok,
                message,
                detail,
                duration_ms,
            };
        }
    }

    let lower_head: String = trimmed
        .trim_start_matches('\u{feff}')
        .trim_start()
        .chars()
        .take(64)
        .collect::<String>()
        .to_lowercase();
    if lower_head.starts_with("<!doctype html")
        || lower_head.starts_with("<html")
        || lower_head.starts_with("<script")
    {
        return ParsedSignPicResponse {
            status_code,
            raw_body: raw_body.to_string(),
            location,
            success: false,
            message: "服务返回 HTML 页面，请检查地址或登录状态".to_string(),
            detail,
            duration_ms,
        };
    }

    ParsedSignPicResponse {
        status_code,
        raw_body: raw_body.to_string(),
        location,
        success: true,
        message: format!("补传成功（HTTP {status_code}）"),
        detail,
        duration_ms,
    }
}

/// 构造甩单签字图片补传的目标完整 URL：严格保留 `/cmdjs00301/agapi/pic/save` 直接拼在 `baseUrl` 后。
pub fn build_sign_pic_save_url(base_url: &str) -> String {
    format!(
        "{}{}",
        base_url.trim().trim_end_matches('/'),
        ENDPOINT_SIGN_PIC_SAVE
    )
}

/// 甩单签字图片补传（POST `${baseUrl}/cmdjs00301/agapi/pic/save`）。
/// 自动计算 `picMD5`，对日志中的大 Base64 脱敏省略，非 2xx（含 302）返回完整状态与 Location 并写入 SQLite `reupload_history`。
pub async fn save_sign_picture(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    req: &SignPicSaveRequest,
) -> Result<SignPicSaveResponse, String> {
    let crm_id = req.crm_id.trim();
    let pic_seq = req.pic_seq.trim();
    let region = req.region.trim();
    let pic_content = req.pic_content.trim();
    let cust_type = req.cust_type.trim();
    let sign_type = req.sign_type.trim();
    let source_label = req.source_label.trim();

    if crm_id.is_empty() {
        return Err("请填写 crmId".to_string());
    }
    if pic_seq.is_empty() {
        return Err("请填写 picSeq".to_string());
    }
    if region.is_empty() {
        return Err("请填写地市编码（region）".to_string());
    }
    if cust_type.is_empty() {
        return Err("请填写 custType".to_string());
    }
    if sign_type.is_empty() {
        return Err("请填写 signType".to_string());
    }
    if pic_content.is_empty() {
        return Err("请先选择本地图片或从 OBS 加载图片".to_string());
    }

    let pic_content_owned = pic_content.to_string();
    let req_image_size = req.image_size;
    let (pic_md5, image_size) = tokio::task::spawn_blocking(move || {
        let md5 = compute_pic_md5(&pic_content_owned);
        let size = if req_image_size > 0 {
            req_image_size
        } else {
            decode_base64_payload(&pic_content_owned)
                .map(|b| b.len() as i64)
                .unwrap_or(0)
        };
        (md5, size)
    })
    .await
    .map_err(|e| format!("计算图片摘要线程异常：{e}"))?;

    let auth = load_auth_context_async(db).await?;
    let request_url = build_sign_pic_save_url(&auth.base_url);

    // 直接通过借用结构体序列化，避免把大 Base64 拷贝到临时 serde_json::Value。
    let payload = SignPicPayload {
        crm_id,
        pic_seq,
        wo_sign_list: [SignPicItem {
            pic_md5: &pic_md5,
            cust_type,
            pic_content,
            sign_type,
        }],
        region,
    };
    let payload_str =
        serde_json::to_string(&payload).map_err(|e| format!("序列化补传请求失败：{e}"))?;

    let log_request_body = json!({
        "crmId": crm_id,
        "picSeq": pic_seq,
        "woSignList": [
            {
                "picMD5": pic_md5,
                "custType": cust_type,
                "picContent": format!("<base64 省略，共 {} 字符>", pic_content.len()),
                "signType": sign_type,
            }
        ],
        "region": region,
    })
    .to_string();

    let started = Instant::now();
    let send_result = client
        .post(&request_url)
        .header(CONTENT_TYPE, "application/json")
        .header("kkk", &auth.token)
        .header("agAuthorization", &auth.token)
        .body(payload_str)
        .send()
        .await;

    match send_result {
        Ok(resp) => {
            let status_code = resp.status().as_u16();
            let location = header_str(resp.headers(), LOCATION);
            let resp_ct = header_str(resp.headers(), CONTENT_TYPE).to_lowercase();
            let raw_bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => {
                    let duration_ms = started.elapsed().as_millis() as i64;
                    let err_msg = format!("读取补传响应失败：{e}");
                    record_post_log_async(
                        db,
                        &auth.env_name,
                        request_url,
                        "application/json",
                        log_request_body,
                        Some(status_code),
                        false,
                        duration_ms,
                        err_msg.clone(),
                    )
                    .await;
                    return Err(err_msg);
                }
            };
            let duration_ms = started.elapsed().as_millis() as i64;
            let raw_body = String::from_utf8_lossy(&raw_bytes).into_owned();

            let mut parsed =
                parse_sign_pic_save_response(status_code, &raw_body, duration_ms, &location);
            if parsed.success
                && resp_ct.contains("text/html")
                && serde_json::from_str::<Value>(raw_body.trim()).is_err()
            {
                parsed.success = false;
                parsed.message = "服务返回 HTML 页面，请检查地址或登录状态".to_string();
            }

            let log_response = if !parsed.location.is_empty() && raw_body.trim().is_empty() {
                format!("Location: {}", parsed.location)
            } else if !parsed.location.is_empty() {
                format!("Location: {}\n\n{}", parsed.location, raw_body)
            } else {
                raw_body.clone()
            };

            record_post_log_async(
                db,
                &auth.env_name,
                request_url.clone(),
                "application/json",
                log_request_body,
                Some(status_code),
                parsed.success,
                duration_ms,
                log_response,
            )
            .await;

            let new_record = NewReuploadRecord {
                env_name: auth.env_name,
                request_url: request_url.clone(),
                crm_id: crm_id.to_string(),
                pic_seq: pic_seq.to_string(),
                region: region.to_string(),
                cust_type: cust_type.to_string(),
                sign_type: sign_type.to_string(),
                pic_md5: pic_md5.clone(),
                source_label: source_label.to_string(),
                image_size,
                status_code: parsed.status_code,
                success: parsed.success,
                message: parsed.message.clone(),
                response_detail: truncate_log_body(parsed.detail.clone()),
                duration_ms: parsed.duration_ms,
            };
            let db_rec = Arc::clone(db);
            let record = tokio::task::spawn_blocking(move || {
                let guard = lock_db(&db_rec)?;
                guard.insert_reupload_record(&new_record)
            })
            .await
            .map_err(|e| format!("保存补传流水线程异常：{e}"))??;

            Ok(SignPicSaveResponse {
                status_code: parsed.status_code,
                raw_body: parsed.raw_body,
                location: parsed.location,
                success: parsed.success,
                message: parsed.message,
                detail: parsed.detail,
                duration_ms: parsed.duration_ms,
                pic_md5,
                request_url,
                record,
            })
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i64;
            let err_msg = format!("请求未完成：{err}");
            record_post_log_async(
                db,
                &auth.env_name,
                request_url,
                "application/json",
                log_request_body,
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
