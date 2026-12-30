//! A remote head, an indexed archive and a saved backup are separate observations.
use super::*;

// For GitHub sources, the source identity also records whether this binding
// tracks the default. A subsequent account change invalidates that decision.
const PINNED: &str = "github:fixed";

pub(super) fn set_tracking(
    db: &Connection,
    remote: &RemoteInfo,
    requested: &str,
) -> Result<(), AppError> {
    let follow = requested.trim().is_empty() && remote.resolved_ref == remote.default_branch;
    db.execute(
        "UPDATE repositories SET source_identity=CASE WHEN ?2 THEN 'github:default:'||account_epoch
         ELSE ?3 END WHERE id=?1 AND source_type='github'",
        params![
            repo_id(&remote.owner, &remote.repo, &remote.resolved_ref),
            follow,
            PINNED
        ],
    )?;
    Ok(())
}

// 2.0's catalog action passed the default branch as an explicit ref. Accept
// only a matching local add from this record's lifetime. A URL add may have
// deliberately pinned a ref even if it was the default at the time.
fn legacy_catalog_default(db: &Connection, repo: &RepoRecord) -> Result<bool, AppError> {
    let Some(account) = repo.github_account_id.as_deref() else {
        return Ok(false);
    };
    if repo.account_epoch != 0 || repo.branch != repo.ref_name {
        return Ok(false);
    }
    let mut query = db.prepare(
        "SELECT retry_action,retry_payload FROM backup_jobs
         WHERE target=?1 AND created_at>=?2 AND kind='Scan repository' AND status='success'
         AND retry_action IN (?3,?4)",
    )?;
    let mut rows = query.query(params![
        repo.name,
        repo.created_at,
        RETRY_ADD_REPOSITORY_FROM_GITHUB,
        RETRY_ADD_REPOSITORY
    ])?;
    let mut matched = false;
    while let Some(row) = rows.next()? {
        let payload: Option<String> = row.get(1)?;
        let payload = payload.as_deref().unwrap_or_default();
        if row.get::<_, String>(0)? == RETRY_ADD_REPOSITORY {
            if serde_json::from_str::<AddRepositoryRequest>(payload).is_ok_and(|request| {
                !request.ref_name.is_empty() && request.ref_name != repo.ref_name
            }) {
                continue;
            }
            return Ok(false);
        }
        let Ok(request) = serde_json::from_str::<AddRepositoryFromGithubRequest>(payload) else {
            return Ok(false);
        };
        if request.owner != repo.owner || request.repo != repo.repo || request.account_id != account
        {
            return Ok(false);
        }
        matched |= request.ref_name.as_deref() == Some(repo.ref_name.as_str());
    }
    Ok(matched)
}

fn follows_default(db: &Connection, repo: &RepoRecord) -> Result<bool, AppError> {
    let mode: Option<String> = db.query_row(
        "SELECT source_identity FROM repositories WHERE id=?1",
        [&repo.id],
        |r| r.get(0),
    )?;
    if let Some(mode) = mode {
        return Ok(mode == format!("github:default:{}", repo.account_epoch));
    }
    // Resolve old evidence before a new metadata response can replace branch.
    let follow = legacy_catalog_default(db, repo)?;
    db.execute(
        "UPDATE repositories SET source_identity=?2 WHERE id=?1 AND source_identity IS NULL",
        params![repo.id, if follow { "github:default:0" } else { PINNED }],
    )?;
    Ok(follow)
}

#[derive(Serialize, Deserialize)]
struct CheckDiagnostic {
    message: String,
    suggested_ref: Option<String>,
}

fn suggested_branch<'a>(repo: &RepoRecord, error: &'a AppError) -> Option<&'a str> {
    error.details.as_deref().filter(|branch| {
        error.code == "ref_not_found"
            && *branch != repo.ref_name
            && github_transport::valid_branch_suggestion(branch)
    })
}

pub(super) fn diagnostic(repo: &RepoRecord) -> (Option<String>, Option<String>) {
    if repo.check_status != "failed" {
        return (None, None);
    }
    let Some(raw) = repo.error.as_deref() else {
        return (Some("没有保存失败原因，请重新检测。".into()), None);
    };
    if let Ok(issue) = serde_json::from_str::<CheckDiagnostic>(raw) {
        return (
            Some(issue.message.chars().take(320).collect()),
            issue.suggested_ref.filter(|branch| {
                branch == &repo.branch
                    && branch != &repo.ref_name
                    && github_transport::valid_branch_suggestion(branch)
            }),
        );
    }
    // Older records may contain low-level transport details. Do not forward them.
    let summary = raw
        .split_once("]:")
        .map_or(raw, |(head, _)| &raw[..=head.len()]);
    let display = match summary {
        "源码 ZIP 读取失败。 [github_timeout]"
        | "源码 ZIP 下载失败。 [github_timeout]"
        | "GitHub 提交响应异常。 [github_error]"
        | "指定 ref 不存在。 [ref_not_found]"
        | "仓库不存在或无访问权限。 [github_not_found]" => summary,
        _ => "没有可用的失败原因，请重新检测。",
    };
    (Some(display.to_string()), None)
}

