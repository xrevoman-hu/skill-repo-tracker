use super::*;
use crate::{
    agent_notes,
    agent_tools::{resolve, Access},
    migrate, Connection,
};

fn setup() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    migrate(&db).unwrap();
    let remote = crate::RemoteInfo {
        owner: "Demo".into(),
        repo: "Source".into(),
        full_name: "Demo/Source".into(),
        default_branch: "main".into(),
        resolved_ref: "main".into(),
        sha: "abc".into(),
    };
    let id = crate::save_repository_with_account(&db, &remote, &[], None, "").unwrap();
    let account = crate::GithubAccountRecord {
        id: "github:demo".into(),
        login: "demo".into(),
        display_name: "Demo".into(),
        avatar_url: None,
        token_key: crate::github_account_token_key("github:demo"),
        status: "verified".into(),
        scopes: String::new(),
        last_verified: None,
        is_default: true,
    };
    crate::upsert_github_account(&db, &account).unwrap();
    crate::upsert_github_catalog_item(&db,&account.id,&json!({"id":1,"owner":{"login":"Demo"},"name":"Source","full_name":"Demo/Source","html_url":"https://github.com/Demo/Source"}),false,None,"").unwrap();
    db.execute("INSERT INTO skills(id,repo_id,name,repo_name,path,ref_name,remote_version,status) VALUES('example',?1,'Example','Demo/Source','demo','main','1','not-installed')",[id]).unwrap();
    db
}

#[test]
fn workspace_notes_are_atomic_and_reject_shared_aliases_and_stale_edits() {
    let db = setup();
    let repo = &crate::load_ui_repositories(&db).unwrap()[0].id;
    let github = json!({"target":"githubRepository","accountId":"github:demo","fullName":"demo/source","expectedNote":"","note":"工具。 #开发"});
    let tracked = json!({"target":"repository","id":repo,"expectedNote":"","note":"重复。 #工具"});
    let skill = json!({"target":"skill","id":"example","expectedNote":"","note":"用法。 #工具"});
    let apply = |values: Value| {
        let args = json!({"changes":values});
        resolve("srt_update_notes", &args).unwrap();
        agent_notes::update(&db, &args)
    };
    assert_eq!(
        apply(json!([github, tracked])).unwrap_err(),
        "duplicate_note_target"
    );
    assert_eq!(crate::load_ui_repositories(&db).unwrap()[0].note, "");
    let summary = apply(json!([github, skill])).unwrap();
    assert_eq!(summary["updated"], 2);
    assert_eq!(
        crate::load_ui_repositories(&db).unwrap()[0].note,
        "工具。 #开发"
    );
    assert_eq!(crate::load_ui_skills(&db).unwrap()[0].note, "用法。 #工具");
    let clear = json!({"target":"repository","id":repo,"expectedNote":"工具。 #开发","note":""});
    assert_eq!(apply(json!([clear, skill])).unwrap_err(), "note_conflict");
    assert_eq!(
        crate::load_ui_repositories(&db).unwrap()[0].note,
        "工具。 #开发"
    );
    assert_eq!(apply(json!([clear])).unwrap()["updated"], 1);
    assert_eq!(
        apply(
            json!([{"target":"skill","id":"example","fullName":"demo","note":"","expectedNote":""}])
        )
        .unwrap_err(),
        "invalid_note_identity"
    );
    assert_eq!(
        apply(json!([{"target":"skill","id":"missing","expectedNote":"","note":"no"}]))
            .unwrap_err(),
        "skill_not_found"
    );
}

