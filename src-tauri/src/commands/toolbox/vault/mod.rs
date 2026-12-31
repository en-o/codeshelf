// 本地导航与密码本（Vault）模块：
// - 公开层（标题、URL、分组、普通备注）明文存储，未解锁亦可浏览与快速打开导航链接；
// - 敏感层（访问账号、访问密码、隐私备注如支付密码、自定义敏感字段）经 Argon2id + AES-256-GCM 加密落盘；
// - 支持「全局主密码」+「条目独立二级密码」混合保护；
// - 复制敏感字段直接走剪贴板防泄漏通道（跳过剪贴板历史并支持定时自动清空）。

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::error::{AppError, AppResult};
use crate::storage::db::pool;

use super::{current_time, default_group, generate_id};

pub mod crypto;

const META_MASTER_SALT: &str = "master_salt";
const META_MASTER_VERIFIER: &str = "master_verifier";
const META_AUTO_LOCK_SECS: &str = "auto_lock_secs";
const META_CLIPBOARD_CLEAR_SECS: &str = "clipboard_clear_secs";
const META_GROUP_ORDER: &str = "group_order";

const DEFAULT_AUTO_LOCK_SECS: u64 = 300; // 5 分钟
const DEFAULT_CLIPBOARD_CLEAR_SECS: u64 = 30; // 30 秒
const CURRENT_SECRET_VERSION: i64 = 1;

// ============== 内存会话状态（仅存派生密钥，Drop 时 zeroize） ==============

#[derive(Default)]
struct VaultSession {
    key: Option<crypto::VaultKey>,
    last_activity: Option<Instant>,
    failed_attempts: u32,
    lockout_until: Option<Instant>,
}

static VAULT_SESSION: Lazy<Mutex<VaultSession>> = Lazy::new(|| Mutex::new(VaultSession::default()));

fn check_rate_limit() -> AppResult<()> {
    let sess = VAULT_SESSION
        .lock()
        .map_err(|_| AppError::from("密码本会话锁异常".to_string()))?;
    if let Some(until) = sess.lockout_until {
        let now = Instant::now();
        if until > now {
            let wait = (until - now).as_secs().max(1);
            return Err(AppError::from(format!(
                "连续密码错误次数过多，请 {} 秒后再试",
                wait
            )));
        }
    }
    Ok(())
}

fn record_auth_failure() {
    if let Ok(mut sess) = VAULT_SESSION.lock() {
        sess.failed_attempts = sess.failed_attempts.saturating_add(1);
        if sess.failed_attempts >= 5 {
            let backoff_secs = match sess.failed_attempts {
                5 => 2,
                6 => 5,
                7 => 10,
                _ => 30,
            };
            sess.lockout_until = Some(Instant::now() + Duration::from_secs(backoff_secs));
        }
    }
}

fn record_auth_success(key: Option<crypto::VaultKey>) {
    if let Ok(mut sess) = VAULT_SESSION.lock() {
        sess.failed_attempts = 0;
        sess.lockout_until = None;
        if let Some(k) = key {
            sess.key = Some(k);
            sess.last_activity = Some(Instant::now());
        }
    }
}

fn active_global_key(auto_lock_secs: u64) -> Option<crypto::VaultKey> {
    let mut sess = VAULT_SESSION.lock().ok()?;
    let Some(last) = sess.last_activity else {
        sess.key = None;
        return None;
    };
    if auto_lock_secs > 0 && last.elapsed() >= Duration::from_secs(auto_lock_secs) {
        sess.key = None;
        sess.last_activity = None;
        return None;
    }
    let key = sess.key.clone()?;
    sess.last_activity = Some(Instant::now());
    Some(key)
}

fn remaining_unlock_secs(auto_lock_secs: u64) -> Option<u64> {
    let mut sess = VAULT_SESSION.lock().ok()?;
    sess.key.as_ref()?;
    let last = sess.last_activity?;
    if auto_lock_secs == 0 {
        return Some(0);
    }
    let elapsed = last.elapsed().as_secs();
    if elapsed >= auto_lock_secs {
        sess.key = None;
        sess.last_activity = None;
        None
    } else {
        Some(auto_lock_secs - elapsed)
    }
}

