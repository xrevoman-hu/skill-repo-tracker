use super::*;
use crate::{skill_export_tree, skill_index, skill_links, skill_sources};
use serde_json::{json, Value};
use std::fs;

fn fixture() -> (tempfile::TempDir, Connection, String) {
    let sandbox = tempfile::tempdir().unwrap();
    let db = Connection::open(sandbox.path().join("folders.sqlite")).unwrap();
    crate::migrate(&db).unwrap();
    let root = sandbox.path().join("fixture");
    fs::create_dir_all(root.join("alpha")).unwrap();
    fs::write(root.join("alpha/SKILL.md"), "# alpha").unwrap();
    let scans = crate::scan_skills_from_directory(&root, "fixture").unwrap();
    let repo = crate::save_local_repository(&db, &root, &scans, false).unwrap();
    let skill = crate::skill_id(&repo, "alpha");
    (sandbox, db, skill)
}

fn request(value: Value) -> FolderChange {
    serde_json::from_value(value).unwrap()
}

#[test]
fn unavailable_source_is_retained_as_missing_unless_the_library_has_a_local_copy() {
    let (_sandbox, db, skill) = fixture();
    let create = request(json!({"action":"create","name":"demo","opId":"create"}));
    let folder = &save(&db, &create).unwrap()[0];
    let change = request(json!({
        "action":"replaceMembers","folderId":folder.id,"expectedRevision":1,
        "catalogRevision":folder.catalog_revision,
        "skillIds":[skill],"opId":"set"
    }));
    save(&db, &change).unwrap();
    db.execute(
        "UPDATE skills SET status='source-unavailable', installed=0 WHERE id=?1",
        [&skill],
    )
    .unwrap();
    let unavailable = &folders(&db, None).unwrap()[0];
    assert!(unavailable.members[0].missing);
    assert!(save(
        &db,
        &request(json!({
            "action":"replaceMembers","folderId":folder.id,"expectedRevision":unavailable.revision,
        "skillIds":[skill],"opId":"reselect","catalogRevision":unavailable.catalog_revision
        }))
    )
    .is_err());
    db.execute("UPDATE skills SET installed=1 WHERE id=?1", [&skill])
        .unwrap();
    let restored = &folders(&db, None).unwrap()[0];
    assert!(!restored.members[0].missing);
    assert_eq!(restored.members[0].skill_id, skill);
}

