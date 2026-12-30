// 使用真实命令入口，数据目录及 known_hosts 均来自 cfg(test) 的临时路径。
// 桩只在回环地址接收登录并记录转发请求，不连接任何目标。
use super::*;
use crate::commands::toolbox::{
    reverse_tunnel as reverse, ssh_hostkey::known_hosts_path, ssh_tunnel as forward, SshTunnelInput,
};
use reverse::ReverseTunnelInput;
use russh::{keys, server};
use serde_json::{from_value, json};
use std::{fs, sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, net::TcpListener, time::timeout};

pub(in crate::commands::toolbox) static COMMANDS: Mutex<()> = Mutex::const_new(());
const SECRET: &str = "isolated-test-secret";
const CALLBACK: &str = "https://hook.test:8443/path/callback?a=b";
const LIMIT: Duration = Duration::from_secs(4);

fn ssh_input(port: u16, local: u16) -> SshTunnelInput {
    from_value(json!({
        "name":"forward","localPort":local,"remoteHost":"target.test","remotePort":6379,
        "sshHost":"127.0.0.1","sshPort":port,"sshUser":"fixture",
        "auth":{"type":"password","password":SECRET}
    }))
    .unwrap()
}

fn reverse_input(port: u16) -> ReverseTunnelInput {
    from_value(json!({
        "name":"reverse","localPort":8080,"localHost":"127.0.0.1","remotePort":9000,
        "sshHost":"127.0.0.1","sshPort":port,"sshUser":"fixture","callbackUrl":CALLBACK,
        "auth":{"type":"password","password":SECRET}
    }))
    .unwrap()
}

pub(in crate::commands::toolbox) async fn reset() {
    let dir = &config().unwrap().data_dir;
    if dir.exists() {
        fs::remove_dir_all(dir).unwrap();
    }
    *forward::TUNNELS_LOADED.lock().await = false;
    *reverse::TUNNELS_LOADED.lock().await = false;
}

