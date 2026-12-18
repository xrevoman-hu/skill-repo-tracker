use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

use crate::{
    backup_fs::identity_from_path, temp_artifacts::validate_skill_directory_name, AppError,
    SkillSyncRecord,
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
    TARGETS.iter().any(|target| target.0 == id)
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
    vec!["claude".into(), "codex".into()]
}

fn normalize_sync_targets(targets: &[String]) -> Vec<String> {
    TARGETS
        .iter()
        .filter(|(id, _, _)| targets.iter().any(|target| target == *id))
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

// Do not let a symlink at config or skills redirect the new directory into
// legacy Gemini or another tool. Only inspect components below the home root.
pub(super) fn check_target_root(id: &str, root: &Path) -> Result<(), AppError> {
    if id == ANTIGRAVITY {
        let depth = Path::new(SHARED_SKILLS).components().count();
        let components: Vec<_> = root.ancestors().take(depth).collect();
        for directory in components.into_iter().rev() {
            match identity_from_path(directory) {
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => break,
                Err(_) => return Err(target_conflict()),
            }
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
    if id == ANTIGRAVITY {
        check_target_root(id, root)?;
        match identity_from_path(&destination) {
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Ok(_)
                if records.iter().any(|record| {
                    record.target_id == id
                        && Path::new(&record.target_path) == root
                        && Path::new(&record.skill_path) == destination
                }) => {}
            _ => return Err(target_conflict()),
        }
    }
    Ok(destination)
}

fn target_conflict() -> AppError {
    AppError::new(
        "sync_target_conflict",
        "Antigravity 同步目录不可访问、含符号链接或存在未登记的同名副本，已保留原文件。",
    )
}
