use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use reqwest::header::{AsHeaderName, HeaderMap, CONTENT_TYPE};
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

use super::{
    ENDPOINT_BIZ_DOWNLOAD, ENDPOINT_INTER_RESULT_QUERY, ENDPOINT_LOG_DOWNLOAD, ENDPOINT_LOG_LIST,
    ENDPOINT_OBS_DOWNLOAD, ENDPOINT_OBS_UPLOAD, ENDPOINT_SIGN_PIC_SAVE, ENDPOINT_WOBIZ_QUERY,
    ENDPOINT_WOPIC_QUERY, ENDPOINT_WOSIGN_QUERY, ENDPOINT_WO_QUERY,
};
use crate::crypto::generate_jwt_token_at;
use crate::db::{current_auth_revision, reject_symlink, Database, NewApiLog};
use crate::jks::SigningKeyMaterial;
use crate::models::ConnectionSettings;

pub(crate) const MAX_STORED_LOG_BODY_BYTES: usize = 64 * 1024;
/// JWT 有效期为 20 分钟（1200 秒），本地缓存复用前 10 分钟（600 秒）避免每次请求重算 RSA 签名。
const JWT_CACHE_TTL_SECS: i64 = 600;
const MAX_PATH_COMPONENT_CHARS: usize = 120;

static SHARED_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static JWT_CACHE: OnceLock<Mutex<Option<CachedJwt>>> = OnceLock::new();
static AUTH_CONFIG_CACHE: OnceLock<RwLock<HashMap<(usize, u64), CachedValidatedAuth>>> =
    OnceLock::new();
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct CachedValidatedAuth {
    settings: ConnectionSettings,
    env_name: String,
    base_url: String,
    signing_key: SigningKeyMaterial,
}

#[derive(Clone)]
struct CachedJwt {
    fingerprint: [u8; 32],
    token: String,
    issued_at_secs: i64,
    refresh_after_secs: i64,
    cached_at: Instant,
}

#[derive(Debug, Clone)]
pub(crate) struct AuthContext {
    pub(crate) settings: ConnectionSettings,
    pub(crate) env_name: String,
    pub(crate) base_url: String,
    pub(crate) token: String,
    signing_key: SigningKeyMaterial,
}

impl AuthContext {
    /// 获取当前有效的 JWT（走内存缓存快路径，超时或时钟回拨时自动重签）。
    pub(crate) fn fresh_token(&self) -> Result<String, String> {
        get_or_sign_jwt(
            &self.signing_key,
            self.settings.login_no.trim(),
            self.settings.channel.trim(),
        )
    }
}

/// 返回进程级共享复用的内网 HTTP 客户端（`OnceLock` 单例，复用 TCP/TLS Keep-Alive 连接池）：
/// - 放行内网自签 / 域名不匹配证书
/// - 不自动跟随 302 重定向，便于精确捕获 `Location` 头
/// - 统一 60 秒超时，12 连接/主机常驻池
pub fn build_http_client() -> Result<reqwest::Client, String> {
    if let Some(client) = SHARED_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(60))
        .pool_max_idle_per_host(12)
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))?;
    Ok(SHARED_HTTP_CLIENT.get_or_init(|| built).clone())
}

/// 清空 JWT 内存缓存（在导入或移除私钥时调用）。
pub fn invalidate_jwt_cache() {
    if let Some(cache) = JWT_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
}

/// 清空鉴权配置与 JWT 内存缓存（在修改环境配置或导入/移除私钥时调用）。
pub fn invalidate_auth_cache() {
    if let Some(cache) = AUTH_CONFIG_CACHE.get() {
        if let Ok(mut guard) = cache.write() {
            guard.clear();
        }
    }
    invalidate_jwt_cache();
}

fn jwt_cache_fingerprint(key: &SigningKeyMaterial, login_no: &str, channel: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(key.version.to_be_bytes());
    hasher.update(key.n.as_bytes());
    hasher.update(b"|");
    hasher.update(key.d.as_bytes());
    hasher.update(b"|");
    hasher.update(key.p.as_bytes());
    hasher.update(b"|");
    hasher.update(key.q.as_bytes());
    hasher.update(b"|");
    hasher.update(login_no.as_bytes());
    hasher.update(b"|");
    hasher.update(channel.as_bytes());
    hasher.finalize().into()
}

