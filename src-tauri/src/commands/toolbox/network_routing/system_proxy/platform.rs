// 测试二进制不链接实际系统代理实现。
use super::*;
use std::sync::{LazyLock, Mutex};

use std::sync::atomic::{AtomicBool, Ordering};
static FAIL_WRITE: AtomicBool = AtomicBool::new(false);
static FAIL_NOTIFY: AtomicBool = AtomicBool::new(false);
static FAIL_READ: AtomicBool = AtomicBool::new(false);
static REMOVED: AtomicBool = AtomicBool::new(false);
static NOTIFICATIONS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

static PROXY: LazyLock<Mutex<Settings>> = LazyLock::new(Default::default);

pub(super) fn target(_: Option<&str>) -> AppResult<String> {
    Ok("fixture".into())
}

pub(super) fn read(_: &str) -> AppResult<Settings> {
    if FAIL_READ.load(Ordering::Relaxed) {
        return Err("模拟读取网络服务失败".into());
    }
    Ok(PROXY.lock().unwrap().clone())
}

pub(super) fn read_for_recovery(target: &str) -> AppResult<Option<Settings>> {
    if REMOVED.load(Ordering::Relaxed) {
        return Ok(None);
    }
    read(target).map(Some)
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
    drop(proxy);
    notify("", next)
}

