// 本地端口在整个启动周期内只绑定一次。每次 SSH 连接独立持有转发任务，
// 断线先回收该会话的所有连接，再重连，避免旧任务使用新会话。
use crate::error::{AppError, AppResult};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Instant;

use super::super::tunnel_io::{copy_counted, disconnect};
use russh::client;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout, Duration};
use tokio_util::either::Either;
use tokio_util::sync::CancellationToken;

use super::super::ssh_auth::can_retry;
use super::super::SshTunnel;
use super::auth::connect_and_authenticate;
use super::tls::RemoteTls;
use super::{SshTunnelController, SSH_TUNNELS};

pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct Target {
    host: String,
    port: u16,
    tls: Option<RemoteTls>,
    open_timeout: Duration,
}

impl Target {
    pub fn new(tunnel: &SshTunnel) -> AppResult<Self> {
        Ok(Self {
            host: tunnel.remote_host.clone(),
            port: tunnel.remote_port,
            open_timeout: CONNECT_TIMEOUT,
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
        channel: Result<russh::Channel<client::Msg>, russh::Error>,
        start: Instant,
        mut report: Option<&mut String>,
    ) -> AppResult<impl AsyncRead + AsyncWrite + Unpin> {
        let channel = channel.map_err(|e| {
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

pub(super) async fn run_tunnel(
    tunnel: SshTunnel,
    controller: Arc<SshTunnelController>,
    started: &mut Option<oneshot::Sender<AppResult<()>>>,
) -> AppResult<()> {
    let target = Arc::new(Target::new(&tunnel)?);
    let addr = SocketAddr::from((
        super::super::listen_ip(tunnel.expose_lan),
        tunnel.local_port,
    ));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| AppError::other(format!("本机无法监听 {addr}，请检查端口占用或权限：{e}")))?;

    let mut backoff = 1;
    loop {
        let connect = connect_and_authenticate(&tunnel, &controller);
        tokio::pin!(connect);
        let connection = loop {
            tokio::select! {
                biased;
                _ = controller.stop.cancelled() => return Ok(()),
                result = &mut connect => break result,
                // 重连期间不要让新客户端在系统监听队列中无限等待。
                client = listener.accept(), if started.is_none() => { drop(client?); }
            }
        };
        let error = match connection {
            Ok((handle, _socket)) => {
                if started.is_none() {
                    controller.inc_reconnects();
                }
                publish(&tunnel.id, started, None).await;
                let since = Instant::now();
                let result =
                    run_tunnel_server(&listener, target.clone(), handle, &controller).await;
                if controller.is_stopped() {
                    return result;
                }
                if since.elapsed() >= Duration::from_secs(5) {
                    backoff = 1;
                }
                result
                    .err()
                    .unwrap_or_else(|| AppError::other("SSH 会话已断开"))
            }
            Err(e) => e,
        };
        if !tunnel.auto_reconnect || !can_retry(&error) {
            return Err(error);
        }
        publish(&tunnel.id, started, Some(error.to_string())).await;
        let wait = sleep(Duration::from_secs(backoff));
        tokio::pin!(wait);
        loop {
            tokio::select! {
                biased;
                _ = controller.stop.cancelled() => return Ok(()),
                _ = &mut wait => break,
                client = listener.accept() => { drop(client?); }
            }
        }
        backoff = (backoff * 2).min(30);
    }
}

async fn publish(
    id: &str,
    started: &mut Option<oneshot::Sender<AppResult<()>>>,
    err: Option<String>,
) {
    if let Some(t) = SSH_TUNNELS.lock().await.get_mut(id) {
        t.status = if err.is_some() {
            "reconnecting"
        } else {
            "running"
        }
        .into();
        t.last_error = err;
    }
    if let Some(ready) = started.take() {
        let _ = ready.send(Ok(()));
    }
}

/// 不主动开 session 探活，转发专用的 SSH 账号可能禁止 session。依赖 russh keepalive。
async fn run_tunnel_server(
    listener: &TcpListener,
    target: Arc<Target>,
    handle: client::Handle<impl client::Handler + 'static>,
    controller: &Arc<SshTunnelController>,
) -> AppResult<()> {
    let handle = Arc::new(handle);
    let stop = controller.stop.child_token();
    let mut connections = JoinSet::new();
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    let result = loop {
        if handle.is_closed() {
            break Ok(());
        }
        let (inbound, peer) = tokio::select! {
            biased;
            _ = stop.cancelled() => break Ok(()),
            _ = tick.tick() => continue,
            Some(done) = connections.join_next(), if !connections.is_empty() => {
                match done {
                    Ok(Ok(())) => continue,
                    Ok(Err(e)) => break Err(e),
                    Err(e) => break Err(AppError::internal(format!("转发任务异常：{e}"))),
                }
            }
            result = listener.accept(), if connections.len() < 64 => match result {
                Ok(pair) => pair,
                Err(e) => break Err(AppError::other(format!("本机监听失败：{e}"))),
            },
        };
        connections.spawn(handle_tunnel_connection(
            inbound,
            peer,
            handle.clone(),
            target.clone(),
            controller.clone(),
            stop.clone(),
        ));
    };
    stop.cancel();
    while let Some(done) = connections.join_next().await {
        if let Err(e) = done {
            log::warn!("SSH 隧道连接任务异常：{e}");
        }
    }
    // 所有持有句柄的子任务都已退出，可以等待 russh 会话真正结束。
    let handle = Arc::try_unwrap(handle).map_err(|_| AppError::internal("SSH 句柄仍被占用"))?;
    disconnect(handle).await?;
    result
}

async fn handle_tunnel_connection(
    mut inbound: TcpStream,
    peer: SocketAddr,
    handle: Arc<client::Handle<impl client::Handler>>,
    target: Arc<Target>,
    controller: Arc<SshTunnelController>,
    stop: CancellationToken,
) -> AppResult<()> {
    let mut probe = controller.take_probe(peer).await;
    controller.inc_connections();
    let start = Instant::now();
    let open = handle.channel_open_direct_tcpip(
        target.host.as_str(),
        target.port as u32,
        peer.ip().to_string(),
        peer.port() as u32,
    );
    tokio::pin!(open);
    let mut timed_out = false;
    let result = tokio::select! {
        biased;
        _ = stop.cancelled() => Err(AppError::other("隧道已停止")),
        result = async {
            let channel = timeout(target.open_timeout, &mut open).await.map_err(|_| {
                timed_out = true;
                AppError::other(format!("连接目标 {}:{} 超时（{} 秒）", target.host, target.port, target.open_timeout.as_secs()))
            })?;
            let mut stream = target.connect(channel, start, probe.as_mut().map(|p| &mut p.output)).await?;
            if probe.is_none() {
                let (ri, wi) = inbound.split();
                let (ro, wo) = tokio::io::split(&mut stream);
                tokio::try_join!(
                    copy_counted(ri, wo, |n| controller.add_bytes_out(n)),
                    copy_counted(ro, wi, |n| controller.add_bytes_in(n)),
                )?;
            }
            Ok(())
        } => result,
    };
    drop(inbound);
    controller.dec_connections();
    if let Some(probe) = probe {
        probe.finish(result);
    } else if let Err(e) = result {
        log::debug!("SSH 隧道连接错误 {peer}: {e}");
    }

    if timed_out {
        // SSH 无法撤销尚未确认的 open。先向本地报超时，再由原任务等待并关闭
        // 迟到的通道；这段等待同样受 64 并发限制，停止或断线立即取消。
        tokio::select! {
            _ = stop.cancelled() => {}
            result = timeout(Duration::from_secs(120), async {
                if let Ok(channel) = open.await {
                    let _ = channel.close().await;
                }
            }) => result.map_err(|_| AppError::other("SSH 服务器未确认转发通道，正在关闭会话"))?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