fn get_or_sign_jwt(
    key: &SigningKeyMaterial,
    login_no: &str,
    channel: &str,
) -> Result<String, String> {
    let fingerprint = jwt_cache_fingerprint(key, login_no, channel);
    let now = Utc::now().timestamp();
    let cache_mutex = JWT_CACHE.get_or_init(|| Mutex::new(None));

    if let Ok(guard) = cache_mutex.lock() {
        if let Some(ref cached) = *guard {
            if cached.fingerprint == fingerprint
                && now >= cached.issued_at_secs
                && now < cached.refresh_after_secs
                && cached.cached_at.elapsed() < Duration::from_secs(JWT_CACHE_TTL_SECS as u64)
            {
                return Ok(cached.token.clone());
            }
        }
    }

    // 仅在缓存未命中、临期或检测到系统时钟回拨时才执行大数校验与 RSA-2048 RS256 签名。
    let token = generate_jwt_token_at(key, login_no, channel, now)?;
    if let Ok(mut guard) = cache_mutex.lock() {
        *guard = Some(CachedJwt {
            fingerprint,
            token: token.clone(),
            issued_at_secs: now,
            refresh_after_secs: now + JWT_CACHE_TTL_SECS,
            cached_at: Instant::now(),
        });
    }
    Ok(token)
}

pub(crate) fn lock_db<'a>(
    db: &'a Arc<Mutex<Database>>,
) -> Result<std::sync::MutexGuard<'a, Database>, String> {
    db.lock().map_err(|_| "数据库锁已损坏，请重启应用".to_string())
}

fn try_load_cached_auth_context(db: &Arc<Mutex<Database>>) -> Option<Result<AuthContext, String>> {
    let cache = AUTH_CONFIG_CACHE.get()?;
    let key = (Arc::as_ptr(db) as usize, current_auth_revision());
    let cached = {
        let guard = cache.read().ok()?;
        guard.get(&key).cloned()?
    };
    let token_res = get_or_sign_jwt(
        &cached.signing_key,
        cached.settings.login_no.trim(),
        cached.settings.channel.trim(),
    );
    Some(token_res.map(|token| AuthContext {
        settings: cached.settings,
        env_name: cached.env_name,
        base_url: cached.base_url,
        token,
        signing_key: cached.signing_key,
    }))
}

pub(crate) fn load_auth_context(db: &Arc<Mutex<Database>>) -> Result<AuthContext, String> {
    if let Some(hit) = try_load_cached_auth_context(db) {
        return hit;
    }

    let rev_before = current_auth_revision();
    let (settings, signing_key): (ConnectionSettings, Option<SigningKeyMaterial>) = {
        let guard = lock_db(db)?;
        let settings = guard.get_settings()?;
        let key = guard.get_signing_key_raw()?;
        (settings, key)
    };
    settings.validate()?;
    let key = signing_key.ok_or_else(|| "请先在设置中导入 JKS 或 PKCS#8 私钥".to_string())?;
    let base_url = settings.current_base_url()?;
    let env_name = settings.current_env_name().to_string();
    let token = get_or_sign_jwt(&key, settings.login_no.trim(), settings.channel.trim())?;

    let rev_after = current_auth_revision();
    if rev_before == rev_after {
        let cache = AUTH_CONFIG_CACHE.get_or_init(|| RwLock::new(HashMap::new()));
        if let Ok(mut guard) = cache.write() {
            if guard.len() >= 8 {
                guard.retain(|&(_, rev), _| rev == rev_after);
            }
            guard.insert(
                (Arc::as_ptr(db) as usize, rev_after),
                CachedValidatedAuth {
                    settings: settings.clone(),
                    env_name: env_name.clone(),
                    base_url: base_url.clone(),
                    signing_key: key.clone(),
                },
            );
        }
    }

    Ok(AuthContext {
        settings,
        env_name,
        base_url,
        token,
        signing_key: key,
    })
}

pub(crate) async fn load_auth_context_async(
    db: &Arc<Mutex<Database>>,
) -> Result<AuthContext, String> {
    if let Some(hit) = try_load_cached_auth_context(db) {
        return hit;
    }
    let db = Arc::clone(db);
    tokio::task::spawn_blocking(move || load_auth_context(&db))
        .await
        .map_err(|e| format!("读取鉴权上下文线程异常：{e}"))?
}

