//! Independent Codex and Claude Code entry points. The legacy sync table is
//! input for explicit conversion only; it never proves ownership of a link.
use crate::{
    api_err, expand_tilde, get_setting, load_skill_record, sha256_hex,
    skill_links_fs::{changed, safe_name, Dir, Identity},
    skill_links_journal::{self, Action, Saved},
    skill_sources, ApiResponse, AppError, AppState,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;
use unicode_normalization::UnicodeNormalization;

pub(crate) const TARGETS: [&str; 2] = ["codex", "claude"];

pub(crate) fn json<T: Serialize>(v: &T) -> Result<String, AppError> {
    serde_json::to_string(v).map_err(|_| changed())
}
pub(crate) fn digest<T: Serialize>(v: &T) -> Result<String, AppError> {
    Ok(sha256_hex(json(v)?.as_bytes()))
}
pub(crate) fn decode<T: serde::de::DeserializeOwned>(v: &str) -> Result<T, AppError> {
    serde_json::from_str(v).map_err(|_| changed())
}

pub(crate) fn assert_request(id: &str) -> Result<(), AppError> {
    if id.trim().is_empty() || id.len() > 256 {
        return Err(changed());
    }
    Ok(())
}

pub(crate) fn mutation_guard(
    state: &AppState,
) -> Result<crate::temp_artifacts::FilesystemMutationGuard, AppError> {
    state
        .filesystem_lock
        .try_acquire()?
        .ok_or_else(|| AppError::new("skill_link_busy", "其他文件操作尚未完成，请稍后重试。"))
}

#[cfg(test)]
std::thread_local! {
    static TEST_HOME: std::cell::RefCell<Option<PathBuf>> = const {std::cell::RefCell::new(None)};
}

/// Isolate synchronous test execution (including a current-thread block_on).
/// No global HOME mutation, and nothing survives a panic or a nested scope.
#[cfg(test)]
pub(crate) fn with_test_home<T>(path: &Path, f: impl FnOnce() -> T) -> T {
    struct Reset(Option<PathBuf>);
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_HOME.replace(self.0.take());
        }
    }
    let _restore = Reset(TEST_HOME.replace(Some(path.to_path_buf())));
    f()
}

pub(crate) fn home_dir() -> Result<PathBuf, AppError> {
    #[cfg(test)]
    if let Some(path) = TEST_HOME.with_borrow(Clone::clone) {
        return Ok(path);
    }
    dirs::home_dir().ok_or_else(changed)
}

pub(crate) fn conversion_root(home: &Path) -> PathBuf {
    home.join("SkillRepoTracker/skill-conversions")
}

fn root_for(home: &Path, target: &str) -> Result<PathBuf, AppError> {
    match target {
        "codex" => Ok(home.join(".codex/skills")),
        "claude" => Ok(home.join(".claude/skills")),
        _ => Err(changed()),
    }
}

pub(crate) fn library_root(db: &Connection) -> Result<PathBuf, AppError> {
    Ok(expand_tilde(
        &get_setting(db, "skill_library_root")?.ok_or_else(changed)?,
    ))
}

fn roots(db: &Connection, home: &Path, lib: &Path) -> Result<Vec<PathBuf>, AppError> {
    let mut roots = vec![
        lib.to_owned(),
        root_for(home, "codex")?,
        root_for(home, "claude")?,
        conversion_root(home),
        crate::sync_backup_root(home),
    ];
    if let Some(backup) = get_setting(db, "backup_root")? {
        roots.push(expand_tilde(&backup));
    }
    let fold = |path: &Path| {
        PathBuf::from(
            path.to_string_lossy()
                .to_lowercase()
                .nfc()
                .collect::<String>(),
        )
    };
    for (i, root) in roots.iter().enumerate() {
        if !root.is_absolute()
            || root
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(changed());
        }
        // Check configured paths conservatively even where a directory does
        // not exist yet. macOS volumes may be case-insensitive.
        let folded = fold(root);
        for other in &roots[..i] {
            let other = fold(other);
            if folded.starts_with(&other) || other.starts_with(&folded) {
                return Err(changed());
            }
        }
    }
    Ok(roots)
}

