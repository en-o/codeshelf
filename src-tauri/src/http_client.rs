//! 共享的 `reqwest::Client` 连接池。
//!
//! 每次请求都 `Client::builder().build()` 会反复解析系统根证书、构造 `rustls::ClientConfig`
//! 并新建连接池，既浪费 CPU/内存，又无法复用 HTTP/TCP Keep-Alive 连接。
//! 单次请求的自定义超时可通过 `RequestBuilder::timeout(...)` 按需覆盖。

use once_cell::sync::Lazy;
use std::time::Duration;

/// 默认复用客户端：适用于 LLM / API 请求 / Webhook / 诊断等常规场景。
static DEFAULT_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

/// 禁止自动跟随重定向的客户端：供本地服务反向代理如实透传上游 3xx 响应。
static NO_REDIRECT_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .tcp_keepalive(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

/// 面向流式大文件下载的客户端：不设整体超时（大文件可能超过 5 分钟），
/// 只设连接超时与单次读取超时（60s 无数据即断）。
static STREAM_DOWNLOAD_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

/// 面向本机自签证书调试（如 Netcat HTTP 自动发包）的宽松客户端：禁用系统代理、接受自签证书。
static INSECURE_LOCAL_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .no_proxy()
        .user_agent("CodeShelf-Netcat/1.0")
        .danger_accept_invalid_certs(true)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

pub fn default() -> &'static reqwest::Client {
    &DEFAULT_CLIENT
}

pub fn no_redirect() -> &'static reqwest::Client {
    &NO_REDIRECT_CLIENT
}

pub fn stream_download() -> &'static reqwest::Client {
    &STREAM_DOWNLOAD_CLIENT
}

pub fn insecure_local() -> &'static reqwest::Client {
    &INSECURE_LOCAL_CLIENT
}
