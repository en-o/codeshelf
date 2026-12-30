// 两个方向共用的 SSH 登录流程。连接目标只解析一次，交给握手、主机密钥检查和列表展示。
use super::SshAuthMethod;
use crate::error::{AppError, AppResult};
use russh::{
    client,
    keys::{load_secret_key, PrivateKey, PrivateKeyWithHashAlg},
};
use std::{
    fs,
    io::ErrorKind,
    net::Shutdown,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::{
    net::TcpStream,
    time::{timeout, Duration},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const AUTH_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) fn can_retry(error: &AppError) -> bool {
    matches!(error, AppError::Other(_) | AppError::Io(_))
}

impl From<russh::Error> for AppError {
    fn from(error: russh::Error) -> Self {
        use russh::Error::*;
        match error {
            Disconnect | HUP | ConnectionTimeout | KeepaliveTimeout | InactivityTimeout
            | SendError | RecvError | IO(_) | Elapsed(_) => {
                Self::other(format!("SSH 连接中断：{error}"))
            }
            NoAuthMethod => Self::SshPermanent("SSH 认证被拒绝，服务器没有提供其他认证方式".into()),
            _ => Self::SshPermanent(format!("SSH 协议或认证错误：{error}")),
        }
    }
}

#[cfg(not(test))]
pub(super) fn home_dir() -> AppResult<PathBuf> {
    dirs::home_dir().ok_or_else(|| AppError::SshPermanent("找不到用户主目录".into()))
}

#[cfg(test)]
pub(super) fn home_dir() -> AppResult<PathBuf> {
    static HOME: std::sync::LazyLock<PathBuf> =
        std::sync::LazyLock::new(|| crate::storage::unique_test_dir("codeshelf-test-ssh"));
    Ok(HOME.clone())
}

fn expand_home(path: &Path) -> AppResult<PathBuf> {
    match path.strip_prefix("~") {
        Ok(rest) => Ok(home_dir()?.join(rest)),
        Err(_) => Ok(path.to_owned()),
    }
}

fn config_text() -> AppResult<String> {
    match fs::read_to_string(home_dir()?.join(".ssh/config")) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(AppError::SshPermanent(format!(
            "读取 ~/.ssh/config 失败：{e}"
        ))),
    }
}

// OpenSSH 允许 key value、key=value、key = value。列表与拨号使用同一种拆分，
// 避免列表能选中却忽略了其 Port、ProxyJump 等选项。
fn option(line: &str) -> Option<(&str, &str)> {
    let line = line.trim();
    if line.starts_with('#') {
        return None;
    }
    let (key, rest) = line.split_at(line.find(|c: char| c == '=' || c.is_whitespace())?);
    let rest = rest.trim_start();
    let value = rest.strip_prefix('=').unwrap_or(rest).trim_start();
    let mut quote = None;
    for (index, ch) in value.char_indices() {
        match ch {
            '"' | '\'' if quote.is_none() => quote = Some(ch),
            _ if quote == Some(ch) => quote = None,
            '#' if quote.is_none() && value[..index].ends_with(char::is_whitespace) => {
                return Some((key, value[..index].trim_end()));
            }
            _ => {}
        }
    }
    Some((key, value))
}

fn unquote(value: &str) -> &str {
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|s| s.strip_suffix(quote))
        {
            return inner;
        }
    }
    value
}

pub(super) fn list_host_aliases_from_config() -> AppResult<Vec<String>> {
    let mut aliases = Vec::new();
    for (key, value) in config_text()?.lines().filter_map(option) {
        if !key.eq_ignore_ascii_case("host") {
            continue;
        }
        for pattern in value.split_whitespace().map(unquote) {
            if !pattern.contains(['*', '?', '!']) && !aliases.iter().any(|a| a == pattern) {
                aliases.push(pattern.to_owned());
            }
        }
    }
    Ok(aliases)
}

