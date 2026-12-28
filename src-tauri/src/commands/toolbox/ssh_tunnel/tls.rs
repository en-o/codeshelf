// 对 direct-tcpip 字节流进行直接 TLS 握手。服务器名同时用于 SNI 和证书校验。
use crate::error::{AppError, AppResult};
use rustls_platform_verifier::ConfigVerifierExt;
use tokio_rustls::rustls::pki_types::{DnsName, ServerName};
use tokio_rustls::rustls::ClientConfig;
use tokio_rustls::TlsConnector;

pub(super) struct RemoteTls {
    pub name: ServerName<'static>,
    pub connector: TlsConnector,
}

pub(super) fn server_name(host: &str, sni: Option<&str>) -> AppResult<ServerName<'static>> {
    match sni.map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => DnsName::try_from(name.to_owned())
            .map(ServerName::DnsName)
            .map_err(|_| AppError::invalid("TLS 服务器名请填写域名，不含协议和端口")),
        None => ServerName::try_from(host.to_owned())
            .map_err(|_| AppError::invalid("请填写有效的目标主机或指定 TLS 服务器名")),
    }
}

impl RemoteTls {
    pub fn new(host: &str, sni: Option<&str>) -> AppResult<Self> {
        let name = server_name(host, sni)?;
        let config = ClientConfig::with_platform_verifier()
            .map_err(|e| AppError::other(format!("无法初始化 TLS 证书校验：{e}")))?;
        Ok(Self {
            name,
            connector: TlsConnector::from(std::sync::Arc::new(config)),
        })
    }
}