fn changed() -> AppError {
    AppError::new("repository_changed", "仓库或检测结果已变化，请刷新后重试。")
}

fn active_repo(db: &Connection, id: &str) -> Result<RepoRecord, AppError> {
    load_repository(db, id)?
        .filter(|r| should_check_remote_repo(r, None))
        .ok_or_else(changed)
}

// An older reply must not affect a new binding or an already refreshed record,
// even when both point to the same commit.
fn ensure_current(db: &Connection, before: &RepoRecord) -> Result<RepoRecord, AppError> {
    let now = active_repo(db, &before.id)?;
    if before.owner != now.owner
        || before.repo != now.repo
        || before.ref_name != now.ref_name
        || before.created_at != now.created_at
        || before.account_epoch != now.account_epoch
        || before.github_account_id != now.github_account_id
        || before.remote_sha != now.remote_sha
        || before.last_checked != now.last_checked
    {
        return Err(changed());
    }
    Ok(now)
}

fn save_failure(db: &Connection, repo: &RepoRecord, error: &AppError) -> Result<(), AppError> {
    ensure_current(db, repo)?;
    let suggestion = suggested_branch(repo, error);
    let http = error.details.as_deref().filter(|d| {
        error.code == "github_error" && d.len() == 3 && d.bytes().all(|b| b.is_ascii_digit())
    });
    let message = match http {
        Some(status) => format!("{} (HTTP {status})", error.message),
        None => format!("{} [{}]", error.message, error.code),
    };
    let issue = serde_json::to_string(&CheckDiagnostic {
        message,
        suggested_ref: suggestion.map(str::to_owned),
    })
    .map_err(|_| AppError::new("repository_diagnostic", "检测结果保存失败。"))?;
    let updated = db.execute(
        "UPDATE repositories SET check_status='failed',backup_status='check-failed',
         error=?2, last_checked=?3, updated_at=?3, branch=COALESCE(?4,branch) WHERE id=?1",
        params![repo.id, issue, utc_now(), suggestion],
    )?;
    if updated != 1 {
        return Err(changed());
    }
    Ok(())
}

async fn read_head(state: &AppState, repo: &RepoRecord) -> Result<RemoteInfo, AppError> {
    let auth = state.github_auth_for_repo(repo);
    auth.usable()?;
    if auth.account_id != repo.github_account_id {
        return Err(changed());
    }
    let remote = fetch_remote_info(
        state.adapters.github.as_ref(),
        &repo.owner,
        &repo.repo,
        &repo.ref_name,
        auth.token(),
        auth.label(),
    )
    .await?;
    if remote.full_name != format!("{}/{}", repo.owner, repo.repo)
        || repo_id(&remote.owner, &remote.repo, &remote.resolved_ref) != repo.id
    {
        return Err(AppError::new(
            "repository_identity_changed",
            format!(
                "GitHub 返回的仓库为 {}，与跟踪记录不一致。请核对仓库是否已改名或转移。",
                remote.full_name
            ),
        ));
    }
    Ok(remote)
}

fn save_head(db: &Connection, repo: &RepoRecord, remote: &RemoteInfo) -> Result<(), AppError> {
    ensure_current(db, repo)?;
    if db.execute(
        "UPDATE repositories SET remote_sha=?2, branch=?3, last_checked=?4, updated_at=?4,
           check_status='success', error=NULL, backup_status=CASE
           WHEN last_backup_sha=?2 THEN 'backed-up-latest'
           WHEN last_backup_sha IS NULL OR last_backup_sha='' THEN 'never-backed-up'
           ELSE 'updated-not-backed-up' END
         WHERE id=?1 AND binding_invalid=0",
        params![repo.id, remote.sha, remote.default_branch, utc_now()],
    )? != 1
    {
        return Err(changed());
    }
    Ok(())
}

pub(super) async fn check_head(
    state: &AppState,
    repo: &RepoRecord,
) -> Result<(RemoteInfo, RepoRecord), AppError> {
    refresh_head(state, repo, true).await
}

