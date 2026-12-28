//! A project stores references. It never owns a skill, its notes, or an exported archive.
use crate::{api_err, sha256_hex, utc_now, ApiResponse, AppError, AppState, CommandResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use tauri::State;
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Folder {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) revision: i64,
    pub(crate) catalog_revision: String,
    pub(crate) members: Vec<Member>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Member {
    pub(crate) skill_id: String,
    pub(crate) name: String,
    pub(crate) repo_name: String,
    pub(crate) missing: bool,
    #[serde(skip)]
    pub(crate) instance_id: String,
    #[serde(skip)]
    pub(crate) path: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Create,
    Rename,
    ReplaceMembers,
    Delete,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FolderChange {
    action: Action,
    op_id: String,
    folder_id: Option<String>,
    expected_revision: Option<i64>,
    catalog_revision: Option<String>,
    name: Option<String>,
    skill_ids: Option<Vec<String>>,
}

pub(crate) fn conflict() -> AppError {
    AppError::new(
        "skill_folder_conflict",
        "项目文件夹或技能来源已变更，请刷新后重试。",
    )
}

pub(crate) fn validate_operation(id: &str) -> Result<(), AppError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(&b))
    {
        return Err(AppError::new("skill_operation_invalid", "操作编号无效。"));
    }
    Ok(())
}

fn normalized_name(value: Option<&str>) -> Result<(String, String), AppError> {
    let name: String = value.unwrap_or_default().trim().nfc().collect();
    if name.len() > 200
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || name.is_empty()
    {
        return Err(AppError::new(
            "skill_folder_name_invalid",
            "请输入有效的项目文件夹名称，不能含有路径或控制字符。",
        ));
    }
    let key = name.to_lowercase();
    Ok((name, key))
}

fn available_name(
    conn: &Connection,
    name: Option<&str>,
    except_id: &str,
) -> Result<(String, String), AppError> {
    let (name, key) = normalized_name(name)?;
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM skill_folders WHERE name_key=?1 AND id<>?2)",
        params![key, except_id],
        |row| row.get(0),
    )?;
    if exists {
        return Err(AppError::new(
            "skill_folder_name_exists",
            "已有同名项目文件夹，请使用其他名称。",
        ));
    }
    Ok((name, key))
}

// A selection made before untracking/retracking a repository cannot grant access to
// its replacement. Keep this token independent of notes, local edits and versions.
fn catalog_revision(conn: &Connection) -> Result<String, AppError> {
    let mut statement = conn.prepare(
        "SELECT json_array(id,instance_id,repo_id,path,ref_name,source_type) FROM skills
          WHERE deleted_at IS NULL AND (status<>'source-unavailable' OR installed=1)
          ORDER BY id",
    )?;
    let mut rows = statement.query([])?;
    let mut digest = Sha256::new();
    while let Some(row) = rows.next()? {
        digest.update(row.get::<_, String>(0)?.as_bytes());
        digest.update(b"\n");
    }
    Ok(hex::encode(digest.finalize()))
}

// Never rebind a missing member to a skill that merely happens to reuse its legacy ID.
// If a source was removed, expose an opaque removal key so the picker can preserve or
// explicitly remove the old item independently of a newly tracked replacement.
fn folders(conn: &Connection, id: Option<&str>) -> Result<Vec<Folder>, AppError> {
    let catalog_revision = catalog_revision(conn)?;
    let mut query = conn.prepare(
        "SELECT f.id, f.name, f.revision, m.instance_id, s.id,
                coalesce(s.name,m.name), coalesce(s.repo_name,m.repo_name), m.path
           FROM skill_folders f
           LEFT JOIN skill_folder_items m ON m.folder_id=f.id
           LEFT JOIN skills s ON m.instance_id=s.instance_id AND m.repo_id=s.repo_id
                AND m.path=s.path AND m.ref_name=s.ref_name AND m.source_type=s.source_type
                AND s.deleted_at IS NULL AND (s.status<>'source-unavailable' OR s.installed=1)
          WHERE ?1 IS NULL OR f.id=?1
          ORDER BY f.created_at, f.id, m.position",
    )?;
    let mut rows = query.query([id])?;
    let mut result = Vec::<Folder>::new();
    while let Some(row) = rows.next()? {
        let folder_id: String = row.get(0)?;
        if result.last().is_none_or(|folder| folder.id != folder_id) {
            result.push(Folder {
                id: folder_id,
                name: row.get(1)?,
                revision: row.get(2)?,
                catalog_revision: catalog_revision.clone(),
                members: Vec::new(),
            });
        }
        if let Some(instance_id) = row.get::<_, Option<String>>(3)? {
            let id: Option<String> = row.get(4)?;
            result
                .last_mut()
                .ok_or_else(conflict)?
                .members
                .push(Member {
                    missing: id.is_none(),
                    skill_id: id.unwrap_or_else(|| format!("missing:{instance_id}")),
                    name: row.get(5)?,
                    repo_name: row.get(6)?,
                    instance_id,
                    path: row.get(7)?,
                });
        }
    }
    Ok(result)
}

pub(crate) fn snapshot(conn: &Connection, id: &str, revision: i64) -> Result<Folder, AppError> {
    folders(conn, Some(id))?
        .pop()
        .filter(|folder| folder.revision == revision)
        .ok_or_else(conflict)
}

