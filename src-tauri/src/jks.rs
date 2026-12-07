use base64::{engine::general_purpose::STANDARD, Engine as _};
use num_bigint_dig::BigUint;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::fmt;
use zeroize::Zeroize;

const JKS_MAGIC: u32 = 0xfeed_feed;
const JKS_KEY_PROTECTOR_OID: [u8; 10] = [43, 6, 1, 4, 1, 42, 2, 17, 1, 1];
const SECURE_RECORD_ERROR: &str = "安全存储中的密钥格式异常，请重新导入密钥库";

/// 与旧版 Flutter `signing-key.json` 100% 兼容的 RSA 私钥参数（十进制大整数字符串）。
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SigningKeyMaterial {
    pub version: u32,
    pub alias: String,
    pub n: String,
    pub d: String,
    pub p: String,
    pub q: String,
}

impl Drop for SigningKeyMaterial {
    fn drop(&mut self) {
        self.n.zeroize();
        self.d.zeroize();
        self.p.zeroize();
        self.q.zeroize();
    }
}

impl fmt::Debug for SigningKeyMaterial {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SigningKeyMaterial")
            .field("version", &self.version)
            .field("alias", &self.alias)
            .field("n", &"<redacted>")
            .field("d", &"<redacted>")
            .field("p", &"<redacted>")
            .field("q", &"<redacted>")
            .finish()
    }
}

impl SigningKeyMaterial {
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(SECURE_RECORD_ERROR.to_string());
        }
        let n = BigUint::parse_bytes(self.n.as_bytes(), 10)
            .ok_or_else(|| SECURE_RECORD_ERROR.to_string())?;
        let d = BigUint::parse_bytes(self.d.as_bytes(), 10)
            .ok_or_else(|| SECURE_RECORD_ERROR.to_string())?;
        let p = BigUint::parse_bytes(self.p.as_bytes(), 10)
            .ok_or_else(|| SECURE_RECORD_ERROR.to_string())?;
        let q = BigUint::parse_bytes(self.q.as_bytes(), 10)
            .ok_or_else(|| SECURE_RECORD_ERROR.to_string())?;
        let one = BigUint::from(1u32);
        if p <= one || q <= one || d <= one || n != &p * &q {
            return Err(SECURE_RECORD_ERROR.to_string());
        }
        Ok(())
    }

    pub fn to_secure_json(&self) -> Result<String, String> {
        self.validate()?;
        serde_json::to_string(self).map_err(|_| SECURE_RECORD_ERROR.to_string())
    }

    pub fn from_secure_json(record: &str) -> Result<Self, String> {
        let parsed: Self =
            serde_json::from_str(record).map_err(|_| SECURE_RECORD_ERROR.to_string())?;
        parsed.validate()?;
        Ok(parsed)
    }
}

/// 1:1 移植 `JwtSigner.import`：支持 OpenJDK JKS（0xfeedfeed）与 PKCS#8 PEM/DER 私钥。
pub fn import_key_bytes(
    bytes: &[u8],
    password: &str,
    key_password: &str,
    alias: &str,
) -> Result<SigningKeyMaterial, String> {
    if bytes.len() >= 4
        && u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == JKS_MAGIC
    {
        return import_jks(bytes, password, key_password, alias);
    }

    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    let der_owned: Vec<u8>;
    let der: &[u8] = if let Some(pem_body) = extract_pkcs8_pem_body(trimmed)? {
        der_owned = STANDARD
            .decode(pem_body.as_bytes())
            .map_err(|_| "私钥不是 PKCS#8 格式".to_string())?;
        &der_owned
    } else if trimmed.contains("-----BEGIN ") {
        return Err("请选择 PKCS#8 PEM（BEGIN PRIVATE KEY）或 JKS 文件".to_string());
    } else {
        bytes
    };

    parse_pkcs8_rsa_key(der, "PKCS#8")
}

/// 仅提取 `-----BEGIN PRIVATE KEY-----` 与 `-----END PRIVATE KEY-----` 之间的 Base64 正文，
/// 兼容 `openssl pkcs12 -nodes` 前置 `Bag Attributes` 注释以及含证书链的多区块 PEM 文件。
fn extract_pkcs8_pem_body(text: &str) -> Result<Option<String>, String> {
    const BEGIN: &str = "-----BEGIN PRIVATE KEY-----";
    const END: &str = "-----END PRIVATE KEY-----";

    let mut in_block = false;
    let mut found_end = false;
    let mut out = String::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if !in_block {
            if trimmed == BEGIN {
                in_block = true;
            }
            continue;
        }
        if trimmed == END {
            found_end = true;
            break;
        }
        if trimmed.starts_with("-----") && trimmed.ends_with("-----") {
            return Err("私钥不是 PKCS#8 格式".to_string());
        }
        for ch in trimmed.chars() {
            if !ch.is_whitespace() {
                out.push(ch);
            }
        }
    }

    if !in_block {
        return Ok(None);
    }
    if !found_end || out.is_empty() {
        return Err("私钥不是 PKCS#8 格式".to_string());
    }
    Ok(Some(out))
}

