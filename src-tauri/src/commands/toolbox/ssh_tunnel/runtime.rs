// SSH 隧道运行时：
// - run_tunnel_server: 长生命周期监听器，本地端口在隧道整个生命周期常驻，
//   每个入站连接从共享槽取"当前"SSH 句柄开 direct-tcpip。
// - run_reconnect_supervisor: 健康探测 + 反应式触发 + 指数退避自动重连，维护共享句柄。
//
// 关键：channel_open_* / disconnect 均为 `&self`，因此句柄用 Arc<Handle> 共享，
// 取句柄时只瞬时持有槽锁克隆 Arc，绝不跨越 await 持锁 —— 并发连接互不串行化。

use crate::error::{AppError, AppResult};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Instant;

use russh::client;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout, Duration};
use tokio_util::either::Either;

use super::super::SshTunnel;
use super::auth::connect_and_authenticate;
use super::tls::RemoteTls;
use super::{SharedHandle, SshClient, SshTunnelController, SSH_CONTROLLERS, SSH_TUNNELS};

pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct Target {
    host: String,
    port: u16,
    tls: Option<RemoteTls>,
}

impl Target {
    pub fn new(tunnel: &SshTunnel) -> AppResult<Self> {
        Ok(Self {
            host: tunnel.remote_host.clone(),
            port: tunnel.remote_port,
            tls: if tunnel.remote_tls {
                Some(RemoteTls::new(
                    &tunnel.remote_host,
                    tunnel.remote_tls_sni.as_deref(),
                )?)
            } else {
                None
            },
        })
    }

    /// 业务连接和探测共用此路径，探测才记录分段结果。超时或校验失败绝不降级到明文。
    async fn connect(
        &self,
        handle: &client::Handle<impl client::Handler>,
        peer: SocketAddr,
        mut report: Option<&mut String>,
    ) -> AppResult<impl AsyncRead + AsyncWrite + Unpin> {
        let start = Instant::now();
        let channel = timeout(
            CONNECT_TIMEOUT,
            handle.channel_open_direct_tcpip(
                self.host.as_str(),
                self.port as u32,
                peer.ip().to_string(),
                peer.port() as u32,
            ),
        )
        .await
        .map_err(|_| {
            AppError::other(format!(
                "连接目标 {}:{} 超时（{} 秒）",
                self.host,
                self.port,
                CONNECT_TIMEOUT.as_secs()
            ))
        })?
        .map_err(|e| {
            let hint = match e {
                russh::Error::ChannelOpenFailure(
                    russh::ChannelOpenFailure::AdministrativelyProhibited,
                ) => "SSH 服务端禁止转发，请检查转发权限",
                russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::ConnectFailed) => {
                    "SSH 服务端无法连接目标，请检查域名解析、端口和网络策略"
                }
                _ => "SSH 转发通道打开失败",
            };
            AppError::other(format!("{hint}（{}:{}）：{e}", self.host, self.port))
        })?;
        if let Some(out) = report.as_deref_mut() {
            out.push_str(&format!(
                "远端 TCP  {}:{}  ·  {} ms\n",
                self.host,
                self.port,
                start.elapsed().as_millis()
            ));
        }
        let stream = channel.into_stream();
        let Some(tls) = &self.tls else {
            return Ok(Either::Left(stream));
        };
        let start = Instant::now();
        let stream = timeout(
            CONNECT_TIMEOUT,
            tls.connector.connect(tls.name.clone(), stream),
        )
        .await
        .map_err(|_| {
            AppError::other(format!(
                "TLS 握手超时（{}），请确认目标端口支持直接 TLS",
                tls.name.to_str()
            ))
        })?
        .map_err(|e| {
            AppError::other(format!(
                "TLS 握手失败（{}），请检查服务器名和证书：{e}",
                tls.name.to_str()
            ))
        })?;
        if let Some(out) = report {
            use tokio_rustls::rustls::ProtocolVersion;
            let version = match stream.get_ref().1.protocol_version() {
                Some(ProtocolVersion::TLSv1_3) => "TLS 1.3",
                Some(ProtocolVersion::TLSv1_2) => "TLS 1.2",
                _ => "TLS",
            };
            out.push_str(&format!(
                "{version}  {}  ·  证书校验通过  ·  {} ms",
                tls.name.to_str(),
                start.elapsed().as_millis()
            ));
        }
        Ok(Either::Right(stream))
    }
}

