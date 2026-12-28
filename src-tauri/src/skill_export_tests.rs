use super::*;
use crate::{
    adapters::{
        CredentialStore, GithubHttpAdapter, GithubHttpFuture, GithubHttpResponse, SystemFilesystem,
    },
    migrate, save_local_repository, scan_skills_from_directory, set_setting, skill_id, AppAdapters,
    FilesystemMutationLock, TempArtifactRegistry,
};
use serde_json::json;
use std::{
    fs,
    io::{Cursor, Write},
    sync::atomic::AtomicUsize,
};
use tauri::{async_runtime::block_on, Manager};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

struct RemoteFixture {
    bytes: Vec<u8>,
    downloads: AtomicUsize,
    updated: AtomicBool,
    offline: AtomicBool,
}

impl CredentialStore for RemoteFixture {
    fn get(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        panic!("unexpected credential read")
    }
    fn set(&self, _: &str, _: &str, _: &str) -> Result<(), String> {
        panic!("unexpected credential write")
    }
    fn delete(&self, _: &str, _: &str) -> Result<(), String> {
        panic!("unexpected credential deletion")
    }
}

impl GithubHttpAdapter for RemoteFixture {
    fn execute(&self, request: reqwest::Request) -> GithubHttpFuture<'_> {
        if self.offline.load(Ordering::Acquire) {
            return Box::pin(async { Err("synthetic network unavailable".into()) });
        }
        let bytes = match request.url().path() {
            "/repos/sample/fixture" => {
                br#"{"full_name":"sample/fixture","default_branch":"main"}"#.to_vec()
            }
            "/repos/sample/fixture/commits/main" if self.updated.load(Ordering::Acquire) => {
                br#"{"sha":"next"}"#.to_vec()
            }
            "/repos/sample/fixture/commits/main" => br#"{"sha":"current"}"#.to_vec(),
            "/repos/sample/fixture/zipball/next" => {
                self.downloads.fetch_add(1, Ordering::Relaxed);
                archive_bytes(true)
            }
            "/repos/sample/fixture/zipball/current" => {
                self.downloads.fetch_add(1, Ordering::Relaxed);
                self.bytes.clone()
            }
            other => panic!("unexpected route: {other}"),
        };
        Box::pin(async move {
            Ok(GithubHttpResponse {
                status: 200,
                headers: Default::default(),
                body: Ok(bytes),
            })
        })
    }
}

fn archive_bytes(next: bool) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for name in ["alpha", "beta", "excluded"] {
        zip.start_file(
            format!("repo/{name}/SKILL.md"),
            SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(format!("# {name}").as_bytes()).unwrap();
        if next && name == "alpha" {
            zip.write_all(b"\nnew upstream content").unwrap();
        }
    }
    zip.finish().unwrap().into_inner()
}

fn fixture(root: &Path) -> (AppState, Arc<RemoteFixture>) {
    let remote = Arc::new(RemoteFixture {
        bytes: archive_bytes(false),
        updated: AtomicBool::new(false),
        offline: AtomicBool::new(false),
        downloads: AtomicUsize::new(0),
    });
    let data_dir = root.join("data");
    fs::create_dir(&data_dir).unwrap();
    let db_path = data_dir.join("fixture.sqlite");
    let db = Connection::open(&db_path).unwrap();
    migrate(&db).unwrap();
    set_setting(
        &db,
        "skill_library_root",
        path_string(&root.join("library")),
    )
    .unwrap();
    set_setting(&db, "backup_root", path_string(&root.join("backups"))).unwrap();
    let source = root.join("source");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("SKILL.md"), "# local").unwrap();
    let local_scans = scan_skills_from_directory(&source, "local").unwrap();
    save_local_repository(&db, &source, &local_scans, false).unwrap();
    let info = crate::RemoteInfo {
        owner: "sample".into(),
        repo: "fixture".into(),
        full_name: "sample/fixture".into(),
        default_branch: "main".into(),
        resolved_ref: "main".into(),
        sha: "current".into(),
    };
    let scans = crate::scan_skills_from_zip(&remote.bytes, &info.full_name).unwrap();
    crate::save_repository_with_account(&db, &info, &scans, None, "").unwrap();

    // Keep every file root and service private to this synthetic fixture.
    let state = AppState {
        db: Mutex::new(db),
        agent: Default::default(),
        adapters: AppAdapters {
            credentials: remote.clone(),
            github: remote.clone(),
            filesystem: Arc::new(SystemFilesystem),
        },
        filesystem_lock: FilesystemMutationLock::new(&data_dir).unwrap(),
        credential_lock: crate::github_accounts::CredentialMutationLock::new(&data_dir).unwrap(),
        credentials: Arc::new(crate::credential_commands::CredentialClient::new(&data_dir)),
        temp_registry: TempArtifactRegistry::open(&db_path).unwrap(),
        prompt_search: Default::default(),
        db_path,
        data_dir,
    };
    (state, remote)
}

