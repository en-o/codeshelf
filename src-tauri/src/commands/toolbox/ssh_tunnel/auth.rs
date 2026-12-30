use super::super::{ssh_auth, SshTunnel};
use super::{SshClient, SshTunnelController};
use crate::error::AppResult;
use russh::client;

pub(super) use ssh_auth::list_host_aliases_from_config;

pub(super) async fn connect_and_authenticate(
    tunnel: &SshTunnel,
    controller: &SshTunnelController,
) -> AppResult<(client::Handle<SshClient>, ssh_auth::SessionSocket)> {
    ssh_auth::connect(
        &tunnel.ssh_host,
        tunnel.ssh_port,
        &tunnel.ssh_user,
        &tunnel.auth,
        &controller.endpoint,
        |host, port| SshClient { host, port },
    )
    .await
}
