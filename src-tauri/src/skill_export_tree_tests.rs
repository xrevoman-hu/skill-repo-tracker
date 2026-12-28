use super::*;
use std::os::unix::fs::symlink;
use zip::{write::SimpleFileOptions, ZipWriter};

fn archive(entries: &[(&str, &[u8], u32)]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes, mode) in entries {
        let options = SimpleFileOptions::default().unix_permissions(*mode);
        if name.ends_with('/') {
            writer.add_directory(*name, options).unwrap();
        } else if *mode == 0o120777 {
            writer.add_symlink(name, "outside", options).unwrap();
        } else {
            writer.start_file(name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
    }
    writer.finish().unwrap().into_inner()
}

#[test]
fn exact_subtree_canonical_hash_execution_and_empty_directories_round_trip() {
    let bytes = archive(&[
        ("repo/", b"", 0o755),
        ("repo/a/", b"", 0o755),
        ("repo/a/SKILL.md", b"# example", 0o644),
        ("repo/a/scripts/run", b"echo hello", 0o755),
        ("repo/a/empty/", b"", 0o755),
        ("repo/a/scripts.txt", b"note", 0o644),
        ("repo/a2/SKILL.md", b"excluded", 0o644),
    ]);
    let tree = read_archive(&bytes, "a").unwrap();
    assert_eq!(tree.skill_md(), b"# example");
    assert_eq!(tree.len(), 5);
    assert_eq!(tree.byte_len(), 23);
    assert_eq!(tree.entries["scripts/run"].mode(), 0o755);
    assert_eq!(tree.entries["empty"].mode(), 0o755);
    assert_eq!(
        tree.canonical_hash(),
        crate::skill_hashes_from_zip(&bytes, "a").unwrap().canonical
    );
    assert!(read_archive(&bytes, ".").is_err());
    assert!(read_archive(&bytes, "../a").is_err());
    let dir = tempfile::tempdir().unwrap();
    tree.write_to(dir.path()).unwrap();
    assert_eq!(read_directory(dir.path()).unwrap().digest(), tree.digest());
    assert_eq!(
        crate::hash_directory(dir.path()).unwrap(),
        tree.canonical_hash()
    );
    assert!(tree.write_to(dir.path()).is_err());
    fs::set_permissions(
        dir.path().join("scripts/run"),
        fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    assert_ne!(read_directory(dir.path()).unwrap().digest(), tree.digest());
}

#[test]
fn invalid_archives_file_types_and_colliding_subtrees_are_refused() {
    for bad in [
        "r/sub/SKILL.md",
        "r/skill.MD",
        "r/.git/config",
        "r/.env",
        "r/id_rsa",
        "r/cert.pem",
        "r/a/../b",
        "r/a//b",
        "r/escape\\name",
        "other/resource",
        "r/:name",
    ] {
        let bytes = archive(&[("r/SKILL.md", b"ok", 0o644), (bad, b"bad", 0o644)]);
        assert!(read_archive(&bytes, ".").is_err(), "{bad}");
    }
    let cases: [Vec<(&str, &[u8], u32)>; 5] = [
        vec![("r/NOTSKILL.md", &b"fake"[..], 0o644)],
        vec![("r/SKILL.md", &b"ok"[..], 0o644), ("r/link", b"", 0o120777)],
        vec![
            ("r/SKILL.md", b"ok", 0o644),
            ("r/f/a", b"", 0o644),
            ("r/f", b"", 0o644),
        ],
        vec![
            ("r/SKILL.md", b"ok", 0o644),
            ("r/A", b"", 0o644),
            ("r/a", b"", 0o644),
        ],
        vec![
            ("r/SKILL.md", b"ok", 0o644),
            ("r/é/x", b"", 0o644),
            ("r/e\u{301}/y", b"", 0o644),
        ],
    ];
    for values in cases {
        assert!(read_archive(&archive(&values), ".").is_err());
    }
    let mut valid = archive(&[("r/SKILL.md", b"ok", 0o644)]);
    assert_eq!(read_archive(&valid, ".").unwrap().skill_md(), b"ok");
    valid.pop();
    assert!(archive_count(&valid).is_err());
    assert!(archive_count(b"bad").is_err());
    assert!(check_total(MAX_BYTES + 1, 0).is_err());
    assert!(check_total(0, MAX_ENTRIES + 1).is_err());
    assert!(Builder::default()
        .file("x", &b""[..], MAX_FILE + 1, None)
        .is_err());
    assert!(Builder::default().file("x", &b"a"[..], 0, None).is_err());
}

#[test]
fn filesystem_reader_does_not_follow_links_or_ignore_nested_skills() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert!(read_directory(root).is_err());
    fs::write(root.join("SKILL.md"), "ok").unwrap();
    fs::create_dir(root.join("nested")).unwrap();
    fs::write(root.join("nested/SKILL.md"), "nested").unwrap();
    assert!(read_directory(root).is_err());
    fs::remove_file(root.join("nested/SKILL.md")).unwrap();
    symlink("SKILL.md", root.join("alias")).unwrap();
    assert!(read_directory(root).is_err());
    fs::remove_file(root.join("alias")).unwrap();
    fs::hard_link(root.join("SKILL.md"), root.join("hard")).unwrap();
    assert!(read_directory(root).is_err());
    assert!(validate_name("a/b").is_err());
    assert!(validate_name("..").is_err());
    assert!(validate_name("示例-1").is_ok());
}

#[test]
fn local_and_remote_trees_reject_private_files_but_keep_the_example_environment() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("SKILL.md"), "ok").unwrap();
    fs::write(root.join(".env.example"), "example").unwrap();
    let local = read_directory(root).unwrap();
    let remote = archive(&[
        ("r/SKILL.md", b"ok", 0o644),
        ("r/.env.example", b"example", 0o644),
    ]);
    assert_eq!(local.digest(), read_archive(&remote, ".").unwrap().digest());
    for name in [".Env.local", ".srt-journal", "bad\nname", "key.pfx"] {
        let path = root.join(name);
        fs::write(&path, "private").unwrap();
        assert!(validate_name(name).is_err());
        assert!(read_directory(root).is_err());
        let zip = archive(&[
            ("r/SKILL.md", b"ok", 0o644),
            (&format!("r/{name}"), b"x", 0o644),
        ]);
        assert!(read_archive(&zip, ".").is_err());
        fs::remove_file(path).unwrap();
    }
    assert!(validate_name(&"技".repeat(86)).is_err());
}