/// 监听器在重连期间常驻；停止时等所有已接受的连接退出后再释放端口。
pub(super) async fn run_tunnel_server(
    tunnel_id: String,
    listener: TcpListener,
    target: Arc<Target>,
    shared: SharedHandle<impl client::Handler + 'static>,
    controller: Arc<SshTunnelController>,
) {
    let mut connections = JoinSet::new();
    loop {
        let (inbound, peer) = tokio::select! {
            biased;
            _ = controller.stop.cancelled() => break,
            Some(done) = connections.join_next(), if !connections.is_empty() => {
                if let Err(e) = done {
                    log::warn!("SSH 隧道连接任务异常：{e}");
                }
                continue;
            }
            result = listener.accept(), if connections.len() < 64 => match result {
                Ok(pair) => pair,
                Err(e) => {
                    log::error!("SSH 隧道监听失败：{e}");
                    sleep(Duration::from_millis(100)).await;
                    continue;
                }
            },
        };

        let mut probe = controller.take_probe(peer).await;
        let ctrl = controller.clone();
        let shared = shared.clone();
        let target = target.clone();
        let id = tunnel_id.clone();
        connections.spawn(async move {
            ctrl.inc_connections();
            update_tunnel_stats(&id).await;
            let result = tokio::select! {
                _ = ctrl.stop.cancelled() => Err(AppError::other("隧道已停止")),
                result = handle_tunnel_connection(
                    inbound, peer, &shared, &target, &ctrl, probe.as_mut().map(|p| &mut p.output)
                ) => result,
            };
            if let Some(probe) = probe {
                probe.finish(result);
            } else if let Err(e) = result {
                log::debug!("SSH 隧道连接错误 {peer}: {e}");
            }
            ctrl.dec_connections();
            update_tunnel_stats(&id).await;
        });
    }
    while let Some(done) = connections.join_next().await {
        if let Err(e) = done {
            log::warn!("SSH 隧道连接任务异常：{e}");
        }
    }
}

async fn handle_tunnel_connection(
    mut inbound: tokio::net::TcpStream,
    peer: SocketAddr,
    shared: &SharedHandle<impl client::Handler>,
    target: &Target,
    controller: &SshTunnelController,
    report: Option<&mut String>,
) -> AppResult<()> {
    // 重连中业务连接最多等待 5 秒，手动测试直接说明当前状态。
    let mut handle = shared.lock().await.clone();
    if report.is_none() {
        for _ in 0..50 {
            if handle.is_some() {
                break;
            }
            sleep(Duration::from_millis(100)).await;
            handle = shared.lock().await.clone();
        }
    }
    let handle = handle.ok_or("SSH 会话重连中，连接暂不可用")?;
    let probing = report.is_some();
    let mut stream = match target.connect(&handle, peer, report).await {
        Ok(stream) => stream,
        Err(e) => {
            if handle.is_closed() {
                controller.request_reconnect();
            }
            return Err(e);
        }
    };
    if probing {
        // 不向未知协议的服务发送业务数据。
        return Ok(());
    }
    let (ri, wi) = inbound.split();
    let (ro, wo) = tokio::io::split(&mut stream);
    tokio::try_join!(
        copy_counted(ri, wo, |n| controller.add_bytes_out(n)),
        copy_counted(ro, wi, |n| controller.add_bytes_in(n)),
    )?;
    Ok(())
}

async fn copy_counted(
    mut reader: impl AsyncRead + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    count: impl Fn(u64),
) -> std::io::Result<()> {
    let mut buf = [0u8; 8192];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            return writer.shutdown().await;
        }
        writer.write_all(&buf[..n]).await?;
        // tokio-rustls 可能缓存记录；请求/响应协议必须在等待下一次读之前发完。
        writer.flush().await?;
        count(n as u64);
    }
}

