use super::*;

fn fixture() -> (
    tempfile::TempDir,
    std::path::PathBuf,
    std::path::PathBuf,
    Value,
) {
    let directory = tempfile::tempdir().unwrap();
    let base = directory.path().canonicalize().unwrap();
    let executable = base.join("Tracker 中文 \" quotes \\ slash.app");
    fs::write(&executable, b"synthetic executable fixture").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let root = base.join("User data 凭据");
    fs::create_dir(&root).unwrap();
    let status = json!({"exists":true,"vaultId":"a".repeat(64),"locked":false,
        "sharing":true,"authorizationError":null,"cleanupFailed":false});
    (directory, executable, root, status)
}

fn config_json(text: &str) -> Value {
    let block = text
        .split("```json\n")
        .nth(1)
        .or_else(|| text.split("```yaml\n").nth(1))
        .unwrap();
    serde_json::from_str(block.split("\n```").next().unwrap()).unwrap()
}

fn assert_configuration(client: &str, text: &str, executable: &Path, scope: &str) {
    let name = "skill_repo_tracker";
    let args = json!(["--mcp", "--scope", scope]);
    let command = executable.to_str().unwrap();
    assert_eq!(text.matches("```").count(), 2);
    if client == "codex" {
        let command = toml_string(command).unwrap();
        let expected =
            format!("```toml\n[mcp_servers.{name}]\ncommand = {command}\nargs = {args}\n```");
        assert!(text.contains(&expected));
        assert!(!text.contains("mcpServers"));
        return;
    }

    let config = config_json(text);
    let entry = match client {
        "claude_code" | "workbuddy" => {
            let servers = config["mcpServers"].as_object().unwrap();
            assert_eq!(servers.len(), 1);
            if client == "claude_code" {
                assert_eq!(servers[name]["type"], "stdio");
            } else {
                assert!(servers[name].get("type").is_none());
            }
            &servers[name]
        }
        "deepseek_harness" => {
            assert_eq!(config.as_array().unwrap().len(), 1);
            let plugins = config[0]["insert"].as_array().unwrap();
            assert_eq!(plugins.len(), 1);
            assert_eq!(plugins[0]["id"], name);
            assert_eq!(plugins[0]["name"], "@deepseek-ai/dsh-mcp-client");
            &plugins[0]["config"]
        }
        "generic" => {
            assert!(text.contains("未适配"));
            &config
        }
        _ => unreachable!(),
    };
    if matches!(client, "deepseek_harness" | "generic") {
        assert_eq!(entry["serverName"], name);
        assert_eq!(entry["transport"], "stdio");
    }
    assert_eq!(entry["command"], command);
    assert_eq!(entry["args"], args);
    assert!(entry.get("env").is_none());
    assert!(entry.get("cwd").is_none());
}

#[test]
fn generates_only_selected_schema_and_roundtrips_paths_without_secret_access() {
    let (_directory, executable, root, mut status) = fixture();
    status["password"] = json!("synthetic-secret-must-not-appear");
    status["auth"] = json!("synthetic-access-must-not-appear");
    let clients = [
        "codex",
        "claude_code",
        "workbuddy",
        "deepseek_harness",
        "generic",
    ];
    for client in clients {
        for (scope, mode) in [(Scope::Vault, "vault"), (Scope::All, "all")] {
            let guide = generate(client, scope, &executable, &root, &status).unwrap();
            assert_eq!(guide["client"], client);
            assert_eq!(guide["scope"], mode);
            assert_eq!(guide["ready"], true);
            assert_eq!(guide["reason"], Value::Null);
            assert_eq!(guide["serverName"], "skill_repo_tracker");
            let text = guide["text"].as_str().unwrap();
            assert_configuration(client, text, &executable, mode);
            for private in [
                "synthetic-secret-must-not-appear",
                "synthetic-access-must-not-appear",
                root.to_str().unwrap(),
                &"a".repeat(24),
                "{{",
                "--credential-bridge",
                "--credential-mcp",
                "--root",
                "--vault-id",
                "--tracker-mcp",
                "srt_workspace",
            ] {
                assert!(!text.contains(private));
            }
            assert!(text.contains("尚未验证此客户端连接"));
            assert!(text.contains("等我确认后再替换为一项"));
            assert!(text.contains("仅取任务必需字段"));
            assert!(text.contains("srt_credentials_release_file"));
            assert!(text.contains("4 个凭据工具"));
            assert_eq!(text.contains("srt_get_app_metadata"), scope == Scope::All);
            assert_eq!(text.contains("68 个工具"), scope == Scope::All);
            if scope == Scope::Vault {
                assert_eq!(guide["vaultId"], status["vaultId"]);
            } else {
                assert_eq!(guide.get("vaultId"), Some(&Value::Null));
                assert!(text.contains("分别授权"));
            }
            for other in clients {
                assert_eq!(
                    text.contains(client_info(other).unwrap().source),
                    client == other
                );
            }
        }
    }
}

