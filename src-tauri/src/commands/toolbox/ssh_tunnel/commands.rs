// SSH 隧道（正向 -L）的配置和启停命令。
use crate::error::{AppError, AppResult};
use crate::storage::config::StorageConfig;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{oneshot, Mutex};

use super::super::{
    current_time, generate_id, tunnel_store as store, SshTunnel, SshTunnelInput, SshTunnelStats,
};
use super::auth::list_host_aliases_from_config;
use super::{ensure_tunnels_loaded, runtime, SshTunnelController, SSH_CONTROLLERS, SSH_TUNNELS};

// 序列化配置变更与实例替换。启动只在登记任务期间持锁，等待握手时仍可停止、编辑、删除。
static MUTATION: Mutex<()> = Mutex::const_new(());
type Rows = HashMap<String, SshTunnel>;

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelView {
    #[serde(flatten)]
    pub tunnel: SshTunnel,
    pub has_saved_secret: bool,
    pub has_saved_key: bool,
}

fn view(mut tunnel: SshTunnel, active: Option<&Arc<SshTunnelController>>) -> SshTunnelView {
    let (has_saved_secret, has_saved_key) = tunnel.auth.redact();
    if let Some(ctrl) = active {
        (tunnel.connections, tunnel.bytes_in, tunnel.bytes_out) = ctrl.get_stats();
        tunnel.reconnects = ctrl.get_reconnects();
        if let Some(endpoint) = ctrl.endpoint.lock().unwrap().clone() {
            (tunnel.ssh_host, tunnel.ssh_port, tunnel.ssh_user) = endpoint;
        }
    }
    SshTunnelView {
        tunnel,
        has_saved_secret,
        has_saved_key,
    }
}

fn validate(t: &SshTunnel) -> AppResult<()> {
    if t.name.trim().is_empty() || t.local_port == 0 || t.remote_port == 0 {
        return Err(AppError::invalid("请填写名称和有效的本地、远端端口"));
    }
    t.auth
        .validate_server(&t.ssh_host, t.ssh_port, &t.ssh_user)?;
    if t.remote_host.trim().is_empty() {
        return Err(AppError::invalid("远端目标主机不能为空"));
    }
    if t.remote_tls {
        super::tls::server_name(&t.remote_host, t.remote_tls_sni.as_deref())?;
    }
    Ok(())
}

fn next_order(rows: &Rows, group: &str, except: &str) -> i32 {
    rows.values()
        .filter(|t| t.group == group && t.id != except)
        .map(|t| t.sort_order)
        .max()
        .map_or(0, |n| n.saturating_add(1))
}

fn build(rows: &Rows, mut input: SshTunnelInput, old: Option<&SshTunnel>) -> AppResult<SshTunnel> {
    if let Some(old) = old {
        if input.keep_secret
            && matches!(input.auth, super::super::SshAuthMethod::Password { .. })
            && (old.ssh_host != input.ssh_host.trim()
                || old.ssh_port != input.ssh_port.unwrap_or(22)
                || old.ssh_user != input.ssh_user.as_deref().unwrap_or_default().trim())
        {
            return Err(AppError::invalid(
                "SSH 登录地址或用户已变更，请重新输入密码",
            ));
        }
    }
    input
        .auth
        .retain_saved(old.map(|t| &t.auth), input.keep_secret, input.keep_key)?;
    let group = store::group_name(input.group);
    let sort_order = old
        .filter(|t| t.group == group)
        .map_or_else(|| next_order(rows, &group, ""), |t| t.sort_order);
    let tunnel = SshTunnel {
        id: old.map_or_else(generate_id, |t| t.id.clone()),
        name: input.name.trim().into(),
        local_port: input.local_port,
        remote_port: input.remote_port,
        remote_host: input.remote_host.trim().into(),
        remote_tls: input.remote_tls,
        remote_tls_sni: input.remote_tls_sni,
        expose_lan: input.expose_lan.unwrap_or(false),
        ssh_host: input.ssh_host.trim().into(),
        ssh_port: input.ssh_port.unwrap_or(22),
        ssh_user: input.ssh_user.unwrap_or_default().trim().into(),
        auth: input.auth,
        status: "stopped".into(),
        connections: 0,
        bytes_in: 0,
        bytes_out: 0,
        last_error: None,
        auto_reconnect: input.auto_reconnect.unwrap_or(true),
        reconnects: 0,
        group,
        sort_order,
        created_at: old.map_or_else(current_time, |t| t.created_at.clone()),
    };
    validate(&tunnel)?;
    Ok(tunnel)
}