fn password_utf16be(value: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(value.len() * 2);
    for unit in value.encode_utf16() {
        out.push((unit >> 8) as u8);
        out.push((unit & 0xff) as u8);
    }
    out
}

fn sha1_concat(parts: &[&[u8]]) -> [u8; 20] {
    let mut hasher = Sha1::new();
    for part in parts {
        hasher.update(part);
    }
    let digest = hasher.finalize();
    let mut out = [0u8; 20];
    out.copy_from_slice(&digest);
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn import_jks(
    bytes: &[u8],
    password: &str,
    key_password: &str,
    alias: &str,
) -> Result<SigningKeyMaterial, String> {
    if bytes.len() < 32 {
        return Err("JKS 文件不完整".to_string());
    }
    let content = &bytes[..bytes.len() - 20];
    let stored_digest = &bytes[bytes.len() - 20..];

    let mut pass = password_utf16be(password);
    let expected = sha1_concat(&[&pass, b"Mighty Aphrodite", content]);
    let verified = constant_time_eq(&expected, stored_digest);
    pass.zeroize();
    if !verified {
        return Err("密钥库密码错误或 JKS 文件损坏".to_string());
    }

    let mut reader = ByteReader::new(content);
    let _magic = reader.number(4)?;
    let version = reader.number(4)?;
    let count = reader.number(4)?;
    if (version != 1 && version != 2) || count > 10_000 {
        return Err("不支持的 JKS 版本或条目数量".to_string());
    }

    let mut keys: Vec<(String, &[u8])> = Vec::new();
    for _ in 0..count {
        let tag = reader.number(4)?;
        let name = reader.text()?;
        reader.take(8)?; // timestamp
        match tag {
            1 => {
                let enc_len = reader.number(4)? as usize;
                let enc_bytes = reader.take(enc_len)?;
                if let Some(existing) = keys
                    .iter_mut()
                    .find(|(k, _)| k.eq_ignore_ascii_case(&name) || k.to_lowercase() == name.to_lowercase())
                {
                    existing.0 = name;
                    existing.1 = enc_bytes;
                } else {
                    keys.push((name, enc_bytes));
                }
                let chain_len = reader.number(4)?;
                if chain_len > 10_000 {
                    return Err("JKS 证书链长度异常".to_string());
                }
                for _ in 0..chain_len {
                    skip_certificate(&mut reader, version)?;
                }
            }
            2 => {
                skip_certificate(&mut reader, version)?;
            }
            _ => return Err("未知 JKS 条目类型".to_string()),
        }
    }

    if reader.position != content.len() {
        return Err("JKS 尾部内容异常".to_string());
    }

    if keys.is_empty() {
        return Err("JKS 文件中不包含私钥条目".to_string());
    }

    let alias_trimmed = alias.trim();
    let alias_lower = alias_trimmed.to_lowercase();
    let exact: Vec<&(String, &[u8])> = if alias_trimmed.is_empty() {
        Vec::new()
    } else {
        keys.iter()
            .filter(|(name, _)| name == alias_trimmed)
            .collect()
    };
    let matched: Vec<&(String, &[u8])> = if exact.len() == 1 {
        exact
    } else {
        keys.iter()
            .filter(|(name, _)| alias_trimmed.is_empty() || name.to_lowercase() == alias_lower)
            .collect()
    };

    if matched.len() != 1 {
        let available: Vec<&str> = keys.iter().map(|(k, _)| k.as_str()).collect();
        return Err(format!("请指定私钥别名，可选：{}", available.join("、")));
    }

    let (chosen_alias, encrypted) = matched[0];
    let effective_password = if key_password.is_empty() {
        password
    } else {
        key_password
    };
    recover_key_protector(encrypted, effective_password, chosen_alias)
}

fn skip_certificate(reader: &mut ByteReader<'_>, version: u32) -> Result<(), String> {
    if version == 2 {
        let _cert_type = reader.text()?;
    }
    let cert_len = reader.number(4)? as usize;
    reader.take(cert_len)?;
    Ok(())
}

/// Sun JKS 私钥保护机制（OID 1.3.6.1.4.1.42.2.17.1.1）：盐值 + 迭代 SHA-1 异或 + 校验摘要。
fn recover_key_protector(
    encrypted: &[u8],
    password: &str,
    alias: &str,
) -> Result<SigningKeyMaterial, String> {
    let outer = DerTlv::read(encrypted, 0)?;
    let algorithm = DerTlv::read(outer.bytes, 0)?;
    let oid = DerTlv::read(algorithm.bytes, 0)?;
    let data = DerTlv::read(outer.bytes, algorithm.end)?;

    if outer.tag != 48
        || algorithm.tag != 48
        || oid.tag != 6
        || data.tag != 4
        || !constant_time_eq(oid.bytes, &JKS_KEY_PROTECTOR_OID)
    {
        return Err("不支持的 JKS 私钥保护算法".to_string());
    }

    let value = data.bytes;
    if value.len() <= 40 {
        return Err("JKS 私钥内容不完整".to_string());
    }

    let mut pass = password_utf16be(password);
    let plain_len = value.len() - 40;
    let mut plain = vec![0u8; plain_len];
    let mut digest = [0u8; 20];
    digest.copy_from_slice(&value[..20]);

    let result = (|| -> Result<SigningKeyMaterial, String> {
        for offset in (0..plain_len).step_by(20) {
            digest = sha1_concat(&[&pass, &digest]);
            let chunk = (plain_len - offset).min(20);
            for j in 0..chunk {
                plain[offset + j] = value[20 + offset + j] ^ digest[j];
            }
        }
        let check = sha1_concat(&[&pass, &plain]);
        if !constant_time_eq(&check, &value[value.len() - 20..]) {
            return Err("私钥密码错误，可能与密钥库密码不同".to_string());
        }
        parse_pkcs8_rsa_key(&plain, alias)
    })();

    pass.zeroize();
    plain.zeroize();
    digest.zeroize();
    result
}

fn parse_pkcs8_rsa_key(bytes: &[u8], alias: &str) -> Result<SigningKeyMaterial, String> {
    let outer = DerTlv::read(bytes, 0)?;
    let version = DerTlv::read(outer.bytes, 0)?;
    let algorithm = DerTlv::read(outer.bytes, version.end)?;
    let private_key = DerTlv::read(outer.bytes, algorithm.end)?;

    if outer.tag != 48 || private_key.tag != 4 {
        return Err("私钥不是 PKCS#8 格式".to_string());
    }

    let rsa = DerTlv::read(private_key.bytes, 0)?;
    if rsa.tag != 48 {
        return Err("私钥不是 RSA 格式".to_string());
    }

    let mut integers: Vec<BigUint> = Vec::new();
    let mut position = 0usize;
    while position < rsa.bytes.len() {
        let item = DerTlv::read(rsa.bytes, position)?;
        if item.tag != 2 {
            return Err("私钥不是 RSA 格式".to_string());
        }
        integers.push(BigUint::from_bytes_be(item.bytes));
        position = item.end;
    }

    if integers.len() != 9 || integers[0] != BigUint::from(0u32) {
        return Err("不支持的 RSA 私钥结构".to_string());
    }

    let material = SigningKeyMaterial {
        version: 1,
        alias: alias.to_string(),
        n: integers[1].to_str_radix(10),
        d: integers[3].to_str_radix(10),
        p: integers[4].to_str_radix(10),
        q: integers[5].to_str_radix(10),
    };
    material.validate()?;
    Ok(material)
}

struct ByteReader<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> ByteReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self
            .position
            .checked_add(count)
            .ok_or_else(|| "密钥文件长度异常".to_string())?;
        if end > self.bytes.len() {
            return Err("密钥文件长度异常".to_string());
        }
        let slice = &self.bytes[self.position..end];
        self.position = end;
        Ok(slice)
    }

    fn number(&mut self, count: usize) -> Result<u32, String> {
        let slice = self.take(count)?;
        let mut value = 0u32;
        for &byte in slice {
            value = value
                .checked_mul(256)
                .and_then(|v| v.checked_add(byte as u32))
                .ok_or_else(|| "密钥文件长度异常".to_string())?;
        }
        Ok(value)
    }

    fn text(&mut self) -> Result<String, String> {
        let len = self.number(2)? as usize;
        let data = self.take(len)?;
        Ok(String::from_utf8_lossy(data).into_owned())
    }
}

