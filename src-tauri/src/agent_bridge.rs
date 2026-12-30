//! On-demand workspace transport. No vault, API keys or AppState in the STDIO process.
use crate::{credential_ipc as ipc, credential_protocol::fits_limit};
use serde_json::{json, Value};
use skill_repo_tracker_lib::agent;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

pub(crate) fn start(app: tauri::AppHandle, active: Arc<AtomicBool>) -> Result<(), &'static str> {
    let listener = ipc::LocalAddress::workspace().bind_listener()?;
    std::thread::spawn(move || {
        serve(listener, &active, |request| {
            agent::dispatch(&app, &active, request)
        })
    });
    Ok(())
}

fn serve(listener: ipc::Endpoint, active: &AtomicBool, mut dispatch: impl FnMut(&Value) -> Value) {
    while active.load(Ordering::Acquire) {
        let Ok(Some(mut stream)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(120));
            continue;
        };
        let Ok(Some(request)) = ipc::read_ipc(&mut stream, ipc::REQUEST_LIMIT) else {
            continue;
        };
        if !active.load(Ordering::Acquire) {
            break;
        }
        let response = dispatch(&request);
        if !active.load(Ordering::Acquire) {
            break;
        }
        let result = if fits_limit(&response, ipc::FRAME_LIMIT / 2) {
            response
        } else {
            json!({"error":"response_too_large"})
        };
        let _ = ipc::write_ipc(&mut stream, &result);
    }
}

fn exchange(address: ipc::LocalAddress, name: &str, args: &Value) -> Result<Value, &'static str> {
    let request = json!({"name":name,"arguments":args});
    if !fits_limit(&request, ipc::REQUEST_LIMIT) {
        return Err("request_too_large");
    }
    let mut stream = address.connect_host().map_err(|_| "workspace_disabled")?;
    ipc::write_ipc(&mut stream, &request)?;
    ipc::read_with_deadline(&mut stream, ipc::FRAME_LIMIT, Duration::from_secs(300))
        .map_err(|_| "outcome_unknown")?
        .ok_or("outcome_unknown")
}

pub(crate) fn call(name: &str, args: &Value) -> Value {
    call_at(ipc::LocalAddress::workspace(), name, args)
}

fn call_at(address: ipc::LocalAddress, name: &str, args: &Value) -> Value {
    match exchange(address, name, args) {
        Ok(response) if response["result"].is_object() => {
            crate::credential_mcp::tool_result(Ok(response["result"].clone()))
        }
        other => {
            let code = match &other {
                Ok(response) => response["error"]
                    .as_str()
                    .unwrap_or("workspace_unavailable"),
                Err(code) => code,
            };
            let hint = match code {
                "workspace_disabled" => "Open this copy of the desktop app and enable workspace access in Settings.",
                "note_conflict" | "duplicate_note_target" => "Refresh the list, review current notes and deduplicate shared targets. No note in this batch was changed.",
                "invalid_arguments" | "request_too_large" => "Check the tool schema or split the request into smaller batches.",
                _ => "Check the desktop and current state before retrying. Do not repeat an uncertain write.",
            };
            json!({"content":[{"type":"text","text":format!("{code}: {hint}")}],"isError":true})
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    struct StopOnDrop<'a>(&'a AtomicBool);
    impl Drop for StopOnDrop<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    fn assert_error(response: Value, code: &str, hint: &str) {
        assert_eq!(response["isError"], true);
        assert!(response.get("structuredContent").is_none());
        let message = response["content"][0]["text"].as_str().unwrap();
        assert!(message.starts_with(code), "{message}");
        assert!(message.contains(hint), "{message}");
        assert!(!response.to_string().contains("private host detail"));
    }

    #[test]
    fn isolated_workspace_bounds_frames_and_discards_results_after_revocation() {
        // Stay well within macOS's socket path limit, even under a long TMPDIR.
        let owner = tempfile::tempdir_in("/private/tmp").unwrap();
        let address = || ipc::LocalAddress::isolated(&owner);
        let call = |name: &str| call_at(address(), name, &json!({}));
        assert_error(
            call("srt_get_app_metadata"),
            "workspace_disabled",
            "Settings",
        );
        let listener = address().bind_listener().unwrap();
        let active = AtomicBool::new(true);
        std::thread::scope(|scope| {
            let server = scope.spawn(|| {
                let mut seen = Vec::new();
                serve(listener, &active, |request| {
                    let name = request["name"].as_str().unwrap();
                    seen.push(name.to_owned());
                    assert_eq!(request["arguments"], json!({}));
                    match name {
                        "srt_get_app_metadata" => json!({"result":{"version":"synthetic"}}),
                        "srt_update_notes" => {
                            json!({"error":"note_conflict","detail":"private host detail"})
                        }
                        "srt_list_skills" => {
                            json!({"result":{"items":"x".repeat(ipc::FRAME_LIMIT / 2)}})
                        }
                        "srt_list_repositories" => json!({"result":"private host detail"}),
                        "srt_draft_notes" => {
                            active.store(false, Ordering::Release);
                            json!({"result":{"draft":"private host detail"}})
                        }
                        _ => panic!("unexpected workspace request"),
                    }
                });
                seen
            });
            // Stop the accepting thread even if a client-side assertion fails.
            let stop = StopOnDrop(&active);
            let mut malformed = address().connect_host().unwrap();
            malformed.write_all(b"invalid\n").unwrap();
            // connect_host already set the timeout. After a fast close macOS rejects
            // resetting it, so check for EOF directly and fail on any response byte.
            assert_eq!(malformed.read(&mut [0]).unwrap(), 0);
            assert_error(
                call_at(
                    address(),
                    "srt_update_notes",
                    &json!({"text":"x".repeat(ipc::REQUEST_LIMIT)}),
                ),
                "request_too_large",
                "split",
            );
            let ok = call("srt_get_app_metadata");
            assert_eq!(ok["isError"], false);
            assert_eq!(ok["structuredContent"], json!({"version":"synthetic"}));
            assert_error(call("srt_update_notes"), "note_conflict", "Refresh");
            assert_error(
                call("srt_list_skills"),
                "response_too_large",
                "Do not repeat",
            );
            assert_error(
                call("srt_list_repositories"),
                "workspace_unavailable",
                "Do not repeat",
            );
            assert_error(call("srt_draft_notes"), "outcome_unknown", "Do not repeat");
            drop(stop);
            assert_eq!(
                server.join().unwrap(),
                [
                    "srt_get_app_metadata",
                    "srt_update_notes",
                    "srt_list_skills",
                    "srt_list_repositories",
                    "srt_draft_notes"
                ]
            );
        });
        assert_error(
            call("srt_get_app_metadata"),
            "workspace_disabled",
            "Settings",
        );
    }
}
