//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use c2ly_protocol::ClientMsg;
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};
/// A new Git worktree of the repository holding `root`, for a conversation of its own.
#[tauri::command]
pub(crate) async fn new_worktree(root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || c2ly_core::folders::new_worktree(&root))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// The invite or seat card the Windows installer was downloaded with (its file name,
/// written by the installer beside the app's settings), once: the file goes once read.
#[tauri::command]
pub(crate) fn installer_code(app: AppHandle) -> Option<String> {
    let path = app.path().app_config_dir().ok()?.join("installer-name.txt");
    let name = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    c2ly_core::join_code_in_name(name.trim())
}

/// Whether the project's own Claude Code hooks (.claude/settings.json) run on this computer.
#[tauri::command]
pub(crate) fn set_hooks(on: bool) {
    c2ly_core::hooks::set_enabled(on);
}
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
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", &command]);
        c
    };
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

// like a backup (c2-backup-YYYYMMDD-HHMMSS.tgz) directly in that folder.

fn backup_name_ok(name: &str) -> bool {
    let b = name.as_bytes();
    // c2-backup-YYYYMMDD-HHMMSS.tgz: 29 characters.
    name.len() == 29
        && name.starts_with("c2-backup-")
        && name.ends_with(".tgz")
        && b[18] == b'-'
        && b[10..18].iter().chain(&b[19..25]).all(u8::is_ascii_digit)
}

fn backup_path(dir: &str, name: &str, part: bool) -> Result<std::path::PathBuf, String> {
    let d = std::path::Path::new(dir);
    if !backup_name_ok(name) || !d.is_absolute() || !d.is_dir() {
        return Err("not a backup in the backup folder".into());
    }
    Ok(d.join(if part {
        format!("{name}.part")
    } else {
        name.to_string()
    }))
}

/// Write one part of a backup arriving from the server (the first part starts the file).
#[tauri::command]
pub(crate) fn backup_append(
    dir: String,
    name: String,
    data: String,
    first: bool,
) -> Result<(), String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    let p = backup_path(&dir, &name, true)?;
    let mut f = if first {
        std::fs::File::create(&p)
    } else {
        std::fs::OpenOptions::new().append(true).open(&p)
    }
    .map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())
}

/// The backup has arrived whole: it takes its name; its size.
#[tauri::command]
pub(crate) fn backup_finish(dir: String, name: String) -> Result<u64, String> {
    let (part, file) = (
        backup_path(&dir, &name, true)?,
        backup_path(&dir, &name, false)?,
    );
    std::fs::rename(&part, &file).map_err(|e| e.to_string())?;
    std::fs::metadata(&file)
        .map(|m| m.len())
        .map_err(|e| e.to_string())
}

/// The backups in the folder, newest first: {name, size, at}.
#[tauri::command]
pub(crate) fn backup_list(dir: String) -> Vec<serde_json::Value> {
    let mut v: Vec<serde_json::Value> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            let m = e.metadata().ok().filter(|m| m.is_file())?;
            backup_name_ok(&name).then(|| serde_json::json!({ "name": name, "size": m.len() }))
        })
        .collect();
    v.sort_by(|a, b| b["name"].as_str().cmp(&a["name"].as_str()));
    v
}

/// Remove one backup (the window keeps as many as the owner chose), or a part left over.
#[tauri::command]
pub(crate) fn backup_remove(dir: String, name: String, part: bool) -> Result<(), String> {
    std::fs::remove_file(backup_path(&dir, &name, part)?).map_err(|e| e.to_string())
}

/// A piece of a backup, to send it back to the server: base64 of up to `len` bytes from
/// `offset`, and whether that was the end.
#[tauri::command]
pub(crate) fn backup_read(
    dir: String,
    name: String,
    offset: u64,
    len: u64,
) -> Result<(String, bool), String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(backup_path(&dir, &name, false)?).map_err(|e| e.to_string())?;
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.take(len.min(4 << 20))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok((
        base64::engine::general_purpose::STANDARD.encode(&buf),
        offset + buf.len() as u64 >= size,
    ))
}

