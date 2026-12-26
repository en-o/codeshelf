// Netcat 工具类型定义

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use tokio::sync::{mpsc, RwLock};

/// 协议类型
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Tcp,
    Udp,
}

/// 会话模式
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum SessionMode {
    Client,
    Server,
}

/// 数据格式
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum DataFormat {
    Text,
    Hex,
    Base64,
}

/// 会话状态
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Connecting,
    Connected,
    Listening,
    Disconnected,
    Error,
}

/// 自动发送模式
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
#[derive(Default)]
pub enum AutoSendMode {
    #[default]
    Fixed,
    Csv,
    Template,
    Http,
}


/// 自动发送配置
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AutoSendConfig {
    /// 是否启用
    #[serde(default)]
    pub enabled: bool,
    /// 发送间隔（毫秒）
    #[serde(default = "default_interval")]
    pub interval_ms: u64,
    /// 发送模式
    #[serde(default)]
    pub mode: AutoSendMode,
    /// 固定内容
    #[serde(default)]
    pub fixed_data: String,
    /// CSV/多行数据
    #[serde(default)]
    pub csv_data: String,
    /// 模板内容
    #[serde(default)]
    pub template: String,
    /// HTTP URL
    #[serde(default)]
    pub http_url: String,
    /// HTTP 请求方法
    #[serde(default = "default_http_method")]
    pub http_method: String,
    /// HTTP 请求头（JSON 格式）
    #[serde(default)]
    pub http_headers: String,
    /// HTTP 请求体
    #[serde(default)]
    pub http_body: String,
    /// HTTP JSON 路径（用于提取 JSON 响应中的特定字段）
    #[serde(default)]
    pub http_json_path: String,
}

fn default_interval() -> u64 {
    1000
}

fn default_http_method() -> String {
    "GET".to_string()
}

impl Default for AutoSendConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_ms: 1000,
            mode: AutoSendMode::Fixed,
            fixed_data: String::new(),
            csv_data: String::new(),
            template: String::new(),
            http_url: String::new(),
            http_method: "GET".to_string(),
            http_headers: String::new(),
            http_body: String::new(),
            http_json_path: String::new(),
        }
    }
}

/// 创建会话的输入参数
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetcatSessionInput {
    pub protocol: Protocol,
    pub mode: SessionMode,
    pub host: String,
    pub port: u16,
    pub name: Option<String>,
    pub auto_reconnect: Option<bool>,
    pub timeout_ms: Option<u64>,
}

/// 会话配置（持久化存储）
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetcatSessionConfig {
    pub id: String,
    pub name: String,
    pub protocol: Protocol,
    pub mode: SessionMode,
    pub host: String,
    pub port: u16,
    pub auto_reconnect: bool,
    pub timeout_ms: u64,
    pub created_at: u64,
    /// 自动发送配置
    #[serde(default)]
    pub auto_send: AutoSendConfig,
}

/// 会话配置
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetcatSession {
    pub id: String,
    pub name: String,
    pub protocol: Protocol,
    pub mode: SessionMode,
    pub host: String,
    pub port: u16,
    pub status: SessionStatus,
    pub auto_reconnect: bool,
    pub timeout_ms: u64,
    pub created_at: u64,
    pub connected_at: Option<u64>,
    pub last_activity: Option<u64>,
    pub bytes_sent: u64,
    pub bytes_received: u64,
    pub message_count: u64,
    pub error_message: Option<String>,
    /// 本地地址（客户端模式连接后分配的本地 IP:PORT）
    pub local_addr: Option<String>,
    /// 连接的客户端数量（仅服务器模式）
    pub client_count: u32,
    /// 自动发送配置
    #[serde(default)]
    pub auto_send: AutoSendConfig,
}

/// 发送消息的输入
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SendMessageInput {
    pub session_id: String,
    pub data: String,
    pub format: DataFormat,
    /// 目标客户端ID（仅服务器模式，可选）
    pub target_client: Option<String>,
    /// 是否广播给所有客户端（仅服务器模式）
    pub broadcast: Option<bool>,
}

/// 消息记录
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetcatMessage {
    pub id: String,
    pub session_id: String,
    pub direction: MessageDirection,
    pub data: String,
    pub format: DataFormat,
    pub size: usize,
    pub timestamp: u64,
    /// 来源/目标客户端（服务器模式）
    pub client_id: Option<String>,
    pub client_addr: Option<String>,
}

/// 消息方向
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum MessageDirection {
    Sent,
    Received,
}

/// 连接的客户端信息（服务器模式）
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedClient {
    pub id: String,
    pub addr: String,
    pub connected_at: u64,
    pub last_activity: u64,
    pub bytes_sent: u64,
    pub bytes_received: u64,
}

/// 会话事件（用于前端实时更新）
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type")]
pub enum NetcatEvent {
    #[serde(rename = "statusChanged")]
    StatusChanged {
        #[serde(rename = "sessionId")]
        session_id: String,
        status: SessionStatus,
        error: Option<String>,
    },
    #[serde(rename = "messageReceived")]
    MessageReceived {
        #[serde(rename = "sessionId")]
        session_id: String,
        message: NetcatMessage,
    },
    #[serde(rename = "clientConnected")]
    ClientConnected {
        #[serde(rename = "sessionId")]
        session_id: String,
        client: ConnectedClient,
    },
    #[serde(rename = "clientDisconnected")]
    ClientDisconnected {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "clientId")]
        client_id: String,
    },
}

