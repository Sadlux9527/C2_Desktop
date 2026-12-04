//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use tauri::{AppHandle, Manager};

/// The invite or seat card the Windows installer was downloaded with (its file name,
/// written by the installer beside the app's settings), once: the file goes once read.
#[tauri::command]
pub(crate) fn installer_code(app: AppHandle) -> Option<String> {
    let path = app.path().app_config_dir().ok()?.join("installer-name.txt");
    let name = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    c2ly_core::join_code_in_name(name.trim())
}

/// The name a new employee joining with a seat card goes by, for the next sign-in.
#[tauri::command]
pub(crate) fn set_member_name(name: String) {
    let n = name.trim().chars().take(40).collect::<String>();
    *c2ly_core::MEMBER_NAME
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = (!n.is_empty()).then_some(n);
}

/// How many seats the company's server has free (its public seats.json), if it says.
#[tauri::command]
pub(crate) async fn seats(url: String) -> Option<serde_json::Value> {
    c2ly_core::fetch_json(&url).await
}

/// Whether `s` has the shape of the code Claude's sign-in page gives ("Copy code"): two
/// runs of letters, digits, `_` and `-`, joined by one `#`.
fn sign_in_code_shape(s: &str) -> bool {
    let Some((a, b)) = s.split_once('#') else {
        return false;
    };
    let part = |p: &str| {
        (20..=256).contains(&p.len())
            && p.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    };
    part(a) && part(b)
}

/// The sign-in code on the clipboard, if the clipboard holds one and nothing else: the
/// window never sees anything else that was copied.
#[tauri::command]
pub(crate) fn clipboard_code() -> Option<String> {
    #[cfg(target_os = "macos")]
    let out = std::process::Command::new("pbpaste").output();
    #[cfg(windows)]
    let out = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard"])
            .creation_flags(c2ly_core::CREATE_NO_WINDOW)
            .output()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let out = std::process::Command::new("sh")
        .args([
            "-c",
            "wl-paste -n 2>/dev/null || xclip -o -selection clipboard 2>/dev/null",
        ])
        .output();
    let text = String::from_utf8(out.ok()?.stdout).ok()?;
    let text = text.trim();
    (text.len() <= 600 && sign_in_code_shape(text)).then(|| text.to_string())
}