#[test]
fn saved_folders_are_revisioned_idempotent_and_independent_of_the_skill_lifecycle() {
    let (sandbox, db, skill) = fixture();
    let create = request(json!({"action":"create","name":" 客户甲  ","opId":"create"}));
    let result = save(&db, &create).unwrap();
    assert_eq!(result[0].name, "客户甲");
    assert_eq!(result, save(&db, &create).unwrap());
    let id = &result[0].id;
    let rename = request(
        json!({"action":"rename","name":"Client","folderId":id,"expectedRevision":1,"opId":"rename"}),
    );
    let folders = save(&db, &rename).unwrap();
    assert_eq!(folders[0].revision, 2);
    assert_eq!(folders, save(&db, &rename).unwrap());
    let change = request(
        json!({"action":"replaceMembers","folderId":id,"expectedRevision":2,"skillIds":[skill],"opId":"change",
            "catalogRevision":folders[0].catalog_revision}),
    );
    let folders = save(&db, &change).unwrap();
    assert_eq!(folders[0].members[0].skill_id, skill);
    assert_eq!(folders[0].members[0].repo_name, "fixture");
    assert_eq!(folders[0].members[0].name, "alpha");
    assert_eq!(folders[0].revision, 3);
    assert_eq!(folders, save(&db, &change).unwrap());
    let other = Connection::open(sandbox.path().join("folders.sqlite")).unwrap();
    let saved = snapshot(&other, id, 3).unwrap();
    assert_eq!(saved, folders[0]);
    assert!(serde_json::to_value(&saved).unwrap()["members"][0]
        .get("instanceId")
        .is_none());

    // Reusing a legacy skill ID must not silently restore a reference.
    db.execute(
        "UPDATE skills SET instance_id='replacement' WHERE id=?1",
        [&skill],
    )
    .unwrap();
    assert!(snapshot(&db, id, 3).is_err());
    let missing = snapshot(&db, id, 4).unwrap();
    assert!(missing.members[0].missing);
    let stale = &missing.members[0].skill_id;
    assert!(stale.starts_with("missing:"));
    let keep = request(
        json!({"action":"replaceMembers","folderId":id,"expectedRevision":4,"skillIds":[skill,stale],"opId":"keep",
            "catalogRevision":missing.catalog_revision}),
    );
    let kept = save(&db, &keep).unwrap();
    assert_eq!(kept[0].members.len(), 2);
    assert!(kept[0].members[1].missing);
    let remove = request(
        json!({"action":"replaceMembers","folderId":id,"expectedRevision":5,"skillIds":[skill],"opId":"remove"}),
    );
    let cleaned = save(&db, &remove).unwrap();
    assert_eq!(cleaned[0].members.len(), 1);
    assert!(!cleaned[0].members[0].missing);
    let delete =
        request(json!({"action":"delete","folderId":id,"expectedRevision":6,"opId":"delete"}));
    assert!(save(&db, &delete).unwrap().is_empty());
    assert!(save(&db, &delete).unwrap().is_empty());
    assert_eq!(
        db.query_row("SELECT count(*) FROM skill_folder_items", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM skills", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(sandbox.path().join("fixture/alpha/SKILL.md").exists());
}

#[test]
fn new_selection_keeps_the_instance_seen_when_the_picker_opened() {
    let (_sandbox, db, skill) = fixture();
    let create = request(json!({"action":"create","name":"demo","opId":"create"}));
    let opened = &save(&db, &create).unwrap()[0];
    let selection = request(json!({
        "action":"replaceMembers","folderId":opened.id,"expectedRevision":1,
        "catalogRevision":opened.catalog_revision,"skillIds":[skill],"opId":"choose"
    }));
    db.execute(
        "UPDATE skills SET instance_id='replacement' WHERE id=?1",
        [&skill],
    )
    .unwrap();
    assert!(save(&db, &selection).is_err());
    let refreshed = snapshot(&db, &opened.id, 1).unwrap();
    assert_ne!(refreshed.catalog_revision, opened.catalog_revision);
    assert!(refreshed.members.is_empty());
    let changed = save(
        &db,
        &FolderChange {
            catalog_revision: Some(refreshed.catalog_revision),
            ..selection
        },
    )
    .unwrap();
    assert_eq!(changed[0].members[0].instance_id, "replacement");
    db.execute("DELETE FROM skills WHERE id=?1", [&skill])
        .unwrap();
    assert!(snapshot(&db, &opened.id, 2).is_err());
    assert!(snapshot(&db, &opened.id, 3).unwrap().members[0].missing);
}

#[test]
fn rejects_unsafe_names_replays_unseen_members_and_concurrent_edits_atomically() {
    let (_sandbox, db, skill) = fixture();
    for name in [
        "",
        "  ",
        "..",
        "a/b",
        "a\\b",
        "a:b",
        ".hidden",
        "a\nb",
        "trailing.",
    ] {
        assert!(normalized_name(Some(name)).is_err());
    }
    assert!(validate_operation("../bad").is_err());
    assert!(validate_operation("").is_err());
    assert!(validate_operation(&"a".repeat(130)).is_err());
    assert!(serde_json::from_value::<FolderChange>(
        json!({"action":"create","opId":"1","name":"A","path":"evil"})
    )
    .is_err());
    let folders = save(
        &db,
        &request(json!({"action":"create","opId":"one","name":"Équipe"})),
    )
    .unwrap();
    let id = &folders[0].id;
    for bad in [
        json!({"action":"create","opId":"two","name":"e\u{301}QUIPE"}),
        json!({"action":"create","opId":"one","name":"Changed"}),
        json!({"action":"delete","opId":"del","folderId":id,"expectedRevision":0}),
        json!({"action":"delete","opId":"del","folderId":id,"expectedRevision":1,"name":"x"}),
        json!({"action":"replaceMembers","opId":"set","folderId":id,"expectedRevision":1,"skillIds":[skill,skill]}),
        json!({"action":"replaceMembers","opId":"set","folderId":id,"expectedRevision":1,"skillIds":[skill,"missing:unknown"]}),
        json!({"action":"rename","opId":"rename","expectedRevision":1,"name":"B"}),
        json!({"action":"create","opId":"bad","name":"B","folderId":id}),
    ] {
        assert!(save(&db, &request(bad)).is_err());
        assert_eq!(snapshot(&db, id, 1).unwrap(), folders[0]);
    }
    db.execute_batch(
        "CREATE TRIGGER refuse BEFORE INSERT ON skill_folder_receipts
        BEGIN SELECT RAISE(ABORT,'synthetic receipt failure'); END;",
    )
    .unwrap();
    assert!(save(
        &db,
        &request(json!({"action":"delete","opId":"abort","folderId":id,"expectedRevision":1}))
    )
    .is_err());
    assert_eq!(snapshot(&db, id, 1).unwrap(), folders[0]);
}

#[test]
fn failed_move_restores_only_unchanged_files_into_an_unoccupied_location() {
    let (sandbox, db, _) = fixture();
    let home = sandbox.path().canonicalize().unwrap();
    let source = home.join("fixture/alpha");
    let moved = home.join("removed/alpha");
    let digest = skill_export_tree::read_directory(&source).unwrap().digest();
    skill_index::move_library_tree(&source, &moved).unwrap();
    let rollback = || skill_index::finish_move(&db, &source, &moved, &digest, |_| Ok(0));
    assert_eq!(rollback().unwrap_err().code, "skill_link_changed");
    assert_eq!(fs::read(source.join("SKILL.md")).unwrap(), b"# alpha");
    assert!(!moved.exists());

    skill_index::move_library_tree(&source, &moved).unwrap();
    fs::create_dir(&source).unwrap();
    fs::write(source.join("SKILL.md"), "other").unwrap();
    assert_eq!(
        rollback().unwrap_err().code,
        "skill_replace_recovery_required"
    );
    assert_eq!(fs::read(source.join("SKILL.md")).unwrap(), b"other");
    assert_eq!(fs::read(moved.join("SKILL.md")).unwrap(), b"# alpha");

    let result = skill_index::finish_move(&db, &source, &moved, &digest, |tx| {
        fs::write(moved.join("SKILL.md"), "edited")?;
        tx.execute("DELETE FROM skills", []).map_err(Into::into)
    });
    assert_eq!(result.unwrap_err().code, "skill_replace_recovery_required");
    assert_eq!(fs::read(moved.join("SKILL.md")).unwrap(), b"edited");
    let count: i64 = db
        .query_row("SELECT count(*) FROM skills", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn library_and_repository_guards_include_restore_records_and_legacy_scan_aliases() {
    let (sandbox, db, id) = fixture();
    let home = sandbox.path().canonicalize().unwrap();
    let library = home.join("library");
    let backup = home.join("backup");
    let repo = crate::load_skill_record(&db, &id).unwrap().unwrap().repo_id;
    crate::seed_settings(&db, &home, &backup, &library).unwrap();
    skill_links::with_test_home(&home, || {
        for path in [home.join("../library"), "relative".into()] {
            let err = skill_index::check_roots(&db, &path, &backup).unwrap_err();
            assert_eq!(err.code, "skill_root_invalid");
        }
        for path in [home.clone(), backup.join("nested"), home.join(".codex")] {
            let err = skill_index::check_roots(&db, &path, &backup).unwrap_err();
            assert_eq!(err.code, "skill_root_conflict");
        }
        let protect = || skill_index::protect_repository(&db, &repo);
        protect().unwrap();
        db.execute("UPDATE skills SET deleted_path='pending'", [])
            .unwrap();
        assert_eq!(protect().unwrap_err().code, "repository_in_use");
        let err = skill_index::check_roots(&db, &home.join("new"), &backup).unwrap_err();
        assert_eq!(err.code, "library_in_use");

        let entry = library.join("alpha");
        db.execute(
            "UPDATE skills SET installed=1,deleted_path=NULL,source_type='installed_local',install_path=?1",
            [crate::path_string(&entry)],
        )
        .unwrap();
        assert_eq!(protect().unwrap_err().code, "repository_in_use");
        let check_alias = || skill_index::check_scan_aliases(&db, &entry, "different-source");
        check_alias().unwrap();
        db.execute(
            "INSERT INTO skill_sync_records(skill_id,target_id,target_path,skill_path,content_hash,synced_at)
             VALUES (?1,'gemini','target','target/alpha','hash','now')",
            [&id],
        )
        .unwrap();
        assert_eq!(
            check_alias().unwrap_err().code,
            "skill_destination_conflict"
        );
        db.execute("UPDATE skills SET installed=0", []).unwrap();
        assert_eq!(protect().unwrap_err().code, "repository_in_use");
    });
}

#[test]
fn a_new_head_or_archived_branch_cannot_authorize_an_old_skill_operation() {
    let (_sandbox, db, id) = fixture();
    db.execute(
        "UPDATE repositories SET source_type='github', remote_sha='first', verified_sha='first'",
        [],
    )
    .unwrap();
    let skill = crate::load_skill_record(&db, &id).unwrap().unwrap();
    let load = || {
        crate::load_repository(&db, &skill.repo_id)
            .unwrap()
            .unwrap()
    };
    let matches = |repo: &crate::RepoRecord| {
        skill_sources::matches_conflict_source(&db, &skill, repo).unwrap()
    };
    let before = load();
    assert!(matches(&before));
    db.execute("UPDATE repositories SET remote_sha='next'", [])
        .unwrap();
    assert!(!matches(&before));
    assert!(!matches(&load()));
    db.execute("UPDATE repositories SET verified_sha='next'", [])
        .unwrap();
    let scanned = load();
    assert!(matches(&scanned));
    assert!(!matches(&before));
    db.execute("UPDATE repositories SET check_status='archived'", [])
        .unwrap();
    assert!(!matches(&scanned));
    assert!(!matches(&load()));
    assert!(crate::skill_fetch::check_binding(&db, &scanned, scanned.account_epoch).is_err());
    let error = crate::skill_fetch::require_active(&load(), false).unwrap_err();
    assert_eq!(error.code, "repository_archived");
    assert!(error.message.contains("归档"));
    let error = crate::skill_fetch::require_active(&load(), true).unwrap_err();
    assert!(error.message.contains("archived"));
}

#[test]
fn conflict_review_rejects_rebound_repositories_and_redirected_local_files() {
    let (sandbox, db, id) = fixture();
    let home = sandbox.path().canonicalize().unwrap();
    let root = home.join("fixture");
    let skill = crate::load_skill_record(&db, &id).unwrap().unwrap();
    let original = || {
        crate::load_repository(&db, &skill.repo_id)
            .unwrap()
            .unwrap()
    };
    let matches =
        |repo: &crate::RepoRecord| skill_sources::matches_conflict_source(&db, &skill, repo);
    let repo = original();
    assert!(matches(&repo).is_ok());
    for changed in [
        crate::RepoRecord {
            id: "other".into(),
            ..original()
        },
        crate::RepoRecord {
            source_type: "github".into(),
            ..original()
        },
        crate::RepoRecord {
            github_account_id: Some("other".into()),
            ..original()
        },
        crate::RepoRecord {
            ref_name: "branch".into(),
            ..original()
        },
    ] {
        assert!(!matches(&changed).unwrap());
    }
    for path in [home.join("outside"), root.join("sibling")] {
        db.execute(
            "UPDATE skills SET local_path=?1",
            [crate::path_string(&path)],
        )
        .unwrap();
        assert_eq!(matches(&repo).unwrap_err().code, "skill_source_changed");
    }
    db.execute("UPDATE repositories SET source_identity=NULL", [])
        .unwrap();
    assert_eq!(matches(&repo).unwrap_err().code, "local_source_unverified");
}

#[test]
fn stale_install_records_cannot_authorize_a_different_library_directory() {
    let (sandbox, db, id) = fixture();
    let home = sandbox.path().canonicalize().unwrap();
    let library = home.join("library");
    let entry = library.join("alpha");
    crate::seed_settings(&db, &home, &home.join("backup"), &library).unwrap();
    let mut skill = crate::load_skill_record(&db, &id).unwrap().unwrap();
    skill.install_path = Some(crate::path_string(&entry));
    let rejected = |row: &crate::SkillRecord| {
        let err = skill_sources::library_path(&db, row).unwrap_err();
        assert_eq!(err.code, "skill_source_changed");
    };
    rejected(&skill);
    skill.installed = true;
    rejected(&skill);
    fs::create_dir_all(entry.join("SKILL.md")).unwrap();
    rejected(&skill);
    fs::rename(&entry, library.join("old")).unwrap();
    fs::create_dir(&entry).unwrap();
    fs::write(entry.join("SKILL.md"), "replacement").unwrap();
    let old = skill_index::directory_identity(&library.join("old")).unwrap();
    db.execute("UPDATE skills SET library_identity=?1", [old])
        .unwrap();
    rejected(&skill);
    skill.install_path = Some(crate::path_string(&library.join("old")));
    rejected(&skill);
    assert_eq!(fs::read(entry.join("SKILL.md")).unwrap(), b"replacement");
}