async fn refresh_head(
    state: &AppState,
    repo: &RepoRecord,
    allow_switch: bool,
) -> Result<(RemoteInfo, RepoRecord), AppError> {
    let follow = {
        let db = state.db.lock().expect("db mutex poisoned");
        ensure_current(&db, repo)?;
        follows_default(&db, repo)?
    };
    let result = read_head(state, repo).await;
    if let Err(error) = &result {
        if let Some(branch) = suggested_branch(repo, error).filter(|_| allow_switch && follow) {
            let request = BranchSwitch {
                repo_id: repo.id.clone(),
                expected_ref: repo.ref_name.clone(),
                target_ref: branch.to_owned(),
            };
            let switched = switch_branch(state, repo, &request, true).await;
            if let Err(error) = &switched {
                save_failure(&state.db.lock().expect("db mutex poisoned"), repo, error)?;
            }
            return switched;
        }
    }
    let db = state.db.lock().expect("db mutex poisoned");
    let resolved = result.and_then(|remote| {
        save_head(&db, repo, &remote)?;
        // Capture the exact row this request produced before releasing the lock.
        Ok((remote, active_repo(&db, &repo.id)?))
    });
    if let Err(error) = &resolved {
        save_failure(&db, repo, error)?;
    }
    resolved
}

async fn scan(state: &AppState, repo: &RepoRecord) -> Result<Vec<UiRepository>, AppError> {
    // A later archive timeout must not turn a valid remote check into a failure.
    let (remote, snapshot) = refresh_head(state, repo, false).await?;
    let auth = state.github_auth_for_repo(&snapshot);
    auth.usable()?;
    if auth.account_id != snapshot.github_account_id {
        return Err(changed());
    }
    let zip = download_zip(
        state.adapters.github.as_ref(),
        &remote.owner,
        &remote.repo,
        &remote.sha,
        auth.token(),
        auth.label(),
    )
    .await?;
    let scans = scan_skills_from_zip(&zip, &remote.full_name)?;
    let plugins = scan_plugins_from_zip(&zip, &remote.full_name, &scans)?;
    let readme = readme_search_from_zip(&zip);
    let db = state.db.lock().expect("db mutex poisoned");
    let tx = db.unchecked_transaction()?;
    ensure_current(&tx, &snapshot)?;
    skill_fetch::check_binding(&tx, &snapshot, snapshot.account_epoch)?;
    save_repository_with_plugins(
        &tx,
        &remote,
        &scans,
        &plugins,
        auth.account_id.as_deref(),
        &readme,
    )?;
    record_success(
        &tx,
        "Scan repository",
        &repo.name,
        &format!(
            "{} @ {} · {} skills",
            repo.ref_name,
            remote.sha,
            scans.len()
        ),
    )?;
    let items = load_ui_repositories(&tx)?;
    tx.commit()?;
    Ok(items)
}

fn record_success(db: &Connection, kind: &str, name: &str, summary: &str) -> Result<(), AppError> {
    insert_task(
        db,
        TaskWrite {
            id: &unique_operation_id("repository"),
            kind,
            target: name,
            progress: "1 / 1",
            status: "success",
            summary,
            backup_dir: None,
            log: &[summary.to_owned()],
        },
    )
}

fn finish(
    state: &AppState,
    kind: &str,
    name: &str,
    result: Result<Vec<UiRepository>, AppError>,
) -> ApiResponse<Vec<UiRepository>> {
    match result {
        Ok(items) => ApiResponse::ok(items),
        Err(error) => {
            let db = state.db.lock().expect("db mutex poisoned");
            insert_failed_task(&db, "repository", kind, name, &error, vec![]);
            api_err(error)
        }
    }
}

