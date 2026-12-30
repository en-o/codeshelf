use super::super::{ssh_auth, ssh_tunnel::SshClient, tunnel_io, SshAuthMethod};
use super::{
    pac, rules, socks, RoutingConfig, RoutingDomain, RoutingServer, RoutingSite, RoutingStatus,
};
use crate::error::{AppError, AppResult};
use russh::client;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{
    atomic::{AtomicU16, AtomicU32, AtomicU64, Ordering::Relaxed},
    Arc,
};
use tokio::{
    net::TcpListener,
    sync::{oneshot, watch},
    task::{JoinHandle, JoinSet},
    time::{sleep, Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub(super) struct Runtime {
    worker: Option<Worker>,
    local_port: Arc<AtomicU16>,
}

struct Worker {
    session: Arc<Session>,
    task: JoinHandle<AppResult<()>>,
}

pub(super) struct Session {
    stop: CancellationToken,
    phase: watch::Sender<(&'static str, Option<String>)>,
    pub rules: watch::Sender<Vec<RoutingDomain>>,
    auto_pac: bool,
    pac: tokio::sync::Mutex<Option<pac::Server>>,
    pub connections: AtomicU32,
    pub bytes_in: AtomicU64,
    pub bytes_out: AtomicU64,
}

impl Session {
    pub fn transfer_error(&self, error: Option<String>) {
        self.phase.send_replace(("running", error));
    }
}

impl Runtime {
    pub fn new(local_port: Arc<AtomicU16>) -> Self {
        Self {
            worker: None,
            local_port,
        }
    }

    pub fn is_active(&self) -> bool {
        self.worker
            .as_ref()
            .is_some_and(|w| w.session.phase.borrow().0 != "error")
    }

    pub async fn status(&self) -> RoutingStatus {
        let Some(worker) = &self.worker else {
            return RoutingStatus {
                status: "stopped".into(),
                pac_url: None,
                pac_warning: None,
                restore_pending: false,
                restore_damaged: false,
                connections: 0,
                bytes_in: 0,
                bytes_out: 0,
                last_error: None,
            };
        };
        let session = &worker.session;
        let mut pac = session.pac.lock().await;
        let pac_warning = match pac.as_mut() {
            Some(pac) => pac.warning().await,
            None => None,
        };
        let (status, last_error) = session.phase.borrow().clone();
        RoutingStatus {
            status: status.into(),
            pac_url: pac.as_ref().map(|p| p.url.clone()),
            pac_warning,
            restore_pending: false,
            restore_damaged: false,
            connections: session.connections.load(Relaxed),
            bytes_in: session.bytes_in.load(Relaxed),
            bytes_out: session.bytes_out.load(Relaxed),
            last_error,
        }
    }

    pub async fn update_sites(&self, sites: &[RoutingSite]) {
        if let Some(worker) = &self.worker {
            let mut pac = worker.session.pac.lock().await;
            let rules = rules::enabled(sites);
            if *worker.session.rules.borrow() == rules {
                return;
            }
            worker.session.rules.send_replace(rules);
            if let Some(pac) = pac.as_mut() {
                pac.refresh().await;
            }
        }
    }

    pub fn start(
        &mut self,
        config: &RoutingConfig,
        secret: Option<String>,
    ) -> AppResult<oneshot::Receiver<AppResult<()>>> {
        if self.is_active() {
            return Err("网络分流已在启动或运行中".into());
        }
        let server = config.server.clone().ok_or("请先设置出口服务器")?;
        let rules = rules::enabled(&config.sites);
        if rules.is_empty() {
            return Err("请先添加并启用网站".into());
        }
        let auth = server.credentials(secret)?;
        let local_port = self.local_port.clone();
        let session = Arc::new(Session {
            stop: CancellationToken::new(),
            phase: watch::channel(("starting", None)).0,
            rules: watch::channel(rules).0,
            auto_pac: config.auto_pac,
            pac: Default::default(),
            connections: AtomicU32::new(0),
            bytes_in: AtomicU64::new(0),
            bytes_out: AtomicU64::new(0),
        });
        let (tx, rx) = oneshot::channel();
        let active = session.clone();
        let task = tokio::spawn(async move {
            let mut ready = Some(tx);
            let result = run(server, auth, &active, &mut ready, &local_port).await;
            local_port.store(0, Relaxed);
            if let Err(e) = &result {
                active.phase.send_replace(("error", Some(e.to_string())));
            }
            if let Some(tx) = ready {
                let _ = tx.send(result.and(Err("已取消启动分流".into())));
            } else if active.stop.is_cancelled() {
                return result;
            }
            Ok(())
        });
        self.worker = Some(Worker { session, task });
        Ok(rx)
    }

    pub async fn stop(&mut self) -> AppResult<()> {
        if let Some(worker) = self.worker.take() {
            worker.session.stop.cancel();
            worker
                .task
                .await
                .map_err(|e| AppError::internal(format!("网络分流任务异常：{e}")))??;
        }
        Ok(())
    }
}

async fn run(
    server: RoutingServer,
    auth: SshAuthMethod,
    session: &Arc<Session>,
    ready: &mut Option<oneshot::Sender<AppResult<()>>>,
    local_port: &AtomicU16,
) -> AppResult<()> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, server.local_port));
    let listener = TcpListener::bind(addr).await.map_err(|e| {
        AppError::other(format!(
            "无法监听本机 {addr}，请检查端口占用或更换端口：{e}"
        ))
    })?;
    local_port.store(server.local_port, Relaxed);
    let result = connect_and_serve(&listener, server, auth, session, ready).await;
    // 系统撤销本机 PAC 之前继续持有 SOCKS 端口，避免其他进程复用。
    if let Some(pac) = session.pac.lock().await.take() {
        pac.close().await?;
    }
    result
}

