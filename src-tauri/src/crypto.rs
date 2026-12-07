use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use md5::{Digest as Md5Digest, Md5};
use num_bigint_dig::{BigInt, BigUint, ModInverse};
use rsa::{Pkcs1v15Sign, RsaPrivateKey};
use sha2::Sha256;

use crate::jks::SigningKeyMaterial;

/// 从 `SigningKeyMaterial`（n, d, p, q 十进制字符串）构造 `rsa::RsaPrivateKey`。
pub fn rsa_private_key_from_material(key: &SigningKeyMaterial) -> Result<RsaPrivateKey, String> {
    key.validate()?;
    let n = BigUint::parse_bytes(key.n.as_bytes(), 10)
        .ok_or_else(|| "密钥模数格式无效".to_string())?;
    let d = BigUint::parse_bytes(key.d.as_bytes(), 10)
        .ok_or_else(|| "密钥私钥指数格式无效".to_string())?;
    let p = BigUint::parse_bytes(key.p.as_bytes(), 10)
        .ok_or_else(|| "密钥素因子 p 格式无效".to_string())?;
    let q = BigUint::parse_bytes(key.q.as_bytes(), 10)
        .ok_or_else(|| "密钥素因子 q 格式无效".to_string())?;

    let one = BigUint::from(1u32);
    let p_minus_1 = &p - &one;
    let q_minus_1 = &q - &one;
    let gcd = biguint_gcd(p_minus_1.clone(), q_minus_1.clone());
    let lambda = (&p_minus_1 / &gcd) * &q_minus_1;

    let default_e = BigUint::from(65537u32);
    let e = if (&d * &default_e) % &lambda == one {
        default_e
    } else {
        let d_int = BigInt::from(d.clone());
        let lambda_int = BigInt::from(lambda.clone());
        let inv = d_int
            .mod_inverse(&lambda_int)
            .ok_or_else(|| "无法推导 RSA 公钥指数".to_string())?;
        let normalized = ((inv % &lambda_int) + &lambda_int) % &lambda_int;
        normalized
            .to_biguint()
            .ok_or_else(|| "无法推导 RSA 公钥指数".to_string())?
    };

    let mut private_key = RsaPrivateKey::from_components(n, e, d, vec![p, q])
        .map_err(|err| format!("RSA 私钥构造失败：{err}"))?;
    let _ = private_key.precompute();
    Ok(private_key)
}

fn biguint_gcd(mut a: BigUint, mut b: BigUint) -> BigUint {
    let zero = BigUint::from(0u32);
    while b != zero {
        let r = &a % &b;
        a = b;
        b = r;
    }
    a
}

/// 生成与服务端 `JwtTokenKeyStoreUtil` 100% 一致的 RS256 JWT（有效期 20 分钟）。
pub fn generate_jwt_token(
    key: &SigningKeyMaterial,
    login_no: &str,
    channel: &str,
) -> Result<String, String> {
    generate_jwt_token_at(key, login_no, channel, Utc::now().timestamp())
}

pub fn generate_jwt_token_at(
    key: &SigningKeyMaterial,
    login_no: &str,
    channel: &str,
    issued_at_secs: i64,
) -> Result<String, String> {
    let private_key = rsa_private_key_from_material(key)?;

    let header_json = serde_json::json!({ "alg": "RS256" });
    let payload_json = serde_json::json!({
        "loginNo": login_no,
        "channelCode": channel,
        "iss": channel,
        "sub": "token",
        "aud": "az",
        "iat": issued_at_secs,
        "exp": issued_at_secs + 1200,
    });

    let header_b64 = URL_SAFE_NO_PAD.encode(header_json.to_string().as_bytes());
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json.to_string().as_bytes());
    let message = format!("{header_b64}.{payload_b64}");

    let digest = Sha256::digest(message.as_bytes());
    let signature = private_key
        .sign(Pkcs1v15Sign::new::<Sha256>(), &digest)
        .map_err(|err| format!("RS256 签名失败：{err}"))?;

    let sig_b64 = URL_SAFE_NO_PAD.encode(signature);
    Ok(format!("{message}.{sig_b64}"))
}

