//! Dispatch to the desktop's existing typed commands. No raw command or path forwarding.
use crate::{
    agent_notes,
    agent_tools::{Access, Tool},
    ApiResponse, AppState, CommandResult, SkillActionOutcome,
};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

type Output = Result<Value, String>;

fn parse<T: DeserializeOwned>(args: &Value) -> Result<T, String> {
    serde_json::from_value(args.clone()).map_err(|_| "invalid_arguments".into())
}

fn data<T: Serialize>(response: ApiResponse<T>) -> Result<T, String> {
    response.data.ok_or_else(|| {
        response
            .error
            .map_or_else(|| "command_failed".to_owned(), |e| e.code)
    })
}

fn result<T: Serialize>(response: CommandResult<T>) -> Result<T, String> {
    data(response.map_err(|_| "command_failed")?)
}

fn object(value: impl Serialize) -> Output {
    let value = serde_json::to_value(value).map_err(|_| "response_invalid")?;
    if value.is_object() {
        Ok(value)
    } else {
        Ok(json!({"value":value}))
    }
}

fn page<T: Serialize>(rows: Vec<T>, args: &Value) -> Output {
    let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(25) as usize;
    let mut items = Vec::new();
    let mut count = 0;
    for row in rows {
        let mut value = serde_json::to_value(row).map_err(|_| "response_invalid")?;
        if let Some(map) = value.as_object_mut() {
            for key in [
                "searchText",
                "readmeSearchText",
                "sourceExcerpt",
                "recognizedSkills",
                "recognizedPlugins",
                "linkedSkills",
                "plugins",
                "log",
            ] {
                map.remove(key);
            }
            if !query.is_empty()
                && !map
                    .values()
                    .filter_map(Value::as_str)
                    .any(|v| v.to_lowercase().contains(&query))
            {
                continue;
            }
        }
        if count >= offset && items.len() < limit {
            items.push(value);
        }
        count += 1;
    }
    let next = offset + items.len();
    Ok(json!({"items":items,"total":count,"nextOffset":(next<count).then_some(next)}))
}

fn changed<T>(items: Vec<T>) -> Output {
    Ok(
        json!({"totalAfter":items.len(),"verification":"This is the list size, not a success count. Check srt_list_tasks and the updated records for failures or partial results. Reload app data in Settings to refresh the desktop."}),
    )
}

fn skill_result(outcome: SkillActionOutcome) -> Output {
    match outcome {
        SkillActionOutcome::Updated { skills } => changed(skills),
        SkillActionOutcome::Conflict { conflict, .. } => {
            Ok(json!({"completed":false,"conflict":conflict}))
        }
    }
}

fn live(flag: &AtomicBool) -> Result<(), String> {
    if flag.load(Ordering::Acquire) {
        Ok(())
    } else {
        Err("workspace_disabled".into())
    }
}

// Keep native UI effects separate from the shared consent and session checks.
pub(super) trait Desktop {
    fn handle(&self) -> Option<&AppHandle>;
    fn ask(&self, message: String) -> Result<bool, &'static str>;
}

impl Desktop for AppHandle {
    fn handle(&self) -> Option<&AppHandle> {
        Some(self)
    }

    fn ask(&self, message: String) -> Result<bool, &'static str> {
        Ok(self
            .dialog()
            .message(message)
            .title("Skill Repo Tracker · 确认 Agent 操作")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "允许此次操作".into(),
                "取消".into(),
            ))
            .blocking_show())
    }
}

