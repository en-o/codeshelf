// 每次 SSH 会话单独申请远端端口，所有回调都归该会话所有。
use russh::client;
use std::sync::Arc;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout, Duration, Instant};

use super::super::ssh_auth::can_retry;
use super::super::tunnel_io::{copy_counted, disconnect};
use super::auth::connect_and_authenticate;
use super::{ReverseClient, ReverseTunnel, ReverseTunnelController, REVERSE_TUNNELS};
use crate::error::{AppError, AppResult};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_FORWARDS: usize = 64;

impl client::Handler for ReverseClient {
    type Error = crate::error::AppError;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::ssh_key::PublicKey,
    ) -> Result<bool, Self::Error> {
        crate::commands::toolbox::ssh_hostkey::accept_server_key(
            &self.ssh_host,
            self.ssh_port,
            server_public_key,
        )
    }

    // russh 进入回调前已确认通道。拒绝必须显式发送 CLOSE，直接丢弃 Channel 不会发送。
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        _connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        {
            let mut tasks = self.controller.forwards.lock().unwrap();
            if self.session_stop.is_cancelled() || connected_port != self.remote_port as u32 {
                session.close(channel.id())?;
                return Ok(());
            }
            while let Some(done) = tasks.try_join_next() {
                if let Err(e) = done {
                    log::warn!("内网穿透转发任务异常：{e}");
                }
            }
            if tasks.len() < MAX_FORWARDS {
                let client = self.clone();
                tasks.spawn(async move {
                    client.run_forward(channel).await;
                });
                return Ok(());
            }
        }
        session.close(channel.id())?;
        self.report(Some(format!(
            "本机转发已达 {MAX_FORWARDS} 个并发连接，已拒绝新请求"
        )))
        .await;
        Ok(())
    }
}

impl ReverseClient {
    async fn report(&self, error: Option<String>) {
        let mut tunnels = REVERSE_TUNNELS.lock().await;
        if let Some(t) = tunnels.get_mut(&self.tunnel_id) {
            if !self.session_stop.is_cancelled() && t.status == "running" {
                t.last_error = error;
            }
        }
    }

    async fn run_forward(&self, channel: russh::Channel<client::Msg>) {
        // 立即转换，保证本地连接失败、超时、停机和对拷出错时 Drop 都会关闭通道。
        let mut stream = channel.into_stream();
        let addr = (self.local_host.as_str(), self.local_port);
        let connection = tokio::select! {
            biased;
            _ = self.session_stop.cancelled() => return,
            result = timeout(CONNECT_TIMEOUT, tokio::net::TcpStream::connect(addr)) => result,
        };
        let mut local = match connection {
            Ok(Ok(local)) => local,
            err => {
                drop(stream);
                let cause = match err {
                    Ok(Err(e)) => e.to_string(),
                    _ => "超时（10 秒）".into(),
                };
                self.report(Some(format!(
                    "连接本地服务 {}:{} 失败：{cause}",
                    addr.0, addr.1
                )))
                .await;
                return;
            }
        };
        match local.peer_addr() {
            Ok(peer) if super::super::network_routing::is_proxy_endpoint(peer) => {
                self.report(Some("不能通过内网穿透共享网络分流的 SOCKS5 端口".into()))
                    .await;
                return;
            }
            Err(e) => {
                self.report(Some(format!("无法确认本地服务地址：{e}")))
                    .await;
                return;
            }
            _ => {}
        }
        self.report(None).await;
        let (cr, cw) = tokio::io::split(&mut stream);
        let (lr, lw) = local.split();
        self.controller.inc_connections();
        let result = tokio::select! {
            biased;
            _ = self.session_stop.cancelled() => Ok(((), ())),
            result = async {
                tokio::try_join!(
                    copy_counted(cr, lw, |n| self.controller.add_bytes_in(n)),
                    copy_counted(lr, cw, |n| self.controller.add_bytes_out(n)),
                )
            } => result,
        };
        self.controller.dec_connections();
        if let Err(e) = result {
            self.report(Some(format!("本地服务转发中断：{e}"))).await;
        }
    }
}

