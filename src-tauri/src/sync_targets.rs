use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

use crate::{
    backup_fs::{identity_from_path, DirectoryIdentity},
    skill_hash::hash_directory,
    skill_links_fs::{clear_tree, copy_tree, manifest, Dir},
    temp_artifacts::validate_skill_directory_name,
    AppError, SkillSyncRecord,
};

const ANTIGRAVITY: &str = "antigravity";
const SHARED_SKILLS: &str = ".gemini/config/skills";

// One stable ID per directory. Antigravity App and IDE discover the same copy.
const TARGETS: &[(&str, &str, &str)] = &[
    ("claude", "Claude Code", ".claude/skills"),
    ("codex", "Codex", ".codex/skills"),
    (ANTIGRAVITY, "Antigravity App / IDE", SHARED_SKILLS),
    ("opencode", "OpenCode", ".config/opencode/skills"),
    ("openclaw", "OpenClaw", ".openclaw/skills"),
    ("hermes", "Hermes", ".hermes/skills"),
];

// Frozen detection inputs for the pre-1.1.1 migration only. Never publish here.
pub(super) const LEGACY_AUTO_TARGETS: &[(&str, &str)] = &[
    ("claude", ".claude/skills"),
    ("codex", ".codex/skills"),
    ("gemini", ".gemini/skills"),
    ("opencode", ".config/opencode/skills"),
    ("openclaw", ".openclaw/skills"),
    ("hermes", ".hermes/skills"),
];

pub(super) struct SyncTargetSpec {
    pub(super) id: &'static str,
    pub(super) label: &'static str,
    pub(super) path: PathBuf,
}

pub(super) fn sync_target_specs(home: &Path) -> impl Iterator<Item = SyncTargetSpec> + '_ {
    TARGETS
        .iter()
        .map(move |&(id, label, directory)| SyncTargetSpec {
            id,
            label,
            path: home.join(directory),
        })
}

pub(super) fn sync_target_spec(home: &Path, id: &str) -> Option<SyncTargetSpec> {
    sync_target_specs(home).find(|target| target.id == id)
}

pub(super) fn is_active_target(id: &str) -> bool {
    !matches!(id, "codex" | "claude") && TARGETS.iter().any(|target| target.0 == id)
}

// Old preferences can contain retired targets. A new write or a task retry
// must never silently turn an invalid selection into an instruction to unsync.
pub(super) fn validate_sync_targets(targets: &[String]) -> Result<(), AppError> {
    if targets.iter().any(|id| !is_active_target(id)) {
        return Err(AppError::new(
            "invalid_sync_target",
            "同步目标已失效，请重新选择。",
        ));
    }
    Ok(())
}

pub(super) fn default_sync_target_ids() -> Vec<String> {
    Vec::new()
}

fn normalize_sync_targets(targets: &[String]) -> Vec<String> {
    TARGETS
        .iter()
        .filter(|(id, _, _)| is_active_target(id) && targets.iter().any(|target| target == *id))
        .map(|(id, _, _)| (*id).to_string())
        .collect()
}

pub(super) fn parse_sync_targets(raw: Option<&str>) -> Vec<String> {
    raw.and_then(|value| serde_json::from_str::<Vec<String>>(value).ok())
        .map(|items| normalize_sync_targets(&items))
        .unwrap_or_default()
}

pub(super) fn serialize_sync_targets(targets: &[String]) -> String {
    serde_json::to_string(&normalize_sync_targets(targets)).unwrap_or_else(|_| "[]".to_string())
}

pub(super) fn resolve_skill_sync_targets(
    mode: &str,
    custom_targets: &[String],
    default_targets: &[String],
) -> Vec<String> {
    normalize_sync_targets(if mode == "custom" {
        custom_targets
    } else {
        default_targets
    })
}

// A copy target must not redirect a publication or cleanup into another
// harness. Inspect each component below home, even before creating a root.
pub(super) fn check_target_root(id: &str, root: &Path) -> Result<(), AppError> {
    if !is_active_target(id) {
        return Err(target_conflict());
    }
    let (_, _, relative) = TARGETS
        .iter()
        .find(|(key, _, _)| *key == id)
        .ok_or_else(target_conflict)?;
    if !root.is_absolute() || !root.ends_with(relative) {
        return Err(target_conflict());
    }
    let depth = Path::new(relative).components().count();
    let components: Vec<_> = root.ancestors().take(depth).collect();
    for directory in components.into_iter().rev() {
        match identity_from_path(directory) {
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => break,
            Err(_) => return Err(target_conflict()),
        }
    }
    Ok(())
}

