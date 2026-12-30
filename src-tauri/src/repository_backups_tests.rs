use super::*;
use crate::adapters::{
    CredentialStore, GithubHttpAdapter, GithubHttpFuture, GithubHttpResponse, SystemFilesystem,
};
use crate::{
    build_migration_package, merge_migration_package, migrate, parse_migration_package,
    save_repository_with_account, set_setting, AppAdapters, RemoteInfo,
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

struct EmptyCredentials;

impl CredentialStore for EmptyCredentials {
    fn get(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set(&self, _: &str, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn delete(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
}

#[derive(Default)]
struct BackupGithub {
    requests: Mutex<Vec<String>>,
    on_archive: Mutex<Option<(PathBuf, &'static str)>>,
    fail_path: Option<&'static str>,
    canonical_name: Option<&'static str>,
}

impl GithubHttpAdapter for BackupGithub {
    fn execute(&self, request: reqwest::Request) -> GithubHttpFuture<'_> {
        let path = request.url().path().to_string();
        self.requests.lock().unwrap().push(path.clone());
        if self.fail_path.is_some_and(|failure| path.contains(failure)) {
            return Box::pin(async {
                Ok(GithubHttpResponse {
                    status: 502,
                    headers: reqwest::header::HeaderMap::new(),
                    body: Ok(Vec::new()),
                })
            });
        }
        let body = if path.contains("/zipball/") {
            if let Some((database_path, update)) = self.on_archive.lock().unwrap().take() {
                let connection = Connection::open(database_path).unwrap();
                connection.execute(update, []).unwrap();
            }
            b"PK\x03\x04fictional repository archive".to_vec()
        } else if path.contains("/commits/") {
            br#"{"sha":"new-sha"}"#.to_vec()
        } else {
            let full_name = self
                .canonical_name
                .unwrap_or_else(|| path.strip_prefix("/repos/").unwrap());
            serde_json::to_vec(&serde_json::json!({
                "full_name": full_name, "default_branch": "main"
            }))
            .unwrap()
        };
        Box::pin(async move {
            Ok(GithubHttpResponse {
                status: 200,
                headers: reqwest::header::HeaderMap::new(),
                body: Ok(body),
            })
        })
    }
}

fn remote(name: &str) -> RemoteInfo {
    RemoteInfo {
        owner: "example".into(),
        repo: name.into(),
        full_name: format!("example/{name}"),
        default_branch: "main".into(),
        resolved_ref: "main".into(),
        sha: "old-sha".into(),
    }
}

fn save_repo(conn: &Connection, name: &str, enabled: bool) -> String {
    let id = save_repository_with_account(conn, &remote(name), &[], None, "").unwrap();
    set_repository_backup_enabled(
        conn,
        &UpdateRepositoryBackupEnabledRequest {
            repo_id: id.clone(),
            backup_enabled: enabled,
        },
    )
    .unwrap();
    id
}

fn state_for_backup(root: &std::path::Path, github: Arc<BackupGithub>) -> AppState {
    let state = AppState::new_with_adapters(
        root.join("data"),
        AppAdapters {
            credentials: Arc::new(EmptyCredentials),
            github,
            filesystem: Arc::new(SystemFilesystem),
        },
    )
    .unwrap();
    set_setting(
        &state.db.lock().unwrap(),
        "backup_root",
        path_string(&root.join("backups")),
    )
    .unwrap();
    state
}

#[test]
fn failed_backup_preserves_network_diagnostics_and_previous_snapshot() {
    for (fail_path, phase) in [
        ("/zipball/", "download"),
        ("/repos/example/failing", "refresh"),
    ] {
        let root = tempfile::tempdir().unwrap();
        let old_path = root.path().join("previous.zip");
        std::fs::write(&old_path, b"previous backup").unwrap();
        let github = Arc::new(BackupGithub {
            fail_path: Some(fail_path),
            ..BackupGithub::default()
        });
        let state = state_for_backup(root.path(), github);
        let id = {
            let db = state.db.lock().unwrap();
            let id = save_repo(&db, "failing", true);
            db.execute(
                "UPDATE repositories SET last_backup_sha = 'previous-sha', backup_path = ?2 WHERE id = ?1",
                params![id, path_string(&old_path)],
            )
            .unwrap();
            id
        };
        let response = tauri::async_runtime::block_on(backup_repositories_inner(
            BackupRepositoriesRequest {
                mode: "selected".into(),
                repo_ids: Some(vec![id.clone()]),
            },
            &state,
        ))
        .unwrap();
        assert!(response.ok, "{:?}", response.error);
        let db = state.db.lock().unwrap();
        let tasks = crate::load_ui_tasks(&db).unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].status, "failed");
        let log = tasks[0].log.join("\n");
        assert!(log.contains("example/failing"), "{log}");
        assert!(log.contains(phase), "{log}");
        assert!(log.contains("[github_error]"), "{log}");
        assert!(log.contains("details: 502"), "{log}");
        let repo = load_repository(&db, &id).unwrap().unwrap();
        assert_eq!(repo.last_backup_sha.as_deref(), Some("previous-sha"));
        assert_eq!(std::fs::read(&old_path).unwrap(), b"previous backup");
    }
}

#[test]
fn repositories_resolving_to_the_same_remote_keep_distinct_backup_files() {
    let root = tempfile::tempdir().unwrap();
    let github = Arc::new(BackupGithub {
        canonical_name: Some("example/renamed"),
        ..BackupGithub::default()
    });
    let state = state_for_backup(root.path(), github);
    let ids = {
        let db = state.db.lock().unwrap();
        vec![
            save_repo(&db, "old-name", true),
            save_repo(&db, "renamed", true),
        ]
    };
    let response = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(ids.clone()),
        },
        &state,
    ))
    .unwrap();
    assert!(response.ok, "{:?}", response.error);
    let tasks = response.data.unwrap();
    assert_eq!(tasks[0].status, "success", "{:?}", tasks[0].log);
    assert_eq!(tasks[0].summary, "2 success, 0 failed");
    let db = state.db.lock().unwrap();
    let paths = ids
        .iter()
        .map(|id| {
            let repo = load_repository(&db, id).unwrap().unwrap();
            assert_eq!(repo.last_backup_sha.as_deref(), Some("new-sha"));
            repo.backup_path.unwrap()
        })
        .collect::<Vec<_>>();
    assert_ne!(paths[0], paths[1]);
    for path in paths {
        assert_eq!(
            std::fs::read(path).unwrap(),
            b"PK\x03\x04fictional repository archive"
        );
    }
    let manifest_path: String = db
        .query_row("SELECT manifest_path FROM backup_manifests", [], |row| {
            row.get(0)
        })
        .unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest_path).unwrap()).unwrap();
    let items = manifest["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_ne!(items[0]["repo_id"], items[1]["repo_id"]);
    assert_eq!(items[0]["repo"], "example/renamed");
    assert_eq!(items[1]["repo"], "example/renamed");
}