fn confirm(app: &dyn Desktop, tool: &Tool, args: &Value, flag: &AtomicBool) -> Result<(), String> {
    let warning=match tool.name{
        "install_skill"|"update_skill"|"restore_skill"|"sync_skill"|"sync_installed_skills"|"update_skill_sync_targets"|"confirm_skill_update_conflict"=>"将写入技能目录，可能覆盖或清理已登记的工具副本。",
        "update_notes"=>"将清空下列对象的备注。请核对后允许整批写入。",
        "cancel_task"=>"将中止等待确认的更新，保留本地文件。",
        "draft_notes"=>"将向 DeepSeek 官方 API 发送写作提示词及所列对象的名称、描述和部分索引正文。同源仓库优先使用 GitHub 材料，可能包含私人信息并产生费用。只生成候选备注。",
        "export_prompt_markdown"|"export_prompts_zip"|"export_migration_package"=>"将导出明文资料，可能包含私人信息或粘贴的秘密。请确认内容和保存位置。",
        "import_prompts_zip"|"import_migration_package"=>"将把所选文件合并到当前工作区。请核对冲突数量及处理方式。",
        "remove_repository"|"delete_skill"|"delete_prompt"|"delete_prompt_tag"|"merge_prompt_tags"=>"将移除或合并数据。请核对对象。",
        "set_github_star"=>"将更改 GitHub 上的 Star 状态。",
        "retry_task"=>"将按保存的原参数重试任务，可能变更文件。",
        "open_url"|"open_external_url"=>"将使用系统浏览器打开链接。",
        _=>"将更改工作区或本机文件。请核对下方操作。",
    };
    let details = args.to_string();
    if details.chars().count() > 2000 {
        return Err("confirmation_too_large".into());
    }
    live(flag)?;
    let accepted = app.ask(format!("{warning}\n\nsrt_{}\n{details}", tool.name))?;
    if !accepted {
        return Err("user_cancelled".into());
    }
    live(flag)
}

async fn import(
    app: &AppHandle,
    state: State<'_, AppState>,
    tool: &Tool,
    args: &Value,
    flag: &AtomicBool,
) -> Output {
    let strategy = &args["conflictStrategy"];
    if tool.name == "import_prompts_zip" {
        let p = result(crate::preview_prompts_zip_import(app.clone(), state.clone()).await)?;
        if p.cancelled {
            return Err("user_cancelled".into());
        }
        if !p.valid {
            return Err("invalid_preview".into());
        }
        confirm(
            app,
            tool,
            &json!({"file":p.file_name,"prompts":p.prompts,"conflicts":p.conflicting_prompts,"strategy":strategy}),
            flag,
        )?;
        let request = crate::prompt_zip::PromptZipImportRequest {
            path: p.path.ok_or("invalid_preview")?,
            sha256: p.sha256.ok_or("invalid_preview")?,
            size_bytes: p.size_bytes,
            expected_library_revision: p.expected_library_revision,
            conflict_strategy: parse(strategy)?,
        };
        object(result(crate::import_prompts_zip(request, state).await)?)
    } else {
        let p = result(crate::preview_prompt_migration_package(app.clone(), state.clone()).await)?;
        if p.cancelled {
            return Err("user_cancelled".into());
        }
        if !p.valid {
            return Err("invalid_preview".into());
        }
        confirm(
            app,
            tool,
            &json!({"file":p.path,"prompts":p.prompts,"conflicts":p.different_conflict_count,"strategy":strategy}),
            flag,
        )?;
        let request = crate::ImportMigrationRequest {
            path: p.path.ok_or("invalid_preview")?,
            expected_package_sha256: p.package_sha256.ok_or("invalid_preview")?,
            expected_package_size_bytes: p.package_size_bytes,
            conflict_strategy: parse(strategy)?,
        };
        object(result(
            crate::import_migration_package(state, request).await,
        )?)
    }
}

