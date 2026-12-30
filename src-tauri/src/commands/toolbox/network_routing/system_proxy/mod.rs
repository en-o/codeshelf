// 系统代理是用户共享状态。只在空闲时写入，刷新和撤销前都核对本实例的完整 URL。
use super::super::tunnel_store::config;
use crate::error::{AppError, AppResult};
use journal::{load, path};
pub(super) use journal::{pending, recovery_status};
use serde::{Deserialize, Serialize};

mod journal;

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

#[cfg(all(test, not(target_os = "windows")))]
#[path = "linux.rs"]
mod linux_tests;

const CONFLICT: &str =
    "检测到已有代理、自动发现或已保存的 PAC 地址，未接管系统代理。可关闭自动配置，按手动说明操作。";
const CHANGED: &str = "系统代理已被其他程序或用户修改，请检查系统设置。";

#[derive(Clone, Default, PartialEq, Debug)]
struct Settings {
    enabled: Option<bool>,
    url: Option<String>,
    other: bool,
}

// 只允许接管空地址和关闭的开关。保留 macOS「键不存在」与「值为空」的区别。
// 记录更新前后两个地址，覆盖落盘后、系统写入前发生崩溃的窗口。
#[derive(Serialize, Deserialize)]
struct Lease {
    target: String,
    had_flag: bool,
    had_url: bool,
    url: String,
    previous: Option<String>,
    // 在撤销系统地址之前落盘，覆盖提交已成功但系统尚未应用时的断点。
    #[serde(default)]
    restoring: bool,
}

impl Lease {
    fn valid(&self) -> bool {
        !self.target.is_empty()
            && super::pac::is_local_url(&self.url)
            && self
                .previous
                .as_deref()
                .is_none_or(|prev| super::pac::is_local_url(prev) && self.same_session(prev))
    }

    fn same_session(&self, url: &str) -> bool {
        self.url.split('?').next() == url.split('?').next()
    }
}

fn prepare(previous: Option<String>, url: String) -> AppResult<(Lease, Settings)> {
    let target = platform::target(previous.as_deref())?;
    let current = platform::read(&target)?;
    let lease = if let Some(ref old) = previous {
        let lease = load()?;
        if lease.restoring
            || lease.target != target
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
            restoring: false,
            had_url: current.url.is_some(),
            url,
            previous,
        }
    };
    Ok((lease, current))
}

fn commit((lease, current): (Lease, Settings)) -> AppResult<()> {
    if let Err(e) = journal::save(&lease) {
        // 首次启用在两份记录落盘之前没有写入系统。刷新中断则保留新旧两个地址。
        if lease.previous.is_none() {
            journal::clear()?;
        }
        return Err(e);
    }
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
    journal::adopt_legacy()?;
    recover_owned(None)
}

// 活动会话由守护进程持锁。重启或手动重试时由 recover 自行持锁。
fn recover_owned(session: Option<&str>) -> AppResult<()> {
    if !pending()? {
        return Ok(());
    }
    let mut lease = load()?;
    if session.is_some_and(|url| !lease.same_session(url)) {
        return Err(CHANGED.into());
    }
    #[cfg(any(test, target_os = "macos"))]
    let Some(current) = platform::read_for_recovery(&lease.target)?
    else {
        // 已核实原网络服务消失，不向新主服务写入任何值。
        return journal::clear();
    };
    #[cfg(not(any(test, target_os = "macos")))]
    let current = platform::read(&lease.target)?;

    let original = Settings {
        enabled: lease.had_flag.then_some(false),
        url: lease.had_url.then(String::new),
        other: current.other,
    };
    if current
        .url
        .as_ref()
        .is_some_and(|url| url == &lease.url || Some(url) == lease.previous.as_ref())
    {
        lease.restoring = true;
        journal::save(&lease)?;
        replace(&lease.target, &current, &original)?;
    } else if lease.restoring && current == original {
        // 写入已完成。只补发系统通知，绝不重写代理或清空外部程序的新地址。
        #[cfg(any(test, target_os = "macos", target_os = "windows"))]
        platform::notify(&lease.target, &current)?;
    }
    journal::clear()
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

pub(super) async fn confirm_manual_restore() -> AppResult<()> {
    blocking(journal::confirm_damaged).await
}

pub(super) async fn check_active(url: String) -> AppResult<()> {
    blocking(move || {
        let target = platform::target(Some(&url))?;
        journal::check_session(&target, &url)?;
        let current = platform::read(&target)?;
        if current.other || current.enabled != Some(true) || current.url.as_ref() != Some(&url) {
            return Err("当前网络没有使用本次 PAC".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| {
        AppError::other(format!(
            "未能确认系统分流生效。{e} 请检查 VPN 或系统代理，已保留当前设置。"
        ))
    })
}
