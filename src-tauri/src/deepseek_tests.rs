use super::*;
use std::cell::{Cell, RefCell};

#[test]
fn settings_and_drafts_report_busy_before_keychain_or_network_access() {
    use tauri::{async_runtime::block_on, Manager};

    let sandbox = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_builder()
        .manage(AppState::new(sandbox.path().join("data")).unwrap())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let state = app.state::<AppState>();
    let guard = state.credential_lock.acquire().unwrap();
    let settings_error = |action: &str| {
        block_on(deepseek_settings(json!({"action":action}), app.state()))
            .unwrap()
            .error
            .unwrap()
            .code
    };
    assert_eq!(settings_error("unknown"), "deepseek_config_invalid");
    assert_eq!(settings_error("test"), "deepseek_busy");
    let request = serde_json::from_value(json!({
        "mode":"single","items":[{"target":"skill","id":"synthetic"}]
    }))
    .unwrap();
    let response = block_on(deepseek_notes(request, app.state())).unwrap();
    assert_eq!(response.error.unwrap().code, "deepseek_busy");
    drop(guard);
    assert_eq!(
        with_locked_config(&state, |db, _| get_config(db)).unwrap(),
        DeepSeekConfig::default()
    );
}

#[test]
fn locally_rejected_auth_header_returns_only_the_generic_transport_error() {
    // Invalid header bytes force the request builder to fail before any transport.
    let key = "synthetic\r\ninvalid";
    assert!(reqwest::header::HeaderValue::from_str(key).is_err());
    let completion = Completion {
        key: key.to_owned(),
        body: json!({}),
    };
    let error = tauri::async_runtime::block_on(completion.send()).unwrap_err();
    assert_eq!(error.code, "deepseek_network");
    assert!(error.details.is_none());
    assert!(!error.message.contains("synthetic"));
}

#[derive(Default)]
struct Keys {
    value: RefCell<Option<String>>,
    calls: Cell<usize>,
    fail_on: Cell<usize>,
    read_error: Cell<bool>,
}

impl ModelKeyStore for Keys {
    fn read(&self) -> Result<Option<String>, ()> {
        if self.read_error.get() {
            return Err(());
        }
        Ok(self.value.borrow().clone())
    }
    fn replace(&self, secret: Option<&str>) -> Result<(), ()> {
        let n = self.calls.get() + 1;
        self.calls.set(n);
        if n == self.fail_on.get() {
            return Err(());
        }
        self.value.replace(secret.map(str::to_owned));
        Ok(())
    }
}