/// 重连监督器：维护共享句柄。
/// - 有句柄：周期(5s)或反应式触发后探测存活，存活则继续，断线则清槽转 reconnecting。
/// - 重连：指数退避 1s→2s→…→30s，无限重试直到手动停止；成功后回填句柄、状态 running。
/// - auto_reconnect=false：检测到断线即停止整个隧道（置 stopped、停掉监听器），不重试。
pub(super) async fn run_reconnect_supervisor(
    tunnel: SshTunnel,
    shared: SharedHandle,
    controller: Arc<SshTunnelController>,
) {
    let tunnel_id = tunnel.id.clone();
    let probe_interval = Duration::from_secs(5);
    let max_backoff: u64 = 30;
    let mut backoff: u64 = 1;

    loop {
        if controller.is_stopped() {
            break;
        }

        let current = {
            let g = shared.lock().await;
            g.clone()
        };

        if let Some(h) = current {
            // 有句柄：等待探测周期或反应式触发后复核存活
            tokio::select! {
                _ = sleep(probe_interval) => {}
                _ = controller.wait_reconnect_signal() => {}
            }
            if controller.is_stopped() {
                break;
            }
            if is_session_alive(&h).await {
                backoff = 1; // 健康，重置退避
                continue;
            }

            // 判定已断
            log::warn!("SSH 隧道 {} 会话断开", tunnel_id);
            let _ = h
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
            {
                *shared.lock().await = None;
            }
            update_tunnel_stats(&tunnel_id).await;

            if !tunnel.auto_reconnect {
                // 不自动重连：停止整个隧道（含监听器），与旧语义一致
                set_last_error(&tunnel_id, "SSH 会话已断开".to_string()).await;
                controller.stop();
                break;
            }
            set_status(&tunnel_id, "reconnecting").await;
        } else {
            // 槽空（首连失败后进入）：仅自动重连场景会到这里
            if !tunnel.auto_reconnect {
                break;
            }
            set_status(&tunnel_id, "reconnecting").await;
        }

        // ---- 重连一次 ----
        if controller.is_stopped() {
            break;
        }
        let connection = tokio::select! {
            _ = controller.stop.cancelled() => break,
            connection = connect_and_authenticate(&tunnel) => connection,
        };
        match connection {
            Ok(handle) => {
                if controller.is_stopped() {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "", "en")
                        .await;
                    break;
                }
                {
                    *shared.lock().await = Some(Arc::new(handle));
                }
                controller.inc_reconnects();
                set_status_clear_error(&tunnel_id, "running").await;
                update_tunnel_stats(&tunnel_id).await;
                backoff = 1;
                log::info!("SSH 隧道 {} 重连成功", tunnel_id);
                continue;
            }
            Err(e) => {
                set_last_error(&tunnel_id, e.to_string()).await;
                // 未知主机密钥需要用户在界面作出选择，后台重试无法自行恢复。
                if crate::commands::toolbox::ssh_hostkey::needs_user_confirmation(&e.to_string()) {
                    controller.stop();
                    break;
                }
                log::warn!(
                    "SSH 隧道 {} 重连失败: {}（{}s 后重试）",
                    tunnel_id,
                    e,
                    backoff
                );
            }
        }

        // ---- 退避（可被停止/触发打断）----
        tokio::select! {
            _ = sleep(Duration::from_secs(backoff)) => {}
            _ = controller.wait_reconnect_signal() => {}
        }
        backoff = (backoff * 2).min(max_backoff);
    }

    // 退出清理：断开当前句柄
    let cur = {
        let mut g = shared.lock().await;
        g.take()
    };
    if let Some(h) = cur {
        let _ = h
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }

    unregister(&tunnel_id, &controller).await;
    log::info!("SSH 隧道 {} 监督任务退出", tunnel_id);
}

// 只有当前控制器可以注销，不能覆盖用户在同一个端口上刚重启的隧道。
pub(super) async fn unregister(tunnel_id: &str, controller: &Arc<SshTunnelController>) {
    // 先等监听器释放端口，编辑保存后可立即在原端口重新启动。
    if let Some(task) = controller.listener_task.lock().await.take() {
        if let Err(e) = task.await {
            log::warn!("SSH 隧道监听任务退出异常：{e}");
        }
    }
    let mut controllers = SSH_CONTROLLERS.lock().await;
    if controllers
        .get(tunnel_id)
        .is_some_and(|c| Arc::ptr_eq(c, controller))
    {
        set_status(tunnel_id, "stopped").await;
        controllers.remove(tunnel_id);
    }
}

/// 探测 SSH 会话是否存活（与 reverse_tunnel 对齐）：
/// 依靠 russh 内置 keepalive 维护底层心跳并检测死连接，这里只查 `is_closed()`，
/// 避免每 5s 主动打开无用 session 通道（部分仅允许转发的服务器会拒绝或误杀）。
async fn is_session_alive(h: &client::Handle<SshClient>) -> bool {
    !h.is_closed()
}

async fn set_status(tunnel_id: &str, status: &str) {
    let mut tunnels = SSH_TUNNELS.lock().await;
    if let Some(t) = tunnels.get_mut(tunnel_id) {
        t.status = status.to_string();
    }
}

async fn set_status_clear_error(tunnel_id: &str, status: &str) {
    let mut tunnels = SSH_TUNNELS.lock().await;
    if let Some(t) = tunnels.get_mut(tunnel_id) {
        t.status = status.to_string();
        t.last_error = None;
    }
}

async fn set_last_error(tunnel_id: &str, err: String) {
    let mut tunnels = SSH_TUNNELS.lock().await;
    if let Some(t) = tunnels.get_mut(tunnel_id) {
        t.last_error = Some(err);
    }
}

pub(super) async fn update_tunnel_stats(tunnel_id: &str) {
    let stats = {
        let controllers = SSH_CONTROLLERS.lock().await;
        controllers
            .get(tunnel_id)
            .map(|c| (c.get_stats(), c.get_reconnects()))
    };

    if let Some(((connections, bytes_in, bytes_out), reconnects)) = stats {
        let mut tunnels = SSH_TUNNELS.lock().await;
        if let Some(t) = tunnels.get_mut(tunnel_id) {
            t.connections = connections;
            t.bytes_in = bytes_in;
            t.bytes_out = bytes_out;
            t.reconnects = reconnects;
        }
    }
}

#[cfg(test)]
mod tests;