pub(crate) fn truncate_log_body(text: String) -> String {
    if text.len() <= MAX_STORED_LOG_BODY_BYTES {
        return text;
    }
    let total = text.len();
    let mut end = MAX_STORED_LOG_BODY_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}\n\n...（响应/请求共 {total} 字节，接口日志已截断保留前 {end} 字节）",
        &text[..end]
    )
}

/// 从原始响应字节生成截断后的日志摘要，避免大响应体先完整转成 String 再丢弃尾部。
pub(crate) fn truncate_log_bytes(bytes: &[u8]) -> String {
    if bytes.len() <= MAX_STORED_LOG_BODY_BYTES {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let total = bytes.len();
    let mut end = MAX_STORED_LOG_BODY_BYTES;
    while end > 0 && (bytes[end] & 0b1100_0000) == 0b1000_0000 {
        end -= 1;
    }
    let prefix = String::from_utf8_lossy(&bytes[..end]);
    format!("{prefix}\n\n...（响应/请求共 {total} 字节，接口日志已截断保留前 {end} 字节）")
}

pub(crate) fn record_api_log(db: &Arc<Mutex<Database>>, mut entry: NewApiLog) {
    entry.request_body = truncate_log_body(entry.request_body);
    entry.response_body = truncate_log_body(entry.response_body);
    if let Ok(guard) = db.lock() {
        let _ = guard.record_api_log_row(&entry);
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn record_post_log(
    db: &Arc<Mutex<Database>>,
    env_name: &str,
    url: String,
    content_type: &str,
    request_body: String,
    status: Option<u16>,
    ok: bool,
    duration_ms: i64,
    response_body: String,
) {
    let label = endpoint_label(&url);
    record_api_log(
        db,
        NewApiLog {
            env_name: env_name.to_string(),
            label,
            method: "POST".to_string(),
            url,
            content_type: content_type.to_string(),
            request_body,
            status,
            state: if ok { "成功" } else { "失败" }.to_string(),
            duration_ms,
            response_body,
        },
    );
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn record_post_log_async(
    db: &Arc<Mutex<Database>>,
    env_name: &str,
    url: String,
    content_type: &'static str,
    request_body: String,
    status: Option<u16>,
    ok: bool,
    duration_ms: i64,
    response_body: String,
) {
    let db = Arc::clone(db);
    let env_name = env_name.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        record_post_log(
            &db,
            &env_name,
            url,
            content_type,
            request_body,
            status,
            ok,
            duration_ms,
            response_body,
        );
    })
    .await;
}

pub fn endpoint_label(url: &str) -> String {
    let path = Url::parse(url)
        .map(|u| u.path().to_string())
        .unwrap_or_else(|_| url.to_string());
    if path.ends_with(ENDPOINT_INTER_RESULT_QUERY) {
        return "接口结果查询".to_string();
    }
    if path.ends_with(ENDPOINT_WO_QUERY) {
        return "工单信息查询".to_string();
    }
    if path.ends_with(ENDPOINT_WOBIZ_QUERY) {
        return "报文信息查询".to_string();
    }
    if path.ends_with(ENDPOINT_WOSIGN_QUERY) {
        return "签字信息查询".to_string();
    }
    if path.ends_with(ENDPOINT_WOPIC_QUERY) {
        return "图片信息查询".to_string();
    }
    if path.ends_with(ENDPOINT_OBS_DOWNLOAD) {
        return "OBS 文件读取".to_string();
    }
    if path.ends_with(ENDPOINT_OBS_UPLOAD) {
        return "OBS 文件上传".to_string();
    }
    if path.ends_with(ENDPOINT_BIZ_DOWNLOAD) {
        return "全量报文下载".to_string();
    }
    if path.ends_with(ENDPOINT_SIGN_PIC_SAVE) {
        return "甩单签字图片补传".to_string();
    }
    if path.ends_with(ENDPOINT_LOG_LIST) {
        return "日志文件列表".to_string();
    }
    if path.ends_with(ENDPOINT_LOG_DOWNLOAD) {
        return "日志文件分片下载".to_string();
    }
    path
}

pub(crate) async fn post_json_logged(
    db: &Arc<Mutex<Database>>,
    client: &reqwest::Client,
    auth: &AuthContext,
    endpoint: &str,
    body: &Value,
) -> Result<impl AsRef<[u8]>, String> {
    let url = format!("{}{}", auth.base_url.trim_end_matches('/'), endpoint);
    let payload = serde_json::to_string(body).map_err(|e| format!("序列化请求体失败：{e}"))?;
    let started = Instant::now();

    let send_result = client
        .post(&url)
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
                    let err_msg = format!("读取响应体失败：{e}");
                    record_post_log_async(
                        db,
                        &auth.env_name,
                        url,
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
            let resp_text = truncate_log_bytes(&bytes);
            let ok = (200..300).contains(&status);
            record_post_log_async(
                db,
                &auth.env_name,
                url,
                "application/json",
                payload,
                Some(status),
                ok,
                duration_ms,
                resp_text,
            )
            .await;
            if !ok {
                return Err(format!("HTTP {status}：{endpoint}，请查看接口记录"));
            }
            Ok(bytes)
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis() as i64;
            let err_msg = format!("请求未完成：{err}");
            record_post_log_async(
                db,
                &auth.env_name,
                url,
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

pub(crate) fn value_as_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    }
}

pub(crate) fn header_str(headers: &HeaderMap, name: impl AsHeaderName) -> String {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

pub(crate) fn header_str_by_name(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn truncate_preserving_ext(name: &str, max_chars: usize) -> String {
    if name.chars().count() <= max_chars {
        return name.to_string();
    }
    if let Some(dot_idx) = name.rfind('.') {
        let ext = &name[dot_idx..];
        let ext_chars = ext.chars().count();
        if dot_idx > 0 && ext_chars > 1 && ext_chars <= 16 && ext_chars < max_chars {
            let keep_stem = max_chars - ext_chars;
            let stem: String = name[..dot_idx].chars().take(keep_stem).collect();
            let stem_trimmed = stem.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
            let safe_stem = if stem_trimmed.is_empty() {
                "file"
            } else {
                stem_trimmed
            };
            return format!("{safe_stem}{ext}");
        }
    }
    let truncated: String = name.chars().take(max_chars).collect();
    let trimmed = truncated.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn sanitize_path_component(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return "file".to_string();
    }
    let bounded = truncate_preserving_ext(trimmed, MAX_PATH_COMPONENT_CHARS);
    if is_windows_reserved_name(&bounded) {
        format!("_{bounded}")
    } else {
        bounded
    }
}

/// 去除 Windows `fs::canonicalize` 附加的 `\\?\` / `\\?\UNC\` 扩展路径前缀，统一前端展示。
pub(crate) fn strip_windows_verbatim_prefix(path: &str) -> String {
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    path.to_string()
}

pub(crate) fn format_display_path(path: &Path) -> String {
    strip_windows_verbatim_prefix(&path.to_string_lossy())
}

/// 生成同目录唯一临时路径（基于 OsString + PID + 原子序号），避免并发冲突与非 UTF-8 破坏。
pub(crate) fn unique_temp_path(target: &Path, suffix: &str) -> PathBuf {
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let mut os = OsString::from(target.as_os_str());
    os.push(format!(".{pid}.{seq}.{suffix}"));
    PathBuf::from(os)
}

fn rename_with_retry_sync(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..4 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == ErrorKind::PermissionDenied && attempt < 3 => {
                last_err = Some(err);
                std::thread::sleep(Duration::from_millis(60 * (attempt + 1) as u64));
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::new(ErrorKind::PermissionDenied, "rename failed")))
}

/// 安全原子写入文件：拒绝符号链接、写同目录临时文件、Windows 友好备份回滚替换。
pub(crate) fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    reject_symlink(target, "目标路径不能是符号链接")?;
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
    }

    let tmp_path = unique_temp_path(target, "tmp");
    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.flush()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败：{err}"));
    }

    if target.exists() {
        let bak_path = unique_temp_path(target, "bak");
        if let Err(err) = rename_with_retry_sync(target, &bak_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("替换已有文件失败（可能被其他程序占用）：{err}"));
        }
        if let Err(err) = rename_with_retry_sync(&tmp_path, target) {
            let _ = rename_with_retry_sync(&bak_path, target);
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("保存目标文件失败（已回滚原文件）：{err}"));
        }
        let _ = fs::remove_file(&bak_path);
    } else if let Err(err) = rename_with_retry_sync(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("保存目标文件失败：{err}"));
    }
    Ok(())
}

pub(crate) fn default_downloads_dir() -> PathBuf {
    dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .unwrap_or_else(|| PathBuf::from("."))
}