fn fixture() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("
      PRAGMA foreign_keys=ON;
      CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE user_notes(scope TEXT,entity_key TEXT,note TEXT);
      INSERT INTO user_notes VALUES ('skill','other','previous-note');
      CREATE TABLE github_repo_catalog(account_id TEXT,full_name TEXT,owner TEXT,repo TEXT,description TEXT,readme_search_text TEXT,default_branch TEXT);
      CREATE TABLE repositories(id TEXT,source_type TEXT,name TEXT,owner TEXT,repo TEXT,readme_search_text TEXT,github_account_id TEXT,ref_name TEXT);
      CREATE TABLE skills(id TEXT,name TEXT,description TEXT,search_text TEXT,deleted_at TEXT,local_path TEXT);
      INSERT INTO github_repo_catalog VALUES ('private-account','private-org/Example','private-org','Example','阅读','整理','main');
      INSERT INTO repositories VALUES ('tracked-id','github','private-org/example','private-org','example','索引内容','private-account','main');
      INSERT INTO repositories VALUES ('local-id','local','本地库','','','本地库简介',NULL,'main');
      INSERT INTO skills VALUES ('private-id','技能名称','技能说明','工具功能 https://example.invalid/test /private/path
API_KEY=fictional-value
访问路径
Bearer fictional-secret
标点整理','', '/private/local');
      UPDATE skills SET deleted_at=NULL;
      INSERT INTO skills VALUES ('deleted-id','deleted','','', '2026', NULL);
    ").unwrap();
    db
}

fn action(value: Value) -> SettingsAction {
    serde_json::from_value(value).unwrap()
}

fn fail_commit(db: &Connection) {
    db.execute_batch(
        "
      CREATE TABLE parent(i INTEGER PRIMARY KEY);
      CREATE TABLE child(i INTEGER REFERENCES parent(i) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER delayed AFTER INSERT ON settings BEGIN INSERT INTO child VALUES (7); END;
    ",
    )
    .unwrap();
}

#[test]
fn deepseek_commit_failure_restores_key() {
    let db = fixture();
    fail_commit(&db);
    for previous in [None, Some("previous")] {
        let keys = Keys::default();
        keys.value.replace(previous.map(str::to_owned));
        let error = save_config(
            &db,
            &keys,
            DeepSeekConfig::default(),
            previous,
            Some("replacement"),
        )
        .err()
        .unwrap();
        assert_eq!(error.code, "deepseek_storage");
        assert_eq!(keys.read().unwrap().as_deref(), previous);
        assert_eq!(keys.calls.get(), 2);
        assert_eq!(get_setting(&db, CONFIG).unwrap(), None);
    }
    let keys = Keys::default();
    keys.value.replace(Some("previous".into()));
    let error = prepare_settings(&db, &keys, SettingsAction::ClearKey {})
        .err()
        .unwrap();
    assert_eq!(error.code, "deepseek_storage");
    assert_eq!(keys.read().unwrap().as_deref(), Some("previous"));
    keys.fail_on.set(4);
    let error = save_config(
        &db,
        &keys,
        DeepSeekConfig::default(),
        Some("previous"),
        Some("replacement"),
    )
    .err()
    .unwrap();
    assert_eq!(error.code, "deepseek_compensation");
    assert!(error.details.is_none());
    assert!(!error.message.contains("replacement"));
}

#[test]
fn deepseek_keychain_and_statement_failures_never_publish_state() {
    let db = fixture();
    let keys = Keys::default();
    keys.read_error.set(true);
    assert_eq!(
        prepare_settings(&db, &keys, SettingsAction::Get {})
            .err()
            .unwrap()
            .code,
        "deepseek_keychain"
    );
    keys.read_error.set(false);
    keys.fail_on.set(1);
    let cfg = DeepSeekConfig::default();
    assert!(save_config(&db, &keys, cfg.clone(), None, Some("replacement")).is_err());
    assert_eq!(get_setting(&db, CONFIG).unwrap(), None);
    db.execute_batch("CREATE TRIGGER abort_save BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT,'private database error'); END").unwrap();
    let error = save_config(&db, &keys, cfg, None, Some("replacement"))
        .err()
        .unwrap();
    assert_eq!(error.code, "deepseek_storage");
    assert!(error.details.is_none());
    assert_eq!(keys.calls.get(), 1);
    assert!(keys.read().unwrap().is_none());
}

#[test]
fn deepseek_settings_keep_key_out_of_sqlite_and_responses() {
    let db = fixture();
    let keys = Keys::default();
    let (view, probe) = prepare_settings(&db, &keys, action(json!({"action":"get"}))).unwrap();
    assert!(probe.is_none());
    assert_eq!(
        serde_json::to_value(view).unwrap(),
        json!({"config":{
        "model":"deepseek-flash","thinking":true,"reasoningEffort":"high",
        "maxInputTokens":1000000,"maxOutputTokens":384000,"notePrompt":DEFAULT_NOTE_PROMPT
    },"keyConfigured":false})
    );
    let cfg = DeepSeekConfig {
        model: "deepseek-v4-pro".into(),
        reasoning_effort: "max".into(),
        note_prompt: "只在生成时发送这段写作提示".into(),
        ..DeepSeekConfig::default()
    };
    let (view, probe) = prepare_settings(
        &db,
        &keys,
        action(json!({"action":"save","apiKey":"fictional-value","config":cfg})),
    )
    .unwrap();
    assert!(probe.is_none());
    assert_eq!(
        serde_json::to_value(view).unwrap(),
        json!({"config":cfg,"keyConfigured":true})
    );
    let raw = get_setting(&db, CONFIG).unwrap().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&raw).unwrap(), json!(cfg));
    assert_eq!(keys.read().unwrap().as_deref(), Some("fictional-value"));
    let config = DeepSeekConfig::default();
    let (view, _) =
        prepare_settings(&db, &keys, action(json!({"action":"save","config":config}))).unwrap();
    assert!(view.key_configured);
    assert_eq!(keys.calls.get(), 1);
    let (view, probe) = prepare_settings(
        &db,
        &keys,
        action(json!({"action":"test","apiKey":"trial-key","config":cfg})),
    )
    .unwrap();
    let probe = probe.unwrap();
    assert_eq!(probe.key, "trial-key");
    assert_eq!(probe.body["model"], "deepseek-v4-pro");
    assert_eq!(probe.body["max_tokens"], 64);
    assert_eq!(probe.body["thinking"]["type"], "disabled");
    assert!(probe.body.get("reasoning_effort").is_none());
    assert_eq!(probe.body["messages"][1]["content"], "ping");
    assert!(!probe.body.to_string().contains(&cfg.note_prompt));
    assert_eq!(view.config, config);
    assert_eq!(keys.read().unwrap().as_deref(), Some("fictional-value"));
    assert_eq!(get_config(&db).unwrap(), config);
    let (view, _) = prepare_settings(&db, &keys, action(json!({"action":"clearKey"}))).unwrap();
    assert!(!view.key_configured);
    assert_eq!(keys.read().unwrap(), None);
    assert_eq!(get_config(&db).unwrap(), config);
    assert!(prepare_settings(&db, &keys, action(json!({"action":"test"}))).is_err());
}