#[tauri::command]
pub(crate) async fn scan_repository_contents(
    request: RepositoryContentRequest,
    state: State<'_, AppState>,
) -> CommandResult<Vec<UiRepository>> {
    let repo = match active_repo(
        &state.db.lock().expect("db mutex poisoned"),
        &request.repo_id,
    ) {
        Ok(repo) => repo,
        Err(error) => return Ok(api_err(error)),
    };
    let result = scan(&state, &repo).await;
    Ok(finish(&state, "Scan repository", &repo.name, result))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchSwitch {
    pub(crate) repo_id: String,
    pub(crate) expected_ref: String,
    pub(crate) target_ref: String,
}

fn verify_switch(
    db: &Connection,
    repo: &RepoRecord,
    request: &BranchSwitch,
    automatic: bool,
) -> Result<(), AppError> {
    let authorized = if automatic {
        follows_default(db, repo)?
    } else {
        diagnostic(repo).1.as_ref() == Some(&request.target_ref)
    };
    if request.expected_ref != repo.ref_name
        || !authorized
        || repo_id(&repo.owner, &repo.repo, &repo.ref_name) != repo.id
    {
        return Err(changed());
    }
    skill_fetch::check_binding(db, repo, repo.account_epoch)?;
    if load_repository(db, &repo_id(&repo.owner, &repo.repo, &request.target_ref))?.is_some() {
        return Err(AppError::new(
            "repository_branch_exists",
            "目标分支已有跟踪记录，未覆盖。请直接查看该记录。",
        ));
    }
    Ok(())
}

async fn switch_branch(
    state: &AppState,
    repo: &RepoRecord,
    request: &BranchSwitch,
    automatic: bool,
) -> Result<(RemoteInfo, RepoRecord), AppError> {
    {
        let db = state.db.lock().expect("db mutex poisoned");
        ensure_current(&db, repo)?;
        verify_switch(&db, repo, request, automatic)?;
    }
    // The historical error is a hint, never permission to follow a redirect.
    match read_head(state, repo).await {
        Err(error) if suggested_branch(repo, &error) == Some(request.target_ref.as_str()) => {}
        Err(error) if error.code != "ref_not_found" => return Err(error),
        _ => {
            return Err(AppError::new(
                "repository_branch_changed",
                "原分支已恢复或默认分支已变，请重新检测。",
            ))
        }
    }
    let auth = state.github_auth_for_repo(repo);
    auth.usable()?;
    if auth.account_id != repo.github_account_id {
        return Err(changed());
    }
    let target = github_transport::fetch_confirmed_default(
        state.adapters.github.as_ref(),
        &repo.owner,
        &repo.repo,
        &request.target_ref,
        auth.token(),
        auth.label(),
    )
    .await?;
    let db = state.db.lock().expect("db mutex poisoned");
    let tx = db.unchecked_transaction()?;
    let current = ensure_current(&tx, repo)?;
    verify_switch(&tx, &current, request, automatic)?;
    if current.backup_enabled != repo.backup_enabled {
        return Err(changed());
    }
    let now = utc_now();
    // Keep old IDs intact. Neither the snapshot nor scan evidence belongs to the new ref.
    if tx.execute(
        "UPDATE repositories SET check_status='archived',backup_enabled=0,error=NULL,
         backup_status=CASE WHEN last_backup_sha=remote_sha THEN 'backed-up-latest'
          WHEN last_backup_sha IS NULL THEN 'never-backed-up' ELSE 'updated-not-backed-up' END,
         updated_at=?2 WHERE id=?1",
        params![repo.id, now],
    )? != 1
    {
        return Err(changed());
    }
    // Archive an unresolved review with its original task; it must never be
    // possible to confirm it against the replacement branch.
    tx.execute(
        "UPDATE backup_jobs SET status='interrupted',completed_at=?2,
         summary='原分支已归档，更新冲突已失效。'
         WHERE status='waiting-user' AND id IN (
            SELECT c.task_id FROM skill_update_conflicts c JOIN skills s ON c.skill_id=s.id
            WHERE s.repo_id=?1 AND c.status='pending')",
        params![repo.id, now],
    )?;
    tx.execute(
        "UPDATE skill_update_conflicts SET status='stale',verification_state='stale',
         verified_local_hash=NULL,updated_at=?2,resolved_at=?2
         WHERE status='pending' AND skill_id IN (SELECT id FROM skills WHERE repo_id=?1)",
        params![repo.id, now],
    )?;
    tx.execute(
        "INSERT INTO repositories
        (id,name,owner,repo,ref_name,repo_type,remote_sha,last_checked,check_status,url,branch,
         github_account_id,canonical_name,created_at,updated_at,backup_enabled)
        VALUES (?1,?2,?3,?4,?5,'unknown',?6,?7,'success',?8,?5,?9,?2,?7,?7,?10)",
        params![
            repo_id(&repo.owner, &repo.repo, &target.resolved_ref),
            target.full_name,
            repo.owner,
            repo.repo,
            target.resolved_ref,
            target.sha,
            now,
            repo.url,
            repo.github_account_id,
            repo.backup_enabled
        ],
    )?;
    set_tracking(&tx, &target, "")?;
    record_success(
        &tx,
        "Switch repository branch",
        &repo.name,
        &format!(
            "{} → {} @ {}",
            repo.ref_name, target.resolved_ref, target.sha
        ),
    )?;
    let new = active_repo(
        &tx,
        &repo_id(&target.owner, &target.repo, &target.resolved_ref),
    )?;
    tx.commit()?;
    Ok((target, new))
}

#[tauri::command]
pub(crate) async fn switch_repository_branch(
    request: BranchSwitch,
    state: State<'_, AppState>,
) -> CommandResult<Vec<UiRepository>> {
    let repo = match active_repo(
        &state.db.lock().expect("db mutex poisoned"),
        &request.repo_id,
    ) {
        Ok(repo) => repo,
        Err(error) => return Ok(api_err(error)),
    };
    let result = switch_branch(&state, &repo, &request, false)
        .await
        .and_then(|_| load_ui_repositories(&state.db.lock().expect("db mutex poisoned")));
    Ok(finish(
        &state,
        "Switch repository branch",
        &repo.name,
        result,
    ))
}
