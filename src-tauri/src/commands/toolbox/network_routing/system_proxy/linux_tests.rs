// 单测只编译内存后端。每个测试线程独立模拟 GNOME 模式和 PAC 地址。
use super::{read, replace, AppResult, Settings, CHANGED, MODE, URL};
use std::{cell::RefCell, ffi::CStr};

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Proxy {
    mode: String,
    url: String,
}

#[derive(Default)]
struct State {
    live: Proxy,
    external: Option<Proxy>,
    applied: Vec<Proxy>,
    reject_url: bool,
}

thread_local! {
    static SYSTEM: RefCell<State> = RefCell::default();
}

impl Proxy {
    fn new(mode: &str, url: &str) -> Self {
        Self {
            mode: mode.into(),
            url: url.into(),
        }
    }

    pub(super) fn open() -> AppResult<Self> {
        Ok(SYSTEM.with_borrow(|s| s.live.clone()))
    }

    pub(super) fn get(&self, key: &CStr) -> AppResult<String> {
        Ok(if key == MODE {
            self.mode.clone()
        } else {
            self.url.clone()
        })
    }

    pub(super) fn set(&mut self, key: &CStr, value: &str) -> AppResult<()> {
        if key == MODE {
            self.mode = value.into();
        } else {
            assert_eq!(key, URL);
            SYSTEM.with_borrow_mut(|s| {
                if let Some(external) = s.external.take() {
                    s.live = external;
                }
            });
            if SYSTEM.with_borrow(|s| s.reject_url) {
                return Err("模拟写入失败".into());
            }
            self.url = value.into();
        }
        Ok(())
    }

    pub(super) fn apply(self) {
        SYSTEM.with_borrow_mut(|s| {
            s.applied.push(self.clone());
            s.live = self;
        });
    }
}

fn setup(mode: &str, url: &str) -> Settings {
    SYSTEM.set(State {
        live: Proxy::new(mode, url),
        ..State::default()
    });
    read("GNOME").unwrap()
}

#[test]
fn mode_and_url_are_applied_together() {
    let on = setup("auto", "ours");
    let off = setup("none", "");
    replace("GNOME", &off, &on).unwrap();
    replace("GNOME", &on, &off).unwrap();
    SYSTEM.with_borrow(|s| {
        assert_eq!(
            s.applied,
            [Proxy::new("auto", "ours"), Proxy::new("none", "")]
        );
    });
}

#[test]
fn vpn_changes_while_staging_cancel_the_entire_batch() {
    let on = setup("auto", "ours");
    let off = setup("none", "");
    let refresh = setup("auto", "ours-v2");
    for (mode, url, to, external) in [
        ("none", "", &on, Proxy::new("manual", "")),
        ("auto", "ours", &off, Proxy::new("auto", "vpn")),
        ("auto", "ours", &off, Proxy::new("manual", "ours")),
        ("auto", "ours", &refresh, Proxy::new("auto", "vpn")),
    ] {
        let from = setup(mode, url);
        SYSTEM.with_borrow_mut(|s| s.external = Some(external.clone()));
        assert_eq!(
            replace("GNOME", &from, to).unwrap_err().to_string(),
            CHANGED
        );
        SYSTEM.with_borrow(|s| {
            assert_eq!(s.live, external);
            assert!(s.applied.is_empty());
        });
    }
}

#[test]
fn failed_url_write_never_changes_the_mode() {
    let off = setup("none", "");
    let on = setup("auto", "ours");
    SYSTEM.with_borrow_mut(|s| s.reject_url = true);
    assert!(replace("GNOME", &on, &off).is_err());
    assert_eq!(read("GNOME").unwrap(), on);
}

#[test]
fn removing_our_url_preserves_manual_mode() {
    let empty = setup("manual", "");
    let current = setup("manual", "ours");
    replace("GNOME", &current, &empty).unwrap();
    SYSTEM.with_borrow(|s| assert_eq!(s.live, Proxy::new("manual", "")));
}