pub(super) async fn execute(
    tool: &Tool,
    args: &Value,
    state: State<'_, AppState>,
    app: &dyn Desktop,
    flag: &AtomicBool,
) -> Output {
    let desktop = || app.handle().ok_or("desktop_required");
    live(flag)?;
    if matches!(tool.name, "import_migration_package" | "import_prompts_zip") {
        return import(desktop()?, state, tool, args, flag).await;
    }
    if tool.name == "update_notes" {
        let clear: Vec<_> = args["changes"]
            .as_array()
            .ok_or("invalid_arguments")?
            .iter()
            .filter(|item| {
                item["note"].as_str().is_some_and(|s| s.trim().is_empty())
                    && item["expectedNote"] != ""
            })
            .map(|item| {
                let mut identity = item.clone();
                if let Some(map) = identity.as_object_mut() {
                    map.remove("expectedNote");
                    map.remove("note");
                }
                identity
            })
            .collect();
        if !clear.is_empty() {
            confirm(app, tool, &json!({"clear":clear}), flag)?;
        }
    }
    if tool.access == Access::Confirm {
        confirm(app, tool, args, flag)?;
    }
    match tool.name {
        "list_repositories" => page(data(crate::list_repositories(state))?, args),
        "list_github_repository_catalog" => page(
            data(crate::list_github_repository_catalog(parse(args)?, state))?,
            args,
        ),
        "list_skills" => page(data(crate::list_skills(state))?, args),
        "list_plugins" => page(data(crate::list_plugins(state))?, args),
        "draft_notes" => object(
            crate::deepseek::generate(&state, parse(args)?)
                .await
                .map_err(|e| e.code)?,
        ),
        "update_notes" => {
            let db = state.db.lock().map_err(|_| "workspace_unavailable")?;
            live(flag)?;
            agent_notes::update(&db, args)
        }
        "get_skill_detail" => object(result(crate::get_skill_detail(parse(args)?, state).await)?),
        "get_plugin_detail" => object(result(crate::get_plugin_detail(parse(args)?, state))?),
        "get_repository_readme" => object(result(
            crate::get_repository_readme(parse(args)?, state).await,
        )?),
        "get_github_preview" => object(result(
            crate::get_github_preview(parse(args)?, state).await,
        )?),
        "list_github_accounts" => page(data(crate::list_github_accounts(state))?, args),
        "validate_github_account" => object(result(
            crate::validate_github_account(parse(args)?, state).await,
        )?),
        "refresh_github_repositories" => changed(result(
            crate::refresh_github_repositories(parse(args)?, state).await,
        )?),
        "set_github_star" => changed(result(crate::set_github_star(parse(args)?, state).await)?),
        "add_repository_from_github" => changed(result(
            crate::add_repository_from_github(parse(args)?, state).await,
        )?),
        "add_repository" => changed(result(crate::add_repository(parse(args)?, state).await)?),
        "check_repositories" => changed(result(
            crate::check_repositories(parse(args)?, state).await,
        )?),
        "update_repository_backup_enabled" => object(data(
            crate::repository_backups::update_repository_backup_enabled(parse(args)?, state),
        )?),
        "backup_repositories" => {
            let repo_ids: Option<Vec<String>> = parse(&args["repoIds"])?;
            if repo_ids.as_ref().is_some_and(Vec::is_empty) {
                return Err("invalid_arguments".into());
            }
            let mode = if repo_ids.is_some() {
                "selected"
            } else {
                "updated"
            }
            .into();
            let tasks = result(
                crate::repository_backups::backup_repositories(
                    crate::BackupRepositoriesRequest { mode, repo_ids },
                    state,
                )
                .await,
            )?;
            page(tasks, &json!({"limit":5}))
        }
        "remove_repository" => changed(data(crate::remove_repository(parse(&args["id"])?, state))?),
        "list_backup_history" => page(data(crate::list_backup_history(state))?, args),
        "open_backup_folder" => object(data(crate::open_backup_folder(parse(args)?, state))?),
        "scan_local_skills" => changed(data(crate::scan_local_skills(
            crate::ScanLocalSkillsRequest { root: None },
            state,
        ))?),
        "install_skill" => skill_result(result(crate::install_skill(parse(args)?, state).await)?),
        "update_skill" => skill_result(result(crate::update_skill(parse(args)?, state).await)?),
        "get_skill_update_conflict" => {
            object(data(crate::get_skill_update_conflict(parse(args)?, state))?)
        }
        "verify_skill_update_conflict" => object(result(
            crate::verify_skill_update_conflict(parse(args)?, state).await,
        )?),
        "confirm_skill_update_conflict" => skill_result(result(
            crate::confirm_skill_update_conflict(parse(args)?, state).await,
        )?),
        "open_skill_folder" => object(data(crate::open_skill_folder(parse(args)?, state))?),
        "delete_skill" => changed(data(crate::delete_skill(
            crate::DeleteSkillRequest {
                skill_id: parse(&args["skillId"])?,
                mode: "backup_then_remove".into(),
            },
            state,
        ))?),
        "restore_skill" => changed(data(crate::restore_skill(parse(args)?, state))?),
        "sync_skill" => changed(data(crate::sync_skill(parse(args)?, state))?),
        "sync_installed_skills" => changed(data(crate::apply_skill_settings(None, state))?),
        "update_skill_sync_targets" => {
            changed(data(crate::update_skill_sync_targets(parse(args)?, state))?)
        }
        "list_tasks" => page(data(crate::list_tasks(state))?, args),
        "copy_task_summary" => object(data(crate::copy_task_summary(parse(args)?, state))?),
        "retry_task" => page(
            result(crate::retry_task(parse(args)?, state).await)?,
            &json!({"limit":5}),
        ),
        "cancel_task" => changed(data(crate::cancel_task(parse(args)?, state))?),
        "list_prompts" => object(result(crate::list_prompts(parse(args)?, state).await)?),
        "get_prompt_detail" => object(data(crate::get_prompt_detail(parse(args)?, state))?),
        "create_prompt" => object(data(crate::create_prompt(parse(args)?, state))?),
        "update_prompt" => object(data(crate::update_prompt(parse(args)?, state))?),
        "delete_prompt" => object(data(crate::delete_prompt(parse(args)?, state))?),
        "set_prompt_pinned" => object(data(crate::set_prompt_pinned(parse(args)?, state))?),
        "reorder_prompt" => object(data(crate::reorder_prompt(parse(args)?, state))?),
        "list_prompt_tags" => page(data(crate::list_prompt_tags(state))?, args),
        "create_prompt_tag" => object(data(crate::create_prompt_tag(parse(args)?, state))?),
        "rename_prompt_tag" => object(data(crate::rename_prompt_tag(parse(args)?, state))?),
        "merge_prompt_tags" => object(data(crate::merge_prompt_tags(parse(args)?, state))?),
        "delete_prompt_tag" => object(data(crate::delete_prompt_tag(parse(args)?, state))?),
        "export_prompt_markdown" => object(result(
            crate::export_prompt_markdown(parse(args)?, desktop()?.clone(), state).await,
        )?),
        "export_prompts_zip" => {
            let selection = crate::prompts::PromptSelection::Explicit {
                ids: parse(&args["ids"])?,
            };
            object(result(
                crate::export_prompts_zip(
                    crate::PromptExportSelectionRequest { selection },
                    desktop()?.clone(),
                    state,
                )
                .await,
            )?)
        }
        "export_migration_package" => object(result(
            crate::export_migration_package(desktop()?.clone(), state, parse(args)?).await,
        )?),
        "get_settings" => object(data(crate::get_settings(state))?),
        "update_settings" => object(data(crate::save_settings(parse(args)?, None, state))?),
        "add_local_repository" | "choose_directory" => {
            if tool.name == "choose_directory"
                && !matches!(
                    args["kind"].as_str(),
                    Some("backupRoot" | "skillLibraryRoot")
                )
            {
                return Err("invalid_arguments".into());
            }
            let path = data(crate::pick_directory(desktop()?.clone(), None).await)?
                .ok_or("user_cancelled")?;
            live(flag)?;
            if tool.name == "add_local_repository" {
                changed(data(crate::add_local_repository(
                    crate::LocalRepositoryRequest { path },
                    state,
                ))?)
            } else {
                let mut changes = json!({});
                changes[args["kind"].as_str().ok_or("invalid_arguments")?] = json!(path);
                object(data(crate::save_settings(parse(&changes)?, None, state))?)
            }
        }
        "get_app_metadata" => object(data(crate::get_app_metadata())?),
        "check_app_update" => object(result(crate::check_app_update(state).await)?),
        "list_system_browsers" => page(data(crate::list_system_browsers())?, args),
        "open_url" => {
            let browser_id: Option<String> = parse(&args["browserId"])?;
            let mode = if browser_id.is_some() {
                "browserApp"
            } else {
                "systemDefault"
            }
            .into();
            object(data(crate::open_url(
                crate::OpenUrlRequest {
                    url: parse(&args["url"])?,
                    browser_id,
                    mode,
                },
                desktop()?.clone(),
            ))?)
        }
        "open_external_url" => object(data(crate::open_external_url(parse(args)?))?),
        _ => Err("unknown_tool".into()),
    }
}
