// SSH 桩只在动态回环端口握手。direct-tcpip 请求由桩在通道内应答，不解析目标，
// tcpip-forward 也不真正监听。known_hosts 和另外两项工具的文件均来自 cfg(test) 临时目录。
use super::{
    runtime::Runtime, RoutingAuth, RoutingConfig, RoutingDomain, RoutingServer, RoutingSite,
};
use crate::commands::toolbox::{
    reverse_tunnel as reverse, ssh_hostkey, ssh_tunnel as forward, tunnel_store,
};
use russh::{keys, server, Channel};
use std::{fs, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, Notify},
    time::{sleep, timeout},
};

const SECRET: &str = "routing-session-only";
const LIMIT: Duration = Duration::from_secs(12);

#[derive(Clone)]
struct Stub {
    opened: mpsc::UnboundedSender<(String, u32)>,
    release: Arc<Notify>,
}

impl server::Handler for Stub {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        match (user, password) {
            ("route", SECRET) | ("fixture", "mock-only") => Ok(server::Auth::Accept),
            _ => Ok(server::Auth::reject()),
        }
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<server::Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        self.opened.send((host.into(), port)).unwrap();
        if matches!(host, "denied.site.test" | "pending.test") {
            self.release.notified().await;
        }
        if host == "denied.site.test" {
            return Ok(false);
        }
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            while stream.read_exact(&mut [0; 4]).await.is_ok() {
                if stream.write_all(b"OK").await.is_err() {
                    break;
                }
            }
        });
        Ok(true)
    }

    async fn tcpip_forward(
        &mut self,
        addr: &str,
        port: &mut u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        Ok((addr, *port) == ("127.0.0.1", 9000))
    }

    async fn cancel_tcpip_forward(
        &mut self,
        _: &str,
        _: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

fn site(host: &str, include_subdomains: bool) -> RoutingSite {
    RoutingSite {
        id: host.into(),
        name: host.into(),
        enabled: true,
        domains: vec![RoutingDomain {
            host: host.into(),
            include_subdomains,
        }],
    }
}

async fn listen() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.unwrap()
}

struct Fixture {
    listener: TcpListener,
    ssh: Arc<server::Config>,
    stub: Stub,
    opened: mpsc::UnboundedReceiver<(String, u32)>,
    config: RoutingConfig,
    port: u16,
}

impl Fixture {
    async fn new() -> Self {
        let listener = listen().await;
        let ssh_port = listener.local_addr().unwrap().port();
        let key =
            keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[29; 32]));
        let port = listen().await.local_addr().unwrap().port();
        let (tx, opened) = mpsc::unbounded_channel();
        Self {
            listener,
            ssh: Arc::new(server::Config {
                keys: vec![key],
                auth_rejection_time: Duration::ZERO,
                ..Default::default()
            }),
            stub: Stub {
                opened: tx,
                release: Arc::new(Notify::new()),
            },
            opened,
            port,
            config: RoutingConfig {
                auto_pac: false,
                server: Some(RoutingServer {
                    ssh_host: "127.0.0.1".into(),
                    ssh_port,
                    ssh_user: "route".into(),
                    auth: RoutingAuth::Password,
                    local_port: port,
                }),
                sites: vec![site("site.test", true), site("login.test", false)],
            },
        }
    }

    async fn trusted() -> Self {
        let fixture = Self::new().await;
        let port = fixture.listener.local_addr().unwrap().port();
        keys::known_hosts::learn_known_hosts_path(
            "127.0.0.1",
            port,
            fixture.ssh.keys[0].public_key(),
            ssh_hostkey::known_hosts_path(port).unwrap(),
        )
        .unwrap();
        fixture
    }

    async fn accept(&self) -> server::Handle {
        let (socket, _) = self.listener.accept().await.unwrap();
        let session = server::run_stream(self.ssh.clone(), socket, self.stub.clone())
            .await
            .unwrap();
        let handle = session.handle();
        tokio::spawn(session);
        handle
    }

    async fn start(&self, rt: &mut Runtime) -> server::Handle {
        let ready = rt.start(&self.config, Some(SECRET.into())).unwrap();
        let handle = self.accept().await;
        ready.await.unwrap().unwrap();
        assert_eq!(rt.status().await.status, "running");
        handle
    }

    async fn request(&self, body: &[u8]) -> TcpStream {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
        stream.write_all(&[5, 2, 2, 0]).await.unwrap();
        let mut method = [0; 2];
        stream.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [5, 0]);
        stream.write_all(body).await.unwrap();
        stream
    }

    async fn connect(&self, host: &str) -> TcpStream {
        let mut socket = self.request(&domain(host, 443)).await;
        assert_eq!(reply(&mut socket).await, 0);
        socket
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let port = self.listener.local_addr().unwrap().port();
        let path = ssh_hostkey::known_hosts_path(port).unwrap();
        if path.exists() {
            fs::remove_file(path).unwrap();
        }
    }
}