pub(super) fn checked_sync_destination(
    id: &str,
    root: &Path,
    skill_name: &str,
    records: &[SkillSyncRecord],
) -> Result<PathBuf, AppError> {
    validate_skill_directory_name(skill_name).map_err(|details| {
        AppError::with_details(
            "skill_name_unsafe",
            "Skill 名称不能作为安全目录名。",
            details,
        )
    })?;
    let destination = root.join(skill_name);
    check_target_root(id, root)?;
    let record = records.iter().find(|record| record.target_id == id);
    if record.is_some_and(|r| {
        Path::new(&r.target_path) != root || Path::new(&r.skill_path) != destination
    }) {
        return Err(target_conflict());
    }
    match identity_from_path(&destination) {
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Ok(identity) => {
            let expected = record
                .and_then(|r| r.content_hash.as_deref())
                .ok_or_else(target_conflict)?;
            if hash_directory(&destination)? != expected
                || identity_from_path(&destination)? != identity
            {
                return Err(target_conflict());
            }
        }
        Err(_) => return Err(target_conflict()),
    }
    Ok(destination)
}

fn target_conflict() -> AppError {
    AppError::new(
        "sync_target_conflict",
        "同步目录不可访问、含符号链接，或同名副本与登记不符，已保留原文件。",
    )
}