#[test]
fn source_zip_must_have_one_consistent_bounded_central_directory() {
    let bytes = archive(&[("r/SKILL.md", b"ok", 0o644)]);
    let end = bytes.len() - 22;
    let directory = u32::from_le_bytes(bytes[end + 16..end + 20].try_into().unwrap()) as usize;
    assert_eq!(archive_count(&bytes).unwrap(), 1);
    // Multi-disk, contradictory counts, shifted directory and invalid row lengths.
    for (offset, value) in [
        (end + 4, 1u16),
        (end + 6, 1),
        (end + 8, 2),
        (end + 10, 0),
        (end + 10, u16::MAX),
        (end + 16, 0),
        (directory, 0),
        (directory + 28, u16::MAX),
        (directory + 32, 1),
    ] {
        let mut damaged = bytes.clone();
        damaged[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
        assert!(archive_count(&damaged).is_err(), "offset {offset}");
    }
    let mut missing_row = bytes;
    missing_row[end + 8..end + 12].copy_from_slice(&[2, 0, 2, 0]);
    assert!(archive_count(&missing_row).is_err());
}

#[test]
fn files_cannot_shadow_a_chosen_subtree_or_its_implicit_directories() {
    let bytes = archive(&[
        ("repo/other", b"unrelated", 0o644),
        ("repo/a", b"shadow", 0o644),
        ("repo/a/b/SKILL.md", b"ok", 0o644),
    ]);
    assert_eq!(
        read_archive(&bytes, "a/b").unwrap_err().code,
        "skill_export_unsafe"
    );
    let mut builder = Builder::default();
    builder.file("a/b", &b"x"[..], 1, None).unwrap();
    builder.directory("a").unwrap();
    assert!(builder.directory("a").is_err());
    assert!(builder.file("a/b/c", &b"x"[..], 1, None).is_err());
    assert!(builder.directory("../escape").is_err());
}

#[test]
fn reopened_source_entries_must_still_be_single_regular_children() {
    let root = tempfile::tempdir().unwrap();
    let dir = backup_fs::open_directory_path(root.path()).unwrap();
    fs::create_dir(root.path().join("folder")).unwrap();
    fs::write(root.path().join("folder/actual"), "unselected").unwrap();
    symlink("folder/actual", root.path().join("redirect")).unwrap();
    for leaf in [".", "..", "folder/actual", "folder", "redirect", "removed"] {
        assert!(open_regular(&dir, leaf).is_err(), "{leaf}");
    }
}
