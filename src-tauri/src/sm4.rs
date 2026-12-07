use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;
use zeroize::Zeroize;

pub const INTER_RESULT_FIELDS: [&str; 3] = ["retMsg", "retDetail", "paramInt"];

const SM4_KEY_ERROR: &str = "SM4 密钥必须为 16 个 UTF-8 字节，不是十六进制字符串";
const SM4_DECRYPT_ERROR: &str = "SM4 解密失败，请核对密钥或密文完整性";

const SBOX: [u8; 256] = [
    0xd6, 0x90, 0xe9, 0xfe, 0xcc, 0xe1, 0x3d, 0xb7, 0x16, 0xb6, 0x14, 0xc2, 0x28, 0xfb, 0x2c, 0x05,
    0x2b, 0x67, 0x9a, 0x76, 0x2a, 0xbe, 0x04, 0xc3, 0xaa, 0x44, 0x13, 0x26, 0x49, 0x86, 0x06, 0x99,
    0x9c, 0x42, 0x50, 0xf4, 0x91, 0xef, 0x98, 0x7a, 0x33, 0x54, 0x0b, 0x43, 0xed, 0xcf, 0xac, 0x62,
    0xe4, 0xb3, 0x1c, 0xa9, 0xc9, 0x08, 0xe8, 0x95, 0x80, 0xdf, 0x94, 0xfa, 0x75, 0x8f, 0x3f, 0xa6,
    0x47, 0x07, 0xa7, 0xfc, 0xf3, 0x73, 0x17, 0xba, 0x83, 0x59, 0x3c, 0x19, 0xe6, 0x85, 0x4f, 0xa8,
    0x68, 0x6b, 0x81, 0xb2, 0x71, 0x64, 0xda, 0x8b, 0xf8, 0xeb, 0x0f, 0x4b, 0x70, 0x56, 0x9d, 0x35,
    0x1e, 0x24, 0x0e, 0x5e, 0x63, 0x58, 0xd1, 0xa2, 0x25, 0x22, 0x7c, 0x3b, 0x01, 0x21, 0x78, 0x87,
    0xd4, 0x00, 0x46, 0x57, 0x9f, 0xd3, 0x27, 0x52, 0x4c, 0x36, 0x02, 0xe7, 0xa0, 0xc4, 0xc8, 0x9e,
    0xea, 0xbf, 0x8a, 0xd2, 0x40, 0xc7, 0x38, 0xb5, 0xa3, 0xf7, 0xf2, 0xce, 0xf9, 0x61, 0x15, 0xa1,
    0xe0, 0xae, 0x5d, 0xa4, 0x9b, 0x34, 0x1a, 0x55, 0xad, 0x93, 0x32, 0x30, 0xf5, 0x8c, 0xb1, 0xe3,
    0x1d, 0xf6, 0xe2, 0x2e, 0x82, 0x66, 0xca, 0x60, 0xc0, 0x29, 0x23, 0xab, 0x0d, 0x53, 0x4e, 0x6f,
    0xd5, 0xdb, 0x37, 0x45, 0xde, 0xfd, 0x8e, 0x2f, 0x03, 0xff, 0x6a, 0x72, 0x6d, 0x6c, 0x5b, 0x51,
    0x8d, 0x1b, 0xaf, 0x92, 0xbb, 0xdd, 0xbc, 0x7f, 0x11, 0xd9, 0x5c, 0x41, 0x1f, 0x10, 0x5a, 0xd8,
    0x0a, 0xc1, 0x31, 0x88, 0xa5, 0xcd, 0x7b, 0xbd, 0x2d, 0x74, 0xd0, 0x12, 0xb8, 0xe5, 0xb4, 0xb0,
    0x89, 0x69, 0x97, 0x4a, 0x0c, 0x96, 0x77, 0x7e, 0x65, 0xb9, 0xf1, 0x09, 0xc5, 0x6e, 0xc6, 0x84,
    0x18, 0xf0, 0x7d, 0xec, 0x3a, 0xdc, 0x4d, 0x20, 0x79, 0xee, 0x5f, 0x3e, 0xd7, 0xcb, 0x39, 0x48,
];

