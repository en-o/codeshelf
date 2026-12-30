use super::super::ssh_auth;
use super::{ReverseClient, ReverseTunnel, ReverseTunnelController};
use crate::error::AppResult;
use russh::client;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

pub(super) use ssh_auth::list_host_aliases_from_config;

pub(super) async fn connect_and_authenticate(
    tunnel: &ReverseTunnel,
    controller: Arc<ReverseTunnelController>,
    session_stop: CancellationToken,
) -> AppResult<(client::Handle<ReverseClient>, ssh_auth::SessionSocket)> {
    ssh_auth::connect(
        &tunnel.ssh_host,
        tunnel.ssh_port,
        &tunnel.ssh_user,
        &tunnel.auth,
        &controller.endpoint,
        |ssh_host, ssh_port| ReverseClient {
            local_host: tunnel.local_host.clone(),
            local_port: tunnel.local_port,
            remote_port: tunnel.remote_port,
            controller: controller.clone(),
            ssh_host,
            ssh_port,
            session_stop,
            tunnel_id: tunnel.id.clone(),
        },
    )
    .await
}
