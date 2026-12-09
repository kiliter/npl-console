use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

use super::client::{
    sanitize_path_component, strip_windows_verbatim_prefix, truncate_log_bytes,
    MAX_STORED_LOG_BODY_BYTES,
};
use super::logs::parse_log_list_payload;
use super::*;
use crate::crypto::{compute_pic_md5, detect_file_type};
use crate::db::Database;
use crate::models::{
    ConnectionSettings, EnvironmentConfig, LogDownloadRequest, SignPicSaveRequest,
    TableQueryRequest, WorkQueryRequest,
};

#[test]
fn work_query_bodies_match_dart_contracts() {
    let by_case = build_work_query_bodies(&WorkQueryRequest {
        field: "caseNo".to_string(),
        value: "  CASE20260901  ".to_string(),
        start_month: "".to_string(),
        end_month: "".to_string(),
        range_mode: false,
        record_history: None,
    })
    .unwrap();
    assert_eq!(by_case, vec![json!({ "caseNo": "CASE20260901" })]);

    let range = build_work_query_bodies(&WorkQueryRequest {
        field: "phoneNo".to_string(),
        value: "13800138000".to_string(),
        start_month: "2025-11".to_string(),
        end_month: "2026-01".to_string(),
        range_mode: true,
        record_history: None,
    })
    .unwrap();
    assert_eq!(
        range,
        vec![
            json!({ "phoneNo": "13800138000", "opMonth": "202511" }),
            json!({ "phoneNo": "13800138000", "opMonth": "202512" }),
            json!({ "phoneNo": "13800138000", "opMonth": "202601" }),
        ]
    );

    assert!(build_work_query_bodies(&WorkQueryRequest {
        field: "phoneNo".to_string(),
        value: "13800138000".to_string(),
        start_month: "2026-03".to_string(),
        end_month: "2026-01".to_string(),
        range_mode: true,
        record_history: None,
    })
    .is_err());

    assert!(build_work_query_bodies(&WorkQueryRequest {
        field: "sysAccept".to_string(),
        value: "123".to_string(),
        start_month: "2025-01".to_string(),
        end_month: "2026-01".to_string(),
        range_mode: true,
        record_history: None,
    })
    .is_err());

    // 拒绝带正负号或非法年份的伪 YYYY-MM 字符串
    for bad_month in ["-202-01", "+202-01", "2026-+1", "2026--1", "1969-12"] {
        assert!(
            build_work_query_bodies(&WorkQueryRequest {
                field: "phoneNo".to_string(),
                value: "13800138000".to_string(),
                start_month: bad_month.to_string(),
                end_month: bad_month.to_string(),
                range_mode: false,
                record_history: None,
            })
            .is_err(),
            "should reject malformed month {bad_month}"
        );
    }
}

#[test]
fn table_query_body_matches_dart_contracts() {
    let (ep, body) = build_table_query_endpoint_and_body(&TableQueryRequest {
        table: "wopicinfo".to_string(),
        case_no: None,
        sys_accept: Some("ACC100".to_string()),
        pic_seq: None,
        op_month: Some("2026-09".to_string()),
        inter_url: None,
        ret_code: None,
    })
    .unwrap();
    assert_eq!(ep, ENDPOINT_WOPIC_QUERY);
    assert_eq!(body, json!({ "picSeq": "ACC100", "opMonth": "202609" }));

    // 兼容工单原始无横杠 opMonth (YYYYMM) 直接按 picSeq 查询附加图片
    let (ep_compact, body_compact) = build_table_query_endpoint_and_body(&TableQueryRequest {
        table: "wopicinfo".to_string(),
        case_no: None,
        sys_accept: None,
        pic_seq: Some("20261122001".to_string()),
        op_month: Some("202611".to_string()),
        inter_url: None,
        ret_code: None,
    })
    .unwrap();
    assert_eq!(ep_compact, ENDPOINT_WOPIC_QUERY);
    assert_eq!(body_compact, json!({ "picSeq": "20261122001", "opMonth": "202611" }));

    assert!(build_table_query_endpoint_and_body(&TableQueryRequest {
        table: "interResult".to_string(),
        case_no: None,
        sys_accept: None,
        pic_seq: None,
        op_month: Some("2026-09".to_string()),
        inter_url: Some("/foo".to_string()),
        ret_code: None,
    })
    .is_err());

    let (ep2, body2) = build_table_query_endpoint_and_body(&TableQueryRequest {
        table: "interResult".to_string(),
        case_no: Some("C001".to_string()),
        sys_accept: None,
        pic_seq: None,
        op_month: Some("2026-10".to_string()),
        inter_url: Some("/agapi/test".to_string()),
        ret_code: Some("0".to_string()),
    })
    .unwrap();
    assert_eq!(ep2, ENDPOINT_INTER_RESULT_QUERY);
    assert_eq!(
        body2,
        json!({
            "interUrl": "/agapi/test",
            "retCode": "0",
            "caseNo": "C001",
            "opMonth": "202610"
        })
    );
}

