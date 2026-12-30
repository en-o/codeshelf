// 首次连接取本次握手的公钥并拒绝认证。用户核对并确认该指纹后才写入 known_hosts。
// 新连接仍严格校验。已记录的主机密钥变化、文件无法读取均不提供“继续”选项。
use super::ssh_auth;
use crate::error::{AppError, AppResult};
use ring::hmac;
use russh::{
    client,
    keys::{known_hosts, ssh_key::known_hosts::HostPatterns, PublicKey},
};
use std::{
    collections::{hash_map::Entry, HashMap},
    fs,
    io::ErrorKind,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, OnceLock},
};

const HOSTKEY_ERROR_MARKER: &str = "HOSTKEY_NOT_TRUSTED:";

// 只保留每个地址最近一次未确认的公钥，信任时不会另起一次不受启停控制的网络请求。
// 同一把锁也串行化三个工具对 known_hosts 的“检查后写入”。
static PENDING: LazyLock<Mutex<HashMap<(String, u16), PublicKey>>> =
    LazyLock::new(Default::default);

#[cfg(not(test))]
fn known_hosts_path(_port: u16) -> AppResult<PathBuf> {
    Ok(ssh_auth::home_dir()?.join(".ssh/known_hosts"))
}

#[cfg(test)]
pub(super) fn known_hosts_path(port: u16) -> AppResult<PathBuf> {
    Ok(ssh_auth::home_dir()?.with_extension(format!("hosts-{port}")))
}

#[derive(PartialEq, Eq)]
enum HostKeyVerdict {
    Known,
    Unknown,
    Changed,
}

fn matches_host(patterns: &str, target: &str) -> AppResult<bool> {
    if patterns.starts_with('|') {
        // OpenSSH 的 |1| 记录只对应一个地址。保留原大小写记录，也检查规范化的 DNS 名。
        let Ok(HostPatterns::HashedName { salt, hash }) = patterns.parse() else {
            return Ok(false);
        };
        let mac = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &salt);
        return Ok(hmac::verify(&mac, target.as_bytes(), &hash).is_ok()
            || hmac::verify(&mac, target.to_ascii_lowercase().as_bytes(), &hash).is_ok());
    }
    ssh_auth::match_host_patterns(patterns.split(','), target)
}

fn verdict(host: &str, port: u16, key: &PublicKey) -> AppResult<HostKeyVerdict> {
    let records = match fs::read_to_string(known_hosts_path(port)?) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(HostKeyVerdict::Unknown),
        Err(e) => {
            return Err(AppError::SshPermanent(format!(
                "读取 known_hosts 失败：{e}"
            )))
        }
    };
    let target = if port == 22 {
        host.to_owned()
    } else {
        format!("[{host}]:{port}")
    };
    // russh 的 known_host_keys_path 不识别 @revoked。普通记录命中后仍要检查后续撤销。
    let mut recorded = false;
    let mut matched = false;
    let mut conflict = false;
    for (index, line) in records.lines().enumerate() {
        let mut fields = line.split_ascii_whitespace();
        let Some(first) = fields.next() else { continue };
        if first.starts_with('#') || first == "@cert-authority" {
            continue;
        }
        let revoked = first.eq_ignore_ascii_case("@revoked");
        let hosts = if revoked {
            fields.next().unwrap_or_default()
        } else {
            first
        };
        if !matches_host(hosts, &target)? {
            continue;
        }
        let invalid =
            || AppError::SshPermanent(format!("known_hosts 第 {} 行主机密钥无效", index + 1));
        let algorithm = fields.next().ok_or_else(invalid)?;
        let data = fields.next().ok_or_else(invalid)?;
        let saved =
            PublicKey::from_openssh(&format!("{algorithm} {data}")).map_err(|_| invalid())?;
        let same = saved.key_data() == key.key_data();
        if revoked {
            if same {
                return Err(AppError::SshPermanent(format!(
                    "{host}:{port} 主机密钥已撤销，已拒绝连接，请核实服务器身份和 known_hosts 记录"
                )));
            }
            continue;
        }
        recorded = true;
        matched |= same;
        conflict |= !same && saved.algorithm() == key.algorithm();
    }
    Ok(if !recorded {
        HostKeyVerdict::Unknown
    } else if matched && !conflict {
        HostKeyVerdict::Known
    } else {
        HostKeyVerdict::Changed
    })
}

