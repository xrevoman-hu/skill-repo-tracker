//! ZIP export is a consumer of the source resolver. Only an explicit, version-
//! bound native confirmation may change the library, never the link selection.
use crate::{
    api_err, expand_tilde, get_setting, path_string,
    skill_export_output::{Destination, Package},
    skill_links,
    skill_projects::{self, conflict, Folder},
    skill_sources::{
        apply_export_update, prepare_export_sources, verify_export_source, ExportSource,
    },
    sync_backup_root, sync_target_specs, utc_now, ApiResponse, AppError, AppState, CommandResult,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Language {
    #[default]
    Zh,
    En,
}

impl Language {
    fn text(self, zh: &'static str, en: &'static str) -> &'static str {
        if self == Self::En {
            en
        } else {
            zh
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ExportRequest {
    folder_id: String,
    expected_revision: i64,
    op_id: String,
    #[serde(default)]
    language: Language,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StatusRequest {
    op_id: String,
    cancel: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    status: String,
    count: usize,
    path: Option<String>,
    updated: Vec<String>,
    message: String,
}

impl Report {
    fn running() -> Self {
        Self {
            status: "running".into(),
            count: 0,
            path: None,
            updated: vec![],
            message: "正在准备导出。".into(),
        }
    }

    fn stopped(&mut self, error: AppError, language: Language) {
        self.status = if error.code == "skill_export_cancelled" {
            "cancelled"
        } else {
            "failed"
        }
        .into();
        self.message = if language == Language::En {
            match error.code.as_str() {
                "skill_export_cancelled" => "Export cancelled.",
                "skill_export_target_exists" => "Choose a new filename. The existing file was preserved.",
                "skill_export_target_invalid" => "Choose a new ZIP outside the library, source, tool, and backup directories.",
                "skill_export_mismatch" => "ZIP verification failed. No archive was published.",
                "skill_export_limit" => "Archive or file limit exceeded. Try a smaller selection.",
                "skill_export_recovered" => "Your previous ZIP was verified. No second copy was made.",
                "skill_export_recovery_required" => "An earlier temporary file could not be verified. Keep it and choose a different filename.",
                "skill_export_scope_too_large" => "Too many details for one confirmation. Split the selection or handle updates first.",
                "skill_folder_conflict" | "skill_source_changed" | "skill_update_target_changed" => "The project or source changed. Refresh before retrying.",
                "skill_backup_changed" => "A source backup changed. Check the backup before retrying.",
                "skill_update_conflict" => "Local and upstream files both changed. Resolve the conflict in All skills.",
                "github_network" | "github_timeout" => "GitHub could not be reached. Check your connection and retry.",
                _ => error.message.as_str(),
            }.to_string()
        } else {
            error.message
        };
        if !self.updated.is_empty() {
            self.message.push_str(language.text(
                " 已成功更新的主库技能会保留。",
                " Completed library updates were kept.",
            ));
        }
    }

    fn unverified(&mut self, language: Language) {
        self.status = "unverified".into();
        self.message = language.text(
            "ZIP 已写入，保存结果待核实。请检查所选位置，不要重复导出。",
            "The ZIP was written but could not be verified. Check the selected location before retrying."
        ).into();
    }
}

fn cancelled() -> AppError {
    AppError::new("skill_export_cancelled", "导出已取消。")
}

fn busy() -> AppError {
    AppError::new("skill_export_busy", "该项目正在导出，请等待本次操作完成。")
}

fn unavailable() -> AppError {
    AppError::new(
        "skill_export_unavailable",
        "无法核实上一次导出，请检查文件和主库状态。",
    )
}

// A cancellation request never waits for the filesystem lock.
static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Operation<'a> {
    id: &'a str,
    cancelled: Arc<AtomicBool>,
    language: Language,
}

impl Operation<'_> {
    fn check(&self) -> Result<(), AppError> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(cancelled())
        } else {
            Ok(())
        }
    }
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        ACTIVE.lock().expect("operations").remove(self.id);
    }
}

pub(crate) fn recover_interrupted(conn: &Connection) -> Result<(), AppError> {
    // A past run may have committed updates or published an archive. Do not
    // inspect external paths on startup. A new dialog selection can reconcile it.
    conn.execute(
        "UPDATE skill_export_receipts SET state='interrupted' WHERE state='active'",
        [],
    )?;
    Ok(())
}

