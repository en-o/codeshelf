// 仅支持 SOCKS5 无认证 CONNECT。只把通过规则校验的域名交给 SSH 服务端解析。
use super::super::{ssh_tunnel::SshClient, tunnel_io::copy_counted};
use super::{rules, runtime::Session};
use crate::error::{AppError, AppResult};
use russh::client;
use std::{io, net::SocketAddr, sync::atomic::Ordering::Relaxed, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::{timeout, Duration},
};

const TIMEOUT: Duration = Duration::from_secs(10);

async fn reply(socket: &mut TcpStream, code: u8) -> io::Result<()> {
    socket.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await
}

async fn negotiate(socket: &mut TcpStream) -> io::Result<Option<String>> {
    let mut header = [0u8; 2];
    socket.read_exact(&mut header).await?;
    let mut buf = [0u8; 255];
    let methods = &mut buf[..header[1] as usize];
    socket.read_exact(methods).await?;
    if header[0] != 5 || !methods.contains(&0) {
        socket.write_all(&[5, 255]).await?;
        return Ok(None);
    }
    socket.write_all(&[5, 0]).await?;

    let mut request = [0; 4];
    socket.read_exact(&mut request).await?;
    let len = match request[3] {
        1 => 4,
        3 => socket.read_u8().await? as usize,
        4 => 16,
        _ => {
            reply(socket, 8).await?;
            return Ok(None);
        }
    };
    let target = &mut buf[..len];
    socket.read_exact(target).await?;
    let port = socket.read_u16().await?;
    let code = match request {
        [5, 1, 0, 3] if port == 443 => {
            if let Ok(raw) = std::str::from_utf8(target) {
                if !raw.contains('%') {
                    if let Ok(host) = rules::hostname(raw) {
                        return Ok(Some(host));
                    }
                }
            }
            2
        }
        [5, 1, 0, 3] => 2,
        [5, 1, 0, _] => 8,
        [5, _, 0, _] => 7,
        _ => 1,
    };
    reply(socket, code).await?;
    Ok(None)
}

pub(super) async fn forward(
    mut socket: TcpStream,
    peer: SocketAddr,
    ssh: Arc<client::Handle<SshClient>>,
    session: Arc<Session>,
) -> AppResult<()> {
    // 下游提前关闭、无效握手或单个目标拒绝均只结束当前请求。
    let Ok(Ok(Some(host))) = timeout(TIMEOUT, negotiate(&mut socket)).await else {
        return Ok(());
    };
    let mut active = session.rules.subscribe();
    if !rules::allowed(&active.borrow(), &host) {
        let _ = reply(&mut socket, 2).await;
        return Ok(());
    }
    let open = ssh.channel_open_direct_tcpip(&host, 443, peer.ip().to_string(), peer.port() as u32);
    tokio::pin!(open);
    let mut stream = match timeout(TIMEOUT, &mut open).await {
        Ok(Ok(channel)) => channel.into_stream(),
        Ok(Err(error)) => {
            session.transfer_error(Some(format!(
                "SSH 无法建立目标连接，请检查转发权限和服务器网络：{error}"
            )));
            let _ = reply(&mut socket, 5).await;
            return Ok(());
        }
        Err(_) => {
            session.transfer_error(Some("SSH 连接目标超时".into()));
            let _ = reply(&mut socket, 4).await;
            drop(socket);
            // russh 无法撤销未确认的 open。回收迟到的通道，长期无响应才重建会话。
            if let Ok(channel) = timeout(Duration::from_secs(120), open)
                .await
                .map_err(|_| AppError::other("SSH 服务器未确认分流通道"))?
            {
                let _ = channel.close().await;
            }
            return Ok(());
        }
    };
    if !rules::allowed(&active.borrow_and_update(), &host) {
        let _ = reply(&mut socket, 2).await;
        return Ok(());
    }
    if reply(&mut socket, 0).await.is_err() {
        return Ok(());
    }
    session.transfer_error(None);
    session.connections.fetch_add(1, Relaxed);
    let (local_read, local_write) = socket.split();
    let (remote_read, remote_write) = tokio::io::split(&mut stream);
    let transfer = async {
        tokio::try_join!(
            copy_counted(local_read, remote_write, |n| {
                session.bytes_out.fetch_add(n, Relaxed);
            }),
            copy_counted(remote_read, local_write, |n| {
                session.bytes_in.fetch_add(n, Relaxed);
            }),
        )
    };
    tokio::pin!(transfer);
    // 规则撤销要同时结束浏览器复用的长连接。其他组仍允许该域名时继续传输。
    loop {
        tokio::select! {
            biased;
            changed = active.changed() => {
                if changed.is_err() || !rules::allowed(&active.borrow_and_update(), &host) {
                    break;
                }
            }
            result = &mut transfer => {
                if let Err(e) = result {
                    log::debug!("网络分流连接已中断：{e}");
                }
                break;
            }
        }
    }
    session.connections.fetch_sub(1, Relaxed);
    Ok(())
}