#[test]
fn deepseek_rejects_unreviewed_settings_and_context_overflow() {
    let cfg = DeepSeekConfig::default();
    for (key, value) in [
        ("model", json!("other")),
        ("reasoningEffort", json!("medium")),
        ("maxInputTokens", json!(0)),
        ("maxInputTokens", json!(CONTEXT + 1)),
        ("maxOutputTokens", json!(0)),
        ("maxOutputTokens", json!(OUTPUT + 1)),
        ("notePrompt", json!(" \n ")),
        ("notePrompt", json!("文".repeat(2001))),
    ] {
        let mut input = json!(cfg);
        input[key] = value;
        assert!(serde_json::from_value::<DeepSeekConfig>(input)
            .unwrap()
            .validate()
            .is_err());
    }
    for value in [
        json!({"action":"get","apiKey":"unexpected"}),
        json!({"action":"save","config":cfg,"host":"other"}),
        json!({"action":"test","messages":[]}),
        json!({"action":"unsupported"}),
    ] {
        assert!(serde_json::from_value::<SettingsAction>(value).is_err());
    }
    for bad in [
        "".to_owned(),
        "  ".into(),
        "bad\nheader".into(),
        "a".repeat(513),
    ] {
        assert!(validate_key(bad).is_err());
    }
    let small = DeepSeekConfig {
        max_input_tokens: 50,
        ..cfg.clone()
    };
    assert_eq!(
        chat_request(&small, "system", "user").unwrap_err().code,
        "deepseek_input_limit"
    );
    let constrained = chat_request(&cfg, "system", &"a".repeat(800000)).unwrap();
    assert!(constrained["max_tokens"].as_u64().unwrap() < 200000);
    let db = fixture();
    set_setting(&db, CONFIG, "{}").unwrap();
    assert_eq!(get_config(&db).unwrap_err().code, "deepseek_config_invalid");
}

fn materials(db: &Connection, items: Value) -> Result<Value, AppError> {
    note_request(
        db,
        serde_json::from_value(json!({"mode":"batch","items":items})).unwrap(),
        &get_config(db)?,
    )
}

#[test]
fn deepseek_upgrades_old_config_on_read_and_keeps_fixed_rules_last() {
    let db = fixture();
    let mut legacy = json!(DeepSeekConfig::default());
    legacy.as_object_mut().unwrap().remove("notePrompt");
    legacy["thinking"] = json!(false);
    set_setting(&db, CONFIG, legacy.to_string()).unwrap();
    let mut cfg = get_config(&db).unwrap();
    assert!(!cfg.thinking);
    assert_eq!(cfg.note_prompt, DEFAULT_NOTE_PROMPT);
    assert_eq!(get_setting(&db, CONFIG).unwrap(), Some(legacy.to_string()));
    assert!(
        serde_json::from_value::<SettingsAction>(json!({"action":"save","config":legacy})).is_err()
    );
    cfg.note_prompt = "𠮷".repeat(2000);
    prepare_settings(
        &db,
        &Keys::default(),
        action(json!({"action":"save","config":cfg})),
    )
    .unwrap();
    assert_eq!(get_config(&db).unwrap(), cfg);
    let body = materials(&db, json!([{"target":"skill","id":"private-id"}])).unwrap();
    let instructions = body["messages"][0]["content"].as_str().unwrap();
    assert!(instructions.contains(&cfg.note_prompt));
    assert!(instructions.ends_with(NOTE_INSTRUCTIONS));
}

