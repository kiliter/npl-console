use serde::{Deserialize, Serialize};
use url::Url;

pub const DEFAULT_THEME: &str = "crystal-aurora";

fn default_theme() -> String {
    DEFAULT_THEME.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub web_base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSettings {
    #[serde(default)]
    pub environments: Vec<EnvironmentConfig>,
    #[serde(default)]
    pub active: usize,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub login_no: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub github_proxy: String,
}

impl Default for ConnectionSettings {
    fn default() -> Self {
        Self {
            environments: Vec::new(),
            active: 0,
            bucket: String::new(),
            login_no: String::new(),
            channel: String::new(),
            theme: default_theme(),
            github_proxy: String::new(),
        }
    }
}

impl ConnectionSettings {
    pub fn current_env(&self) -> Option<&EnvironmentConfig> {
        self.environments.get(self.active)
    }

    pub fn current_env_name(&self) -> &str {
        self.current_env()
            .map(|e| e.name.as_str())
            .filter(|name| !name.trim().is_empty())
            .unwrap_or("未配置环境")
    }

    pub fn current_base_url(&self) -> Result<String, String> {
        let env = self
            .current_env()
            .ok_or_else(|| "请先在设置中配置并选择服务环境".to_string())?;
        let base = env.base_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err(format!("当前环境「{}」未配置服务地址，请在设置中填写", env.name));
        }
        Ok(base.to_string())
    }

    pub fn current_web_base_url(&self) -> Result<String, String> {
        let env = self
            .current_env()
            .ok_or_else(|| "请先在设置中配置并选择服务环境".to_string())?;
        let base = env.web_base_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err(format!("当前环境「{}」未配置 web 地址，请在设置中填写", env.name));
        }
        Ok(base.to_string())
    }

    /// 校验环境与 JWT 声明参数：强制要求当前激活环境服务地址非空合法，
    /// 非激活环境允许暂留空地址（仅在非空时校验 URL 合法性），与保存时规则一致。
    pub fn validate(&self) -> Result<(), String> {
        if self.environments.is_empty() {
            return Err("请至少配置一个环境".to_string());
        }
        if self.active >= self.environments.len() {
            return Err("请选择当前使用的环境".to_string());
        }
        let mut seen_names: std::collections::HashSet<&str> =
            std::collections::HashSet::with_capacity(self.environments.len());
        for (idx, env) in self.environments.iter().enumerate() {
            let trimmed_name = env.name.trim();
            if trimmed_name.is_empty() {
                return Err("环境名称不能为空".to_string());
            }
            if !seen_names.insert(trimmed_name) {
                return Err(format!("环境名称重复：{}", env.name));
            }
            if idx == self.active || !env.base_url.trim().is_empty() {
                check_http_url(&env.base_url, &format!("{} 服务地址", env.name))?;
            }
            if !env.web_base_url.trim().is_empty() {
                check_http_url(&env.web_base_url, &format!("{} web 地址", env.name))?;
            }
        }
        if self.login_no.trim().is_empty() || self.channel.trim().is_empty() {
            return Err("请填写 JWT 工号及渠道".to_string());
        }
        Ok(())
    }
}