fn folder(state: State<'_, AppState>, root: &Path, op: &str) -> ExportRequest {
    let create =
        serde_json::from_value(json!({"action":"create","name":"example","opId":"create"}))
            .unwrap();
    let created = skill_projects::save_skill_folder(create, state.clone())
        .unwrap()
        .data
        .unwrap();
    let id = &created[0].id;
    let local = crate::local_repo_id(&root.join("source"));
    let remote = crate::repo_id("sample", "fixture", "main");
    let members = [
        skill_id(&local, "."),
        skill_id(&remote, "alpha"),
        skill_id(&remote, "beta"),
    ];
    let save = serde_json::from_value(json!({"action":"replaceMembers","folderId":id,
        "expectedRevision":1,"skillIds":members,"opId":"save","catalogRevision":created[0].catalog_revision}))
    .unwrap();
    let folders = skill_projects::save_skill_folder(save, state.clone())
        .unwrap()
        .data
        .unwrap();
    let listed = skill_projects::list_skill_folders(state)
        .unwrap()
        .data
        .unwrap();
    assert_eq!(folders, listed);
    ExportRequest {
        folder_id: id.clone(),
        expected_revision: 2,
        op_id: op.into(),
        language: Language::Zh,
    }
}

#[test]
fn mixed_export_groups_remote_requests_does_not_install_and_reopens_without_cached_source() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let (state, remote) = fixture(&root);
    let app = tauri::test::mock_builder()
        .manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state = app.state::<AppState>();
    let mut request = folder(app.state(), &root, &"a".repeat(32));
    assert_eq!(remote.downloads.load(Ordering::Relaxed), 0);
    for (index, id) in ["a", "b"].iter().enumerate() {
        request.op_id = id.repeat(32);
        request.language = if index == 0 {
            Language::Zh
        } else {
            Language::En
        };
        let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
            panic!()
        };
        let path = root.join(format!("output-{index}.zip"));
        let target = Destination::capture(path.clone()).unwrap();
        let mut report = Report::running();
        block_on(export_to(
            target,
            &state,
            &op,
            &chosen,
            &mut report,
            &root,
            |message, update| async move {
                assert!(!update);
                assert!(message.contains("SKILL.md"));
                assert!(message.contains(if index == 0 {
                    "仓库根目录"
                } else {
                    "repository root"
                }));
                Ok(())
            },
        ))
        .unwrap();
        assert_eq!(report.status, "completed");
        assert!(report
            .message
            .contains(if index == 0 { "校验" } else { "verification" }));
        assert_eq!(report.count, 3);
        assert_eq!(remote.downloads.load(Ordering::Relaxed), index + 1);
        assert!(report.updated.is_empty());
        let db = state.db.lock().unwrap();
        record(&db, op.id, &report).unwrap();
        let Start::Replay(replay) = begin(&db, &request).unwrap() else {
            panic!()
        };
        assert_eq!(replay.status, "completed");
        assert_eq!(replay.path.as_deref(), path.file_name().unwrap().to_str());
        assert_eq!(
            db.query_row("SELECT count(*) FROM skills WHERE installed=1", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM skill_sync_records", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(!root.join("library").exists());
        assert!(!root.join("backups").exists());
        let mut archive = ZipArchive::new(fs::File::open(&path).unwrap()).unwrap();
        for expected in ["local", "alpha", "beta"] {
            assert!(archive
                .by_name(&format!("skills/{expected}/SKILL.md"))
                .is_ok());
        }
        assert_eq!(archive.len(), 7);
    }
}

