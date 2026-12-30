// 主机记录只写入测试专属临时目录。SSH 在内存双工流中握手，超时和取消仅使用本机回环桩。
use super::*;
use crate::commands::toolbox::ssh_hostkey;
use russh::{
    keys::{ssh_key::private::Ed25519Keypair, PublicKey},
    server,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[test]
fn invalid_settings_and_missing_credentials_are_permanent() {
    let missing = [
        SshAuthMethod::Password {
            password: String::new(),
        },
        SshAuthMethod::Key {
            key_path: "~/missing".into(),
            passphrase: Some("test-only".into()),
        },
        SshAuthMethod::SshConfig {
            host_alias: String::new(),
        },
    ];
    for auth in missing {
        let err = prepare("stub.test", 22, "stub", auth).err().unwrap();
        assert!(!can_retry(&err));
        assert!(!err.to_string().contains("test-only"));
    }
    for host in ["", "bad\nhost", "a,b", "stub.test:22", "https://stub.test"] {
        assert!(validate_endpoint(host, 22).is_err());
    }
    for extra in [
        "ProxyJump=gateway",
        "ProxyCommand some-command",
        "Port = invalid",
    ] {
        let config = format!("Host mock\n User test\n IdentityFile stub\n {extra}\n");
        assert!(!can_retry(&resolve_alias(&config, "mock").err().unwrap()));
    }
    assert_eq!(
        expand_home(Path::new("~/fixture")).unwrap(),
        home_dir().unwrap().join("fixture")
    );
    assert!(can_retry(&russh::Error::Disconnect.into()));
    assert!(can_retry(&russh::Error::ConnectionTimeout.into()));
    assert!(!can_retry(&russh::Error::UnknownKey.into()));
    assert!(!can_retry(&russh::Error::UnsupportedAuthMethod.into()));
}

#[test]
fn global_defaults_and_match_sections_are_scoped_to_the_right_host() {
    let text = "IgnoreUnknown UseKeychain
        UseKeychain yes
        Port 2231
        Host sample alias
          HostName one.test
          User local
          IdentityFile \"fixture one\"
        Match host two.test
          HostName two.test
          User wrong
          IdentityFile wrong
          ProxyJump wrong
        Match host *.test,!two.test
          IdentityFile shared
        Match originalhost alias
          IdentityFile alias-only
        Host second
          HostName two.test
          IdentityFile second
        Host * !second
          Port 2222
          User fallback";
    let (target, paths) = resolve_alias(text, "sample").unwrap();
    assert_eq!(target.host, "one.test");
    assert_eq!(target.user, "local");
    assert_eq!(target.port, 2231);
    assert_eq!(
        paths,
        [PathBuf::from("fixture one"), PathBuf::from("shared")]
    );
    assert_eq!(resolve_alias(text, "alias").unwrap().1.len(), 3);
    let (second, paths) = resolve_alias(text, "second").unwrap();
    assert_eq!(second.host, "two.test");
    assert_eq!(paths, [PathBuf::from("second")]);
}

#[test]
fn quoted_patterns_and_explicit_proxy_opt_out_respect_precedence() {
    let text = r#"Host "sample" "alias"
        HostName "one.test"
        IdentityFile "fixture #1" # local
        ProxyJump none
    Match host "one.test"
        Port 2231
    Host *
        ProxyJump gateway"#;
    for alias in ["sample", "alias"] {
        let (target, paths) = resolve_alias(text, alias).unwrap();
        assert_eq!(target.port, 2231);
        assert_eq!(paths, [PathBuf::from("fixture #1")]);
    }
}

#[test]
fn unsupported_conditions_and_active_proxies_fail_before_dialing() {
    for option in [
        "Match exec unknown\n HostName other.test",
        "Include unresolved.conf",
        "Match host one.test\n ProxyJump gateway",
        "Match host \"one.test\"\n ProxyCommand tunnel",
        "Match all\n ProxyCommand tunnel",
    ] {
        let text = format!("Host sample\nHostName one.test\nIdentityFile fixture\n{option}");
        let error = resolve_alias(&text, "sample").err().unwrap();
        assert!(!can_retry(&error));
    }
}

struct TestClient(String, u16);
impl client::Handler for TestClient {
    type Error = AppError;
    async fn check_server_key(&mut self, key: &PublicKey) -> AppResult<bool> {
        ssh_hostkey::accept_server_key(&self.0, self.1, key)
    }
}

struct TestServer;
impl server::Handler for TestServer {
    type Error = russh::Error;
    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        Ok(match (user, password) {
            ("alice", "fixture") => server::Auth::Accept,
            (_, "no-more-methods") => server::Auth::Reject {
                proceed_with_methods: Some(russh::MethodSet::empty()),
                partial_success: false,
            },
            _ => server::Auth::reject(),
        })
    }
}

async fn handshake(target: &Target, seed: u8) -> AppResult<client::Handle<TestClient>> {
    let (a, b) = tokio::io::duplex(65536);
    let cfg = server::Config {
        keys: vec![PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))],
        auth_rejection_time: Duration::ZERO,
        ..Default::default()
    };
    tokio::spawn(async move {
        if let Ok(session) = server::run_stream(Arc::new(cfg), a, TestServer).await {
            let _ = session.await;
        }
    });
    client::connect_stream(
        Default::default(),
        b,
        TestClient(target.host.clone(), target.port),
    )
    .await
}

