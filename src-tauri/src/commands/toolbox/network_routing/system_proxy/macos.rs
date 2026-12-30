// 只处理主网络服务，恢复按原 service ID 定位，即使期间切换了网络。
use super::{AppResult, Settings, CHANGED, CONFLICT};
use security_framework_sys::authorization::{
    AuthorizationCreate, AuthorizationFree, AuthorizationRef,
};
use std::ptr;
use system_configuration::{
    core_foundation::{
        array::CFArray,
        base::{CFType, TCFType},
        dictionary::CFDictionary,
        string::CFString,
    },
    dynamic_store::SCDynamicStoreBuilder,
    network_configuration::SCNetworkService,
    preferences::SCPreferences,
    sys::{network_configuration::*, preferences::*},
};

use super::macos_settings::{settings, updated, Dict};

pub(super) fn target(previous: Option<&str>) -> AppResult<String> {
    let store = SCDynamicStoreBuilder::new("CodeShelf")
        .build()
        .ok_or("无法读取当前网络服务")?;
    // 同时检查当前生效的代理，避免忽略描述文件、VPN 等提供的设置。
    let effective = settings(&store.get_proxies().ok_or("无法确认当前系统代理")?)?;
    if let Some(url) = previous {
        if effective.other
            || effective.enabled != Some(true)
            || effective.url.as_deref() != Some(url)
        {
            return Err(CHANGED.into());
        }
    } else if effective.other
        || effective.enabled == Some(true)
        || effective.url.as_deref().is_some_and(|url| !url.is_empty())
    {
        return Err(CONFLICT.into());
    }
    for key in ["State:/Network/Global/IPv4", "State:/Network/Global/IPv6"] {
        if let Some(dict) = store.get(key).and_then(|p| p.downcast::<CFDictionary>()) {
            // SystemConfiguration 字典的键为 CFString，值为属性列表。
            let dict = unsafe { Dict::wrap_under_get_rule(dict.as_concrete_TypeRef()) };
            if let Some(id) = dict
                .find(CFString::new("PrimaryService"))
                .and_then(|v| v.downcast::<CFString>())
            {
                return Ok(id.to_string());
            }
        }
    }
    Err("找不到当前主网络服务，无法自动配置 PAC".into())
}

struct Authorization(AuthorizationRef);

impl Drop for Authorization {
    fn drop(&mut self) {
        unsafe {
            AuthorizationFree(self.0, 0);
        }
    }
}

fn protocol(prefs: &SCPreferences, target: &str) -> AppResult<(CFType, Dict)> {
    // Copy 返回的两个对象分别交给 CFType 释放，Get 返回的字典需增加引用计数。
    unsafe {
        let service = SCNetworkServiceCopy(
            prefs.as_concrete_TypeRef(),
            CFString::new(target).as_concrete_TypeRef(),
        );
        if service.is_null() {
            return Err("无法找到原网络服务，请检查网络设置".into());
        }
        let _service = CFType::wrap_under_create_rule(service);
        let proto =
            SCNetworkServiceCopyProtocol(service, CFString::new("Proxies").as_concrete_TypeRef());
        if proto.is_null() {
            return Err("当前网络服务不支持代理配置".into());
        }
        let handle = CFType::wrap_under_create_rule(proto);
        let dict = SCNetworkProtocolGetConfiguration(proto);
        if dict.is_null() {
            return Err("无法读取网络服务的代理配置".into());
        }
        Ok((handle, Dict::wrap_under_get_rule(dict)))
    }
}

fn preferences() -> AppResult<SCPreferences> {
    unsafe {
        let raw = SCPreferencesCreate(
            ptr::null(),
            CFString::new("CodeShelf").as_concrete_TypeRef(),
            ptr::null(),
        );
        if raw.is_null() {
            return Err("无法读取系统网络偏好设置".into());
        }
        Ok(SCPreferences::wrap_under_create_rule(raw))
    }
}

pub(super) fn read(target: &str) -> AppResult<Settings> {
    let (_, dict) = protocol(&preferences()?, target)?;
    settings(&dict)
}

pub(super) fn read_for_recovery(target: &str) -> AppResult<Option<Settings>> {
    let prefs = preferences()?;
    match protocol(&prefs, target) {
        Ok((_, dict)) => settings(&dict).map(Some),
        Err(error) => {
            // 单次查询失败不代表服务被删除。枚举所有位置（含停用服务），不能只看主服务。
            let services = unsafe {
                let raw = SCNetworkServiceCopyAll(prefs.as_concrete_TypeRef());
                if raw.is_null() {
                    return Err(error);
                }
                CFArray::<SCNetworkService>::wrap_under_create_rule(raw)
            };
            if services
                .iter()
                .any(|s| s.id().is_none_or(|id| id == target))
            {
                return Err(error);
            }
            Ok(None)
        }
    }
}

pub(super) fn replace(target: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    apply(target, current, Some(next))
}

pub(super) fn notify(target: &str, current: &Settings) -> AppResult<()> {
    apply(target, current, None)
}

fn apply(target: &str, current: &Settings, next: Option<&Settings>) -> AppResult<()> {
    // 通过系统授权面板申请写入权限。锁内重新读取，保留所有例外列表及未改动的代理项。
    unsafe {
        let mut auth = ptr::null_mut();
        if AuthorizationCreate(ptr::null(), ptr::null(), 0, &mut auth) != 0 {
            return Err("无法申请系统代理设置权限".into());
        }
        let auth = Authorization(auth);
        let raw = SCPreferencesCreateWithAuthorization(
            ptr::null(),
            CFString::new("CodeShelf").as_concrete_TypeRef(),
            ptr::null(),
            auth.0,
        );
        if raw.is_null() {
            return Err("无法打开系统网络偏好设置".into());
        }
        let prefs = SCPreferences::wrap_under_create_rule(raw);
        if SCPreferencesLock(raw, 0) == 0 {
            return Err("无法锁定网络设置，请检查系统授权或稍后重试".into());
        }
        let result = (|| {
            let (proto, dict) = protocol(&prefs, target)?;
            if settings(&dict)? != *current {
                return Err(CHANGED.into());
            }
            if let Some(next) = next {
                // 等待授权期间主服务或生效代理可能变化，撤销仍按原服务 ID 定位。
                if next.enabled == Some(true)
                    && self::target(current.url.as_deref().filter(|url| !url.is_empty()))? != target
                {
                    return Err(CHANGED.into());
                }
                let updated = updated(&dict, next);
                if SCNetworkProtocolSetConfiguration(
                    proto.as_CFTypeRef(),
                    updated.as_concrete_TypeRef(),
                ) == 0
                    || SCPreferencesCommitChanges(raw) == 0
                {
                    return Err("系统未能保存 PAC，请检查网络设置权限".into());
                }
            }
            if SCPreferencesApplyChanges(raw) == 0 {
                return Err("系统未能应用 PAC，请检查网络设置权限并重试".into());
            }
            Ok(())
        })();
        SCPreferencesUnlock(raw);
        result
    }
}
