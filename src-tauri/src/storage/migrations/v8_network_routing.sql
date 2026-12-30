-- 单个出口，仅保存认证方式及公开配置。密码和私钥口令只在启动时输入。
CREATE TABLE IF NOT EXISTS routing_server (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    ssh_host TEXT NOT NULL,
    ssh_port INTEGER NOT NULL CHECK (ssh_port BETWEEN 1 AND 65535),
    ssh_user TEXT NOT NULL,
    auth_type TEXT NOT NULL CHECK (auth_type IN ('key', 'password', 'sshConfig')),
    key_path TEXT,
    host_alias TEXT,
    local_port INTEGER NOT NULL CHECK (local_port BETWEEN 1 AND 65535)
);

CREATE TABLE IF NOT EXISTS routing_sites (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

CREATE TABLE IF NOT EXISTS routing_domains (
    site_id TEXT NOT NULL REFERENCES routing_sites(id) ON DELETE CASCADE,
    host TEXT NOT NULL,
    include_subdomains INTEGER NOT NULL CHECK (include_subdomains IN (0, 1)),
    PRIMARY KEY (site_id, host)
);
