// 测试二进制不链接实际系统代理实现。
use super::*;
use std::sync::{LazyLock, Mutex};

use std::sync::atomic::{AtomicBool, Ordering};
static FAIL_WRITE: AtomicBool = AtomicBool::new(false);
static FAIL_NOTIFY: AtomicBool = AtomicBool::new(false);

static PROXY: LazyLock<Mutex<Settings>> = LazyLock::new(Default::default);

pub(super) fn target(_: Option<&str>) -> AppResult<String> {
    Ok("fixture".into())
}

pub(super) fn read(_: &str) -> AppResult<Settings> {
    Ok(PROXY.lock().unwrap().clone())
}

pub(super) fn replace(_: &str, current: &Settings, next: &Settings) -> AppResult<()> {
    let mut proxy = PROXY.lock().unwrap();
    if *proxy != *current {
        return Err(CHANGED.into());
    }
    if FAIL_WRITE.swap(false, Ordering::Relaxed) {
        return Err("模拟系统权限错误".into());
    }
    *proxy = next.clone();
    if FAIL_NOTIFY.swap(false, Ordering::Relaxed) {
        return Err("模拟写入后系统刷新失败".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::toolbox::{network_routing, tunnel_store};
    const ONE: &str = "http://127.0.0.1:2222/0123456789abcdef0123456789abcdef/codeshelf.pac?v=0";
    const TWO: &str = "http://127.0.0.1:2222/0123456789abcdef0123456789abcdef/codeshelf.pac?v=1";

    fn set(proxy: Settings) {
        *PROXY.lock().unwrap() = proxy;
    }

    #[tokio::test]
    async fn partial_install_is_rolled_back_only_if_our_url_was_written() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for failure in [&FAIL_WRITE, &FAIL_NOTIFY] {
            failure.store(true, Ordering::Relaxed);
            assert!(apply(None, ONE.into()).is_err());
            assert_eq!(read("").unwrap(), Settings::default());
            assert!(!pending().unwrap());
        }
    }

    #[tokio::test]
    async fn existing_proxy_discovery_and_saved_urls_are_untouched() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for existing in [
            Settings {
                other: true,
                ..Default::default()
            },
            Settings {
                enabled: Some(true),
                ..Default::default()
            },
            Settings {
                enabled: Some(false),
                url: Some("fixture.pac".into()),
                other: false,
            },
            Settings {
                enabled: Some(true),
                url: Some(ONE.into()),
                other: false,
            },
        ] {
            set(existing.clone());
            assert_eq!(apply(None, TWO.into()).unwrap_err().to_string(), CONFLICT);
            assert!(!pending().unwrap());
            assert_eq!(read("").unwrap(), existing);
        }
        set(Settings::default());
    }

    #[tokio::test]
    async fn reload_and_recovery_respect_external_replacement_and_simultaneous_manual_proxy() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        apply(None, ONE.into()).unwrap();
        let external = Settings {
            enabled: Some(true),
            url: Some("custom.pac".into()),
            other: true,
        };
        set(external.clone());
        assert!(apply(Some(ONE.into()), TWO.into()).is_err());
        recover().unwrap();
        assert_eq!(read("").unwrap(), external);
        assert!(!pending().unwrap());
        set(Settings::default());
        apply(None, ONE.into()).unwrap();
        apply(Some(ONE.into()), TWO.into()).unwrap();
        let mut updated = read("").unwrap();
        updated.other = true;
        set(updated);
        recover().unwrap();
        assert_eq!(
            read("").unwrap(),
            Settings {
                other: true,
                ..Default::default()
            }
        );
        set(Settings::default());
    }

    #[tokio::test]
    async fn crash_recovery_retries_failed_writes_and_preserves_empty_and_absent_keys() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for original in [
            Settings::default(),
            Settings {
                enabled: Some(false),
                url: Some(String::new()),
                other: false,
            },
        ] {
            set(original.clone());
            apply(None, ONE.into()).unwrap();
            let active = read("").unwrap();
            apply(Some(ONE.into()), TWO.into()).unwrap();
            // 模拟版本更新时，恢复记录已提交但系统仍是上一版。
            set(active);
            FAIL_WRITE.store(true, Ordering::Relaxed);
            network_routing::recover_proxy_on_startup();
            assert!(pending().unwrap());
            assert_eq!(read("").unwrap().url.as_deref(), Some(ONE));
            network_routing::routing_restore_proxy().await.unwrap();
            assert_eq!(read("").unwrap(), original);
            assert!(!pending().unwrap());
            apply(None, ONE.into()).unwrap();
            network_routing::recover_proxy_on_startup();
            assert_eq!(read("").unwrap(), original);
            assert!(!pending().unwrap());
        }
        set(Settings::default());
    }
}