#[test]
fn selected_alias_does_not_advance_the_canonical_record_or_the_verified_scan() {
    let root = tempfile::tempdir().unwrap();
    let github = Arc::new(BackupGithub {
        canonical_name: Some("example/renamed"),
        ..BackupGithub::default()
    });
    let state = state_for_backup(root.path(), github);
    let (alias, canonical) = {
        let db = state.db.lock().unwrap();
        (
            save_repo(&db, "formerly", true),
            save_repo(&db, "renamed", true),
        )
    };
    let result = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(vec![alias.clone()]),
        },
        &state,
    ))
    .unwrap();
    assert_eq!(result.data.unwrap()[0].status, "success");
    let db = state.db.lock().unwrap();
    let original = load_repository(&db, &alias).unwrap().unwrap();
    assert_eq!(original.name, "example/formerly");
    assert_eq!(original.last_backup_sha.as_deref(), Some("new-sha"));
    let verified: String = db
        .query_row(
            "SELECT verified_sha FROM repositories WHERE id=?1",
            [&alias],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(verified, "old-sha");
    let other = load_repository(&db, &canonical).unwrap().unwrap();
    assert_eq!(other.remote_sha, "old-sha");
    assert!(other.last_backup_sha.is_none() && other.backup_path.is_none());
}

