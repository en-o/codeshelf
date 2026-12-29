//! 单实例、用户数据和系统集成都以同一个编译期判断为准。
//! Tauri 的 dev 覆盖优化构建的开发服务器，debug_assertions 覆盖调试包。
pub const IS_DEV: bool = cfg!(any(dev, debug_assertions));
pub const DEV_ID: &str = "com.codeshelf.desktop.dev";
const DEV_NAME: &str = "CodeShelf Dev";
pub const APP_NAME: &str = if IS_DEV { DEV_NAME } else { "CodeShelf" };

/// 直接运行调试二进制时没有 CLI 配置覆盖，仍须在创建窗口前设置身份。
pub fn configure_dev(config: &mut tauri::Config) {
    config.identifier = DEV_ID.into();
    config.product_name = Some(DEV_NAME.into());
    config.plugins.0.remove("updater");
    for window in &mut config.app.windows {
        window.title = format!("{DEV_NAME} - 代码书架");
        // Windows/Linux 由 Tauri 按 identifier 分配 WebView 数据目录。
        // macOS 14 起可指定持久化的独立 WKWebsiteDataStore，旧系统用临时存储。
        #[cfg(target_os = "macos")]
        if objc2::available!(macos = 14.0) {
            window.data_store_identifier = Some(*b"CodeShelf.Dev.v1");
        } else {
            window.incognito = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release_config() -> tauri::Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    #[test]
    fn debug_executable_and_installer_agree_on_identity() {
        let mut config = release_config();
        assert_eq!(config.identifier, "com.codeshelf.desktop");
        assert_eq!(config.product_name.as_deref(), Some("CodeShelf"));
        assert!(config.plugins.0.contains_key("updater"));
        let installer: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.dev.conf.json")).unwrap();
        configure_dev(&mut config);
        assert_eq!(installer["identifier"], config.identifier);
        assert_eq!(installer["productName"], config.product_name.unwrap());
        assert_eq!(installer["mainBinaryName"], "codeshelf-dev");
        assert!(!config.plugins.0.contains_key("updater"));
        let window = &config.app.windows[0];
        assert!(window.title.contains("CodeShelf Dev"));
        #[cfg(target_os = "macos")]
        assert!(window.incognito || window.data_store_identifier.is_some());
    }

    // 只在测试专属的本机套接字上运行实际单实例插件，不创建原生窗口或访问应用目录。
    #[cfg(target_os = "macos")]
    #[test]
    fn second_launch_only_notifies_its_own_instance() {
        use std::io::Write;
        use std::os::unix::net::UnixStream;
        use std::sync::mpsc;
        use std::time::Duration;
        use tauri::test::{mock_builder, mock_context, noop_assets};

        let (tx, rx) = mpsc::channel();
        let start = |dev: bool| {
            let mut context = mock_context(noop_assets());
            let mut config = release_config();
            if dev {
                configure_dev(&mut config);
            }
            config.identifier = format!("test.{}.{}", std::process::id(), config.identifier);
            let id = config.identifier.clone();
            *context.config_mut() = config;
            let tx = tx.clone();
            let app = mock_builder()
                .plugin(tauri_plugin_single_instance::init(move |app, args, _| {
                    tx.send((app.config().identifier.clone(), args)).unwrap();
                }))
                .build(context)
                .unwrap();
            (id, app)
        };
        let notify = |id: &str, path: &str| {
            let socket = format!("/tmp/{}_si.sock", id.replace('.', "_"));
            let mut stream = UnixStream::connect(socket).unwrap();
            write!(stream, "/tmp\0\0codeshelf\0--add-project\0{path}").unwrap();
            drop(stream);
            let (recipient, args) = rx.recv_timeout(Duration::from_secs(3)).unwrap();
            assert_eq!(recipient, id);
            assert_eq!(args, ["codeshelf", "--add-project", path]);
        };
        let (release_id, release) = start(false);
        let (dev_id, dev) = start(true);
        assert_ne!(release_id, dev_id);
        notify(&dev_id, "/tmp/dev-project");
        tauri_plugin_single_instance::destroy(&dev);
        drop(dev);
        notify(&release_id, "/tmp/release-project");
        tauri_plugin_single_instance::destroy(&release);
    }
}