#[test]
fn deepseek_batch_rechecks_every_note_key_and_single_never_sends_prior_text() {
    let db = fixture();
    let skill = json!({"target":"skill","id":"private-id"});
    let tracked = json!({"target":"repository","id":"tracked-id"});
    let local = json!({"target":"repository","id":"local-id"});
    let catalog = json!({"target":"githubRepository","accountId":"private-account","fullName":"private-org/Example"});
    let single = |items: Value| {
        note_request(
            &db,
            serde_json::from_value(json!({"mode":"single","items":items})).unwrap(),
            &DeepSeekConfig::default(),
        )
    };
    assert_eq!(
        single(json!([skill, local])).unwrap_err().code,
        "deepseek_target_invalid"
    );
    db.execute_batch(
        "
        INSERT INTO user_notes VALUES ('repository','github:private-org/example','remote-old');
        INSERT INTO user_notes VALUES ('repository','local:local-id','local-old');
    ",
    )
    .unwrap();
    assert_eq!(
        materials(&db, json!([skill, tracked])).unwrap_err().code,
        "deepseek_note_exists"
    );
    db.execute_batch("INSERT INTO user_notes VALUES ('skill','private-id','skill-old')")
        .unwrap();
    for item in [skill, tracked, catalog, local] {
        assert_eq!(
            materials(&db, json!([item])).unwrap_err().code,
            "deepseek_note_exists"
        );
        assert!(!single(json!([item])).unwrap().to_string().contains("-old"));
    }
    assert_eq!(
        load_user_note(&db, "skill", "private-id").unwrap(),
        "skill-old"
    );
}

#[test]
fn deepseek_shares_only_matching_account_repository_and_ref_material() {
    let db = fixture();
    let tracked = json!([{"target":"repository","id":"tracked-id"}]);
    let catalog = json!([{"target":"githubRepository","accountId":"private-account","fullName":"private-org/Example"}]);
    let material = |items: &Value| {
        let body = materials(&db, items.clone()).unwrap();
        serde_json::from_str::<Value>(body["messages"][1]["content"].as_str().unwrap()).unwrap()[0]
            .clone()
    };
    assert_eq!(material(&tracked)["description"], "阅读");
    assert_eq!(material(&catalog)["excerpt"], "索引内容");
    db.execute_batch("UPDATE github_repo_catalog SET readme_search_text='整理阅读进度与书签'")
        .unwrap();
    assert_eq!(material(&tracked)["excerpt"], "整理阅读进度与书签");
    db.execute_batch(
        "UPDATE github_repo_catalog SET readme_search_text='API_KEY=fictional-secret'",
    )
    .unwrap();
    assert_eq!(material(&catalog)["excerpt"], "索引内容");
    for mismatch in [
        "github_account_id='someone-else'",
        "github_account_id=NULL",
        "source_type='local'",
        "owner='another-org'",
        "repo='fork'",
        "ref_name='other'",
    ] {
        db.execute_batch(&format!(
            "UPDATE repositories SET {mismatch} WHERE id='tracked-id';"
        ))
        .unwrap();
        assert_eq!(material(&tracked)["description"], "");
        assert_eq!(material(&catalog)["excerpt"], "");
        db.execute_batch(
            "UPDATE repositories SET github_account_id='private-account', source_type='github',
            owner='private-org', repo='example', ref_name='main' WHERE id='tracked-id';",
        )
        .unwrap();
    }
}