/// 计算 32 位小写 hex MD5（对照 `lib/core/sign_pic_reupload.dart` 的 `computePicMd5`）。
pub fn compute_pic_md5(pic_content: &str) -> String {
    let digest = Md5::digest(pic_content.as_bytes());
    let mut out = String::with_capacity(32);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// 1:1 移植 `lib/core/contracts.dart` 的 `detectType`，基于实际文件魔数判断类型，
/// 并拦截网关/SSO 返回的 HTML 页面（覆盖 text / pdf / image / binary）。
pub fn detect_file_type(bytes: &[u8], expected: &str) -> Result<&'static str, String> {
    if bytes.starts_with(&[37, 80, 68, 70]) {
        return Ok("pdf");
    }
    if bytes.starts_with(&[137, 80, 78, 71])
        || bytes.starts_with(&[255, 216])
        || bytes.starts_with(&[71, 73, 70])
        || bytes.starts_with(&[66, 77])
    {
        return Ok("image");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok("image");
    }

    let sample_len = bytes.len().min(256);
    let sample = String::from_utf8_lossy(&bytes[..sample_len])
        .trim_start_matches('\u{feff}')
        .trim_start()
        .to_lowercase();
    if sample.starts_with("<!doctype html")
        || sample.starts_with("<html")
        || sample.starts_with("<script")
    {
        return Err("服务返回 HTML 页面，请检查地址或登录状态".to_string());
    }

    if expected == "text" {
        return Ok("text");
    }
    Ok("binary")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jks::import_key_bytes;
    use rsa::RsaPublicKey;
    use std::path::PathBuf;

    fn fixture_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join(name)
    }

    #[test]
    fn jwt_token_verifies_against_fixture_public_jwk() {
        let jks = std::fs::read(fixture_path("sample.jks")).expect("read sample.jks");
        let material = import_key_bytes(&jks, "fixture-password", "", "").unwrap();

        let token = generate_jwt_token_at(&material, "test", "test-channel", 1_789_171_200)
            .expect("generate jwt");
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);

        let header: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header["alg"], "RS256");

        let claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["loginNo"], "test");
        assert_eq!(claims["channelCode"], "test-channel");
        assert_eq!(claims["iss"], "test-channel");
        assert_eq!(claims["sub"], "token");
        assert_eq!(claims["aud"], "az");
        assert_eq!(claims["iat"], 1_789_171_200);
        assert_eq!(claims["exp"], 1_789_172_400);

        let jwk_raw = std::fs::read_to_string(fixture_path("public.json")).unwrap();
        let jwk: serde_json::Value = serde_json::from_str(&jwk_raw).unwrap();
        let n_bytes = URL_SAFE_NO_PAD
            .decode(jwk["n"].as_str().unwrap())
            .unwrap();
        let e_bytes = URL_SAFE_NO_PAD
            .decode(jwk["e"].as_str().unwrap())
            .unwrap();
        let public_key = RsaPublicKey::new(
            BigUint::from_bytes_be(&n_bytes),
            BigUint::from_bytes_be(&e_bytes),
        )
        .unwrap();

        let signing_input = format!("{}.{}", parts[0], parts[1]);
        let digest = Sha256::digest(signing_input.as_bytes());
        let sig_bytes = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        public_key
            .verify(Pkcs1v15Sign::new::<Sha256>(), &digest, &sig_bytes)
            .expect("RS256 signature must verify");
    }

    #[test]
    fn pic_md5_and_detect_file_type_match_dart() {
        assert_eq!(compute_pic_md5("hello"), "5d41402abc4b2a76b9719d911017c592");
        assert_eq!(detect_file_type(b"%PDF-1.7\n", "pdf").unwrap(), "pdf");
        assert_eq!(
            detect_file_type(&[137, 80, 78, 71, 13, 10, 26, 10], "image").unwrap(),
            "image"
        );
        assert_eq!(
            detect_file_type(&[255, 216, 255, 224], "image").unwrap(),
            "image"
        );
        assert_eq!(
            detect_file_type(b"RIFF\x00\x00\x00\x00WEBP", "image").unwrap(),
            "image"
        );
        assert_eq!(detect_file_type(b"{\"ok\":true}", "text").unwrap(), "text");
        assert!(detect_file_type(b"  <!DOCTYPE html><html></html>", "text").is_err());
        assert_eq!(detect_file_type(&[1, 2, 3, 4], "pdf").unwrap(), "binary");
    }
}
