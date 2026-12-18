use super::*;
use crate::{
    adapters, agent_notes,
    agent_tools::{resolve, Access},
    migrate, Connection,
};

fn setup() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    migrate(&db).unwrap();
    seed_catalog(&db);
    db
}

fn seed_catalog(db: &Connection) {
    let remote = crate::RemoteInfo {
        owner: "Demo".into(),
        repo: "Source".into(),
        full_name: "Demo/Source".into(),
        default_branch: "main".into(),
        resolved_ref: "main".into(),
        sha: "abc".into(),
    };
    let id = crate::save_repository_with_account(db, &remote, &[], None, "").unwrap();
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
    crate::upsert_github_account(db, &account).unwrap();
    crate::upsert_github_catalog_item(db,&account.id,&json!({"id":1,"owner":{"login":"Demo"},"name":"Source","full_name":"Demo/Source","html_url":"https://github.com/Demo/Source"}),false,None,"").unwrap();
    db.execute("INSERT INTO skills(id,repo_id,name,repo_name,path,ref_name,remote_version,status) VALUES('example',?1,'Example','Demo/Source','demo','main','1','not-installed')",[id]).unwrap();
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

fn seed_tasks(db: &Connection) {
    db.execute_batch(
        "INSERT INTO backup_jobs(id,kind,target,progress,status,summary,created_at) VALUES
          ('complete','backup','example','1','success','done','1'),
          ('pending','skill','example','0','waiting-user','review','2'),
          ('orphan','skill','example','0','waiting-user','review','3');
         INSERT INTO task_logs(task_id,line_no,line) VALUES('pending',0,'diagnostic-only');
         INSERT INTO skill_update_conflicts(id,skill_id,task_id,local_hash,remote_sha,remote_hash,created_at,updated_at)
         VALUES('review','example','pending','a','b','c','2','2');",
    ).unwrap();
}

#[test]
fn workspace_cancellation_can_only_resolve_a_waiting_skill_conflict() {
    use crate::task_diagnostics::cancel_waiting_task;
    let db = setup();
    seed_tasks(&db);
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
    assert_eq!(session.change("guide", never), Err("invalid_arguments"));
    assert!(session.change("status", never).unwrap());
}

struct Offline;

impl adapters::CredentialStore for Offline {
    fn get(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set(&self, _: &str, _: &str, _: &str) -> Result<(), String> {
        panic!("workspace must not store credentials")
    }
    fn delete(&self, _: &str, _: &str) -> Result<(), String> {
        panic!("workspace must not remove credentials")
    }
}

impl adapters::GithubHttpAdapter for Offline {
    fn execute(&self, request: reqwest::Request) -> adapters::GithubHttpFuture<'_> {
        assert!(request.url().path().ends_with("/releases/latest"));
        assert!(!request.headers().contains_key("authorization"));
        Box::pin(async {
            Ok(adapters::GithubHttpResponse {
                status: 404,
                headers: Default::default(),
                body: Ok(Vec::new()),
            })
        })
    }
}

struct Dialog<'a>(&'a dyn Fn(&str) -> Result<bool, &'static str>);

impl agent_actions::Desktop for Dialog<'_> {
    fn handle(&self) -> Option<&AppHandle> {
        None
    }
    fn ask(&self, message: String) -> Result<bool, &'static str> {
        (self.0)(&message)
    }
}

struct Workspace {
    app: tauri::App<tauri::test::MockRuntime>,
    active: AtomicBool,
    dir: tempfile::TempDir,
}

