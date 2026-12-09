mod client;
mod log_download;
mod logs;
mod obs;
mod query;
mod reupload;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

pub const ENDPOINT_WO_QUERY: &str = "/api/wo/queryList";
pub const ENDPOINT_WOBIZ_QUERY: &str = "/api/wobiz/queryList";
pub const ENDPOINT_WOSIGN_QUERY: &str = "/api/wosign/queryList";
pub const ENDPOINT_WOPIC_QUERY: &str = "/api/wopic/queryList";
pub const ENDPOINT_INTER_RESULT_QUERY: &str = "/api/inter/result/queryList";
pub const ENDPOINT_BIZ_DOWNLOAD: &str = "/agapi/biz/downloadBiz";
pub const ENDPOINT_OBS_DOWNLOAD: &str = "/test/un_look";
pub const ENDPOINT_OBS_UPLOAD: &str = "/test/look";
/// 甩单签字图片补传接口路径：严格保留 `/cmdjs00301/agapi/pic/save` 直接拼在 `baseUrl` 后。
pub const ENDPOINT_SIGN_PIC_SAVE: &str = "/cmdjs00301/agapi/pic/save";
pub const ENDPOINT_LOG_LIST: &str = "/log-file/list";
pub const ENDPOINT_LOG_DOWNLOAD: &str = "/log-file/download";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileResponse {
    pub path: String,
    pub size: usize,
    pub sha256: String,
}

pub use client::{build_http_client, endpoint_label, invalidate_auth_cache, invalidate_jwt_cache};
pub(crate) use client::value_as_string;
pub use logs::{download_log_file, list_log_files};
pub use obs::{
    backup_file_locally, backup_file_locally_in, decode_base64_payload, download_obs_file,
    download_obs_file_bytes, save_local_file, upload_obs_file,
};
pub use query::{
    build_table_query_endpoint_and_body, build_work_query_bodies, download_full_biz, query_table,
    query_work_linked, query_works, unwrap_full_biz_response,
};
pub use reupload::{
    build_sign_pic_save_url, parse_sign_pic_save_response, save_sign_picture, ParsedSignPicResponse,
};
