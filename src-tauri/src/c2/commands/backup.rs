//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.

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
