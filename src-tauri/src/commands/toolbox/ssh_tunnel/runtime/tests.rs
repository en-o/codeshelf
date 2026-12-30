// 只监听动态分配的回环端口。SSH 两端用内存流互连，目标由服务端桩在通道内响应，
// 不调用本机 SSH、DNS、代理或任何已配置的隧道。
use super::*;
use crate::commands::toolbox::SshTunnelInput;
use russh::{keys, server};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Notify;
use tokio_rustls::rustls::{
    pki_types::PrivatePkcs8KeyDer, ClientConfig, RootCertStore, ServerConfig,
};
use tokio_rustls::{TlsAcceptor, TlsConnector};

const LEGACY: &str = r#"{
    "name":"local","id":"mock","localPort":12345,"remoteHost":"cache.test","remotePort":6379,
    "sshHost":"jump.test","auth":{"type":"sshConfig","hostAlias":"stub"},"createdAt":"2026"
}"#;

#[test]
fn old_files_and_input_default_to_tcp() {
    let mut t: SshTunnel = serde_json::from_str(LEGACY).unwrap();
    let input: SshTunnelInput = serde_json::from_str(LEGACY).unwrap();
    assert!(!input.remote_tls && input.remote_tls_sni.is_none());
    assert!(Target::new(&t).unwrap().tls.is_none());
    t.remote_tls = true;
    t.remote_tls_sni = Some("server.test".into());
    let saved = serde_json::to_value(&t).unwrap();
    assert_eq!(saved["remoteTls"], true);
    assert_eq!(saved["remoteTlsSni"], "server.test");
    let input: SshTunnelInput = serde_json::from_value(saved).unwrap();
    assert!(input.remote_tls);
    assert_eq!(input.remote_tls_sni, t.remote_tls_sni);
}

#[test]
fn tls_name_defaults_to_host_and_rejects_urls() {
    use super::super::tls::server_name;
    assert_eq!(
        server_name("cache.test", Some(" ")).unwrap().to_str(),
        "cache.test"
    );
    assert_eq!(
        server_name("127.0.0.1", Some("cache.test"))
            .unwrap()
            .to_str(),
        "cache.test"
    );
    assert!(server_name("cache.test", Some("https://cache.test:443")).is_err());
}

struct TestClient(keys::PublicKey);
impl client::Handler for TestClient {
    type Error = russh::Error;
    async fn check_server_key(&mut self, key: &keys::PublicKey) -> Result<bool, Self::Error> {
        Ok(key == &self.0)
    }
}

struct TestServer(TlsAcceptor, Arc<Notify>);
impl server::Handler for TestServer {
    type Error = russh::Error;

    async fn auth_none(&mut self, _: &str) -> Result<server::Auth, Self::Error> {
        Ok(server::Auth::Accept)
    }

    async fn channel_close(
        &mut self,
        _: russh::ChannelId,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.1.notify_one();
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: russh::Channel<server::Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        if port == 6381 {
            sleep(Duration::from_millis(90)).await;
            return Ok(true);
        }
        if port == 6382 {
            tokio::spawn(async move {
                let mut stream = channel.into_stream();
                let mut request = Vec::new();
                stream.read_to_end(&mut request).await.unwrap();
                stream.write_all(&request).await.unwrap();
                stream.shutdown().await.unwrap();
            });
            return Ok(true);
        }
        if host != "cache.test" || !matches!(port, 6379 | 6380) {
            return Ok(false);
        }
        let tls = self.0.clone();
        tokio::spawn(async move {
            let stream = channel.into_stream();
            if port == 6379 {
                if let Ok(stream) = tls.accept(stream).await {
                    if stream.get_ref().1.server_name() == Some("cache.test") {
                        respond(stream).await;
                    }
                }
            } else {
                respond(stream).await;
            }
        });
        Ok(true)
    }
}

async fn respond(mut stream: impl AsyncRead + AsyncWrite + Unpin) {
    for (request, response) in [
        ("PING\r\n", "+PONG\r\n"),
        ("SCAN 0\r\n", "*2\r\n$1\r\n0\r\n*1\r\n$3\r\nkey\r\n"),
    ] {
        let mut buf = vec![0; request.len()];
        if stream.read_exact(&mut buf).await.is_err() || buf != request.as_bytes() {
            return;
        }
        stream.write_all(response.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
    }
    let _ = stream.shutdown().await;
}

async fn start_local(
    port: u16,
    name: Option<&str>,
) -> (Arc<SshTunnelController>, SocketAddr, Arc<Notify>) {
    let cert = rcgen::generate_simple_self_signed(vec!["cache.test".into()]).unwrap();
    let key = PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let mut roots = RootCertStore::empty();
    roots.add(cert.cert.der().clone()).unwrap();
    let server_tls = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert.cert.der().clone()], key.into())
        .unwrap();
    let closed = Arc::new(Notify::new());
    let server = TestServer(TlsAcceptor::from(Arc::new(server_tls)), closed.clone());
    let host_key =
        keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[1; 32]));
    let client = TestClient(host_key.public_key().clone());
    let cfg = server::Config {
        keys: vec![host_key],
        ..Default::default()
    };
    let (a, b) = tokio::io::duplex(65536);
    tokio::spawn(async move {
        server::run_stream(Arc::new(cfg), a, server)
            .await
            .unwrap()
            .await
    });
    let mut handle = client::connect_stream(Default::default(), b, client)
        .await
        .unwrap();
    assert!(handle.authenticate_none("stub").await.unwrap().success());

    let mut tunnel: SshTunnel = serde_json::from_str(LEGACY).unwrap();
    tunnel.remote_port = port;
    tunnel.remote_tls = name.is_some();
    tunnel.remote_tls_sni = name.map(str::to_owned);
    let mut target = Target::new(&tunnel).unwrap();
    if port == 6381 {
        target.open_timeout = Duration::from_millis(35);
    }
    if let Some(tls) = &mut target.tls {
        // 信任范围限定在本次用例的临时证书，不读写系统钥匙串。
        tls.connector = TlsConnector::from(Arc::new(
            ClientConfig::builder()
                .with_root_certificates(roots)
                .with_no_client_auth(),
        ));
    }
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let ctrl = Arc::new(SshTunnelController::new());
    let task_ctrl = ctrl.clone();
    *ctrl.task.lock().await = Some(tokio::spawn(async move {
        run_tunnel_server(&listener, Arc::new(target), handle, &task_ctrl).await
    }));
    (ctrl, addr, closed)
}