fn receipt(conn: &Connection, op_id: &str) -> Result<Option<(String, i64, Report)>, AppError> {
    let row = conn
        .query_row(
            "SELECT folder_id,revision,state,result FROM skill_export_receipts WHERE op_id=?1",
            [op_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((folder, revision, state, json)) = row else {
        return Ok(None);
    };
    let mut report = match json {
        Some(value) => serde_json::from_str(&value).map_err(|_| unavailable())?,
        None => Report::running(),
    };
    match state.as_str() {
        "interrupted" => {
            report.status = "unverified".into();
            report.message = "上次操作中断，请检查已更新项，并重新选择原位置核实文件。".into();
        }
        "recovered" => {
            report.status = "completed".into();
            report.message = "已重新核实上次导出的 ZIP。".into();
        }
        _ => {}
    }
    Ok(Some((folder, revision, report)))
}

fn record(conn: &Connection, id: &str, report: &Report) -> Result<(), AppError> {
    // Only the current native invocation returns an absolute user-selected
    // path. A replay can return the basename and the already committed result.
    let mut saved = report.clone();
    saved.path = saved
        .path
        .as_deref()
        .and_then(|path| std::path::Path::new(path).file_name())
        .map(|name| name.to_string_lossy().into_owned());
    let encoded = serde_json::to_string(&saved).map_err(|_| unavailable())?;
    let status = if report.status == "running" {
        "active"
    } else {
        report.status.as_str()
    };
    if conn.execute(
        "UPDATE skill_export_receipts SET state=?1,result=?2,
         staging=CASE WHEN ?1='completed' THEN NULL ELSE staging END
         WHERE op_id=?3 AND state='active'",
        params![status, encoded, id],
    )? != 1
    {
        return Err(unavailable());
    }
    Ok(())
}

enum Start<'a> {
    Replay(Report),
    New(Folder, Operation<'a>),
}

fn begin<'a>(conn: &Connection, request: &'a ExportRequest) -> Result<Start<'a>, AppError> {
    let id = &request.op_id;
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(conflict());
    }
    let tx = conn.unchecked_transaction()?;
    if let Some((folder, revision, report)) = receipt(&tx, id)? {
        if folder != request.folder_id || revision != request.expected_revision {
            return Err(conflict());
        }
        return Ok(Start::Replay(report));
    }
    let folder = skill_projects::snapshot(&tx, &request.folder_id, request.expected_revision)?;
    if folder.members.is_empty() {
        return Err(AppError::new("skill_export_empty", "请先为项目选择技能。"));
    }
    if let Some(missing) = folder.members.iter().find(|m| m.missing) {
        return Err(AppError::new(
            "skill_export_missing",
            format!("「{}」的来源失联，请重新选择或移除该技能。", missing.name),
        ));
    }
    if tx.execute(
        "INSERT INTO skill_export_receipts(op_id,folder_id,revision,state,created_at)
         SELECT ?1,?2,?3,'active',?4 WHERE NOT EXISTS (
             SELECT 1 FROM skill_export_receipts WHERE folder_id=?2 AND state='active')",
        params![id, folder.id, folder.revision, utc_now()],
    )? != 1
    {
        return Err(busy());
    }
    tx.commit()?;
    let flag = Arc::new(AtomicBool::new(false));
    ACTIVE
        .lock()
        .expect("operations")
        .insert(id.clone(), flag.clone());
    Ok(Start::New(
        folder,
        Operation {
            id,
            cancelled: flag,
            language: request.language,
        },
    ))
}

fn operation_status(conn: &Connection, id: &str) -> Result<Report, AppError> {
    skill_projects::validate_operation(id)?;
    receipt(conn, id)?
        .map(|(_, _, report)| report)
        .ok_or_else(unavailable)
}

#[tauri::command]
pub(crate) fn skill_operation_status(
    request: StatusRequest,
    state: State<'_, AppState>,
) -> CommandResult<Report> {
    if request.cancel {
        if let Some(flag) = ACTIVE.lock().expect("operations").get(&request.op_id) {
            flag.store(true, Ordering::Release);
        }
    }
    Ok(
        match operation_status(&state.db.lock().expect("db mutex poisoned"), &request.op_id) {
            Ok(report) => ApiResponse::ok(report),
            Err(error) => api_err(error),
        },
    )
}

fn protected_roots(
    state: &AppState,
    conn: &Connection,
    sources: &[ExportSource],
    home: &Path,
) -> Result<Vec<PathBuf>, AppError> {
    let mut paths = vec![
        state.data_dir.clone(),
        skill_links::library_root(conn)?,
        sync_backup_root(home),
        skill_links::conversion_root(home),
    ];
    paths.push(
        get_setting(conn, "backup_root")?
            .map(|path| expand_tilde(&path))
            .unwrap_or_else(|| home.join("SkillRepoBackups")),
    );
    paths.extend(sync_target_specs(home).map(|target| target.path));
    paths.extend(sources.iter().filter_map(|source| source.path.clone()));
    let mut local =
        conn.prepare("SELECT local_path FROM skills WHERE id=?1 AND source_type='local_repo'")?;
    for source in sources {
        if let Some(path) = local
            .query_row([&source.skill_id], |row| row.get::<_, Option<String>>(0))
            .optional()?
            .flatten()
        {
            paths.push(PathBuf::from(path));
        }
    }
    Ok(paths)
}