pub(super) fn copy_identity(path: &Path) -> Result<Option<DirectoryIdentity>, AppError> {
    match identity_from_path(path) {
        Ok(id) => Ok(Some(id)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn clear_backup_source(
    root: &Path,
    name: &str,
    saved: Option<DirectoryIdentity>,
    backup: &Path,
) -> Result<(), AppError> {
    let original = saved.ok_or_else(target_conflict)?;
    let parent = Dir::open_root(root)?;
    let entry = parent.entry(name)?.ok_or_else(target_conflict)?;
    if identity_from_path(&root.join(name))? != original {
        return Err(target_conflict());
    }
    let expected = manifest(&backup.join("payload"))?;
    clear_tree(&parent, name, &entry, &expected, |matches, _| {
        matches.then_some(()).ok_or_else(target_conflict)
    })
}

const BACKUP_TIME: &str = "%Y%m%d%H%M%S%.9f";

/// The payload and the tracker's note must never share a namespace. Older
/// backups have a flat layout, so they are preserved outside this rotation.
pub(super) struct CopyBackup<'a> {
    pub(super) root: Dir,
    id: &'a str,
    name: &'a str,
    source: &'a Path,
}

impl<'a> CopyBackup<'a> {
    pub(super) fn new(
        home: &Path,
        root: &Path,
        id: &'a str,
        name: &'a str,
        source: &'a Path,
    ) -> Result<Self, AppError> {
        let spec = sync_target_spec(home, id).ok_or_else(target_conflict)?;
        check_target_root(id, &spec.path)?;
        if validate_skill_directory_name(name).is_err() || source != spec.path.join(name) {
            return Err(target_conflict());
        }
        Ok(Self {
            root: Dir::prepare(root)?,
            id,
            name,
            source,
        })
    }

    fn note(&self, path: &Path, hash: &str) -> Result<String, AppError> {
        let key = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(target_conflict)?;
        let created = chrono::NaiveDateTime::parse_from_str(key, BACKUP_TIME)
            .map_err(|_| target_conflict())?;
        Ok(serde_json::json!({
            "targetId": self.id,
            "skillName": self.name,
            "sourcePath": self.source,
            "backupPath": path,
            "createdAt": created.and_utc().to_rfc3339(),
            "payload": "payload",
            "digest": hash,
        })
        .to_string())
    }

    pub(super) fn save(&self) -> Result<PathBuf, AppError> {
        let expected = manifest(self.source)?;
        let backup = self
            .root
            .make(&chrono::Utc::now().format(BACKUP_TIME).to_string())?;
        copy_tree(self.source, &backup, "payload", &expected)?;
        let note = self.note(&backup.path, &expected)?;
        backup.write_note(note.as_bytes())?;
        backup.verify_note(&note)?;
        Ok(backup.path)
    }

    pub(super) fn owns(&self, path: &Path) -> bool {
        self.verify(path).is_ok()
    }

    fn verify(&self, path: &Path) -> Result<(), AppError> {
        if path.parent() != Some(&self.root.path) {
            return Err(target_conflict());
        }
        let backup = Dir::open_root(path)?;
        for row in std::fs::read_dir(path)? {
            let name = row?.file_name();
            if name != "payload" && name != "manifest.json" {
                return Err(target_conflict());
            }
        }
        let hash = manifest(&path.join("payload"))?;
        backup.verify_note(&self.note(path, &hash)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn copy_targets_reject_redirected_parents_and_reserved_endpoints() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let codex = home.join(".codex/skills");
        fs::create_dir_all(&codex).unwrap();
        for spec in sync_target_specs(&home) {
            if is_active_target(spec.id) {
                let parent = spec.path.parent().unwrap();
                fs::create_dir_all(parent.parent().unwrap()).unwrap();
                symlink(codex.parent().unwrap(), parent).unwrap();
            }
            assert!(check_target_root(spec.id, &spec.path).is_err());
            assert!(checked_sync_destination(spec.id, &spec.path, "demo", &[]).is_err());
        }
        assert!(!codex.join("demo").exists());
    }

    #[test]
    fn existing_copy_requires_a_matching_record_and_unchanged_content() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap().join(".openclaw/skills");
        let path = root.join("demo");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("SKILL.md"), "original").unwrap();
        let check = |records: &[SkillSyncRecord]| {
            checked_sync_destination("openclaw", &root, "demo", records)
        };
        assert!(check(&[]).is_err());
        let records = [SkillSyncRecord {
            target_id: "openclaw".into(),
            target_path: crate::path_string(&root),
            skill_path: crate::path_string(&path),
            content_hash: Some(hash_directory(&path).unwrap()),
        }];
        assert_eq!(check(&records).unwrap(), path);
        fs::write(path.join("SKILL.md"), "user edit").unwrap();
        assert!(check(&records).is_err());
        fs::rename(&path, root.join("manual")).unwrap();
        symlink(root.join("manual"), &path).unwrap();
        assert!(check(&records).is_err());
        assert_eq!(
            fs::read_to_string(path.join("SKILL.md")).unwrap(),
            "user edit"
        );
    }

    #[test]
    fn copy_backup_preserves_skill_manifest_and_blocks_a_replaced_original() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let root = home.join(".hermes/skills");
        let source = root.join("demo");
        fs::create_dir_all(source.join("empty")).unwrap();
        fs::write(source.join("SKILL.md"), "skill").unwrap();
        fs::write(source.join("manifest.json"), "user note").unwrap();
        let original = copy_identity(&source).unwrap();
        crate::skill_links::with_test_home(&home, || {
            let save = || {
                crate::backup_sync_target("hermes", "demo", &source, 1)
                    .unwrap()
                    .unwrap()
            };
            let first = save();
            let old = first.parent().unwrap().join("legacy");
            fs::create_dir(&old).unwrap();
            fs::write(old.join("SKILL.md"), "old flat backup").unwrap();
            let backup = save();
            assert!(!first.exists());
            assert!(old.join("SKILL.md").is_file());
            assert!(backup.join("payload/empty").is_dir());
            assert_eq!(
                fs::read_to_string(backup.join("payload/manifest.json")).unwrap(),
                "user note"
            );
            fs::rename(&source, root.join("moved")).unwrap();
            let parent = Dir::open_root(&root).unwrap();
            let copy = backup.join("payload");
            copy_tree(&copy, &parent, "demo", &manifest(&copy).unwrap()).unwrap();
            assert!(clear_backup_source(&root, "demo", original, &backup).is_err());
            assert!(source.join("SKILL.md").is_file());
            clear_backup_source(&root, "demo", copy_identity(&source).unwrap(), &backup).unwrap();
            assert!(!source.exists());
            assert!(root.join("moved/SKILL.md").is_file());
        });
    }
}
