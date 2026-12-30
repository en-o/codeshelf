use super::{RoutingDomain, RoutingPreview, RoutingSite};
use crate::error::{AppError, AppResult};
use std::collections::HashSet;
use url::{Host, Url};

// URL 的域名解析统一处理大小写、国际化域名、IPv4 简写等。保存和 SSH 都只用规范域名。
pub(super) fn hostname(input: &str) -> AppResult<String> {
    let Ok(Host::Domain(mut host)) = Host::parse(input) else {
        return Err(AppError::invalid("请填写有效的网站域名，不支持 IP 地址"));
    };
    if host.ends_with('.') {
        host.pop();
    }
    if host.len() > 253
        || !host.contains('.')
        || host.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(AppError::invalid("请填写完整域名，不要加通配符"));
    }
    Ok(host)
}

fn parse_input(input: &str) -> AppResult<(String, bool)> {
    let input = input.trim();
    let url = if input
        .split_once("://")
        .is_some_and(|(scheme, _)| !scheme.contains(['/', '?', '#']))
    {
        Url::parse(input)
    } else {
        Url::parse(&format!("https://{input}"))
    }
    .map_err(|_| AppError::invalid("请输入网站域名或 HTTP(S) 网址"))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || input.contains('\\')
    {
        return Err(AppError::invalid("请填写域名或不含账号密码的 HTTP(S) 网址"));
    }
    let host = hostname(url.host_str().ok_or("网址缺少域名")?)?;
    Ok((host, url.scheme() == "https" && url.port().is_none()))
}

impl RoutingSite {
    pub(super) fn normalize(&mut self) -> AppResult<()> {
        self.name = self.name.trim().to_owned();
        if self.name.is_empty() || self.domains.is_empty() {
            return Err(AppError::invalid("请填写网站名称并添加至少一个域名"));
        }
        let mut seen = HashSet::new();
        for domain in &mut self.domains {
            domain.host = parse_input(&domain.host)?.0;
            if !seen.insert(&domain.host) {
                return Err(AppError::invalid(format!(
                    "当前网站已包含域名 {}",
                    domain.host
                )));
            }
        }
        Ok(())
    }
}

impl RoutingDomain {
    fn matches(&self, host: &str) -> bool {
        self.host == host
            || (self.include_subdomains
                && host
                    .strip_suffix(&self.host)
                    .is_some_and(|prefix| prefix.ends_with('.')))
    }
}

pub(super) fn enabled(sites: &[RoutingSite]) -> Vec<RoutingDomain> {
    sites
        .iter()
        .filter(|s| s.enabled)
        .flat_map(|s| s.domains.iter())
        .cloned()
        .collect()
}

pub(super) fn allowed(rules: &[RoutingDomain], host: &str) -> bool {
    rules.iter().any(|d| d.matches(host))
}

pub(super) fn preview(sites: &[RoutingSite], input: &str) -> AppResult<RoutingPreview> {
    let (host, https) = parse_input(input)?;
    let sites = sites
        .iter()
        .filter(|s| https && s.enabled && allowed(&s.domains, &host))
        .map(|s| s.name.clone())
        .collect();
    Ok(RoutingPreview { host, sites })
}

// 只嵌入启用域名、匹配方式和回环地址。命中时不返回 DIRECT 备选，也不在本机解析域名。
pub(super) fn pac(sites: &[RoutingSite], port: u16) -> AppResult<String> {
    pac_domains(&enabled(sites), port)
}

pub(super) fn pac_domains(rules: &[RoutingDomain], port: u16) -> AppResult<String> {
    let domains = serde_json::to_string(rules)?;
    Ok(format!(
        r#"function FindProxyForURL(url, host) {{
  if (!/^https:\/\/[^/:?#]+(:443)?([/?#]|$)/i.test(url)) return "DIRECT";
  host = host.toLowerCase().replace(/\.$/, "");
  var rules = {domains};
  for (var i = 0; i < rules.length; i++) {{
    var rule = rules[i];
    if (host === rule.host ||
        (rule.includeSubdomains && host.slice(-rule.host.length - 1) === "." + rule.host)) {{
      return "SOCKS5 127.0.0.1:{port}";
    }}
  }}
  return "DIRECT";
}}
"#
    ))
}