fn check_members(conn: &Connection, folder: &Folder) -> Result<(), AppError> {
    let current = skill_projects::snapshot(conn, &folder.id, folder.revision)?;
    if current.members.len() != folder.members.len()
        || current
            .members
            .iter()
            .zip(&folder.members)
            .any(|(now, old)| {
                now.missing || now.instance_id != old.instance_id || now.skill_id != old.skill_id
            })
    {
        return Err(conflict());
    }
    Ok(())
}

fn check_names(folder: &Folder, sources: &[ExportSource]) -> Result<(), AppError> {
    let members = folder
        .members
        .iter()
        .map(|m| (m.skill_id.as_str(), m))
        .collect::<HashMap<_, _>>();
    let mut names = HashMap::new();
    for source in sources {
        let member = members.get(source.skill_id.as_str()).ok_or_else(conflict)?;
        let key = crate::skill_export_tree::name_key(&source.name);
        if let Some(other) = names.insert(key, member) {
            return Err(AppError::new(
                "skill_export_name_conflict",
                format!(
                    "「{}」名称重复，请在清单中仅保留一个来源。\n{}/{}\n{}/{}",
                    source.name, other.repo_name, other.path, member.repo_name, member.path
                ),
            ));
        }
    }
    Ok(())
}

fn check_sources(
    state: &AppState,
    conn: &Connection,
    folder: &Folder,
    sources: &[ExportSource],
    target: &Destination,
    home: &Path,
) -> Result<(), AppError> {
    check_members(conn, folder)?;
    let mut expected = folder
        .members
        .iter()
        .map(|m| m.skill_id.as_str())
        .collect::<HashSet<_>>();
    for source in sources {
        if !expected.remove(source.skill_id.as_str()) {
            return Err(conflict());
        }
        verify_export_source(conn, source)?;
    }
    if !expected.is_empty() {
        return Err(conflict());
    }
    target.protect(&protected_roots(state, conn, sources, home)?)?;
    target.check_available()
}

fn package(sources: &[ExportSource]) -> Result<Package<'_>, AppError> {
    Package::build(
        sources
            .iter()
            .map(|source| (source.name.as_str(), &source.tree)),
    )
}

fn confirmation(
    conn: &Connection,
    folder: &Folder,
    sources: &[ExportSource],
    language: Language,
) -> Result<Option<String>, AppError> {
    let mut messages = Vec::new();
    for source in sources {
        let member = folder
            .members
            .iter()
            .find(|m| m.skill_id == source.skill_id)
            .ok_or_else(conflict)?;
        let mut details = Vec::new();
        if let Some(text) = &source.confirm {
            details.push(text.clone());
        }
        if source.update.is_some() {
            let affected: i64 = conn.query_row(
                "SELECT count(*) FROM skill_folder_items
                WHERE instance_id=?1 AND folder_id<>?2",
                params![member.instance_id, folder.id],
                |row| row.get(0),
            )?;
            details.push(if language == Language::En {
                format!("This library update also affects {affected} other project(s).")
            } else {
                format!("将更新主库，另有 {affected} 个项目引用此技能。")
            });
        }
        if member.path == "." || member.path.is_empty() {
            let paths = source
                .tree
                .entries
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>();
            details.push(format!(
                "{}\n{}",
                language.text(
                    "位于仓库根目录，将导出以下内容：",
                    "This skill is at the repository root. Files to export"
                ),
                paths.join("\n")
            ));
        }
        if source.tree.missing_permissions {
            details.push(
                language
                    .text(
                        "部分文件没有权限信息，导出时不推断执行权限。",
                        "Missing permission metadata will not grant execute access.",
                    )
                    .into(),
            );
        }
        if !details.is_empty() {
            messages.push(format!("「{}」\n{}", source.name, details.join("\n")));
        }
    }
    if messages.is_empty() {
        return Ok(None);
    }
    let text = messages.join("\n\n");
    if text.chars().count() > 6000 {
        return Err(AppError::new(
            "skill_export_scope_too_large",
            "确认范围过大，请拆分清单，或先在全部技能中单独处理更新。",
        ));
    }
    Ok(Some(text))
}

async fn select(app: AppHandle, name: String) -> Result<Destination, AppError> {
    let file = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("ZIP", &["zip"])
            .set_file_name(format!("{name}.zip"))
            .blocking_save_file()
    })
    .await
    .map_err(|_| unavailable())?
    .ok_or_else(cancelled)?;
    Destination::capture(file.into_path().map_err(|_| unavailable())?)
}

