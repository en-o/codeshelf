use crate::error::{AppError, AppResult};
use russh::client;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::{timeout, Duration};

/// disconnect 只排队发送 SSH 消息。还要等待会话循环退出，避免下一次启动复用旧资源。
pub(super) async fn disconnect(handle: client::Handle<impl client::Handler>) -> AppResult<()> {
    timeout(Duration::from_secs(3), async {
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        let _ = handle.await;
    })
    .await
    .map_err(|_| AppError::other("SSH 会话退出超时"))
}

/// 单向 EOF 只关闭另一端的写入方向，仍允许对端返回响应。
pub(super) async fn copy_counted(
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
