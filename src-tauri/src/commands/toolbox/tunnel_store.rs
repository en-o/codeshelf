// 两种隧道共用保存和凭据规则，各自拥有独立的锁、状态和文件。
use super::{default_group, SshAuthMethod};
use crate::error::{AppError, AppResult};
use crate::storage::{self, config::StorageConfig};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use tokio::sync::Mutex;

#[cfg(not(test))]
pub(super) use crate::storage::get_storage_config as config;

// 命令测试只能接触临时目录，绝不初始化应用实际的存储根目录。
#[cfg(test)]
pub(super) fn config() -> AppResult<&'static StorageConfig> {
    static TEMP: std::sync::OnceLock<StorageConfig> = std::sync::OnceLock::new();
    Ok(TEMP.get_or_init(|| {
        let root = storage::unique_test_dir("codeshelf-tunnels");
        StorageConfig {
            logs_dir: root.join("logs"),
            data_dir: root.join("data"),
        }
    }))
}

pub(super) type PathFn = fn(&StorageConfig) -> PathBuf;

/// 持有单个工具的列表锁直至原子替换成功。期间不发布临时值，失败也无需回滚状态。
pub(super) async fn commit<T: Clone + serde::Serialize, R>(
    state: &Mutex<HashMap<String, T>>,
    file: PathFn,
    label: &'static str,
    edit: impl FnOnce(&mut HashMap<String, T>) -> AppResult<R>,
) -> AppResult<R> {
    let mut current = state.lock().await;
    let mut next = current.clone();
    let result = edit(&mut next)?;
    let content = serde_json::to_vec(&next.values().collect::<Vec<_>>())?;
    save(file, label, content).await?;
    *current = next;
    Ok(result)
}

async fn save(file: PathFn, label: &'static str, content: Vec<u8>) -> AppResult<()> {
    let config = config()?;
    tokio::task::spawn_blocking(move || {
        config.ensure_dirs()?;
        storage::write_atomic(file(config), content)
            .map_err(|e| AppError::other(format!("保存{label}失败：{e}")))
    })
    .await
    .map_err(|e| AppError::other(format!("保存{label}任务失败：{e}")))?
}

pub(super) fn group_name(group: Option<String>) -> String {
    group
        .map(|g| g.trim().to_owned())
        .filter(|g| !g.is_empty())
        .unwrap_or_else(default_group)
}

pub(super) fn groups(file: PathFn) -> AppResult<Vec<String>> {
    storage::load_json_checked(&file(config()?), "隧道分组排序")
}

pub(super) async fn save_groups(file: PathFn, order: Vec<String>) -> AppResult<Vec<String>> {
    groups(file)?;
    let mut seen = HashSet::new();
    let names: Vec<_> = order
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && seen.insert(s.clone()))
        .collect();
    save(file, "隧道分组排序", serde_json::to_vec(&names)?).await?;
    Ok(names)
}

/// 输入顺序优先，未出现在本次拖动中的同组成员保留相对顺序。
pub(super) fn reorder<'a>(
    rows: impl Iterator<Item = (&'a str, &'a str, &'a mut i32)>,
    ids: &[String],
) {
    let mut ranks = HashMap::new();
    for (rank, id) in ids.iter().enumerate() {
        ranks.entry(id.as_str()).or_insert(rank);
    }
    let mut rows: Vec<_> = rows.collect();
    rows.sort_by_key(|(id, created, order)| {
        (
            ranks.get(id).copied().unwrap_or(usize::MAX),
            **order,
            *created,
            *id,
        )
    });
    for (index, (_, _, order)) in rows.into_iter().enumerate() {
        *order = index as i32;
    }
}

impl SshAuthMethod {
    /// 密码、私钥路径和口令只存在后端。返回值为 (已有密码或口令, 已有私钥路径)。
    pub(super) fn redact(&mut self) -> (bool, bool) {
        match self {
            Self::Password { password } => (!std::mem::take(password).is_empty(), false),
            Self::Key {
                key_path,
                passphrase,
            } => (
                passphrase.take().is_some_and(|s| !s.is_empty()),
                !std::mem::take(key_path).trim().is_empty(),
            ),
            Self::SshConfig { .. } => (false, false),
        }
    }

    pub(super) fn retain_saved(
        &mut self,
        old: Option<&Self>,
        keep_secret: bool,
        keep_key: bool,
    ) -> AppResult<()> {
        if !keep_secret && !keep_key {
            return Ok(());
        }
        match (self, old) {
            (Self::Password { password }, Some(Self::Password { password: saved }))
                if !keep_key =>
            {
                password.clone_from(saved);
            }
            (
                Self::Key {
                    key_path,
                    passphrase,
                },
                Some(Self::Key {
                    key_path: path,
                    passphrase: saved,
                }),
            ) if keep_key => {
                key_path.clone_from(path);
                if keep_secret {
                    passphrase.clone_from(saved);
                }
            }
            _ => return Err(AppError::invalid("认证方式或私钥已更改，请重新填写凭据")),
        }
        Ok(())
    }

    pub(super) fn validate_server(&self, host: &str, port: u16, user: &str) -> AppResult<()> {
        if let Self::SshConfig { host_alias } = self {
            if host_alias.trim().is_empty() {
                return Err(AppError::invalid("SSH config Host 别名不能为空"));
            }
            return Ok(());
        }
        if user.trim().is_empty() {
            return Err(AppError::invalid("请填写 SSH 用户名"));
        }
        super::ssh_auth::validate_endpoint(host.trim(), port)
    }

    pub(super) fn require_credentials(&self) -> AppResult<()> {
        match self {
            Self::Password { password } if password.is_empty() => {
                Err(AppError::invalid("请编辑并补填 SSH 密码"))
            }
            Self::Key { key_path, .. } if key_path.trim().is_empty() => {
                Err(AppError::invalid("请编辑并补填私钥路径"))
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
pub(super) mod tests;