impl Workspace {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new_with_adapters(
            dir.path().join("data"),
            adapters::AppAdapters {
                credentials: Arc::new(Offline),
                github: Arc::new(Offline),
                filesystem: Arc::new(adapters::SystemFilesystem),
            },
        )
        .unwrap();
        {
            let db = state.db.lock().unwrap();
            for (key, folder) in [
                ("backup_root", "backups"),
                ("skills_root", "skills"),
                ("skill_library_root", "skills"),
            ] {
                let root = dir.path().join(folder);
                std::fs::create_dir_all(&root).unwrap();
                crate::set_setting(&db, key, crate::path_string(&root)).unwrap();
            }
        }
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        Self {
            app,
            active: AtomicBool::new(true),
            dir,
        }
    }

    fn catalog() -> Self {
        let workspace = Self::new();
        seed_catalog(&workspace.app.state::<AppState>().db.lock().unwrap());
        workspace
    }

    fn request(
        &self,
        name: &str,
        args: Value,
        ask: &dyn Fn(&str) -> Result<bool, &'static str>,
    ) -> Result<Value, String> {
        let mut response = dispatch_request(
            self.app.state(),
            &Dialog(ask),
            &self.active,
            &json!({"name":name, "arguments":args}),
        );
        if let Some(error) = response["error"].as_str() {
            assert!(response.get("result").is_none());
            return Err(error.to_owned());
        }
        assert!(response["result"].is_object(), "{name}: {response}");
        Ok(response["result"].take())
    }

    fn call(&self, name: &str, args: Value) -> Result<Value, String> {
        self.request(name, args, &|_| Err("desktop_required"))
    }

    fn fails(&self, name: &str, args: Value, error: &str) {
        assert_eq!(self.call(name, args).unwrap_err(), error, "{name}");
    }

    fn approve(&self, name: &str, args: Value) -> Result<Value, String> {
        let asked = std::cell::Cell::new(false);
        let response = self.request(name, args, &|message| {
            assert_eq!(message.lines().nth(2), Some(name));
            assert!(!asked.replace(true));
            Ok(true)
        });
        assert!(asked.get(), "missing confirmation for {name}");
        response
    }
}