async fn commit<R>(edit: impl FnOnce(&mut Rows) -> AppResult<R>) -> AppResult<R> {
    store::commit(
        &SSH_TUNNELS,
        StorageConfig::ssh_tunnels_file,
        "SSH 隧道",
        edit,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn add_ssh_tunnel(input: SshTunnelInput) -> AppResult<SshTunnelView> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    commit(|rows| {
        let t = build(rows, input, None)?;
        t.auth.require_credentials()?;
        rows.insert(t.id.clone(), t.clone());
        Ok(view(t, None))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn import_ssh_tunnels(inputs: Vec<SshTunnelInput>) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    commit(|rows| {
        for (index, mut input) in inputs.into_iter().enumerate() {
            input.auth.redact();
            let t = build(rows, input, None)
                .map_err(|e| AppError::invalid(format!("第 {} 条配置无效：{e}", index + 1)))?;
            rows.insert(t.id.clone(), t);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn update_ssh_tunnel(
    tunnel_id: String,
    input: SshTunnelInput,
) -> AppResult<SshTunnelView> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let updated = {
        let rows = SSH_TUNNELS.lock().await;
        let old = rows.get(&tunnel_id).ok_or("隧道不存在")?;
        build(&rows, input, Some(old))?
    };
    updated.auth.require_credentials()?;
    stop(&tunnel_id).await?;
    commit(|rows| {
        rows.insert(tunnel_id, updated.clone());
        Ok(view(updated, None))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_ssh_tunnel(tunnel_id: String) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    stop(&tunnel_id).await?;
    commit(|rows| {
        rows.remove(&tunnel_id).ok_or("隧道不存在")?;
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn start_ssh_tunnel(tunnel_id: String) -> AppResult<()> {
    let guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let controller = Arc::new(SshTunnelController::new());
    let tunnel = {
        let mut controllers = SSH_CONTROLLERS.lock().await;
        if controllers.contains_key(&tunnel_id) {
            return Err("隧道已在启动或运行中".into());
        }
        let mut rows = SSH_TUNNELS.lock().await;
        let t = rows.get_mut(&tunnel_id).ok_or("隧道不存在")?;
        validate(t)?;
        t.auth.require_credentials()?;
        controllers.insert(tunnel_id.clone(), controller.clone());
        t.status = "starting".into();
        t.last_error = None;
        t.clone()
    };
    let (ready, result) = oneshot::channel();
    let ctrl = controller.clone();
    *controller.task.lock().await = Some(tokio::spawn(async move {
        let mut started = Some(ready);
        let result = runtime::run_tunnel(tunnel, ctrl.clone(), &mut started).await;
        // 运行时已释放监听和所有转发。注销与状态变更在同一临界区完成。
        let mut controllers = SSH_CONTROLLERS.lock().await;
        if controllers
            .get(&tunnel_id)
            .is_some_and(|c| Arc::ptr_eq(c, &ctrl))
        {
            controllers.remove(&tunnel_id);
            if let Some(t) = SSH_TUNNELS.lock().await.get_mut(&tunnel_id) {
                t.status = "stopped".into();
                t.connections = 0;
                t.last_error = result.as_ref().err().map(ToString::to_string);
            }
        }
        if let Some(ready) = started {
            let message = result
                .as_ref()
                .err()
                .map(ToString::to_string)
                .unwrap_or_else(|| "隧道已停止".into());
            let _ = ready.send(Err(message.into()));
        }
        result
    }));
    drop(guard);
    result
        .await
        .map_err(|_| AppError::internal("隧道启动任务异常退出"))?
}

async fn stop(id: &str) -> AppResult<()> {
    let ctrl = SSH_CONTROLLERS.lock().await.get(id).cloned();
    if let Some(ctrl) = ctrl {
        ctrl.stop();
        if let Some(task) = ctrl.task.lock().await.take() {
            task.await
                .map_err(|e| AppError::internal(format!("停止 SSH 隧道失败：{e}")))??;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_ssh_tunnel(tunnel_id: String) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    stop(&tunnel_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_ssh_tunnels() -> AppResult<Vec<SshTunnelView>> {
    ensure_tunnels_loaded().await?;
    let controllers = SSH_CONTROLLERS.lock().await;
    let rows = SSH_TUNNELS.lock().await;
    let mut items: Vec<_> = rows.values().collect();
    items.sort_by_key(|t| (t.sort_order, &t.created_at, &t.id));
    Ok(items
        .into_iter()
        .map(|t| view(t.clone(), controllers.get(&t.id)))
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn get_ssh_tunnel(tunnel_id: String) -> AppResult<Option<SshTunnelView>> {
    ensure_tunnels_loaded().await?;
    let controllers = SSH_CONTROLLERS.lock().await;
    let rows = SSH_TUNNELS.lock().await;
    Ok(rows
        .get(&tunnel_id)
        .map(|t| view(t.clone(), controllers.get(&tunnel_id))))
}

#[tauri::command]
#[specta::specta]
pub async fn get_ssh_tunnel_stats(tunnel_id: String) -> AppResult<SshTunnelStats> {
    let controllers = SSH_CONTROLLERS.lock().await;
    let (connections, bytes_in, bytes_out) = controllers
        .get(&tunnel_id)
        .map(|c| c.get_stats())
        .unwrap_or((0, 0, 0));
    Ok(SshTunnelStats {
        tunnel_id,
        connections,
        bytes_in,
        bytes_out,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn list_ssh_config_hosts() -> AppResult<Vec<String>> {
    list_host_aliases_from_config()
}

/// 列出本机所有有效 IP（去重保序），供「远程主机」下拉选择。
/// 复用 pairdrop 已有的跨平台网卡枚举实现，避免新增依赖。
#[tauri::command]
#[specta::specta]
pub async fn list_local_ips() -> AppResult<Vec<String>> {
    let mut seen = std::collections::HashSet::new();
    let mut ips = Vec::new();
    for (_iface, ip) in crate::commands::toolbox::pairdrop::state::list_local_ipv4() {
        if seen.insert(ip.clone()) {
            ips.push(ip);
        }
    }
    Ok(ips)
}

#[tauri::command]
#[specta::specta]
pub async fn set_ssh_tunnel_group(tunnel_id: String, group: String) -> AppResult<SshTunnelView> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let group = store::group_name(Some(group));
    commit(|rows| {
        let order = next_order(rows, &group, &tunnel_id);
        let t = rows.get_mut(&tunnel_id).ok_or("隧道不存在")?;
        t.group = group;
        t.sort_order = order;
        Ok(())
    })
    .await?;
    get_ssh_tunnel(tunnel_id)
        .await?
        .ok_or_else(|| "隧道不存在".into())
}

#[tauri::command]
#[specta::specta]
pub async fn get_ssh_tunnel_group_order() -> AppResult<Vec<String>> {
    let _guard = MUTATION.lock().await;
    store::groups(StorageConfig::ssh_tunnel_groups_file)
}

#[tauri::command]
#[specta::specta]
pub async fn reorder_ssh_tunnel_groups(group_order: Vec<String>) -> AppResult<Vec<String>> {
    let _guard = MUTATION.lock().await;
    store::save_groups(StorageConfig::ssh_tunnel_groups_file, group_order).await
}

#[tauri::command]
#[specta::specta]
pub async fn reorder_ssh_tunnels(group: String, ordered_ids: Vec<String>) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let group = store::group_name(Some(group));
    commit(|rows| {
        store::reorder(
            rows.values_mut()
                .filter(|t| t.group == group)
                .map(|t| (t.id.as_str(), t.created_at.as_str(), &mut t.sort_order)),
            &ordered_ids,
        );
        Ok(())
    })
    .await
}