pub(crate) fn check_http_url(value: &str, label: &str) -> Result<(), String> {
    let parsed = Url::parse(value.trim()).map_err(|_| {
        format!("{label} 必须是 HTTP/HTTPS 地址，可包含上下文路径，但不能包含密码、查询参数或片段")
    })?;
    let scheme = parsed.scheme();
    if (scheme != "http" && scheme != "https")
        || parsed.host_str().map(|h| h.is_empty()).unwrap_or(true)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(format!(
            "{label} 必须是 HTTP/HTTPS 地址，可包含上下文路径，但不能包含密码、查询参数或片段"
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub loaded: bool,
    pub alias: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationReport {
    pub db_path: String,
    pub migrated_connection: bool,
    pub migrated_key: bool,
    pub migrated_history_count: usize,
    pub migrated_proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub app_version: String,
    pub settings: ConnectionSettings,
    pub key_status: KeyStatus,
    pub migration: MigrationReport,
    pub query_history: Vec<QueryHistoryEntry>,
    pub api_logs: Vec<ApiLogEntry>,
    pub reupload_history: Vec<ReuploadHistoryEntry>,
    pub batch_runs: Vec<BatchRunSummary>,
    #[serde(default)]
    pub cert_batch_runs: Vec<CertBatchRunSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueryHistoryEntry {
    pub id: i64,
    pub field: String,
    pub value: String,
    pub start_month: String,
    pub end_month: String,
    pub range_mode: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkQueryRequest {
    pub field: String,
    pub value: String,
    #[serde(default)]
    pub start_month: String,
    #[serde(default)]
    pub end_month: String,
    #[serde(default)]
    pub range_mode: bool,
    /// 是否将该次查询记录进手工查询历史（默认 `None`/`true` 记录；批量自动修复流水线传 `false` 隔离）。
    #[serde(default)]
    pub record_history: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkQueryResponse {
    pub works: Vec<serde_json::Value>,
    pub failures: Vec<String>,
    pub total_months: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQueryRequest {
    pub table: String,
    #[serde(default)]
    pub case_no: Option<String>,
    #[serde(default)]
    pub sys_accept: Option<String>,
    #[serde(default)]
    pub pic_seq: Option<String>,
    #[serde(default)]
    pub op_month: Option<String>,
    #[serde(default)]
    pub inter_url: Option<String>,
    #[serde(default)]
    pub ret_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecryptInterResultResponse {
    pub rows: Vec<serde_json::Value>,
    pub failures: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsDownloadRequest {
    pub bucket_name: String,
    pub object_name: String,
    #[serde(default)]
    pub ext8: Option<String>,
    #[serde(default)]
    pub expected_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsDownloadResponse {
    pub bytes_base64: String,
    pub size: usize,
    pub detected_type: String,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsDownloadRawMeta {
    pub size: usize,
    pub detected_type: String,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsUploadRequest {
    pub bucket_name: String,
    pub object_name: String,
    #[serde(default)]
    pub ext8: Option<String>,
    pub file_name: String,
    pub bytes_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsUploadResponse {
    pub status: u16,
    pub body: String,
    pub duration_ms: i64,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignPicSaveRequest {
    pub crm_id: String,
    pub pic_seq: String,
    pub region: String,
    pub pic_content: String,
    pub cust_type: String,
    pub sign_type: String,
    #[serde(default)]
    pub source_label: String,
    #[serde(default)]
    pub image_size: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignPicSaveResponse {
    pub status_code: u16,
    pub raw_body: String,
    pub location: String,
    pub success: bool,
    pub message: String,
    pub detail: String,
    pub duration_ms: i64,
    #[serde(rename = "picMD5")]
    pub pic_md5: String,
    pub request_url: String,
    pub record: ReuploadHistoryEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReuploadHistoryEntry {
    pub id: i64,
    pub created_at: String,
    pub env_name: String,
    pub request_url: String,
    pub crm_id: String,
    pub pic_seq: String,
    pub region: String,
    pub cust_type: String,
    pub sign_type: String,
    #[serde(rename = "picMD5")]
    pub pic_md5: String,
    pub source_label: String,
    pub image_size: i64,
    pub status_code: u16,
    pub success: bool,
    pub message: String,
    pub response_detail: String,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiLogEntry {
    pub id: i64,
    pub created_at: String,
    pub env_name: String,
    pub label: String,
    pub method: String,
    pub url: String,
    pub content_type: String,
    pub request_body: String,
    pub status: Option<u16>,
    pub state: String,
    pub duration_ms: i64,
    pub response_body: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub body_omitted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogFileEntry {
    pub path: String,
    pub name: String,
    pub entry_type: String,
    pub is_dir: bool,
    pub size: u64,
    pub last_modified: String,
    pub file_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogInstanceEntry {
    pub instance: String,
    pub host: String,
    pub pod: String,
    pub status: String,
    pub message: String,
    pub title: String,
    pub center_flag: String,
    pub ok: bool,
    pub unique_key: String,
    pub display_title: String,
    pub entries: Vec<LogFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogDownloadRequest {
    pub app: String,
    pub center_flag: String,
    pub instance: String,
    pub path: String,
    #[serde(default)]
    pub file_key: String,
    #[serde(default)]
    pub save_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogDownloadResponse {
    pub file_name: String,
    pub saved_path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchRunItemRecord {
    pub order_no: String,
    pub status: String,
    pub old_case_no: String,
    pub new_case_no: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchRunSummary {
    pub id: i64,
    pub created_at: String,
    pub env_name: String,
    pub total_orders: i64,
    pub repaired_count: i64,
    pub uploaded_count: i64,
    pub items: Vec<BatchRunItemRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizePdfRequest {
    pub bytes_base64: String,
    #[serde(default)]
    pub limit_bytes: Option<usize>,
    #[serde(default)]
    pub start_level: Option<u8>,
    #[serde(default)]
    pub omit_unoptimized_bytes: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OptimizePdfRawMeta {
    pub level: u8,
    pub label: String,
    pub before_size: usize,
    pub after_size: usize,
    pub fonts_subset: usize,
    pub objects_merged: usize,
    pub lossy: bool,
    pub fits: bool,
    pub optimized: bool,
    pub page_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OptimizePdfResponse {
    pub bytes_base64: String,
    pub level: u8,
    pub label: String,
    pub before_size: usize,
    pub after_size: usize,
    pub fonts_subset: usize,
    pub objects_merged: usize,
    pub lossy: bool,
    pub fits: bool,
    pub optimized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugLogStatus {
    pub log_path: String,
    pub log_dir: String,
    pub exists: bool,
    pub size_bytes: u64,
    pub line_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertPhotoFileEntry {
    pub order_no: String,
    pub file_name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertPhotoFolderScanResponse {
    pub dir_path: String,
    pub files: Vec<CertPhotoFileEntry>,
    pub ignored_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertPhotoReadResponse {
    pub bytes_base64: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertBatchRunItemRecord {
    pub order_no: String,
    pub status: String,
    pub case_no: String,
    pub pdf_object: String,
    pub pic_seq: String,
    pub pic_object: String,
    pub audit_status: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertBatchRunSummary {
    pub id: i64,
    pub created_at: String,
    pub env_name: String,
    pub folder_path: String,
    pub only_abnormal: bool,
    pub total_orders: i64,
    pub repaired_count: i64,
    pub uploaded_count: i64,
    pub items: Vec<CertBatchRunItemRecord>,
}
