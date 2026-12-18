use super::*;

fn args(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

#[test]
fn product_entry_accepts_only_fixed_nonsecret_location_arguments() {
    let id = "a".repeat(64);
    let (root, returned) = product_arguments(&args(&[
        "--credential-mcp",
        "--root",
        "/Users/example/Library/Application Support/凭据",
        "--vault-id",
        &id,
    ]))
    .unwrap();
    assert_eq!(
        root,
        PathBuf::from("/Users/example/Library/Application Support/凭据")
    );
    assert_eq!(returned, id);
    for rejected in [
        vec!["--credential-mcp"],
        vec!["--credential-mcp", "--root", "relative", "--vault-id", &id],
        vec![
            "--credential-mcp",
            "--root",
            "/fixture",
            "--vault-id",
            "e0-test-id",
        ],
        vec!["--credential-mcp", "--root", "/fixture", "--token", &id],
        vec!["--credential-mcp", "--vault-id", &id, "--root", "/fixture"],
        vec![
            "--credential-bridge",
            "--root",
            "/fixture",
            "--vault-id",
            &id,
        ],
        vec![
            "--credential-mcp",
            "--root",
            "/fixture",
            "--vault-id",
            &id,
            "--password",
            "synthetic",
        ],
    ] {
        assert!(product_arguments(&args(&rejected)).is_err());
    }
}

#[test]
fn lease_schema_accepts_exact_optional_field_and_rejects_path_or_unknown_fields() {
    let id = json!({"vaultId":"a".repeat(64),"recordId":"record-001"});
    assert!(validate_call("srt_credentials_lease_file", &id).is_ok());
    for field in ["certificate", "private_key", "certificate_chain"] {
        let mut selected = id.clone();
        selected["field"] = json!(field);
        assert!(validate_call("srt_credentials_lease_file", &selected).is_ok());
    }
    for field in [
        json!(""),
        json!(null),
        json!(32),
        json!("../private_key"),
        json!("x".repeat(65)),
    ] {
        let mut selected = id.clone();
        selected["field"] = field;
        assert_eq!(
            validate_call("srt_credentials_lease_file", &selected),
            Err("invalid_secret_field")
        );
    }
    let mut unknown = id.clone();
    unknown["destinationPath"] = json!("/Users/example/destination");
    assert_eq!(
        validate_call("srt_credentials_lease_file", &unknown),
        Err("invalid_arguments")
    );
    let tools = tools();
    let lease = &tools["tools"][2];
    assert_eq!(lease["inputSchema"]["properties"]["field"]["maxLength"], 64);
    assert_eq!(
        lease["inputSchema"]["required"],
        json!(["vaultId", "recordId"])
    );
}

#[test]
fn lease_capacity_is_forwarded_with_release_guidance_without_becoming_a_host_failure() {
    let code = forwarded_error("too_many_file_leases");
    assert_eq!(code, "too_many_file_leases");
    let response = tool_result(Err(code));
    assert_eq!(response["isError"], true);
    let message = response["content"][0]["text"].as_str().unwrap();
    assert!(message.starts_with("too_many_file_leases:"));
    assert!(message.contains("srt_credentials_release_file"));
    assert!(message.contains("then retry"));
    assert!(!message.contains("host_unavailable"));
    assert_eq!(forwarded_error("cleanup_failed"), "cleanup_failed");
    assert_eq!(
        forwarded_error("untrusted path and synthetic secret"),
        "credential_request_failed"
    );
}

#[test]
fn workspace_handshake_and_discovery_never_publish_vault_tools() {
    let mut p = Protocol::with_scope(Scope::LegacyWorkspace);
    let mut call = |request| {
        p.handle(request, |_, _| {
            panic!("workspace must not enter credential transport")
        })
    };
    let init=call(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}})).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "srt-workspace");
    let list = json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});
    assert_eq!(call(list.clone()).unwrap()["error"]["code"], -32002);
    assert!(call(json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
    let tools = call(list).unwrap();
    let names = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert!(names.contains(&"srt_update_notes") && names.contains(&"srt_draft_notes"));
    assert!(!names.iter().any(|n| n.starts_with("srt_credentials")));
}

#[test]
fn scoped_entry_rejects_extra_or_mixed_arguments_before_gui_fallback() {
    for (scope, expected) in [("vault", Scope::Vault), ("all", Scope::All)] {
        assert_eq!(
            scoped_arguments(&args(&["--mcp", "--scope", scope])),
            Some(Ok(expected))
        );
    }
    for invalid in [
        vec!["--mcp"],
        vec!["--mcp", "--scope", "workspace"],
        vec!["--mcp", "--scope", "ALL"],
        vec!["--mcp", "--scope=all"],
        vec!["--mcp", "--scope", "all", "--scope", "vault"],
        vec!["--scope", "vault"],
        vec!["--mcp-all"],
        vec!["--tracker-mcp", "--mcp", "--scope", "all"],
        vec!["--credential-bridge", "--scope", "all"],
        vec!["--mcp", "--scope", "vault", "--credential-mcp"],
        vec!["--mcp", "--scope", "vault", "--root", "/fixture"],
        vec!["--mcp", "--scope", "all", "--vault-id", "fixture"],
    ] {
        assert_eq!(
            scoped_arguments(&args(&invalid)),
            Some(Err("invalid_mcp_arguments"))
        );
    }
    for legacy in [
        "--credential-mcp",
        "--tracker-mcp",
        "--credential-bridge",
        "--credential-host",
        "--credential-e0-host",
    ] {
        assert_eq!(scoped_arguments(&args(&[legacy])), None);
    }
    assert_eq!(scoped_arguments(&[]), None);
}

fn local(protocol: &mut Protocol, request: Value) -> Option<Value> {
    protocol.handle_with(
        request,
        |_, _| panic!("unexpected vault lookup"),
        |_, _| panic!("unexpected workspace connection"),
    )
}

fn initialize(protocol: &mut Protocol) -> Value {
    let init = local(protocol, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}
    }})).unwrap();
    assert!(local(
        protocol,
        json!({"jsonrpc":"2.0","method":"notifications/initialized"})
    )
    .is_none());
    init
}

