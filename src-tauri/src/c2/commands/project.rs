//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use tauri::AppHandle;

/// A new Git worktree of the repository holding `root`, for a conversation of its own.
#[tauri::command]
pub(crate) async fn new_worktree(root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::new_worktree(&root))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Whether the project's own Claude Code hooks (.claude/settings.json) run on this computer.
#[tauri::command]
pub(crate) fn set_hooks(on: bool) {
    c2ly_core::hooks::set_enabled(on);
}
/// One directory of a project folder, for the side panel's file tree.
#[tauri::command]
pub(crate) async fn list_dir(root: String, rel: String) -> Result<Vec<(String, bool)>, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::list(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Where a path an answer named is in a project folder (see `folders::find`).
#[tauri::command]
pub(crate) async fn find_file(root: String, rel: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::find(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// A text file of a project folder, for the side panel.
#[tauri::command]
pub(crate) async fn read_text(root: String, rel: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::read(&root, &rel))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn windows_shell(command: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt;

    let mut cmd = std::process::Command::new("cmd");
    // /S removes the outer quotes. cmd reads the command verbatim, not as a C argv entry.
    cmd.args(["/S", "/C"])
        .raw_arg(format!("\"{command}\""))
        .creation_flags(c2ly_core::CREATE_NO_WINDOW);
    cmd
}

/// A command the owner typed after `!` in the composer, run in the project folder by
/// their own shell, as in Claude Code's bash mode: `{code, out}` (stdout and stderr
/// together, the end kept when long). Two minutes at most; the folder must be one of
/// theirs.
#[tauri::command]
pub(crate) async fn run_shell(root: String, command: String) -> Result<serde_json::Value, String> {
    const MAX: usize = 30_000;
    let dir = tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::allowed(&root))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let mut cmd = tokio::process::Command::from(windows_shell(&command));
    #[cfg(not(windows))]
    let mut cmd = {
        // A login shell: an app started from the Dock has a bare PATH otherwise.
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".into());
        let mut c = tokio::process::Command::new(shell);
        c.args(["-lc", &command]);
        c
    };
    cmd.current_dir(&dir)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output())
        .await
        .map_err(|_| "stopped after 2 minutes".to_string())?
        .map_err(|e| e.to_string())?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    let err = String::from_utf8_lossy(&out.stderr);
    if !err.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&err);
    }
    if text.len() > MAX {
        let mut cut = text.len() - MAX;
        while !text.is_char_boundary(cut) {
            cut += 1;
        }
        text = format!("…\n{}", &text[cut..]);
    }
    Ok(serde_json::json!({ "code": out.status.code(), "out": text }))
}

/// An image dropped on the window, as an attachment `{media_type, data}` (base64).
#[tauri::command]
pub(crate) async fn read_attachment(path: String) -> Result<serde_json::Value, String> {
    let media = match std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => return Err("not an image".into()),
    };
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    if bytes.len() > 5 * 1024 * 1024 {
        return Err("larger than 5 MB".into());
    }
    use base64::Engine;
    Ok(
        serde_json::json!({ "media_type": media, "data": base64::engine::general_purpose::STANDARD.encode(&bytes) }),
    )
}

/// Undo one of the agent's file changes shown in the panel.
#[tauri::command]
pub(crate) async fn undo_change(
    root: String,
    rel: String,
    old: Option<String>,
    new: String,
    edit: bool,
    all: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        c2ly_core::folders::undo(&root, &rel, old.as_deref(), &new, edit, all)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Save `text` to a file the owner picks (suggesting `name`); where it went, or none if
/// cancelled.
#[tauri::command]
pub(crate) async fn save_text(
    app: AppHandle,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let (kind, ext) = if name.ends_with(".html") {
            ("HTML", "html")
        } else {
            ("Markdown", "md")
        };
        app.dialog()
            .file()
            .set_file_name(&name)
            .add_filter(kind, &[ext])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[cfg(all(test, windows))]
#[test]
fn preserves_windows_shell_quotes_and_compound_commands() {
    let out = windows_shell(r#"echo "one two" & echo three"#).output().unwrap();
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert_eq!(stdout.lines().map(str::trim_end).collect::<Vec<_>>(), ["\"one two\"", "three"]);
}
