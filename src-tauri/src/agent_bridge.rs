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
        while active.load(Ordering::Acquire) {
            match listener.accept() {
                Ok(Some(mut stream)) => {
                    if let Ok(Some(request)) = ipc::read_ipc(&mut stream, ipc::REQUEST_LIMIT) {
                        let response = agent::dispatch(&app, &active, &request);
                        if active.load(Ordering::Acquire) {
                            let result = if fits_limit(&response, ipc::FRAME_LIMIT / 2) {
                                response
                            } else {
                                json!({"error":"response_too_large"})
                            };
                            let _ = ipc::write_ipc(&mut stream, &result);
                        }
                    }
                }
                _ => std::thread::sleep(Duration::from_millis(120)),
            }
        }
    });
    Ok(())
}

fn exchange(name: &str, args: &Value) -> Result<Value, &'static str> {
    let request = json!({"name":name,"arguments":args});
    if !fits_limit(&request, ipc::REQUEST_LIMIT) {
        return Err("request_too_large");
    }
    let mut stream = ipc::LocalAddress::workspace()
        .connect_host()
        .map_err(|_| "workspace_disabled")?;
    ipc::write_ipc(&mut stream, &request)?;
    ipc::read_with_deadline(&mut stream, ipc::FRAME_LIMIT, Duration::from_secs(300))
        .map_err(|_| "outcome_unknown")?
        .ok_or("outcome_unknown")
}

pub(crate) fn call(name: &str, args: &Value) -> Value {
    match exchange(name, args) {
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
            let hint=match code{
                "workspace_disabled"=>"Open this copy of the desktop app and enable workspace access in Settings.",
                "note_conflict"|"duplicate_note_target"=>"Refresh the list, review current notes and deduplicate shared targets. No note in this batch was changed.",
                "invalid_arguments"|"request_too_large"=>"Check the tool schema or split the request into smaller batches.",
                _=>"Check the desktop and current state before retrying. Do not repeat an uncertain write.",
            };
            json!({"content":[{"type":"text","text":format!("{code}: {hint}")}],"isError":true})
        }
    }
}
