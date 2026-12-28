//! One explicit conversion of legacy published copies to individually
//! managed links. An eligible match is never treated as implicit consent.
use crate::{
    api_err, hash_directory, load_skill_record, path_string,
    skill_links::{
        assert_request, conversion_root, decode, digest, home_dir, json, snapshot, Snapshot,
        TARGETS,
    },
    skill_links_fs::{changed, copy_tree, manifest, Dir},
    skill_links_journal::{self, Action, Backup},
    skill_sources, unique_operation_id, ApiResponse, AppError, AppState,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::State;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub(crate) preview_id: String,
    pub(crate) items: Vec<Candidate>,
    backup_root: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    pub(crate) skill_id: String,
    name: String,
    pub(crate) target: String,
    pub(crate) eligible: bool,
    reason: String,
    pub(crate) action: &'static str,
    // Internal evidence must never be accepted from, or exposed to, the view.
    #[serde(skip)]
    token: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Choice {
    pub(crate) skill_id: String,
    pub(crate) target: String,
    pub(crate) linked: bool,
    pub(crate) confirmed: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ApplyRequest {
    pub(crate) preview_id: String,
    pub(crate) choices: Vec<Choice>,
    pub(crate) op_id: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub(crate) completed: usize,
    pub(crate) failed: usize,
    pub(crate) remaining: usize,
    pub(crate) backup_path: String,
    message: String,
}

enum Plan {
    Convert(String),
    Restore(Backup),
    Recover(String),
}

impl Plan {
    fn token(&self, snap: &Snapshot) -> Result<String, AppError> {
        let evidence = match self {
            Self::Convert(tree) => tree.clone(),
            Self::Restore(archive) => digest(archive)?,
            Self::Recover(id) => id.clone(),
        };
        digest(&(&snap.out.observed, &snap.out.state, evidence))
    }
    fn label(&self) -> (&'static str, &'static str) {
        match self {
            Self::Convert(_) => (
                "convert",
                "与主库一致。请单独确认这是 Tracker 发布且未自行修改的副本。",
            ),
            Self::Restore(_) => ("restore", "从已核验的备份还原本端旧版发布副本。"),
            Self::Recover(_) => ("recover", "按操作登记修复中断项，发现不一致时保留现场。"),
        }
    }
}

fn protected() -> AppError {
    AppError::new(
        "skill_conversion_protected",
        "目录归属不明、内容不一致或对象已变化，保留原状。",
    )
}

fn plan(db: &Connection, home: &Path, snap: &Snapshot) -> Result<Plan, AppError> {
    let key = &snap.key;
    if let Some(op) = skill_links_journal::pending(db, &key.skill_id, &key.target)? {
        return Ok(Plan::Recover(op));
    }
    let row = load_skill_record(db, &key.skill_id)?.ok_or_else(protected)?;
    if !row.installed || skill_sources::library_path(db, &row)? != key.source {
        return Err(protected());
    }
    let source_hash = manifest(&key.source)?;
    if let Some(saved) = &snap.saved {
        if let Some(backup) = &saved.restore {
            if key != &saved.key
                || saved.parent_id != snap.root_id
                || saved.link != snap.entry
                || !matches!(snap.out.state.as_str(), "linked" | "off")
                || snap.legacy.is_some()
                || source_hash != backup.digest
            {
                return Err(protected());
            }
            backup.check(home, key)?;
            return Ok(Plan::Restore(backup.clone()));
        }
        if saved.link.is_some() {
            return Err(protected());
        }
    }
    let legacy = snap.legacy.as_ref().ok_or_else(protected)?;
    if legacy.parent != key.root
        || legacy.path != key.root.join(&key.name)
        || !snap.entry.as_ref().is_some_and(|e| e.directory)
    {
        return Err(protected());
    }
    // Never claim a directory with competing source records.
    let count: i64 = db.query_row(
        "SELECT count(*) FROM skill_sync_records WHERE skill_path=?1 AND target_id=?2",
        params![legacy.path.to_str(), key.target],
        |r| r.get(0),
    )?;
    if count != 1
        || legacy.hash.as_deref() != Some(hash_directory(&legacy.path)?.as_str())
        || manifest(&legacy.path)? != source_hash
    {
        return Err(protected());
    }
    Ok(Plan::Convert(source_hash))
}

fn candidate(
    db: &Connection,
    home: &Path,
    id: &str,
    name: &str,
    target: &str,
) -> Result<Option<Candidate>, AppError> {
    let snap = snapshot(db, home, id, target)?;
    let recover = snap.out.state == "recovery";
    let restore = snap.saved.as_ref().is_some_and(|s| s.restore.is_some());
    if !recover
        && !restore
        && snap.legacy.is_none()
        && !matches!(
            snap.out.state.as_str(),
            "external" | "conflict" | "broken" | "missing"
        )
    {
        return Ok(None);
    }
    let mut result = Candidate {
        skill_id: id.into(),
        name: name.into(),
        target: target.into(),
        eligible: false,
        action: if recover {
            "recover"
        } else if restore {
            "restore"
        } else {
            "convert"
        },
        reason: snap.out.reason.clone(),
        token: snap.out.observed.clone(),
    };
    if recover || restore || snap.legacy.is_some() {
        match plan(db, home, &snap) {
            Ok(action) => {
                let (label, reason) = action.label();
                result.action = label;
                result.reason = reason.into();
                result.eligible = true;
                result.token = action.token(&snap)?;
            }
            Err(err) => result.reason = err.message,
        }
    }
    Ok(Some(result))
}

pub(crate) fn preview(db: &Connection, home: &Path) -> Result<Preview, AppError> {
    static SESSION: OnceLock<String> = OnceLock::new();
    let salt = SESSION.get_or_init(|| unique_operation_id("preview"));
    let mut stmt=db.prepare(
        "SELECT id,name FROM skills WHERE deleted_at IS NULL AND
        (installed=1 OR EXISTS(SELECT 1 FROM skill_sync_records WHERE skill_id=skills.id AND target_id IN ('codex','claude'))
        OR EXISTS(SELECT 1 FROM skill_link_operations WHERE skill_id=skills.id AND state NOT IN ('complete','rolled-back')))
        ORDER BY name,id"
    )?;
    let mut rows = stmt.query([])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        for target in TARGETS {
            match candidate(db, home, &id, &name, target) {
                Ok(Some(item)) => items.push(item),
                Ok(None) => (),
                Err(err) => items.push(Candidate {
                    skill_id: id.clone(),
                    name: name.clone(),
                    target: target.into(),
                    eligible: false,
                    action: "convert",
                    reason: err.message,
                    token: String::new(),
                }),
            }
        }
    }
    let backup_root = path_string(&conversion_root(home));
    let tokens = items.iter().map(|i| &i.token).collect::<Vec<_>>();
    let preview_id = digest(&(salt, &backup_root, &items, tokens))?;
    Ok(Preview {
        preview_id,
        items,
        backup_root,
    })
}

fn backup(batch: &Dir, snap: &Snapshot, tree: &str) -> Result<Backup, AppError> {
    let old = snap.legacy.clone().ok_or_else(protected)?;
    let id = digest(&snap.key.instance)?;
    let dest = Dir::prepare(&batch.path.join(&id))?.make(&snap.key.target)?;
    batch.check()?;
    copy_tree(&old.path, &dest, "payload", tree)?;
    let result = Backup {
        payload: dest.path.join("payload"),
        digest: tree.into(),
        legacy: old,
        parent_id: dest.id.clone(),
    };
    dest.write_note(json(&(&snap.key, &result))?.as_bytes())?;
    Ok(result)
}

enum Prepared {
    Move(Action),
    Recover(String),
}

struct Step {
    snap: Snapshot,
    action: Prepared,
}

fn prepare(
    db: &Connection,
    home: &Path,
    request: &ApplyRequest,
) -> Result<(Vec<Step>, Option<PathBuf>), AppError> {
    crate::skill_links::check_write_roots(db, home)?;
    let shown = preview(db, home)?;
    if shown.preview_id != request.preview_id || request.choices.is_empty() {
        return Err(changed());
    }
    let mut found = HashSet::new();
    let mut selection = Vec::new();
    for choice in &request.choices {
        if !choice.confirmed || !found.insert((&choice.skill_id, &choice.target)) {
            return Err(protected());
        }
        let item = shown
            .items
            .iter()
            .find(|i| i.eligible && i.skill_id == choice.skill_id && i.target == choice.target)
            .ok_or_else(protected)?;
        let snap = snapshot(db, home, &choice.skill_id, &choice.target)?;
        let action = plan(db, home, &snap)?;
        if action.token(&snap)? != item.token {
            return Err(changed());
        }
        selection.push((snap, action, choice.linked));
    }
    let batch = if selection
        .iter()
        .any(|(_, act, _)| matches!(act, Plan::Convert(_)))
    {
        Some(Dir::prepare(&conversion_root(home))?.make(&unique_operation_id("batch"))?)
    } else {
        None
    };
    let mut steps = Vec::new();
    for (snap, action, linked) in selection {
        let action = match action {
            Plan::Recover(id) => Prepared::Recover(id),
            Plan::Restore(file) => Prepared::Move(Action::Restore(file)),
            Plan::Convert(tree) => Prepared::Move(Action::Convert {
                backup: backup(batch.as_ref().ok_or_else(changed)?, &snap, &tree)?,
                linked,
            }),
        };
        steps.push(Step { snap, action });
    }
    // No old object is moved before every backup can be read back.
    for step in &steps {
        if let Prepared::Move(Action::Convert { backup, .. } | Action::Restore(backup)) =
            &step.action
        {
            backup.check(home, &step.snap.key)?;
        }
    }
    Ok((steps, batch.map(|dir| dir.path)))
}

pub(crate) fn apply(
    db: &Connection,
    home: &Path,
    request: &ApplyRequest,
) -> Result<Report, AppError> {
    assert_request(&request.op_id)?;
    let hash = digest(request)?;
    let prior: Option<(String, Option<String>)> = db
        .query_row(
            "SELECT request_hash,report FROM skill_conversion_receipts WHERE id=?1",
            [&request.op_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((old, report)) = prior {
        if old != hash {
            return Err(changed());
        }
        return decode(&report.ok_or_else(changed)?);
    }
    let (steps, path) = prepare(db, home, request)?;
    db.execute(
        "INSERT INTO skill_conversion_receipts(id,request_hash) VALUES(?1,?2)",
        params![request.op_id, hash],
    )?;
    let mut report = Report {
        completed: 0,
        failed: 0,
        remaining: steps.len(),
        backup_path: path.as_deref().map(path_string).unwrap_or_default(),
        message: "所选项目已处理。".into(),
    };
    for (i, step) in steps.into_iter().enumerate() {
        let snap = step.snap;
        let outcome = match step.action {
            Prepared::Move(action) => skill_links_journal::run(
                db,
                home,
                &snap,
                action,
                &format!("conversion:{}:{i}", request.op_id),
                &hash,
            ),
            Prepared::Recover(id) => skill_links_journal::recover(db, home, &snap, &id),
        };
        report.remaining -= 1;
        if let Err(err) = outcome {
            report.failed = 1;
            report.message = format!(
                "{} · {} 处理未完成。{} 请重新预览后再试。",
                snap.key.name, snap.key.target, err.message
            );
            break;
        }
        report.completed += 1;
    }
    db.execute(
        "UPDATE skill_conversion_receipts SET report=?1 WHERE id=?2",
        params![json(&report)?, request.op_id],
    )?;
    Ok(report)
}

#[tauri::command]
pub(crate) async fn preview_skill_conversion(
    state: State<'_, AppState>,
) -> crate::CommandResult<Preview> {
    let result = (|| {
        let _guard = crate::skill_links::mutation_guard(&state)?;
        let db = state.db.lock().expect("db mutex poisoned");
        preview(&db, &home_dir()?)
    })();
    Ok(result.map_or_else(api_err, ApiResponse::ok))
}

#[tauri::command]
pub(crate) async fn apply_skill_conversion(
    request: ApplyRequest,
    state: State<'_, AppState>,
) -> crate::CommandResult<Report> {
    let result = (|| {
        let _guard = crate::skill_links::mutation_guard(&state)?;
        let db = state.db.lock().expect("db mutex poisoned");
        apply(&db, &home_dir()?, &request)
    })();
    Ok(result.map_or_else(api_err, ApiResponse::ok))
}
