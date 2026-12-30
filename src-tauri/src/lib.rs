// clippy::type_complexity —— 全局豁免，理由：
// 命中的 8 处全部是 `Lazy<Arc<Mutex<HashMap<String, Arc<T>>>>>` 这类全局状态句柄，
// 以及 sqlx `query_as` 的元组行类型。给它们起 type 别名只是把同样的复杂度挪到别处，
// 反而多一层间接、读代码时还要跳转。这条豁免是**有意**的，不是懒得清。
#![allow(clippy::type_complexity)]

mod app_setup;
mod commands;
pub mod error;
mod handlers;
pub mod http_body;
pub mod http_client;
mod keyboard_hook;
pub mod mcp_gateway;
pub mod path_guard;
pub mod process_guard;
mod profile;
mod storage;

use tauri::RunEvent;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 守护子进程必须先于窗口、单实例插件、数据库和更新器启动。
    if commands::toolbox::network_routing::run_proxy_guard() {
        return;
    }
    let mut context = tauri::generate_context!();
    if !profile::IS_DEV && context.config().identifier == profile::DEV_ID {
        eprintln!("开发版配置与正式构建不匹配，已停止启动。请使用 npm run tauri build -- --debug");
        std::process::exit(1);
    }
    if profile::IS_DEV {
        // 单实例插件和 WebView 都在 setup 之前使用应用标识。
        profile::configure_dev(context.config_mut());
        context.package_info_mut().name = profile::APP_NAME.into();
        if let Err(error) = storage::init_storage() {
            eprintln!("CodeShelf Dev 无法初始化独立数据目录，已停止启动：{error}");
            std::process::exit(1);
        }
    }
    let specta_builder = handlers::make_builder();

    let builder = tauri::Builder::default()
        // 单实例插件：防止重复打开应用。
        // 开发模式和正式版使用不同的标识符，可以并行运行。
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            app_setup::focus_main_window(app);
            // 右键菜单在应用已运行时触发：参数交给已有实例，不起第二个进程
            app_setup::handle_add_project_args(app, &args);
        }))
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init());
    let builder = if profile::IS_DEV {
        builder
    } else {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    };
    builder
        .plugin(tauri_plugin_process::init())
        .invoke_handler(specta_builder.invoke_handler())
        .setup(move |app| {
            specta_builder.mount_events(app);
            app_setup::run_setup(app)
        })
        // 拦截窗口关闭：隐藏到托盘而非退出。
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS：Finder 右键「打开方式 → CodeShelf」和拖到 Dock 图标都走这里。
            // 声明见 src-tauri/Info.release.plist 的 CFBundleDocumentTypes。
            // 只在打包后的 .app 里生效，`tauri dev` 下不会触发。
            #[cfg(target_os = "macos")]
            if let RunEvent::Opened { urls } = &event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter(|u| u.scheme() == "file")
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                app_setup::add_projects_by_paths(app, paths);
            }

            // macOS：应用已在后台运行（窗口隐藏到托盘）时，用户再次点击 Dock 图标、
            // 或从 Spotlight / 启动台 / 应用程序文件夹重新打开它，系统发的是 Reopen 事件，
            // 不会新起进程。不处理的话窗口永远不出来 —— 菜单栏图标被刘海或其他图标挤掉
            // 的机器上，应用就变成「在运行但打不开」。
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = &event {
                app_setup::focus_main_window(app);
            }

            if let RunEvent::Exit = event {
                if let Err(e) = tauri::async_runtime::block_on(
                    commands::toolbox::network_routing::routing_stop(),
                ) {
                    log::error!("退出时停止网络分流失败：{e}");
                }
                keyboard_hook::stop_hook_from_manager(app);
                // 杀掉仍在跑的 resume-agent node 子进程，防止孤儿进程继续调用 LLM
                commands::resume_node_agent::kill_all_runs_on_exit();
            }
        });
}