async fn stop(ctrl: &SshTunnelController) {
    ctrl.stop();
    timeout(
        Duration::from_secs(2),
        ctrl.task.lock().await.take().unwrap(),
    )
    .await
    .unwrap()
    .unwrap()
    .unwrap();
    assert_eq!(ctrl.get_stats().0, 0);
}

#[tokio::test]
async fn plain_client_can_ping_and_scan_through_tcp_and_tls() {
    for (port, name) in [(6380, None), (6379, Some(""))] {
        let (ctrl, addr, _) = start_local(port, name).await;
        let mut output = String::new();
        let check = ctrl.probe(addr.port(), &mut output);
        let query = async {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            stream.write_all(b"PING\r\n").await.unwrap();
            let mut pong = [0; 7];
            stream.read_exact(&mut pong).await.unwrap();
            assert_eq!(&pong, b"+PONG\r\n");
            stream.write_all(b"SCAN 0\r\n").await.unwrap();
            let mut reply = String::new();
            stream.read_to_string(&mut reply).await.unwrap();
            assert_eq!(reply, "*2\r\n$1\r\n0\r\n*1\r\n$3\r\nkey\r\n");
        };
        let (result, ()) = timeout(Duration::from_secs(5), async { tokio::join!(check, query) })
            .await
            .unwrap();
        assert!(result.unwrap(), "{output}");
        assert!(output.contains("远端 TCP"));
        assert_eq!(output.contains("证书校验通过"), name.is_some());
        // 模拟数据库连接池仍保持一个空闲连接的情况。
        let mut idle = TcpStream::connect(addr).await.unwrap();
        idle.write_all(b"PING\r\n").await.unwrap();
        let mut pong = [0; 7];
        timeout(Duration::from_secs(5), idle.read_exact(&mut pong))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&pong, b"+PONG\r\n");
        stop(&ctrl).await;
        TcpListener::bind(addr).await.unwrap();
    }
}

#[tokio::test]
async fn tcp_alone_cannot_speak_to_a_tls_only_service() {
    let (ctrl, addr, _) = start_local(6379, None).await;
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(b"PING\r\n").await.unwrap();
    let mut reply = Vec::new();
    timeout(Duration::from_secs(5), stream.read_to_end(&mut reply))
        .await
        .unwrap()
        .unwrap();
    assert!(!reply.starts_with(b"+PONG"));
    stop(&ctrl).await;
}

#[tokio::test]
async fn local_listener_cannot_mask_channel_or_certificate_failure() {
    for (port, name, expected) in [
        (6399, None, "SSH"),
        (6379, Some("wrong.test"), "TLS 握手失败"),
    ] {
        let (ctrl, addr, _) = start_local(port, name).await;
        let mut output = String::new();
        assert!(
            !ctrl.probe(addr.port(), &mut output).await.unwrap(),
            "{output}"
        );
        assert!(
            output.contains("本地监听") && output.contains(expected),
            "{output}"
        );
        assert_eq!(output.contains("远端 TCP"), name.is_some());
        stop(&ctrl).await;
    }
}

#[tokio::test]
async fn delayed_channel_confirmation_is_closed_even_after_timeout() {
    let (ctrl, addr, closed) = start_local(6381, None).await;
    for _ in 0..3 {
        let mut output = String::new();
        assert!(!ctrl.probe(addr.port(), &mut output).await.unwrap());
        assert!(output.contains("超时"), "{output}");
        assert_eq!(ctrl.get_stats().0, 0);
        timeout(Duration::from_secs(1), closed.notified())
            .await
            .unwrap();
    }
    stop(&ctrl).await;
}

#[tokio::test]
async fn client_half_close_still_receives_response() {
    let (ctrl, addr, _) = start_local(6382, None).await;
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(b"reply only after EOF").await.unwrap();
    stream.shutdown().await.unwrap();
    let mut response = Vec::new();
    timeout(Duration::from_secs(2), stream.read_to_end(&mut response))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response, b"reply only after EOF");
    stop(&ctrl).await;
}

#[tokio::test]
async fn local_port_conflict_fails_before_ssh_and_does_not_touch_existing_listener() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let mut tunnel: SshTunnel = serde_json::from_str(LEGACY).unwrap();
    tunnel.local_port = addr.port();
    tunnel.ssh_host = "127.0.0.1".into();
    tunnel.ssh_port = addr.port();
    let err = run_tunnel(tunnel, Arc::new(SshTunnelController::new()), &mut None)
        .await
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("本机") && err.contains(&addr.to_string()),
        "{err}"
    );
    let client = TcpStream::connect(addr).await.unwrap();
    let (_, peer) = listener.accept().await.unwrap();
    assert_eq!(peer, client.local_addr().unwrap());
}