#[test]
fn preference_defaults_true_and_survives_retracking_and_check_refresh() {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    let mut source = remote("preference");
    let id = save_repository_with_account(&conn, &source, &[], None, "").unwrap();
    assert!(load_repository(&conn, &id).unwrap().unwrap().backup_enabled);
    save_repo(&conn, "preference", false);
    source.sha = "changed-sha".into();
    save_repository_with_account(&conn, &source, &[], None, "updated readme").unwrap();
    let record = load_repository(&conn, &id).unwrap().unwrap();
    assert!(!record.backup_enabled);
    assert_eq!(record.remote_sha, "changed-sha");
    let repo = set_repository_backup_enabled(
        &conn,
        &UpdateRepositoryBackupEnabledRequest {
            repo_id: id,
            backup_enabled: true,
        },
    )
    .unwrap();
    assert!(repo.backup_enabled);
    assert_eq!(repo.last_backup_sha, "none");
    assert_eq!(repo.backup_status, "never-backed-up");
    assert!(serde_json::to_value(repo).unwrap()["backupEnabled"]
        .as_bool()
        .unwrap());
}

#[test]
fn preference_rejects_unknown_and_local_repositories() {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    let id = save_repo(&conn, "local-fixture", true);
    conn.execute(
        "UPDATE repositories SET source_type = 'local' WHERE id = ?1",
        params![id],
    )
    .unwrap();
    for repo_id in ["missing".to_string(), id.clone()] {
        let error = set_repository_backup_enabled(
            &conn,
            &UpdateRepositoryBackupEnabledRequest {
                repo_id,
                backup_enabled: false,
            },
        )
        .unwrap_err();
        assert_eq!(error.code, "repository_backup_preference_unavailable");
    }
    assert!(load_repository(&conn, &id).unwrap().unwrap().backup_enabled);
}

