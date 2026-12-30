// 内网穿透（反向 -R）的配置和启停命令。
use crate::error::{AppError, AppResult};
use crate::storage::config::StorageConfig;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{oneshot, Mutex};

use super::super::{current_time, generate_id, tunnel_store as store};
use super::auth::list_host_aliases_from_config;
use super::{
    ensure_tunnels_loaded, runtime, ReverseTunnel, ReverseTunnelController, ReverseTunnelInput,
    ReverseTunnelStats, REVERSE_CONTROLLERS, REVERSE_TUNNELS,
};

// 序列化配置变更与实例替换。启动只在登记任务期间持锁，等待握手时仍可停止、编辑、删除。
static MUTATION: Mutex<()> = Mutex::const_new(());
type Rows = HashMap<String, ReverseTunnel>;

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReverseTunnelView {
    #[serde(flatten)]
    pub tunnel: ReverseTunnel,
    pub has_saved_secret: bool,
    pub has_saved_key: bool,
}

fn view(
    mut tunnel: ReverseTunnel,
    active: Option<&Arc<ReverseTunnelController>>,
) -> ReverseTunnelView {
    let (has_saved_secret, has_saved_key) = tunnel.auth.redact();
    if let Some(ctrl) = active {
        (tunnel.connections, tunnel.bytes_in, tunnel.bytes_out) = ctrl.get_stats();
        tunnel.reconnects = ctrl.get_reconnects();
        if let Some(endpoint) = ctrl.endpoint.lock().unwrap().clone() {
            (tunnel.ssh_host, tunnel.ssh_port, tunnel.ssh_user) = endpoint;
        }
    }
    ReverseTunnelView {
        tunnel,
        has_saved_secret,
        has_saved_key,
    }
}

fn validate_callback(value: &str) -> AppResult<()> {
    let invalid = || AppError::invalid("请填写完整的 HTTP 或 HTTPS 回调地址，不含账号、密码或片段");
    let (_, rest) = value.split_once("://").ok_or_else(invalid)?;
    if rest.starts_with(['/', '?'])
        || value.contains(['\\', '#'])
        || value.contains(char::is_whitespace)
        || rest
            .split_once("://")
            .is_some_and(|(prefix, _)| !prefix.contains(['/', '?']))
    {
        return Err(invalid());
    }
    let url = url::Url::parse(value).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
    {
        return Err(invalid());
    }
    Ok(())
}