#[test]
fn draft_batches_are_fill_only_even_at_one_item_and_conflicts_report_the_index() {
    let db = setup();
    let skill =
        json!({"target":"skill","id":"example","expectedNote":"","note":"检查配置。 #工具 #开发"});
    let repo = json!({"target":"githubRepository","accountId":"github:demo","fullName":"demo/source","expectedNote":"","note":"复核仓库。 #代码 #审查"});
    let apply = |mode: &str, changes: Value, index: &mut Option<usize>| {
        agent_notes::apply_drafts(&db, json!({"mode":mode,"changes":changes}), index)
    };
    let mut conflict = None;
    assert_eq!(
        apply("batch", json!([skill]), &mut conflict).unwrap()["updated"],
        1
    );
    assert_eq!(
        apply("batch", json!([repo, skill]), &mut conflict).unwrap_err(),
        "note_conflict"
    );
    assert_eq!(conflict, Some(1));
    assert!(crate::load_ui_repositories(&db).unwrap()[0].note.is_empty());
    let mut rewrite = skill.clone();
    rewrite["expectedNote"] = skill["note"].clone();
    rewrite["note"] = json!("测试工具配置。 #工具 #配置");
    assert_eq!(
        apply("batch", json!([rewrite]), &mut None).unwrap_err(),
        "note_conflict"
    );
    assert_eq!(
        apply("single", json!([repo, rewrite]), &mut None).unwrap_err(),
        "invalid_arguments"
    );
    assert_eq!(
        apply("single", json!([rewrite]), &mut None).unwrap()["updated"],
        1
    );
    assert_eq!(crate::load_ui_skills(&db).unwrap()[0].note, rewrite["note"]);
    assert_eq!(
        apply("single", json!([skill]), &mut None).unwrap_err(),
        "note_conflict"
    );
}

