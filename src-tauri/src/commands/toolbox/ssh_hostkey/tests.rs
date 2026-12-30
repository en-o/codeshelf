// 每项只读写测试版 known_hosts_path 分配的临时文件。端口仅用于区分记录，不拨号。
use super::*;
use russh::keys::{ssh_key::private::Ed25519Keypair, PrivateKey};

fn fixture(seed: u8) -> PublicKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))
        .public_key()
        .clone()
}

#[test]
fn revocation_wins_in_either_order_and_respects_negated_hosts_and_ports() {
    let path = known_hosts_path(2241).unwrap();
    let key = fixture(1);
    let text = key.to_openssh().unwrap();
    let saved = format!("  [API1.test]:2241,[api2.test]:2241\t{text}  local note");
    let revoked = format!("@revoked\t[api?.test]:2241,![api2.test]:2241   {text}");
    for records in [
        format!("{saved}\n{revoked}"),
        format!("{revoked}\n{saved}"),
        revoked,
    ] {
        fs::write(&path, records).unwrap();
        let error = accept_server_key("api1.test", 2241, &key).unwrap_err();
        assert!(!ssh_auth::can_retry(&error));
        assert!(error.to_string().contains("已撤销"));
        assert!(!error.to_string().contains(HOSTKEY_ERROR_MARKER));
    }
    fs::write(
        &path,
        format!(
            "{saved}\n@revoked [*.test]:2241,![API2.test]:2241 {text}\n@revoked [api2.test]:2242 {text}\nother.test invalid"
        ),
    )
    .unwrap();
    assert!(accept_server_key("api2.test", 2241, &key).unwrap());
    assert!(accept_server_key("api2.test", 2241, &fixture(2))
        .unwrap_err()
        .to_string()
        .contains("已变更"));
    fs::remove_file(path).unwrap();
}

#[test]
fn hashed_names_work_for_regular_and_revoked_keys() {
    // russh 的 OpenSSH 样例中 example.com:22 的主机名哈希。
    let host = "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak=";
    let path = known_hosts_path(22).unwrap();
    let key = fixture(3);
    let text = key.to_openssh().unwrap();
    let old = fixture(4).to_openssh().unwrap();
    fs::write(&path, format!("@revoked {host} {old}\n{host} {text}")).unwrap();
    assert!(accept_server_key("EXAMPLE.com", 22, &key).unwrap());
    assert!(verdict("unrelated.test", 22, &key).unwrap() == HostKeyVerdict::Unknown);
    fs::write(&path, format!("{host} {text}\n@revoked {host} {text}")).unwrap();
    assert!(accept_server_key("example.com", 22, &key)
        .unwrap_err()
        .to_string()
        .contains("已撤销"));
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn revocation_during_confirmation_blocks_trust_and_clears_the_prompt() {
    let path = known_hosts_path(2243).unwrap();
    let key = fixture(5);
    let error = accept_server_key("pending.test", 2243, &key).unwrap_err();
    assert!(error.to_string().starts_with(HOSTKEY_ERROR_MARKER));
    let records = format!("@revoked * {}", key.to_openssh().unwrap());
    fs::write(&path, &records).unwrap();
    let trust = || ssh_trust_host_key("pending.test".into(), 2243, fingerprint(&key));
    assert!(trust().await.unwrap_err().to_string().contains("已撤销"));
    assert_eq!(fs::read_to_string(&path).unwrap(), records);
    fs::remove_file(&path).unwrap();
    assert!(trust().await.is_err());
    assert!(!path.exists());
}

#[test]
fn unreadable_file_or_malformed_matching_key_cannot_trigger_trust() {
    let path = known_hosts_path(2244).unwrap();
    let key = fixture(6);
    for records in [b"\xff".as_slice(), b"[bad.test]:2244 ssh-ed25519 invalid"] {
        fs::write(&path, records).unwrap();
        let error = accept_server_key("bad.test", 2244, &key).unwrap_err();
        assert!(!ssh_auth::can_retry(&error));
        assert!(error.to_string().contains("known_hosts"));
        assert!(!error.to_string().contains(HOSTKEY_ERROR_MARKER));
    }
    fs::remove_file(path).unwrap();
}
