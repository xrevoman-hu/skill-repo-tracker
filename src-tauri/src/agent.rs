//! GUI-owned workspace access. The binary supplies only the local transport.
use crate::{agent_actions, agent_tools, credential_guides, ApiResponse, AppState};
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
            "status" | "guide" | "enable" => Ok(enabled),
            _ => Err("invalid_arguments"),
        }
    }
}

#[tauri::command]
pub(crate) fn agent_session(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
    client: Option<String>,
) -> ApiResponse<Value> {
    let session = &state.agent;
    let result = (|| {
        let enabled = session.change(&action, |flag| {
            session.start.ok_or("workspace_unavailable")?(app, flag)
        })?;
        let mut response = json!({"enabled":enabled});
        if action == "guide" {
            let executable = std::env::current_exe().map_err(|_| "agent_bridge_unavailable")?;
            let path = executable.to_str().ok_or("agent_bridge_unavailable")?;
            let client = client.as_deref().ok_or("invalid_agent_client")?;
            response["guide"] = json!(credential_guides::workspace(client, path)?);
        }
        Ok::<_, &'static str>(response)
    })();
    match result {
        Ok(value) => ApiResponse::ok(value),
        Err(code) => ApiResponse::err(
            code,
            "无法更改本机工作区访问或生成说明，请检查是否已有其他实例开启访问。",
            None,
        ),
    }
}

pub fn tools() -> Value {
    agent_tools::tools()
}

// Validate in the GUI process even if a client bypasses MCP discovery.
pub fn dispatch(app: &AppHandle, flag: &AtomicBool, request: &Value) -> Value {
    let args = &request["arguments"];
    let name = request["name"].as_str().unwrap_or_default();
    let response = agent_tools::resolve(name, args)
        .map_err(str::to_owned)
        .and_then(|tool| {
            if !flag.load(Ordering::Acquire) {
                return Err("workspace_disabled".into());
            }
            tauri::async_runtime::block_on(agent_actions::execute(
                &tool,
                args,
                app.state::<AppState>(),
                Some(app),
                flag,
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
