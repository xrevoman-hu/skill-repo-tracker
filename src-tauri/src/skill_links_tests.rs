use crate::{
    hash_directory, migrate, path_string, seed_settings, set_setting,
    skill_conversion::{apply, preview, ApplyRequest, Choice},
    skill_links::{change, ensure_unlinked, ensure_unlinked_at, snapshot, with_test_home, Request},
    skill_links_fs::{manifest, Dir},
    unique_operation_id,
};
use rusqlite::{params, Connection};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
};

struct Fixture {
    _dir: tempfile::TempDir,
    home: PathBuf,
    db: Connection,
    source: PathBuf,
}

const SKILL: &str = "skill-fixture";
const NAME: &str = "检查资料";

fn files(dir: &Path) {
    fs::create_dir_all(dir.join("scripts")).unwrap();
    fs::create_dir_all(dir.join("empty")).unwrap();
    fs::write(dir.join("SKILL.md"), "fixture").unwrap();
    fs::write(dir.join("manifest.json"), "skill-owned").unwrap();
    fs::write(dir.join("scripts/run.sh"), "exit 0").unwrap();
    fs::set_permissions(
        dir.join("scripts/run.sh"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let db = Connection::open_in_memory().unwrap();
        migrate(&db).unwrap();
        let library = home.join("SkillRepoTracker/skills");
        let source = library.join(NAME);
        files(&source);
        seed_settings(&db, &home, &home.join("backups"), &library).unwrap();
        db.execute_batch(
            "INSERT INTO repositories
          (id,name,owner,repo,ref_name,repo_type,url,branch,created_at,updated_at)
          VALUES ('repo','fixture','fixture','repo','main','skill repo','','main','now','now')",
        )
        .unwrap();
        db.execute("INSERT INTO skills
          (id,repo_id,name,repo_name,path,ref_name,remote_version,status,installed,install_path,installed_hash)
          VALUES (?1,'repo',?2,'repo','skills/fixture','main','v1','installed-latest',1,?3,?4)",
          params![SKILL,NAME,path_string(&source),hash_directory(&source).unwrap()]).unwrap();
        Self {
            _dir: dir,
            home,
            db,
            source,
        }
    }

    fn location(&self, target: &str) -> PathBuf {
        self.home.join(format!(".{target}/skills")).join(NAME)
    }

    fn legacy(&self, target: &str) {
        let path = self.location(target);
        files(&path);
        self.db.execute(
          "INSERT INTO skill_sync_records(skill_id,target_id,target_path,skill_path,content_hash,synced_at)
           VALUES(?1,?2,?3,?4,?5,'now')",
           params![SKILL,target,path_string(path.parent().unwrap()),path_string(&path),hash_directory(&path).unwrap()]).unwrap();
    }

    fn state(&self, target: &str) -> String {
        snapshot(&self.db, &self.home, SKILL, target)
            .unwrap()
            .out
            .state
    }

    fn request(&self, target: &str, linked: bool) -> Request {
        let read = snapshot(&self.db, &self.home, SKILL, target).unwrap();
        Request {
            skill_id: SKILL.into(),
            target: target.into(),
            linked,
            observed: read.out.observed,
            op_id: unique_operation_id("toggle"),
        }
    }

    fn toggle(&self, target: &str, linked: bool) {
        change(&self.db, &self.home, &self.request(target, linked)).unwrap();
    }

    fn batch(&self) -> ApplyRequest {
        let shown = preview(&self.db, &self.home).unwrap();
        let choices = shown
            .items
            .into_iter()
            .filter(|it| it.eligible)
            .map(|it| Choice {
                skill_id: it.skill_id,
                linked: it.target == "codex",
                target: it.target,
                confirmed: true,
            })
            .collect();
        ApplyRequest {
            preview_id: shown.preview_id,
            choices,
            op_id: unique_operation_id("convert"),
        }
    }
}

#[test]
fn links_are_independent_and_replayed_requests_never_republish() {
    let f = Fixture::new();
    let request = f.request("codex", true);
    let result = change(&f.db, &f.home, &request).unwrap();
    assert_eq!(result.state, "linked");
    with_test_home(&f.home, || {
        assert!(ensure_unlinked(&f.db, Some(SKILL)).is_err())
    });
    assert_eq!(f.state("claude"), "off");
    f.toggle("claude", true);
    assert_eq!(fs::read_link(f.location("codex")).unwrap(), f.source);
    let stale = f.request("codex", false);
    f.toggle("codex", false);
    assert!(change(&f.db, &f.home, &stale).is_err());
    assert_eq!(change(&f.db, &f.home, &request).unwrap().state, "off");
    assert!(!f.location("codex").is_symlink());
    assert_eq!(f.state("claude"), "linked");
    assert!(f.source.join("SKILL.md").is_file());
    f.toggle("claude", false);
    ensure_unlinked_at(&f.db, &f.home, None).unwrap();
}

#[test]
fn independent_link_never_assumes_ownership_of_same_source_or_recreated_link() {
    let f = Fixture::new();
    let path = f.location("codex");
    let pending = f.request("codex", true);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    symlink(&f.source, &path).unwrap();
    assert_eq!(f.state("codex"), "external");
    assert!(change(&f.db, &f.home, &pending).is_err());
    assert!(ensure_unlinked_at(&f.db, &f.home, None).is_err());
    assert!(change(&f.db, &f.home, &f.request("codex", false)).is_err());
    fs::remove_file(&path).unwrap();
    f.toggle("codex", true);
    let cancel = f.request("codex", false);
    fs::rename(&path, f.home.join("saved-link")).unwrap();
    symlink(&f.source, &path).unwrap();
    assert_eq!(f.state("codex"), "conflict");
    assert!(change(&f.db, &f.home, &cancel).is_err());
    assert!(path.is_symlink());
    fs::remove_file(&path).unwrap();
    files(&path);
    assert_eq!(f.state("codex"), "conflict");
    assert!(change(&f.db, &f.home, &f.request("codex", false)).is_err());
    assert!(path.join("SKILL.md").exists());
}

#[test]
fn missing_and_broken_links_can_only_be_removed_explicitly() {
    let f = Fixture::new();
    f.toggle("codex", true);
    f.toggle("claude", true);
    fs::remove_file(f.location("codex")).unwrap();
    assert_eq!(f.state("codex"), "missing");
    assert!(change(&f.db, &f.home, &f.request("codex", true)).is_err());
    f.toggle("codex", false);
    assert_eq!(f.state("codex"), "off");
    fs::rename(&f.source, f.home.join("stored")).unwrap();
    assert_eq!(f.state("claude"), "broken");
    assert_eq!(f.state("codex"), "conflict");
    assert_eq!(
        change(&f.db, &f.home, &f.request("claude", false))
            .unwrap()
            .state,
        "conflict"
    );
    assert!(!f.location("claude").is_symlink());
    assert!(f.home.join("stored/SKILL.md").is_file());
}

#[test]
fn unsafe_root_or_unknown_target_never_writes() {
    let f = Fixture::new();
    let stale = f.request("codex", true);
    symlink(f.home.join("SkillRepoTracker"), f.home.join(".codex")).unwrap();
    assert!(snapshot(&f.db, &f.home, SKILL, "codex").is_err());
    assert!(snapshot(&f.db, &f.home, SKILL, "hermes").is_err());
    assert!(snapshot(&f.db, &f.home, SKILL, "../parent").is_err());
    assert!(change(&f.db, &f.home, &stale).is_err());
    set_setting(
        &f.db,
        "skill_library_root",
        path_string(&f.home.join(".claude/skills")),
    )
    .unwrap();
    assert!(snapshot(&f.db, &f.home, SKILL, "claude").is_err());
    assert!(f.source.join("SKILL.md").exists());
}

#[test]
fn declining_or_changing_a_conversion_keeps_all_originals() {
    let f = Fixture::new();
    f.legacy("codex");
    f.legacy("claude");
    let mut batch = f.batch();
    assert_eq!(batch.choices.len(), 2);
    batch.choices[0].confirmed = false;
    assert!(apply(&f.db, &f.home, &batch).is_err());
    batch.choices[0].confirmed = true;
    let script = f.location("claude").join("scripts/run.sh");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(apply(&f.db, &f.home, &batch).is_err());
    assert_eq!(f.batch().choices.len(), 1);
    assert!(f.location("codex").is_dir());
    assert_eq!(f.state("claude"), "legacy");
    assert!(!f.home.join("SkillRepoTracker/skill-conversions").exists());
    assert!(change(&f.db, &f.home, &f.request("codex", false)).is_err());
}

#[test]
fn batch_backs_up_native_manifest_and_empty_directories_before_converting_and_restoring() {
    let f = Fixture::new();
    f.legacy("codex");
    f.legacy("claude");
    let request = f.batch();
    let report = apply(&f.db, &f.home, &request).unwrap();
    assert_eq!(
        (report.completed, report.failed, report.remaining),
        (2, 0, 0)
    );
    let item = fs::read_dir(&report.backup_path)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    for target in ["codex", "claude"] {
        let parent = item.join(target);
        assert!(parent.join("manifest.json").is_file());
        assert_eq!(
            fs::read_to_string(parent.join("payload/manifest.json")).unwrap(),
            "skill-owned"
        );
        assert!(parent.join("payload/empty").is_dir());
        assert_eq!(
            manifest(&parent.join("payload")).unwrap(),
            manifest(&f.source).unwrap()
        );
    }
    assert_eq!(f.state("codex"), "linked");
    assert_eq!(f.state("claude"), "off");
    assert!(!f.location("claude").exists());
    assert_eq!(apply(&f.db, &f.home, &request).unwrap().completed, 2);
    let restore = preview(&f.db, &f.home).unwrap();
    assert!(restore.items.iter().all(|it| it.action == "restore"));
    let result = apply(&f.db, &f.home, &f.batch()).unwrap();
    assert_eq!(result.completed, 2);
    assert_eq!(f.state("codex"), "legacy");
    assert_eq!(f.state("claude"), "legacy");
    assert!(!f.location("codex").is_symlink());
    assert_eq!(
        fs::read_to_string(f.location("claude").join("manifest.json")).unwrap(),
        "skill-owned"
    );
}

#[test]
fn converted_link_can_be_revoked_and_tampered_backup_cannot_be_used() {
    let f = Fixture::new();
    f.legacy("codex");
    f.legacy("claude");
    let result = apply(&f.db, &f.home, &f.batch()).unwrap();
    let stale = f.batch();
    f.toggle("codex", false);
    assert!(apply(&f.db, &f.home, &stale).is_err());
    let restore = f.batch();
    assert_eq!(restore.choices.len(), 1);
    let item = fs::read_dir(result.backup_path)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(item.join("claude/payload/SKILL.md"), "changed").unwrap();
    assert!(apply(&f.db, &f.home, &restore).is_err());
    assert!(f.batch().choices.is_empty());
    assert!(!f.location("claude").exists());
}

#[test]
fn failed_record_commit_rolls_back_and_does_not_remove_a_user_directory() {
    let f = Fixture::new();
    f.db.execute_batch(
        "CREATE TRIGGER fail_link_commit BEFORE INSERT ON managed_skill_links
       BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )
    .unwrap();
    assert!(change(&f.db, &f.home, &f.request("codex", true)).is_err());
    assert_eq!(f.state("codex"), "off");
    assert!(!f.location("codex").is_symlink());
    f.legacy("claude");
    let report = apply(&f.db, &f.home, &f.batch()).unwrap();
    assert_eq!(report.failed, 1);
    assert_eq!(f.state("claude"), "legacy");
    assert_eq!(
        manifest(&f.location("claude")).unwrap(),
        manifest(&f.source).unwrap()
    );
}

#[test]
fn interrupted_committed_operation_is_reconciled_without_republishing() {
    let f = Fixture::new();
    f.db.execute_batch(
        "CREATE TRIGGER interrupt BEFORE UPDATE ON skill_link_operations
        WHEN NEW.state='complete' BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )
    .unwrap();
    assert!(change(&f.db, &f.home, &f.request("codex", true)).is_err());
    assert_eq!(f.state("codex"), "recovery");
    let before = Dir::open_root(f.location("codex").parent().unwrap())
        .unwrap()
        .entry(NAME)
        .unwrap();
    f.db.execute_batch("DROP TRIGGER interrupt").unwrap();
    let batch = f.batch();
    assert_eq!(batch.choices.len(), 1);
    assert_eq!(preview(&f.db, &f.home).unwrap().items[0].action, "recover");
    let result = apply(&f.db, &f.home, &batch).unwrap();
    assert_eq!(result.completed, 1);
    assert_eq!(f.state("codex"), "linked");
    assert_eq!(
        Dir::open_root(f.location("codex").parent().unwrap())
            .unwrap()
            .entry(NAME)
            .unwrap(),
        before
    );
}

#[test]
fn legacy_copy_with_symlink_or_missing_backup_location_is_protected() {
    let f = Fixture::new();
    f.legacy("codex");
    let slot = f.home.join("SkillRepoTracker/skill-conversions");
    fs::write(&slot, "occupied").unwrap();
    assert!(apply(&f.db, &f.home, &f.batch()).is_err());
    assert_eq!(f.state("codex"), "legacy");
    symlink(
        f.source.join("SKILL.md"),
        f.location("codex").join("external"),
    )
    .unwrap();
    assert!(f.batch().choices.is_empty());
    assert_eq!(fs::read_to_string(&slot).unwrap(), "occupied");
    assert!(f.source.join("SKILL.md").is_file());
}

#[test]
fn uninstalled_or_replaced_source_is_not_eligible_for_new_links() {
    let f = Fixture::new();
    let request = f.request("codex", true);
    fs::rename(&f.source, f.home.join("original")).unwrap();
    files(&f.source);
    assert!(change(&f.db, &f.home, &request).is_err());
    f.db.execute("UPDATE skills SET installed=0 WHERE id=?1", [SKILL])
        .unwrap();
    assert!(change(&f.db, &f.home, &f.request("codex", true)).is_err());
    assert!(!f.location("codex").exists());
}

#[test]
fn interrupted_cleanup_accepts_only_unmodified_remaining_entries() {
    use crate::skill_links_fs::{changed, clear_tree};
    let f = Fixture::new();
    let stage = Dir::open_root(&f.home).unwrap().make("stage").unwrap();
    let old = stage.path.join("old");
    files(&old);
    let original = stage.entry("old").unwrap().unwrap();
    let expected = manifest(&old).unwrap();
    let mut receipt = Vec::new();
    let capture = clear_tree(&stage, "old", &original, &expected, |intact, entries| {
        assert!(intact);
        receipt = entries.to_vec();
        Err(changed())
    });
    assert!(capture.is_err());
    fs::remove_file(old.join("scripts/run.sh")).unwrap();
    fs::remove_dir(old.join("scripts")).unwrap();
    let resume = |intact: bool, entries: &[String]| {
        assert!(!intact);
        if receipt.starts_with(entries) {
            Ok(())
        } else {
            Err(changed())
        }
    };
    fs::write(old.join("SKILL.md"), "edited").unwrap();
    assert!(clear_tree(&stage, "old", &original, &expected, resume).is_err());
    assert_eq!(fs::read_to_string(old.join("SKILL.md")).unwrap(), "edited");
    fs::write(old.join("SKILL.md"), "fixture").unwrap();
    clear_tree(&stage, "old", &original, &expected, resume).unwrap();
    assert!(!old.exists());
}

#[test]
fn recovery_cannot_reuse_a_replacement_link_even_if_the_target_is_identical() {
    let f = Fixture::new();
    f.db.execute_batch(
        "CREATE TRIGGER interrupt BEFORE UPDATE ON skill_link_operations
       WHEN NEW.state='complete' BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )
    .unwrap();
    assert!(change(&f.db, &f.home, &f.request("codex", true)).is_err());
    f.db.execute_batch("DROP TRIGGER interrupt").unwrap();
    let request = f.batch();
    let path = f.location("codex");
    fs::rename(&path, f.home.join("old-link")).unwrap();
    symlink(&f.source, &path).unwrap();
    assert!(apply(&f.db, &f.home, &request).is_err());
    let result = apply(&f.db, &f.home, &f.batch()).unwrap();
    assert_eq!(result.failed, 1);
    assert_eq!(f.state("codex"), "recovery");
    assert_eq!(fs::read_link(path).unwrap(), f.source);
}

#[test]
fn backup_note_is_part_of_restore_evidence() {
    let f = Fixture::new();
    f.legacy("codex");
    let report = apply(&f.db, &f.home, &f.batch()).unwrap();
    let next = f.batch();
    assert_eq!(next.choices.len(), 1);
    let item = fs::read_dir(report.backup_path)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(item.join("codex/manifest.json"), "modified").unwrap();
    assert!(apply(&f.db, &f.home, &next).is_err());
    assert!(f.batch().choices.is_empty());
    assert_eq!(f.state("codex"), "linked");
}

#[test]
fn second_item_failure_retains_first_result_and_unprocessed_backup() {
    let f = Fixture::new();
    f.legacy("codex");
    f.legacy("claude");
    f.db.execute_batch(
        "CREATE TRIGGER fail_second BEFORE INSERT ON managed_skill_links
      WHEN NEW.target_id='claude' BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )
    .unwrap();
    let result = apply(&f.db, &f.home, &f.batch()).unwrap();
    assert_eq!(
        (result.completed, result.failed, result.remaining),
        (1, 1, 0)
    );
    assert_eq!(f.state("codex"), "linked");
    assert_eq!(f.state("claude"), "legacy");
    let item = fs::read_dir(result.backup_path)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    for target in ["codex", "claude"] {
        assert_eq!(
            manifest(&item.join(target).join("payload")).unwrap(),
            manifest(&f.source).unwrap()
        );
    }
}

#[test]
fn other_tool_parent_alias_cannot_leak_a_single_tool_write() {
    let f = Fixture::new();
    let request = f.request("codex", true);
    fs::create_dir(f.home.join(".codex")).unwrap();
    symlink(f.home.join(".codex"), f.home.join(".claude")).unwrap();
    assert!(change(&f.db, &f.home, &request).is_err());
    assert!(!f.location("codex").exists());
    assert!(!f.location("claude").exists());
}

#[test]
fn operation_ids_bind_the_exact_request_even_after_rollback_or_success() {
    let f = Fixture::new();
    let mut request = f.request("codex", true);
    for invalid in [" ".into(), "x".repeat(257)] {
        request.op_id = invalid;
        assert!(change(&f.db, &f.home, &request).is_err());
    }
    request.op_id = unique_operation_id("toggle");
    f.db.execute_batch(
        "CREATE TRIGGER change_source AFTER UPDATE ON skill_link_operations
         WHEN NEW.state='published' BEGIN UPDATE skills SET source_rev=source_rev+1; END;",
    )
    .unwrap();
    assert!(change(&f.db, &f.home, &request).is_err());
    assert_eq!(f.state("codex"), "off");
    assert!(!f.location("codex").is_symlink());
    f.db.execute_batch("DROP TRIGGER change_source").unwrap();
    assert!(change(&f.db, &f.home, &request).is_err());
    let mut next = f.request("codex", true);
    change(&f.db, &f.home, &next).unwrap();
    next.linked = false;
    assert!(change(&f.db, &f.home, &next).is_err());
    assert_eq!(fs::read_link(f.location("codex")).unwrap(), f.source);
}

#[test]
fn conversion_selection_rejects_duplicates_unknown_items_and_changed_replays() {
    let f = Fixture::new();
    f.legacy("codex");
    let mut request = f.batch();
    let choice = request.choices.pop().unwrap();
    assert!(apply(&f.db, &f.home, &request).is_err());
    request.choices.push(choice);
    request.choices.push(f.batch().choices.pop().unwrap());
    assert!(apply(&f.db, &f.home, &request).is_err());
    request.choices[1].skill_id = "unknown".into();
    assert!(apply(&f.db, &f.home, &request).is_err());
    assert!(!f.home.join("SkillRepoTracker/skill-conversions").exists());
    request.choices.truncate(1);
    assert_eq!(apply(&f.db, &f.home, &request).unwrap().completed, 1);
    request.choices[0].linked = false;
    assert!(apply(&f.db, &f.home, &request).is_err());
    assert_eq!(f.state("codex"), "linked");
}

#[test]
fn legacy_records_must_still_match_both_endpoints() {
    let f = Fixture::new();
    f.legacy("codex");
    for edit in [
        "UPDATE skills SET installed=0",
        "UPDATE skill_sync_records SET target_path='elsewhere'",
        "UPDATE skill_sync_records SET skill_path='elsewhere'",
        "UPDATE skill_sync_records SET content_hash=NULL",
    ] {
        f.db.execute_batch("SAVEPOINT edit").unwrap();
        f.db.execute_batch(edit).unwrap();
        assert!(f.batch().choices.is_empty(), "{edit}");
        f.db.execute_batch("ROLLBACK TO edit; RELEASE edit")
            .unwrap();
    }
    let path = f.location("codex");
    fs::rename(&path, f.home.join("original")).unwrap();
    symlink(&f.source, &path).unwrap();
    assert!(f.batch().choices.is_empty());
    assert_eq!(fs::read_link(path).unwrap(), f.source);
}

#[test]
fn restore_requires_the_original_source_link_parent_and_backup_identity() {
    let f = Fixture::new();
    f.legacy("codex");
    apply(&f.db, &f.home, &f.batch()).unwrap();
    assert_eq!(f.batch().choices.len(), 1);
    for field in [
        "$.key.instance",
        "$.parent_id",
        "$.link.id",
        "$.restore.parent_id",
        "$.restore.legacy.parent",
        "$.restore.legacy.path",
    ] {
        f.db.execute_batch("SAVEPOINT edit").unwrap();
        f.db.execute(
            "UPDATE managed_skill_links SET record=json_set(record,?1,'replaced')",
            [field],
        )
        .unwrap();
        assert!(f.batch().choices.is_empty(), "{field}");
        if !field.starts_with("$.restore") {
            assert_eq!(f.state("codex"), "conflict");
        }
        f.db.execute_batch("ROLLBACK TO edit; RELEASE edit")
            .unwrap();
    }
    fs::write(f.source.join("SKILL.md"), "updated").unwrap();
    assert!(f.batch().choices.is_empty());
    assert_eq!(fs::read_link(f.location("codex")).unwrap(), f.source);
}

#[test]
fn committed_cleanup_revalidates_journal_and_original_tree_before_resuming() {
    let f = Fixture::new();
    f.legacy("codex");
    f.db.execute_batch(
        "CREATE TRIGGER interrupt BEFORE UPDATE OF cleanup_evidence ON skill_link_operations
         WHEN NEW.cleanup_evidence IS NOT NULL BEGIN SELECT RAISE(IGNORE); END;",
    )
    .unwrap();
    assert_eq!(apply(&f.db, &f.home, &f.batch()).unwrap().failed, 1);
    f.db.execute_batch("DROP TRIGGER interrupt").unwrap();
    let stage: String = f.db.query_row(
        "SELECT json_extract(record,'$.stage') FROM skill_link_operations WHERE state='committed'",
        [],
        |row| row.get(0),
    ).unwrap();
    let root = f.location("codex");
    let old = root.parent().unwrap().join(stage).join("old");
    let original = manifest(&old).unwrap();
    for (field, value) in [
        ("$.key.instance", "other"),
        ("$.id", "other"),
        ("$.parent", "other"),
        ("$.stage", "outside"),
        ("$.stage", ".srt-link-../unsafe"),
        ("$.stage_id", "other"),
        ("$.old.id", "other"),
        ("$.new.id", "other"),
    ] {
        f.db.execute_batch("SAVEPOINT edit").unwrap();
        f.db.execute(
            "UPDATE skill_link_operations SET record=json_set(record,?1,?2)",
            [field, value],
        )
        .unwrap();
        assert_eq!(
            apply(&f.db, &f.home, &f.batch()).unwrap().failed,
            1,
            "{field}"
        );
        f.db.execute_batch("ROLLBACK TO edit; RELEASE edit")
            .unwrap();
        assert_eq!(manifest(&old).unwrap(), original);
    }
    fs::write(old.join("SKILL.md"), "user edit").unwrap();
    assert_eq!(apply(&f.db, &f.home, &f.batch()).unwrap().failed, 1);
    assert_eq!(
        fs::read_to_string(old.join("SKILL.md")).unwrap(),
        "user edit"
    );
    fs::write(old.join("SKILL.md"), "fixture").unwrap();
    f.db.execute_batch("UPDATE skill_link_operations SET cleanup_evidence='[]'")
        .unwrap();
    assert_eq!(apply(&f.db, &f.home, &f.batch()).unwrap().failed, 1);
    assert_eq!(manifest(&old).unwrap(), original);
    f.db.execute_batch("UPDATE skill_link_operations SET cleanup_evidence=NULL")
        .unwrap();
    assert_eq!(apply(&f.db, &f.home, &f.batch()).unwrap().completed, 1);
    assert!(!old.exists());
    assert_eq!(fs::read_link(root).unwrap(), f.source);
}

#[test]
fn external_relative_links_block_only_the_library_they_reference() {
    let f = Fixture::new();
    let path = f.location("claude");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    symlink(Path::new("../../SkillRepoTracker/skills").join(NAME), &path).unwrap();
    assert!(ensure_unlinked_at(&f.db, &f.home, Some(SKILL)).is_err());
    assert!(f.batch().choices.is_empty());
    fs::remove_file(&path).unwrap();
    symlink(&f.home, &path).unwrap();
    ensure_unlinked_at(&f.db, &f.home, Some(SKILL)).unwrap();
    assert_eq!(fs::read_link(path).unwrap(), f.home);
}
