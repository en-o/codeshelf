// 两端仅用本机动态回环端口。SSH 桩只记录监听申请，绝不按申请地址真正开放端口。
use super::*;
use crate::commands::toolbox::ssh_hostkey::known_hosts_path;
use russh::{keys, server, Channel, ChannelMsg};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Semaphore};
use tokio::task::JoinHandle;

const PORT: u32 = 4123;
const LIMIT: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct Stub {
    policy: &'static str,
    requests: mpsc::UnboundedSender<(String, String)>,
    cancellations: mpsc::UnboundedSender<String>,
    release: Arc<Semaphore>,
}

impl server::Handler for Stub {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        assert_eq!(user, "stub");
        assert!(password == "mock-only");
        Ok(server::Auth::Accept)
    }

    async fn tcpip_forward(
        &mut self,
        address: &str,
        port: &mut u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        assert_eq!(*port, PORT);
        let effective = match self.policy {
            "no" => "127.0.0.1",
            "yes" => "0.0.0.0",
            "clientspecified" | "delayed" => address,
            "reject" => return Ok(false),
            _ => unreachable!(),
        };
        self.requests
            .send((address.into(), effective.into()))
            .unwrap();
        if self.policy == "delayed" {
            self.release.acquire().await.unwrap().forget();
        }
        Ok(true)
    }

    async fn cancel_tcpip_forward(
        &mut self,
        address: &str,
        port: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        assert_eq!(port, PORT);
        self.cancellations.send(address.to_owned()).unwrap();
        self.release.acquire().await.unwrap().forget();
        Ok(true)
    }
}

struct Fixture {
    stub: Stub,
    listener: TcpListener,
    config: Arc<server::Config>,
    tunnel: ReverseTunnel,
    requests: mpsc::UnboundedReceiver<(String, String)>,
    cancellations: mpsc::UnboundedReceiver<String>,
}

impl Fixture {
    async fn new(policy: &'static str, bind: &str, local_port: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ssh_port = listener.local_addr().unwrap().port();
        let key =
            keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[7; 32]));
        let path = known_hosts_path(ssh_port).unwrap();
        keys::known_hosts::learn_known_hosts_path("127.0.0.1", ssh_port, key.public_key(), &path)
            .unwrap();
        let tunnel = serde_json::from_value(serde_json::json!({
            "id":format!("stub-{ssh_port}"), "name":"test", "createdAt":"test",
            "localHost":"127.0.0.1", "localPort":local_port, "remoteBindAddr":bind, "remotePort":PORT,
            "sshHost":"127.0.0.1", "sshPort":ssh_port, "sshUser":"stub",
            "auth":{"type":"password", "password":"mock-only"}
        })).unwrap();
        let (requests_tx, requests) = mpsc::unbounded_channel();
        let (cancel_tx, cancellations) = mpsc::unbounded_channel();
        Self {
            stub: Stub {
                policy,
                requests: requests_tx,
                cancellations: cancel_tx,
                release: Arc::new(Semaphore::new(0)),
            },
            listener,
            config: Arc::new(server::Config {
                keys: vec![key],
                ..Default::default()
            }),
            tunnel,
            requests,
            cancellations,
        }
    }

    async fn accept(&self) -> server::Handle {
        let (stream, _) = timeout(LIMIT, self.listener.accept())
            .await
            .unwrap()
            .unwrap();
        let session = server::run_stream(self.config.clone(), stream, self.stub.clone())
            .await
            .unwrap();
        let handle = session.handle();
        tokio::spawn(session);
        handle
    }

    async fn start(
        &self,
    ) -> (
        Arc<ReverseTunnelController>,
        JoinHandle<AppResult<()>>,
        server::Handle,
    ) {
        let ctrl = Arc::new(ReverseTunnelController::new());
        let task_ctrl = ctrl.clone();
        let tunnel = self.tunnel.clone();
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(async move { run_tunnel(tunnel, task_ctrl, &mut Some(tx)).await });
        let handle = self.accept().await;
        let ready = timeout(LIMIT, rx).await.unwrap();
        if self.stub.policy == "reject" {
            assert!(ready.is_err());
        } else {
            ready.unwrap().unwrap();
        }
        (ctrl, task, handle)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_file(known_hosts_path(self.tunnel.ssh_port).unwrap()).unwrap();
    }
}