fn changed(host: &str, port: u16, key: &PublicKey) -> AppError {
    AppError::SshPermanent(format!(
        "{host}:{port} 主机密钥已变更，已拒绝连接。当前指纹为 {}，请先通过可信渠道核实服务器身份，再检查 known_hosts 中的旧记录",
        fingerprint(key)
    ))
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(Default::default()).to_string()
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SshHostKeyInfo {
    /// "known" | "unknown" | "changed"
    pub status: String,
    pub fingerprint: String,
    pub algorithm: String,
    pub host: String,
    pub port: u16,
}

fn inspect(host: &str, port: u16, key: &PublicKey) -> AppResult<HostKeyVerdict> {
    let mut pending = PENDING.lock().unwrap();
    let addr = (host.to_owned(), port);
    pending.remove(&addr);
    let status = verdict(host, port, key)?;
    if status == HostKeyVerdict::Unknown {
        pending.insert(addr, key.clone());
    }
    Ok(status)
}

fn host_info(host: &str, port: u16, key: &PublicKey, status: HostKeyVerdict) -> SshHostKeyInfo {
    SshHostKeyInfo {
        status: match status {
            HostKeyVerdict::Unknown => "unknown",
            HostKeyVerdict::Known => "known",
            HostKeyVerdict::Changed => "changed",
        }
        .into(),
        fingerprint: fingerprint(key),
        algorithm: key.algorithm().to_string(),
        host: host.to_owned(),
        port,
    }
}

pub(super) fn accept_server_key(host: &str, port: u16, key: &PublicKey) -> AppResult<bool> {
    match inspect(host, port, key)? {
        HostKeyVerdict::Known => Ok(true),
        status @ HostKeyVerdict::Unknown => Err(AppError::SshPermanent(format!(
            "{HOSTKEY_ERROR_MARKER}{}",
            serde_json::to_string(&host_info(host, port, key, status))?
        ))),
        HostKeyVerdict::Changed => Err(changed(host, port, key)),
    }
}

// 单独探测命令只取指纹，永不发送凭据。
struct ProbeClient(Arc<OnceLock<PublicKey>>);

impl client::Handler for ProbeClient {
    type Error = AppError;

    async fn check_server_key(&mut self, key: &PublicKey) -> Result<bool, Self::Error> {
        let _ = self.0.set(key.clone());
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_probe_host_key(host: String, port: u16) -> AppResult<SshHostKeyInfo> {
    let slot = Arc::new(OnceLock::new());
    let result = ssh_auth::probe(&host, port, ProbeClient(slot.clone())).await;
    if let Some(key) = slot.get() {
        return Ok(host_info(&host, port, key, inspect(&host, port, key)?));
    }
    result?;
    Err(AppError::other(format!("未收到 {host}:{port} 主机密钥")))
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_trust_host_key(
    host: String,
    port: u16,
    expected_fingerprint: String,
) -> AppResult<()> {
    let mut pending = PENDING.lock().unwrap();
    let Entry::Occupied(entry) = pending.entry((host, port)) else {
        return Err(AppError::SshPermanent(
            "没有待确认的主机指纹，请重新连接".into(),
        ));
    };
    if fingerprint(entry.get()) != expected_fingerprint {
        return Err(AppError::SshPermanent(
            "指纹与最近一次握手不一致，拒绝信任，请重新连接".into(),
        ));
    }
    // 核对期间管理员可能已撤销密钥。用最新文件再检查一次，失败后须重新握手。
    let ((host, _), key) = entry.remove_entry();
    match verdict(&host, port, &key)? {
        HostKeyVerdict::Changed => return Err(changed(&host, port, &key)),
        HostKeyVerdict::Known => {}
        HostKeyVerdict::Unknown => {
            let path = known_hosts_path(port)?;
            known_hosts::learn_known_hosts_path(&host, port, &key, path)
                .map_err(|e| AppError::SshPermanent(format!("写入 known_hosts 失败：{e}")))?;
            if verdict(&host, port, &key)? != HostKeyVerdict::Known {
                return Err(AppError::SshPermanent(
                    "无法确认 known_hosts 已保存该密钥".into(),
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
