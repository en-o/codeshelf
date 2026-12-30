use super::super::tunnel_store::config;
use super::{RoutingAuth, RoutingConfig, RoutingDomain, RoutingServer, RoutingSite};
use crate::error::{AppError, AppResult};
use crate::storage;
use sqlx::SqlitePool;

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Preference {
    manual_pac: bool,
}

pub(super) fn save_auto_pac(enabled: bool) -> AppResult<()> {
    let cfg = config()?;
    cfg.ensure_dirs()?;
    storage::save_json_atomic(
        &cfg.data_dir.join("routing-preference.json"),
        &Preference {
            manual_pac: !enabled,
        },
        "网络分流偏好",
    )
}

pub(super) async fn load(db: &SqlitePool) -> AppResult<RoutingConfig> {
    let mut tx = db.begin().await?;
    type ServerRow = (
        String,
        u16,
        String,
        String,
        Option<String>,
        Option<String>,
        u16,
    );
    let row: Option<ServerRow> = sqlx::query_as(
        "SELECT ssh_host, ssh_port, ssh_user, auth_type, key_path, host_alias, local_port
         FROM routing_server WHERE id = 1",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let server = if let Some((ssh_host, ssh_port, ssh_user, kind, path, alias, local_port)) = row {
        let auth = match (kind.as_str(), path, alias) {
            ("key", Some(key_path), None) => RoutingAuth::Key { key_path },
            ("password", None, None) => RoutingAuth::Password,
            ("sshConfig", None, Some(host_alias)) => RoutingAuth::SshConfig { host_alias },
            _ => return Err(AppError::other("网络分流的服务器认证配置无效")),
        };
        Some(RoutingServer {
            ssh_host,
            ssh_port,
            ssh_user,
            auth,
            local_port,
        })
    } else {
        None
    };

    // 保持网站及组内域名的录入顺序。若迁移补建了域名表，仍能编辑原网站。
    type SiteRow = (String, String, bool, Option<String>, Option<bool>);
    let rows: Vec<SiteRow> = sqlx::query_as(
        "SELECT s.id, s.name, s.enabled, d.host, d.include_subdomains
         FROM routing_sites s LEFT JOIN routing_domains d ON d.site_id = s.id
         ORDER BY s.rowid, d.rowid",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut sites: Vec<RoutingSite> = Vec::new();
    for (id, name, enabled, host, include_subdomains) in rows {
        let domain = host
            .zip(include_subdomains)
            .map(|(host, include_subdomains)| RoutingDomain {
                host,
                include_subdomains,
            });
        if let Some(site) = sites.last_mut().filter(|site| site.id == id) {
            site.domains.extend(domain);
        } else {
            sites.push(RoutingSite {
                id,
                name,
                enabled,
                domains: domain.into_iter().collect(),
            });
        }
    }
    let pref: Preference = storage::load_json_checked(
        &config()?.data_dir.join("routing-preference.json"),
        "网络分流偏好",
    )?;
    Ok(RoutingConfig {
        server,
        sites,
        auto_pac: !pref.manual_pac,
    })
}

pub(super) async fn save_server(db: &SqlitePool, server: &RoutingServer) -> AppResult<()> {
    let (kind, path, alias) = match &server.auth {
        RoutingAuth::Key { key_path } => ("key", Some(key_path), None),
        RoutingAuth::Password => ("password", None, None),
        RoutingAuth::SshConfig { host_alias } => ("sshConfig", None, Some(host_alias)),
    };
    sqlx::query(
        "INSERT INTO routing_server (id, ssh_host, ssh_port, ssh_user, auth_type, key_path, host_alias, local_port)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET ssh_host = excluded.ssh_host, ssh_port = excluded.ssh_port,
             ssh_user = excluded.ssh_user, auth_type = excluded.auth_type, key_path = excluded.key_path,
             host_alias = excluded.host_alias, local_port = excluded.local_port",
    )
    .bind(&server.ssh_host)
    .bind(server.ssh_port)
    .bind(&server.ssh_user)
    .bind(kind)
    .bind(path)
    .bind(alias)
    .bind(server.local_port)
    .execute(db)
    .await?;
    Ok(())
}

pub(super) async fn save_site(db: &SqlitePool, site: &RoutingSite) -> AppResult<()> {
    let mut tx = db.begin().await?;
    sqlx::query(
        "INSERT INTO routing_sites (id, name, enabled) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, enabled = excluded.enabled",
    )
    .bind(&site.id)
    .bind(&site.name)
    .bind(site.enabled)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM routing_domains WHERE site_id = ?")
        .bind(&site.id)
        .execute(&mut *tx)
        .await?;
    for domain in &site.domains {
        sqlx::query(
            "INSERT INTO routing_domains (site_id, host, include_subdomains) VALUES (?, ?, ?)",
        )
        .bind(&site.id)
        .bind(&domain.host)
        .bind(domain.include_subdomains)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(super) async fn delete_site(db: &SqlitePool, id: &str) -> AppResult<()> {
    let result = sqlx::query("DELETE FROM routing_sites WHERE id = ?")
        .bind(id)
        .execute(db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::invalid("要删除的分流网站不存在"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup(db: &SqlitePool) {
        sqlx::raw_sql(include_str!(
            "../../../storage/migrations/v8_network_routing.sql"
        ))
        .execute(db)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn only_public_server_configuration_survives_restart() {
        const SECRET: &str = "test-only-secret-do-not-persist";
        let path = std::env::temp_dir().join(format!(
            "codeshelf-routing-{}-{}.db",
            std::process::id(),
            crate::commands::toolbox::generate_id()
        ));
        std::fs::File::create_new(&path).unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
        let db = SqlitePool::connect_with(options.clone()).await.unwrap();
        setup(&db).await;
        let config = load(&db).await.unwrap();
        assert!(config.server.is_none() && config.sites.is_empty());
        for auth in [
            RoutingAuth::Key {
                key_path: "test-path".into(),
            },
            RoutingAuth::SshConfig {
                host_alias: "test-alias".into(),
            },
            RoutingAuth::Password,
        ] {
            let server = RoutingServer {
                ssh_host: "server.example".into(),
                ssh_port: 50000,
                ssh_user: "test".into(),
                auth,
                local_port: 65535,
            };
            let credentials = server.credentials(Some(SECRET.into())).unwrap();
            assert!(!format!("{credentials:?}").contains(SECRET));
            save_server(&db, &server).await.unwrap();
            let current = load(&db).await.unwrap().server.unwrap();
            assert_eq!(
                serde_json::to_value(current).unwrap(),
                serde_json::to_value(server).unwrap()
            );
        }
        let row: (i64, i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COUNT(key_path), COUNT(host_alias) FROM routing_server",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(row, (1, 0, 0));
        db.close().await;
        let bytes = std::fs::read(&path).unwrap();
        assert!(!bytes.windows(SECRET.len()).any(|w| w == SECRET.as_bytes()));
        let db = SqlitePool::connect_with(options).await.unwrap();
        let server = load(&db).await.unwrap().server.unwrap();
        assert!(matches!(server.auth, RoutingAuth::Password));
        assert!(server.credentials(None).is_err());
        db.close().await;
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn site_edits_are_atomic_and_shared_domains_survive_deletion() {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        setup(&db).await;
        let shared = || RoutingDomain {
            host: "cdn.example".into(),
            include_subdomains: false,
        };
        let mut first = RoutingSite {
            id: "a".into(),
            name: "原网站".into(),
            enabled: true,
            domains: vec![
                RoutingDomain {
                    host: "shop.example".into(),
                    include_subdomains: true,
                },
                shared(),
            ],
        };
        let second = RoutingSite {
            id: "b".into(),
            name: "另一个网站".into(),
            enabled: false,
            domains: vec![shared()],
        };
        save_site(&db, &first).await.unwrap();
        save_site(&db, &second).await.unwrap();

        // 第二条域名违反唯一约束，整组变更（含已写入的网站名称和开关）都需回滚。
        first.name = "新名称".into();
        first.enabled = false;
        first.domains = vec![shared(), shared()];
        assert!(save_site(&db, &first).await.is_err());
        let sites = load(&db).await.unwrap().sites;
        assert_eq!(sites.len(), 2);
        assert_eq!(sites[0].name, "原网站");
        assert!(sites[0].enabled);
        assert_eq!(sites[0].domains.len(), 2);
        assert_eq!(sites[0].domains[0].host, "shop.example");
        assert!(sites[0].domains[0].include_subdomains);
        assert_eq!(sites[0].domains[1].host, "cdn.example");

        first.domains.pop();
        save_site(&db, &first).await.unwrap();
        let sites = load(&db).await.unwrap().sites;
        assert_eq!(sites[0].name, "新名称");
        assert!(!sites[0].enabled);
        assert_eq!(sites[0].domains.len(), 1);
        delete_site(&db, "a").await.unwrap();
        let remaining: Vec<(String, String)> =
            sqlx::query_as("SELECT site_id, host FROM routing_domains")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(remaining, [("b".into(), "cdn.example".into())]);
        assert!(delete_site(&db, "a").await.is_err());
    }
}