#[tokio::test]
async fn release_uses_requested_scope_and_waits_for_server_ack_before_restart() {
    for (policy, request, effective) in [
        ("no", "0.0.0.0", "127.0.0.1"),
        ("yes", "127.0.0.1", "0.0.0.0"),
        ("clientspecified", "127.0.0.1", "127.0.0.1"),
    ] {
        let mut mock = Fixture::new(policy, request, 0).await;
        for _ in 0..2 {
            let (ctrl, task, _) = mock.start().await;
            assert_eq!(
                mock.requests.try_recv().unwrap(),
                (request.into(), effective.into())
            );
            ctrl.stop();
            let cancelled = timeout(LIMIT, mock.cancellations.recv())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(cancelled, request);
            sleep(Duration::from_millis(85)).await;
            assert!(!task.is_finished(), "撤销得到确认前不能报告已停止");
            mock.stub.release.add_permits(1);
            timeout(LIMIT, task).await.unwrap().unwrap().unwrap();
        }
    }
}

#[tokio::test]
async fn denied_forward_is_terminal_and_unconfirmed_release_is_an_error() {
    let mock = Fixture::new("reject", "127.0.0.1", 0).await;
    let (_, task, _) = mock.start().await;
    let err = timeout(LIMIT, task).await.unwrap().unwrap().unwrap_err();
    assert!(!can_retry(&err));
    assert!(err
        .to_string()
        .contains("SSH 服务器拒绝监听 127.0.0.1:4123"));

    let mock = Fixture::new("clientspecified", "127.0.0.1", 0).await;
    let (ctrl, task, _) = mock.start().await;
    ctrl.stop();
    let err = timeout(LIMIT, task).await.unwrap().unwrap().unwrap_err();
    assert!(err.to_string().contains("未确认释放"), "{err}");
    assert!(!can_retry(&err));
    mock.stub.release.add_permits(1);
}

async fn callback(ssh: &server::Handle) -> Channel<server::Msg> {
    timeout(
        LIMIT,
        ssh.channel_open_forwarded_tcpip("127.0.0.1", PORT, "127.0.0.1", 1000),
    )
    .await
    .unwrap()
    .unwrap()
}