#[test]
fn cancellation_and_source_drift_during_confirmation_fail_without_partial_output() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let (state, _) = fixture(&root);
    let app = tauri::test::mock_builder()
        .manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state = app.state::<AppState>();
    let mut request = folder(app.state(), &root, &"c".repeat(32));
    for id in ["c", "d", "e"] {
        request.op_id = id.repeat(32);
        let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
            panic!()
        };
        let other = ExportRequest {
            op_id: "f".repeat(32),
            language: Language::Zh,
            folder_id: request.folder_id.clone(),
            expected_revision: 2,
        };
        assert!(begin(&state.db.lock().unwrap(), &other).is_err());
        let path = root.join("cancelled.zip");
        let target = Destination::capture(path.clone()).unwrap();
        let mut report = Report::running();
        let error = block_on(export_to(
            target,
            &state,
            &op,
            &chosen,
            &mut report,
            &root,
            |_, _| async {
                if id == "c" {
                    return Err(cancelled());
                }
                if id == "d" {
                    let status = skill_operation_status(
                        StatusRequest {
                            op_id: op.id.into(),
                            cancel: true,
                        },
                        app.state(),
                    )
                    .unwrap()
                    .data
                    .unwrap();
                    assert_eq!(status.status, "running");
                } else {
                    fs::write(root.join("source/SKILL.md"), "new content").unwrap();
                }
                Ok(())
            },
        ))
        .unwrap_err();
        report.stopped(error, op.language);
        assert_eq!(
            report.status,
            if id == "e" { "failed" } else { "cancelled" }
        );
        record(&state.db.lock().unwrap(), op.id, &report).unwrap();
        assert!(!path.exists());
        assert!(!root.join("library").exists());
    }
}

#[test]
fn operation_receipts_reject_cross_project_replay_and_report_prior_successes() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let (state, _) = fixture(&root);
    let app = tauri::test::mock_builder()
        .manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state = app.state::<AppState>();
    let mut request = folder(app.state(), &root, &"1".repeat(32));
    let db = state.db.lock().unwrap();
    let Start::New(_, op) = begin(&db, &request).unwrap() else {
        panic!()
    };
    let mut report = Report::running();
    report.updated.push("done".into());
    record(&db, op.id, &report).unwrap();
    recover_interrupted(&db).unwrap();
    let recovered = operation_status(&db, op.id).unwrap();
    assert_eq!(recovered.updated, vec!["done"]);
    assert_eq!(recovered.status, "unverified");
    report.stopped(unavailable(), op.language);
    assert!(report.message.contains("保留"));
    report.unverified(op.language);
    assert_eq!(report.status, "unverified");
    assert!(record(&db, op.id, &report).is_err());
    drop(op);
    request.folder_id = "other".into();
    assert!(begin(&db, &request).is_err());
    request.op_id = "../escape".into();
    assert!(begin(&db, &request).is_err());
}

fn install_and_link_alpha(state: &AppState, home: &Path, remote: &RemoteFixture) {
    let id = skill_id(&crate::repo_id("sample", "fixture", "main"), "alpha");
    block_on(crate::skill_sources::store(
        state,
        &id,
        crate::SkillActionMode::Install,
    ))
    .unwrap();
    let db = state.db.lock().unwrap();
    let initial = skill_links::snapshot(&db, home, &id, "codex").unwrap().out;
    assert_eq!(initial.state, "off");
    skill_links::change(
        &db,
        home,
        &skill_links::Request {
            skill_id: id,
            target: "codex".into(),
            linked: true,
            observed: initial.observed,
            op_id: crate::unique_operation_id("link"),
        },
    )
    .unwrap();
    remote.updated.store(true, Ordering::Release);
}