/// 会话消息条数上限
pub const MAX_SESSION_MESSAGES: usize = 1000;
/// 会话消息总字节上限（16MB）：防止 1000 条 64KB 二进制包 Hex 编码后撑爆近 200MB/会话
pub const MAX_SESSION_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
/// 单条消息前端展示字符串上限（64K 字符；完整原始字节数仍保留在 `size` 字段）
pub const MAX_MESSAGE_DISPLAY_CHARS: usize = 65_536;
/// UDP 服务端无连接客户端表上限，防止海量源端口导致 HashMap 无限增长
pub const MAX_UDP_CLIENTS: usize = 512;

/// 内部会话状态
pub struct SessionState {
    pub session: NetcatSession,
    pub messages: VecDeque<NetcatMessage>,
    pub messages_bytes: usize,
    pub clients: HashMap<String, ConnectedClient>,
    pub shutdown_tx: Option<mpsc::Sender<()>>,
    /// 主任务句柄，用于强制终止
    pub task_handle: Option<tokio::task::AbortHandle>,
}

impl SessionState {
    pub fn new(session: NetcatSession) -> Self {
        Self {
            session,
            messages: VecDeque::new(),
            messages_bytes: 0,
            clients: HashMap::new(),
            shutdown_tx: None,
            task_handle: None,
        }
    }

    /// 按条数 + 总字节双上限入队（O(1) 弹出队首），避免高吞吐下 OOM 或 `Vec::remove(0)` 退化。
    pub fn push_message(&mut self, mut message: NetcatMessage) -> NetcatMessage {
        if message.data.len() > MAX_MESSAGE_DISPLAY_CHARS {
            let mut preview: String = message.data.chars().take(MAX_MESSAGE_DISPLAY_CHARS).collect();
            if preview.len() < message.data.len() {
                preview.push_str("\n…[内容过长已截断]");
                message.data = preview;
            }
        }
        let msg_bytes = message.data.len();
        self.messages_bytes = self.messages_bytes.saturating_add(msg_bytes);
        self.messages.push_back(message.clone());

        while self.messages.len() > MAX_SESSION_MESSAGES
            || (self.messages_bytes > MAX_SESSION_MESSAGE_BYTES && self.messages.len() > 1)
        {
            if let Some(evicted) = self.messages.pop_front() {
                self.messages_bytes = self.messages_bytes.saturating_sub(evicted.data.len());
            } else {
                break;
            }
        }
        message
    }

    pub fn clear_messages(&mut self) {
        self.messages.clear();
        self.messages_bytes = 0;
    }

    /// 淘汰最久不活跃的 UDP 虚拟客户端，控制表大小上限。
    pub fn evict_stale_udp_clients(&mut self) {
        while self.clients.len() >= MAX_UDP_CLIENTS {
            let oldest_id = self
                .clients
                .iter()
                .min_by_key(|(_, c)| c.last_activity)
                .map(|(k, _)| k.clone());
            if let Some(id) = oldest_id {
                self.clients.remove(&id);
            } else {
                break;
            }
        }
        self.session.client_count = self.clients.len() as u32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_session() -> NetcatSession {
        NetcatSession {
            id: "s1".to_string(),
            name: "test".to_string(),
            protocol: Protocol::Tcp,
            mode: SessionMode::Client,
            host: "127.0.0.1".to_string(),
            port: 8080,
            status: SessionStatus::Connected,
            created_at: 0,
            connected_at: None,
            last_activity: None,
            bytes_sent: 0,
            bytes_received: 0,
            message_count: 0,
            client_count: 0,
            error_message: None,
            local_addr: None,
            auto_reconnect: false,
            timeout_ms: 5000,
            auto_send: AutoSendConfig::default(),
        }
    }

    #[test]
    fn push_message_enforces_byte_and_count_budgets() {
        let mut state = SessionState::new(make_session());
        let big = "a".repeat(40_000);
        for i in 0..600 {
            state.push_message(NetcatMessage {
                id: format!("m-{i}"),
                session_id: "s1".to_string(),
                direction: MessageDirection::Received,
                data: big.clone(),
                format: DataFormat::Text,
                size: big.len(),
                timestamp: i as u64,
                client_id: None,
                client_addr: None,
            });
        }
        assert!(state.messages.len() <= MAX_SESSION_MESSAGES);
        assert!(state.messages_bytes <= MAX_SESSION_MESSAGE_BYTES);
        assert!(state.messages.back().unwrap().id == "m-599");
    }

    #[test]
    fn evict_stale_udp_clients_caps_map() {
        let mut state = SessionState::new(make_session());
        for i in 0..(MAX_UDP_CLIENTS + 20) {
            state.evict_stale_udp_clients();
            let id = format!("udp-{i}");
            state.clients.insert(
                id.clone(),
                ConnectedClient {
                    id,
                    addr: format!("127.0.0.1:{}", 10000 + i),
                    connected_at: i as u64,
                    last_activity: i as u64,
                    bytes_sent: 0,
                    bytes_received: 1,
                },
            );
        }
        assert!(state.clients.len() <= MAX_UDP_CLIENTS);
        assert!(!state.clients.contains_key("udp-0"));
    }
}

/// 全局会话管理器
pub type SessionManager = Arc<RwLock<HashMap<String, Arc<RwLock<SessionState>>>>>;

/// 创建新的会话管理器
pub fn create_session_manager() -> SessionManager {
    Arc::new(RwLock::new(HashMap::new()))
}
