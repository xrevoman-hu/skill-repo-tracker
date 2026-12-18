//! Resolve public IDs within the transaction, never accept caller-chosen note keys.
use crate::{load_user_note, resolve_note_target, save_user_note, UpdateNoteRequest};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) fn update(db: &Connection, args: &Value) -> Result<Value, String> {
    commit(db, args, &mut None)
}

fn commit(db: &Connection, args: &Value, conflict: &mut Option<usize>) -> Result<Value, String> {
    let changes = args["changes"]
        .as_array()
        .filter(|c| (1..=100).contains(&c.len()))
        .ok_or("invalid_arguments")?;
    let tx = db
        .unchecked_transaction()
        .map_err(|_| "note_transaction_failed")?;
    let mut seen = HashSet::new();
    let mut updated = 0;
    for (index, change) in changes.iter().enumerate() {
        let request: UpdateNoteRequest =
            serde_json::from_value(change.clone()).map_err(|_| "invalid_arguments")?;
        let github = request.target == "githubRepository";
        if github == request.id.is_some()
            || github != request.account_id.is_some()
            || github != request.full_name.is_some()
        {
            return Err("invalid_note_identity".into());
        }
        let (scope, key) = resolve_note_target(&tx, &request).map_err(|e| e.code)?;
        if !seen.insert((scope, key.clone())) {
            return Err("duplicate_note_target".into());
        }
        let previous = load_user_note(&tx, scope, &key).map_err(|e| e.code)?;
        if request.expected_note != previous {
            *conflict = Some(index);
            return Err("note_conflict".into());
        }
        if request.note != previous {
            save_user_note(&tx, scope, &key, &request.note).map_err(|e| e.code)?;
            updated += 1;
        }
    }
    tx.commit().map_err(|_| "note_transaction_failed")?;
    Ok(json!({"updated":updated,"unchanged":changes.len()-updated}))
}

// The GUI's batch action can only fill empty notes, even for a batch of one.
// Explicit single-item rewrites and the separate Agent edit tool use the exact prior value.
pub(super) fn apply_drafts(
    db: &Connection,
    mut request: Value,
    conflict: &mut Option<usize>,
) -> Result<Value, String> {
    let mode = request
        .as_object_mut()
        .and_then(|map| map.remove("mode"))
        .ok_or("invalid_arguments")?;
    crate::agent_tools::resolve("srt_update_notes", &request)?;
    let items = request["changes"].as_array().ok_or("invalid_arguments")?;
    match mode.as_str() {
        Some("single") if items.len() == 1 => (),
        Some("batch") if items.len() <= 20 => {
            if let Some(index) = items.iter().position(|entry| entry["expectedNote"] != "") {
                *conflict = Some(index);
                return Err("note_conflict".into());
            }
        }
        _ => return Err("invalid_arguments".into()),
    }
    if items.iter().any(|entry| {
        entry["target"] == "plugin" || entry["note"].as_str().is_none_or(|s| s.trim().is_empty())
    }) {
        return Err("invalid_arguments".into());
    }
    commit(db, &request, conflict)
}

#[tauri::command]
pub(crate) fn apply_note_changes(
    request: Value,
    state: tauri::State<'_, crate::AppState>,
) -> crate::ApiResponse<Value> {
    let mut conflict = None;
    let result = (|| {
        let db = state.db.lock().map_err(|_| "workspace_unavailable")?;
        apply_drafts(&db, request, &mut conflict)
    })();
    match result {
        Ok(summary) => crate::ApiResponse::ok(summary),
        Err(code) => crate::ApiResponse::err(
            code,
            "备注未写入，请刷新并检查是否有重复对象或原文已改变。",
            conflict.map(|index| index.to_string()),
        ),
    }
}
