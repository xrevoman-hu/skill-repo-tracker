//! GUI-owned workspace access. The binary supplies only the local transport.
use crate::{agent_actions, agent_tools, ApiResponse, AppState};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Manager, State};

pub type Start = fn(AppHandle, Arc<AtomicBool>) -> Result<(), &'static str>;

#[derive(Default)]
pub(crate) struct Session {
    pub(crate) start: Option<Start>,
    active: Mutex<Option<Arc<AtomicBool>>>,
}

impl Session {
    fn change(
        &self,
        action: &str,
        start: impl FnOnce(Arc<AtomicBool>) -> Result<(), &'static str>,
    ) -> Result<bool, &'static str> {
        let mut current = self.active.lock().map_err(|_| "workspace_unavailable")?;
        let enabled = current
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Acquire));
        match action {
            "enable" if !enabled => {
                let flag = Arc::new(AtomicBool::new(true));
                start(Arc::clone(&flag))?;
                *current = Some(flag);
                Ok(true)
            }
            "disable" => {
                if let Some(old) = current.take() {
                    old.store(false, Ordering::Release);
                }
                Ok(false)
            }
            "status" | "enable" => Ok(enabled),
            _ => Err("invalid_arguments"),
        }
    }
}

#[tauri::command]
pub(crate) fn agent_session(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
) -> ApiResponse<Value> {
    let session = &state.agent;
    match session.change(&action, |flag| {
        session.start.ok_or("workspace_unavailable")?(app, flag)
    }) {
        Ok(enabled) => ApiResponse::ok(json!({"enabled":enabled})),
        Err(code) => ApiResponse::err(
            code,
            "无法确认或更改本机工作区访问，请检查是否已有其他实例开启访问。",
            None,
        ),
    }
}

pub fn tools() -> Value {
    agent_tools::tools()
}

// Validate in the GUI process even if a client bypasses MCP discovery.
pub fn dispatch(app: &AppHandle, flag: &AtomicBool, request: &Value) -> Value {
    dispatch_request(app.state(), app, flag, request)
}

fn dispatch_request(
    state: State<'_, AppState>,
    desktop: &dyn agent_actions::Desktop,
    flag: &AtomicBool,
    request: &Value,
) -> Value {
    let args = &request["arguments"];
    let name = request["name"].as_str().unwrap_or_default();
    let response = agent_tools::resolve(name, args)
        .map_err(str::to_owned)
        .and_then(|tool| {
            if !flag.load(Ordering::Acquire) {
                return Err("workspace_disabled".into());
            }
            tauri::async_runtime::block_on(agent_actions::execute(
                &tool, args, state, desktop, flag,
            ))
        });
    if !flag.load(Ordering::Acquire) {
        return json!({"error":"workspace_disabled"});
    }
    match response {
        Ok(result) => json!({"result":result}),
        Err(code) => json!({"error":code}),
    }
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;