pub(super) async fn run_tunnel(
    tunnel: ReverseTunnel,
    controller: Arc<ReverseTunnelController>,
    started: &mut Option<oneshot::Sender<AppResult<()>>>,
) -> AppResult<()> {
    let mut backoff = 1;
    loop {
        let session_stop = controller.stop.child_token();
        let connected = tokio::select! {
            biased;
            _ = controller.stop.cancelled() => return Ok(()),
            result = connect_and_authenticate(&tunnel, controller.clone(), session_stop.clone()) => result,
        };
        let result = match connected {
            Ok((handle, _socket)) => {
                let since = Instant::now();
                let result = run_session(&tunnel, &controller, handle, started).await;
                if since.elapsed() >= Duration::from_secs(5) {
                    backoff = 1;
                }
                result
            }
            Err(e) => Err(e),
        };
        // 先阻止旧会话继续登记任务，再取走并等待所有转发，重连时不保留旧的本地连接。
        session_stop.cancel();
        let mut tasks = std::mem::take(&mut *controller.forwards.lock().unwrap());
        while let Some(done) = tasks.join_next().await {
            if let Err(e) = done {
                log::warn!("内网穿透任务退出异常：{e}");
            }
        }
        let Err(error) = result else {
            return Ok(());
        };
        if controller.is_stopped() || !tunnel.auto_reconnect || !can_retry(&error) {
            return Err(error);
        }
        publish(&tunnel.id, started, Some(error.to_string())).await;
        tokio::select! {
            _ = controller.stop.cancelled() => return Ok(()),
            _ = sleep(Duration::from_secs(backoff)) => {}
        }
        backoff = (backoff * 2).min(30);
    }
}

async fn publish(
    id: &str,
    started: &mut Option<oneshot::Sender<AppResult<()>>>,
    err: Option<String>,
) {
    if let Some(t) = REVERSE_TUNNELS.lock().await.get_mut(id) {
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

async fn run_session(
    tunnel: &ReverseTunnel,
    controller: &ReverseTunnelController,
    mut handle: client::Handle<ReverseClient>,
    started: &mut Option<oneshot::Sender<AppResult<()>>>,
) -> AppResult<()> {
    if controller.is_stopped() {
        return disconnect(handle).await;
    }
    let addr = tunnel.remote_bind_addr.as_str();
    let port = tunnel.remote_port as u32;
    let request = tokio::select! {
        biased;
        _ = controller.stop.cancelled() => None,
        result = timeout(CONNECT_TIMEOUT, handle.tcpip_forward(addr, port)) => Some(result),
    };
    let result = match request {
        Some(Ok(Ok(_))) => {
            if started.is_none() {
                controller.inc_reconnects();
            }
            publish(&tunnel.id, started, None).await;
            tokio::select! {
                biased;
                _ = controller.stop.cancelled() => release(&handle, addr, port, CANCEL_TIMEOUT).await,
                ended = &mut handle => {
                    return ended.and(Err(AppError::other("SSH 会话已断开")));
                }
            }
        }
        Some(Ok(Err(russh::Error::RequestDenied))) => Err(AppError::SshPermanent(format!(
            "SSH 服务器拒绝监听 {addr}:{port}，请检查服务器端口占用和远程转发权限"
        ))),
        Some(Ok(Err(e))) => Err(e.into()),
        // 申请可能已被处理但确认尚在途中，按发送顺序撤销同一地址和端口。
        None => release(&handle, addr, port, CANCEL_TIMEOUT).await,
        Some(Err(_)) => {
            release(&handle, addr, port, CANCEL_TIMEOUT)
                .await
                .and(Err(AppError::other(format!(
                    "SSH 服务器申请监听 {addr}:{port} 超时"
                ))))
        }
    };
    let closed = disconnect(handle).await;
    result.and(closed)
}

async fn release(
    handle: &client::Handle<impl client::Handler>,
    addr: &str,
    port: u32,
    deadline: Duration,
) -> AppResult<()> {
    let reason = match timeout(deadline, handle.cancel_tcpip_forward(addr, port)).await {
        Ok(Ok(())) => return Ok(()),
        Ok(Err(e)) => e.to_string(),
        Err(_) => "等待撤销超时".into(),
    };
    // 申请超时后也会走撤销。未确认释放时需人工核实，避免自动重连抢占同一端口。
    Err(AppError::SshPermanent(format!(
        "SSH 服务器 {addr}:{port} 未确认释放：{reason}，请核实端口状态后再启动"
    )))
}

#[cfg(test)]
mod tests;