fn call(name: &str, arguments: Value) -> Value {
    json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":arguments}})
}

#[test]
fn scoped_discovery_is_local_unique_and_legacy_modes_stay_separate() {
    for (scope, server, count) in [
        (Scope::Vault, "skill_repo_tracker", 4),
        (Scope::All, "skill_repo_tracker", 68),
        (Scope::LegacyWorkspace, "srt-workspace", 64),
        (Scope::LegacyVault, "srt-credentials", 4),
        (Scope::Fixture, "srt-credential-e0", 4),
    ] {
        let mut protocol = Protocol::with_scope(scope);
        assert_eq!(
            initialize(&mut protocol)["result"]["serverInfo"]["name"],
            server
        );
        let listed = local(
            &mut protocol,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        )
        .unwrap();
        let entries = listed["result"]["tools"].as_array().unwrap();
        let names = entries
            .iter()
            .map(|entry| entry["name"].as_str().unwrap())
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(entries.len(), count);
        assert_eq!(names.len(), count);
        for name in [
            "srt_credentials_search",
            "srt_get_app_metadata",
            "srt_credentials_unknown",
            "srt_update_notes_extra",
        ] {
            let allowed = match name {
                "srt_credentials_search" => scope != Scope::LegacyWorkspace,
                "srt_get_app_metadata" => matches!(scope, Scope::LegacyWorkspace | Scope::All),
                _ => false,
            };
            assert_eq!(names.contains(name), allowed);
            if !allowed {
                let response = local(&mut protocol, call(name, json!({}))).unwrap();
                assert_eq!(response["error"]["code"], -32602);
            }
        }
    }
}

#[test]
fn combined_calls_use_only_the_requested_channel_and_can_recover_independently() {
    let mut protocol = Protocol::with_scope(Scope::All);
    initialize(&mut protocol);
    for denied in [
        "vault_unavailable",
        "vault_locked",
        "sharing_disabled",
        "authorization_rejected",
    ] {
        let response = protocol
            .handle_with(
                call("srt_credentials_search", json!({"limit":1})),
                |_, _| Err(denied),
                |_, _| panic!("credential request reached workspace"),
            )
            .unwrap();
        assert_eq!(response["result"]["isError"], true);
        assert!(response["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with(denied));
        let response = protocol
            .handle_with(
                call("srt_get_app_metadata", json!({})),
                |_, _| panic!("workspace tried to access vault"),
                |_, _| tool_result(Ok(json!({"version":"test"}))),
            )
            .unwrap();
        assert_eq!(response["result"]["structuredContent"]["version"], "test");
    }
    let denied = protocol
        .handle_with(
            call("srt_get_app_metadata", json!({})),
            |_, _| panic!("disabled workspace tried to access vault"),
            |_, _| json!({"isError":true,"content":[{"type":"text","text":"workspace_disabled"}]}),
        )
        .unwrap();
    assert_eq!(denied["result"]["content"][0]["text"], "workspace_disabled");
    let search = protocol
        .handle_with(
            call("srt_credentials_search", json!({})),
            |_, _| Ok(json!({"records":[]})),
            |_, _| panic!("credential request reached workspace"),
        )
        .unwrap();
    assert_eq!(search["result"]["structuredContent"]["records"], json!([]));
}

#[test]
fn invalid_calls_never_open_a_vault_and_a_pinned_session_cannot_switch_vaults() {
    let mut protocol = Protocol::with_scope(Scope::All);
    initialize(&mut protocol);
    for request in [
        call("srt_credentials_search", json!({"limit":0})),
        call("srt_credentials_search", json!({"query":"x".repeat(513)})),
        call(
            "srt_credentials_read_fields",
            json!({"vaultId":"a","recordId":"r"}),
        ),
        call(
            "srt_credentials_read_fields",
            json!({"vaultId":"a","recordId":"r","fields":[true]}),
        ),
        call(
            "srt_credentials_lease_file",
            json!({"vaultId":"a","recordId":"r","field":"../path"}),
        ),
        call("srt_credentials_release_file", json!({"leaseId":"invalid"})),
    ] {
        assert_eq!(
            local(&mut protocol, request).unwrap()["result"]["isError"],
            true
        );
    }
    let mut bound = None;
    let original = (PathBuf::from("/fixture"), "a".repeat(64));
    let mismatch = json!({"vaultId":"b".repeat(64)});
    assert_eq!(
        bind_vault(&mut bound, original.clone(), &mismatch),
        Err("vault_id_mismatch")
    );
    assert!(bound.is_none());
    assert_eq!(
        bind_vault(&mut bound, original.clone(), &json!({})),
        Ok(&original)
    );
    for other in [
        (PathBuf::from("/other"), original.1.clone()),
        (original.0.clone(), "b".repeat(64)),
    ] {
        assert_eq!(
            bind_vault(&mut bound, other, &json!({})),
            Err("vault_id_mismatch")
        );
    }
    assert_eq!(
        bind_vault(&mut bound, original.clone(), &json!({})),
        Ok(&original)
    );
}
