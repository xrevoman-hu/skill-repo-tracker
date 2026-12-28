use super::*;
use crate::skill_export_tree::read_directory;
use std::os::unix::fs::{symlink, PermissionsExt};

const OP: &str = "00000000000000000000000000001234";

fn fixture() -> (tempfile::TempDir, Connection, SkillTree) {
    let dir = tempfile::tempdir().unwrap();
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(crate::skill_schema::PROJECTS).unwrap();
    db.execute(
        "INSERT INTO skill_export_receipts(op_id,folder_id,revision,state,created_at)
       VALUES(?1,'demo',1,'active','now')",
        [OP],
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("source/empty")).unwrap();
    fs::write(dir.path().join("source/SKILL.md"), "sample").unwrap();
    fs::write(dir.path().join("source/run"), "example").unwrap();
    fs::set_permissions(
        dir.path().join("source/run"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    let tree = read_directory(&dir.path().join("source")).unwrap();
    (dir, db, tree)
}

#[test]
fn zip_has_one_top_level_and_only_the_chosen_regular_files_with_executable_bits() {
    let (dir, db, tree) = fixture();
    let target = Destination::capture(dir.path().join("项目")).unwrap();
    assert_eq!(target.name, "项目.zip");
    let package = Package::build([("alpha", &tree), ("beta", &tree)].into_iter()).unwrap();
    let mut stage = target.create(&db, OP).unwrap();
    stage.write(&package, || Ok(())).unwrap();
    stage.record(&db, OP).unwrap();
    assert!(stage.publish().unwrap());
    let mut saved = ZipArchive::new(File::open(target.path()).unwrap()).unwrap();
    assert_eq!(saved.len(), 9);
    let mut code = String::new();
    saved
        .by_name("skills/beta/SKILL.md")
        .unwrap()
        .read_to_string(&mut code)
        .unwrap();
    assert_eq!(code, "sample");
    assert_eq!(
        saved
            .by_name("skills/alpha/run")
            .unwrap()
            .unix_mode()
            .unwrap()
            & 0o777,
        0o755
    );
    assert!(saved.by_name("skills/alpha/empty/").unwrap().is_dir());
    assert!(target.check_available().is_err());
    assert!(!dir.path().join(temporary_name(OP).unwrap()).exists());
    // The publish succeeded but its receipt was lost.
    crate::skill_export::recover_interrupted(&db).unwrap();
    assert_eq!(
        target.reconcile(&db).unwrap_err().code,
        "skill_export_recovered"
    );
    assert!(target.path().exists());
}

#[test]
fn explicit_destination_is_protected_from_replacement_alias_and_name_collisions() {
    let (dir, db, tree) = fixture();
    assert!(Package::build([("Demo", &tree), ("demo", &tree)].into_iter()).is_err());
    assert!(Package::build([("á", &tree), ("a\u{301}", &tree)].into_iter()).is_err());
    assert!(Package::build([("../escape", &tree)].into_iter()).is_err());
    assert!(Package::build(std::iter::empty()).is_err());
    assert!(Destination::capture(PathBuf::from("relative.zip")).is_err());
    assert!(Destination::capture(dir.path().join("a.pdf")).is_err());
    assert!(Destination::capture(dir.path().join(".hidden.zip")).is_err());
    symlink(dir.path().join("source"), dir.path().join("alias")).unwrap();
    let alias = Destination::capture(dir.path().join("alias/file.zip")).unwrap();
    assert!(alias.protect(&[dir.path().join("source")]).is_err());
    assert!(alias.protect(&[dir.path().join("alias")]).is_err());

    let target = Destination::capture(dir.path().join("result.zip")).unwrap();
    let package = Package::build([("a", &tree)].into_iter()).unwrap();
    let mut stage = target.create(&db, OP).unwrap();
    stage.write(&package, || Ok(())).unwrap();
    fs::write(target.path(), "preexisting").unwrap();
    assert!(stage.publish().is_err());
    assert_eq!(fs::read(target.path()).unwrap(), b"preexisting");
    assert!(!dir.path().join(temporary_name(OP).unwrap()).exists());
}

#[test]
fn interrupted_output_or_cancellation_recovers_only_the_registered_private_entry() {
    let (dir, db, tree) = fixture();
    let target = Destination::capture(dir.path().join("out.zip")).unwrap();
    let package = Package::build([("a", &tree)].into_iter()).unwrap();
    assert!(target.create(&db, "../outside").is_err());
    let temp = dir.path().join(temporary_name(OP).unwrap());
    {
        let mut stage = target.create(&db, OP).unwrap();
        assert!(stage.write(&package, || Err(mismatch())).is_err());
    }
    assert!(!temp.exists());
    let mut stage = target.create(&db, OP).unwrap();
    stage.write(&package, || Ok(())).unwrap();
    stage.record(&db, OP).unwrap();
    // Simulate process exit after the stage was closed and before rename.
    stage.published = true;
    drop(stage);
    crate::skill_export::recover_interrupted(&db).unwrap();
    let other = Destination::capture(dir.path().join("different.zip")).unwrap();
    other.reconcile(&db).unwrap();
    assert!(temp.is_file());
    target.reconcile(&db).unwrap();
    assert!(!temp.exists());
    assert!(!target.path().exists());
}

#[test]
fn external_replacements_are_never_deleted_and_parent_drift_blocks_publish() {
    let (dir, db, tree) = fixture();
    let parent = dir.path().join("export");
    fs::create_dir(&parent).unwrap();
    let target = Destination::capture(parent.join("out.zip")).unwrap();
    let package = Package::build([("a", &tree)].into_iter()).unwrap();
    let mut stage = target.create(&db, OP).unwrap();
    stage.write(&package, || Ok(())).unwrap();
    stage.record(&db, OP).unwrap();
    let temp = parent.join(&stage.temp);
    fs::rename(&temp, parent.join("moved")).unwrap();
    fs::write(&temp, "other").unwrap();
    assert!(stage.publish().is_err());
    assert_eq!(fs::read(&temp).unwrap(), b"other");
    crate::skill_export::recover_interrupted(&db).unwrap();
    assert!(target.reconcile(&db).is_err());
    assert_eq!(fs::read(&temp).unwrap(), b"other");
    fs::rename(&parent, dir.path().join("old")).unwrap();
    fs::create_dir(&parent).unwrap();
    assert!(target.check_available().is_err());
    assert_eq!(
        fs::read(dir.path().join("old").join(temporary_name(OP).unwrap())).unwrap(),
        b"other"
    );
}