fn validate(t: &ReverseTunnel) -> AppResult<()> {
    if t.name.trim().is_empty() || t.local_port == 0 || t.remote_port == 0 {
        return Err(AppError::invalid("请填写名称和有效的本地、远端端口"));
    }
    t.auth
        .validate_server(&t.ssh_host, t.ssh_port, &t.ssh_user)?;
    if t.local_host.trim().is_empty() {
        return Err(AppError::invalid("本地服务主机不能为空"));
    }
    if !matches!(t.remote_bind_addr.as_str(), "127.0.0.1" | "0.0.0.0") {
        return Err(AppError::invalid(
            "远端监听申请仅支持 127.0.0.1 或 0.0.0.0，请编辑后重试",
        ));
    }
    if let Some(url) = &t.callback_url {
        validate_callback(url)?;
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

fn build(
    rows: &Rows,
    mut input: ReverseTunnelInput,
    old: Option<&ReverseTunnel>,
) -> AppResult<ReverseTunnel> {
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
    let tunnel = ReverseTunnel {
        id: old.map_or_else(generate_id, |t| t.id.clone()),
        name: input.name.trim().into(),
        local_port: input.local_port,
        remote_port: input.remote_port,
        local_host: input
            .local_host
            .unwrap_or_else(super::default_local_host)
            .trim()
            .into(),
        remote_bind_addr: input
            .remote_bind_addr
            .unwrap_or_else(super::default_bind_addr),
        domain: input.domain,
        callback_url: input
            .callback_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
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
        &REVERSE_TUNNELS,
        StorageConfig::reverse_tunnels_file,
        "内网穿透",
        edit,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn add_reverse_tunnel(input: ReverseTunnelInput) -> AppResult<ReverseTunnelView> {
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
pub async fn import_reverse_tunnels(inputs: Vec<ReverseTunnelInput>) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    commit(|rows| {
        for (index, mut input) in inputs.into_iter().enumerate() {
            if input.local_host.is_none() {
                return Err(AppError::invalid(format!(
                    "第 {} 条缺少本地目标",
                    index + 1
                )));
            }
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
pub async fn update_reverse_tunnel(
    tunnel_id: String,
    input: ReverseTunnelInput,
) -> AppResult<ReverseTunnelView> {
    let _guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let updated = {
        let rows = REVERSE_TUNNELS.lock().await;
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
pub async fn remove_reverse_tunnel(tunnel_id: String) -> AppResult<()> {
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
pub async fn start_reverse_tunnel(tunnel_id: String) -> AppResult<()> {
    let guard = MUTATION.lock().await;
    ensure_tunnels_loaded().await?;
    let controller = Arc::new(ReverseTunnelController::new());
    let tunnel = {
        let mut controllers = REVERSE_CONTROLLERS.lock().await;
        if controllers.contains_key(&tunnel_id) {
            return Err("隧道已在启动或运行中".into());
        }
        let mut rows = REVERSE_TUNNELS.lock().await;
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
        let mut controllers = REVERSE_CONTROLLERS.lock().await;
        if controllers
            .get(&tunnel_id)
            .is_some_and(|c| Arc::ptr_eq(c, &ctrl))
        {
            controllers.remove(&tunnel_id);
            if let Some(t) = REVERSE_TUNNELS.lock().await.get_mut(&tunnel_id) {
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
    let ctrl = REVERSE_CONTROLLERS.lock().await.get(id).cloned();
    if let Some(ctrl) = ctrl {
        ctrl.stop();
        if let Some(task) = ctrl.task.lock().await.take() {
            task.await
                .map_err(|e| AppError::internal(format!("停止内网穿透失败：{e}")))??;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_reverse_tunnel(tunnel_id: String) -> AppResult<()> {
    let _guard = MUTATION.lock().await;
    stop(&tunnel_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_reverse_tunnels() -> AppResult<Vec<ReverseTunnelView>> {
    ensure_tunnels_loaded().await?;
    let controllers = REVERSE_CONTROLLERS.lock().await;
    let rows = REVERSE_TUNNELS.lock().await;
    let mut items: Vec<_> = rows.values().collect();
    items.sort_by_key(|t| (t.sort_order, &t.created_at, &t.id));
    Ok(items
        .into_iter()
        .map(|t| view(t.clone(), controllers.get(&t.id)))
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn get_reverse_tunnel(tunnel_id: String) -> AppResult<Option<ReverseTunnelView>> {
    ensure_tunnels_loaded().await?;
    let controllers = REVERSE_CONTROLLERS.lock().await;
    let rows = REVERSE_TUNNELS.lock().await;
    Ok(rows
        .get(&tunnel_id)
        .map(|t| view(t.clone(), controllers.get(&tunnel_id))))
}

#[tauri::command]
#[specta::specta]
pub async fn get_reverse_tunnel_stats(tunnel_id: String) -> AppResult<ReverseTunnelStats> {
    let controllers = REVERSE_CONTROLLERS.lock().await;
    let (connections, bytes_in, bytes_out) = controllers
        .get(&tunnel_id)
        .map(|c| c.get_stats())
        .unwrap_or((0, 0, 0));
    Ok(ReverseTunnelStats {
        tunnel_id,
        connections,
        bytes_in,
        bytes_out,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn list_reverse_ssh_config_hosts() -> AppResult<Vec<String>> {
    list_host_aliases_from_config()
}

#[tauri::command]
#[specta::specta]
pub async fn set_reverse_tunnel_group(
    tunnel_id: String,
    group: String,
) -> AppResult<ReverseTunnelView> {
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
    get_reverse_tunnel(tunnel_id)
        .await?
        .ok_or_else(|| "隧道不存在".into())
}

#[tauri::command]
#[specta::specta]
pub async fn get_reverse_tunnel_group_order() -> AppResult<Vec<String>> {
    let _guard = MUTATION.lock().await;
    store::groups(StorageConfig::reverse_tunnel_groups_file)
}

#[tauri::command]
#[specta::specta]
pub async fn reorder_reverse_tunnel_groups(group_order: Vec<String>) -> AppResult<Vec<String>> {
    let _guard = MUTATION.lock().await;
    store::save_groups(StorageConfig::reverse_tunnel_groups_file, group_order).await
}

#[tauri::command]
#[specta::specta]
pub async fn reorder_reverse_tunnels(group: String, ordered_ids: Vec<String>) -> AppResult<()> {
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