#[test]
fn archived_branch_cannot_be_reenabled_as_a_backup_target() {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    let id = save_repo(&conn, "history", false);
    conn.execute("UPDATE repositories SET check_status='archived'", [])
        .unwrap();
    let error = set_repository_backup_enabled(
        &conn,
        &UpdateRepositoryBackupEnabledRequest {
            repo_id: id.clone(),
            backup_enabled: true,
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "repository_backup_preference_unavailable");
    assert!(!load_repository(&conn, &id).unwrap().unwrap().backup_enabled);
}

#[test]
fn migration_packages_preserve_preferences_and_default_only_new_legacy_rows() {
    let source = Connection::open_in_memory().unwrap();
    migrate(&source).unwrap();
    let id = save_repo(&source, "migration", false);
    let package = build_migration_package(&source).unwrap();
    let json = serde_json::to_string(&package).unwrap();
    let target = Connection::open_in_memory().unwrap();
    migrate(&target).unwrap();
    merge_migration_package(&target, &parse_migration_package(&json).unwrap()).unwrap();
    assert!(
        !load_repository(&target, &id)
            .unwrap()
            .unwrap()
            .backup_enabled
    );
    let mut legacy = serde_json::to_value(package).unwrap();
    legacy["repositories"][0]
        .as_object_mut()
        .unwrap()
        .remove("backupEnabled");
    let package = parse_migration_package(&legacy.to_string()).unwrap();
    assert_eq!(package.repositories[0].backup_enabled, None);
    merge_migration_package(&target, &package).unwrap();
    assert!(
        !load_repository(&target, &id)
            .unwrap()
            .unwrap()
            .backup_enabled
    );
    let fresh_target = Connection::open_in_memory().unwrap();
    migrate(&fresh_target).unwrap();
    merge_migration_package(&fresh_target, &package).unwrap();
    assert!(
        load_repository(&fresh_target, &id)
            .unwrap()
            .unwrap()
            .backup_enabled
    );
}

#[test]
fn preference_update_rolls_back_when_response_construction_fails() {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    let id = save_repo(&conn, "failed-read", true);
    conn.execute_batch("DROP TABLE user_notes").unwrap();
    let error = set_repository_backup_enabled(
        &conn,
        &UpdateRepositoryBackupEnabledRequest {
            repo_id: id.clone(),
            backup_enabled: false,
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "sqlite_error");
    assert!(load_repository(&conn, &id).unwrap().unwrap().backup_enabled);
}

#[test]
fn every_backup_mode_skips_disabled_repositories_without_network_files_or_tasks() {
    for mode in ["selected", "all", "updated"] {
        let root = tempfile::tempdir().unwrap();
        let github = Arc::new(BackupGithub::default());
        let state = state_for_backup(root.path(), github.clone());
        let id = save_repo(&state.db.lock().unwrap(), "watch-only", false);
        let response = tauri::async_runtime::block_on(backup_repositories_inner(
            BackupRepositoriesRequest {
                mode: mode.into(),
                repo_ids: Some(vec![id]),
            },
            &state,
        ))
        .unwrap();
        assert!(response.ok, "mode={mode}");
        assert!(response.data.unwrap().is_empty());
        assert!(github.requests.lock().unwrap().is_empty());
        assert!(!root.path().join("backups").exists());
        let db = state.db.lock().unwrap();
        let tasks: i64 = db
            .query_row("SELECT COUNT(*) FROM backup_jobs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tasks, 0, "mode={mode}");
    }
}

#[test]
fn failed_and_archived_rows_are_excluded_in_every_mode_even_when_enabled() {
    let root = tempfile::tempdir().unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    let ids = {
        let db = state.db.lock().unwrap();
        ["failed", "archived"].map(|status| {
            let id = save_repo(&db, status, true);
            db.execute(
                "UPDATE repositories SET check_status = ?2 WHERE id = ?1",
                params![id, status],
            )
            .unwrap();
            id
        })
    };
    for mode in ["selected", "all", "updated"] {
        let response = tauri::async_runtime::block_on(backup_repositories_inner(
            BackupRepositoriesRequest {
                mode: mode.into(),
                repo_ids: Some(ids.to_vec()),
            },
            &state,
        ))
        .unwrap();
        assert!(response.data.unwrap().is_empty(), "mode={mode}");
    }
    assert!(github.requests.lock().unwrap().is_empty());
    assert!(!root.path().join("backups").exists());
    assert!(crate::load_ui_tasks(&state.db.lock().unwrap())
        .unwrap()
        .is_empty());
}

#[test]
fn mixed_selected_backup_only_persists_enabled_repository() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("backups")).unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    let (allowed, excluded, failed) = {
        let db = state.db.lock().unwrap();
        let failed = save_repo(&db, "failed", true);
        db.execute(
            "UPDATE repositories SET check_status = 'failed' WHERE id = ?1",
            [&failed],
        )
        .unwrap();
        (
            save_repo(&db, "allowed", true),
            save_repo(&db, "excluded", false),
            failed,
        )
    };
    let response = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(vec![excluded.clone(), allowed.clone(), failed]),
        },
        &state,
    ))
    .unwrap();
    assert!(response.ok, "{:?}", response.error);
    assert_eq!(response.data.unwrap()[0].status, "success");
    let requests = github.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests.iter().all(|path| path.contains("/allowed")));
    let db = state.db.lock().unwrap();
    assert_eq!(
        load_repository(&db, &allowed)
            .unwrap()
            .unwrap()
            .last_backup_sha
            .as_deref(),
        Some("new-sha")
    );
    assert!(load_repository(&db, &excluded)
        .unwrap()
        .unwrap()
        .last_backup_sha
        .is_none());
    let manifest_path: String = db
        .query_row("SELECT manifest_path FROM backup_manifests", [], |row| {
            row.get(0)
        })
        .unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest_path).unwrap()).unwrap();
    assert_eq!(manifest["items"].as_array().unwrap().len(), 1);
    assert_eq!(manifest["items"][0]["repo_id"], allowed);
}

