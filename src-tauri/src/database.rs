use rusqlite::{params, Connection};
#[cfg(debug_assertions)]
use std::fs;
use std::path::{Path, PathBuf};

use crate::{utc_now, AppError};

#[cfg(test)]
#[path = "credential_vault_e0_tests.rs"]
mod credential_vault_e0_tests;

const CORE_SCHEMA_BASELINE_VERSION: i64 = 1;
const CORE_SCHEMA_BASELINE_NAME: &str = "legacy-v1.2.2-baseline";
const BACKUP_PREFERENCE_VERSION: i64 = 2;
const BACKUP_PREFERENCE_NAME: &str = "repository-backup-preference";
const DISTRIBUTION_NAME: &str = "skill-projects-and-links";
const MIGRATION_SAVEPOINT: &str = "skill_repo_tracker_core_migration";

pub(super) fn database_path_for_run(data_dir: &Path) -> Result<(PathBuf, bool), AppError> {
    #[cfg(debug_assertions)]
    if let Some(value) = std::env::var_os("SRT_DEBUG_DATABASE_PATH") {
        let path = PathBuf::from(value);
        let parent = path.parent().ok_or_else(|| {
            AppError::new(
                "debug_database_path_invalid",
                "调试数据库必须位于系统临时目录中。",
            )
        })?;
        fs::create_dir_all(parent)?;
        let resolved_parent = parent.canonicalize()?;
        let resolved_temp = std::env::temp_dir().canonicalize()?;
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if !resolved_parent.starts_with(&resolved_temp)
            || !file_name.starts_with("skill-repo-tracker-prompt-debug-")
            || !file_name.ends_with(".sqlite")
        {
            return Err(AppError::new(
                "debug_database_path_invalid",
                "调试数据库必须位于系统临时目录，且文件名使用 skill-repo-tracker-prompt-debug-*.sqlite。",
            ));
        }
        return Ok((resolved_parent.join(file_name), true));
    }
    Ok((data_dir.join("skill-repo-tracker.sqlite"), false))
}

/// Reject unknown or rewritten history before startup mutates the database.
pub(super) fn preflight_core_schema(conn: &Connection) -> Result<(), AppError> {
    checked_core_version(conn).map(|_| ())
}

fn checked_core_version(conn: &Connection) -> Result<i64, AppError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(0);
    }
    let mut statement =
        conn.prepare("SELECT version, name FROM schema_migrations ORDER BY version")?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    let expected = [
        (CORE_SCHEMA_BASELINE_VERSION, CORE_SCHEMA_BASELINE_NAME),
        (BACKUP_PREFERENCE_VERSION, BACKUP_PREFERENCE_NAME),
        (3, DISTRIBUTION_NAME),
    ];
    let mut current = 0;
    for (index, row) in rows.enumerate() {
        let (version, name) = row?;
        if expected.get(index).copied() != Some((version, name.as_str())) {
            return Err(AppError::with_details(
                "schema_migration_history_conflict",
                "数据库迁移历史与当前应用不兼容。",
                format!("version={version} name={name}"),
            ));
        }
        current = version;
    }
    Ok(current)
}