/// Files the user themself offered for their cloud container: dropped on the window or
/// chosen in the system's picker. The page may read only these, and only to send them,
/// so nothing shown in the window can make the app read another file of this computer.
fn offered() -> &'static Mutex<std::collections::HashSet<PathBuf>> {
    static O: std::sync::OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    O.get_or_init(Default::default)
}

pub(super) fn offer(paths: &[PathBuf]) {
    let mut o = offered().lock().unwrap_or_else(|e| e.into_inner());
    if o.len() + paths.len() > 2000 {
        o.clear();
    }
    o.extend(paths.iter().cloned());
}

fn offered_file(path: &str) -> Result<std::fs::File, String> {
    if !offered()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(std::path::Path::new(path))
    {
        return Err("this file was not dropped or chosen here".into());
    }
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if !f.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("a folder cannot be sent; compress it first".into());
    }
    Ok(f)
}

/// The system's file picker, for files to send to the cloud container: their paths.
#[tauri::command]
pub(crate) async fn pick_files(app: AppHandle) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    let paths: Vec<PathBuf> =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_files())
            .await
            .ok()
            .flatten()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect();
    offer(&paths);
    paths.iter().map(|p| p.display().to_string()).collect()
}

/// The name and size of an offered file.
#[tauri::command]
pub(crate) fn file_stat(path: String) -> Result<serde_json::Value, String> {
    let size = offered_file(&path)?
        .metadata()
        .map_err(|e| e.to_string())?
        .len();
    let name = std::path::Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(serde_json::json!({ "name": name, "size": size }))
}

/// A part of an offered file (base64), at most 1 MB, from `offset`.
#[tauri::command]
pub(crate) fn file_read(path: String, offset: u64, len: u64) -> Result<String, String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};
    let mut f = offered_file(&path)?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.take(len.min(1 << 20))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

/// A file coming from the cloud container: written part by part to a name of its own
/// in the Downloads folder, under a temporary name until it is whole.
struct Download {
    file: std::fs::File,
    part: PathBuf,
    dir: PathBuf,
    name: String,
}

fn downloads() -> &'static Mutex<std::collections::HashMap<String, Download>> {
    static D: std::sync::OnceLock<Mutex<std::collections::HashMap<String, Download>>> =
        std::sync::OnceLock::new();
    D.get_or_init(Default::default)
}

/// The files this app finished downloading: the only ones it shows in their folder.
fn downloaded() -> &'static Mutex<std::collections::HashSet<PathBuf>> {
    static D: std::sync::OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    D.get_or_init(Default::default)
}

/// The name a file from the container gets on this computer: its last component, with
/// nothing a file system or a shell reads as more than a name, never hidden, never
/// empty, never one of Windows' device names.
fn download_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut clean: String = last
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    clean = clean
        .trim()
        .trim_start_matches('.')
        .trim_end_matches(['.', ' '])
        .to_string();
    let stem = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if clean.is_empty() || device {
        clean = format!("file{}{}", if clean.is_empty() { "" } else { "-" }, clean);
    }
    if clean.chars().count() > 150 {
        let ext: String = clean
            .rsplit_once('.')
            .map(|(_, e)| format!(".{e}"))
            .filter(|e| e.chars().count() <= 12)
            .unwrap_or_default();
        clean = clean
            .chars()
            .take(150 - ext.chars().count())
            .collect::<String>()
            + &ext;
    }
    clean
}

/// `report.xlsx`, then `report (1).xlsx`, `report (2).xlsx`…
fn numbered_name(name: &str, n: u32) -> String {
    if n == 0 {
        return name.to_string();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.chars().count() <= 12 => {
            format!("{stem} ({n}).{ext}")
        }
        _ => format!("{name} ({n})"),
    }
}