struct DerTlv<'a> {
    tag: u8,
    end: usize,
    bytes: &'a [u8],
}

impl<'a> DerTlv<'a> {
    fn read(bytes: &'a [u8], offset: usize) -> Result<Self, String> {
        let mut reader = ByteReader::new(bytes);
        reader.position = offset;
        let tag = reader.number(1)? as u8;
        let first_len = reader.number(1)? as usize;
        let length = if (first_len & 0x80) != 0 {
            let count = first_len & 0x7f;
            if count == 0 || count > 4 {
                return Err("DER 长度编码异常".to_string());
            }
            reader.number(count)? as usize
        } else {
            first_len
        };
        let data = reader.take(length)?;
        Ok(Self {
            tag,
            end: reader.position,
            bytes: data,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn sample_jks_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("sample.jks")
    }

    #[test]
    fn imports_sample_jks_and_rejects_wrong_password_or_tampered_bytes() {
        let bytes = std::fs::read(sample_jks_path()).expect("read sample.jks fixture");
        let material = import_key_bytes(&bytes, "fixture-password", "", "")
            .expect("import sample.jks");
        assert_eq!(material.version, 1);
        assert!(!material.alias.is_empty());
        assert!(material.validate().is_ok());

        let json = material.to_secure_json().unwrap();
        let restored = SigningKeyMaterial::from_secure_json(&json).unwrap();
        assert_eq!(restored, material);

        assert!(import_key_bytes(&bytes, "incorrect", "", "").is_err());

        let mut broken = bytes.clone();
        broken[20] ^= 1;
        assert!(import_key_bytes(&broken, "fixture-password", "", "").is_err());

        // 别名包含首尾空白时应自动 trim 匹配
        let padded_alias = format!("  {}  ", material.alias);
        let by_trimmed = import_key_bytes(&bytes, "fixture-password", "", &padded_alias)
            .expect("trimmed alias should match");
        assert_eq!(by_trimmed, material);
    }

    fn encode_der(tag: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        let len = payload.len();
        if len < 0x80 {
            out.push(len as u8);
        } else if len <= 0xff {
            out.push(0x81);
            out.push(len as u8);
        } else {
            out.push(0x82);
            out.push((len >> 8) as u8);
            out.push((len & 0xff) as u8);
        }
        out.extend_from_slice(payload);
        out
    }

    fn encode_der_biguint(val: &BigUint) -> Vec<u8> {
        let mut bytes = val.to_bytes_be();
        if bytes.is_empty() || (bytes[0] & 0x80) != 0 {
            bytes.insert(0, 0);
        }
        encode_der(2, &bytes)
    }

    #[test]
    fn imports_pkcs8_pem_with_bag_attributes_and_cert_block_and_rejects_empty_jks() {
        let bytes = std::fs::read(sample_jks_path()).expect("read sample.jks fixture");
        let mat = import_key_bytes(&bytes, "fixture-password", "", "").unwrap();

        let n = BigUint::parse_bytes(mat.n.as_bytes(), 10).unwrap();
        let d = BigUint::parse_bytes(mat.d.as_bytes(), 10).unwrap();
        let p = BigUint::parse_bytes(mat.p.as_bytes(), 10).unwrap();
        let q = BigUint::parse_bytes(mat.q.as_bytes(), 10).unwrap();
        let zero = BigUint::from(0u32);
        let e = BigUint::from(65537u32);

        let mut rsa_body = Vec::new();
        for item in [&zero, &n, &e, &d, &p, &q, &zero, &zero, &zero] {
            rsa_body.extend_from_slice(&encode_der_biguint(item));
        }
        let rsa_seq = encode_der(48, &rsa_body);

        let mut pkcs8_body = Vec::new();
        pkcs8_body.extend_from_slice(&encode_der_biguint(&zero));
        pkcs8_body.extend_from_slice(&encode_der(48, &[]));
        pkcs8_body.extend_from_slice(&encode_der(4, &rsa_seq));
        let pkcs8_der = encode_der(48, &pkcs8_body);
        let pkcs8_b64 = STANDARD.encode(&pkcs8_der);

        // 构造含前置 Bag Attributes 注释与 CERTIFICATE 区块的多区块 PEM
        let multi_pem = format!(
            "Bag Attributes\n    friendlyName: test\n-----BEGIN CERTIFICATE-----\nQUJDREVGRw==\n-----END CERTIFICATE-----\nBag Attributes\n-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
            pkcs8_b64
        );
        let imported = import_key_bytes(multi_pem.as_bytes(), "", "", "").expect("multi-block PEM");
        assert_eq!(imported.n, mat.n);
        assert_eq!(imported.d, mat.d);
        assert_eq!(imported.p, mat.p);
        assert_eq!(imported.q, mat.q);

        // 构造 0 条目的空 JKS 信任库，验证明确报错而非空别名提示
        let mut empty_jks = Vec::new();
        empty_jks.extend_from_slice(&JKS_MAGIC.to_be_bytes());
        empty_jks.extend_from_slice(&2u32.to_be_bytes());
        empty_jks.extend_from_slice(&0u32.to_be_bytes());
        let pass = password_utf16be("changeit");
        let digest = sha1_concat(&[&pass, b"Mighty Aphrodite", &empty_jks]);
        empty_jks.extend_from_slice(&digest);
        let err = import_key_bytes(&empty_jks, "changeit", "", "").unwrap_err();
        assert!(err.contains("不包含私钥条目"), "unexpected error: {err}");
    }
}