#[test]
fn disabling_during_download_discards_new_content_and_preserves_old_backup() {
    skipped_during_download("UPDATE repositories SET backup_enabled = 0", false);
}

#[test]
fn failure_or_archive_during_download_discards_the_new_zip() {
    for update in [
        "UPDATE repositories SET check_status = 'failed'",
        "UPDATE repositories SET check_status = 'archived'",
    ] {
        skipped_during_download(update, true);
    }
}

fn skipped_during_download(update: &'static str, enabled: bool) {
    let root = tempfile::tempdir().unwrap();
    let backup_root = root.path().join("backups");
    std::fs::create_dir(&backup_root).unwrap();
    let old_path = backup_root.join("previous.zip");
    std::fs::write(&old_path, b"previous backup").unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    *github.on_archive.lock().unwrap() = Some((state.db_path.clone(), update));
    let id = {
        let db = state.db.lock().unwrap();
        let id = save_repo(&db, "cancel-download", true);
        db.execute(
            "UPDATE repositories SET last_backup_sha = 'previous-sha', backup_path = ?2 WHERE id = ?1",
            params![id, path_string(&old_path)],
        )
        .unwrap();
        id
    };
    let response = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(vec![id.clone()]),
        },
        &state,
    ))
    .unwrap();
    assert!(response.ok);
    assert!(response.data.unwrap().is_empty());
    assert_eq!(std::fs::read_dir(&backup_root).unwrap().count(), 1);
    assert_eq!(std::fs::read(&old_path).unwrap(), b"previous backup");
    let db = state.db.lock().unwrap();
    let repo = load_repository(&db, &id).unwrap().unwrap();
    assert_eq!(repo.backup_enabled, enabled);
    assert_eq!(repo.last_backup_sha.as_deref(), Some("previous-sha"));
    let tasks: i64 = db
        .query_row("SELECT COUNT(*) FROM backup_jobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(tasks, 0);
}

#[test]
fn historical_retry_payload_reevaluates_current_backup_preference() {
    let root = tempfile::tempdir().unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    let retry_request = {
        let db = state.db.lock().unwrap();
        let id = save_repo(&db, "retry-preference", true);
        let failed = save_repo(&db, "retry-failed", true);
        let archived = save_repo(&db, "retry-archived", true);
        let legacy = save_repo(&db, "retry-legacy", true);
        crate::insert_retryable_task(
            &db,
            crate::TaskWrite {
                id: "historical-backup",
                kind: "Backup repositories",
                target: "Fixture",
                progress: "0 / 1",
                status: "failed",
                summary: "fictional network error",
                backup_dir: None,
                log: &[],
            },
            crate::RETRY_BACKUP_REPOSITORIES,
            &BackupRepositoriesRequest {
                mode: "selected".into(),
                repo_ids: Some(vec![
                    id.clone(),
                    failed.clone(),
                    archived.clone(),
                    legacy.clone(),
                ]),
            },
        )
        .unwrap();
        for (repo_id, status) in [(failed, "failed"), (archived, "archived")] {
            db.execute(
                "UPDATE repositories SET check_status = ?2 WHERE id = ?1",
                params![repo_id, status],
            )
            .unwrap();
        }
        db.execute(
            "UPDATE repositories SET backup_status='check-failed' WHERE id=?1",
            [legacy],
        )
        .unwrap();
        set_repository_backup_enabled(
            &db,
            &UpdateRepositoryBackupEnabledRequest {
                repo_id: id,
                backup_enabled: false,
            },
        )
        .unwrap();
        let metadata = crate::load_task_retry_metadata(&db, "historical-backup").unwrap();
        assert_eq!(metadata.action, crate::RETRY_BACKUP_REPOSITORIES);
        crate::parse_retry_payload::<BackupRepositoriesRequest>(&metadata.payload).unwrap()
    };
    let response =
        tauri::async_runtime::block_on(backup_repositories_inner(retry_request, &state)).unwrap();
    assert!(response.ok);
    assert!(github.requests.lock().unwrap().is_empty());
    assert!(!root.path().join("backups").exists());
    let count: i64 = state
        .db
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM backup_jobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1, "only the historical task remains");
}

