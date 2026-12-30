// 仅在内存字典上读写 PAC 字段，无需连接当前系统配置。
use super::{AppResult, Settings};
use system_configuration::core_foundation::{
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFMutableDictionary},
    number::CFNumber,
    string::CFString,
};

pub(super) type Dict = CFDictionary<CFString, CFType>;
const ENABLE: &str = "ProxyAutoConfigEnable";
const URL: &str = "ProxyAutoConfigURLString";

fn flag(dict: &Dict, name: &str) -> AppResult<Option<bool>> {
    dict.find(CFString::new(name))
        .map(|v| {
            v.downcast::<CFNumber>()
                .and_then(|n| n.to_i32())
                .map(|n| n != 0)
                .ok_or_else(|| "无法识别系统代理开关".into())
        })
        .transpose()
}

pub(super) fn settings(dict: &Dict) -> AppResult<Settings> {
    let mut other = dict
        .find(CFString::new("ProxyAutoConfigJavaScript"))
        .is_some();
    for name in [
        "HTTPEnable",
        "HTTPSEnable",
        "SOCKSEnable",
        "FTPEnable",
        "RTSPEnable",
        "GopherEnable",
        "ProxyAutoDiscoveryEnable",
    ] {
        other |= flag(dict, name)?.unwrap_or(false);
    }
    let url = dict
        .find(CFString::new(URL))
        .map(|v| {
            v.downcast::<CFString>()
                .map(|s| s.to_string())
                .ok_or("无法识别系统 PAC 地址")
        })
        .transpose()?;
    Ok(Settings {
        enabled: flag(dict, ENABLE)?,
        url,
        other,
    })
}

pub(super) fn updated(dict: &Dict, next: &Settings) -> Dict {
    let mut updated = CFMutableDictionary::from(dict);
    if let Some(enabled) = next.enabled {
        updated.set(
            CFString::new(ENABLE),
            CFNumber::from(i32::from(enabled)).as_CFType(),
        );
    } else {
        updated.remove(CFString::new(ENABLE));
    }
    if let Some(url) = &next.url {
        updated.set(CFString::new(URL), CFString::new(url).as_CFType());
    } else {
        updated.remove(CFString::new(URL));
    }
    updated.to_immutable()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_proxy_modes_and_preserves_unrelated_keys_exactly() {
        for key in [
            "HTTPEnable",
            "HTTPSEnable",
            "SOCKSEnable",
            "ProxyAutoDiscoveryEnable",
        ] {
            let dict =
                Dict::from_CFType_pairs(&[(CFString::new(key), CFNumber::from(1).as_CFType())]);
            assert!(settings(&dict).unwrap().other);
        }
        let original = Dict::from_CFType_pairs(&[
            (
                CFString::new("HTTPProxy"),
                CFString::new("kept.test").as_CFType(),
            ),
            (CFString::new("HTTPEnable"), CFNumber::from(0).as_CFType()),
            (
                CFString::new("ExcludeSimpleHostnames"),
                CFNumber::from(1).as_CFType(),
            ),
        ]);
        assert_eq!(settings(&original).unwrap(), Settings::default());
        let next = Settings {
            url: Some("fixture.pac".into()),
            enabled: Some(true),
            other: false,
        };
        let active = updated(&original, &next);
        assert_eq!(settings(&active).unwrap(), next);
        let restored = updated(&active, &Settings::default());
        assert!(restored.as_CFType() == original.as_CFType());
    }
}
