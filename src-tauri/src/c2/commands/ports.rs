//! Adapted from c2lycloud/c2-cloud-client crates/core/src/forward.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.

#[tauri::command]
pub(crate) async fn port_forward(port: u16, local: Option<u16>) -> Result<u16, String> {
    c2ly_core::forward::start(port, local)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn port_stop(local: u16) -> bool {
    c2ly_core::forward::stop(local)
}

#[tauri::command]
pub(crate) fn port_list() -> serde_json::Value {
    c2ly_core::forward::list()
}

pub(crate) fn port_stop_all() {
    let ports = c2ly_core::forward::list();
    if let Some(ports) = ports.as_array() {
        for port in ports {
            if let Some(local) = port.get("local").and_then(serde_json::Value::as_u64) {
                c2ly_core::forward::stop(local as u16);
            }
        }
    }
}