#[test]
fn all_is_independent_of_vault_identity_status_and_directory() {
    let (_directory, executable, root, mut status) = fixture();
    let missing = root.join("missing");
    let guide = generate("codex", Scope::All, &executable, &missing, &Value::Null).unwrap();
    assert_eq!(guide["ready"], true);
    assert_eq!(guide.get("vaultId"), Some(&Value::Null));
    assert!(!guide["text"].as_str().unwrap().contains("已解锁"));
    for (field, value, expected) in [
        ("exists", json!(false), "agent_vault_required"),
        ("vaultId", json!("invalid-vault"), "agent_vault_required"),
        ("sharing", json!(false), "agent_sharing_required"),
        ("cleanupFailed", json!(true), "cleanup_failed"),
        (
            "authorizationError",
            json!("credential_authorization_denied"),
            "credential_authorization_required",
        ),
    ] {
        let mut changed = status.clone();
        changed[field] = value;
        let vault = generate("codex", Scope::Vault, &executable, &root, &changed).unwrap();
        assert_eq!(vault["ready"], false);
        assert_eq!(vault["reason"], expected);
        assert_eq!(vault.get("vaultId"), Some(&Value::Null));
        assert!(!vault["text"].as_str().unwrap().contains("```"));
        assert_eq!(
            generate("codex", Scope::All, &executable, &root, &changed).unwrap(),
            guide
        );
    }
    status["locked"] = json!(true);
    assert_eq!(
        generate("codex", Scope::All, &executable, &root, &status).unwrap(),
        guide
    );
    assert_eq!(
        generate("codex", Scope::Vault, &executable, &missing, &status).unwrap()["reason"],
        "agent_bridge_unavailable"
    );
}

#[test]
fn copy_gate_keeps_unready_documents_readable_and_locked_authorization_reusable() {
    let (_directory, executable, root, mut status) = fixture();
    status["locked"] = json!(true);
    let guide = generate("codex", Scope::Vault, &executable, &root, &status).unwrap();
    assert_eq!(guide["ready"], true);
    assert!(guide["text"]
        .as_str()
        .unwrap()
        .contains("已锁定，请在应用中手动解锁"));
    status["vaultId"] = json!("b".repeat(64));
    let replaced = generate("codex", Scope::Vault, &executable, &root, &status).unwrap();
    assert_eq!(guide["text"], replaced["text"]);
    assert_ne!(guide["vaultId"], replaced["vaultId"]);

    fs::set_permissions(&executable, fs::Permissions::from_mode(0o600)).unwrap();
    for scope in [Scope::Vault, Scope::All] {
        assert_eq!(
            generate("unknown", scope, &executable, &root, &status),
            Err("invalid_agent_client")
        );
        for invalid in [&executable, &root] {
            let guide = generate("codex", scope, invalid, &root, &status).unwrap();
            assert_eq!(guide["reason"], "agent_bridge_unavailable");
            assert!(!guide["text"].as_str().unwrap().contains("```"));
        }
    }
}

#[test]
fn toml_encodes_controls_and_shell_metacharacters_as_data() {
    let value = "a\"b\\c\n\r\t\u{0}\u{7f} $(touch inert) `inert` 中文";
    let encoded = toml_string(value).unwrap();
    assert_eq!(serde_json::from_str::<String>(&encoded).unwrap(), value);
    assert!(encoded.contains("\\u007f"));
    assert!(!encoded.contains('\n'));
    assert!(!encoded.contains('\u{7f}'));
}