#[test]
fn damaged_file_is_preserved_even_when_backup_cannot_be_created() {
    let root = storage::unique_test_dir("tunnel-corruption");
    fs::create_dir(&root).unwrap();
    let file = root.join("data.json");
    let load = |path: &std::path::Path| storage::load_json_checked::<Vec<u32>>(path, "测试");
    assert!(load(&file).unwrap().is_empty());
    for raw in ["", "[", r#"["isolated-test-secret"]"#] {
        storage::write_atomic(&file, raw).unwrap();
        let err = load(&file).unwrap_err().to_string();
        assert!(err.contains("已备份") && !err.contains(SECRET));
        assert!(!file.exists());
    }
    assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
    // 原文件名合法；附加备份后缀后超过文件系统单个名称的长度限制。
    let long = root.join("x".repeat(246));
    storage::write_atomic(&file, "bad").unwrap();
    fs::rename(&file, &long).unwrap();
    assert!(load(&long).unwrap_err().to_string().contains("备份失败"));
    assert_eq!(fs::read_to_string(long).unwrap(), "bad");
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn failed_read_blocks_writes_then_retry_and_concurrent_updates_survive_reload() {
    let _guard = COMMANDS.lock().await;
    reset().await;
    let config = config().unwrap();
    let ssh = config.ssh_tunnels_file();
    let rev = config.reverse_tunnels_file();
    for path in [&ssh, &rev] {
        fs::create_dir_all(path).unwrap();
    }
    assert!(forward::add_ssh_tunnel(ssh_input(22, 1234)).await.is_err());
    assert!(reverse::add_reverse_tunnel(reverse_input(22))
        .await
        .is_err());
    assert!(ssh.is_dir() && rev.is_dir());
    for path in [&ssh, &rev] {
        fs::remove_dir(path).unwrap();
    }
    let base = ssh_input(22, 1234);
    let row = forward::add_ssh_tunnel(base.clone()).await.unwrap();
    assert!(row.has_saved_secret && !row.tunnel.expose_lan);
    let id = row.tunnel.id;
    let mut first = base.clone();
    first.name = "first".into();
    first.keep_secret = true;
    first.auth.redact();
    let mut last = first.clone();
    last.name = "last".into();
    let (a, b) = tokio::join!(
        biased;
        forward::update_ssh_tunnel(id.clone(), first),
        forward::update_ssh_tunnel(id.clone(),last.clone())
    );
    assert!(a.is_ok() && b.is_ok());
    last.ssh_port = Some(2222);
    assert!(forward::update_ssh_tunnel(id.clone(), last).await.is_err());
    *forward::TUNNELS_LOADED.lock().await = false;
    let list = forward::get_ssh_tunnels().await.unwrap();
    assert_eq!(list[0].tunnel.name, "last");
    assert!(list[0].has_saved_secret);
    assert!(!serde_json::to_string(&list).unwrap().contains(SECRET));
    let mut key = reverse_input(22);
    key.auth = SshAuthMethod::Key {
        key_path: "fake-private-path".into(),
        passphrase: Some(SECRET.into()),
    };
    let row = reverse::add_reverse_tunnel(key.clone()).await.unwrap();
    key.auth.redact();
    key.keep_key = true;
    key.keep_secret = true;
    let id = row.tunnel.id;
    let updated = reverse::update_reverse_tunnel(id.clone(), key.clone())
        .await
        .unwrap();
    assert!(updated.has_saved_key && updated.has_saved_secret);
    let grouped = reverse::set_reverse_tunnel_group(id.clone(), "second".into())
        .await
        .unwrap();
    let list = reverse::get_reverse_tunnels().await.unwrap();
    let single = reverse::get_reverse_tunnel(id.clone()).await.unwrap();
    let data = serde_json::to_string(&(updated, grouped, list, single)).unwrap();
    assert!(!data.contains(SECRET) && !data.contains("fake-private-path"));
    assert!(!format!("{:?}", reverse::REVERSE_TUNNELS.lock().await).contains(SECRET));
    key.keep_secret = false;
    assert!(
        !reverse::update_reverse_tunnel(id, key)
            .await
            .unwrap()
            .has_saved_secret
    );
    reset().await;
}

#[tokio::test]
async fn atomic_import_rejects_invalid_records_and_never_reuses_supplied_secrets() {
    let _guard = COMMANDS.lock().await;
    reset().await;
    let valid = reverse_input(22);
    for url in [
        "https://https://site.test",
        "https:///example.com",
        "https://login:pwd@x.test",
        "/callback",
        "ftp://abc",
        "https://x.test/#a",
    ] {
        let mut bad = valid.clone();
        bad.callback_url = Some(url.into());
        assert!(reverse::import_reverse_tunnels(vec![valid.clone(), bad])
            .await
            .is_err());
    }
    for bind in ["::", "::0", "", "192.0.2.1"] {
        let mut bad = valid.clone();
        bad.remote_bind_addr = Some(bind.into());
        assert!(reverse::add_reverse_tunnel(bad).await.is_err());
    }
    assert!(!config().unwrap().reverse_tunnels_file().exists());
    reverse::import_reverse_tunnels(vec![valid]).await.unwrap();
    let row = reverse::get_reverse_tunnels().await.unwrap().pop().unwrap();
    assert_eq!(row.tunnel.callback_url.as_deref(), Some(CALLBACK));
    assert_eq!(row.tunnel.remote_bind_addr, "127.0.0.1");
    assert!(!row.has_saved_secret);
    assert!(reverse::start_reverse_tunnel(row.tunnel.id)
        .await
        .unwrap_err()
        .to_string()
        .contains("补填"));
    let good = ssh_input(22, 1234);
    let mut bad = good.clone();
    bad.remote_tls = true;
    bad.remote_tls_sni = Some("https://bad.test".into());
    assert!(forward::import_ssh_tunnels(vec![good.clone(), bad])
        .await
        .is_err());
    assert!(!config().unwrap().ssh_tunnels_file().exists());
    forward::import_ssh_tunnels(vec![good]).await.unwrap();
    let row = forward::get_ssh_tunnels().await.unwrap().pop().unwrap();
    assert!(forward::start_ssh_tunnel(row.tunnel.id)
        .await
        .unwrap_err()
        .to_string()
        .contains("补填"));
    for path in [
        config().unwrap().ssh_tunnels_file(),
        config().unwrap().reverse_tunnels_file(),
    ] {
        assert!(!fs::read_to_string(path).unwrap().contains(SECRET));
    }
    reset().await;
}

struct Stub;
impl server::Handler for Stub {
    type Error = russh::Error;
    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        assert!(user == "fixture" && password == SECRET);
        Ok(server::Auth::Accept)
    }
    async fn tcpip_forward(
        &mut self,
        addr: &str,
        port: &mut u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        assert_eq!((addr, *port), ("127.0.0.1", 9000));
        Ok(true)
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

async fn serve(listener: &TcpListener) -> server::Handle {
    let (stream, _) = listener.accept().await.unwrap();
    let key = keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[19; 32]));
    let config = server::Config {
        keys: vec![key],
        ..Default::default()
    };
    let session = server::run_stream(Arc::new(config), stream, Stub)
        .await
        .unwrap();
    let handle = session.handle();
    tokio::spawn(session);
    handle
}

