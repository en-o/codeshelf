use super::{rules, system_proxy, RoutingDomain};
use crate::error::{AppError, AppResult};
use axum::{
    http::{header, HeaderMap, StatusCode},
    routing::get,
    Router,
};
use std::net::Ipv4Addr;
use tokio::{net::TcpListener, sync::watch, task::JoinHandle};

pub(super) struct Server {
    http: JoinHandle<()>,
    pub url: String,
    warning: Option<String>,
    guard: Option<system_proxy::Guard>,
    revision: u64,
}

pub(super) fn is_local_url(url: &str) -> bool {
    let Some((port, path)) = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|v| v.split_once('/'))
    else {
        return false;
    };
    let Some((token, revision)) = path.split_once("/codeshelf.pac?v=") else {
        return false;
    };
    port.parse::<u16>().is_ok()
        && token.len() == 32
        && token.bytes().all(|b| b.is_ascii_hexdigit())
        && revision.parse::<u128>().is_ok()
}

impl Server {
    pub async fn start(
        rules: watch::Receiver<Vec<RoutingDomain>>,
        port: u16,
        auto: bool,
    ) -> AppResult<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let addr = listener.local_addr()?.to_string();
        let mut token = [0u8; 16];
        getrandom::getrandom(&mut token)
            .map_err(|_| AppError::internal("无法生成 PAC 随机地址"))?;
        let path = format!("/{:032x}/codeshelf.pac", u128::from_le_bytes(token));
        let url = format!("http://{addr}{path}?v=0");
        let app = Router::new().route(
            &path,
            get(move |headers: HeaderMap| async move {
                if headers.get(header::HOST).and_then(|h| h.to_str().ok()) != Some(&addr) {
                    return Err(StatusCode::NOT_FOUND);
                }
                let script = rules::pac_domains(&rules.borrow(), port)
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
                Ok((
                    [
                        (
                            header::CONTENT_TYPE,
                            "application/x-ns-proxy-autoconfig; charset=utf-8",
                        ),
                        (header::CACHE_CONTROL, "no-store"),
                        (header::CONNECTION, "close"),
                        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                    ],
                    script,
                ))
            }),
        );
        let http = tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, app).await {
                log::error!("本机 PAC 服务退出：{e}");
            }
        });
        let mut server = Self {
            http,
            url,
            guard: None,
            warning: None,
            revision: 0,
        };
        if auto {
            server.guard = Some(system_proxy::install(server.url.clone()).await?);
        }
        Ok(server)
    }

    pub async fn warning(&mut self) -> Option<String> {
        let guard = self.guard.as_mut()?;
        if !guard.alive() {
            return Some(
                "PAC 守护进程已退出，异常退出时可能无法恢复。请停止后重新启动分流。".into(),
            );
        }
        if let Some(warning) = &self.warning {
            return Some(warning.clone());
        }
        // 只读检查，不因 VPN 暂时接管而覆盖它的设置或永久禁用后续检查。
        system_proxy::check_active(self.url.clone())
            .await
            .err()
            .map(|e| e.to_string())
    }

    pub async fn refresh(&mut self) {
        if self.guard.is_none() || self.warning.is_some() {
            return;
        }
        // 浏览器会缓存同一地址的 PAC，即使 HTTP 响应要求不缓存。
        let base = self.url.split('?').next().unwrap();
        self.revision += 1;
        let url = format!("{base}?v={}", self.revision);
        match system_proxy::update(self.url.clone(), url.clone()).await {
            Ok(()) => self.url = url,
            Err(e) => {
                self.warning = Some(format!(
                    "规则已保存，系统 PAC 未同步。{e} 请停止后重新启动分流。"
                ))
            }
        }
    }

    pub async fn close(mut self) -> AppResult<()> {
        let result = if let Some(guard) = self.guard.take() {
            system_proxy::uninstall(guard, self.url.clone()).await
        } else {
            Ok(())
        };
        self.http.abort();
        let _ = (&mut self.http).await;
        result
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.http.abort();
    }
}