/// Start a download: a temporary file in the Downloads folder. The page names the file,
/// never the folder, so nothing shown in the window can write anywhere else.
#[tauri::command]
pub(crate) fn download_begin(app: AppHandle, id: String, name: String) -> Result<(), String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = download_name(&name);
    let mut all = downloads().lock().unwrap_or_else(|e| e.into_inner());
    if all.len() >= 8 {
        return Err("too many downloads at once".into());
    }
    let mut made = None;
    for n in 0..1000u32 {
        let part = dir.join(format!(".{}.c2part", numbered_name(&name, n)));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
        {
            Ok(file) => {
                made = Some((file, part));
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    let (file, part) = made.ok_or("no free name in the Downloads folder")?;
    all.insert(
        id,
        Download {
            file,
            part,
            dir,
            name,
        },
    );
    Ok(())
}

/// The next part of a download (base64, at most 1 MB): the bytes written so far.
#[tauri::command]
pub(crate) fn download_write(id: String, data: String) -> Result<u64, String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1 << 20 {
        return Err("a part is at most 1 MB".into());
    }
    let mut all = downloads().lock().unwrap_or_else(|e| e.into_inner());
    let d = all.get_mut(&id).ok_or("this download is not known here")?;
    d.file.write_all(&bytes).map_err(|e| e.to_string())?;
    d.file
        .metadata()
        .map(|m| m.len())
        .map_err(|e| e.to_string())
}

/// End a download. Whole (`ok`): it takes a free name in the Downloads folder, which is
/// returned; nothing there is overwritten. Otherwise what was written is removed.
#[tauri::command]
pub(crate) fn download_end(id: String, ok: bool) -> Result<String, String> {
    let Some(d) = downloads()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    else {
        return Err("this download is not known here".into());
    };
    if !ok {
        let _ = std::fs::remove_file(&d.part);
        return Ok(String::new());
    }
    d.file.sync_all().map_err(|e| e.to_string())?;
    for n in 0..1000u32 {
        let to = d.dir.join(numbered_name(&d.name, n));
        // A hard link fails when the name is taken, where a rename would replace it.
        match std::fs::hard_link(&d.part, &to) {
            Ok(()) => {
                let _ = std::fs::remove_file(&d.part);
                downloaded()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(to.clone());
                return Ok(to.display().to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                let _ = std::fs::remove_file(&d.part);
                return Err(e.to_string());
            }
        }
    }
    let _ = std::fs::remove_file(&d.part);
    Err("no free name in the Downloads folder".into())
}

/// Show a file this app downloaded in its folder (Finder, Explorer, the file manager).
#[tauri::command]
pub(crate) fn download_show(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !downloaded()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(&p)
    {
        return Err("this file was not downloaded here".into());
    }
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg("-R").arg(&p).spawn();
    #[cfg(windows)]
    let r = std::process::Command::new("explorer")
        .arg(format!("/select,{}", p.display()))
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open")
        .arg(p.parent().unwrap_or(&p))
        .spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// Conversations that moved to this computer: one file each, in the official app's own
/// folder (both programs read the same ones), one folder per account. For a moved
/// conversation this file is the only copy, so it is written under another name, synced,
/// and only then given its name; nothing here removes one unless asked for that very one.
fn conv_dir(app: &AppHandle, account: &str) -> Result<PathBuf, String> {
    let plain = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    if !plain(account) {
        return Err("no account to keep conversations for".into());
    }
    Ok(app
        .path()
        .data_dir()
        .map_err(|e| e.to_string())?
        .join("com.c2ly.cloud")
        .join("conversations")
        .join(account))
}

fn conv_id_ok(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn conv_path(app: &AppHandle, account: &str, id: &str) -> Result<PathBuf, String> {
    if !conv_id_ok(id) {
        return Err("not a conversation".into());
    }
    Ok(conv_dir(app, account)?.join(format!("{id}.c2conv")))
}

/// The SHA-256 and the size of what a file holds on disk now.
fn disk_digest(path: &std::path::Path) -> Result<serde_json::Value, String> {
    use sha2::Digest;
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut sha = sha2::Sha256::new();
    let size = std::io::copy(&mut f, &mut sha).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "digest": format!("{:x}", sha.finalize()), "size": size }))
}

/// Start receiving a conversation's package.
#[tauri::command]
pub(crate) fn conv_begin(app: AppHandle, account: String, id: String) -> Result<(), String> {
    begin_archive(&conv_path(&app, &account, &id)?)
}
fn begin_archive(to: &std::path::Path) -> Result<(), String> {
    let dir = to.parent().ok_or("not a conversation")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        o.mode(0o600);
    }
    o.open(to.with_extension("part"))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The next part of the package (base64, at most 1 MB): the bytes written so far.
#[tauri::command]
pub(crate) fn conv_write(
    app: AppHandle,
    account: String,
    id: String,
    data: String,
) -> Result<u64, String> {
    write_archive(&conv_path(&app, &account, &id)?, &data)
}
fn write_archive(to: &std::path::Path, data: &str) -> Result<u64, String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1 << 20 {
        return Err("a part is at most 1 MB".into());
    }
    let mut f = std::fs::OpenOptions::new()
        .append(true)
        .open(to.with_extension("part"))
        .map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    f.metadata().map(|m| m.len()).map_err(|e| e.to_string())
}