#[tokio::test]
async fn commands_cancel_stale_starts_and_recover_stopped_config_after_failed_edits() {
    let _guard = COMMANDS.lock().await;
    reset().await;
    timeout(Duration::from_secs(20), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let local = TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap()
            .local_addr()
            .unwrap();
        let key =
            keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[19; 32]));
        let known = known_hosts_path(port).unwrap();
        keys::known_hosts::learn_known_hosts_path("127.0.0.1", port, key.public_key(), &known)
            .unwrap();
        let mut f = ssh_input(port, local.port());
        let mut r = reverse_input(port);
        let fid = forward::add_ssh_tunnel(f.clone()).await.unwrap().tunnel.id;
        let rid = reverse::add_reverse_tunnel(r.clone())
            .await
            .unwrap()
            .tunnel
            .id;

        let starting = tokio::spawn(forward::start_ssh_tunnel(fid.clone()));
        let (mut stalled, _) = listener.accept().await.unwrap();
        assert_eq!(
            forward::get_ssh_tunnels().await.unwrap()[0].tunnel.status,
            "starting"
        );
        assert!(forward::start_ssh_tunnel(fid.clone()).await.is_err());
        f.remote_host = "new-target.test".into();
        f.remote_tls = true;
        let changed = forward::update_ssh_tunnel(fid.clone(), f.clone())
            .await
            .unwrap();
        assert_eq!(changed.tunnel.status, "stopped");
        assert!(changed.tunnel.remote_tls);
        assert!(starting.await.unwrap().is_err());
        timeout(LIMIT, stalled.read_to_end(&mut vec![]))
            .await
            .unwrap()
            .unwrap();
        TcpListener::bind(local).await.unwrap();

        let (start, _) = tokio::join!(reverse::start_reverse_tunnel(rid.clone()), serve(&listener));
        start.unwrap();
        let (start, _) = tokio::join!(forward::start_ssh_tunnel(fid.clone()), serve(&listener));
        start.unwrap();
        // 用目录占据原子替换的目标，触发真实 rename 失败，不依赖用户权限位。
        let cfg = config().unwrap();
        for path in [cfg.ssh_tunnels_file(), cfg.reverse_tunnels_file()] {
            fs::rename(&path, path.with_extension("saved")).unwrap();
            fs::create_dir(&path).unwrap();
        }
        f.name = "unsaved".into();
        r.remote_bind_addr = Some("0.0.0.0".into());
        assert!(forward::update_ssh_tunnel(fid.clone(), f).await.is_err());
        let old = forward::get_ssh_tunnels()
            .await
            .unwrap()
            .pop()
            .unwrap()
            .tunnel;
        assert_eq!(
            (&*old.status, &*old.remote_host),
            ("stopped", "new-target.test")
        );
        assert_eq!(
            reverse::get_reverse_tunnels().await.unwrap()[0]
                .tunnel
                .status,
            "running"
        );
        assert!(reverse::update_reverse_tunnel(rid.clone(), r)
            .await
            .is_err());
        let old = reverse::get_reverse_tunnels()
            .await
            .unwrap()
            .pop()
            .unwrap()
            .tunnel;
        assert_eq!(
            (&*old.status, &*old.remote_bind_addr),
            ("stopped", "127.0.0.1")
        );
        for path in [cfg.ssh_tunnels_file(), cfg.reverse_tunnels_file()] {
            fs::remove_dir(&path).unwrap();
            fs::rename(path.with_extension("saved"), path).unwrap();
        }
        for _ in 0..2 {
            let (start, _) = tokio::join!(forward::start_ssh_tunnel(fid.clone()), serve(&listener));
            start.unwrap();
            forward::stop_ssh_tunnel(fid.clone()).await.unwrap();
            TcpListener::bind(local).await.unwrap();
        }
        let restarting = tokio::spawn(reverse::start_reverse_tunnel(rid.clone()));
        let (mut stalled, _) = listener.accept().await.unwrap();
        assert_eq!(
            reverse::get_reverse_tunnels().await.unwrap()[0]
                .tunnel
                .status,
            "starting"
        );
        reverse::remove_reverse_tunnel(rid.clone()).await.unwrap();
        assert!(restarting.await.unwrap().is_err());
        timeout(LIMIT, stalled.read_to_end(&mut vec![]))
            .await
            .unwrap()
            .unwrap();
        assert!(reverse::get_reverse_tunnels().await.unwrap().is_empty());
        assert!(reverse::REVERSE_CONTROLLERS.lock().await.is_empty());
        assert!(forward::SSH_CONTROLLERS.lock().await.is_empty());
        fs::remove_file(known).unwrap();
    })
    .await
    .unwrap();
    reset().await;
}