#[test]
fn full_biz_unwraps_nested_envelopes_and_preserves_xml() {
    let inner = json!({ "orderId": "A1", "result": "biz-value", "data": [1, 2] });
    let mid = json!({
        "result": 0,
        "desc": "ok",
        "data": serde_json::to_string(&inner).unwrap()
    });
    let outer = json!({
        "result": 0,
        "desc": "ok",
        "data": serde_json::to_string(&mid).unwrap()
    });
    let unwrapped = unwrap_full_biz_response(outer.to_string().as_bytes()).unwrap();
    let parsed: Value = serde_json::from_str(&unwrapped).unwrap();
    assert_eq!(parsed, inner);

    let xml_outer = json!({ "result": 0, "desc": "ok", "data": "<root><id>1</id></root>" });
    let xml_res = unwrap_full_biz_response(xml_outer.to_string().as_bytes()).unwrap();
    assert_eq!(xml_res, "<root><id>1</id></root>");
}

#[test]
fn sign_pic_url_preserves_base_path_and_parses_302_and_business_codes() {
    assert_eq!(
        build_sign_pic_save_url("https://host.local/js/nplmgr/"),
        "https://host.local/js/nplmgr/cmdjs00301/agapi/pic/save"
    );

    let redirect = parse_sign_pic_save_response(302, "", 45, "https://sso.local/login");
    assert!(!redirect.success);
    assert_eq!(redirect.status_code, 302);
    assert_eq!(redirect.location, "https://sso.local/login");
    assert!(redirect.message.contains("重定向至 https://sso.local/login"));
    assert!(redirect.detail.contains("Location: https://sso.local/login"));

    let biz_ok = parse_sign_pic_save_response(200, r#"{"result":"0","desc":"保存成功"}"#, 22, "");
    assert!(biz_ok.success);
    assert_eq!(biz_ok.message, "补传成功：保存成功");

    let biz_fail =
        parse_sign_pic_save_response(200, r#"{"retCode":"9999","retMsg":"签字缺失"}"#, 30, "");
    assert!(!biz_fail.success);
    assert!(biz_fail.message.contains("9999"));
    assert!(biz_fail.message.contains("签字缺失"));

    // HTTP 200 返回 HTML（SSO 登录页/网关错误页）绝不能误判为补传成功
    for html in [
        "<!DOCTYPE html><html><body>SSO Login</body></html>",
        "\u{feff}  <html><head><title>Error</title></head></html>",
        "<script>window.location='/login'</script>",
    ] {
        let html_res = parse_sign_pic_save_response(200, html, 18, "");
        assert!(!html_res.success, "HTML response must fail: {html}");
        assert!(html_res.message.contains("HTML"));
    }

    // OBS 下载魔数检测应对 pdf / image / binary 同样拦截 HTML 网关页
    assert!(detect_file_type(b"<!DOCTYPE html><html>SSO</html>", "pdf").is_err());
    assert!(detect_file_type(b"<html><body>Login</body></html>", "image").is_err());
    assert!(detect_file_type(b"<script>location='/'</script>", "binary").is_err());
}

#[test]
fn sanitize_path_component_and_backup_non_overwrite_and_settings_validation() {
    // Windows 非法字符、控制字符、尾随点空格组合、保留设备名、超长截断
    assert_eq!(sanitize_path_component("a\tb\nc\r\x07:x?.pdf"), "a_b_c___x_.pdf");
    assert_eq!(sanitize_path_component("foo . . "), "foo");
    assert_eq!(sanitize_path_component("CON"), "_CON");
    assert_eq!(sanitize_path_component("nul.pdf"), "_nul.pdf");
    assert_eq!(sanitize_path_component("Com1.log"), "_Com1.log");
    assert_eq!(sanitize_path_component("lpt9"), "_lpt9");

    let long_name = format!("{}.pdf", "a".repeat(200));
    let sanitized_long = sanitize_path_component(&long_name);
    assert!(sanitized_long.ends_with(".pdf"));
    assert!(sanitized_long.chars().count() <= 120);

    // Windows canonicalize UNC 前缀剥离
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\C:\Users\Alice\Downloads\a.pdf"),
        r"C:\Users\Alice\Downloads\a.pdf"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\UNC\server\share\a.pdf"),
        r"\\server\share\a.pdf"
    );
    assert_eq!(
        strip_windows_verbatim_prefix("/Users/alice/Downloads/a.pdf"),
        "/Users/alice/Downloads/a.pdf"
    );

    // 重复备份同一文件名时不覆盖原始备份
    let tmp = std::env::temp_dir().join(format!(
        "npl_backup_no_overwrite_{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let b1 = backup_file_locally_in(&tmp, "CASE001.pdf", &STANDARD.encode(b"%PDF-1.7 orig"), Some("CASE001"))
        .unwrap();
    let b2 = backup_file_locally_in(&tmp, "CASE001.pdf", &STANDARD.encode(b"%PDF-1.7 edit"), Some("CASE001"))
        .unwrap();
    assert_ne!(b1.path, b2.path);
    assert_eq!(fs::read(&b1.path).unwrap(), b"%PDF-1.7 orig");
    assert_eq!(fs::read(&b2.path).unwrap(), b"%PDF-1.7 edit");

    // save_local_file 原子覆盖不残留临时文件
    let save_target = tmp.join("saved.bin");
    save_local_file(save_target.to_str().unwrap(), &STANDARD.encode(b"v1")).unwrap();
    save_local_file(save_target.to_str().unwrap(), &STANDARD.encode(b"v2-updated")).unwrap();
    assert_eq!(fs::read(&save_target).unwrap(), b"v2-updated");
    let _ = fs::remove_dir_all(&tmp);

    // 非激活环境允许空 base_url，激活环境必须填写合法 HTTP/HTTPS 地址
    let valid_with_placeholder = ConnectionSettings {
        environments: vec![
            EnvironmentConfig {
                id: None,
                name: "生产".to_string(),
                base_url: "https://prod.example.com/npl".to_string(),
                web_base_url: String::new(),
            },
            EnvironmentConfig {
                id: None,
                name: "测试占位".to_string(),
                base_url: String::new(),
                web_base_url: String::new(),
            },
        ],
        active: 0,
        bucket: String::new(),
        login_no: "ops01".to_string(),
        channel: "az".to_string(),
        theme: "crystal-aurora".to_string(),
        github_proxy: String::new(),
    };
    assert!(valid_with_placeholder.validate().is_ok());

    let mut invalid_active = valid_with_placeholder.clone();
    invalid_active.active = 1;
    assert!(invalid_active.validate().is_err());

    let mut invalid_inactive_url = valid_with_placeholder;
    invalid_inactive_url.environments[1].base_url = "ftp://invalid.example.com".to_string();
    assert!(invalid_inactive_url.validate().is_err());
}

#[test]
fn log_list_parser_and_local_backup_work() {
    let payload = json!({
        "resultCode": "0",
        "instances": [
            {
                "instance": "10.0.0.8:8080",
                "pod": "npl-svc-0",
                "status": "OK",
                "message": "",
                "entries": [
                    {
                        "path": "app/npl.log",
                        "type": "FILE",
                        "size": 2048,
                        "lastModified": "2026-12-04 10:00:00",
                        "fileKey": "ino-1"
                    }
                ]
            }
        ]
    });
    let parsed = parse_log_list_payload(payload.to_string().as_bytes(), 200, "服务", "N").unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].host, "10.0.0.8");
    assert_eq!(parsed[0].unique_key, "N|10.0.0.8:8080");
    assert_eq!(parsed[0].display_title, "中心 N · npl-svc-0");
    assert_eq!(parsed[0].entries[0].name, "npl.log");

    let tmp = std::env::temp_dir().join(format!(
        "npl_backup_test_{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let res = backup_file_locally_in(
        &tmp,
        "../CASE001.pdf",
        &STANDARD.encode(b"%PDF-1.7 test"),
        Some("20261204/batch"),
    )
    .unwrap();
    assert_eq!(res.size, 13);
    assert_eq!(res.sha256.len(), 64);
    assert!(Path::new(&res.path).exists());
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn base64_fast_path_and_utf8_log_truncation_work() {
    let raw = b"hello world pdf bytes";
    let b64 = STANDARD.encode(raw);
    assert_eq!(decode_base64_payload(&b64).unwrap(), raw);
    assert_eq!(
        decode_base64_payload(&format!("data:application/pdf;base64,{b64}")).unwrap(),
        raw
    );
    let spaced = format!("  {}\n  {}  ", &b64[..8], &b64[8..]);
    assert_eq!(decode_base64_payload(&spaced).unwrap(), raw);

    // 构造超过 64KB 且在截断边界处落在多字节中文字符中间的字节流
    let mut big = "a".repeat(MAX_STORED_LOG_BODY_BYTES - 1);
    big.push_str("中文截断边界测试");
    let truncated = truncate_log_bytes(big.as_bytes());
    assert!(truncated.contains("接口日志已截断保留前"));
    assert!(truncated.starts_with(&"a".repeat(MAX_STORED_LOG_BODY_BYTES - 1)));
    assert!(!truncated.contains('\u{FFFD}'));

    // 验证全局共享 HTTP 客户端构造与 JWT 缓存清空接口可安全重复调用
    assert!(build_http_client().is_ok());
    assert!(build_http_client().is_ok());
    invalidate_jwt_cache();
}

#[tokio::test]
async fn sign_pic_reupload_302_and_log_chunk_409_relocate_end_to_end() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else {
        // 受限沙箱若禁止本地回环监听则跳过网络集成断言。
        return;
    };
    let addr = listener.local_addr().unwrap();
    // 探测本地回环连接是否被沙箱禁用（如禁用则跳过网络集成断言）。
    let probe = tokio::net::TcpStream::connect(addr).await;
    if probe.is_err() {
        return;
    }
    let _ = listener.accept().await;
    drop(probe);

    let server = tokio::spawn(async move {
        // 处理 5 次请求：
        // 1) POST /js/nplmgr/cmdjs00301/agapi/pic/save -> 302 Location
        // 2) POST /js/nplmgr/log-file/download offset=0 -> 200 chunk1 ("hello ")
        // 3) POST /js/nplmgr/log-file/download offset=6 -> 409 rotated
        // 4) POST /js/nplmgr/log-file/list -> returns rotated path "app/npl.log.1"
        // 5) POST /js/nplmgr/log-file/download offset=6 path=app/npl.log.1 -> 200 chunk2 ("world!")
        for step in 0..5 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 16384];
            let n = socket.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();

            let resp = match step {
                0 => {
                    assert!(
                        req_text.starts_with("POST /js/nplmgr/cmdjs00301/agapi/pic/save "),
                        "unexpected request line: {req_text}"
                    );
                    assert!(req_text.to_lowercase().contains("kkk:"));
                    assert!(req_text.to_lowercase().contains("agauthorization:"));
                    "HTTP/1.1 302 Found\r\nConnection: close\r\nLocation: https://sso.internal/login\r\nContent-Length: 8\r\n\r\nredirect"
                        .as_bytes()
                        .to_vec()
                }
                1 => {
                    assert!(req_text.contains("/js/nplmgr/log-file/download?"));
                    assert!(req_text.contains("offset=0"));
                    b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/octet-stream\r\nX-File-Size: 12\r\nX-Chunk-Offset: 0\r\nX-File-Key: ino-42\r\nX-File-Name: npl.log\r\nContent-Length: 6\r\n\r\nhello ".to_vec()
                }
                2 => {
                    assert!(req_text.contains("offset=6"));
                    b"HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}".to_vec()
                }
                3 => {
                    assert!(req_text.contains("/js/nplmgr/log-file/list?centerflag=N"));
                    let body = json!({
                        "resultCode": "0",
                        "instances": [{
                            "instance": "10.0.0.8:8080",
                            "pod": "pod-0",
                            "status": "OK",
                            "entries": [{
                                "path": "app/npl.log.1",
                                "type": "FILE",
                                "size": 12,
                                "lastModified": "2026-12-04",
                                "fileKey": "ino-42"
                            }]
                        }]
                    })
                    .to_string();
                    format!(
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .into_bytes()
                }
                4 => {
                    assert!(req_text.contains("npl.log.1"));
                    assert!(req_text.contains("offset=6"));
                    b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/octet-stream\r\nX-File-Size: 12\r\nX-Chunk-Offset: 6\r\nX-File-Key: ino-42\r\nX-File-Name: npl.log.1\r\nContent-Length: 6\r\n\r\nworld!".to_vec()
                }
                _ => unreachable!(),
            };
            socket.write_all(&resp).await.unwrap();
        }
    });

    let tmp = std::env::temp_dir().join(format!(
        "npl_api_e2e_{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    fs::create_dir_all(&tmp).unwrap();
    let db = Arc::new(Mutex::new(Database::open_at(tmp.join("test.db")).unwrap()));

    let fixture_jks = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("sample.jks");
    let jks_bytes = fs::read(fixture_jks).unwrap();
    let key_mat = crate::jks::import_key_bytes(&jks_bytes, "fixture-password", "", "").unwrap();

    {
        let guard = db.lock().unwrap();
        guard.save_signing_key(&key_mat).unwrap();
        guard
            .save_settings(&ConnectionSettings {
                environments: vec![EnvironmentConfig {
                    id: None,
                    name: "联调测试".to_string(),
                    base_url: format!("http://{addr}/js/nplmgr"),
                    web_base_url: format!("http://{addr}/js/nplweb"),
                }],
                active: 0,
                bucket: String::new(),
                login_no: "ops01".to_string(),
                channel: "NPL_MAINT".to_string(),
                theme: "crystal-aurora".to_string(),
                github_proxy: String::new(),
            })
            .unwrap();
    }

    let client = reqwest::Client::builder()
        .no_proxy()
        .danger_accept_invalid_certs(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();

    // 1) 甩单签字图片补传：不跟随 302，完整捕获 Location、脱敏 picContent、写入 reupload_history
    let pic_b64 = STANDARD.encode(vec![0xFFu8, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]);
    let res = save_sign_picture(
        &db,
        &client,
        &SignPicSaveRequest {
            crm_id: "CRM001".to_string(),
            pic_seq: "SEQ001".to_string(),
            region: "12".to_string(),
            pic_content: pic_b64.clone(),
            cust_type: "3".to_string(),
            sign_type: "1".to_string(),
            source_label: "本地图片".to_string(),
            image_size: 8,
        },
    )
    .await
    .unwrap();
    assert!(!res.success);
    assert_eq!(res.status_code, 302);
    assert_eq!(res.location, "https://sso.internal/login");
    assert_eq!(res.pic_md5, compute_pic_md5(&pic_b64));
    assert_eq!(
        res.request_url,
        format!("http://{addr}/js/nplmgr/cmdjs00301/agapi/pic/save")
    );

    let logs = db.lock().unwrap().list_api_logs(10).unwrap();
    assert_eq!(logs.len(), 1);
    assert!(logs[0].request_body.contains("<base64 省略"));
    assert!(!logs[0].request_body.contains(&pic_b64));
    assert!(!logs[0].request_body.contains("kkk"));

    let reuploads = db.lock().unwrap().list_reupload_history(10).unwrap();
    assert_eq!(reuploads.len(), 1);
    assert_eq!(reuploads[0].status_code, 302);
    assert_eq!(reuploads[0].pic_md5, res.pic_md5);

    // 2) 日志分片下载 + 409 轮转重新定位
    let log_out = tmp.join("downloaded.log");
    let dl = download_log_file(
        &db,
        &client,
        &LogDownloadRequest {
            app: "server".to_string(),
            center_flag: "N".to_string(),
            instance: "10.0.0.8:8080".to_string(),
            path: "app/npl.log".to_string(),
            file_key: "ino-42".to_string(),
            save_path: Some(log_out.to_string_lossy().into_owned()),
        },
    )
    .await
    .unwrap();
    assert_eq!(dl.size, 12);
    assert_eq!(dl.file_name, "npl.log.1");
    assert_eq!(fs::read_to_string(&log_out).unwrap(), "hello world!");

    server.await.unwrap();
    let _ = fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn query_works_record_history_isolation_and_auth_cache_invalidation() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else {
        return;
    };
    let addr = listener.local_addr().unwrap();
    if tokio::net::TcpStream::connect(addr).await.is_err() {
        return;
    }
    let _ = listener.accept().await;

    let server = tokio::spawn(async move {
        for _ in 0..3 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = socket.read(&mut buf).await.unwrap();
            let body = r#"[{"caseNo":"CASE_E2E_1"}]"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let tmp = std::env::temp_dir().join(format!(
        "npl_api_hist_iso_{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    fs::create_dir_all(&tmp).unwrap();
    let db = Arc::new(Mutex::new(Database::open_at(tmp.join("test.db")).unwrap()));

    let fixture_jks = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("sample.jks");
    let key_mat =
        crate::jks::import_key_bytes(&fs::read(fixture_jks).unwrap(), "fixture-password", "", "")
            .unwrap();

    {
        let guard = db.lock().unwrap();
        guard.save_signing_key(&key_mat).unwrap();
        guard
            .save_settings(&ConnectionSettings {
                environments: vec![
                    EnvironmentConfig {
                        id: None,
                        name: "环境A".to_string(),
                        base_url: format!("http://{addr}/env_a"),
                        web_base_url: String::new(),
                    },
                    EnvironmentConfig {
                        id: None,
                        name: "环境B".to_string(),
                        base_url: format!("http://{addr}/env_b"),
                        web_base_url: String::new(),
                    },
                ],
                active: 0,
                bucket: String::new(),
                login_no: "ops01".to_string(),
                channel: "NPL_MAINT".to_string(),
                theme: "crystal-aurora".to_string(),
                github_proxy: String::new(),
            })
            .unwrap();
    }

    let client = reqwest::Client::builder()
        .no_proxy()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();

    // 1) 手工查询（record_history = None -> 默认 true）应写入 query_history
    let r1 = query_works(
        &db,
        &client,
        &WorkQueryRequest {
            field: "caseNo".to_string(),
            value: "MANUAL_001".to_string(),
            start_month: String::new(),
            end_month: String::new(),
            range_mode: false,
            record_history: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(r1.works.len(), 1);
    assert_eq!(db.lock().unwrap().list_query_history(10).unwrap().len(), 1);

    // 2) 批量查询（record_history = Some(false)）绝不污染手工查询历史
    let _ = query_works(
        &db,
        &client,
        &WorkQueryRequest {
            field: "sysAccept".to_string(),
            value: "BATCH_999".to_string(),
            start_month: "2026-11".to_string(),
            end_month: "2026-11".to_string(),
            range_mode: false,
            record_history: Some(false),
        },
    )
    .await
    .unwrap();
    let hist = db.lock().unwrap().list_query_history(10).unwrap();
    assert_eq!(hist.len(), 1);
    assert_eq!(hist[0].value, "MANUAL_001");

    // 3) 切换环境后鉴权上下文缓存自动失效，后续请求日志立即使用“环境B”与 /env_b
    db.lock().unwrap().select_environment(1).unwrap();
    let _ = query_works(
        &db,
        &client,
        &WorkQueryRequest {
            field: "caseNo".to_string(),
            value: "BATCH_AFTER_SWITCH".to_string(),
            start_month: String::new(),
            end_month: String::new(),
            range_mode: false,
            record_history: Some(false),
        },
    )
    .await
    .unwrap();
    let summaries = db.lock().unwrap().list_api_log_summaries(10).unwrap();
    assert_eq!(summaries[0].env_name, "环境B");
    assert!(summaries[0].url.contains("/env_b/"));
    assert!(summaries[0].body_omitted);

    server.await.unwrap();
    let _ = fs::remove_dir_all(&tmp);
}
