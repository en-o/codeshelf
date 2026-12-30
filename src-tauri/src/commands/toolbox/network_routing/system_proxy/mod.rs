// 系统代理是用户共享状态。只在空闲时写入，刷新和撤销前都核对本实例的完整 URL。
use super::super::tunnel_store::config;
use crate::{
    error::{AppError, AppResult},
    storage,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};

mod guard;
pub(crate) use guard::run_proxy_guard;
pub(super) use guard::Guard;

#[cfg(target_os = "macos")]
mod macos_settings;

#[cfg(not(test))]
#[cfg_attr(target_os = "macos", path = "macos.rs")]
#[cfg_attr(target_os = "windows", path = "windows.rs")]
#[cfg_attr(
    not(any(target_os = "windows", target_os = "macos")),
    path = "linux.rs"
)]
mod platform;

#[cfg(test)]
mod platform;

const CONFLICT: &str =
    "检测到已有代理、自动发现或已保存的 PAC 地址，未接管系统代理。可关闭自动配置，按手动说明操作。";
const CHANGED: &str = "系统代理已被其他程序或用户修改，已停止更新 PAC，请检查系统设置。";

#[derive(Clone, Default, PartialEq, Debug)]
struct Settings {
    enabled: Option<bool>,
    url: Option<String>,
    other: bool,
}

// 只允许接管空地址和关闭的开关。保留 macOS「键不存在」与「值为空」的区别。
// 记录更新前后两个地址，覆盖落盘后、系统写入前发生崩溃的窗口。
#[derive(Serialize, Deserialize, Default)]
struct Lease {
    target: String,
    had_flag: bool,
    had_url: bool,
    url: String,
    previous: Option<String>,
}

fn path() -> AppResult<PathBuf> {
    Ok(config()?.data_dir.join(".routing-pac.json"))
}

pub(super) fn pending() -> AppResult<bool> {
    Ok(path()?.try_exists()?)
}

fn load() -> AppResult<Lease> {
    storage::load_json_checked(&path()?, "系统 PAC 恢复记录")
}

fn prepare(previous: Option<String>, url: String) -> AppResult<(Lease, Settings)> {
    let target = platform::target(previous.as_deref())?;
    let current = platform::read(&target)?;
    let lease = if let Some(ref old) = previous {
        let lease = load()?;
        if lease.target != target
            || lease.url != *old
            || current.other
            || current.enabled != Some(true)
            || current.url != previous
        {
            return Err(CHANGED.into());
        }
        Lease {
            url,
            previous,
            ..lease
        }
    } else {
        if pending()? {
            return Err("请先恢复上次分流的系统代理".into());
        }
        if current.other
            || current.enabled == Some(true)
            || current.url.as_deref().is_some_and(|v| !v.is_empty())
        {
            return Err(CONFLICT.into());
        }
        Lease {
            target,
            had_flag: current.enabled.is_some(),
            had_url: current.url.is_some(),
            url,
            previous,
        }
    };
    Ok((lease, current))
}

fn commit((lease, current): (Lease, Settings)) -> AppResult<()> {
    storage::save_json_atomic(&path()?, &lease, "系统 PAC 恢复记录")?;
    let next = Settings {
        enabled: Some(true),
        url: Some(lease.url.clone()),
        other: false,
    };
    if let Err(e) = replace(&lease.target, &current, &next) {
        // 首次启用可能已写入但刷新或回读失败，按实际地址回滚。运行中刷新失败则保留恢复记录。
        if lease.previous.is_none() {
            recover_owned(Some(&lease.url)).map_err(|rollback| {
                AppError::other(format!("{e}。恢复系统代理失败：{rollback}"))
            })?;
        }
        return Err(e);
    }
    Ok(())
}

fn replace(target: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    platform::replace(target, current, next)?;
    if platform::read(target)? != *next {
        return Err("系统代理写入后校验失败，请检查系统权限和代理策略".into());
    }
    Ok(())
}

pub(crate) fn recover() -> AppResult<()> {
    if !pending()? {
        return Ok(());
    }
    let _lock = guard::lock()?;
    recover_owned(None)
}

// 活动会话由守护进程持锁。重启或手动重试时由 recover 自行持锁。
fn recover_owned(session: Option<&str>) -> AppResult<()> {
    if !pending()? {
        return Ok(());
    }
    let lease = load()?;
    // 更新规则只会改变查询参数。旧进程无权清理其他随机路径的恢复记录。
    if let Some(url) = session {
        let base = url.split('?').next();
        if lease.url.split('?').next() != base
            || lease
                .previous
                .as_ref()
                .is_some_and(|old| old.split('?').next() != base)
        {
            return Err(CHANGED.into());
        }
    }
    let current = platform::read(&lease.target)?;
    if current.url.as_ref().is_some_and(|url| {
        super::pac::is_local_url(url) && (url == &lease.url || Some(url) == lease.previous.as_ref())
    }) {
        // 用户后来打开的其他代理保持原样，只撤销我们的两个字段。
        let original = Settings {
            enabled: lease.had_flag.then_some(false),
            url: lease.had_url.then(String::new),
            other: current.other,
        };
        replace(&lease.target, &current, &original)?;
    }
    fs::remove_file(path()?)?;
    Ok(())
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::internal(format!("系统代理任务异常：{e}")))?
}

pub(super) async fn install(url: String) -> AppResult<Guard> {
    let plan = blocking(move || prepare(None, url)).await?;
    let guard = Guard::start(&plan.0.url)
        .await
        .map_err(|e| AppError::other(format!("无法启动 PAC 守护进程，未修改系统代理：{e}")))?;
    if let Err(e) = blocking(move || commit(plan)).await {
        guard.disarm().await;
        return Err(e);
    }
    Ok(guard)
}

fn apply(previous: Option<String>, url: String) -> AppResult<()> {
    commit(prepare(previous, url)?)
}

pub(super) async fn update(previous: String, url: String) -> AppResult<()> {
    blocking(move || apply(Some(previous), url)).await
}

pub(super) async fn uninstall(guard: Guard, url: String) -> AppResult<()> {
    let result = blocking(move || recover_owned(Some(&url))).await;
    guard.disarm().await;
    result.map_err(|e| AppError::other(format!("未能恢复系统代理，请重试：{e}")))
}

pub(super) async fn restore() -> AppResult<()> {
    blocking(recover)
        .await
        .map_err(|e| AppError::other(format!("未能恢复系统代理，请重试：{e}")))
}