pub(super) fn validate_endpoint(host: &str, port: u16) -> AppResult<()> {
    if host.is_empty()
        || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
        || !host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err(AppError::SshPermanent(
            "请填写 SSH 主机名或 IP 地址，端口请单独填写".into(),
        ));
    }
    if port == 0 {
        return Err(AppError::SshPermanent("SSH 端口必须为 1–65535".into()));
    }
    Ok(())
}

struct Target {
    host: String,
    port: u16,
    user: String,
}

impl Target {
    fn new(host: &str, port: u16, user: &str) -> AppResult<Self> {
        let host = host.trim();
        let user = user.trim();
        validate_endpoint(host, port)?;
        if user.is_empty() {
            return Err(AppError::SshPermanent("SSH 用户名不能为空".into()));
        }
        Ok(Self {
            host: host.into(),
            port,
            user: user.into(),
        })
    }
}

// OpenSSH 主机模式只有 * 和 ? 是通配符，[host]:port 中的方括号按原文匹配。
fn match_host_pattern(pattern: &str, host: &str) -> AppResult<bool> {
    if !pattern.contains(['*', '?']) {
        return Ok(pattern.eq_ignore_ascii_case(host));
    }
    let pattern = regex::escape(pattern)
        .replace(r"\*", ".*")
        .replace(r"\?", ".");
    let re = regex::Regex::new(&format!(r"(?i)\A{pattern}\z"))
        .map_err(|e| AppError::SshPermanent(format!("SSH 主机匹配规则无效：{e}")))?;
    Ok(re.is_match(host))
}

pub(super) fn match_host_patterns<'a>(
    patterns: impl Iterator<Item = &'a str>,
    host: &str,
) -> AppResult<bool> {
    let mut included = false;
    for pattern in patterns {
        let negative = pattern.strip_prefix('!');
        if match_host_pattern(negative.unwrap_or(pattern), host)? {
            if negative.is_some() {
                return Ok(false);
            }
            included = true;
        }
    }
    Ok(included)
}

// Host 使用原始别名，Match host 使用此前已解析的 HostName。
// 不执行 Match exec，也不把无法解释的条件内容并入前一个 Host。
fn match_condition(value: &str, cfg: &russh_config::Config) -> AppResult<bool> {
    let mut words = value.split_whitespace().map(unquote);
    match (words.next(), words.next(), words.next()) {
        (Some(key), None, None) if key.eq_ignore_ascii_case("all") => Ok(true),
        (Some(key), Some(patterns), None) if key.eq_ignore_ascii_case("host") => {
            match_host_patterns(patterns.split(','), cfg.host())
        }
        (Some(key), Some(patterns), None) if key.eq_ignore_ascii_case("originalhost") => {
            match_host_patterns(patterns.split(','), &cfg.host_name)
        }
        _ => Err(AppError::SshPermanent(
            "SSH 别名仅支持 Match host、originalhost 或 all，请改用手动填写服务器地址".into(),
        )),
    }
}

