// SSH 反向端口转发（-R）。地址为客户端的申请，实际监听由服务端 GatewayPorts 决定。
// 与正向隧道共享登录、通道复制及保存逻辑，配置文件和运行实例独立。

use super::tunnel_store;
use super::SshAuthMethod;
use crate::error::AppResult;
use crate::storage;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

mod auth;
mod commands;
mod runtime;

pub use commands::*;

fn default_bind_addr() -> String {
    "127.0.0.1".to_string()
}

fn default_local_host() -> String {
    "127.0.0.1".to_string()
}

fn default_ssh_port() -> u16 {
    22
}

fn default_true() -> bool {
    true
}

fn default_stopped() -> String {
    "stopped".to_string()
}

/// 内网穿透规则（反向 SSH 隧道）
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReverseTunnel {
    pub id: String,
    pub name: String,
    /// 要暴露的本地服务主机，默认 127.0.0.1
    #[serde(default = "default_local_host")]
    pub local_host: String,
    /// 要暴露的本地服务端口
    pub local_port: u16,
    /// SSH 服务器（用户自己的 VPS）地址
    pub ssh_host: String,
    /// SSH 服务器端口，默认 22
    #[serde(default = "default_ssh_port")]
    pub ssh_port: u16,
    /// SSH 登录用户（使用 SshConfig 时可为空）
    #[serde(default)]
    pub ssh_user: String,
    /// 认证方式（复用共享枚举）
    pub auth: SshAuthMethod,
    /// 请求 SSH 服务器绑定的地址（实际监听由服务端决定）
    #[serde(default = "default_bind_addr")]
    pub remote_bind_addr: String,
    /// 向 SSH 服务器申请的监听端口
    pub remote_port: u16,
    /// 保留旧版域名备注，不据此推断回调地址
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub callback_url: Option<String>,
    #[serde(default = "default_stopped")]
    pub status: String,
    #[serde(default)]
    pub connections: u32,
    #[serde(default)]
    pub bytes_in: u64,
    #[serde(default)]
    pub bytes_out: u64,
    #[serde(default)]
    pub last_error: Option<String>,
    /// 断线后自动重连；缺省开启
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    /// 累计自动重连成功次数（运行期统计，加载时重置）
    #[serde(default)]
    pub reconnects: u32,
    /// 所属分组
    #[serde(default = "super::default_group")]
    pub group: String,
    /// 组内排序序号（升序）
    #[serde(default)]
    pub sort_order: i32,
    pub created_at: String,
}

/// 创建/更新内网穿透的输入
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReverseTunnelInput {
    pub name: String,
    #[serde(default)]
    pub local_host: Option<String>,
    pub local_port: u16,
    pub ssh_host: String,
    pub ssh_port: Option<u16>,
    pub ssh_user: Option<String>,
    pub auth: SshAuthMethod,
    #[serde(default)]
    pub keep_secret: bool,
    #[serde(default)]
    pub keep_key: bool,
    #[serde(default)]
    pub remote_bind_addr: Option<String>,
    pub remote_port: u16,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub callback_url: Option<String>,
    #[serde(default)]
    pub auto_reconnect: Option<bool>,
    #[serde(default)]
    pub group: Option<String>,
}

/// 内网穿透统计
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReverseTunnelStats {
    pub tunnel_id: String,
    pub connections: u32,
    pub bytes_in: u64,
    pub bytes_out: u64,
}

/// 隧道存储
pub(super) static REVERSE_TUNNELS: Lazy<Arc<Mutex<HashMap<String, ReverseTunnel>>>> =
    Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 是否已从磁盘加载
pub(super) static TUNNELS_LOADED: Lazy<Arc<Mutex<bool>>> =
    Lazy::new(|| Arc::new(Mutex::new(false)));

/// 控制器（用于停止/统计）
pub(super) static REVERSE_CONTROLLERS: Lazy<
    Arc<Mutex<HashMap<String, Arc<ReverseTunnelController>>>>,
> = Lazy::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 隧道控制器（与 ssh_tunnel 同构，但本模块自带，互不影响）
pub(super) struct ReverseTunnelController {
    stop: CancellationToken,
    task: Mutex<Option<tokio::task::JoinHandle<AppResult<()>>>>,
    endpoint: std::sync::Mutex<Option<(String, u16, String)>>,
    /// 仅在登记/取走子任务时持锁，等待退出时不持锁。
    forwards: std::sync::Mutex<JoinSet<()>>,
    connections: AtomicU32,
    bytes_in: AtomicU64,
    bytes_out: AtomicU64,
    reconnects: AtomicU32,
}

impl ReverseTunnelController {
    pub(super) fn new() -> Self {
        Self {
            stop: CancellationToken::new(),
            task: Mutex::new(None),
            endpoint: Default::default(),
            forwards: Default::default(),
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

/// russh 客户端 handler —— 反向隧道版：入站连接经此回调回流。
/// 持有本地目标与控制器，回调里 dial 本地服务并对拷。
/// 主机密钥按 known_hosts 校验，策略与正向隧道共用（见 `super::ssh_hostkey`）。
#[derive(Clone)]
pub(super) struct ReverseClient {
    pub(super) local_host: String,
    pub(super) local_port: u16,
    pub(super) remote_port: u16,
    pub(super) controller: Arc<ReverseTunnelController>,
    /// 主机密钥校验用（策略与正向隧道共用，见 `super::ssh_hostkey`）
    pub(super) ssh_host: String,
    pub(super) ssh_port: u16,
    pub(super) tunnel_id: String,
    pub(super) session_stop: CancellationToken,
}

// ============== 持久化 ==============

pub(super) async fn ensure_tunnels_loaded() -> AppResult<()> {
    let mut loaded = TUNNELS_LOADED.lock().await;
    if !*loaded {
        let path = tunnel_store::config()?.reverse_tunnels_file();
        let rows: Vec<ReverseTunnel> = storage::load_json_checked(&path, "内网穿透")?;
        let mut map = HashMap::new();
        for mut t in rows {
            t.status = "stopped".into();
            t.connections = 0;
            t.bytes_in = 0;
            t.bytes_out = 0;
            t.last_error = None;
            t.reconnects = 0;
            if map.insert(t.id.clone(), t).is_some() {
                return Err("读取内网穿透失败，存在重复的隧道 ID，请修复原文件后重试".into());
            }
        }
        *REVERSE_TUNNELS.lock().await = map;
        *loaded = true;
    }
    Ok(())
}
