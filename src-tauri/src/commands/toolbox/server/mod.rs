// 静态服务模块 - 本地 Web 服务器，支持 CORS、gzip、API 代理
//
// 子模块：
// - crud:    CRUD 命令（create/stop/remove/get/get_servers/update）
// - runtime: start_server 与底层 axum 运行/代理处理
// - directory_listing: 没有首页文件时的目录索引
// - auth:    按路径加密码的访问控制（登录页 + Cookie 会话）
// - nginx:   生成等价 nginx 配置

use super::ServerConfig;
use crate::error::AppResult;
use crate::storage;
use once_cell::sync::Lazy;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;

mod auth;
mod crud;
mod directory_listing;
mod nginx;
mod runtime;

pub use crud::*;
pub use nginx::*;

/// 服务配置存储 - 延迟初始化，首次访问时从文件加载
pub(super) static SERVERS: Lazy<Arc<Mutex<HashMap<String, ServerConfig>>>> =
    Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 是否已从文件加载
pub(super) static SERVERS_LOADED: Lazy<Arc<Mutex<bool>>> =
    Lazy::new(|| Arc::new(Mutex::new(false)));

/// 服务控制器
pub(super) static SERVER_CONTROLLERS: Lazy<Arc<Mutex<HashMap<String, Arc<ServerController>>>>> =
    Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 确保服务配置已从文件加载
pub(super) async fn ensure_servers_loaded() {
    let mut loaded = SERVERS_LOADED.lock().await;
    if !*loaded {
        match load_servers_from_file() {
            Ok(servers) => {
                let mut servers_map = SERVERS.lock().await;
                *servers_map = servers;
                *loaded = true; // 只有成功加载才设置为 true
            }
            Err(e) => {
                log::warn!("加载服务配置失败，将在下次重试: {}", e);
                // 不设置 loaded = true，允许下次重试
            }
        }
    }
}

/// 从文件加载服务配置
fn load_servers_from_file() -> AppResult<HashMap<String, ServerConfig>> {
    let config = storage::get_storage_config()?;
    let path = config.server_configs_file();

    log::info!("加载服务配置: {:?}", path);

    let servers_arr: Vec<ServerConfig> = storage::load_json_or_default(&path, "服务配置")?;

    let mut servers = HashMap::new();
    for mut server in servers_arr {
        // 重启后默认停止
        server.status = "stopped".to_string();
        log::info!("加载服务: {} (端口 {})", server.name, server.port);
        servers.insert(server.id.clone(), server);
    }

    log::info!("共加载 {} 个服务配置", servers.len());
    Ok(servers)
}

/// 保存服务配置到文件（锁内仅做快照序列化，写盘放锁外执行）
pub(super) async fn save_servers_to_file() -> AppResult<()> {
    let config = storage::get_storage_config()?;
    config.ensure_dirs()?;

    let (content, count) = {
        let servers = SERVERS.lock().await;
        let servers_data: Vec<&ServerConfig> = servers.values().collect();
        let content = serde_json::to_string(&servers_data)
            .map_err(|e| crate::error::AppError::from(format!("序列化服务配置失败: {}", e)))?;
        (content, servers.len())
    };

    let path = config.server_configs_file();
    log::info!("保存服务配置到: {:?}", path);

    tokio::task::spawn_blocking(move || crate::storage::write_atomic(&path, content))
        .await
        .map_err(|e| crate::error::AppError::from(format!("写入服务配置线程失败: {}", e)))?
        .map_err(|e| crate::error::AppError::from(format!("写入服务配置失败: {}", e)))?;

    log::info!("服务配置保存成功，共 {} 个服务", count);
    Ok(())
}

/// 服务控制器（基于 Notify 事件唤醒，替代 20ms 忙轮询）
pub(super) struct ServerController {
    stop: AtomicBool,
    stop_notify: tokio::sync::Notify,
}

impl ServerController {
    pub(super) fn new() -> Self {
        Self {
            stop: AtomicBool::new(false),
            stop_notify: tokio::sync::Notify::new(),
        }
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    pub(super) fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.stop_notify.notify_waiters();
    }

    pub(super) async fn wait_stopped(&self) {
        while !self.is_stopped() {
            let notified = self.stop_notify.notified();
            if self.is_stopped() {
                break;
            }
            notified.await;
        }
    }
}