const FK: [u32; 4] = [0xa3b1_bac6, 0x56aa_3350, 0x677d_9197, 0xb270_22dc];

#[inline]
pub fn is_sm4_encrypted(value: &str) -> bool {
    value.starts_with("SM4:")
}

pub fn validate_sm4_key(key: &str) -> Result<(), String> {
    if key.len() != 16 {
        return Err(SM4_KEY_ERROR.to_string());
    }
    Ok(())
}

#[inline]
fn tau(value: u32) -> u32 {
    ((SBOX[((value >> 24) & 0xff) as usize] as u32) << 24)
        | ((SBOX[((value >> 16) & 0xff) as usize] as u32) << 16)
        | ((SBOX[((value >> 8) & 0xff) as usize] as u32) << 8)
        | (SBOX[(value & 0xff) as usize] as u32)
}

fn build_sm4_schedule(key: &str) -> Result<[u32; 36], String> {
    validate_sm4_key(key)?;
    let key_bytes = key.as_bytes();
    let mut schedule = [0u32; 36];

    for index in 0..4 {
        let word = u32::from_be_bytes([
            key_bytes[index * 4],
            key_bytes[index * 4 + 1],
            key_bytes[index * 4 + 2],
            key_bytes[index * 4 + 3],
        ]);
        schedule[index] = word ^ FK[index];
    }

    for round in 0..32 {
        let mut constant = 0u32;
        for byte in 0..4 {
            constant = (constant << 8) | (((round * 4 + byte) * 7) & 0xff) as u32;
        }
        let substituted = tau(
            schedule[round + 1] ^ schedule[round + 2] ^ schedule[round + 3] ^ constant,
        );
        schedule[round + 4] = schedule[round]
            ^ substituted
            ^ substituted.rotate_left(13)
            ^ substituted.rotate_left(23);
    }

    Ok(schedule)
}

fn decrypt_sm4_with_schedule(value: &str, schedule: &[u32; 36]) -> Result<String, String> {
    if !is_sm4_encrypted(value) {
        return Ok(value.to_string());
    }

    let mut state = [0u32; 36];
    let mut output: Vec<u8> = Vec::new();

    let result = (|| -> Result<String, ()> {
        let cipher = STANDARD.decode(&value[4..]).map_err(|_| ())?;
        if cipher.is_empty() || cipher.len() % 16 != 0 {
            return Err(());
        }

        output.resize(cipher.len(), 0);
        for offset in (0..cipher.len()).step_by(16) {
            for (index, slot) in state.iter_mut().enumerate().take(4) {
                let base = offset + index * 4;
                *slot = u32::from_be_bytes([
                    cipher[base],
                    cipher[base + 1],
                    cipher[base + 2],
                    cipher[base + 3],
                ]);
            }
            for round in 0..32 {
                let substituted = tau(
                    state[round + 1] ^ state[round + 2] ^ state[round + 3] ^ schedule[35 - round],
                );
                state[round + 4] = state[round]
                    ^ substituted
                    ^ substituted.rotate_left(2)
                    ^ substituted.rotate_left(10)
                    ^ substituted.rotate_left(18)
                    ^ substituted.rotate_left(24);
            }
            for index in 0..4 {
                let bytes = state[35 - index].to_be_bytes();
                let base = offset + index * 4;
                output[base..base + 4].copy_from_slice(&bytes);
            }
        }

        let padding = *output.last().ok_or(())? as usize;
        if !(1..=16).contains(&padding)
            || padding > output.len()
            || output[output.len() - padding..]
                .iter()
                .any(|&b| b != padding as u8)
        {
            return Err(());
        }

        let plain_len = output.len() - padding;
        output[plain_len..].zeroize();
        output.truncate(plain_len);
        let owned = std::mem::take(&mut output);
        String::from_utf8(owned).map_err(|err| {
            let mut bad = err.into_bytes();
            bad.zeroize();
        })
    })();

    state.zeroize();
    output.zeroize();

    result.map_err(|_| SM4_DECRYPT_ERROR.to_string())
}