fn resolve_alias(text: &str, alias: &str) -> AppResult<(Target, Vec<PathBuf>)> {
    let alias = alias.trim();
    if alias.is_empty() {
        return Err(AppError::SshPermanent("请填写 SSH Host 别名".into()));
    }
    // russh-config 0.58 不接受首个 Host 前的全局选项，也不识别 Match 边界。
    // 按文件顺序只收集直连所需的选项，单值取首次命中，IdentityFile 可累积。
    let mut cfg = russh_config::Config::default(alias);
    let mut active = true;
    let mut paths = Vec::new();
    let mut proxy = None;
    for (key, raw) in text.lines().filter_map(option) {
        let value = unquote(raw);
        match key.to_ascii_lowercase().as_str() {
            "host" => active = match_host_patterns(raw.split_whitespace().map(unquote), alias)?,
            "match" => active = match_condition(raw, &cfg)?,
            _ if !active => continue,
            "hostname" => {
                cfg.host_config
                    .hostname
                    .get_or_insert_with(|| value.to_owned());
            }
            "user" => {
                cfg.user.get_or_insert_with(|| value.to_owned());
            }
            "port" if cfg.port.is_none() => {
                cfg.port = Some(
                    value
                        .parse()
                        .map_err(|_| AppError::SshPermanent("SSH 端口必须为 1–65535".into()))?,
                );
            }
            "identityfile" => paths.push(PathBuf::from(value)),
            "proxyjump" | "proxycommand" => {
                proxy.get_or_insert(value);
            }
            "include" => {
                return Err(AppError::SshPermanent(
                    "SSH 别名暂不支持 Include，请手动填写服务器地址和私钥路径".into(),
                ));
            }
            _ => {}
        }
    }
    if proxy.is_some_and(|value| !value.eq_ignore_ascii_case("none")) {
        return Err(AppError::SshPermanent(
            "SSH 别名暂不支持 ProxyJump 或 ProxyCommand，请选择可直连的主机".into(),
        ));
    }
    let target = Target::new(cfg.host(), cfg.port(), &cfg.user())?;
    if paths.is_empty() {
        return Err(AppError::SshPermanent(format!(
            "未找到别名 {alias} 的 IdentityFile，请检查 ~/.ssh/config。别名模式不使用 SSH Agent"
        )));
    }
    Ok((target, paths))
}

enum Credentials {
    Password(String),
    Keys(Vec<PrivateKey>),
}

fn prepare(
    host: &str,
    port: u16,
    user: &str,
    auth: SshAuthMethod,
) -> AppResult<(Target, Credentials)> {
    let (target, paths, passphrase, alias) = match auth {
        SshAuthMethod::Password { password } => {
            let target = Target::new(host, port, user)?;
            if password.is_empty() {
                return Err(AppError::SshPermanent("请补充 SSH 密码".into()));
            }
            return Ok((target, Credentials::Password(password)));
        }
        SshAuthMethod::Key {
            key_path,
            passphrase,
        } => {
            let target = Target::new(host, port, user)?;
            if key_path.trim().is_empty() {
                return Err(AppError::SshPermanent("请补充 SSH 私钥路径".into()));
            }
            (
                target,
                vec![PathBuf::from(key_path.trim())],
                passphrase,
                false,
            )
        }
        SshAuthMethod::SshConfig { host_alias } => {
            let (target, paths) = resolve_alias(&config_text()?, &host_alias)?;
            (target, paths, None, true)
        }
    };
    let mut keys = Vec::new();
    let mut last_error = String::new();
    for path in paths {
        let path = expand_home(&path)?;
        if !path.is_file() {
            last_error = "路径不存在或不是普通文件".to_string();
            continue;
        }
        let pp = passphrase.as_deref().filter(|s| !s.is_empty());
        match load_secret_key(path, pp) {
            Ok(key) => keys.push(key),
            Err(e) => last_error = e.to_string(),
        }
    }
    if keys.is_empty() {
        let hint = if alias {
            "请检查 IdentityFile；加密私钥请改用私钥模式并填写口令"
        } else {
            "请检查文件路径、私钥格式和口令"
        };
        return Err(AppError::SshPermanent(format!(
            "加载 SSH 私钥失败：{last_error}。{hint}"
        )));
    }
    Ok((target, Credentials::Keys(keys)))
}

// russh 在收到协议标识后会独立启动会话任务。密钥交换阶段它不读控制通道，
// 单独丢弃 connect_stream future 无法让它退出。守卫与会话同寿命，取消、超时或停止
// 后关停底层 TCP，即使 russh 此时阻塞在写入、还没处理 disconnect 消息也能被唤醒。
pub(super) struct SessionSocket(socket2::Socket);

impl Drop for SessionSocket {
    fn drop(&mut self) {
        let _ = self.0.shutdown(Shutdown::Both);
    }
}