async fn connect_and_serve(
    listener: &TcpListener,
    server: RoutingServer,
    auth: SshAuthMethod,
    session: &Arc<Session>,
    ready: &mut Option<oneshot::Sender<AppResult<()>>>,
) -> AppResult<()> {
    let endpoint = Default::default();
    let mut backoff = 1;
    loop {
        let connect = ssh_auth::connect(
            &server.ssh_host,
            server.ssh_port,
            &server.ssh_user,
            &auth,
            &endpoint,
            |host, port| SshClient { host, port },
        );
        tokio::pin!(connect);
        let connected = loop {
            tokio::select! {
                biased;
                _ = session.stop.cancelled() => return Ok(()),
                result = &mut connect => break result,
                // 握手或重连期间拒绝请求，端口始终由本实例占用。
                client = listener.accept() => drop(client?),
            }
        };
        let error = match connected {
            Ok((handle, _socket)) => {
                if ready.is_some() {
                    let mut pac = session.pac.lock().await;
                    *pac = Some(
                        pac::Server::start(
                            session.rules.subscribe(),
                            server.local_port,
                            session.auto_pac,
                        )
                        .await?,
                    );
                    if session.stop.is_cancelled() {
                        return Ok(());
                    }
                }
                session.phase.send_replace(("running", None));
                if let Some(tx) = ready.take() {
                    let _ = tx.send(Ok(()));
                }
                let since = Instant::now();
                let result = serve(listener, handle, session).await;
                if session.stop.is_cancelled() {
                    return result;
                }
                if since.elapsed() >= Duration::from_secs(5) {
                    backoff = 1;
                }
                result
                    .err()
                    .unwrap_or_else(|| AppError::other("SSH 会话已断开"))
            }
            Err(e) => e,
        };
        // 首次启动将错误直接交给调用方。只有已建立过的会话在临时断线后重连。
        if ready.is_some() || !ssh_auth::can_retry(&error) {
            return Err(error);
        }
        session
            .phase
            .send_replace(("reconnecting", Some(error.to_string())));
        let wait = sleep(Duration::from_secs(backoff));
        tokio::pin!(wait);
        loop {
            tokio::select! {
                biased;
                _ = session.stop.cancelled() => return Ok(()),
                _ = &mut wait => break,
                client = listener.accept() => drop(client?),
            }
        }
        backoff = (backoff * 2).min(30);
    }
}

async fn serve(
    listener: &TcpListener,
    handle: client::Handle<SshClient>,
    session: &Arc<Session>,
) -> AppResult<()> {
    let ssh = Arc::new(handle);
    let mut requests = JoinSet::new();
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let result = loop {
        if ssh.is_closed() {
            break Ok(());
        }
        tokio::select! {
            biased;
            _ = session.stop.cancelled() => break Ok(()),
            _ = tick.tick() => continue,
            Some(done) = requests.join_next(), if !requests.is_empty() => match done {
                Ok(Ok(())) => {}
                Ok(Err(e)) => break Err(e),
                Err(e) => break Err(AppError::internal(format!("分流请求任务异常：{e}"))),
            },
            incoming = listener.accept(), if requests.len() < 64 => match incoming {
                Ok((socket, peer)) => {
                    requests.spawn(socks::forward(socket, peer, ssh.clone(), session.clone()));
                }
                Err(e) => break Err(AppError::other(format!("本机分流监听失败：{e}"))),
            },
        }
    };
    // 先丢弃所有流和未确认的通道，再释放其所属的 SSH 会话。
    requests.shutdown().await;
    session.connections.store(0, Relaxed);
    let handle = Arc::try_unwrap(ssh).map_err(|_| AppError::internal("分流 SSH 句柄仍被占用"))?;
    result.and(tunnel_io::disconnect(handle).await)
}
