// WinINet 默认 LAN 连接属于当前用户。使用系统 API 维护连接设置，不直接编辑二进制注册表项。
use super::{AppError, AppResult, Settings, CHANGED};
use windows::{
    core::PWSTR,
    Win32::{
        Foundation::{GlobalFree, HGLOBAL},
        Networking::WinInet::*,
    },
};

pub(super) fn target(_: Option<&str>) -> AppResult<String> {
    Ok("LAN".into())
}

fn list(options: &mut [INTERNET_PER_CONN_OPTIONW]) -> INTERNET_PER_CONN_OPTION_LISTW {
    INTERNET_PER_CONN_OPTION_LISTW {
        dwSize: size_of::<INTERNET_PER_CONN_OPTION_LISTW>() as u32,
        dwOptionCount: options.len() as u32,
        pOptions: options.as_mut_ptr(),
        ..Default::default()
    }
}

fn query() -> AppResult<(Settings, u32)> {
    let mut options = [INTERNET_PER_CONN_OPTIONW::default(); 2];
    // FLAGS_UI 保留自动检测的真实开关，即使 WPAD 上次探测没有结果。
    options[0].dwOption = INTERNET_PER_CONN(INTERNET_PER_CONN_FLAGS_UI);
    options[1].dwOption = INTERNET_PER_CONN_AUTOCONFIG_URL;
    let mut info = list(&mut options);
    let mut size = info.dwSize;
    unsafe {
        InternetQueryOptionW(
            None,
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            Some(std::ptr::from_mut(&mut info).cast()),
            &mut size,
        )
        .map_err(|e| AppError::other(format!("读取 Windows 代理失败：{e}")))?;
        let flags = options[0].Value.dwValue;
        let string = options[1].Value.pszValue;
        let url = if string.is_null() {
            String::new()
        } else {
            let value = string.to_string();
            let _ = GlobalFree(Some(HGLOBAL(string.0.cast())));
            value.map_err(|_| "无法识别 Windows PAC 地址")?
        };
        Ok((
            Settings {
                enabled: Some(flags & PROXY_TYPE_AUTO_PROXY_URL != 0),
                url: Some(url),
                other: flags & (PROXY_TYPE_PROXY | PROXY_TYPE_AUTO_DETECT) != 0,
            },
            flags,
        ))
    }
}

pub(super) fn read(_: &str) -> AppResult<Settings> {
    Ok(query()?.0)
}

pub(super) fn replace(_: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    let (actual, flags) = query()?;
    if actual != *current {
        return Err(CHANGED.into());
    }
    let mut url: Vec<u16> = next
        .url
        .as_deref()
        .unwrap_or_default()
        .encode_utf16()
        .chain([0])
        .collect();
    let mut options = [INTERNET_PER_CONN_OPTIONW::default(); 2];
    options[0].dwOption = INTERNET_PER_CONN_FLAGS;
    options[0].Value.dwValue = if next.enabled == Some(true) {
        flags | PROXY_TYPE_AUTO_PROXY_URL
    } else {
        flags & !PROXY_TYPE_AUTO_PROXY_URL
    };
    options[1].dwOption = INTERNET_PER_CONN_AUTOCONFIG_URL;
    options[1].Value.pszValue = PWSTR(url.as_mut_ptr());
    let info = list(&mut options);
    unsafe {
        InternetSetOptionW(
            None,
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            Some(std::ptr::from_ref(&info).cast()),
            info.dwSize,
        )
        .map_err(|e| AppError::other(format!("保存 Windows 代理失败：{e}")))?;
    }
    refresh()
}

pub(super) fn notify(target: &str, current: &Settings) -> AppResult<()> {
    if read(target)? != *current {
        return Err(CHANGED.into());
    }
    refresh()
}

fn refresh() -> AppResult<()> {
    unsafe {
        for option in [INTERNET_OPTION_SETTINGS_CHANGED, INTERNET_OPTION_REFRESH] {
            InternetSetOptionW(None, option, None, 0)
                .map_err(|e| AppError::other(format!("刷新 Windows 代理失败：{e}")))?;
        }
    }
    Ok(())
}