pub(super) fn notify(target: &str, current: &Settings) -> AppResult<()> {
    if read(target)? != *current {
        return Err(CHANGED.into());
    }
    NOTIFICATIONS.fetch_add(1, Ordering::Relaxed);
    if FAIL_NOTIFY.swap(false, Ordering::Relaxed) {
        return Err("模拟写入后系统刷新失败".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::toolbox::{network_routing, tunnel_store};
    use crate::storage::{self, migrations};
    use std::fs;
    const ONE: &str = "http://127.0.0.1:2222/0123456789abcdef0123456789abcdef/codeshelf.pac?v=0";
    const TWO: &str = "http://127.0.0.1:2222/0123456789abcdef0123456789abcdef/codeshelf.pac?v=1";

    fn set(proxy: Settings) {
        *PROXY.lock().unwrap() = proxy;
    }

    #[tokio::test]
    async fn only_confirmed_service_removal_can_retire_an_unreadable_target() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        apply(None, ONE.into()).unwrap();
        FAIL_READ.store(true, Ordering::Relaxed);
        assert!(recover().is_err());
        assert!(pending().unwrap());
        assert!(network_routing::routing_stop().await.is_err());
        assert!(network_routing::routing_confirm_proxy_restored()
            .await
            .is_err());
        let new_network = Settings {
            enabled: Some(true),
            url: Some("vpn.pac".into()),
            other: true,
        };
        set(new_network.clone());
        REMOVED.store(true, Ordering::Relaxed);
        network_routing::routing_stop().await.unwrap();
        REMOVED.store(false, Ordering::Relaxed);
        FAIL_READ.store(false, Ordering::Relaxed);
        assert!(!pending().unwrap());
        assert_eq!(read("").unwrap(), new_network);
        set(Settings::default());
    }

    #[tokio::test]
    async fn failed_restore_notification_is_retried_without_writing_again() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for external in [false, true] {
            apply(None, ONE.into()).unwrap();
            FAIL_NOTIFY.store(true, Ordering::Relaxed);
            let error = recover().unwrap_err();
            assert!(error.to_string().contains("系统刷新失败"), "{error}");
            assert_eq!(read("").unwrap(), Settings::default());
            assert!(pending().unwrap());
            if external {
                set(Settings {
                    enabled: Some(true),
                    url: Some("vpn.pac".into()),
                    other: true,
                });
            } else {
                FAIL_NOTIFY.store(true, Ordering::Relaxed);
                let error = recover().unwrap_err();
                assert!(error.to_string().contains("系统刷新失败"), "{error}");
                assert!(pending().unwrap());
            }
            let before = read("").unwrap();
            let notifications = NOTIFICATIONS.load(Ordering::Relaxed);
            FAIL_WRITE.store(true, Ordering::Relaxed);
            recover().unwrap();
            assert!(FAIL_WRITE.swap(false, Ordering::Relaxed));
            assert_eq!(
                NOTIFICATIONS.load(Ordering::Relaxed) - notifications,
                usize::from(!external)
            );
            assert_eq!(read("").unwrap(), before);
            assert!(!pending().unwrap());
            set(Settings::default());
        }
    }

    #[tokio::test]
    async fn one_corrupt_record_recovers_but_two_require_manual_confirmation() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        let main = path().unwrap();
        let backup = main.with_extension("backup.json");
        for file in [&main, &backup] {
            apply(None, ONE.into()).unwrap();
            apply(Some(ONE.into()), TWO.into()).unwrap();
            storage::write_atomic(file, b"{").unwrap();
            assert_eq!(recovery_status().unwrap(), (true, false));
            assert!(network_routing::routing_confirm_proxy_restored()
                .await
                .is_err());
            recover().unwrap();
            assert_eq!(read("").unwrap(), Settings::default());
            assert!(!pending().unwrap());
        }
        apply(None, ONE.into()).unwrap();
        storage::write_atomic(&main, b"bad").unwrap();
        storage::write_atomic(&backup, b"{}").unwrap();
        let before = read("").unwrap();
        for _ in 0..2 {
            assert!(network_routing::routing_stop().await.is_err());
            let status = network_routing::routing_status().await.unwrap();
            assert!(status.restore_pending && status.restore_damaged);
            assert_eq!(read("").unwrap(), before);
        }
        let external = Settings {
            url: Some("vpn.pac".into()),
            enabled: Some(true),
            other: true,
        };
        set(external.clone());
        network_routing::routing_confirm_proxy_restored()
            .await
            .unwrap();
        assert!(!pending().unwrap());
        assert_eq!(read("").unwrap(), external);
        assert!(fs::read_dir(main.parent().unwrap())
            .unwrap()
            .flatten()
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with(".routing-pac.corrupt-")
                    && fs::read(e.path()).unwrap() == b"bad"
            }));
        set(Settings::default());
    }

    #[tokio::test]
    async fn restoring_a_database_preserves_the_live_proxy_journal_and_lock() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        let data = &config().unwrap().data_dir;
        let root = data.parent().unwrap();
        let ts = "20261230T100000Z";
        let backup = root.join(format!("backup_{ts}"));
        fs::create_dir_all(&backup).unwrap();
        storage::write_atomic(backup.join("restored.json"), "{}").unwrap();
        storage::write_atomic(backup.join(".routing-pac.json"), "old").unwrap();
        storage::write_atomic(backup.join(".routing-pac.lock"), "old").unwrap();
        let lease = prepare(None, ONE.into()).unwrap().0;
        storage::save_json_atomic(&data.join(".routing-pac.json"), &lease, "原恢复记录").unwrap();
        set(Settings {
            enabled: Some(true),
            url: Some(ONE.into()),
            other: false,
        });
        migrations::schedule_restore(data, ts).unwrap();
        assert!(migrations::apply_pending_restore(data).is_err());
        FAIL_WRITE.store(true, Ordering::Relaxed);
        network_routing::recover_proxy_on_startup();
        assert!(pending().unwrap() && path().unwrap().exists());
        let lock = guard::lock().unwrap();
        migrations::apply_pending_restore(data).unwrap();
        assert!(data.join("restored.json").exists());
        assert!(
            !data.join(".routing-pac.json").exists() && !data.join(".routing-pac.lock").exists()
        );
        assert!(recover().is_err());
        assert!(pending().unwrap());
        drop(lock);
        recover().unwrap();
        assert_eq!(read("").unwrap(), Settings::default());
        assert!(!pending().unwrap());
    }

    #[tokio::test]
    async fn live_pac_status_tracks_vpn_changes_without_overwriting_them() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        let rules = tokio::sync::watch::channel(Vec::new()).1;
        let mut server = network_routing::pac::Server::start(rules, 10808, true)
            .await
            .unwrap();
        let own = read("").unwrap();
        assert!(server.warning().await.is_none());
        let mut lease = load().unwrap();
        lease.target = "other-service".into();
        journal::save(&lease).unwrap();
        assert!(server.warning().await.unwrap().contains("网络服务"));
        lease.target = "fixture".into();
        journal::save(&lease).unwrap();
        let external = Settings {
            enabled: Some(true),
            url: Some("vpn.pac".into()),
            other: true,
        };
        set(external.clone());
        assert!(server.warning().await.unwrap().contains("VPN"));
        assert_eq!(read("").unwrap(), external);
        set(own);
        FAIL_READ.store(true, Ordering::Relaxed);
        assert!(server.warning().await.unwrap().contains("模拟读取"));
        FAIL_READ.store(false, Ordering::Relaxed);
        assert!(server.warning().await.is_none());
        set(external.clone());
        server.close().await.unwrap();
        assert_eq!(read("").unwrap(), external);
        set(Settings::default());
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