#[test]
fn update_requires_confirmation_then_reads_installed_files_and_preserves_existing_link() {
    use std::io::Read;
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    skill_links::with_test_home(&root, || {
        let (state, remote) = fixture(&root);
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<AppState>();
        let mut request = folder(app.state(), &root, &"2".repeat(32));
        install_and_link_alpha(&state, &root, &remote);
        let primary = root.join("library/alpha/SKILL.md");
        let link = root.join(".codex/skills/alpha");
        let target_file = root.join("upgrade.zip");
        let previous = fs::read(&primary).unwrap();
        assert_eq!(previous, b"# alpha");
        assert_eq!(fs::read_link(&link).unwrap(), root.join("library/alpha"));
        for confirm in [false, true] {
            request.op_id = if confirm {
                "3".repeat(32)
            } else {
                "2".repeat(32)
            };
            let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
                panic!()
            };
            let mut report = Report::running();
            let target = Destination::capture(target_file.clone()).unwrap();
            let result = block_on(export_to(
                target,
                &state,
                &op,
                &chosen,
                &mut report,
                &root,
                |message, update| {
                    assert!(update);
                    assert!(message.contains("alpha"));
                    assert!(message.contains("Codex"));
                    assert_eq!(fs::read(&primary).unwrap(), previous);
                    assert!(!target_file.exists());
                    std::future::ready(if confirm { Ok(()) } else { Err(cancelled()) })
                },
            ));
            if confirm {
                result.unwrap();
                assert_eq!(report.status, "completed");
                assert_eq!(report.updated, vec!["alpha"]);
            } else {
                report.stopped(result.unwrap_err(), op.language);
                assert_eq!(report.status, "cancelled");
                assert!(report.updated.is_empty());
                assert_eq!(fs::read(&primary).unwrap(), previous);
                assert!(!target_file.exists());
            }
            record(&state.db.lock().unwrap(), op.id, &report).unwrap();
        }
        let current = fs::read(&primary).unwrap();
        assert_eq!(current, b"# alpha\nnew upstream content");
        assert_eq!(fs::read(link.join("SKILL.md")).unwrap(), current);
        assert!(!root.join(".claude/skills/alpha").exists());
        assert!(!root.join("library/beta").exists());
        let mut archive = ZipArchive::new(fs::File::open(target_file).unwrap()).unwrap();
        let mut content = Vec::new();
        archive
            .by_name("skills/alpha/SKILL.md")
            .unwrap()
            .read_to_end(&mut content)
            .unwrap();
        assert_eq!(content, current);
        assert_eq!(remote.downloads.load(Ordering::Relaxed), 3);
    });
}

#[test]
fn failed_zip_stage_preserves_approved_update_and_retry_does_not_reapply_it() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    skill_links::with_test_home(&root, || {
        let (state, remote) = fixture(&root);
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<AppState>();
        let mut request = folder(app.state(), &root, &"4".repeat(32));
        install_and_link_alpha(&state, &root, &remote);
        let output = root.join("saved.zip");
        state
            .db
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER refuse_stage
           BEFORE UPDATE OF staging ON skill_export_receipts WHEN NEW.staging IS NOT NULL
           BEGIN SELECT RAISE(ABORT,'synthetic staging failure'); END;",
            )
            .unwrap();
        for first in [true, false] {
            request.op_id = if first {
                "4".repeat(32)
            } else {
                "5".repeat(32)
            };
            let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
                panic!()
            };
            let target = Destination::capture(output.clone()).unwrap();
            let mut report = Report::running();
            let result = block_on(export_to(
                target,
                &state,
                &op,
                &chosen,
                &mut report,
                &root,
                |_, update| {
                    assert_eq!(update, first);
                    std::future::ready(Ok(()))
                },
            ));
            if first {
                report.stopped(result.unwrap_err(), op.language);
                assert_eq!(report.updated, vec!["alpha"]);
                assert_eq!(report.status, "failed");
                assert!(!output.exists());
                assert!(!root.join(format!(".srt-skill-{}.tmp", op.id)).exists());
                state
                    .db
                    .lock()
                    .unwrap()
                    .execute_batch("DROP TRIGGER refuse_stage")
                    .unwrap();
            } else {
                result.unwrap();
                assert!(output.is_file());
                assert_eq!(report.status, "completed");
                assert!(report.updated.is_empty());
            }
            assert_eq!(
                fs::read(root.join("library/alpha/SKILL.md")).unwrap(),
                b"# alpha\nnew upstream content"
            );
            record(&state.db.lock().unwrap(), op.id, &report).unwrap();
        }
    });
}