// ============== 数据模型 ==============

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub has_master_password: bool,
    pub unlocked: bool,
    pub auto_lock_secs: u64,
    pub clipboard_clear_secs: u64,
    /// 已解锁时距自动上锁剩余秒数；0 表示仅手动锁定；None 表示未解锁
    pub unlocked_remaining_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultExtraField {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultSecretPayload {
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub private_note: String,
    #[serde(default)]
    pub extra_fields: Vec<VaultExtraField>,
}

impl VaultSecretPayload {
    fn is_empty(&self) -> bool {
        self.username.trim().is_empty()
            && self.password.is_empty()
            && self.private_note.trim().is_empty()
            && self
                .extra_fields
                .iter()
                .all(|f| f.label.trim().is_empty() && f.value.is_empty())
    }
}

/// 列表接口返回的公开摘要：绝不含任何敏感明文。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntrySummary {
    pub id: String,
    /// "bookmark" | "secret"
    pub kind: String,
    pub title: String,
    pub url: Option<String>,
    pub group: String,
    pub tags: Vec<String>,
    pub note: Option<String>,
    pub is_favorite: bool,
    pub sort_order: i32,
    pub has_secret: bool,
    /// "none" | "global" | "custom"
    pub lock_mode: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntryInput {
    pub id: Option<String>,
    /// "bookmark" | "secret"
    pub kind: String,
    pub title: String,
    pub url: Option<String>,
    pub group: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub note: Option<String>,
    #[serde(default)]
    pub is_favorite: Option<bool>,
    /// "none" | "global" | "custom"
    pub lock_mode: String,
    /// 当用户编辑了敏感区时传入；编辑既有条目且未改动敏感区时传 None 表示保留原密文
    pub secret: Option<VaultSecretPayload>,
    /// lock_mode == "custom" 时的新独立密码（编辑且保留原密文时可为 None）
    pub custom_password: Option<String>,
    /// 编辑已有 custom 独立密码条目且变更敏感内容/密码时，需要校验旧独立密码
    pub old_custom_password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportBookmarkItem {
    title: String,
    url: Option<String>,
    group: String,
    tags: Vec<String>,
    note: Option<String>,
    is_favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportBookmarksFile {
    #[serde(rename = "type")]
    file_type: String,
    version: u32,
    exported_at: String,
    entries: Vec<ExportBookmarkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportEncryptedEntry {
    id: String,
    kind: String,
    title: String,
    url: Option<String>,
    group: String,
    tags: Vec<String>,
    note: Option<String>,
    is_favorite: bool,
    sort_order: i32,
    has_secret: bool,
    lock_mode: String,
    secret_ciphertext: Option<String>,
    secret_nonce: Option<String>,
    secret_salt: Option<String>,
    secret_version: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportEncryptedFile {
    #[serde(rename = "type")]
    file_type: String,
    version: u32,
    exported_at: String,
    master_salt: Option<String>,
    master_verifier: Option<String>,
    group_order: Vec<String>,
    entries: Vec<ExportEncryptedEntry>,
}

// ============== Meta & DB Helpers ==============

async fn get_meta(key: &str) -> AppResult<Option<String>> {
    let row: Option<(String,)> = sqlx::query_as("SELECT value FROM vault_meta WHERE key = ?")
        .bind(key)
        .fetch_optional(pool())
        .await
        .map_err(|e| AppError::from(format!("读取密码本元数据失败: {}", e)))?;
    Ok(row.map(|(v,)| v))
}

async fn set_meta(key: &str, value: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO vault_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool())
    .await
    .map_err(|e| AppError::from(format!("写入密码本元数据失败: {}", e)))?;
    Ok(())
}

async fn load_settings() -> AppResult<(u64, u64)> {
    let auto_lock = get_meta(META_AUTO_LOCK_SECS)
        .await?
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(DEFAULT_AUTO_LOCK_SECS);
    let clip_clear = get_meta(META_CLIPBOARD_CLEAR_SECS)
        .await?
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(DEFAULT_CLIPBOARD_CLEAR_SECS);
    Ok((auto_lock, clip_clear))
}

async fn load_master_salt() -> AppResult<Option<[u8; 16]>> {
    let Some(b64) = get_meta(META_MASTER_SALT).await? else {
        return Ok(None);
    };
    let bytes = crypto::decode_b64(&b64)?;
    if bytes.len() != 16 {
        return Err(AppError::from("主密码盐值损坏".to_string()));
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&bytes);
    Ok(Some(salt))
}

async fn derive_key_async(password: String, salt: [u8; 16]) -> AppResult<crypto::VaultKey> {
    tokio::task::spawn_blocking(move || {
        let mut pw = password;
        let res = crypto::derive_key(&pw, &salt);
        pw.zeroize();
        res
    })
    .await
    .map_err(|e| AppError::from(format!("密钥派生线程失败: {}", e)))?
}

async fn build_status() -> AppResult<VaultStatus> {
    let has_master = get_meta(META_MASTER_VERIFIER).await?.is_some();
    let (auto_lock_secs, clipboard_clear_secs) = load_settings().await?;
    let remaining = if has_master {
        remaining_unlock_secs(auto_lock_secs)
    } else {
        None
    };
    Ok(VaultStatus {
        has_master_password: has_master,
        unlocked: remaining.is_some(),
        auto_lock_secs,
        clipboard_clear_secs,
        unlocked_remaining_secs: remaining,
    })
}

type SummaryRow = (
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    i64,
    i64,
    i64,
    String,
    String,
    String,
);

const SUMMARY_SELECT: &str =
    "SELECT id, kind, title, url, group_name, tags_json, note, is_favorite, sort_order, has_secret, lock_mode, created_at, updated_at FROM vault_entries";

fn summary_from_row(row: SummaryRow) -> VaultEntrySummary {
    let (
        id,
        kind,
        title,
        url,
        group,
        tags_json,
        note,
        is_favorite,
        sort_order,
        has_secret,
        lock_mode,
        created_at,
        updated_at,
    ) = row;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    VaultEntrySummary {
        id,
        kind,
        title,
        url,
        group,
        tags,
        note,
        is_favorite: is_favorite != 0,
        sort_order: sort_order as i32,
        has_secret: has_secret != 0,
        lock_mode,
        created_at,
        updated_at,
    }
}

async fn fetch_summary_by_id(id: &str) -> AppResult<VaultEntrySummary> {
    let row: Option<SummaryRow> =
        sqlx::query_as(&format!("{} WHERE id = ?", SUMMARY_SELECT))
            .bind(id)
            .fetch_optional(pool())
            .await
            .map_err(|e| AppError::from(format!("查询密码本条目失败: {}", e)))?;
    row.map(summary_from_row)
        .ok_or_else(|| AppError::from("条目不存在".to_string()))
}

type SecretRow = (
    String,
    i64,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
);

async fn decrypt_entry_secret(
    id: &str,
    custom_password: Option<String>,
) -> AppResult<VaultSecretPayload> {
    let row: Option<SecretRow> = sqlx::query_as(
        "SELECT id, has_secret, lock_mode, secret_ciphertext, secret_nonce, secret_salt, secret_version FROM vault_entries WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool())
    .await
    .map_err(|e| AppError::from(format!("读取条目密文失败: {}", e)))?;

    let (entry_id, has_secret, lock_mode, ct_opt, nonce_opt, salt_opt, version) =
        row.ok_or_else(|| AppError::from("条目不存在".to_string()))?;

    if has_secret == 0 || lock_mode == "none" {
        return Ok(VaultSecretPayload::default());
    }

    let ct = ct_opt.ok_or_else(|| AppError::from("条目密文缺失".to_string()))?;
    let nonce = nonce_opt.ok_or_else(|| AppError::from("条目加密 Nonce 缺失".to_string()))?;
    let aad = crypto::entry_aad(&entry_id, version);

    let key = match lock_mode.as_str() {
        "global" => {
            let (auto_lock_secs, _) = load_settings().await?;
            active_global_key(auto_lock_secs)
                .ok_or_else(|| AppError::from("密码本已锁定，请先输入全局主密码解锁".to_string()))?
        }
        "custom" => {
            check_rate_limit()?;
            let pw = custom_password
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::from("该条目受独立密码保护，请输入独立密码".to_string()))?;
            let salt_b64 = salt_opt.ok_or_else(|| AppError::from("条目独立盐值缺失".to_string()))?;
            let salt_vec = crypto::decode_b64(&salt_b64)?;
            if salt_vec.len() != 16 {
                return Err(AppError::from("条目独立盐值长度非法".to_string()));
            }
            let mut salt = [0u8; 16];
            salt.copy_from_slice(&salt_vec);
            derive_key_async(pw, salt).await?
        }
        other => {
            return Err(AppError::from(format!("不支持的加密模式: {}", other)));
        }
    };

    let mut plain = match crypto::decrypt_with_key(&key, &ct, &nonce, &aad) {
        Ok(p) => {
            if lock_mode == "custom" {
                record_auth_success(None);
            }
            p
        }
        Err(e) => {
            if lock_mode == "custom" {
                record_auth_failure();
            }
            return Err(e);
        }
    };

    let payload: VaultSecretPayload = serde_json::from_slice(&plain)
        .map_err(|e| AppError::from(format!("解析敏感内容失败: {}", e)))?;
    plain.zeroize();
    Ok(payload)
}

// ============== Tauri Commands ==============

#[tauri::command]
#[specta::specta]
pub async fn vault_get_status() -> AppResult<VaultStatus> {
    build_status().await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_setup_master_password(password: String) -> AppResult<VaultStatus> {
    if password.chars().count() < 4 {
        return Err(AppError::from("主密码长度至少 4 位".to_string()));
    }
    if get_meta(META_MASTER_VERIFIER).await?.is_some() {
        return Err(AppError::from("全局主密码已设置，请使用修改主密码功能".to_string()));
    }

    let salt: [u8; 16] = crypto::random_bytes()?;
    let key = derive_key_async(password, salt).await?;
    let verifier = crypto::make_verifier(&key)?;

    set_meta(META_MASTER_SALT, &crypto::encode_b64(&salt)).await?;
    set_meta(META_MASTER_VERIFIER, &verifier).await?;
    record_auth_success(Some(key));

    build_status().await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_unlock(password: String) -> AppResult<VaultStatus> {
    check_rate_limit()?;
    let Some(salt) = load_master_salt().await? else {
        return Err(AppError::from("尚未设置全局主密码".to_string()));
    };
    let Some(verifier) = get_meta(META_MASTER_VERIFIER).await? else {
        return Err(AppError::from("主密码校验数据缺失".to_string()));
    };

    let key = derive_key_async(password, salt).await?;
    if !crypto::verify_key(&key, &verifier) {
        record_auth_failure();
        return Err(AppError::from("主密码错误".to_string()));
    }

    record_auth_success(Some(key));
    build_status().await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_lock() -> AppResult<VaultStatus> {
    if let Ok(mut sess) = VAULT_SESSION.lock() {
        sess.key = None;
        sess.last_activity = None;
    }
    build_status().await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_update_settings(
    auto_lock_secs: u64,
    clipboard_clear_secs: u64,
) -> AppResult<VaultStatus> {
    set_meta(META_AUTO_LOCK_SECS, &auto_lock_secs.min(86_400).to_string()).await?;
    set_meta(
        META_CLIPBOARD_CLEAR_SECS,
        &clipboard_clear_secs.min(600).to_string(),
    )
    .await?;
    build_status().await
}

/// 修改全局主密码：在单个 SQLite 事务内原子重加密全部 `lock_mode = 'global'` 条目，
/// `lock_mode = 'custom'` 的独立密码条目不受影响。
#[tauri::command]
#[specta::specta]
pub async fn vault_change_master_password(
    old_password: String,
    new_password: String,
) -> AppResult<VaultStatus> {
    check_rate_limit()?;
    if new_password.chars().count() < 4 {
        return Err(AppError::from("新主密码长度至少 4 位".to_string()));
    }

    let old_salt = load_master_salt()
        .await?
        .ok_or_else(|| AppError::from("尚未设置全局主密码".to_string()))?;
    let old_verifier = get_meta(META_MASTER_VERIFIER)
        .await?
        .ok_or_else(|| AppError::from("主密码校验数据缺失".to_string()))?;

    let old_key = derive_key_async(old_password, old_salt).await?;
    if !crypto::verify_key(&old_key, &old_verifier) {
        record_auth_failure();
        return Err(AppError::from("原主密码错误".to_string()));
    }

    let new_salt: [u8; 16] = crypto::random_bytes()?;
    let new_key = derive_key_async(new_password, new_salt).await?;
    let new_verifier = crypto::make_verifier(&new_key)?;

    let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT id, secret_ciphertext, secret_nonce, secret_version
         FROM vault_entries
         WHERE has_secret = 1 AND lock_mode = 'global'
           AND secret_ciphertext IS NOT NULL AND secret_nonce IS NOT NULL",
    )
    .fetch_all(pool())
    .await
    .map_err(|e| AppError::from(format!("读取待重加密条目失败: {}", e)))?;

    let mut reencrypted: Vec<(String, String, String)> = Vec::with_capacity(rows.len());
    for (id, ct, nonce, version) in rows {
        let aad = crypto::entry_aad(&id, version);
        let mut plain = crypto::decrypt_with_key(&old_key, &ct, &nonce, &aad)?;
        let (new_ct, new_nonce) = crypto::encrypt_with_key(&new_key, &plain, &aad)?;
        plain.zeroize();
        reencrypted.push((id, new_ct, new_nonce));
    }

    let now = current_time();
    let mut tx = pool()
        .begin()
        .await
        .map_err(|e| AppError::from(format!("开启重加密事务失败: {}", e)))?;

    for (id, new_ct, new_nonce) in reencrypted {
        sqlx::query(
            "UPDATE vault_entries
             SET secret_ciphertext = ?, secret_nonce = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&new_ct)
        .bind(&new_nonce)
        .bind(&now)
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::from(format!("更新重加密条目失败: {}", e)))?;
    }

    let new_salt_b64 = crypto::encode_b64(&new_salt);
    sqlx::query(
        "INSERT INTO vault_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(META_MASTER_SALT)
    .bind(&new_salt_b64)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::from(format!("更新主密码盐值失败: {}", e)))?;

    sqlx::query(
        "INSERT INTO vault_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(META_MASTER_VERIFIER)
    .bind(&new_verifier)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::from(format!("更新主密码校验串失败: {}", e)))?;

    tx.commit()
        .await
        .map_err(|e| AppError::from(format!("提交重加密事务失败: {}", e)))?;

    record_auth_success(Some(new_key));
    build_status().await
}

/// 忘记主密码时的强制重置：
/// 在单个 SQLite 事务内清空所有条目的加密敏感字段（包括全局加密与独立二级密码条目，
/// 保留所有条目的标题、URL、分组、标签与普通备注方便对照重新录入），
/// 并重新设置新的全局主密码。
#[tauri::command]
#[specta::specta]
pub async fn vault_reset_master_password(new_password: String) -> AppResult<VaultStatus> {
    if new_password.chars().count() < 4 {
        return Err(AppError::from("新主密码长度至少 4 位".to_string()));
    }

    let new_salt: [u8; 16] = crypto::random_bytes()?;
    let new_key = derive_key_async(new_password, new_salt).await?;
    let new_verifier = crypto::make_verifier(&new_key)?;
    let new_salt_b64 = crypto::encode_b64(&new_salt);
    let now = current_time();

    let mut tx = pool()
        .begin()
        .await
        .map_err(|e| AppError::from(format!("开启重置事务失败: {}", e)))?;

    sqlx::query(
        "UPDATE vault_entries
         SET has_secret = 0,
             lock_mode = 'none',
             secret_ciphertext = NULL,
             secret_nonce = NULL,
             secret_salt = NULL,
             secret_version = 1,
             updated_at = ?
         WHERE has_secret = 1 OR lock_mode != 'none'",
    )
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::from(format!("清空密码本加密数据失败: {}", e)))?;

    sqlx::query(
        "INSERT INTO vault_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(META_MASTER_SALT)
    .bind(&new_salt_b64)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::from(format!("写入新主密码盐值失败: {}", e)))?;

    sqlx::query(
        "INSERT INTO vault_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(META_MASTER_VERIFIER)
    .bind(&new_verifier)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::from(format!("写入新主密码校验串失败: {}", e)))?;

    tx.commit()
        .await
        .map_err(|e| AppError::from(format!("提交重置事务失败: {}", e)))?;

    record_auth_success(Some(new_key));
    build_status().await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_list_entries() -> AppResult<Vec<VaultEntrySummary>> {
    let rows: Vec<SummaryRow> = sqlx::query_as(&format!(
        "{} ORDER BY sort_order ASC, created_at ASC, id ASC",
        SUMMARY_SELECT
    ))
    .fetch_all(pool())
    .await
    .map_err(|e| AppError::from(format!("查询密码本列表失败: {}", e)))?;
    Ok(rows.into_iter().map(summary_from_row).collect())
}

#[tauri::command]
#[specta::specta]
pub async fn vault_get_group_order() -> AppResult<Vec<String>> {
    let Some(raw) = get_meta(META_GROUP_ORDER).await? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

#[tauri::command]
#[specta::specta]
pub async fn vault_reorder_groups(group_order: Vec<String>) -> AppResult<Vec<String>> {
    let mut seen = HashSet::new();
    let deduped: Vec<String> = group_order
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && seen.insert(s.clone()))
        .collect();
    let json = serde_json::to_string(&deduped)
        .map_err(|e| AppError::from(format!("序列化分组排序失败: {}", e)))?;
    set_meta(META_GROUP_ORDER, &json).await?;
    Ok(deduped)
}

#[tauri::command]
#[specta::specta]
pub async fn vault_reorder_entries(group: String, ordered_ids: Vec<String>) -> AppResult<()> {
    let target_group = if group.trim().is_empty() {
        default_group()
    } else {
        group.trim().to_string()
    };

    let mut tx = pool()
        .begin()
        .await
        .map_err(|e| AppError::from(format!("开启排序事务失败: {}", e)))?;

    let mut seen = HashSet::new();
    let mut idx: i64 = 0;
    for id in ordered_ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let res = sqlx::query(
            "UPDATE vault_entries SET sort_order = ? WHERE id = ? AND group_name = ?",
        )
        .bind(idx)
        .bind(&id)
        .bind(&target_group)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::from(format!("更新条目排序失败: {}", e)))?;
        if res.rows_affected() > 0 {
            idx += 1;
        }
    }

    tx.commit()
        .await
        .map_err(|e| AppError::from(format!("提交排序事务失败: {}", e)))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn vault_move_entries(ids: Vec<String>, target_group: String) -> AppResult<u64> {
    let target_group = target_group.trim();
    if target_group.is_empty() {
        return Err(AppError::from("请填写目标分组".to_string()));
    }
    if ids.is_empty() {
        return Ok(0);
    }
    let ids = serde_json::to_string(&ids)
        .map_err(|e| AppError::from(format!("读取批量分组选择失败: {}", e)))?;

    // 固定移动清单和排序，再一次写入。已在目标组的条目保留原顺序。
    let result = sqlx::query(
        "WITH moving AS MATERIALIZED (
            SELECT id, ROW_NUMBER() OVER (ORDER BY sort_order, created_at, id) AS position
            FROM vault_entries
            WHERE group_name <> ?1 AND id IN (SELECT value FROM json_each(?2))
         ), destination AS MATERIALIZED (
            SELECT COALESCE(MAX(sort_order), -1) AS last_position
            FROM vault_entries WHERE group_name = ?1
         )
         UPDATE vault_entries AS entry
         SET group_name = ?1, sort_order = destination.last_position + moving.position,
             updated_at = ?3
         FROM moving CROSS JOIN destination WHERE entry.id = moving.id",
    )
    .bind(target_group)
    .bind(ids)
    .bind(current_time())
    .execute(pool())
    .await
    .map_err(|e| AppError::from(format!("批量移动分组失败: {}", e)))?;
    Ok(result.rows_affected())
}

#[tauri::command]
#[specta::specta]
pub async fn vault_save_entry(input: VaultEntryInput) -> AppResult<VaultEntrySummary> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::from("标题不能为空".to_string()));
    }

    let kind = match input.kind.as_str() {
        "bookmark" | "secret" => input.kind.clone(),
        _ => "bookmark".to_string(),
    };
    let url = input
        .url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if kind == "bookmark" && url.is_none() {
        return Err(AppError::from("导航链接模式下 URL 不能为空".to_string()));
    }

    let group = input
        .group
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_group);
    let note = input
        .note
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let tags: Vec<String> = input
        .tags
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let tags_json = serde_json::to_string(&tags)
        .map_err(|e| AppError::from(format!("序列化标签失败: {}", e)))?;
    let now = current_time();

    let is_update = input.id.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
    let entry_id = if is_update {
        input.id.unwrap()
    } else {
        generate_id()
    };

    // 编辑既有条目且未传入新 secret，同时未改密码模式：仅更新公开层字段，原密文原样保留
    if is_update && input.secret.is_none() && input.custom_password.is_none() {
        let existing: Option<(String, i64, String)> = sqlx::query_as(
            "SELECT group_name, is_favorite, lock_mode FROM vault_entries WHERE id = ?",
        )
        .bind(&entry_id)
        .fetch_optional(pool())
        .await
        .map_err(|e| AppError::from(format!("查询既有条目失败: {}", e)))?;
        let (old_group, old_fav, old_lock_mode) =
            existing.ok_or_else(|| AppError::from("条目不存在".to_string()))?;

        if input.lock_mode != old_lock_mode && old_lock_mode != "none" {
            return Err(AppError::from(
                "变更加密保护方式前请先解锁并重新保存敏感信息".to_string(),
            ));
        }

        let fav = input.is_favorite.map(|b| if b { 1 } else { 0 }).unwrap_or(old_fav);
        if old_group != group {
            let next_order = next_sort_order(&group).await?;
            sqlx::query(
                "UPDATE vault_entries
                 SET kind = ?, title = ?, url = ?, group_name = ?, tags_json = ?, note = ?, is_favorite = ?, sort_order = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&kind)
            .bind(&title)
            .bind(&url)
            .bind(&group)
            .bind(&tags_json)
            .bind(&note)
            .bind(fav)
            .bind(next_order)
            .bind(&now)
            .bind(&entry_id)
            .execute(pool())
            .await
            .map_err(|e| AppError::from(format!("更新条目失败: {}", e)))?;
        } else {
            sqlx::query(
                "UPDATE vault_entries
                 SET kind = ?, title = ?, url = ?, tags_json = ?, note = ?, is_favorite = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&kind)
            .bind(&title)
            .bind(&url)
            .bind(&tags_json)
            .bind(&note)
            .bind(fav)
            .bind(&now)
            .bind(&entry_id)
            .execute(pool())
            .await
            .map_err(|e| AppError::from(format!("更新条目失败: {}", e)))?;
        }
        return fetch_summary_by_id(&entry_id).await;
    }

    // 处理敏感内容加密：若编辑的是既有含密文条目，无论覆盖还是清空都必须先通过鉴权，防止未解锁直接抹掉密文
    if is_update {
        let prev_mode: Option<(String, i64)> =
            sqlx::query_as("SELECT lock_mode, has_secret FROM vault_entries WHERE id = ?")
                .bind(&entry_id)
                .fetch_optional(pool())
                .await
                .map_err(|e| AppError::from(format!("查询既有条目加密模式失败: {}", e)))?;
        if let Some((ref m, hs)) = prev_mode {
            if hs != 0 {
                match m.as_str() {
                    "custom" => {
                        let old_pw = input
                            .old_custom_password
                            .clone()
                            .or_else(|| input.custom_password.clone());
                        let _ = decrypt_entry_secret(&entry_id, old_pw).await?;
                    }
                    "global" => {
                        let (auto_lock_secs, _) = load_settings().await?;
                        if active_global_key(auto_lock_secs).is_none() {
                            return Err(AppError::from(
                                "请先解锁全局主密码，再修改或清除此条目的加密内容".to_string(),
                            ));
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    let secret_payload = input.secret.unwrap_or_default();
    let (has_secret, lock_mode, ct_opt, nonce_opt, salt_opt) = if secret_payload.is_empty() {
        (0_i64, "none".to_string(), None, None, None)
    } else {
        let mut plain_bytes = serde_json::to_vec(&secret_payload)
            .map_err(|e| AppError::from(format!("序列化敏感内容失败: {}", e)))?;
        let aad = crypto::entry_aad(&entry_id, CURRENT_SECRET_VERSION);

        let target_mode = match input.lock_mode.as_str() {
            "custom" => "custom",
            _ => "global",
        };

        let result = match target_mode {
            "custom" => {
                let pw = input
                    .custom_password
                    .filter(|s| s.chars().count() >= 4)
                    .ok_or_else(|| AppError::from("独立二级密码长度至少 4 位".to_string()))?;
                let salt: [u8; 16] = crypto::random_bytes()?;
                let key = derive_key_async(pw, salt).await?;
                let (ct, nonce) = crypto::encrypt_with_key(&key, &plain_bytes, &aad)?;
                (
                    1_i64,
                    "custom".to_string(),
                    Some(ct),
                    Some(nonce),
                    Some(crypto::encode_b64(&salt)),
                )
            }
            _ => {
                let (auto_lock_secs, _) = load_settings().await?;
                let key = active_global_key(auto_lock_secs).ok_or_else(|| {
                    AppError::from("请先设置并解锁全局主密码，再保存敏感信息".to_string())
                })?;
                let (ct, nonce) = crypto::encrypt_with_key(&key, &plain_bytes, &aad)?;
                (1_i64, "global".to_string(), Some(ct), Some(nonce), None)
            }
        };
        plain_bytes.zeroize();
        result
    };

    if is_update {
        let existing: Option<(String, i64)> =
            sqlx::query_as("SELECT group_name, is_favorite FROM vault_entries WHERE id = ?")
                .bind(&entry_id)
                .fetch_optional(pool())
                .await
                .map_err(|e| AppError::from(format!("查询条目失败: {}", e)))?;
        let (old_group, old_fav) =
            existing.ok_or_else(|| AppError::from("条目不存在".to_string()))?;
        let fav = input.is_favorite.map(|b| if b { 1 } else { 0 }).unwrap_or(old_fav);

        if old_group != group {
            let next_order = next_sort_order(&group).await?;
            sqlx::query(
                "UPDATE vault_entries
                 SET kind = ?, title = ?, url = ?, group_name = ?, tags_json = ?, note = ?,
                     is_favorite = ?, sort_order = ?, has_secret = ?, lock_mode = ?,
                     secret_ciphertext = ?, secret_nonce = ?, secret_salt = ?, secret_version = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&kind)
            .bind(&title)
            .bind(&url)
            .bind(&group)
            .bind(&tags_json)
            .bind(&note)
            .bind(fav)
            .bind(next_order)
            .bind(has_secret)
            .bind(&lock_mode)
            .bind(&ct_opt)
            .bind(&nonce_opt)
            .bind(&salt_opt)
            .bind(CURRENT_SECRET_VERSION)
            .bind(&now)
            .bind(&entry_id)
            .execute(pool())
            .await
            .map_err(|e| AppError::from(format!("更新密码本条目失败: {}", e)))?;
        } else {
            sqlx::query(
                "UPDATE vault_entries
                 SET kind = ?, title = ?, url = ?, tags_json = ?, note = ?,
                     is_favorite = ?, has_secret = ?, lock_mode = ?,
                     secret_ciphertext = ?, secret_nonce = ?, secret_salt = ?, secret_version = ?, updated_at = ?
                 WHERE id = ?",
            )
            .bind(&kind)
            .bind(&title)
            .bind(&url)
            .bind(&tags_json)
            .bind(&note)
            .bind(fav)
            .bind(has_secret)
            .bind(&lock_mode)
            .bind(&ct_opt)
            .bind(&nonce_opt)
            .bind(&salt_opt)
            .bind(CURRENT_SECRET_VERSION)
            .bind(&now)
            .bind(&entry_id)
            .execute(pool())
            .await
            .map_err(|e| AppError::from(format!("更新密码本条目失败: {}", e)))?;
        }
    } else {
        let next_order = next_sort_order(&group).await?;
        let fav = if input.is_favorite.unwrap_or(false) { 1_i64 } else { 0_i64 };
        sqlx::query(
            "INSERT INTO vault_entries
             (id, kind, title, url, group_name, tags_json, note, is_favorite, sort_order,
              has_secret, lock_mode, secret_ciphertext, secret_nonce, secret_salt, secret_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&entry_id)
        .bind(&kind)
        .bind(&title)
        .bind(&url)
        .bind(&group)
        .bind(&tags_json)
        .bind(&note)
        .bind(fav)
        .bind(next_order)
        .bind(has_secret)
        .bind(&lock_mode)
        .bind(&ct_opt)
        .bind(&nonce_opt)
        .bind(&salt_opt)
        .bind(CURRENT_SECRET_VERSION)
        .bind(&now)
        .bind(&now)
        .execute(pool())
        .await
        .map_err(|e| AppError::from(format!("创建密码本条目失败: {}", e)))?;
    }

    fetch_summary_by_id(&entry_id).await
}

async fn next_sort_order(group: &str) -> AppResult<i64> {
    let row: (Option<i64>,) =
        sqlx::query_as("SELECT MAX(sort_order) FROM vault_entries WHERE group_name = ?")
            .bind(group)
            .fetch_one(pool())
            .await
            .map_err(|e| AppError::from(format!("计算排序序号失败: {}", e)))?;
    Ok(row.0.map(|m| m + 1).unwrap_or(0))
}

#[tauri::command]
#[specta::specta]
pub async fn vault_delete_entry(id: String) -> AppResult<()> {
    sqlx::query("DELETE FROM vault_entries WHERE id = ?")
        .bind(&id)
        .execute(pool())
        .await
        .map_err(|e| AppError::from(format!("删除条目失败: {}", e)))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn vault_toggle_favorite(id: String) -> AppResult<VaultEntrySummary> {
    let now = current_time();
    let res = sqlx::query(
        "UPDATE vault_entries SET is_favorite = CASE WHEN is_favorite = 0 THEN 1 ELSE 0 END, updated_at = ? WHERE id = ?",
    )
    .bind(&now)
    .bind(&id)
    .execute(pool())
    .await
    .map_err(|e| AppError::from(format!("切换收藏状态失败: {}", e)))?;
    if res.rows_affected() == 0 {
        return Err(AppError::from("条目不存在".to_string()));
    }
    fetch_summary_by_id(&id).await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_reveal_secret(
    id: String,
    custom_password: Option<String>,
) -> AppResult<VaultSecretPayload> {
    decrypt_entry_secret(&id, custom_password).await
}

/// 在后端解密指定敏感字段并直写系统剪贴板（自动绕过剪贴板历史监控 + 可选定时清空）。
/// `field` 支持: `"username"` | `"password"` | `"privateNote"` | `"extra:<index>"` | `"all"`。
#[tauri::command]
#[specta::specta]
pub async fn vault_copy_secret(
    id: String,
    field: String,
    custom_password: Option<String>,
) -> AppResult<u64> {
    let payload = decrypt_entry_secret(&id, custom_password).await?;
    let value = match field.as_str() {
        "all" => format_all_secret_fields(&payload),
        "username" => payload.username,
        "password" => payload.password,
        "privateNote" => payload.private_note,
        other if other.starts_with("extra:") => {
            let idx: usize = other["extra:".len()..]
                .parse()
                .map_err(|_| AppError::from("扩展字段索引非法".to_string()))?;
            payload
                .extra_fields
                .get(idx)
                .map(|f| f.value.clone())
                .unwrap_or_default()
        }
        _ => return Err(AppError::from(format!("未知敏感字段: {}", field))),
    };

    if value.is_empty() {
        return Err(AppError::from("该字段为空，无可复制内容".to_string()));
    }

    let (_, clear_secs) = load_settings().await?;
    super::clipboard::write_sensitive_to_clipboard(value, clear_secs).await?;
    Ok(clear_secs)
}

fn format_all_secret_fields(payload: &VaultSecretPayload) -> String {
    let standard_fields = [
        ("访问账号", payload.username.as_str()),
        ("访问密码", payload.password.as_str()),
        ("隐私备注", payload.private_note.as_str()),
    ];
    let mut lines = Vec::new();
    for (label, value) in standard_fields {
        if !value.is_empty() {
            lines.push(format!("{label}：{value}"));
        }
    }
    for (index, field) in payload.extra_fields.iter().enumerate() {
        if field.value.is_empty() {
            continue;
        }
        let label = field.label.trim();
        if label.is_empty() {
            lines.push(format!("扩展字段 #{}：{}", index + 1, field.value));
        } else {
            lines.push(format!("{label}：{}", field.value));
        }
    }
    lines.join("\n")
}

/// 仅导出公开导航信息（不含任何账密与隐私备注）。
#[tauri::command]
#[specta::specta]
pub async fn vault_export_bookmarks() -> AppResult<String> {
    let entries = vault_list_entries().await?;
    let items: Vec<ExportBookmarkItem> = entries
        .into_iter()
        .filter(|e| e.url.is_some())
        .map(|e| ExportBookmarkItem {
            title: e.title,
            url: e.url,
            group: e.group,
            tags: e.tags,
            note: e.note,
            is_favorite: e.is_favorite,
        })
        .collect();
    let pkg = ExportBookmarksFile {
        file_type: "codeshelf-vault-bookmarks".to_string(),
        version: 1,
        exported_at: current_time(),
        entries: items,
    };
    serde_json::to_string_pretty(&pkg)
        .map_err(|e| AppError::from(format!("序列化导出数据失败: {}", e)))
}

/// 全量加密备份导出（仅保留密文、盐与 Nonce，绝不导出明文密码）。
#[tauri::command]
#[specta::specta]
pub async fn vault_export_encrypted() -> AppResult<String> {
    #[derive(sqlx::FromRow)]
    struct ExportEncryptedRow {
        id: String,
        kind: String,
        title: String,
        url: Option<String>,
        group_name: String,
        tags_json: String,
        note: Option<String>,
        is_favorite: i64,
        sort_order: i64,
        has_secret: i64,
        lock_mode: String,
        secret_ciphertext: Option<String>,
        secret_nonce: Option<String>,
        secret_salt: Option<String>,
        secret_version: i64,
        created_at: String,
        updated_at: String,
    }
    let rows: Vec<ExportEncryptedRow> = sqlx::query_as(
        "SELECT id, kind, title, url, group_name, tags_json, note, is_favorite, sort_order,
                has_secret, lock_mode, secret_ciphertext, secret_nonce, secret_salt, secret_version,
                created_at, updated_at
         FROM vault_entries ORDER BY sort_order ASC, created_at ASC",
    )
    .fetch_all(pool())
    .await
    .map_err(|e| AppError::from(format!("读取全量加密条目失败: {}", e)))?;

    let entries = rows
        .into_iter()
        .map(|r| ExportEncryptedEntry {
            id: r.id,
            kind: r.kind,
            title: r.title,
            url: r.url,
            group: r.group_name,
            tags: serde_json::from_str(&r.tags_json).unwrap_or_default(),
            note: r.note,
            is_favorite: r.is_favorite != 0,
            sort_order: r.sort_order as i32,
            has_secret: r.has_secret != 0,
            lock_mode: r.lock_mode,
            secret_ciphertext: r.secret_ciphertext,
            secret_nonce: r.secret_nonce,
            secret_salt: r.secret_salt,
            secret_version: r.secret_version,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
        .collect();

    let pkg = ExportEncryptedFile {
        file_type: "codeshelf-vault-encrypted".to_string(),
        version: 1,
        exported_at: current_time(),
        master_salt: get_meta(META_MASTER_SALT).await?,
        master_verifier: get_meta(META_MASTER_VERIFIER).await?,
        group_order: vault_get_group_order().await?,
        entries,
    };
    serde_json::to_string_pretty(&pkg)
        .map_err(|e| AppError::from(format!("序列化加密备份失败: {}", e)))
}

/// 导入公开导航 JSON（向后兼容数组或带 entries 包装）。
#[tauri::command]
#[specta::specta]
pub async fn vault_import_bookmarks(json: String) -> AppResult<u32> {
    let val: serde_json::Value = serde_json::from_str(&json)
        .map_err(|e| AppError::from(format!("导入文件 JSON 格式错误: {}", e)))?;
    let list_val = if let Some(arr) = val.as_array() {
        arr.clone()
    } else if let Some(arr) = val.get("entries").and_then(|v| v.as_array()) {
        arr.clone()
    } else {
        return Err(AppError::from("导入文件中没有找到有效的导航列表".to_string()));
    };

    let now = current_time();
    let mut imported: u32 = 0;
    for item in list_val {
        let Some(title) = item.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let url = item
            .get("url")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        if url.is_none() {
            continue;
        }
        let group = item
            .get("group")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(default_group);
        let note = item
            .get("note")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let tags: Vec<String> = item
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let is_fav = item.get("isFavorite").and_then(|v| v.as_bool()).unwrap_or(false);
        let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
        let next_order = next_sort_order(&group).await?;
        let id = generate_id();

        sqlx::query(
            "INSERT INTO vault_entries
             (id, kind, title, url, group_name, tags_json, note, is_favorite, sort_order,
              has_secret, lock_mode, secret_version, created_at, updated_at)
             VALUES (?, 'bookmark', ?, ?, ?, ?, ?, ?, ?, 0, 'none', 1, ?, ?)",
        )
        .bind(&id)
        .bind(title)
        .bind(&url)
        .bind(&group)
        .bind(&tags_json)
        .bind(&note)
        .bind(if is_fav { 1_i64 } else { 0_i64 })
        .bind(next_order)
        .bind(&now)
        .bind(&now)
        .execute(pool())
        .await
        .map_err(|e| AppError::from(format!("导入导航条目失败: {}", e)))?;
        imported += 1;
    }

    Ok(imported)
}