async fn expect_closed(mut channel: Channel<server::Msg>, deadline: Duration) {
    timeout(deadline, async {
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Close) => break,
                Some(_) => continue,
                None => panic!("未收到通道关闭确认"),
            }
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn offline_service_and_full_capacity_close_channels_then_recover() {
    // 先只绑定不监听，确保离线端口不可能被其他进程复用。
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let local_port = socket.local_addr().unwrap().port();
    let mock = Fixture::new("clientspecified", "127.0.0.1", local_port).await;
    let (ctrl, task, ssh) = mock.start().await;
    // 部分系统对仅绑定未监听的端口不立即返回 ECONNREFUSED，会走 TCP 连接超时。
    expect_closed(
        callback(&ssh).await,
        CONNECT_TIMEOUT + Duration::from_secs(1),
    )
    .await;
    assert_eq!(ctrl.get_stats().0, 0);

    let local = socket.listen(128).unwrap();
    let mut held = Vec::new();
    for _ in 0..64 {
        let ch = callback(&ssh).await;
        let (stream, _) = timeout(LIMIT, local.accept()).await.unwrap().unwrap();
        held.push((ch, stream));
    }
    expect_closed(callback(&ssh).await, LIMIT).await;
    assert_eq!(ctrl.get_stats().0, 64);
    let (channel, socket) = held.pop().unwrap();
    channel.eof().await.unwrap();
    drop(socket);
    expect_closed(channel, LIMIT).await;
    assert_eq!(ctrl.get_stats().0, 63);
    let mut remote = callback(&ssh).await.into_stream();
    let (mut stream, _) = timeout(LIMIT, local.accept()).await.unwrap().unwrap();
    timeout(LIMIT, async {
        remote.write_all(b"request").await.unwrap();
        remote.shutdown().await.unwrap();
        let mut request = Vec::new();
        stream.read_to_end(&mut request).await.unwrap();
        assert_eq!(request, b"request");
        stream.write_all(b"ok").await.unwrap();
        stream.shutdown().await.unwrap();
        let mut reply = Vec::new();
        remote.read_to_end(&mut reply).await.unwrap();
        assert_eq!(reply, b"ok");
    })
    .await
    .unwrap();

    mock.stub.release.add_permits(1);
    ctrl.stop();
    timeout(LIMIT, task).await.unwrap().unwrap().unwrap();
    assert_eq!(ctrl.get_stats(), (0, 7, 2));
    assert!(ctrl.forwards.lock().unwrap().is_empty());
    for (_, mut local) in held {
        assert_eq!(
            timeout(LIMIT, local.read(&mut [0])).await.unwrap().unwrap(),
            0
        );
    }
}

#[tokio::test]
async fn disconnect_releases_local_connection_and_renews_forward() {
    let local = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut mock = Fixture::new(
        "clientspecified",
        "127.0.0.1",
        local.local_addr().unwrap().port(),
    )
    .await;
    let (ctrl, task, ssh) = mock.start().await;
    let first = mock.requests.try_recv().unwrap();
    let _channel = callback(&ssh).await;
    let (mut stream, _) = timeout(LIMIT, local.accept()).await.unwrap().unwrap();
    ssh.disconnect(
        russh::Disconnect::ByApplication,
        "mock outage".into(),
        "en".into(),
    )
    .await
    .unwrap();
    assert_eq!(
        timeout(LIMIT, stream.read(&mut [0]))
            .await
            .unwrap()
            .unwrap(),
        0
    );
    let _second = mock.accept().await;
    assert_eq!(
        timeout(LIMIT, mock.requests.recv()).await.unwrap().unwrap(),
        first
    );
    timeout(LIMIT, async {
        while ctrl.get_reconnects() != 1 {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    mock.stub.release.add_permits(1);
    ctrl.stop();
    timeout(LIMIT, task).await.unwrap().unwrap().unwrap();
    assert_eq!(ctrl.get_stats().0, 0);
}

#[tokio::test]
async fn stop_interrupts_a_callback_stalled_on_local_writes() {
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let local = socket.listen(8).unwrap();
    let mock = Fixture::new(
        "clientspecified",
        "127.0.0.1",
        local.local_addr().unwrap().port(),
    )
    .await;
    let (ctrl, task, ssh) = mock.start().await;
    let mut ch = callback(&ssh).await.into_stream();
    // 本地服务接受连接但永不读取。数据超过 TCP 接收/发送缓冲区后，写入会挂起。
    let (_unread, _) = timeout(LIMIT, local.accept()).await.unwrap().unwrap();
    let sender = tokio::spawn(async move {
        let buf = [1u8; 32 * 1024];
        while ch.write_all(&buf).await.is_ok() {}
    });
    timeout(LIMIT, async {
        loop {
            let count = ctrl.get_stats().1;
            sleep(Duration::from_millis(100)).await;
            if count > 0 && count == ctrl.get_stats().1 {
                break;
            }
        }
    })
    .await
    .unwrap();
    assert!(!sender.is_finished());
    mock.stub.release.add_permits(1);
    ctrl.stop();
    timeout(LIMIT, task).await.unwrap().unwrap().unwrap();
    assert_eq!(ctrl.get_stats().0, 0);
    sender.abort();
    let _ = sender.await;
}

#[tokio::test]
async fn stopping_while_request_pending_waits_for_the_cancellation_reply() {
    let mut mock = Fixture::new("delayed", "127.0.0.1", 0).await;
    let ctrl = Arc::new(ReverseTunnelController::new());
    let worker = ctrl.clone();
    let tunnel = mock.tunnel.clone();
    let (tx, rx) = oneshot::channel();
    let task = tokio::spawn(async move { run_tunnel(tunnel, worker, &mut Some(tx)).await });
    let _session = mock.accept().await;
    let (address, _) = timeout(LIMIT, mock.requests.recv()).await.unwrap().unwrap();
    ctrl.stop();
    mock.stub.release.add_permits(1);
    let cancelled = timeout(LIMIT, mock.cancellations.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cancelled, address);
    assert!(!task.is_finished());
    mock.stub.release.add_permits(1);
    timeout(LIMIT, task).await.unwrap().unwrap().unwrap();
    assert!(rx.await.is_err(), "取消时不能提前宣布已启动");
}
