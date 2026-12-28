use super::*;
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