async fn confirm(
    app: AppHandle,
    message: String,
    update: bool,
    language: Language,
) -> Result<(), AppError> {
    let accepted = tauri::async_runtime::spawn_blocking(move || {
        let label = if update {
            language.text("更新主库并导出", "Update library and export")
        } else {
            language.text("继续导出", "Continue export")
        };
        app.dialog()
            .message(message)
            .title(language.text("确认导出范围", "Confirm export"))
            .buttons(MessageDialogButtons::OkCancelCustom(
                label.into(),
                language.text("取消", "Cancel").into(),
            ))
            .blocking_show()
    })
    .await
    .map_err(|_| unavailable())?;
    if accepted {
        Ok(())
    } else {
        Err(cancelled())
    }
}

async fn export_to<F, R>(
    target: Destination,
    state: &AppState,
    op: &Operation<'_>,
    folder: &Folder,
    report: &mut Report,
    home: &Path,
    ask: F,
) -> Result<(), AppError>
where
    F: FnOnce(String, bool) -> R,
    R: std::future::Future<Output = Result<(), AppError>>,
{
    op.check()?;
    {
        let _lock = state.filesystem_lock.acquire()?;
        let db = state.db.lock().expect("db mutex poisoned");
        check_members(&db, folder)?;
        target.protect(&protected_roots(state, &db, &[], home)?)?;
        target.reconcile(&db)?;
        target.check_available()?;
    }
    let ids = folder
        .members
        .iter()
        .map(|m| m.skill_id.clone())
        .collect::<Vec<_>>();
    let mut sources = prepare_export_sources(state, &ids, op.language == Language::En).await?;
    op.check()?;
    // Detect naming collisions and invalid package limits before any updates.
    check_names(folder, &sources)?;
    package(&sources)?;
    let preview = {
        let _lock = state.filesystem_lock.acquire()?;
        let db = state.db.lock().expect("db mutex poisoned");
        check_sources(state, &db, folder, &sources, &target, home)?;
        confirmation(&db, folder, &sources, op.language)?
    };
    if let Some(message) = &preview {
        ask(message.clone(), sources.iter().any(|s| s.update.is_some())).await?;
    }
    op.check()?;
    {
        let _lock = state.filesystem_lock.acquire()?;
        let db = state.db.lock().expect("db mutex poisoned");
        check_sources(state, &db, folder, &sources, &target, home)?;
        if confirmation(&db, folder, &sources, op.language)? != preview {
            return Err(conflict());
        }
        for source in &mut sources {
            op.check()?;
            if source.update.is_some() {
                apply_export_update(state, &db, source)?;
                report.updated.push(source.name.clone());
                record(&db, op.id, report)?;
            }
        }
    }
    op.check()?;
    let package = package(&sources)?;
    let mut stage = {
        let db = state.db.lock().expect("db mutex poisoned");
        target.protect(&protected_roots(state, &db, &sources, home)?)?;
        target.create(&db, op.id)?
    };
    stage.write(&package, || op.check())?;
    let _lock = state.filesystem_lock.acquire()?;
    let conn = state.db.lock().expect("db mutex poisoned");
    stage.record(&conn, op.id)?;
    let tx = rusqlite::Transaction::new_unchecked(&conn, rusqlite::TransactionBehavior::Immediate)?;
    check_sources(state, &tx, folder, &sources, &target, home)?;
    op.check()?;
    let verified = stage.publish()?;
    report.count = sources.len();
    report.path = Some(path_string(&target.path()));
    if verified && tx.commit().is_ok() {
        report.status = "completed".into();
        report.message = op
            .language
            .text(
                "ZIP 已导出并通过内容校验。",
                "The exported ZIP passed content verification.",
            )
            .into();
    } else {
        report.unverified(op.language);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn export_skill_folder(
    request: ExportRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<Report> {
    let start = begin(&state.db.lock().expect("db mutex poisoned"), &request);
    let (folder, op) = match start {
        Ok(Start::New(folder, op)) => (folder, op),
        Ok(Start::Replay(report)) => return Ok(ApiResponse::ok(report)),
        Err(error) => return Ok(api_err(error)),
    };
    let mut report = Report::running();
    let run = async {
        let home = skill_links::home_dir()?;
        let target = select(app.clone(), folder.name.clone()).await?;
        export_to(
            target,
            &state,
            &op,
            &folder,
            &mut report,
            &home,
            |message, update| confirm(app, message, update, request.language),
        )
        .await
    }
    .await;
    if let Err(error) = run {
        report.stopped(error, op.language);
    }
    if record(&state.db.lock().expect("db mutex poisoned"), op.id, &report).is_err() {
        if report.path.is_some() {
            report.unverified(op.language);
        } else {
            report.message.push_str(op.language.text(
                " 结果登记失败，请检查主库及文件。",
                " Could not record the result. Check the library and destination.",
            ));
        }
    }
    Ok(ApiResponse::ok(report))
}

#[cfg(test)]
#[path = "skill_export_tests.rs"]
mod skill_export_tests;