/// Published migrations remain immutable; every upgrade shares one savepoint.
pub(super) fn run_core_migrations(
    conn: &Connection,
    legacy_upgrade: impl FnOnce(&Connection) -> Result<(), AppError>,
) -> Result<(), AppError> {
    // Only this entry point verifies the physical schema. Snapshot and prompt
    // preflights need the ledger only, so a normal startup scans skills once.
    if checked_core_version(conn)? == 3 {
        return crate::skill_schema::validate_distribution(conn);
    }
    conn.execute_batch(&format!("SAVEPOINT {MIGRATION_SAVEPOINT}"))?;
    let result = (|| {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
               version INTEGER PRIMARY KEY,
               name TEXT NOT NULL UNIQUE,
               applied_at TEXT NOT NULL
             )",
        )?;
        let baseline_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            params![CORE_SCHEMA_BASELINE_VERSION],
            |row| row.get(0),
        )?;
        if !baseline_exists {
            legacy_upgrade(conn)?;
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
                params![
                    CORE_SCHEMA_BASELINE_VERSION,
                    CORE_SCHEMA_BASELINE_NAME,
                    utc_now()
                ],
            )?;
        }
        let preference_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            params![BACKUP_PREFERENCE_VERSION],
            |row| row.get(0),
        )?;
        if !preference_exists {
            conn.execute_batch(
                "ALTER TABLE repositories ADD COLUMN backup_enabled INTEGER NOT NULL DEFAULT 1
                 CHECK (backup_enabled IN (0, 1))",
            )?;
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
                params![BACKUP_PREFERENCE_VERSION, BACKUP_PREFERENCE_NAME, utc_now()],
            )?;
        }
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=3)",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            crate::skill_schema::migrate_distribution(conn)?;
            conn.execute(
                "INSERT INTO schema_migrations(version,name,applied_at) VALUES (3,?1,?2)",
                params![DISTRIBUTION_NAME, utc_now()],
            )?;
        }
        crate::skill_schema::validate_distribution(conn)
    })();

    match result {
        Ok(()) => match conn.execute_batch(&format!("RELEASE {MIGRATION_SAVEPOINT}")) {
            Ok(()) => Ok(()),
            Err(release_error) => {
                match conn.execute_batch(&format!(
                    "ROLLBACK TO {MIGRATION_SAVEPOINT}; RELEASE {MIGRATION_SAVEPOINT}"
                )) {
                    Ok(()) => Err(release_error.into()),
                    Err(rollback_error) => Err(AppError::with_details(
                        "sqlite_error",
                        "SQLite 操作失败。",
                        format!(
                            "migration release failed: {release_error}; rollback failed: {rollback_error}"
                        ),
                    )),
                }
            }
        },
        Err(error) => match conn.execute_batch(&format!(
            "ROLLBACK TO {MIGRATION_SAVEPOINT}; RELEASE {MIGRATION_SAVEPOINT}"
        )) {
            Ok(()) => Err(error),
            Err(rollback_error) => {
                let rollback_details = format!("migration rollback failed: {rollback_error}");
                let details = match error.details {
                    Some(original_details) => {
                        format!("{original_details}; {rollback_details}")
                    }
                    None => rollback_details,
                };
                Err(AppError::with_details(error.code, error.message, details))
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::{
        get_setting, migrate, path_string, seed_settings, set_setting, settings_from_db,
        sync_targets_from_db, UpdateSettingsRequest,
    };

    const CORE_SCHEMA_FIXTURES: [(&str, &str); 3] = [
        (
            "v1.1.12",
            include_str!("../tests/fixtures/core-schema/v1.1.12.sql"),
        ),
        (
            "v1.2.0",
            include_str!("../tests/fixtures/core-schema/v1.2.0.sql"),
        ),
        (
            "v1.2.2",
            include_str!("../tests/fixtures/core-schema/v1.2.2.sql"),
        ),
    ];

    #[test]
    fn rejects_a_rewritten_published_migration() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               name TEXT NOT NULL UNIQUE,
               applied_at TEXT NOT NULL
             );
             INSERT INTO schema_migrations(version, name, applied_at)
             VALUES (1, 'rewritten-history', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
        let legacy_called = Cell::new(false);

        let error = run_core_migrations(&conn, |_| {
            legacy_called.set(true);
            Ok(())
        })
        .unwrap_err();

        assert_eq!(error.code, "schema_migration_history_conflict");
        assert!(!legacy_called.get());
    }

    #[test]
    fn rejects_an_unknown_future_migration_instead_of_opening_a_newer_database() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               name TEXT NOT NULL UNIQUE,
               applied_at TEXT NOT NULL
             );
             INSERT INTO schema_migrations(version, name, applied_at) VALUES
               (1, 'legacy-v1.2.2-baseline', '2026-01-01T00:00:00Z'),
               (3, 'future-schema-owned-by-a-newer-app', '2026-09-02T00:00:00Z');",
        )
        .unwrap();
        let legacy_called = Cell::new(false);

        let error = run_core_migrations(&conn, |_| {
            legacy_called.set(true);
            Ok(())
        })
        .unwrap_err();

        assert_eq!(error.code, "schema_migration_history_conflict");
        assert!(!legacy_called.get());
    }

    #[test]
    fn recorded_baseline_never_replays_the_legacy_upgrade() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               name TEXT NOT NULL UNIQUE,
               applied_at TEXT NOT NULL
             );
             INSERT INTO schema_migrations(version, name, applied_at)
             VALUES (1, 'legacy-v1.2.2-baseline', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
        crate::migrate_legacy_schema(&conn).unwrap();
        let legacy_called = Cell::new(false);

        run_core_migrations(&conn, |_| {
            legacy_called.set(true);
            Ok(())
        })
        .unwrap();

        assert!(!legacy_called.get());
    }

    #[test]
    fn backup_preference_upgrade_preserves_existing_rows_and_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        crate::migrate_legacy_schema(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
             );
             INSERT INTO schema_migrations VALUES (1, 'legacy-v1.2.2-baseline', 'baseline-time');
             INSERT INTO repositories
               (id, name, owner, repo, ref_name, repo_type, remote_sha, check_status, url, branch,
                last_backup_sha, backup_path, snapshot_time, created_at, updated_at)
             VALUES ('fixture', 'Fixture', 'example', 'fixture', 'main', 'generic repo', 'sha',
               'success', 'https://github.com/example/fixture', 'main', 'previous-sha',
               '/Users/example/backups/previous.zip', 'snapshot-time', 'created', 'updated');",
        )
        .unwrap();
        migrate(&conn).unwrap();
        let enabled: bool = conn
            .query_row(
                "SELECT backup_enabled FROM repositories WHERE id = 'fixture'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(enabled);
        conn.execute(
            "UPDATE repositories SET backup_enabled = 0 WHERE id = 'fixture'",
            [],
        )
        .unwrap();
        migrate(&conn).unwrap();
        let actual: (bool, String, String, String, String) = conn
            .query_row(
                "SELECT backup_enabled, last_backup_sha, backup_path, snapshot_time, updated_at
             FROM repositories WHERE id = 'fixture'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            actual,
            (
                false,
                "previous-sha".into(),
                "/Users/example/backups/previous.zip".into(),
                "snapshot-time".into(),
                "updated".into()
            )
        );
        let baseline_time: String = conn
            .query_row(
                "SELECT applied_at FROM schema_migrations WHERE version = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(baseline_time, "baseline-time");
    }

    #[test]
    fn failed_preference_ledger_append_rolls_back_ddl_and_keeps_baseline() {
        let conn = Connection::open_in_memory().unwrap();
        crate::migrate_legacy_schema(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
             );
             INSERT INTO schema_migrations VALUES (1, 'legacy-v1.2.2-baseline', 'baseline-time');
             CREATE TRIGGER reject_preference_migration BEFORE INSERT ON schema_migrations
             WHEN NEW.version = 2 BEGIN SELECT RAISE(FAIL, 'forced preference migration failure'); END;",
        ).unwrap();
        let error = migrate(&conn).unwrap_err();
        assert_eq!(error.code, "sqlite_error");
        let columns: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('repositories') WHERE name = 'backup_enabled'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(columns, 0);
        let ledger: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(ledger, 1);
        assert!(conn.is_autocommit());
    }

    #[test]
    fn legacy_noop_settings_remain_stored_but_leave_the_wire_contract() {
        let home = tempfile::tempdir().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        seed_settings(
            &conn,
            home.path(),
            &home.path().join("backups"),
            &home.path().join("skills"),
        )
        .unwrap();
        for (key, value) in [("concurrency", 9), ("retry_count", 4), ("cleanup_keep", 88)] {
            set_setting(&conn, key, value).unwrap();
        }

        let serialized = serde_json::to_value(settings_from_db(&conn, false).unwrap()).unwrap();
        assert!(serialized.get("concurrency").is_none());
        assert!(serialized.get("retryCount").is_none());
        assert!(serialized.get("cleanupKeep").is_none());
        assert_eq!(
            get_setting(&conn, "concurrency").unwrap().as_deref(),
            Some("9")
        );
        assert_eq!(
            get_setting(&conn, "retry_count").unwrap().as_deref(),
            Some("4")
        );
        assert_eq!(
            get_setting(&conn, "cleanup_keep").unwrap().as_deref(),
            Some("88")
        );
    }

    #[test]
    fn seeds_library_and_default_sync_targets() {
        let home = tempfile::tempdir().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        let backup_root = home.path().join("SkillRepoBackups");
        let library_root = home.path().join("SkillRepoTracker").join("skills");

        seed_settings(&conn, home.path(), &backup_root, &library_root).unwrap();

        assert_eq!(
            get_setting(&conn, "skill_library_root").unwrap(),
            Some(path_string(&library_root))
        );
        assert!(sync_targets_from_db(&conn).unwrap().is_empty());
    }

    #[test]
    fn settings_wire_contract_rejects_removed_noop_fields() {
        for removed_field in ["concurrency", "retryCount", "cleanupKeep"] {
            assert!(serde_json::from_value::<UpdateSettingsRequest>(
                serde_json::json!({ removed_field: 3 })
            )
            .is_err());
        }
    }

    #[test]
    fn core_baseline_is_append_only_and_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();

        let rows: Vec<(i64, String)> = conn
            .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                (1, CORE_SCHEMA_BASELINE_NAME.to_string()),
                (2, BACKUP_PREFERENCE_NAME.to_string()),
                (3, DISTRIBUTION_NAME.to_string())
            ]
        );
    }

    #[test]
    fn failed_core_upgrade_rolls_back_without_a_ledger() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE migration_fixture_anchor (
               id INTEGER PRIMARY KEY
             );
             INSERT INTO migration_fixture_anchor(id) VALUES (1);
             CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               name TEXT NOT NULL UNIQUE,
               applied_at TEXT NOT NULL
             );
             CREATE TRIGGER reject_core_baseline
             BEFORE INSERT ON schema_migrations
             BEGIN SELECT RAISE(FAIL, 'forced migration failure'); END;",
        )
        .unwrap();

        let error = run_core_migrations(&conn, |conn| {
            conn.execute_batch(
                "CREATE TABLE fictional_core_upgrade (
                   id INTEGER PRIMARY KEY,
                   value TEXT NOT NULL
                 );
                 INSERT INTO fictional_core_upgrade(id, value)
                 VALUES (1, 'must roll back');
                 ALTER TABLE migration_fixture_anchor
                 ADD COLUMN fictional_upgrade_value TEXT;",
            )?;
            Ok(())
        })
        .expect_err("the injected ledger failure must roll back the legacy upgrade");

        assert_eq!(error.code, "sqlite_error");
        let ledger_exists: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(ledger_exists, 0);
        let fictional_table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'fictional_core_upgrade'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fictional_table_exists, 0);
        let fictional_column_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('migration_fixture_anchor')
                 WHERE name = 'fictional_upgrade_value'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fictional_column_exists, 0);
        let anchor_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM migration_fixture_anchor", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(anchor_rows, 1);
        assert!(conn.is_autocommit());
    }

    #[test]
    fn legacy_error_preserves_rollback_failure_diagnostics() {
        let conn = Connection::open_in_memory().unwrap();

        let error = run_core_migrations(&conn, |conn| {
            conn.execute_batch(&format!("RELEASE {MIGRATION_SAVEPOINT}"))?;
            Err(AppError::with_details(
                "legacy_upgrade_failed",
                "旧数据库升级失败。",
                "original_failure=sentinel",
            ))
        })
        .expect_err("the injected legacy failure must be returned");

        assert_eq!(error.code, "legacy_upgrade_failed");
        let details = error.details.as_deref().unwrap_or_default();
        assert!(details.contains("original_failure=sentinel"));
        assert!(details.contains("migration rollback failed"));
        assert!(details.contains("no such savepoint"));
        assert!(conn.is_autocommit());
    }

    #[test]
    fn release_failure_rolls_back_the_outer_migration_savepoint() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();

        let error = run_core_migrations(&conn, |conn| {
            crate::migrate_legacy_schema(conn)?;
            conn.execute_batch(
                "CREATE TABLE migration_release_parent (
                   id INTEGER PRIMARY KEY
                 );
                 CREATE TABLE migration_release_child (
                   parent_id INTEGER NOT NULL
                     REFERENCES migration_release_parent(id)
                     DEFERRABLE INITIALLY DEFERRED
                 );
                 INSERT INTO migration_release_child(parent_id) VALUES (404);",
            )?;
            Ok(())
        })
        .expect_err("the deferred foreign key must reject the outer RELEASE");

        assert_eq!(error.code, "sqlite_error");
        assert!(conn.is_autocommit());
        let persisted_migration_objects: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE name IN (
                   'schema_migrations',
                   'migration_release_parent',
                   'migration_release_child'
                 )",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(persisted_migration_objects, 0);
    }

    #[test]
    fn published_core_schema_fixtures_upgrade_without_data_loss() {
        for (version, fixture) in CORE_SCHEMA_FIXTURES {
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch(fixture).unwrap();

            migrate(&conn).unwrap();
            migrate(&conn).unwrap();

            let repository: (String, String, String, String, String) = conn
                .query_row(
                    "SELECT name, remote_sha, last_backup_sha, url, source_type
                     FROM repositories WHERE id = 'github:fixture/repository:main'",
                    [],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                        ))
                    },
                )
                .unwrap();
            assert_eq!(repository.0, "Fixture Repository", "fixture={version}");
            assert_eq!(repository.1, "fixture-remote-sha", "fixture={version}");
            assert_eq!(repository.2, "fixture-backup-sha", "fixture={version}");
            assert_eq!(
                repository.3, "https://github.com/fixture/repository",
                "fixture={version}"
            );
            assert_eq!(repository.4, "github", "fixture={version}");
            assert_eq!(
                get_setting(&conn, "fixture_version").unwrap().as_deref(),
                Some(version)
            );
            assert_eq!(
                get_setting(&conn, "concurrency").unwrap().as_deref(),
                Some("7")
            );
            assert_eq!(
                get_setting(&conn, "retry_count").unwrap().as_deref(),
                Some("3")
            );
            assert_eq!(
                get_setting(&conn, "cleanup_keep").unwrap().as_deref(),
                Some("42")
            );
            let note: String = conn
                .query_row(
                    "SELECT note FROM user_notes
                     WHERE scope = 'repository' AND entity_key = 'github:fixture/repository'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(note, "fictional compatibility note", "fixture={version}");
            let baseline: String = conn
                .query_row(
                    "SELECT name FROM schema_migrations WHERE version = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(baseline, CORE_SCHEMA_BASELINE_NAME, "fixture={version}");

            for table in [
                "repositories",
                "skills",
                "skill_sync_records",
                "skill_update_conflicts",
                "plugins",
                "plugin_skill_links",
                "user_notes",
                "backup_jobs",
                "backup_job_items",
                "task_logs",
                "settings",
                "github_accounts",
                "github_repo_catalog",
                "backup_manifests",
                "schedules",
            ] {
                let count: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .unwrap();
                assert!(count > 0, "fixture={version}; table={table}");
            }

            let skill_graph: i64 = conn
                .query_row(
                    "SELECT COUNT(*)
                     FROM repositories r
                     JOIN skills s ON s.repo_id = r.id
                     JOIN skill_sync_records sr ON sr.skill_id = s.id
                     JOIN skill_update_conflicts c ON c.skill_id = s.id
                     JOIN plugins p ON p.repo_id = r.id
                     JOIN plugin_skill_links pl ON pl.plugin_id = p.id AND pl.skill_id = s.id
                     WHERE r.id = 'github:fixture/repository:main'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(skill_graph, 1, "fixture={version}");
            let account_graph: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM repositories r
                     JOIN github_accounts a ON a.id = r.github_account_id
                     JOIN github_repo_catalog c ON c.account_id = a.id
                     WHERE c.full_name = 'fixture/repository'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(account_graph, 1, "fixture={version}");
            let backup_graph: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM backup_jobs j
                     JOIN backup_job_items i ON i.job_id = j.id
                     JOIN task_logs l ON l.task_id = j.id
                     WHERE j.id = 'job:fixture'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(backup_graph, 1, "fixture={version}");

            let search_backfill: (String, String, String, String) = conn
                .query_row(
                    "SELECT s.created_at, s.search_text, p.created_at, p.search_text
                     FROM skills s JOIN plugins p ON p.repo_id = s.repo_id
                     WHERE s.id = 'skill:fixture' AND p.id = 'plugin:fixture'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
            assert!(!search_backfill.0.is_empty(), "fixture={version}");
            assert_eq!(
                search_backfill.1, "fictional skill row",
                "fixture={version}"
            );
            assert!(!search_backfill.2.is_empty(), "fixture={version}");
            assert_eq!(search_backfill.3, "fictional excerpt", "fixture={version}");
            let added_columns: (String, String, String) = conn
                .query_row(
                    "SELECT s.sync_targets_mode, r.github_account_id, j.retry_reason
                     FROM skills s
                     JOIN repositories r ON r.id = s.repo_id
                     JOIN backup_jobs j ON j.id = 'job:fixture'
                     WHERE s.id = 'skill:fixture'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(
                added_columns,
                (
                    "inherit".into(),
                    "github:fixture-account".into(),
                    "fictional retry reason".into()
                ),
                "fixture={version}"
            );
            let mut foreign_keys = conn.prepare("PRAGMA foreign_key_check").unwrap();
            let mut violations = foreign_keys.query([]).unwrap();
            assert!(violations.next().unwrap().is_none(), "fixture={version}");
        }
    }
}