#[tokio::test]
async fn editing_during_reconnect_cancels_old_ssh_and_new_start_uses_new_server() {
    let _guard = COMMANDS.lock().await;
    reset().await;
    timeout(Duration::from_secs(10), async {
        let old = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let new = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let old_port = old.local_addr().unwrap().port();
        let new_port = new.local_addr().unwrap().port();
        let key =
            keys::PrivateKey::from(keys::ssh_key::private::Ed25519Keypair::from_seed(&[19; 32]));
        for port in [old_port, new_port] {
            keys::known_hosts::learn_known_hosts_path(
                "127.0.0.1",
                port,
                key.public_key(),
                known_hosts_path(port).unwrap(),
            )
            .unwrap();
        }
        let id = reverse::add_reverse_tunnel(reverse_input(old_port))
            .await
            .unwrap()
            .tunnel
            .id;
        let (start, peer) = tokio::join!(reverse::start_reverse_tunnel(id.clone()), serve(&old));
        start.unwrap();
        peer.disconnect(russh::Disconnect::ByApplication, "test".into(), "en".into())
            .await
            .unwrap();
        let (mut handshake, _) = old.accept().await.unwrap();
        assert_eq!(
            reverse::get_reverse_tunnels().await.unwrap()[0]
                .tunnel
                .status,
            "reconnecting"
        );

        let row = reverse::update_reverse_tunnel(id.clone(), reverse_input(new_port))
            .await
            .unwrap();
        assert_eq!(row.tunnel.status, "stopped");
        let (start, _) = tokio::join!(reverse::start_reverse_tunnel(id.clone()), serve(&new));
        start.unwrap();
        // 旧端确实读到 EOF，旧监督任务不再占用地址或更改新实例状态。
        handshake.read_to_end(&mut Vec::new()).await.unwrap();
        let row = reverse::get_reverse_tunnel(id.clone())
            .await
            .unwrap()
            .unwrap()
            .tunnel;
        assert_eq!(
            (&*row.status, row.ssh_port, row.reconnects),
            ("running", new_port, 0)
        );
        reverse::stop_reverse_tunnel(id).await.unwrap();
        for port in [old_port, new_port] {
            fs::remove_file(known_hosts_path(port).unwrap()).unwrap();
        }
    })
    .await
    .unwrap();
    reset().await;
}
