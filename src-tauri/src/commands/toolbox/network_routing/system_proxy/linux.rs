// 仅在明确使用 GNOME 的桌面写入。其他桌面环境可用手动 PAC。
use super::{AppResult, Settings, CHANGED};
use std::process::Command;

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

fn setting(action: &str, key: &str, value: Option<&str>) -> AppResult<String> {
    let output = Command::new("/usr/bin/gsettings")
        .args([action, "org.gnome.system.proxy", key])
        .args(value)
        .output()?;
    if !output.status.success() {
        return Err("无法访问 GNOME 代理设置，请检查权限".into());
    }
    Ok(String::from_utf8(output.stdout)
        .map_err(|_| "无法读取 GNOME 代理设置")?
        .trim()
        .trim_matches('\'')
        .to_owned())
}

pub(super) fn read(_: &str) -> AppResult<Settings> {
    let mode = setting("get", "mode", None)?;
    Ok(Settings {
        enabled: Some(mode == "auto"),
        url: Some(setting("get", "autoconfig-url", None)?),
        other: !matches!(mode.as_str(), "none" | "auto"),
    })
}

pub(super) fn replace(target: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    if read(target)? != *current {
        return Err(CHANGED.into());
    }
    // 先停用再清地址，启动时顺序相反。中断时可凭地址识别半完成的操作。
    if next.enabled != Some(true) && current.enabled == Some(true) {
        setting("set", "mode", Some("none"))?;
    }
    let url = next
        .url
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("''");
    setting("set", "autoconfig-url", Some(url))?;
    if next.enabled == Some(true) && current.enabled != Some(true) {
        if read(target)?
            != (Settings {
                url: next.url.clone(),
                ..current.clone()
            })
        {
            return Err(CHANGED.into());
        }
        setting("set", "mode", Some("auto"))?;
    }
    Ok(())
}
