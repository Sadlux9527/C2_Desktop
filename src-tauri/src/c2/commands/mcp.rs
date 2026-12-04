//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.

/// This computer's MCP servers, offered to Claude (see c2ly_core::mcp).
#[tauri::command]
pub(crate) async fn set_mcp(servers: Vec<c2ly_core::mcp::ServerConfig>) {
    c2ly_core::mcp::configure(servers).await;
}

/// Start the configured MCP servers now and report their tools, or why one failed.
#[tauri::command]
pub(crate) async fn test_mcp() -> serde_json::Value {
    c2ly_core::mcp::list().await
}
#[tauri::command]
pub(crate) fn mcp_status() -> serde_json::Value {
    c2ly_core::mcp::status()
}

/// Start one MCP server again now.
#[tauri::command]
pub(crate) async fn mcp_reconnect(name: String) -> serde_json::Value {
    c2ly_core::mcp::reconnect(&name).await
}

/// The MCP servers already set up in Claude Desktop and Claude Code on this computer.
#[tauri::command]
pub(crate) fn import_mcp() -> serde_json::Value {
    c2ly_core::mcp::import_official()
}