#[test]
fn updated_and_all_modes_apply_current_eligibility_before_network_requests() {
    for mode in ["updated", "all"] {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("backups")).unwrap();
        let github = Arc::new(BackupGithub::default());
        let state = state_for_backup(root.path(), github.clone());
        let (unbacked, latest, disabled, failed, local) = {
            let db = state.db.lock().unwrap();
            let unbacked = save_repo(&db, "unbacked", true);
            let latest = save_repo(&db, "latest", true);
            let disabled = save_repo(&db, "disabled", false);
            let failed = save_repo(&db, "failed", true);
            let local = save_repo(&db, "local", true);
            db.execute(
                "UPDATE repositories SET last_backup_sha = remote_sha WHERE id = ?1",
                params![latest],
            )
            .unwrap();
            db.execute(
                "UPDATE repositories SET check_status = 'failed' WHERE id = ?1",
                params![failed],
            )
            .unwrap();
            db.execute(
                "UPDATE repositories SET source_type = 'local' WHERE id = ?1",
                params![local],
            )
            .unwrap();
            (unbacked, latest, disabled, failed, local)
        };
        let response = tauri::async_runtime::block_on(backup_repositories_inner(
            BackupRepositoriesRequest {
                mode: mode.into(),
                repo_ids: None,
            },
            &state,
        ))
        .unwrap();
        assert!(response.ok, "mode={mode} error={:?}", response.error);
        let tasks = response.data.unwrap();
        assert_eq!(tasks[0].status, "success");
        let expected_count = if mode == "all" { 2 } else { 1 };
        assert_eq!(
            tasks[0].target,
            if mode == "all" {
                "All repositories"
            } else {
                "Updated repositories"
            }
        );
        assert_eq!(
            tasks[0].progress,
            format!("{expected_count} / {expected_count}")
        );
        let requests = github.requests.lock().unwrap();
        assert_eq!(requests.len(), expected_count * 3);
        assert!(requests.iter().all(|path| {
            path.contains("/unbacked") || (mode == "all" && path.contains("/latest"))
        }));
        let db = state.db.lock().unwrap();
        assert_eq!(
            load_repository(&db, &unbacked)
                .unwrap()
                .unwrap()
                .last_backup_sha
                .as_deref(),
            Some("new-sha")
        );
        assert_eq!(
            load_repository(&db, &latest)
                .unwrap()
                .unwrap()
                .last_backup_sha
                .as_deref(),
            Some(if mode == "all" { "new-sha" } else { "old-sha" })
        );
        for excluded_id in [disabled, failed, local] {
            assert!(load_repository(&db, &excluded_id)
                .unwrap()
                .unwrap()
                .last_backup_sha
                .is_none());
        }
    }
}

#[test]
fn selected_mode_with_no_matching_ids_does_not_fall_back_to_all_repositories() {
    let root = tempfile::tempdir().unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    save_repo(&state.db.lock().unwrap(), "allowed", true);
    for repo_ids in [None, Some(vec![]), Some(vec!["missing".to_string()])] {
        let response = tauri::async_runtime::block_on(backup_repositories_inner(
            BackupRepositoriesRequest {
                mode: "selected".into(),
                repo_ids,
            },
            &state,
        ))
        .unwrap();
        assert!(response.ok);
        assert!(response.data.unwrap().is_empty());
    }
    assert!(github.requests.lock().unwrap().is_empty());
    assert!(!root.path().join("backups").exists());
    assert!(crate::load_ui_tasks(&state.db.lock().unwrap())
        .unwrap()
        .is_empty());
}