/// 1:1 移植 `InterResultDecryption.decrypt`（SM4 ECB + PKCS7，`SM4:` 前缀）。
pub fn decrypt_sm4_value(value: &str, key: &str) -> Result<String, String> {
    if !is_sm4_encrypted(value) {
        return Ok(value.to_string());
    }
    let mut schedule = build_sm4_schedule(key)?;
    let res = decrypt_sm4_with_schedule(value, &schedule);
    schedule.zeroize();
    res
}

/// 1:1 移植 `InterResultDecryption.decryptRows`，仅解密 `retMsg` / `retDetail` / `paramInt`。
/// 整批复用同一份轮密钥扩展表并原地替换字符串，避免重复密钥扩展与多余字段克隆。
pub fn decrypt_inter_result_rows(
    mut rows: Vec<Value>,
    key: &str,
) -> Result<(Vec<Value>, usize), String> {
    let mut schedule = build_sm4_schedule(key)?;
    let mut failures = 0usize;

    for row in &mut rows {
        if let Value::Object(map) = row {
            for field in INTER_RESULT_FIELDS {
                if let Some(Value::String(s)) = map.get_mut(field) {
                    if is_sm4_encrypted(s) {
                        match decrypt_sm4_with_schedule(s, &schedule) {
                            Ok(plain) => *s = plain,
                            Err(_) => failures += 1,
                        }
                    }
                }
            }
        }
    }

    schedule.zeroize();
    Ok((rows, failures))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TEST_KEY: &str = "0123456789abcdef";
    const TEST_CIPHER: &str =
        "SM4:P5LJ4hZbtVbcXkRGTCKTg+wTK95NItvUa82Z0rygPX47fY5X7jfGUAgqyhU8Fbo1";

    #[test]
    fn decrypts_openssl_chinese_multiblock_vectors() {
        assert_eq!(
            decrypt_sm4_value(TEST_CIPHER, TEST_KEY).unwrap(),
            "签字识别通过：{\"result\":0}"
        );
        assert_eq!(
            decrypt_sm4_value("SM4:6vm0hDSSwLFMDg6/bjIsi9FNcHjS86Z/4A0yIdux1VY=", TEST_KEY)
                .unwrap(),
            "1234567890abcdef"
        );
        assert_eq!(
            decrypt_sm4_value("SM4:0U1weNLzpn/gDTIh27HVVg==", TEST_KEY).unwrap(),
            ""
        );
    }

    #[test]
    fn preserves_plaintext_and_validates_utf8_byte_length() {
        assert_eq!(decrypt_sm4_value("明文", "").unwrap(), "明文");
        assert!(validate_sm4_key("中文中文中文中文中文中文中文中文").is_err());
        assert!(validate_sm4_key("0123456789abcdef ").is_err());
        assert!(validate_sm4_key("中文1234567890").is_ok());
    }

    #[test]
    fn wrong_key_or_malformed_ciphertext_returns_fixed_error() {
        for bad in [TEST_CIPHER, "SM4:!", "SM4:", "SM4:YWJj"] {
            let err = decrypt_sm4_value(bad, "fedcba9876543210").unwrap_err();
            assert_eq!(err, SM4_DECRYPT_ERROR);
        }
    }

    #[test]
    fn decrypt_rows_only_touches_target_fields_and_counts_failures() {
        let source = vec![
            json!({
                "retMsg": TEST_CIPHER,
                "retDetail": "SM4:!",
                "paramInt": "明文",
                "other": TEST_CIPHER,
            }),
            json!({
                "retMsg": null,
            }),
        ];
        let (rows, failures) = decrypt_inter_result_rows(source, TEST_KEY).unwrap();
        assert_eq!(failures, 1);
        assert_eq!(rows[0]["retMsg"], "签字识别通过：{\"result\":0}");
        assert_eq!(rows[0]["retDetail"], "SM4:!");
        assert_eq!(rows[0]["paramInt"], "明文");
        assert_eq!(rows[0]["other"], TEST_CIPHER);
        assert!(rows[1]["retMsg"].is_null());
    }
}