/// The package is whole (`ok`): it is synced to disk, takes its name, and what the disk
/// then holds is hashed: that SHA-256, not what passed through memory, is what the
/// server is told. Otherwise what was written is removed.
#[tauri::command]
pub(crate) async fn conv_end(
    app: AppHandle,
    account: String,
    id: String,
    ok: bool,
) -> Result<serde_json::Value, String> {
    let to = conv_path(&app, &account, &id)?;
    tauri::async_runtime::spawn_blocking(move || end_archive(&to, ok))
        .await
        .map_err(|e| e.to_string())?
}
fn end_archive(to: &std::path::Path, ok: bool) -> Result<serde_json::Value, String> {
    let part = to.with_extension("part");
    if !ok {
        let _ = std::fs::remove_file(&part);
        return Ok(serde_json::Value::Null);
    }
    // Windows flushes a file only through a handle that may write it.
    std::fs::OpenOptions::new()
        .append(true)
        .open(&part)
        .and_then(|f| f.sync_all())
        .and_then(|()| std::fs::rename(&part, to))
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    if let Some(dir) = to.parent() {
        let _ = std::fs::File::open(dir).and_then(|d| d.sync_all()); // the new name itself, on disk
    }
    disk_digest(to)
}

/// The SHA-256 and size of a conversation kept on this computer, read from disk.
#[tauri::command]
pub(crate) async fn conv_digest(
    app: AppHandle,
    account: String,
    id: String,
) -> Result<serde_json::Value, String> {
    let path = conv_path(&app, &account, &id)?;
    tauri::async_runtime::spawn_blocking(move || disk_digest(&path))
        .await
        .map_err(|e| e.to_string())?
}

/// A part of a conversation's package (base64, at most 1 MB), to send it back.
#[tauri::command]
pub(crate) fn conv_read(
    app: AppHandle,
    account: String,
    id: String,
    offset: u64,
    len: u64,
) -> Result<String, String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};
    let mut f =
        std::fs::File::open(conv_path(&app, &account, &id)?).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.take(len.min(1 << 20))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

