// 首次连接取本次握手的公钥并拒绝认证。用户核对并确认该指纹后才写入 known_hosts。
// 新连接仍严格校验。已记录的主机密钥变化、文件无法读取均不提供“继续”选项。
use super::ssh_auth;
use crate::error::{AppError, AppResult};
use russh::{
    client,
    keys::{known_hosts, ssh_key::PublicKey},
};
use std::{
    collections::HashMap,
    fs::File,
    io::ErrorKind,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, OnceLock},
};

const HOSTKEY_ERROR_MARKER: &str = "HOSTKEY_NOT_TRUSTED:";

// 只保留每个地址最近一次未确认的公钥，信任时不会另起一次不受启停控制的网络请求。
// 同一把锁也串行化两个工具对 known_hosts 的“检查后写入”。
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

fn verdict(host: &str, port: u16, key: &PublicKey) -> AppResult<HostKeyVerdict> {
    let path = known_hosts_path(port)?;
    // russh 的 known_host_keys_path 会把任意文件打开错误当作“无记录”。
    match File::open(&path) {
        Ok(_) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(HostKeyVerdict::Unknown),
        Err(e) => {
            return Err(AppError::SshPermanent(format!(
                "打开 known_hosts 失败：{e}"
            )))
        }
    }
    let keys = known_hosts::known_host_keys_path(host, port, &path)
        .map_err(|e| AppError::SshPermanent(format!("读取 known_hosts 失败：{e}")))?;
    if keys.is_empty() {
        return Ok(HostKeyVerdict::Unknown);
    }
    let mut matched = false;
    for (_, saved) in keys {
        if saved.algorithm() == key.algorithm() {
            if saved != *key {
                return Ok(HostKeyVerdict::Changed);
            }
            matched = true;
        }
    }
    Ok(if matched {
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
    let status = verdict(host, port, key)?;
    if status == HostKeyVerdict::Unknown {
        pending.insert(addr, key.clone());
    } else {
        pending.remove(&addr);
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
    let addr = (host, port);
    let key = pending
        .get(&addr)
        .ok_or_else(|| AppError::SshPermanent("没有待确认的主机指纹，请重新连接".into()))?;
    if fingerprint(key) != expected_fingerprint {
        return Err(AppError::SshPermanent(
            "指纹与最近一次握手不一致，拒绝信任，请重新连接".into(),
        ));
    }
    match verdict(&addr.0, port, key)? {
        HostKeyVerdict::Changed => return Err(changed(&addr.0, port, key)),
        HostKeyVerdict::Known => {}
        HostKeyVerdict::Unknown => {
            let path = known_hosts_path(port)?;
            known_hosts::learn_known_hosts_path(&addr.0, port, key, path)
                .map_err(|e| AppError::SshPermanent(format!("写入 known_hosts 失败：{e}")))?;
            if verdict(&addr.0, port, key)? != HostKeyVerdict::Known {
                return Err(AppError::SshPermanent(
                    "无法确认 known_hosts 已保存该密钥".into(),
                ));
            }
        }
    }
    pending.remove(&addr);
    Ok(())
}