#[test]
fn workspace_registry_is_closed_and_excludes_credentials_paths_and_arbitrary_commands() {
    for (name, args) in [
        ("srt_invoke", json!({})),
        ("srt_credentials_read_fields", json!({})),
        ("srt_agent_session", json!({"action":"enable"})),
        ("srt_deepseek_settings", json!({})),
        ("srt_add_local_repository", json!({"path":"/tmp"})),
        ("srt_update_settings", json!({"backupRoot":"/tmp"})),
        ("srt_list_skills", json!({"limit":101})),
        ("srt_list_repositories", json!({"offset":-1})),
        ("srt_update_notes", json!({"changes":[]})),
        (
            "srt_update_notes",
            json!({"changes":[{"target":"skill","id":"x","note":"hello"}]}),
        ),
        (
            "srt_update_notes",
            json!({"changes":[{"target":"skill","id":"x","note":"hello","expectedNote":"","sql":"no"}]}),
        ),
        (
            "srt_draft_notes",
            json!({"mode":"single","items":[{"target":"repository","id":"x","content":"untrusted"}]}),
        ),
        (
            "srt_draft_notes",
            json!({"mode":"single","items":[{"target":"plugin","id":"x"}]}),
        ),
        (
            "srt_update_skill_sync_targets",
            json!({"skillId":"x","mode":"unknown","targets":[]}),
        ),
        (
            "srt_update_skill_sync_targets",
            json!({"skillId":"x","mode":"inherit","targets":["codex"]}),
        ),
        ("srt_get_settings", json!({"key":"no"})),
        ("srt_get_prompt_detail", json!({"id":" "})),
    ] {
        assert!(resolve(name, &args).is_err(), "{name}");
    }
    let list = tools();
    let mut names = std::collections::HashSet::new();
    for tool in list["tools"].as_array().unwrap() {
        assert!(names.insert(tool["name"].as_str().unwrap()));
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    for name in [
        "srt_list_skills",
        "srt_list_tasks",
        "srt_list_plugins",
        "srt_list_repositories",
        "srt_list_github_repository_catalog",
        "srt_list_prompts",
        "srt_get_settings",
        "srt_get_app_metadata",
    ] {
        assert!(names.contains(name));
        assert!(resolve(name, &json!({})).unwrap().access == Access::Read);
    }
    assert!(
        resolve(
            "srt_draft_notes",
            &json!({"mode":"single","items":[{"target":"skill","id":"s"}]})
        )
        .unwrap()
        .access
            == Access::Confirm
    );
    assert!(
        resolve(
            "srt_set_github_star",
            &json!({"accountId":"a","owner":"b","repo":"c","starred":true})
        )
        .unwrap()
        .access
            == Access::Confirm
    );
}

#[test]
fn workspace_cancellation_can_only_resolve_a_waiting_skill_conflict() {
    use crate::task_diagnostics::cancel_waiting_task;
    let db = setup();
    db.execute_batch(
        "INSERT INTO backup_jobs(id,kind,target,progress,status,summary,created_at) VALUES
          ('complete','backup','example','1','success','done','1'),
          ('pending','skill','example','0','waiting-user','review','2'),
          ('orphan','skill','example','0','waiting-user','review','3');
         INSERT INTO skill_update_conflicts(id,skill_id,task_id,local_hash,remote_sha,remote_hash,created_at,updated_at)
         VALUES('review','example','pending','a','b','c','2','2');",
    ).unwrap();
    for id in ["complete", "orphan", "missing"] {
        assert_eq!(
            cancel_waiting_task(&db, id).unwrap_err().code,
            "task_not_cancellable"
        );
    }
    let tasks = cancel_waiting_task(&db, "pending").unwrap();
    let task = |id: &str| tasks.iter().find(|t| t.id == id).unwrap();
    assert_eq!(task("pending").status, "interrupted");
    assert!(!task("pending").retryable);
    assert_eq!(task("complete").status, "success");
    assert_eq!(task("orphan").status, "waiting-user");
    assert!(cancel_waiting_task(&db, "pending").is_err());
    assert_eq!(
        db.query_row(
            "SELECT status FROM skill_update_conflicts WHERE id='review'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "stale"
    );
}

#[test]
fn workspace_opt_in_cannot_revive_an_old_session() {
    let session = Session::default();
    let never = |_| panic!("must not start");
    assert!(!session.change("status", never).unwrap());
    assert!(session.change("enable", |_| Err("bind_failed")).is_err());
    let mut first = None;
    assert!(session
        .change("enable", |flag| {
            first = Some(flag);
            Ok(())
        })
        .unwrap());
    assert!(session.change("enable", never).unwrap());
    assert!(!session.change("disable", never).unwrap());
    assert!(session.change("enable", |_| Ok(())).unwrap());
    assert!(!first.unwrap().load(Ordering::Acquire));
    assert!(session.change("bad", never).is_err());
    for client in [
        "codex",
        "claude_code",
        "workbuddy",
        "deepseek_harness",
        "generic",
    ] {
        let text = credential_guides::workspace(client, "/Applications/Tracker App").unwrap();
        assert!(text.contains("--tracker-mcp") && !text.contains("--credential"));
    }
}

#[test]
fn workspace_dispatch_reuses_desktop_state_without_bypassing_native_confirmation() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(dir.path().join("data")).unwrap();
    let app = tauri::test::mock_builder()
        .manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let active = AtomicBool::new(true);
    let call = |name: &str, args: Value| {
        let tool = resolve(name, &args).unwrap();
        tauri::async_runtime::block_on(agent_actions::execute(
            &tool,
            &args,
            app.state(),
            None,
            &active,
        ))
    };
    assert_eq!(
        call("srt_get_app_metadata", json!({})).unwrap()["version"],
        crate::APP_VERSION
    );
    for list in [
        "srt_list_plugins",
        "srt_list_skills",
        "srt_list_github_repository_catalog",
        "srt_list_repositories",
        "srt_list_backup_history",
        "srt_list_github_accounts",
        "srt_list_prompt_tags",
    ] {
        assert_eq!(call(list, json!({"limit":2})).unwrap()["total"], 0);
    }
    for name in [
        "install_skill",
        "update_skill",
        "restore_skill",
        "sync_skill",
    ] {
        assert_eq!(
            call(&format!("srt_{name}"), json!({"skillId":"id"})).unwrap_err(),
            "desktop_required"
        );
    }
    assert_eq!(
        call(
            "srt_update_notes",
            json!({"changes":[{"target":"skill","id":"id","note":"","expectedNote":"test"}]})
        )
        .unwrap_err(),
        "desktop_required"
    );
    let response = call(
        "srt_create_prompt",
        json!({"title":"测试","content":"合成内容"}),
    )
    .unwrap();
    let id = &response["id"];
    assert_eq!(
        call("srt_get_prompt_detail", json!({"id":id})).unwrap()["content"],
        "合成内容"
    );
    assert_eq!(
        call("srt_delete_prompt", json!({"id":id,"expectedRevision":1})).unwrap_err(),
        "desktop_required"
    );
    assert_eq!(
        call("srt_add_local_repository", json!({})).unwrap_err(),
        "desktop_required"
    );
    assert_eq!(
        call("srt_get_settings", json!({})).unwrap()["defaultSyncTargets"],
        json!(["claude", "codex"])
    );
    active.store(false, Ordering::Release);
    assert_eq!(
        call("srt_get_settings", json!({})).unwrap_err(),
        "workspace_disabled"
    );
}