#[tokio::test]
async fn alias_confirmation_and_changed_key_use_the_same_nonstandard_port() {
    let (target, _) = resolve_alias(
        "Host mock\n HostName=fixture.test\n User\talice\n Port = 2231 # stub\n IdentityFile fixture\n",
        "mock",
    )
    .unwrap();
    let path = ssh_hostkey::known_hosts_path(target.port).unwrap();
    assert!(!path.exists());
    let err = handshake(&target, 1).await.err().unwrap();
    assert!(!can_retry(&err));
    let wire = err.to_string();
    let info: serde_json::Value =
        serde_json::from_str(wire.strip_prefix("HOSTKEY_NOT_TRUSTED:").unwrap()).unwrap();
    assert_eq!(info["host"], "fixture.test");
    assert_eq!(info["port"], 2231);
    assert_eq!(info["status"], "unknown");
    assert!(!path.exists());
    let fp = info["fingerprint"].as_str().unwrap().to_owned();
    assert!(
        ssh_hostkey::ssh_trust_host_key(target.host.clone(), target.port, "wrong".into(),)
            .await
            .is_err()
    );
    assert!(!path.exists());
    ssh_hostkey::ssh_trust_host_key(target.host.clone(), target.port, fp)
        .await
        .unwrap();
    let mut session = handshake(&target, 1).await.unwrap();
    let bad = Credentials::Password("wrong-secret".into());
    let err = authenticate(&mut session, &target.user, bad)
        .await
        .unwrap_err();
    assert!(!can_retry(&err));
    assert!(!err.to_string().contains("wrong-secret"));
    authenticate(
        &mut session,
        &target.user,
        Credentials::Password("fixture".into()),
    )
    .await
    .unwrap();
    let mut denied = handshake(&target, 1).await.unwrap();
    let error = authenticate(
        &mut denied,
        &target.user,
        Credentials::Password("no-more-methods".into()),
    )
    .await
    .unwrap_err();
    assert!(!can_retry(&error));
    assert!(error.to_string().contains("认证被拒绝"));
    let err = handshake(&target, 2).await.err().unwrap();
    assert!(!can_retry(&err));
    assert!(err.to_string().contains("主机密钥已变更"));
    assert!(!err.to_string().contains("HOSTKEY_NOT_TRUSTED"));
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn silent_server_times_out_without_a_host_key_prompt() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let client = TestClient("127.0.0.1".into(), port);
    let result = open_session("127.0.0.1", port, client, Duration::from_millis(50)).await;
    let err = result.err().unwrap();
    assert!(can_retry(&err));
    assert!(err.to_string().contains("握手超时"));
    assert!(!err.to_string().contains("HOSTKEY_NOT_TRUSTED"));
}

#[tokio::test]
async fn cancelling_mid_key_exchange_closes_the_underlying_socket() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let client = TestClient("127.0.0.1".into(), port);
    let attempt = tokio::spawn(open_session("127.0.0.1", port, client, HANDSHAKE_TIMEOUT));
    timeout(Duration::from_secs(3), async {
        let (mut peer, _) = listener.accept().await.unwrap();
        peer.write_all(b"SSH-2.0-LocalStub\r\n").await.unwrap();
        // 读取客户端标识和部分 KEXINIT，确保 russh 已派生独立会话任务。
        peer.read_exact(&mut [0; 128]).await.unwrap();
        attempt.abort();
        assert!(attempt.await.err().unwrap().is_cancelled());
        if let Err(e) = peer.read_to_end(&mut Vec::new()).await {
            assert_eq!(e.kind(), ErrorKind::ConnectionReset);
        }
    })
    .await
    .expect("取消握手后对端仍保持连接");
}

#[test]
fn encrypted_fixture_resolves_home_and_rejects_a_wrong_passphrase_without_retry() {
    // 只生成测试数据，写到隔离的模拟主目录。
    let root = home_dir().unwrap();
    fs::create_dir_all(&root).unwrap();
    let key = PrivateKey::from(Ed25519Keypair::from_seed(&[11; 32]));
    let mut fixture = Vec::new();
    russh::keys::encode_pkcs8_pem_encrypted(&key, b"test-phrase", 2048, &mut fixture).unwrap();
    let file = root.join("mock-identity");
    crate::storage::write_atomic(&file, fixture).unwrap();
    let read = |value: &str| {
        prepare(
            "stub.test",
            2231,
            "demo",
            SshAuthMethod::Key {
                key_path: "~/mock-identity".into(),
                passphrase: Some(value.into()),
            },
        )
    };
    let err = read("wrong-phrase").err().unwrap();
    assert!(!can_retry(&err));
    assert!(!err.to_string().contains("wrong-phrase"));
    let (_, credentials) = read("test-phrase").unwrap();
    assert!(
        matches!(credentials, Credentials::Keys(keys) if keys[0].public_key()==key.public_key())
    );
    fs::remove_file(file).unwrap();
    fs::remove_dir(root).unwrap();
}
