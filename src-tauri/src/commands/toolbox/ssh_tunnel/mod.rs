// SSH 隧道模块 - 等价 `ssh -N -L localPort:remoteHost:remotePort user@sshHost`
// 底层使用 russh 纯 Rust 客户端实现，支持私钥/密码/读取 ~/.ssh/config 三种认证方式
//
// 子模块：
// - auth:      解析 ssh_config 与 connect_and_authenticate
// - runtime:   监听本地端口并转发到 SSH
// - commands:  Tauri 命令（CRUD + start/stop + get + stats + list_hosts）
// - port_test: 端口连通性测试命令与跨平台实现

use super::tunnel_store;
use super::SshTunnel;
use crate::error::AppResult;
use crate::storage;
use once_cell::sync::Lazy;
use russh::client;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;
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
    task: Mutex<Option<tokio::task::JoinHandle<AppResult<()>>>>,
    /// 实际使用的 SSH 端点只保留在本次会话内。
    endpoint: std::sync::Mutex<Option<(String, u16, String)>>,
    connections: AtomicU32,
    bytes_in: AtomicU64,
    bytes_out: AtomicU64,
    /// 累计自动重连成功次数
    reconnects: AtomicU32,
}

impl SshTunnelController {
    pub(super) fn new() -> Self {
        Self {
            stop: CancellationToken::new(),
            pending_probe: Mutex::new(None),
            task: Mutex::new(None),
            endpoint: Default::default(),
            connections: AtomicU32::new(0),
            bytes_in: AtomicU64::new(0),
            bytes_out: AtomicU64::new(0),
            reconnects: AtomicU32::new(0),
        }
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.stop.is_cancelled()
    }

    pub(super) fn stop(&self) {
        self.stop.cancel();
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
    type Error = crate::error::AppError;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::ssh_key::PublicKey,
    ) -> Result<bool, Self::Error> {
        super::ssh_hostkey::accept_server_key(&self.host, self.port, server_public_key)
    }
}

// ============== 持久化 ==============

pub(super) async fn ensure_tunnels_loaded() -> AppResult<()> {
    let mut loaded = TUNNELS_LOADED.lock().await;
    if !*loaded {
        let path = tunnel_store::config()?.ssh_tunnels_file();
        let rows: Vec<SshTunnel> = storage::load_json_checked(&path, "SSH 隧道")?;
        let mut map = HashMap::new();
        for mut t in rows {
            t.status = "stopped".into();
            t.connections = 0;
            t.bytes_in = 0;
            t.bytes_out = 0;
            t.last_error = None;
            t.reconnects = 0;
            if map.insert(t.id.clone(), t).is_some() {
                return Err("读取 SSH 隧道失败，存在重复的隧道 ID，请修复原文件后重试".into());
            }
        }
        *SSH_TUNNELS.lock().await = map;
        *loaded = true;
    }
    Ok(())
}