/// Remove one conversation from this computer (it is on the server again, or the owner
/// deleted it).
#[tauri::command]
pub(crate) fn conv_remove(app: AppHandle, account: String, id: String) -> Result<(), String> {
    let path = conv_path(&app, &account, &id)?;
    let _ = std::fs::remove_file(path.with_extension("part"));
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}
fn conv_head(r: &mut impl std::io::BufRead) -> Option<serde_json::Value> {
    use std::io::{BufRead, Read};
    let mut line = String::new();
    r.take(64).read_line(&mut line).ok()?;
    if line.trim_end() != "C2CONV1" {
        return None;
    }
    line.clear();
    r.take(1 << 20).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

/// The conversations kept on this computer for an account: each with its id, its size
/// and its head. A file that is not a whole package is not one of them.
#[tauri::command]
pub(crate) fn conv_list(app: AppHandle, account: String) -> Vec<serde_json::Value> {
    let Ok(dir) = conv_dir(&app, &account) else {
        return Vec::new();
    };
    list_archives(&dir)
}
fn list_archives(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let mut all = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".c2conv").filter(|id| conv_id_ok(id)) else {
            continue;
        };
        let Ok(f) = std::fs::File::open(e.path()) else {
            continue;
        };
        let size = f.metadata().map(|m| m.len()).unwrap_or(0);
        let Some(head) = conv_head(&mut std::io::BufReader::new(f)) else {
            continue;
        };
        if head["id"] == id {
            all.push(serde_json::json!({ "id": id, "size": size, "head": head }));
        }
    }
    all
}

/// The timeline of a conversation kept on this computer: its events `[at, kind, text]`
/// in order, as the window draws them.
#[tauri::command]
pub(crate) fn conv_events(
    app: AppHandle,
    account: String,
    id: String,
) -> Result<Vec<serde_json::Value>, String> {
    read_archive(&conv_path(&app, &account, &id)?)
}
fn read_archive(path: &std::path::Path) -> Result<Vec<serde_json::Value>, String> {
    use std::io::BufRead;
    let mut r = std::io::BufReader::new(std::fs::File::open(path).map_err(|e| e.to_string())?);
    let head = conv_head(&mut r).ok_or("this file is not a conversation")?;
    let n = head["events"].as_u64().unwrap_or(0);
    let (mut events, mut line) = (Vec::new(), String::new());
    for _ in 0..n {
        line.clear();
        if r.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("this conversation's file is cut short".into());
        }
        events.push(serde_json::from_str(&line).map_err(|e| e.to_string())?);
    }
    Ok(events)
}

/// The conversations kept on this computer whose messages (the owner's or Claude's)
/// contain `q`, ignoring case: `{id, snippet}`, at most 50. The server's search does not
/// see them any more, and this works offline. Each file is read line by line; a line is
/// parsed only when its raw text could hold `q`. Off the main thread: it reads every file.
#[tauri::command]
pub(crate) async fn conv_search(
    app: AppHandle,
    account: String,
    q: String,
) -> Vec<serde_json::Value> {
    let lq = q.trim().to_lowercase();
    if lq.chars().count() < 2 {
        return Vec::new();
    }
    let Ok(dir) = conv_dir(&app, &account) else {
        return Vec::new();
    };
    tauri::async_runtime::spawn_blocking(move || conv_search_in(&dir, &lq))
        .await
        .unwrap_or_default()
}
fn conv_search_in(dir: &std::path::Path, lq: &str) -> Vec<serde_json::Value> {
    use std::io::BufRead;
    // JSON escapes these, so the raw line cannot be used to rule a line out.
    let plain = !lq.chars().any(|c| c == '"' || c == '\\' || c.is_control());
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= 50 {
            break;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".c2conv").filter(|id| conv_id_ok(id)) else {
            continue;
        };
        let Ok(f) = std::fs::File::open(e.path()) else {
            continue;
        };
        let mut r = std::io::BufReader::new(f);
        let Some(head) = conv_head(&mut r) else {
            continue;
        };
        let (n, mut line, mut found) = (head["events"].as_u64().unwrap_or(0), String::new(), None);
        for _ in 0..n {
            line.clear();
            if !matches!(r.read_line(&mut line), Ok(k) if k > 0) {
                break;
            }
            if plain && !line.to_lowercase().contains(lq) {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let (Some(kind), Some(text)) = (v[1].as_str(), v[2].as_str()) else {
                continue;
            };
            if (kind == "user" || kind == "text") && text.to_lowercase().contains(lq) {
                found = Some(conv_snippet(text, lq)); // the latest match is the one kept
            }
        }
        if let Some(snippet) = found {
            out.push(serde_json::json!({ "id": id, "snippet": snippet }));
        }
    }
    out
}