#[test]
fn missing_bound_credentials_record_failure_without_anonymous_network_fallback() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("backups")).unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    let id = {
        let db = state.db.lock().unwrap();
        let id = save_repo(&db, "needs-account", true);
        let now = utc_now();
        db.execute(
            "INSERT INTO github_accounts
             (id, login, display_name, token_key, status, scopes, is_default, created_at, updated_at)
             VALUES ('fixture-account', 'fixture', 'Fixture', 'missing-fixture-key', 'verified', '', 1, ?1, ?1)",
            params![now],
        )
        .unwrap();
        db.execute(
            "UPDATE repositories SET github_account_id = 'fixture-account',
             last_backup_sha = 'previous-sha' WHERE id = ?1",
            params![id],
        )
        .unwrap();
        id
    };
    let response = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(vec![id.clone()]),
        },
        &state,
    ))
    .unwrap();
    assert!(response.ok, "{:?}", response.error);
    let tasks = response.data.unwrap();
    assert_eq!(tasks[0].status, "failed");
    assert_eq!(tasks[0].progress, "0 / 1");
    assert_eq!(tasks[0].target, "Selected repositories");
    assert!(tasks[0]
        .log
        .iter()
        .any(|line| line.contains("github_token_keychain_missing")));
    assert!(github.requests.lock().unwrap().is_empty());
    let db = state.db.lock().unwrap();
    assert_eq!(
        load_repository(&db, &id)
            .unwrap()
            .unwrap()
            .last_backup_sha
            .as_deref(),
        Some("previous-sha")
    );
    let manifest_path: String = db
        .query_row("SELECT manifest_path FROM backup_manifests", [], |row| {
            row.get(0)
        })
        .unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest_path).unwrap()).unwrap();
    assert!(manifest["items"].as_array().unwrap().is_empty());
    assert_eq!(manifest["failures"].as_array().unwrap().len(), 1);
    assert_eq!(manifest["failures"][0]["repo_id"], id);
}

#[test]
fn finalization_database_failure_rolls_back_snapshot_cleans_files_and_records_failure() {
    let root = tempfile::tempdir().unwrap();
    let backup_root = root.path().join("backups");
    std::fs::create_dir(&backup_root).unwrap();
    let previous = backup_root.join("previous.zip");
    std::fs::write(&previous, b"previous immutable backup").unwrap();
    let github = Arc::new(BackupGithub::default());
    let state = state_for_backup(root.path(), github.clone());
    let id = {
        let db = state.db.lock().unwrap();
        let id = save_repo(&db, "transaction-failure", true);
        db.execute(
            "UPDATE repositories SET last_backup_sha = 'previous-sha', backup_path = ?2 WHERE id = ?1",
            params![id, path_string(&previous)],
        )
        .unwrap();
        db.execute_batch(
            "CREATE TRIGGER reject_new_backup_manifest BEFORE INSERT ON backup_manifests
             BEGIN SELECT RAISE(ABORT, 'injected finalization failure'); END;",
        )
        .unwrap();
        id
    };
    let response = tauri::async_runtime::block_on(backup_repositories_inner(
        BackupRepositoriesRequest {
            mode: "selected".into(),
            repo_ids: Some(vec![id.clone()]),
        },
        &state,
    ))
    .unwrap();
    assert!(!response.ok);
    assert_eq!(response.error.unwrap().code, "sqlite_error");
    assert_eq!(github.requests.lock().unwrap().len(), 3);
    assert_eq!(std::fs::read_dir(&backup_root).unwrap().count(), 1);
    assert_eq!(
        std::fs::read(&previous).unwrap(),
        b"previous immutable backup"
    );
    let db = state.db.lock().unwrap();
    let repo = load_repository(&db, &id).unwrap().unwrap();
    assert_eq!(repo.remote_sha, "old-sha");
    assert_eq!(repo.last_backup_sha.as_deref(), Some("previous-sha"));
    assert_eq!(
        repo.backup_path.as_deref(),
        Some(path_string(&previous).as_str())
    );
    let manifests: i64 = db
        .query_row("SELECT COUNT(*) FROM backup_manifests", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(manifests, 0);
    let tasks = crate::load_ui_tasks(&db).unwrap();
    assert_eq!(tasks.len(), 1, "rolled-back success task must not survive");
    assert_eq!(tasks[0].target, "Selected repositories");
    assert_eq!(tasks[0].status, "failed");
    assert!(tasks[0]
        .log
        .iter()
        .any(|line| line.contains("sqlite_error")));
}