#[test]
fn workspace_dispatch_reuses_desktop_state_without_bypassing_native_confirmation() {
    let workspace = Workspace::new();
    let call = |name: &str, args| workspace.call(name, args);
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
    let blocked = |name: &str, args| workspace.fails(name, args, "desktop_required");
    for name in ["install", "update", "restore", "sync"] {
        blocked(&format!("srt_{name}_skill"), json!({"skillId":"id"}));
    }
    blocked(
        "srt_update_notes",
        json!({"changes":[{"target":"skill","id":"id","note":"","expectedNote":"test"}]}),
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
    blocked("srt_delete_prompt", json!({"id":id,"expectedRevision":1}));
    blocked("srt_add_local_repository", json!({}));
    assert_eq!(
        call("srt_get_settings", json!({})).unwrap()["defaultSyncTargets"],
        json!(["claude", "codex"])
    );
    workspace.fails("srt_unknown", json!({}), "unknown_tool");
    workspace.fails(
        "srt_update_settings",
        json!({"backupRoot":"untrusted"}),
        "invalid_arguments",
    );
    workspace.active.store(false, Ordering::Release);
    workspace.fails("srt_get_settings", json!({}), "workspace_disabled");
}

#[test]
fn dispatch_shares_notes_and_rechecks_access_after_confirmation() {
    let ws = Workspace::catalog();
    let catalog = "srt_list_github_repository_catalog";
    let github = || {
        ws.call(catalog, json!({"accountId":"github:demo"}))
            .unwrap()
    };
    let repo = || {
        ws.call("srt_list_repositories", json!({"query":" SOURCE "}))
            .unwrap()
    };
    let note = "分析源码。 #开发";
    let write = json!({"changes":[{"target":"githubRepository","accountId":"github:demo","fullName":"Demo/Source","expectedNote":"","note":note}]});
    assert_eq!(
        ws.call("srt_update_notes", write.clone()).unwrap()["updated"],
        1
    );
    ws.fails("srt_update_notes", write, "note_conflict");
    let repositories = repo();
    let tracked = &repositories["items"][0];
    assert_eq!(tracked["note"], note);
    for key in ["readmeSearchText", "recognizedSkills", "recognizedPlugins"] {
        assert!(tracked.get(key).is_none());
    }
    let clear = json!({"changes":[{"target":"repository","id":tracked["id"],"expectedNote":note,"note":""}]});
    let cancelled = ws.request("srt_update_notes", clear.clone(), &|message| {
        assert!(message.contains("清空"));
        assert!(message.contains(tracked["id"].as_str().unwrap()));
        assert!(!message.contains(note) && !message.contains("expectedNote"));
        Ok(false)
    });
    assert_eq!(cancelled.unwrap_err(), "user_cancelled");
    assert_eq!(github()["items"][0]["note"], note);
    let old_session = AtomicBool::new(true);
    let revoked = dispatch_request(
        ws.app.state(),
        &Dialog(&|_| {
            old_session.store(false, Ordering::Release);
            Ok(true)
        }),
        &old_session,
        &json!({"name":"srt_update_notes","arguments":clear}),
    );
    assert_eq!(revoked, json!({"error":"workspace_disabled"}));
    assert_eq!(repo()["items"][0]["note"], note);
    assert_eq!(ws.approve("srt_update_notes", clear).unwrap()["updated"], 1);
    assert_eq!(github()["items"][0]["note"], "");
}

#[test]
fn task_pages_filter_before_slicing_and_return_logs_only_on_request() {
    let ws = Workspace::catalog();
    seed_tasks(&ws.app.state::<AppState>().db.lock().unwrap());
    let page = |offset| {
        let args = json!({"query":" REVIEW ","limit":1,"offset":offset});
        ws.call("srt_list_tasks", args).unwrap()
    };
    let first = page(0);
    assert_eq!(first["total"], 2);
    assert_eq!(first["nextOffset"], 1);
    assert_eq!(first["items"][0]["id"], "orphan");
    let last = page(1);
    assert!(last["nextOffset"].is_null());
    assert_eq!(last["items"][0]["id"], "pending");
    assert!(last["items"][0].get("log").is_none());
    assert_eq!(
        ws.call("srt_list_tasks", json!({"query":"diagnostic-only"}))
            .unwrap()["total"],
        0
    );
    let task = json!({"taskId":"pending"});
    let report = ws.call("srt_copy_task_summary", task.clone()).unwrap();
    assert!(report["value"]
        .as_str()
        .unwrap()
        .contains("diagnostic-only"));
    let summary = ws.approve("srt_cancel_task", task.clone()).unwrap();
    assert!(summary["verification"]
        .as_str()
        .unwrap()
        .contains("srt_list_tasks"));
    let changed = ws
        .call("srt_list_tasks", json!({"query":"interrupted"}))
        .unwrap();
    assert_eq!(changed["items"][0]["id"], "pending");
    assert_eq!(
        ws.approve("srt_cancel_task", task).unwrap_err(),
        "task_not_cancellable"
    );
    assert_eq!(
        ws.approve("srt_retry_task", json!({"taskId":"missing"}))
            .unwrap_err(),
        "task_not_found"
    );
}

#[test]
fn workspace_repository_commands_respect_backup_preferences_and_missing_credentials() {
    let ws = Workspace::catalog();
    let list = ws.call("srt_list_repositories", json!({})).unwrap();
    let id = &list["items"][0]["id"];
    let disable = json!({"repoId":id,"backupEnabled":false});
    let updated = ws
        .call("srt_update_repository_backup_enabled", disable)
        .unwrap();
    assert_eq!(updated["backupEnabled"], false);
    ws.fails(
        "srt_backup_repositories",
        json!({"repoIds":[]}),
        "invalid_arguments",
    );
    for args in [json!({}), json!({"repoIds":[id]})] {
        assert_eq!(
            ws.call("srt_backup_repositories", args).unwrap()["total"],
            0
        );
    }
    let changed = ws
        .call("srt_check_repositories", json!({"repoIds":["absent"]}))
        .unwrap();
    assert_eq!(changed["totalAfter"], 1);
    let accounts = ws.call("srt_list_github_accounts", json!({})).unwrap();
    assert_eq!(accounts["items"][0]["id"], "github:demo");
    assert!(accounts["items"][0].get("tokenKey").is_none());
    let account = json!({"accountId":"github:demo"});
    let missing = "github_token_keychain_missing";
    ws.fails("srt_validate_github_account", account.clone(), missing);
    ws.fails("srt_refresh_github_repositories", account, missing);
    let source = json!({"accountId":"github:demo","owner":"Demo","repo":"Source"});
    ws.fails("srt_add_repository_from_github", source, missing);
    ws.fails(
        "srt_add_repository",
        json!({"url":"bad"}),
        "invalid_repository",
    );
    ws.fails(
        "srt_get_github_preview",
        json!({"url":"file:///invalid"}),
        "invalid_url",
    );
    ws.fails(
        "srt_get_repository_readme",
        json!({"repoId":"absent"}),
        "repository_not_found",
    );
    ws.fails(
        "srt_get_plugin_detail",
        json!({"pluginId":"absent"}),
        "plugin_not_found",
    );
    ws.fails("srt_check_app_update", json!({}), "github_release_error");
    let star = json!({"accountId":"github:demo","owner":"Demo","repo":"Source","starred":true});
    assert_eq!(
        ws.approve("srt_set_github_star", star).unwrap_err(),
        missing
    );
    assert_eq!(
        ws.approve("srt_remove_repository", json!({"id":id}))
            .unwrap()["totalAfter"],
        0
    );
}

#[test]
fn skill_routes_keep_search_content_out_of_lists_and_validate_lifecycle_transitions() {
    let ws = Workspace::catalog();
    let folder = ws.dir.path().join("skills/local-example");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(
        folder.join("SKILL.md"),
        "---\nname: local-example\ndescription: Local fixture\n---\nprivate-body",
    )
    .unwrap();
    assert_eq!(
        ws.call("srt_scan_local_skills", json!({})).unwrap()["totalAfter"],
        2
    );
    let local = ws
        .call("srt_list_skills", json!({"query":"local-example"}))
        .unwrap();
    let skill = &local["items"][0];
    assert!(skill.get("searchText").is_none());
    let detail = ws
        .call("srt_get_skill_detail", json!({"skillId":skill["id"]}))
        .unwrap();
    assert!(detail["skillMd"].as_str().unwrap().contains("private-body"));
    let targets = json!({"skillId":"example","mode":"custom","targets":[]});
    assert_eq!(
        ws.approve("srt_update_skill_sync_targets", targets)
            .unwrap()["totalAfter"],
        2
    );
    let remote = ws
        .call("srt_list_skills", json!({"query":"Demo/Source"}))
        .unwrap();
    assert_eq!(remote["items"][0]["syncTargetsMode"], "custom");
    let id = json!({"skillId":"example"});
    for (name, args, code) in [
        ("srt_delete_skill", id.clone(), "skill_not_installed"),
        ("srt_sync_skill", id.clone(), "skill_not_installed"),
        ("srt_restore_skill", id.clone(), "skill_not_deleted"),
        ("srt_update_skill", id.clone(), "skill_not_installed"),
        (
            "srt_install_skill",
            json!({"skillId":"missing"}),
            "skill_not_found",
        ),
        (
            "srt_confirm_skill_update_conflict",
            json!({"conflictId":"missing"}),
            "skill_update_conflict_not_found",
        ),
    ] {
        assert_eq!(ws.approve(name, args).unwrap_err(), code, "{name}");
    }
    let absent = "skill_update_conflict_not_found";
    ws.fails("srt_get_skill_update_conflict", id, absent);
    ws.fails(
        "srt_verify_skill_update_conflict",
        json!({"conflictId":"missing"}),
        absent,
    );
}

#[test]
fn workspace_prompt_edits_preserve_revision_and_tag_contracts() {
    let ws = Workspace::new();
    let run = |name: &str, args| ws.call(name, args).unwrap();
    let tag = run("srt_create_prompt_tag", json!({"name":"原标签"}));
    let renamed = run(
        "srt_rename_prompt_tag",
        json!({"tagId":tag["id"],"name":"示例"}),
    );
    assert_eq!(renamed["name"], "示例");
    let target = run("srt_create_prompt_tag", json!({"name":"最终标签"}));
    let created = run(
        "srt_create_prompt",
        json!({"title":"编写备注","content":"初稿"}),
    );
    let id = &created["id"];
    let edit = json!({"id":id,"title":"编写备注","content":"中文说明","expectedRevision":created["revision"],"tagIds":[tag["id"]]});
    let updated = run("srt_update_prompt", edit.clone());
    assert_eq!(updated["content"], "中文说明");
    ws.fails("srt_update_prompt", edit, "prompt_revision_conflict");
    let page = run(
        "srt_list_prompts",
        json!({"tagIds":[tag["id"]],"tagMode":"all"}),
    );
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["id"], *id);
    assert!(page["items"][0].get("content").is_none());
    let pinned = run(
        "srt_set_prompt_pinned",
        json!({"id":id,"pinned":true,"expectedRevision":updated["revision"]}),
    );
    assert_eq!(pinned["pinned"], true);
    let reorder = json!({"id":id,"expectedRevision":pinned["revision"],"expectedLibraryRevision":page["libraryRevision"],"boundary":"first"});
    ws.fails("srt_reorder_prompt", reorder, "prompt_reorder_drift");
    let merge = json!({"sourceTagId":tag["id"],"targetTagId":target["id"]});
    assert_eq!(
        ws.approve("srt_merge_prompt_tags", merge).unwrap()["promptCount"],
        1
    );
    let tags = run("srt_list_prompt_tags", json!({}));
    assert_eq!(tags["total"], 1);
    assert_eq!(tags["items"][0]["id"], target["id"]);
    assert_eq!(
        ws.approve("srt_delete_prompt_tag", json!({"tagId":target["id"]}))
            .unwrap(),
        json!({"value":null})
    );
    let current = run("srt_get_prompt_detail", json!({"id":id}));
    assert_eq!(current["tags"], json!([]));
    assert_eq!(
        ws.approve(
            "srt_delete_prompt",
            json!({"id":id,"expectedRevision":current["revision"]})
        )
        .unwrap(),
        json!({"value":null})
    );
    ws.fails(
        "srt_get_prompt_detail",
        json!({"id":id}),
        "prompt_not_found",
    );
    ws.fails(
        "srt_list_prompts",
        json!({"sort":"bogus"}),
        "invalid_arguments",
    );
}

