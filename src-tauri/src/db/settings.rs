use rusqlite::{params, OptionalExtension};

use super::{now_iso, Database};
use crate::jks::SigningKeyMaterial;
use crate::models::{ConnectionSettings, EnvironmentConfig, KeyStatus, DEFAULT_THEME};

impl Database {
    pub fn get_settings(&self) -> Result<ConnectionSettings, String> {
        let (active_index, bucket, login_no, channel, theme, github_proxy): (
            i64,
            String,
            String,
            String,
            String,
            String,
        ) = self
            .conn
            .query_row(
                "SELECT active_index, bucket, login_no, channel, theme, github_proxy
                 FROM app_settings WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .map_err(|e| format!("读取应用设置失败：{e}"))?;

        let mut stmt = self
            .conn
            .prepare_cached(
                "SELECT id, name, base_url, web_base_url
                 FROM environments ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| format!("准备环境查询失败：{e}"))?;
        let env_rows = stmt
            .query_map([], |row| {
                Ok(EnvironmentConfig {
                    id: Some(row.get(0)?),
                    name: row.get(1)?,
                    base_url: row.get(2)?,
                    web_base_url: row.get(3)?,
                })
            })
            .map_err(|e| format!("读取环境列表失败：{e}"))?;

        let mut environments = Vec::new();
        for env in env_rows {
            environments.push(env.map_err(|e| format!("解析环境记录失败：{e}"))?);
        }

        let active = if environments.is_empty() {
            0
        } else {
            let idx = active_index.max(0) as usize;
            idx.min(environments.len() - 1)
        };

        let normalized_theme = if theme.trim().is_empty() {
            DEFAULT_THEME.to_string()
        } else {
            theme
        };

        Ok(ConnectionSettings {
            environments,
            active,
            bucket,
            login_no,
            channel,
            theme: normalized_theme,
            github_proxy,
        })
    }

    pub fn save_settings(&self, settings: &ConnectionSettings) -> Result<ConnectionSettings, String> {
        let active_clamped = if settings.environments.is_empty() {
            0
        } else {
            settings.active.min(settings.environments.len() - 1)
        };
        let theme = if settings.theme.trim().is_empty() {
            DEFAULT_THEME
        } else {
            settings.theme.trim()
        };
        let now = now_iso();

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("开启设置保存事务失败：{e}"))?;

        tx.execute("DELETE FROM environments", [])
            .map_err(|e| format!("清理旧环境列表失败：{e}"))?;

        {
            let mut insert_env = tx
                .prepare_cached(
                    "INSERT INTO environments (sort_order, name, base_url, web_base_url)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|e| format!("准备写入环境配置失败：{e}"))?;
            for (idx, env) in settings.environments.iter().enumerate() {
                insert_env
                    .execute(params![
                        idx as i64,
                        env.name.trim(),
                        env.base_url.trim(),
                        env.web_base_url.trim()
                    ])
                    .map_err(|e| format!("写入环境配置失败：{e}"))?;
            }
        }

        tx.execute(
            "INSERT INTO app_settings
             (id, active_index, bucket, login_no, channel, theme, github_proxy, updated_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               active_index = excluded.active_index,
               bucket = excluded.bucket,
               login_no = excluded.login_no,
               channel = excluded.channel,
               theme = excluded.theme,
               github_proxy = excluded.github_proxy,
               updated_at = excluded.updated_at",
            params![
                active_clamped as i64,
                settings.bucket.trim(),
                settings.login_no.trim(),
                settings.channel.trim(),
                theme,
                settings.github_proxy.trim(),
                now
            ],
        )
        .map_err(|e| format!("保存应用设置失败：{e}"))?;

        tx.commit()
            .map_err(|e| format!("提交设置保存事务失败：{e}"))?;

        super::bump_auth_revision();
        self.get_settings()
    }

    pub fn select_environment(&self, index: usize) -> Result<ConnectionSettings, String> {
        let current = self.get_settings()?;
        if index >= current.environments.len() {
            return Err("请选择当前使用的环境".to_string());
        }
        self.conn
            .execute(
                "UPDATE app_settings SET active_index = ?1, updated_at = ?2 WHERE id = 1",
                params![index as i64, now_iso()],
            )
            .map_err(|e| format!("切换环境失败：{e}"))?;
        super::bump_auth_revision();
        self.get_settings()
    }

    /// 读取原始签名密钥字段（不执行大数乘法校验，供热路径在释放 SQLite 锁后走 JWT 缓存或校验）。
    pub(crate) fn get_signing_key_raw(&self) -> Result<Option<SigningKeyMaterial>, String> {
        self.conn
            .query_row(
                "SELECT version, alias, n, d, p, q FROM signing_keys WHERE id = 1",
                [],
                |row| {
                    Ok(SigningKeyMaterial {
                        version: row.get::<_, i64>(0)? as u32,
                        alias: row.get(1)?,
                        n: row.get(2)?,
                        d: row.get(3)?,
                        p: row.get(4)?,
                        q: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("读取签名密钥失败：{e}"))
    }

    pub fn get_signing_key(&self) -> Result<Option<SigningKeyMaterial>, String> {
        let row = self.get_signing_key_raw()?;
        if let Some(ref key) = row {
            key.validate()?;
        }
        Ok(row)
    }

    pub fn get_key_status(&self) -> Result<KeyStatus, String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT alias, updated_at FROM signing_keys WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("读取密钥状态失败：{e}"))?;

        Ok(match row {
            Some((alias, updated_at)) => KeyStatus {
                loaded: true,
                alias,
                updated_at: Some(updated_at),
            },
            None => KeyStatus {
                loaded: false,
                alias: String::new(),
                updated_at: None,
            },
        })
    }

    pub fn save_signing_key(&self, key: &SigningKeyMaterial) -> Result<KeyStatus, String> {
        key.validate()?;
        let now = now_iso();
        self.conn
            .execute(
                "INSERT INTO signing_keys (id, version, alias, n, d, p, q, updated_at)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                   version = excluded.version,
                   alias = excluded.alias,
                   n = excluded.n,
                   d = excluded.d,
                   p = excluded.p,
                   q = excluded.q,
                   updated_at = excluded.updated_at",
                params![
                    key.version as i64,
                    key.alias,
                    key.n,
                    key.d,
                    key.p,
                    key.q,
                    now
                ],
            )
            .map_err(|e| format!("保存签名密钥失败：{e}"))?;

        super::bump_auth_revision();
        Ok(KeyStatus {
            loaded: true,
            alias: key.alias.clone(),
            updated_at: Some(now),
        })
    }

    pub fn delete_signing_key(&self) -> Result<KeyStatus, String> {
        self.conn
            .execute("DELETE FROM signing_keys WHERE id = 1", [])
            .map_err(|e| format!("删除签名密钥失败：{e}"))?;
        // 标记已处理旧密钥，避免下次重启把未删除的旧 signing-key.json 重新复活。
        let _ = self.set_meta("migrated_key", "1");
        super::bump_auth_revision();
        Ok(KeyStatus {
            loaded: false,
            alias: String::new(),
            updated_at: None,
        })
    }
}
