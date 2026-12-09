//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use c2ly_protocol::ClientMsg;

/// Conversations: what the user types goes to the server over the live connection.
#[tauri::command]
pub(crate) fn chat_send(
    session: Option<String>,
    text: String,
    model: Option<String>,
    effort: Option<String>,
) -> Result<(), String> {
    c2ly_core::chat::send(ClientMsg::ChatSend {
        session,
        text,
        model,
        effort,
        images: Vec::new(),
        folder: None,
        plan: None,
        place: None,
        ask: None,
        agent: None,
        id: None,
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn chat_stop(session: String) -> Result<(), String> {
    c2ly_core::chat::send(ClientMsg::ChatStop { session }).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn chat_list() -> Result<(), String> {
    c2ly_core::chat::send(ClientMsg::ChatList).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn chat_history(session: String) -> Result<(), String> {
    c2ly_core::chat::send(ClientMsg::ChatHistory {
        session,
        before: None,
    })
    .map_err(|e| e.to_string())
}
