// SSH 隧道模块 - 等价 `ssh -N -L localPort:remoteHost:remotePort user@sshHost`
// 底层使用 russh 纯 Rust 客户端实现，支持私钥/密码/读取 ~/.ssh/config 三种认证方式
//
// 子模块：
// - auth:      解析 ssh_config 与 connect_and_authenticate
// - runtime:   监听本地端口并转发到 SSH
// - commands:  Tauri 命令（CRUD + start/stop + get + stats + list_hosts）
// - port_test: 端口连通性测试命令与跨平台实现

use super::SshTunnel;
use crate::error::AppResult;
use crate::storage;
use once_cell::sync::Lazy;
use russh::client;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{Mutex, Notify};
use tokio_util::sync::CancellationToken;

mod auth;
mod commands;
mod port_test;
mod runtime;
mod tls;

pub use commands::*;
pub use port_test::*;

/// 隧道存储
pub(super) static SSH_TUNNELS: Lazy<Arc<Mutex<HashMap<String, SshTunnel>>>> =
    Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 是否已加载
pub(super) static TUNNELS_LOADED: Lazy<Arc<Mutex<bool>>> =
    Lazy::new(|| Arc::new(Mutex::new(false)));

/// 控制器（用于停止）
pub(super) static SSH_CONTROLLERS: Lazy<Arc<Mutex<HashMap<String, Arc<SshTunnelController>>>>> =
    Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 隧道控制器
pub(super) struct SshTunnelController {
    stop: CancellationToken,
    pending_probe: Mutex<Option<port_test::PendingProbe>>,
    listener_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    connections: AtomicU32,
    bytes_in: AtomicU64,
    bytes_out: AtomicU64,
    /// 累计自动重连成功次数
    reconnects: AtomicU32,
    /// 反应式重连触发：连接打通失败 / 手动停止时唤醒监督任务
    reconnect_notify: Notify,
}

impl SshTunnelController {
    pub(super) fn new() -> Self {
        Self {
            stop: CancellationToken::new(),
            pending_probe: Mutex::new(None),
            listener_task: Mutex::new(None),
            connections: AtomicU32::new(0),
            bytes_in: AtomicU64::new(0),
            bytes_out: AtomicU64::new(0),
            reconnects: AtomicU32::new(0),
            reconnect_notify: Notify::new(),
        }
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.stop.is_cancelled()
    }

    pub(super) fn stop(&self) {
        self.stop.cancel();
    }

    /// 请求监督任务立即重连（或在停止时立即醒来退出）
    pub(super) fn request_reconnect(&self) {
        self.reconnect_notify.notify_one();
    }

    /// 监督任务等待下一次重连触发
    pub(super) async fn wait_reconnect_signal(&self) {
        self.reconnect_notify.notified().await;
    }

    pub(super) fn inc_reconnects(&self) {
        self.reconnects.fetch_add(1, Ordering::SeqCst);
    }

    pub(super) fn get_reconnects(&self) -> u32 {
        self.reconnects.load(Ordering::SeqCst)
    }

    pub(super) fn inc_connections(&self) {
        self.connections.fetch_add(1, Ordering::SeqCst);
    }

    pub(super) fn dec_connections(&self) {
        self.connections.fetch_sub(1, Ordering::SeqCst);
    }

    pub(super) fn add_bytes_in(&self, n: u64) {
        self.bytes_in.fetch_add(n, Ordering::SeqCst);
    }

    pub(super) fn add_bytes_out(&self, n: u64) {
        self.bytes_out.fetch_add(n, Ordering::SeqCst);
    }

    pub(super) fn get_stats(&self) -> (u32, u64, u64) {
        (
            self.connections.load(Ordering::SeqCst),
            self.bytes_in.load(Ordering::SeqCst),
            self.bytes_out.load(Ordering::SeqCst),
        )
    }
}

/// russh 客户端 handler。主机密钥按 `~/.ssh/known_hosts` 校验，
/// 策略与反向隧道共用（见 `super::ssh_hostkey`）。
pub(super) struct SshClient {
    pub(super) host: String,
    pub(super) port: u16,
}

impl client::Handler for SshClient {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::ssh_key::PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(super::ssh_hostkey::accept_server_key(
            &self.host,
            self.port,
            server_public_key,
        ))
    }
}

/// 监听器与重连监督器共享的"当前 SSH 句柄"槽。
/// 重连时整体替换 `Some(...)`；内层 Mutex 仅用于瞬时读取/替换 Arc，绝不跨越 await 持有，
/// 因此并发连接打开 direct-tcpip（`&self`）不会被串行化。
pub(super) type SharedHandle<H = SshClient> = Arc<Mutex<Option<Arc<client::Handle<H>>>>>;

// ============== 持久化 ==============

pub(super) async fn ensure_tunnels_loaded() {
    let mut loaded = TUNNELS_LOADED.lock().await;
    if !*loaded {
        match load_tunnels_from_file() {
            Ok(map) => {
                let mut tunnels = SSH_TUNNELS.lock().await;
                *tunnels = map;
                *loaded = true;
            }
            Err(e) => {
                log::warn!("加载 SSH 隧道失败，将在下次重试: {}", e);
            }
        }
    }
}

fn load_tunnels_from_file() -> AppResult<HashMap<String, SshTunnel>> {
    let config = storage::get_storage_config()?;
    let path = config.ssh_tunnels_file();

    log::info!("加载 SSH 隧道: {:?}", path);

    let arr: Vec<SshTunnel> = storage::load_json_or_default(&path, "SSH 隧道")?;

    let mut map = HashMap::new();
    for mut t in arr {
        t.status = "stopped".to_string();
        t.connections = 0;
        t.bytes_in = 0;
        t.bytes_out = 0;
        t.last_error = None;
        t.reconnects = 0;
        log::info!(
            "加载 SSH 隧道: {} (:{}→{}@{}:{}→{}:{})",
            t.name,
            t.local_port,
            t.ssh_user,
            t.ssh_host,
            t.ssh_port,
            t.remote_host,
            t.remote_port
        );
        map.insert(t.id.clone(), t);
    }

    log::info!("共加载 {} 个 SSH 隧道", map.len());
    Ok(map)
}

pub(super) async fn save_tunnels_to_file() -> AppResult<()> {
    let config = storage::get_storage_config()?;
    config.ensure_dirs()?;

    let (content, count) = {
        let tunnels = SSH_TUNNELS.lock().await;
        let data: Vec<&SshTunnel> = tunnels.values().collect();
        let content = serde_json::to_string(&data)
            .map_err(|e| crate::error::AppError::from(format!("序列化 SSH 隧道失败: {}", e)))?;
        (content, tunnels.len())
    };

    let path = config.ssh_tunnels_file();
    tokio::task::spawn_blocking(move || crate::storage::write_atomic(&path, content))
        .await
        .map_err(|e| crate::error::AppError::from(format!("写入 SSH 隧道线程失败: {}", e)))?
        .map_err(|e| crate::error::AppError::from(format!("写入 SSH 隧道失败: {}", e)))?;

    log::info!("SSH 隧道保存成功，共 {} 个", count);
    Ok(())
}