// A symlinked *other* tool can expose an otherwise safe single-tool write
// at both locations. Check both endpoints before mutation, even if one is
// missing the final skills directory.
pub(crate) fn check_write_roots(db: &Connection, home: &Path) -> Result<(), AppError> {
    let mut identities = std::collections::HashSet::new();
    for root in roots(db, home, &library_root(db)?)? {
        if let Some(dir) = Dir::lookup(&root, false)? {
            if !identities.insert(dir.id) {
                return Err(changed());
            }
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ListRequest {
    skill_ids: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub(crate) skill_id: String,
    pub(crate) target: String,
    pub(crate) linked: bool,
    pub(crate) observed: String,
    pub(crate) op_id: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkState {
    pub(crate) skill_id: String,
    pub(crate) target: String,
    pub(crate) state: String,
    pub(crate) reason: String,
    pub(crate) observed: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub(crate) struct Key {
    pub(crate) skill_id: String,
    pub(crate) instance: String,
    pub(crate) target: String,
    pub(crate) source: PathBuf,
    pub(crate) name: String,
    pub(crate) root: PathBuf,
    pub(crate) source_key: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub(crate) struct Legacy {
    pub(crate) parent: PathBuf,
    pub(crate) path: PathBuf,
    pub(crate) hash: Option<String>,
    pub(crate) synced_at: String,
}

pub(crate) struct Snapshot {
    pub(crate) key: Key,
    pub(crate) source_fingerprint: String,
    pub(crate) revision: i64,
    pub(crate) saved: Option<Saved>,
    pub(crate) entry: Option<Identity>,
    pub(crate) legacy: Option<Legacy>,
    pub(crate) root_id: Option<String>,
    pub(crate) out: LinkState,
}

pub(crate) fn legacy(
    db: &Connection,
    skill: &str,
    target: &str,
) -> Result<Option<Legacy>, AppError> {
    Ok(db
        .query_row(
            "SELECT target_path,skill_path,content_hash,synced_at FROM skill_sync_records
         WHERE skill_id=?1 AND target_id=?2",
            params![skill, target],
            |row| {
                Ok(Legacy {
                    parent: PathBuf::from(row.get::<_, String>(0)?),
                    path: PathBuf::from(row.get::<_, String>(1)?),
                    hash: row.get(2)?,
                    synced_at: row.get(3)?,
                })
            },
        )
        .optional()?)
}

pub(crate) fn snapshot(
    db: &Connection,
    home: &Path,
    skill: &str,
    target: &str,
) -> Result<Snapshot, AppError> {
    let root = root_for(home, target)?;
    let library = library_root(db)?;
    roots(db, home, &library)?;
    let row = load_skill_record(db, skill)?.ok_or_else(changed)?;
    safe_name(&row.name)?;
    let (instance, source_rev): (String, i64) = db.query_row(
        "SELECT instance_id,source_rev FROM skills WHERE id=?1",
        [skill],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if instance.is_empty() {
        return Err(changed());
    }
    let key = Key {
        skill_id: skill.to_owned(),
        instance,
        target: target.into(),
        root,
        source: library.join(&row.name),
        name: row.name.clone(),
        source_key: digest(&(&row.repo_id, &row.path, &row.source_type))?,
    };
    let target_dir = Dir::lookup(&key.root, false)?;
    let entry = if let Some(parent) = &target_dir {
        parent.entry(&key.name)?
    } else {
        None
    };
    let root_id = target_dir.map(|dir| dir.id);
    let legacy = legacy(db, skill, target)?;
    let (revision, saved) = skill_links_journal::read_saved(db, skill, target)?;
    let pending = skill_links_journal::pending(db, skill, target)?;
    let library_dir = Dir::lookup(&library, false)?;
    let source_entry = if let Some(parent) = &library_dir {
        parent.entry(&key.name)?
    } else {
        None
    };
    let bound = if row.installed && source_entry.as_ref().is_some_and(|e| e.directory) {
        skill_sources::library_path(db, &row).is_ok_and(|path| path == key.source)
    } else {
        false
    };
    let registered = saved.as_ref().filter(|s| s.link.is_some());
    let (state, reason) = if pending.is_some() {
        ("recovery", "上一次操作未完成，请打开集中整理并核对。")
    } else if legacy.is_some() {
        ("legacy", "旧版发布副本，请在集中整理中核对。")
    } else if let Some(s) = registered {
        if s.key != key || s.parent_id.as_ref() != root_id.as_ref() {
            ("conflict", "上级目录或技能来源已变化，未处理。")
        } else if entry.is_none() {
            ("missing", "受管链接已被移除，可清除对应登记。")
        } else if entry != s.link || !entry.as_ref().is_some_and(|e| e.points_to(&key.source)) {
            ("conflict", "原链接已被替换，保留当前对象。")
        } else if !bound {
            ("broken", "主库文件已失效，可移除该受管链接。")
        } else {
            ("linked", "")
        }
    } else if let Some(entry) = &entry {
        if entry.target.is_some() {
            ("external", "已有外部链接，未接管。")
        } else {
            ("conflict", "存在同名对象，未覆盖。")
        }
    } else if row.installed && !bound {
        ("conflict", "主库目录缺失、归属不明或已变化，请先修复。")
    } else {
        ("off", "")
    };
    let source_fingerprint =
        digest(&(&key, source_rev, &source_entry, bound, &row.installed_hash))?;
    let observed = digest(&(&source_fingerprint, revision, &root_id, &entry, &legacy))?;
    Ok(Snapshot {
        key,
        source_fingerprint,
        revision,
        saved,
        entry,
        legacy,
        root_id,
        out: LinkState {
            skill_id: skill.to_owned(),
            target: target.into(),
            state: state.to_owned(),
            reason: reason.to_owned(),
            observed,
        },
    })
}

pub(crate) fn change(
    db: &Connection,
    home: &Path,
    request: &Request,
) -> Result<LinkState, AppError> {
    assert_request(&request.op_id)?;
    let op = format!("single:{}", request.op_id);
    let hash = digest(&request)?;
    if skill_links_journal::replayed(db, &op, &hash)? {
        return Ok(snapshot(db, home, &request.skill_id, &request.target)?.out);
    }
    let before = snapshot(db, home, &request.skill_id, &request.target)?;
    if before.out.observed != request.observed {
        return Err(changed());
    }
    let action = match (before.out.state.as_str(), request.linked) {
        ("off", true) => {
            let skill = load_skill_record(db, &request.skill_id)?.ok_or_else(changed)?;
            if !skill.installed || skill_sources::library_path(db, &skill)? != before.key.source {
                return Err(AppError::new("skill_not_installed", "请先将技能存入主库。"));
            }
            Action::Link
        }
        ("linked" | "missing" | "broken", false) => Action::Unlink,
        _ => return Err(changed()),
    };
    skill_links_journal::run(db, home, &before, action, &op, &hash)?;
    let after = snapshot(db, home, &request.skill_id, &request.target)?;
    // A removed broken link leaves an unavailable source, so its next state
    // can legitimately be "conflict" until the library is repaired.
    if (request.linked && after.out.state != "linked")
        || (!request.linked
            && (after.entry.is_some() || after.saved.as_ref().is_some_and(|s| s.link.is_some())))
    {
        return Err(changed());
    }
    Ok(after.out)
}

pub(crate) fn ensure_unlinked(db: &Connection, skill_id: Option<&str>) -> Result<(), AppError> {
    ensure_unlinked_at(db, &home_dir()?, skill_id)
}

pub(crate) fn ensure_unlinked_at(
    db: &Connection,
    home: &Path,
    skill_id: Option<&str>,
) -> Result<(), AppError> {
    let blocked = || {
        AppError::new(
            "skill_link_in_use",
            "请先解除工具链接，或在集中整理中处理旧副本与未完成项。",
        )
    };
    let any:bool=db.query_row(
        "SELECT EXISTS(SELECT 1 FROM skill_sync_records WHERE target_id IN ('codex','claude') AND (?1 IS NULL OR skill_id=?1)
        UNION ALL SELECT 1 FROM skill_link_operations WHERE state NOT IN ('complete','rolled-back') AND (?1 IS NULL OR skill_id=?1)
        UNION ALL SELECT 1 FROM managed_skill_links WHERE json_type(record,'$.link')='object' AND (?1 IS NULL OR skill_id=?1))",
        [skill_id],|row|row.get(0))?;
    if any {
        return Err(blocked());
    }
    let mut statement=db.prepare("SELECT name FROM skills WHERE installed=1 AND deleted_at IS NULL AND (?1 IS NULL OR id=?1)")?;
    let names = statement
        .query_map([skill_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    if names.is_empty() {
        return Ok(());
    }
    let library = library_root(db)?;
    for target in TARGETS {
        let Some(root) = Dir::lookup(&root_for(home, target)?, false)? else {
            continue;
        };
        for name in &names {
            safe_name(name)?;
            if let Some(link) = root.entry(name)?.and_then(|e| e.target) {
                let source = library.join(name);
                if link == source
                    || root.path.join(&link).canonicalize().ok() == source.canonicalize().ok()
                {
                    return Err(blocked());
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn list_skill_links(
    request: ListRequest,
    state: State<'_, AppState>,
) -> crate::CommandResult<Vec<LinkState>> {
    let result = (|| {
        let home = home_dir()?;
        let db = state.db.lock().expect("db mutex poisoned");
        let mut list = Vec::new();
        for id in &request.skill_ids {
            for target in TARGETS {
                list.push(match snapshot(&db, &home, id, target) {
                    Ok(s) => s.out,
                    Err(e) => LinkState {
                        skill_id: id.clone(),
                        target: target.into(),
                        state: "conflict".into(),
                        observed: String::new(),
                        reason: e.message,
                    },
                })
            }
        }
        Ok::<_, AppError>(list)
    })();
    Ok(result.map_or_else(api_err, ApiResponse::ok))
}

#[tauri::command]
pub(crate) async fn set_skill_link(
    request: Request,
    state: State<'_, AppState>,
) -> crate::CommandResult<LinkState> {
    let result = (|| {
        let _guard = mutation_guard(&state)?;
        let db = state.db.lock().expect("db mutex poisoned");
        change(&db, &home_dir()?, &request)
    })();
    Ok(result.map_or_else(api_err, ApiResponse::ok))
}