#[test]
fn deepseek_only_sends_selected_metadata() {
    let db = fixture();
    let body=materials(&db,json!([
        {"target":"githubRepository","accountId":"private-account","fullName":"private-org/Example"},
        {"target":"repository","id":"local-id"},{"target":"skill","id":"private-id"}
    ])).unwrap();
    assert_eq!(body["model"], "deepseek-flash");
    assert_eq!(body["thinking"]["type"], "enabled");
    assert_eq!(body["reasoning_effort"], "high");
    assert_eq!(body["max_tokens"], 384000);
    assert_eq!(body["response_format"]["type"], "json_object");
    assert_eq!(body["stream"], false);
    assert_eq!(
        serde_json::from_str::<Value>(body["messages"][1]["content"].as_str().unwrap()).unwrap(),
        json!([
            {"index":0,"name":"Example","description":"阅读","excerpt":"索引内容"},
            {"index":1,"name":"本地库","description":"","excerpt":"本地库简介"},
            {"index":2,"name":"技能名称","description":"技能说明","excerpt":"工具功能 访问路径 标点整理"}
        ])
    );
    for private in [
        "private-",
        "private/",
        "previous-note",
        "fictional",
        "example.invalid",
        "deleted",
    ] {
        assert!(!body.to_string().contains(private));
    }
    db.execute(
        "UPDATE skills SET search_text=?1 WHERE id='private-id'",
        ["文".repeat(1800)],
    )
    .unwrap();
    let body = materials(&db, json!([{"target":"skill","id":"private-id"}])).unwrap();
    assert_eq!(
        body["messages"][1]["content"]
            .as_str()
            .unwrap()
            .matches('文')
            .count(),
        1600
    );
    assert_eq!(
        db.query_row("SELECT note FROM user_notes", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "previous-note"
    );
}

#[test]
fn deepseek_refuses_deleted_unknown_duplicate_and_unbounded_targets() {
    let db = fixture();
    for items in [
        json!([]),
        json!([{"target":"skill","id":"deleted-id"}]),
        json!([{"target":"repository","id":"missing"}]),
        json!([{"target":"githubRepository","accountId":"wrong","fullName":"private-org/Example"}]),
        json!([{"target":"githubRepository","accountId":"private-account","fullName":"private-org/Example"},
             {"target":"repository","id":"tracked-id"}]),
        Value::Array(vec![json!({"target":"skill","id":"private-id"}); 21]),
    ] {
        assert_eq!(
            materials(&db, items).unwrap_err().code,
            "deepseek_target_invalid"
        );
    }
    for value in [
        json!({"items":[{"target":"skill","id":"private-id"}]}),
        json!({"mode":"auto","items":[{"target":"skill","id":"private-id"}]}),
        json!({"mode":"batch","items":[{"target":"plugin","id":"item"}]}),
        json!({"mode":"batch","items":[{"target":"skill","id":"item","note":"old"}]}),
        json!({"mode":"batch","items":[],"apiKey":"wrong"}),
    ] {
        assert!(serde_json::from_value::<DeepSeekNotesRequest>(value).is_err());
    }
}

#[test]
fn deepseek_rejects_untrusted_output() {
    let note = "帮助整理古琴谱。 #古琴 #乐谱";
    let valid = json!({"notes":[{"index":0,"note":note}]});
    assert_eq!(parse_notes(&valid.to_string(), 1).unwrap().notes, [note]);
    for value in [
        json!({"notes":[]}),
        json!({"notes":[{"index":1,"note":note}]}),
        json!({"notes":[{"index":0,"note":note,"extra":1}]}),
        json!({"notes":[{"index":0,"note":note}],"reasoning_content":"private"}),
    ] {
        assert!(parse_notes(&value.to_string(), 1).is_err());
    }
    let duplicate = json!({"notes":[{"index":0,"note":note},{"index":0,"note":note}]});
    assert!(parse_notes(&duplicate.to_string(), 2).is_err());
    for bad in [
        "English。 #英文 #格式",
        "简短说明。 #重复 #重复",
        "使用方法。 #一个",
        "使用方法 #格式 #错误",
        "使用方法。 #tag #标签",
        "使用方法。\n#换行 #内容",
        "外部链接https://example.invalid。 #错误 #链接",
        "使用方法。 #一 #二",
        "使用方法。 #标签 #其他 #超出 #数量 #拒绝 #返回",
    ] {
        assert!(!valid_note(bad), "{bad}");
    }
    let reply = |reason: &str, content: &str| {
        json!({"choices":[{"finish_reason":reason,
        "message":{"content":content,"reasoning_content":"hidden"}}]})
        .to_string()
    };
    let good = reply("stop", &valid.to_string());
    assert_eq!(
        parse_content(good.as_bytes(), "fictional").unwrap(),
        valid.to_string()
    );
    for bad in [
        reply("length", "partial"),
        reply("stop", "   "),
        reply("stop", "fictional"),
        "{}".into(),
        "invalid".into(),
    ] {
        assert_eq!(
            parse_content(bad.as_bytes(), "fictional").unwrap_err().code,
            "deepseek_invalid_response"
        );
    }
}

#[test]
fn deepseek_limits_body_and_redacts_provider_failures() {
    assert!(ensure_success(200).is_ok());
    for (status, expected) in [
        (401, "deepseek_auth"),
        (403, "deepseek_auth"),
        (402, "deepseek_balance"),
        (429, "deepseek_rate_limited"),
        (302, "deepseek_rejected"),
        (500, "deepseek_rejected"),
    ] {
        let error = ensure_success(status).unwrap_err();
        assert_eq!(error.code, expected);
        assert!(error.details.is_none());
    }
    assert_eq!(transport_error(true).code, "deepseek_timeout");
    assert_eq!(transport_error(false).code, "deepseek_network");
    let mut bytes = vec![0u8; RESPONSE_LIMIT - 1];
    push_chunk(&mut bytes, b"a").unwrap();
    assert!(push_chunk(&mut bytes, b"b").is_err());
    assert_eq!(bytes.len(), RESPONSE_LIMIT);
}