#[test]
fn settings_and_external_actions_require_specific_consent_and_native_pickers() {
    let ws = Workspace::new();
    let prefs =
        json!({"defaultSyncTargets":["antigravity"],"autoCheckInterval":1,"syncBackupKeep":77});
    let saved = ws.approve("srt_update_settings", prefs).unwrap();
    assert_eq!(saved["autoCheckInterval"], 15);
    assert_eq!(saved["syncBackupKeep"], 50);
    assert_eq!(
        ws.call("srt_get_settings", json!({})).unwrap()["defaultSyncTargets"],
        json!(["antigravity"])
    );
    let draft = json!({"mode":"single","items":[{"target":"skill","id":"example"}]});
    let cancelled = ws.request("srt_draft_notes", draft, &|message| {
        assert!(
            message.contains("DeepSeek") && message.contains("费用") && message.contains("example")
        );
        Ok(false)
    });
    assert_eq!(cancelled.unwrap_err(), "user_cancelled");
    let oversized = json!({"ids":["a".repeat(2001)]});
    ws.fails(
        "srt_export_prompts_zip",
        oversized,
        "confirmation_too_large",
    );
    for name in ["srt_import_prompts_zip", "srt_import_migration_package"] {
        let response = ws.request(name, json!({"conflictStrategy":"keep-local"}), &|_| {
            panic!("preview must precede confirmation")
        });
        assert_eq!(response.unwrap_err(), "desktop_required");
    }
    assert_eq!(
        ws.approve("srt_choose_directory", json!({"kind":"unsupported"}))
            .unwrap_err(),
        "invalid_arguments"
    );
    let url = "https://github.com/Demo/Source";
    for (name, args) in [
        ("srt_choose_directory", json!({"kind":"backupRoot"})),
        ("srt_export_prompt_markdown", json!({"id":"example"})),
        ("srt_export_prompts_zip", json!({"ids":["example"]})),
        (
            "srt_export_migration_package",
            json!({"includePrompts":true}),
        ),
        ("srt_open_url", json!({"url":url})),
        ("srt_open_url", json!({"url":url,"browserId":"browser"})),
    ] {
        assert_eq!(
            ws.approve(name, args).unwrap_err(),
            "desktop_required",
            "{name}"
        );
    }
}