/// About 120 characters of `text` on one line around the first place it holds `lq`.
fn conv_snippet(text: &str, lq: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = flat.chars().collect();
    // Lowercasing can change a character's length: where each character starts in the
    // lowercased text maps the match back to a character.
    let (mut lower, mut at) = (String::new(), Vec::with_capacity(chars.len()));
    for c in &chars {
        at.push(lower.len());
        lower.extend(c.to_lowercase());
    }
    let hit = lower
        .find(lq)
        .map(|b| at.partition_point(|&x| x <= b).saturating_sub(1))
        .unwrap_or(0);
    let start = hit.saturating_sub(45);
    let end = (start + 120).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 {
        s.insert(0, '…');
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

/// The system's folder picker; the chosen folder, or none if cancelled.
#[tauri::command]
pub(crate) async fn pick_folder(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
        .await
        .ok()
        .flatten()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.display().to_string())
}

/// A system notification (the window decides when one is wanted).
#[tauri::command]
pub(crate) fn notify(title: String, body: String, sound: bool) {
    let clip = |s: &str| {
        s.chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect::<String>()
    };
    let (title, body) = (clip(&title), clip(&body));
    #[cfg(target_os = "macos")]
    {
        let q = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "display notification \"{}\" with title \"{}\"{}",
            q(&body),
            q(&title),
            if sound { " sound name \"Glass\"" } else { "" }
        );
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let x = |s: &str| {
            s.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('\'', "&apos;")
        };
        let audio = if sound { "" } else { "<audio silent='true'/>" };
        let ps = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; \
             $x = New-Object Windows.Data.Xml.Dom.XmlDocument; \
             $x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{}</toast>'); \
             [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('C2LY Desk').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
            x(&title), x(&body), audio
        );
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps])
            .creation_flags(c2ly_core::CREATE_NO_WINDOW) // no window flashing up per notification
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("notify-send")
            .args([&title, &body])
            .spawn();
        let _ = sound;
    }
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

/// Open a link (the sign-in page) in the system browser. Only https links.
#[tauri::command]
pub(crate) fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("only https links open".into());
    }
    open_any(&url)
}

