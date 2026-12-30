// 仅在明确使用 GNOME 的桌面写入。其他桌面环境可用手动 PAC。
use super::{AppResult, Settings, CHANGED};
use std::ffi::CStr;

#[cfg(not(test))]
#[path = "linux_gio.rs"]
mod gio;
#[cfg(not(test))]
use gio::Proxy;
#[cfg(test)]
use tests::Proxy;

const MODE: &CStr = c"mode";
const URL: &CStr = c"autoconfig-url";

#[cfg(not(test))]
pub(super) fn target(_: Option<&str>) -> AppResult<String> {
    if !std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|name| name.eq_ignore_ascii_case("gnome"))
    {
        return Err("当前桌面不支持自动配置系统 PAC，请关闭自动配置，按手动说明操作。".into());
    }
    Ok("GNOME".into())
}

pub(super) fn read(_: &str) -> AppResult<Settings> {
    let proxy = Proxy::open()?;
    let mode = proxy.get(MODE)?;
    Ok(Settings {
        enabled: Some(mode == "auto"),
        url: Some(proxy.get(URL)?),
        other: !matches!(mode.as_str(), "none" | "auto"),
    })
}

pub(super) fn replace(target: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    // GSettings 延迟写入，此时变更仅在 pending 实例中可见。保留外部新开的手动代理。
    let mut pending = Proxy::open()?;
    if current.enabled != next.enabled {
        let mode = if next.enabled == Some(true) {
            "auto"
        } else {
            "none"
        };
        pending.set(MODE, mode)?;
    }
    pending.set(URL, next.url.as_deref().unwrap_or_default())?;
    // 用另一个实例复核实际状态。dconf 一次提交两项，避免逐条写时清空 VPN 刚换上的地址。
    if read(target)? != *current {
        return Err(CHANGED.into());
    }
    pending.apply();
    Ok(())
}

#[cfg(test)]
#[path = "linux_tests.rs"]
mod tests;