#[test]
fn registered_backup_is_reused_only_for_the_verified_commit_and_tampering_blocks_fallback() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    skill_links::with_test_home(&root, || {
        let (state, remote) = fixture(&root);
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<AppState>();
        let mut request = folder(app.state(), &root, &"6".repeat(32));
        let repo = crate::repo_id("sample", "fixture", "main");
        let response = block_on(crate::repository_backups::backup_repositories(
            crate::BackupRepositoriesRequest {
                mode: "selected".into(),
                repo_ids: Some(vec![repo.clone()]),
            },
            app.state(),
        ))
        .unwrap();
        assert!(response.ok, "{:?}", response.error);
        let path: String = state
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT e.path FROM skill_archive_evidence e JOIN repositories r ON r.id=e.repo_id
             WHERE e.repo_id=?1 AND e.sha='current' AND e.account_epoch=r.account_epoch
               AND e.path=r.backup_path",
                [&repo],
                |row| row.get(0),
            )
            .unwrap();
        let path = PathBuf::from(path);
        assert_eq!(
            path.parent().unwrap().parent().unwrap(),
            root.join("backups")
        );
        assert_eq!(fs::read(&path).unwrap(), remote.bytes);
        assert_eq!(remote.downloads.load(Ordering::Relaxed), 1);
        for id in ["6", "7", "8", "9"] {
            request.op_id = id.repeat(32);
            let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
                panic!()
            };
            let output = if id == "6" {
                path.parent().unwrap().join("protected.zip")
            } else {
                root.join(format!("output-{id}.zip"))
            };
            if id == "8" {
                let mut tampered = remote.bytes.clone();
                tampered[8] ^= 1;
                fs::write(&path, tampered).unwrap();
            }
            if id == "9" {
                remote.updated.store(true, Ordering::Release);
            }
            let mut report = Report::running();
            let result = block_on(export_to(
                Destination::capture(output.clone()).unwrap(),
                &state,
                &op,
                &chosen,
                &mut report,
                &root,
                |_, _| std::future::ready(Ok(())),
            ));
            if id == "6" || id == "8" {
                let error = result.unwrap_err();
                assert_eq!(
                    error.code,
                    if id == "6" {
                        "skill_export_target_invalid"
                    } else {
                        "skill_backup_changed"
                    }
                );
                report.stopped(error, op.language);
                assert!(!output.exists());
            } else {
                result.unwrap();
                assert_eq!(report.status, "completed");
                assert_eq!(report.count, 3);
                assert!(output.is_file());
            }
            assert_eq!(
                remote.downloads.load(Ordering::Relaxed),
                if id == "9" { 2 } else { 1 }
            );
            record(&state.db.lock().unwrap(), op.id, &report).unwrap();
        }
        assert_ne!(fs::read(&path).unwrap(), remote.bytes);
        assert!(!root.join("library").exists());
    });
}

#[test]
fn offline_export_needs_confirmation_and_rejects_uninstalled_or_pending_changes() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    skill_links::with_test_home(&root, || {
        let (state, remote) = fixture(&root);
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<AppState>();
        let mut request = folder(app.state(), &root, &"ab".repeat(16));
        install_and_link_alpha(&state, &root, &remote);
        remote.updated.store(false, Ordering::Release);
        remote.offline.store(true, Ordering::Release);
        let alpha = skill_id(&crate::repo_id("sample", "fixture", "main"), "alpha");
        for id in ["ab", "bc", "cd", "de"] {
            request.op_id = id.repeat(16);
            if id == "bc" {
                let remove = serde_json::from_value(json!({
                    "action":"replaceMembers","folderId":request.folder_id,
                    "expectedRevision":request.expected_revision,"skillIds":[alpha],"opId":"only-alpha"
                })).unwrap();
                let list = skill_projects::save_skill_folder(remove, app.state())
                    .unwrap()
                    .data
                    .unwrap();
                request.expected_revision = list[0].revision;
            }
            if id == "de" {
                state
                    .db
                    .lock()
                    .unwrap()
                    .execute(
                        "UPDATE skills SET status='update-available' WHERE id=?1",
                        [&alpha],
                    )
                    .unwrap();
            }
            let Start::New(chosen, op) = begin(&state.db.lock().unwrap(), &request).unwrap() else {
                panic!()
            };
            let output = root.join(format!("offline-{id}.zip"));
            let mut report = Report::running();
            let mut asked = false;
            let result = block_on(export_to(
                Destination::capture(output.clone()).unwrap(),
                &state,
                &op,
                &chosen,
                &mut report,
                &root,
                |message, update| {
                    asked = true;
                    assert!(!update);
                    assert!(message.contains("alpha") && message.contains("最后核实"));
                    std::future::ready(if id == "bc" { Err(cancelled()) } else { Ok(()) })
                },
            ));
            assert_eq!(asked, matches!(id, "bc" | "cd"));
            if id == "cd" {
                result.unwrap();
                assert_eq!(report.status, "completed");
                assert_eq!(report.count, 1);
                assert!(output.is_file());
            } else {
                let error = result.unwrap_err();
                assert_eq!(
                    error.code,
                    if id == "bc" {
                        "skill_export_cancelled"
                    } else {
                        "github_network"
                    }
                );
                report.stopped(error, op.language);
                assert!(!output.exists());
            }
            assert!(report.updated.is_empty());
            record(&state.db.lock().unwrap(), op.id, &report).unwrap();
        }
        assert_eq!(remote.downloads.load(Ordering::Relaxed), 1);
    });
}