fn replace_members(
    conn: &Connection,
    folder: &Folder,
    skill_ids: &[String],
    expected_catalog: Option<&str>,
) -> Result<(), AppError> {
    let mut seen = HashSet::new();
    if skill_ids.len() > 10_000 || skill_ids.iter().any(|id| !seen.insert(id)) {
        return Err(AppError::new(
            "skill_folder_invalid_members",
            "清单中存在重复技能或技能数量过多。",
        ));
    }

    // Keep unresolved members' original source references. Temporarily use negative
    // positions so reorderings cannot collide with a retained member.
    conn.execute(
        "UPDATE skill_folder_items SET position=-(position+1) WHERE folder_id=?1",
        [&folder.id],
    )?;
    let previous: HashMap<_, _> = folder
        .members
        .iter()
        .map(|m| (&m.skill_id, &m.instance_id))
        .collect();
    for (position, id) in skill_ids.iter().enumerate() {
        if let Some(instance) = previous.get(id) {
            conn.execute(
                "UPDATE skill_folder_items SET position=?1
                 WHERE folder_id=?2 AND instance_id=?3",
                params![position as i64, folder.id, instance],
            )?;
        } else {
            if expected_catalog != Some(folder.catalog_revision.as_str()) {
                return Err(conflict());
            }
            let inserted = conn.execute(
                "INSERT INTO skill_folder_items
                    (folder_id,position,instance_id,source_type,repo_id,path,ref_name,name,repo_name)
                 SELECT ?1,?2,instance_id,source_type,repo_id,path,ref_name,name,repo_name
                   FROM skills WHERE id=?3 AND deleted_at IS NULL AND length(instance_id)>0
                                 AND (status<>'source-unavailable' OR installed=1)",
                params![folder.id, position as i64, id],
            )?;
            if inserted != 1 {
                return Err(conflict());
            }
        }
    }
    conn.execute(
        "DELETE FROM skill_folder_items WHERE folder_id=?1 AND position < 0",
        [&folder.id],
    )?;
    Ok(())
}

fn change(conn: &Connection, request: &FolderChange) -> Result<(String, Option<i64>), AppError> {
    let now = utc_now();
    if request.action != Action::ReplaceMembers && request.catalog_revision.is_some() {
        return Err(conflict());
    }
    match request.action {
        Action::Create => {
            if request.expected_revision.is_some()
                || request.folder_id.is_some()
                || request.skill_ids.is_some()
            {
                return Err(conflict());
            }
            let (name, key) = available_name(conn, request.name.as_deref(), "")?;
            let id: String = conn.query_row(
                "INSERT INTO skill_folders(id,name,name_key,revision,created_at,updated_at)
                 VALUES(lower(hex(randomblob(16))),?1,?2,1,?3,?3) RETURNING id",
                params![name, key, now],
                |row| row.get(0),
            )?;
            Ok((id, Some(1)))
        }
        action => {
            let id = request.folder_id.as_deref().ok_or_else(conflict)?;
            let revision = request.expected_revision.ok_or_else(conflict)?;
            let folder = snapshot(conn, id, revision)?;
            let changed = match action {
                Action::Delete if request.name.is_none() && request.skill_ids.is_none() => conn
                    .execute(
                        "DELETE FROM skill_folders WHERE id=?1 AND revision=?2",
                        params![id, revision],
                    )?,
                Action::Rename if request.skill_ids.is_none() => {
                    let (name, key) = available_name(conn, request.name.as_deref(), id)?;
                    conn.execute(
                        "UPDATE skill_folders SET name=?1,name_key=?2,revision=revision+1,
                                updated_at=?3 WHERE id=?4 AND revision=?5",
                        params![name, key, now, id, revision],
                    )?
                }
                Action::ReplaceMembers if request.name.is_none() => {
                    let ids = request.skill_ids.as_deref().ok_or_else(conflict)?;
                    replace_members(conn, &folder, ids, request.catalog_revision.as_deref())?;
                    conn.execute(
                        "UPDATE skill_folders SET revision=revision+1,updated_at=?1
                         WHERE id=?2 AND revision=?3",
                        params![now, id, revision],
                    )?
                }
                _ => return Err(conflict()),
            };
            if changed != 1 {
                return Err(conflict());
            }
            Ok((
                folder.id,
                (action != Action::Delete).then_some(revision + 1),
            ))
        }
    }
}

fn save(conn: &Connection, request: &FolderChange) -> Result<Vec<Folder>, AppError> {
    validate_operation(&request.op_id)?;
    let bytes = serde_json::to_vec(request).map_err(|_| conflict())?;
    let digest = sha256_hex(&bytes);
    let tx = conn.unchecked_transaction()?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT request_digest FROM skill_folder_receipts WHERE op_id=?1",
            [&request.op_id],
            |row| row.get(0),
        )
        .optional()?;
    match existing {
        Some(previous) if previous != digest => return Err(conflict()),
        Some(_) => {}
        None => {
            let (folder_id, revision) = change(&tx, request)?;
            tx.execute(
                "INSERT INTO skill_folder_receipts
                 (op_id,request_digest,folder_id,revision,created_at) VALUES (?1,?2,?3,?4,?5)",
                params![request.op_id, digest, folder_id, revision, utc_now()],
            )?;
        }
    }
    let result = folders(&tx, None)?;
    tx.commit()?;
    Ok(result)
}

fn response(result: Result<Vec<Folder>, AppError>) -> CommandResult<Vec<Folder>> {
    Ok(match result {
        Ok(folders) => ApiResponse::ok(folders),
        Err(error) => api_err(error),
    })
}

#[tauri::command]
pub(crate) fn list_skill_folders(state: State<'_, AppState>) -> CommandResult<Vec<Folder>> {
    response(folders(&state.db.lock().expect("db mutex poisoned"), None))
}

#[tauri::command]
pub(crate) fn save_skill_folder(
    request: FolderChange,
    state: State<'_, AppState>,
) -> CommandResult<Vec<Folder>> {
    response(save(&state.db.lock().expect("db mutex poisoned"), &request))
}

#[cfg(test)]
#[path = "skill_projects_tests.rs"]
mod skill_projects_tests;
