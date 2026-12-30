// 网站规则和服务器配置属于主库。监听、SSH 会话和本次认证凭据只属于当前实例。
use super::{generate_id, ssh_auth, SshAuthMethod};
use crate::error::{AppError, AppResult};
use crate::storage::db::pool;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc, LazyLock,
};
use tokio::sync::Mutex;

mod pac;
mod rules;
mod runtime;
mod socks;
mod store;
mod system_proxy;

pub(crate) use system_proxy::run_proxy_guard;

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RoutingAuth {
    #[serde(rename_all = "camelCase")]
    Key {
        key_path: String,
    },
    Password,
    #[serde(rename_all = "camelCase")]
    SshConfig {
        host_alias: String,
    },
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutingServer {
    ssh_host: String,
    ssh_port: u16,
    ssh_user: String,
    auth: RoutingAuth,
    local_port: u16,
}

impl RoutingServer {
    fn normalize(&mut self) -> AppResult<()> {
        if self.local_port == 0 {
            return Err(AppError::invalid("本机 SOCKS5 端口必须为 1–65535"));
        }
        if let RoutingAuth::SshConfig { host_alias } = &mut self.auth {
            *host_alias = host_alias.trim().to_owned();
            if host_alias.is_empty() || host_alias.contains(char::is_whitespace) {
                return Err(AppError::invalid("请填写一个 SSH Host 别名"));
            }
            self.ssh_host.clear();
            self.ssh_user.clear();
            self.ssh_port = 22;
            return Ok(());
        }
        self.ssh_host = self.ssh_host.trim().to_owned();
        self.ssh_user = self.ssh_user.trim().to_owned();
        ssh_auth::validate_endpoint(&self.ssh_host, self.ssh_port)?;
        if self.ssh_user.is_empty() {
            return Err(AppError::invalid("请填写 SSH 用户名"));
        }
        if let RoutingAuth::Key { key_path } = &mut self.auth {
            *key_path = key_path.trim().to_owned();
            if key_path.is_empty() || key_path.contains(['\n', '\r']) {
                return Err(AppError::invalid("请填写私钥文件路径"));
            }
        }
        Ok(())
    }

    fn credentials(&self, secret: Option<String>) -> AppResult<SshAuthMethod> {
        Ok(match &self.auth {
            RoutingAuth::Password => SshAuthMethod::Password {
                password: secret.filter(|s| !s.is_empty()).ok_or("请输入 SSH 密码")?,
            },
            RoutingAuth::Key { key_path } => SshAuthMethod::Key {
                key_path: key_path.clone(),
                passphrase: secret,
            },
            RoutingAuth::SshConfig { host_alias } => SshAuthMethod::SshConfig {
                host_alias: host_alias.clone(),
            },
        })
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutingDomain {
    host: String,
    include_subdomains: bool,
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
pub struct RoutingSite {
    id: String,
    name: String,
    enabled: bool,
    domains: Vec<RoutingDomain>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutingConfig {
    auto_pac: bool,
    server: Option<RoutingServer>,
    sites: Vec<RoutingSite>,
}

#[derive(Serialize, specta::Type)]
pub struct RoutingPreview {
    host: String,
    sites: Vec<String>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutingStatus {
    pac_url: Option<String>,
    pac_warning: Option<String>,
    restore_pending: bool,
    restore_damaged: bool,
    status: String,
    connections: u32,
    bytes_in: u64,
    bytes_out: u64,
    last_error: Option<String>,
}

// 按提交顺序更新数据库和运行中规则。握手在锁外等待，允许用户在启动中停止。
static LOCAL_PORT: LazyLock<Arc<AtomicU16>> = LazyLock::new(Default::default);
static ROUTER: LazyLock<Mutex<runtime::Runtime>> =
    LazyLock::new(|| Mutex::new(runtime::Runtime::new(LOCAL_PORT.clone())));

// 内网穿透按实际 TCP 对端判断，普通回调无需等待分流配置事务或 SSH 退出。
pub(super) fn is_proxy_endpoint(peer: std::net::SocketAddr) -> bool {
    peer.ip().to_canonical() == std::net::Ipv4Addr::LOCALHOST
        && LOCAL_PORT.load(Ordering::Relaxed) == peer.port()
}

#[tauri::command]
#[specta::specta]
pub async fn routing_get_config() -> AppResult<RoutingConfig> {
    store::load(pool()).await
}

#[tauri::command]
#[specta::specta]
pub async fn routing_set_auto_pac(enabled: bool) -> AppResult<RoutingConfig> {
    let router = ROUTER.lock().await;
    if router.is_active() {
        return Err("请先停止分流，再切换系统 PAC 配置方式".into());
    }
    let mut config = store::load(pool()).await?;
    store::save_auto_pac(enabled)?;
    config.auto_pac = enabled;
    Ok(config)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_restore_proxy() -> AppResult<()> {
    let router = ROUTER.lock().await;
    if router.is_active() {
        return Err("请先停止分流".into());
    }
    system_proxy::restore().await
}

#[tauri::command]
#[specta::specta]
pub async fn routing_confirm_proxy_restored() -> AppResult<()> {
    let router = ROUTER.lock().await;
    if router.is_active() {
        return Err("请先停止分流".into());
    }
    system_proxy::confirm_manual_restore().await
}

pub(crate) fn recover_proxy_on_startup() {
    if let Err(e) = system_proxy::recover() {
        log::error!("上次分流的系统代理未能恢复：{e}");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn routing_save_server(mut server: RoutingServer) -> AppResult<RoutingConfig> {
    server.normalize()?;
    let router = ROUTER.lock().await;
    if router.is_active() {
        return Err("请先停止分流，再修改出口服务器和本机端口".into());
    }
    let mut config = store::load(pool()).await?;
    store::save_server(pool(), &server).await?;
    config.server = Some(server);
    Ok(config)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_save_site(mut site: RoutingSite) -> AppResult<RoutingConfig> {
    site.normalize()?;
    let router = ROUTER.lock().await;
    let mut config = store::load(pool()).await?;
    if site.id.is_empty() {
        site.id = generate_id();
        config.sites.push(site.clone());
    } else {
        let saved = config
            .sites
            .iter_mut()
            .find(|s| s.id == site.id)
            .ok_or("网站已被删除，请刷新后重试")?;
        saved.clone_from(&site);
    }
    store::save_site(pool(), &site).await?;
    router.update_sites(&config.sites).await;
    Ok(config)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_delete_site(id: String) -> AppResult<RoutingConfig> {
    let router = ROUTER.lock().await;
    let mut config = store::load(pool()).await?;
    store::delete_site(pool(), &id).await?;
    config.sites.retain(|s| s.id != id);
    router.update_sites(&config.sites).await;
    Ok(config)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_preview(input: String) -> AppResult<RoutingPreview> {
    rules::preview(&store::load(pool()).await?.sites, &input)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_pac() -> AppResult<String> {
    let config = store::load(pool()).await?;
    let server = config.server.ok_or("请先设置出口服务器")?;
    rules::pac(&config.sites, server.local_port)
}

#[tauri::command]
#[specta::specta]
pub async fn routing_start(secret: Option<String>) -> AppResult<()> {
    let ready = {
        let mut router = ROUTER.lock().await;
        if !router.is_active() && system_proxy::pending()? {
            return Err("上次分流的系统代理尚未恢复，请先点击「恢复系统代理」".into());
        }
        router.start(&store::load(pool()).await?, secret)?
    };
    ready
        .await
        .map_err(|_| AppError::internal("网络分流启动任务异常退出"))?
}

#[tauri::command]
#[specta::specta]
pub async fn routing_stop() -> AppResult<()> {
    let mut router = ROUTER.lock().await;
    router.stop().await?;
    // 恢复失败后再次退出或安装更新时，后台会话可能已经结束。
    if system_proxy::pending()? {
        system_proxy::restore().await?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn routing_status() -> AppResult<RoutingStatus> {
    let router = ROUTER.lock().await;
    let mut status = router.status().await;
    if !router.is_active() {
        (status.restore_pending, status.restore_damaged) = system_proxy::recovery_status()?;
    }
    Ok(status)
}

#[cfg(test)]
mod tests;