fn domain(host: &str, port: u16) -> Vec<u8> {
    let mut request = vec![5, 1, 0, 3, host.len() as u8];
    request.extend_from_slice(host.as_bytes());
    request.extend_from_slice(&port.to_be_bytes());
    request
}

async fn reply(stream: &mut TcpStream) -> u8 {
    let mut response = [0; 10];
    stream.read_exact(&mut response).await.unwrap();
    assert_eq!(response[0], 5);
    assert_eq!(response[2..4], [0, 1]);
    response[1]
}

async fn ping(stream: &mut TcpStream) {
    stream.write_all(b"PING").await.unwrap();
    let mut buf = [0; 2];
    stream.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"OK");
}

#[tokio::test]
async fn socks_only_opens_allowed_domains_on_443_and_waits_for_ssh_confirmation() {
    timeout(LIMIT, async {
        let mut mock = Fixture::trusted().await;
        let mut rt = Runtime::default();
        mock.start(&mut rt).await;
        let mut socket = TcpStream::connect(("127.0.0.1", mock.port)).await.unwrap();
        socket.write_all(&[5, 1, 2]).await.unwrap();
        let mut method = [0; 2];
        socket.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [5, 255]);
        let mut bind = domain("site.test", 443);
        bind[1] = 2;
        let mut udp = domain("site.test", 443);
        udp[1] = 3;
        for invalid in [
            bind,
            udp,
            vec![5, 1, 0, 1, 127, 0, 0, 1, 1, 187],
            vec![
                5, 1, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 187,
            ],
            domain("site.test", 80),
            domain("127.0.0.1", 443),
            domain("mysite.test", 443),
            domain("img.login.test", 443),
            domain("x@site.test", 443),
            domain("x/site.test", 443),
            domain("x\0.site.test", 443),
        ] {
            let mut socket = mock.request(&invalid).await;
            assert_ne!(reply(&mut socket).await, 0);
        }
        assert!(mock.opened.try_recv().is_err());

        let mut denied = mock.request(&domain("denied.site.test", 443)).await;
        assert_eq!(
            mock.opened.recv().await.unwrap(),
            ("denied.site.test".into(), 443)
        );
        assert!(timeout(Duration::from_millis(50), denied.read_u8())
            .await
            .is_err());
        mock.stub.release.notify_one();
        assert_ne!(reply(&mut denied).await, 0);
        let mut video = mock.connect("media.site.test").await;
        assert_eq!(
            mock.opened.recv().await.unwrap(),
            ("media.site.test".into(), 443)
        );
        ping(&mut video).await;
        let status = rt.status().await;
        assert_eq!(
            (status.connections, status.bytes_out, status.bytes_in),
            (1, 4, 2)
        );
        rt.stop().await.unwrap();
        assert_eq!(video.read(&mut [0]).await.unwrap(), 0);
        let status = rt.status().await;
        assert_eq!(
            (status.connections, status.bytes_out, status.bytes_in),
            (0, 0, 0)
        );
        TcpListener::bind(("127.0.0.1", mock.port)).await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn rules_are_current_after_both_login_and_delayed_channel_confirmation() {
    timeout(LIMIT, async {
        let mut mock = Fixture::trusted().await;
        let mut rt = Runtime::default();
        let ready = rt.start(&mock.config, Some(SECRET.into())).unwrap();
        let (socket, _) = mock.listener.accept().await.unwrap();
        rt.update_sites(&[site("pending.test", false)]).await;
        let session = server::run_stream(mock.ssh.clone(), socket, mock.stub.clone())
            .await
            .unwrap();
        tokio::spawn(session);
        ready.await.unwrap().unwrap();
        let mut removed = mock.request(&domain("site.test", 443)).await;
        assert_ne!(reply(&mut removed).await, 0);

        let mut pending = mock.request(&domain("pending.test", 443)).await;
        assert_eq!(
            mock.opened.recv().await.unwrap(),
            ("pending.test".into(), 443)
        );
        // SSH 已收到转发请求但尚未确认。删掉全部规则后，迟到的成功不能再放行。
        rt.update_sites(&[]).await;
        mock.stub.release.notify_one();
        assert_ne!(reply(&mut pending).await, 0);
        assert_eq!(rt.status().await.connections, 0);
        rt.stop().await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn shared_rule_survives_edits_and_disconnect_reauthenticates_without_restoring_old_rules() {
    timeout(LIMIT, async {
        let mock = Fixture::trusted().await;
        let mut rt = Runtime::default();
        let ssh = mock.start(&mut rt).await;
        let mut home = mock.connect("site.test").await;
        let mut shared = mock.connect("img.site.test").await;
        let mut exact = site("img.site.test", false);
        let mut sites = mock.config.sites.clone();
        sites.push(exact.clone());
        rt.update_sites(&sites).await;
        sites[0].enabled = false;
        rt.update_sites(&sites).await;
        assert_eq!(home.read(&mut [0]).await.unwrap(), 0);
        ping(&mut shared).await;
        ssh.disconnect(
            russh::Disconnect::ByApplication,
            "outage".into(),
            "en".into(),
        )
        .await
        .unwrap();
        assert_eq!(shared.read(&mut [0]).await.unwrap(), 0);
        let (socket, _) = mock.listener.accept().await.unwrap();
        assert_eq!(rt.status().await.status, "reconnecting");
        assert!(TcpListener::bind(("127.0.0.1", mock.port)).await.is_err());
        // 第一次重连在密码认证期间再次掉线，没有收到服务端的认证拒绝。
        // 应继续重试，第二次重连后仍按编辑后的规则转发。
        struct DropDuringAuth;
        impl server::Handler for DropDuringAuth {
            type Error = russh::Error;
            async fn auth_password(
                &mut self,
                _: &str,
                _: &str,
            ) -> Result<server::Auth, Self::Error> {
                Err(russh::Error::Disconnect)
            }
        }
        let session = server::run_stream(mock.ssh.clone(), socket, DropDuringAuth)
            .await
            .unwrap();
        assert!(session.await.is_err());
        mock.accept().await;
        while rt.status().await.status != "running" {
            sleep(Duration::from_millis(10)).await;
        }
        assert_ne!(
            reply(&mut mock.request(&domain("site.test", 443)).await).await,
            0
        );
        let mut image = mock.connect("img.site.test").await;
        ping(&mut image).await;
        exact.enabled = false;
        rt.update_sites(&[exact]).await;
        assert_eq!(image.read(&mut [0]).await.unwrap(), 0);
        assert_ne!(
            reply(&mut mock.request(&domain("img.site.test", 443)).await).await,
            0
        );
        rt.stop().await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn untrusted_server_requires_confirmation_and_start_can_be_cancelled() {
    timeout(LIMIT, async {
        let mock = Fixture::new().await;
        let port = mock.listener.local_addr().unwrap().port();
        let path = ssh_hostkey::known_hosts_path(port).unwrap();
        let mut rt = Runtime::default();
        let ready = rt.start(&mock.config, Some(SECRET.into())).unwrap();
        mock.accept().await;
        let err = ready.await.unwrap().unwrap_err().to_string();
        assert!(!err.contains(SECRET));
        let info: serde_json::Value =
            serde_json::from_str(err.strip_prefix("HOSTKEY_NOT_TRUSTED:").unwrap()).unwrap();
        assert!(!path.exists());
        TcpListener::bind(("127.0.0.1", mock.port)).await.unwrap();
        ssh_hostkey::ssh_trust_host_key(
            "127.0.0.1".into(),
            port,
            info["fingerprint"].as_str().unwrap().into(),
        )
        .await
        .unwrap();
        let ready = rt
            .start(&mock.config, Some("invalid-secret".into()))
            .unwrap();
        mock.accept().await;
        let error = ready.await.unwrap().unwrap_err().to_string();
        assert!(error.contains("认证") && !error.contains("invalid-secret"));
        assert!(!rt
            .status()
            .await
            .last_error
            .unwrap()
            .contains("invalid-secret"));
        let ready = rt.start(&mock.config, Some(SECRET.into())).unwrap();
        let (mut stalled, _) = mock.listener.accept().await.unwrap();
        assert!(rt.start(&mock.config, Some(SECRET.into())).is_err());
        rt.stop().await.unwrap();
        assert!(ready.await.unwrap().is_err());
        stalled.read_to_end(&mut Vec::new()).await.unwrap();
        assert_eq!(rt.status().await.status, "stopped");
        mock.start(&mut rt).await;
        rt.stop().await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn conflict_rule_changes_and_stop_preserve_both_other_sessions_and_files() {
    use serde_json::{from_value, json};
    use tunnel_store::tests::{reset, COMMANDS};

    let _guard = COMMANDS.lock().await;
    reset().await;
    timeout(LIMIT, async {
        let callbacks = listen().await;
        let reserved = listen().await;
        let fixed = reserved.local_addr().unwrap();
        let mut mock = Fixture::trusted().await;
        let ssh_port = mock.listener.local_addr().unwrap().port();
        let forward_input = from_value(json!({
            "name":"fixed", "localPort": fixed.port(), "remoteHost":"fixed.test", "remotePort":8443,
            "sshHost":"127.0.0.1", "sshPort":ssh_port, "sshUser":"fixture",
            "auth":{"type":"password", "password":"mock-only"}
        }))
        .unwrap();
        let reverse_input = from_value(json!({
            "name":"callback", "localHost":"127.0.0.1",
            "localPort":callbacks.local_addr().unwrap().port(),
            "remotePort":9000, "callbackUrl":"https://callback.test/mock",
            "sshHost":"127.0.0.1", "sshPort":ssh_port, "sshUser":"fixture",
            "auth":{"type":"password", "password":"mock-only"}
        }))
        .unwrap();
        let f = forward::add_ssh_tunnel(forward_input)
            .await
            .unwrap()
            .tunnel
            .id;
        let r = reverse::add_reverse_tunnel(reverse_input)
            .await
            .unwrap()
            .tunnel
            .id;
        drop(reserved);
        let (result, _) = tokio::join!(forward::start_ssh_tunnel(f.clone()), mock.accept());
        result.unwrap();
        let (result, ssh) = tokio::join!(reverse::start_reverse_tunnel(r.clone()), mock.accept());
        result.unwrap();
        let mut tcp = TcpStream::connect(fixed).await.unwrap();
        ping(&mut tcp).await;
        let mut peer = ssh
            .channel_open_forwarded_tcpip("127.0.0.1", 9000, "127.0.0.1", 9001)
            .await
            .unwrap()
            .into_stream();
        let (mut callback, _) = callbacks.accept().await.unwrap();
        let files = || {
            let cfg = tunnel_store::config().unwrap();
            [cfg.ssh_tunnels_file(), cfg.reverse_tunnels_file()].map(|p| fs::read(p).unwrap())
        };
        let saved = files();
        let mut rt = Runtime::default();
        mock.config.server.as_mut().unwrap().local_port = fixed.port();
        let err = rt
            .start(&mock.config, Some(SECRET.into()))
            .unwrap()
            .await
            .unwrap()
            .unwrap_err();
        assert!(err.to_string().contains(&fixed.port().to_string()));
        ping(&mut tcp).await;

        mock.config.server.as_mut().unwrap().local_port = mock.port;
        mock.start(&mut rt).await;
        let mut browser = mock.connect("site.test").await;
        ping(&mut browser).await;
        rt.update_sites(&[site("login.test", false)]).await;
        assert_eq!(browser.read(&mut [0]).await.unwrap(), 0);
        ping(&mut mock.connect("login.test").await).await;
        rt.stop().await.unwrap();
        assert_eq!(saved, files());
        ping(&mut tcp).await;
        peer.write_all(b"hook").await.unwrap();
        let mut request = [0; 4];
        callback.read_exact(&mut request).await.unwrap();
        assert_eq!(&request, b"hook");
        forward::stop_ssh_tunnel(f).await.unwrap();
        reverse::stop_reverse_tunnel(r).await.unwrap();
    })
    .await
    .unwrap();
    reset().await;
}

#[test]
fn domain_input_normalizes_idn_and_rejects_duplicates_ips_and_malformed_urls() {
    let mut rule = site("测试.example", false);
    rule.normalize().unwrap();
    assert_eq!(rule.domains[0].host, "xn--0zwm56d.example");
    rule.domains.push(RoutingDomain {
        host: "https://XN--0ZWM56D.example./path".into(),
        include_subdomains: true,
    });
    assert!(rule.normalize().is_err());
    for input in [
        "0x7f000001",
        "127.1",
        "[::1]",
        "127.0.0.1",
        "*.test",
        ".shop.test",
        "example..test",
        "-x.test",
        "https://me:secret@shop.test",
        "ftp://shop.test",
    ] {
        assert!(site(input, false).normalize().is_err(), "{input}");
    }
}

// 在本机 JS 引擎运行实际导出的脚本，无浏览器配置、DNS、系统代理或网络请求。
fn evaluate_pac(script: &str, urls: &[&str]) -> Vec<String> {
    let output = std::process::Command::new("node")
        .arg("-e")
        .arg(format!(r#"{script}
            const urls = {};
            console.log(JSON.stringify(urls.map(url => FindProxyForURL(url, new URL(url).hostname))));"#,
            serde_json::to_string(urls).unwrap()))
        .output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[tokio::test]
async fn command_config_preview_and_pac_route_mock_site_requests_consistently() {
    use super::*;
    use crate::storage::db;
    let _guard = tunnel_store::tests::COMMANDS.lock().await;
    // 仅此命令集成用例使用进程中的单例，初始化为单连接 :memory: 库。
    db::init_fallback_pool().await;
    let db = db::pool();
    let path: String =
        sqlx::query_scalar("SELECT file FROM pragma_database_list WHERE name='main'")
            .fetch_one(db)
            .await
            .unwrap();
    assert!(path.is_empty());
    sqlx::raw_sql(include_str!(
        "../../../storage/migrations/v8_network_routing.sql"
    ))
    .execute(db)
    .await
    .unwrap();
    assert_eq!(routing_status().await.unwrap().status, "stopped");
    assert!(routing_get_config().await.unwrap().auto_pac);
    routing_set_auto_pac(false).await.unwrap();
    assert!(!routing_get_config().await.unwrap().auto_pac);
    routing_set_auto_pac(true).await.unwrap();
    let mut mock = Fixture::trusted().await;
    let server = mock.config.server.clone().unwrap();
    routing_save_server(server.clone()).await.unwrap();
    assert!(routing_start(Some(SECRET.into())).await.is_err());
    let mut shop = site("https://SHOP.test./login?token=omit-me#private", true);
    shop.id.clear();
    shop.name = "演示站".into();
    shop.domains.extend(site("login.test", false).domains);
    let saved = routing_save_site(shop).await.unwrap();
    assert!(!serde_json::to_string(&saved).unwrap().contains("omit-me"));
    let mut shop = saved.sites[0].clone();
    let mut media = site("video.test", false);
    media.id.clear();
    media.name = "媒体".into();
    media.domains.extend(site("login.test", false).domains);
    let media = routing_save_site(media).await.unwrap().sites[1].clone();
    assert_eq!(
        routing_preview("login.test".into()).await.unwrap().sites,
        ["演示站", "媒体"]
    );
    let pac = routing_pac().await.unwrap();
    for text in [
        SECRET,
        "omit-me",
        "127.0.0.1:22",
        "演示站",
        "媒体",
        "; DIRECT",
    ] {
        assert!(!pac.contains(text));
    }
    let urls = [
        "https://SHOP.test/",
        "https://login.test:443/auth",
        "https://img.shop.test./a.png",
        "https://video.test/segment",
        "https://myshop.test/",
        "https://shop.test.invalid/",
        "https://sub.login.test/",
        "http://shop.test/",
        "https://shop.test:8443/",
    ];
    let routes = evaluate_pac(&pac, &urls);
    let ((), _ssh) = tokio::try_join!(routing_start(Some(SECRET.into())), async {
        Ok(mock.accept().await)
    })
    .unwrap();
    assert!(routing_save_server(server).await.is_err());
    assert!(routing_set_auto_pac(false).await.is_err());
    assert!(routing_restore_proxy().await.is_err());
    let first_url = routing_status().await.unwrap().pac_url.unwrap();
    assert!(super::pac::is_local_url(&first_url));
    assert!(system_proxy::pending().unwrap());
    assert_eq!(fetch_local_pac(&first_url).await, pac);
    let direct = listen().await;
    let mut proxied = Vec::new();
    let mut bypassed = Vec::new();
    for (input, route) in urls.iter().zip(&routes) {
        let preview = routing_preview(input.to_string()).await.unwrap();
        let host = preview.host;
        if route == "DIRECT" {
            assert!(preview.sites.is_empty());
            // 直连也只发给刚建立的回环桩，记录它实际收到的主机名。
            let mut client = TcpStream::connect(direct.local_addr().unwrap())
                .await
                .unwrap();
            let (mut server, _) = direct.accept().await.unwrap();
            client.write_all(host.as_bytes()).await.unwrap();
            client.shutdown().await.unwrap();
            let mut received = String::new();
            server.read_to_string(&mut received).await.unwrap();
            bypassed.push(received);
        } else {
            assert_eq!(route, &format!("SOCKS5 127.0.0.1:{}", mock.port));
            assert!(!preview.sites.is_empty());
            ping(&mut mock.connect(&host).await).await;
            let (received, port) = mock.opened.recv().await.unwrap();
            assert_eq!(port, 443);
            proxied.push(received);
        }
    }
    assert_eq!(
        proxied,
        ["shop.test", "login.test", "img.shop.test", "video.test"]
    );
    assert_eq!(
        bypassed,
        [
            "myshop.test",
            "shop.test.invalid",
            "sub.login.test",
            "shop.test",
            "shop.test"
        ]
    );
    // 事务失败时运行态和导出结果仍服从原规则。
    sqlx::query("CREATE TRIGGER fail_edit BEFORE INSERT ON routing_domains BEGIN SELECT RAISE(ABORT, '模拟失败'); END")
        .execute(db).await.unwrap();
    shop.enabled = false;
    assert!(routing_save_site(shop.clone()).await.is_err());
    assert_eq!(routing_pac().await.unwrap(), pac);
    assert_eq!(routing_status().await.unwrap().pac_url.unwrap(), first_url);
    ping(&mut mock.connect("shop.test").await).await;
    sqlx::query("DROP TRIGGER fail_edit")
        .execute(db)
        .await
        .unwrap();
    routing_save_site(shop).await.unwrap();
    let second = routing_status().await.unwrap();
    assert!(second.pac_warning.is_none());
    let new_url = second.pac_url.unwrap();
    assert_ne!(new_url, first_url);
    assert_eq!(
        fetch_local_pac(&new_url).await,
        routing_pac().await.unwrap()
    );
    assert_ne!(
        reply(&mut mock.request(&domain("shop.test", 443)).await).await,
        0
    );
    assert_eq!(
        routing_preview("login.test".into()).await.unwrap().sites,
        ["媒体"]
    );
    routing_delete_site(media.id).await.unwrap();
    assert!(evaluate_pac(&routing_pac().await.unwrap(), &urls)
        .iter()
        .all(|r| r == "DIRECT"));
    assert_ne!(
        reply(&mut mock.request(&domain("login.test", 443)).await).await,
        0
    );
    routing_stop().await.unwrap();
    assert!(!system_proxy::pending().unwrap());
    assert_eq!(routing_status().await.unwrap().status, "stopped");
    let port = url::Url::parse(&new_url).unwrap().port().unwrap();
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
}

#[tokio::test]
async fn reverse_callbacks_cannot_share_the_local_socks_listener() {
    use tunnel_store::tests::{reset, COMMANDS};
    let _guard = COMMANDS.lock().await;
    reset().await;
    timeout(LIMIT, async {
        let mock = Fixture::trusted().await;
        let row = reverse::add_reverse_tunnel(serde_json::from_value(serde_json::json!({
            "name":"no-share", "localHost":"127.0.0.1", "localPort":mock.port, "remotePort":9000,
            "sshHost":"127.0.0.1", "sshPort":mock.listener.local_addr().unwrap().port(),
            "sshUser":"fixture", "auth":{"type":"password", "password":"mock-only"}
        })).unwrap()).await.unwrap();
        let id = row.tunnel.id;
        let (result, ssh) = tokio::join!(reverse::start_reverse_tunnel(id.clone()), mock.accept());
        result.unwrap();
        let ready = super::ROUTER
            .lock()
            .await
            .start(&mock.config, Some(SECRET.into()))
            .unwrap();
        mock.accept().await;
        ready.await.unwrap().unwrap();
        let mut remote = ssh
            .channel_open_forwarded_tcpip("127.0.0.1", 9000, "127.0.0.1", 9001)
            .await
            .unwrap()
            .into_stream();
        assert_eq!(remote.read(&mut [0]).await.unwrap(), 0);
        let info = reverse::get_reverse_tunnel(id.clone())
            .await
            .unwrap()
            .unwrap();
        assert!(info.tunnel.last_error.unwrap().contains("SOCKS5"));
        ping(&mut mock.connect("site.test").await).await;
        super::routing_stop().await.unwrap();
        // 端口归还后，同一个回调仍可访问重新启动的普通服务。
        let service = TcpListener::bind(("127.0.0.1", mock.port)).await.unwrap();
        let mut remote = ssh
            .channel_open_forwarded_tcpip("127.0.0.1", 9000, "127.0.0.1", 9002)
            .await
            .unwrap()
            .into_stream();
        let (mut local, _) = service.accept().await.unwrap();
        remote.write_all(b"hook").await.unwrap();
        let mut body = [0; 4];
        local.read_exact(&mut body).await.unwrap();
        assert_eq!(&body, b"hook");
        reverse::stop_reverse_tunnel(id).await.unwrap();
    })
    .await
    .unwrap();
    reset().await;
}

async fn fetch_local_pac(url: &str) -> String {
    assert!(super::pac::is_local_url(url));
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let response = client.get(url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("application/x-ns-proxy-autoconfig"));
    response.text().await.unwrap()
}

#[tokio::test]
async fn manual_address_is_loopback_only_and_serves_live_rules_without_proxy_changes() {
    let _guard = tunnel_store::tests::COMMANDS.lock().await;
    let mock = Fixture::trusted().await;
    let mut rt = Runtime::default();
    mock.start(&mut rt).await;
    let url = rt.status().await.pac_url.unwrap();
    assert!(super::pac::is_local_url(&url));
    let first = fetch_local_pac(&url).await;
    assert!(first.contains("site.test"));
    assert!(!first.contains(SECRET));
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    assert_eq!(
        client
            .get(&url)
            .header("Host", "elsewhere.test")
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let origin = url::Url::parse(&url)
        .unwrap()
        .origin()
        .ascii_serialization();
    assert_eq!(
        client
            .get(format!("{origin}/codeshelf.pac"))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(client.post(&url).send().await.unwrap().status(), 405);
    rt.update_sites(&[site("revised.test", false)]).await;
    assert_eq!(rt.status().await.pac_url.unwrap(), url);
    let next = fetch_local_pac(&url).await;
    assert!(!next.contains("site.test"));
    assert!(next.contains("revised.test"));
    assert!(!super::system_proxy::pending().unwrap());
    rt.stop().await.unwrap();
}

#[tokio::test]
async fn auto_pac_only_after_ssh_and_stays_live_during_reconnect() {
    let _guard = tunnel_store::tests::COMMANDS.lock().await;
    tunnel_store::config().unwrap().ensure_dirs().unwrap();
    timeout(LIMIT, async {
        let mut mock = Fixture::trusted().await;
        mock.config.auto_pac = true;
        let mut rt = Runtime::default();
        let failed = rt.start(&mock.config, Some("wrong".into())).unwrap();
        mock.accept().await;
        assert!(failed.await.unwrap().is_err());
        assert!(!super::system_proxy::pending().unwrap());
        let ready = rt.start(&mock.config, Some(SECRET.into())).unwrap();
        assert!(!super::system_proxy::pending().unwrap());
        let ssh = mock.accept().await;
        ready.await.unwrap().unwrap();
        let url = rt.status().await.pac_url.unwrap();
        ssh.disconnect(
            russh::Disconnect::ByApplication,
            "outage".into(),
            "en".into(),
        )
        .await
        .unwrap();
        while rt.status().await.status != "reconnecting" {
            sleep(Duration::from_millis(10)).await;
        }
        assert!(super::system_proxy::pending().unwrap());
        let body = fetch_local_pac(&url).await;
        assert!(evaluate_pac(&body, &["https://site.test"])[0].starts_with("SOCKS5 "));
        rt.stop().await.unwrap();
        assert!(!super::system_proxy::pending().unwrap());
    })
    .await
    .unwrap();
}