/// Hand a URL or a file to whatever the OS opens it with.
fn open_any(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(target).spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", target])
        .spawn();
    #[cfg(target_os = "linux")]
    let r = std::process::Command::new("xdg-open").arg(target).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// Open a file of a project folder in the owner's editor, at a line: VS Code, Cursor
/// and Windsurf through their URL schemes (they work without the command-line tools),
/// a JetBrains IDE through its launcher (whichever is installed), "system" with
/// whatever the OS opens the file with.
#[tauri::command]
pub(crate) fn open_in_editor(
    editor: String,
    root: String,
    rel: String,
    line: Option<u32>,
) -> Result<(), String> {
    // A bare name or a partial path the answer used: the one file it names in the tree.
    let rel = match c2ly_core::folders::find(&root, &rel)
        .map_err(|e| e.to_string())?
        .as_slice()
    {
        [one] => one.clone(),
        [] => {
            return Err(format!(
                "no file {rel} in {root} (not in any subfolder either)"
            ))
        }
        many => return Err(format!("{rel} is in several places: {}", many.join(", "))),
    };
    let path = std::path::Path::new(&root).join(&rel);
    let abs = path.to_string_lossy().replace('\\', "/");
    match editor.as_str() {
        "vscode" | "cursor" | "windsurf" => {
            let p: String = abs
                .trim_start_matches('/')
                .chars()
                .map(|c| match c {
                    ' ' => "%20".to_string(),
                    '#' => "%23".to_string(),
                    '?' => "%3F".to_string(),
                    '%' => "%25".to_string(),
                    c => c.to_string(),
                })
                .collect();
            let at = line.map(|l| format!(":{l}")).unwrap_or_default();
            open_any(&format!("{editor}://file/{p}{at}"))
        }
        "jetbrains" => {
            let l = line.unwrap_or(1).to_string();
            for cli in [
                "rider",
                "idea",
                "webstorm",
                "pycharm",
                "clion",
                "goland",
                "phpstorm",
                "rustrover",
            ] {
                if std::process::Command::new(cli)
                    .args(["--line", &l])
                    .arg(&path)
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
            }
            #[cfg(target_os = "macos")]
            for app in [
                "Rider",
                "IntelliJ IDEA",
                "WebStorm",
                "PyCharm",
                "CLion",
                "GoLand",
                "PhpStorm",
                "RustRover",
            ] {
                if std::process::Command::new("open")
                    .args(["-a", app])
                    .arg(&path)
                    .status()
                    .is_ok_and(|s| s.success())
                {
                    return Ok(());
                }
            }
            Err("no JetBrains IDE found; install its command-line launcher (Tools > Create Command-line Launcher)".into())
        }
        _ => open_any(&abs),
    }
}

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

#[cfg(test)]
mod archive_tests {
    use super::*;
    /// 写到一半中断：只留 .part，正式文件（上一份）不动，重来一次从头写；核对的是磁盘上的字节。
    #[test]
    fn interrupted_move_keeps_the_old_file_and_a_retry_is_whole() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use sha2::Digest;
        let dir = tempfile::tempdir().unwrap();
        let id = "00000000-0000-0000-0000-000000000002";
        let to = dir.path().join("acct").join(format!("{id}.c2conv"));
        let pack = |text: &str| format!("C2CONV1\n{{\"id\":\"{id}\",\"events\":1}}\n[3,\"user\",\"{text}\"]\n");
        let send = |data: &str| write_archive(&to, &STANDARD.encode(data)).unwrap();
        begin_archive(&to).unwrap();
        send(&pack("old"));
        end_archive(&to, true).unwrap();

        begin_archive(&to).unwrap();
        send("C2CONV1\n{");
        // 到这里断电
        assert_eq!(std::fs::read_to_string(&to).unwrap(), pack("old"));
        assert_eq!(list_archives(to.parent().unwrap()).len(), 1);

        begin_archive(&to).unwrap();
        let whole = pack("new");
        send(&whole[..20]);
        assert_eq!(send(&whole[20..]), whole.len() as u64);
        let done = end_archive(&to, true).unwrap();
        assert_eq!(done["digest"], format!("{:x}", sha2::Sha256::digest(&whole)));
        assert_eq!(done["size"], whole.len());
        assert_eq!(done, disk_digest(&to).unwrap()); // 丢了确认：重开后重新算出同一个值
        assert!(!to.with_extension("part").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(to.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }

        begin_archive(&to).unwrap();
        send("x");
        assert!(end_archive(&to, false).unwrap().is_null());
        assert_eq!(std::fs::read_to_string(&to).unwrap(), whole);
    }
    #[test]
    fn lists_opens_and_searches_complete_packages_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let id = "00000000-0000-0000-0000-000000000001";
        let file = dir.path().join(format!("{id}.c2conv"));
        let data =
            format!("C2CONV1\n{{\"id\":\"{id}\",\"events\":1}}\n[3,\"user\",\"Fixture text\"]\n");
        std::fs::write(&file, &data).unwrap();
        std::fs::write(dir.path().join(format!("{id}.part")), &data).unwrap();
        assert_eq!(list_archives(dir.path()).len(), 1);
        assert_eq!(read_archive(&file).unwrap()[0][2], "Fixture text");
        assert_eq!(conv_search_in(dir.path(), "fixture")[0]["id"], id);
        assert_eq!(std::fs::read_to_string(file).unwrap(), data);
    }
}