pub(super) async fn connect<H>(
    host: &str,
    port: u16,
    user: &str,
    auth: &SshAuthMethod,
    endpoint: &Mutex<Option<(String, u16, String)>>,
    handler: impl FnOnce(String, u16) -> H,
) -> AppResult<(client::Handle<H>, SessionSocket)>
where
    H: client::Handler<Error = AppError> + Send + 'static,
{
    let (host, user, auth) = (host.to_owned(), user.to_owned(), auth.clone());
    let (target, credentials) = timeout(
        AUTH_TIMEOUT,
        tokio::task::spawn_blocking(move || prepare(&host, port, &user, auth)),
    )
    .await
    .map_err(|_| AppError::SshPermanent("读取 SSH 配置或私钥超时".into()))?
    .map_err(|e| AppError::internal(format!("读取 SSH 配置任务失败：{e}")))??;
    let Target { host, port, user } = target;
    *endpoint.lock().unwrap() = Some((host.clone(), port, user.clone()));

    let (mut session, guard) =
        open_session(&host, port, handler(host.clone(), port), HANDSHAKE_TIMEOUT).await?;
    timeout(AUTH_TIMEOUT, authenticate(&mut session, &user, credentials))
        .await
        .map_err(|_| AppError::other(format!("SSH 认证超时（{host}:{port}）")))??;
    Ok((session, guard))
}

async fn open_session<H: client::Handler<Error = AppError> + Send + 'static>(
    host: &str,
    port: u16,
    handler: H,
    handshake_timeout: Duration,
) -> AppResult<(client::Handle<H>, SessionSocket)> {
    let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| AppError::other(format!("连接 SSH 服务器 {host}:{port} 超时")))?
        .map_err(|e| AppError::other(format!("无法连接 SSH 服务器 {host}:{port}：{e}")))?;
    let guard = SessionSocket(socket2::SockRef::from(&stream).try_clone()?);
    let config = client::Config {
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(10)),
        keepalive_max: 3,
        ..Default::default()
    };
    let session = timeout(
        handshake_timeout,
        client::connect_stream(Arc::new(config), stream, handler),
    )
    .await
    .map_err(|_| AppError::other(format!("SSH 握手超时（{host}:{port}）")))??;
    Ok((session, guard))
}

pub(super) async fn probe<H: client::Handler<Error = AppError> + Send + 'static>(
    host: &str,
    port: u16,
    handler: H,
) -> AppResult<()> {
    validate_endpoint(host, port)?;
    open_session(host, port, handler, HANDSHAKE_TIMEOUT)
        .await
        .map(|_| ())
}

// russh 0.60 在认证期间断线和服务端拒绝所有认证方式时都会返回空方法列表。
// 两条路径都会结束会话。读取退出原因，保留 NoAuthMethod 与网络中断的区别。
async fn auth_accepted(
    session: &mut client::Handle<impl client::Handler<Error = AppError>>,
    result: client::AuthResult,
) -> AppResult<bool> {
    match result {
        client::AuthResult::Success => Ok(true),
        client::AuthResult::Failure {
            remaining_methods, ..
        } if remaining_methods.is_empty() => {
            session.await?;
            Err(AppError::other("SSH 认证期间连接中断"))
        }
        client::AuthResult::Failure { .. } => Ok(false),
    }
}

async fn authenticate<H: client::Handler<Error = AppError>>(
    session: &mut client::Handle<H>,
    user: &str,
    credentials: Credentials,
) -> AppResult<()> {
    match credentials {
        Credentials::Password(password) => {
            let result = session.authenticate_password(user, password).await?;
            if auth_accepted(session, result).await? {
                return Ok(());
            }
            Err(AppError::SshPermanent(
                "SSH 密码认证被拒绝，请检查用户名、密码和服务端认证方式".into(),
            ))
        }
        Credentials::Keys(keys) => {
            let hash = session.best_supported_rsa_hash().await?.flatten();
            for key in keys {
                let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash);
                let result = session.authenticate_publickey(user, key).await?;
                if auth_accepted(session, result).await? {
                    return Ok(());
                }
            }
            Err(AppError::SshPermanent(
                "SSH 私钥认证被拒绝，请检查用户名与服务器授权的公钥".into(),
            ))
        }
    }
}

#[cfg(test)]
mod tests;
