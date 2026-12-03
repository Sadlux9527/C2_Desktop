//! 官方 C2 Cloud 内核：找 bridge.json、看进程在不在、不在就拉起来。
//! bridge.json 的 token 只经命令返回给页面（内存里用），这里不落盘、不打日志。

use serde_json::{json, Value};
use std::path::PathBuf;

pub const DEFAULT_ID: &str = "com.c2ly.cloud";

/// 内核的 bundle id / identifier；测试时用 C2_KERNEL_ID 指到别的副本（例如 com.c2ly.cloud.bgtest）。
pub fn kernel_id(id: Option<String>) -> String {
    id.filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("C2_KERNEL_ID").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| DEFAULT_ID.to_string())
}

/// 官方用 Tauri 的 app_config_dir()：macOS ~/Library/Application Support/<id>，Windows %APPDATA%\<id>，Linux ~/.config/<id>
fn config_dir(id: &str) -> Option<PathBuf> {
    Some(dirs::config_dir()?.join(id))
}

pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .creation_flags(0x0800_0000)
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")),
            Err(_) => true,
        }
    }
}

/// { id, found, alive, port, token, pid, version }；没有 bridge.json 时 found=false。
pub fn info(id: &str) -> Value {
    let Some(path) = config_dir(id).map(|d| d.join("bridge.json")) else { return json!({ "id": id, "found": false, "alive": false }) };
    let Ok(text) = std::fs::read_to_string(&path) else { return json!({ "id": id, "found": false, "alive": false }) };
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let pid = v["pid"].as_u64().unwrap_or(0) as u32;
    json!({
        "id": id, "found": true, "alive": pid_alive(pid),
        "port": v["port"], "token": v["token"], "pid": pid, "version": v["version"],
    })
}

/// 找 Windows 上装好的官方 exe：注册表卸载项里的 DisplayIcon，退到常见安装位置。
#[cfg(windows)]
fn windows_exe() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    for root in ["HKCU", "HKLM"] {
        let key = format!(r"{root}\Software\Microsoft\Windows\CurrentVersion\Uninstall\C2 Cloud");
        if let Ok(o) = std::process::Command::new("reg").args(["query", &key, "/v", "DisplayIcon"]).creation_flags(0x0800_0000).output() {
            let s = String::from_utf8_lossy(&o.stdout);
            if let Some(line) = s.lines().find(|l| l.contains("DisplayIcon")) {
                if let Some(p) = line.split("REG_SZ").nth(1) {
                    let p = PathBuf::from(p.trim().trim_matches('"').split(',').next().unwrap_or("").trim());
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
    }
    let mut cands = vec![];
    for base in [std::env::var("LOCALAPPDATA").ok(), std::env::var("ProgramFiles").ok()].into_iter().flatten() {
        for exe in ["C2 Cloud.exe", "c2ly-desktop.exe"] {
            cands.push(PathBuf::from(&base).join("C2 Cloud").join(exe));
        }
    }
    cands.into_iter().find(|p| p.exists())
}

/// 拉起官方内核。已在运行时不动它（macOS 上再 open 会触发 Reopen 把官方窗口叫出来）。
/// exe：Windows 上自定义安装位置时由页面传入。
pub fn launch(id: &str, exe: Option<String>) -> Result<Value, String> {
    let cur = info(id);
    if cur["alive"].as_bool() == Some(true) {
        return Ok(json!({ "launched": false, "running": true }));
    }
    start(id, exe)
}

/// open：没在跑就拉起；window：把官方窗口叫出来（再启动一次，官方的单实例 / Reopen 会显示窗口）；restart：关掉再开；hide：把官方窗口收起来。
pub fn ctl(id: &str, action: &str, exe: Option<String>) -> Result<Value, String> {
    match action {
        "open" => launch(id, exe),
        "window" => start(id, exe),
        "hide" => Ok(json!({ "hidden": hide(info(id)["pid"].as_u64().unwrap_or(0) as u32) })),
        "restart" => {
            let pid = info(id)["pid"].as_u64().unwrap_or(0) as u32;
            if pid_alive(pid) {
                #[cfg(unix)]
                unsafe {
                    libc::kill(pid as libc::pid_t, libc::SIGTERM);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    let _ = std::process::Command::new("taskkill").args(["/PID", &pid.to_string()]).creation_flags(0x0800_0000).output();
                }
                let t0 = std::time::Instant::now();
                while pid_alive(pid) {
                    if t0.elapsed() > std::time::Duration::from_secs(10) {
                        return Err("C2 没有退出".into());
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
            }
            start(id, exe)
        }
        _ => Err(format!("不认识的动作 {action}")),
    }
}

/// 官方还没有后台模式时，由壳把它的窗口收起来。macOS 等同按 ⌘H（Dock 图标还在）；
/// Windows 只最小化：窗口真隐藏后，restart 用的 taskkill 找不到窗口，关不掉它。
#[cfg(target_os = "macos")]
fn hide(pid: u32) -> bool {
    use objc2_app_kit::NSRunningApplication;
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t).is_some_and(|a| a.hide())
}

#[cfg(windows)]
fn hide(pid: u32) -> bool {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, ShowWindowAsync, SW_SHOWMINNOACTIVE};
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let ctx = &mut *(l.0 as *mut (u32, bool));
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid == ctx.0 && IsWindowVisible(h).as_bool() && GetWindowTextLengthW(h) > 0 {
            let _ = ShowWindowAsync(h, SW_SHOWMINNOACTIVE);
            ctx.1 = true;
        }
        true.into()
    }
    let mut ctx = (pid, false);
    if pid != 0 {
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut ctx as *mut _ as isize)) };
    }
    ctx.1
}

#[cfg(not(any(target_os = "macos", windows)))]
fn hide(_pid: u32) -> bool {
    false
}

fn start(id: &str, exe: Option<String>) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        match exe.filter(|s| !s.is_empty()) {
            Some(app) => cmd.arg(app),
            None => cmd.args(["-b", id]),
        };
        let out = cmd.output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() { format!("没找到 {id}，先装官方 C2 Cloud") } else { err });
        }
        Ok(json!({ "launched": true }))
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = id; // Windows 按安装位置找，不看 id
        let path = exe.filter(|s| !s.is_empty()).map(PathBuf::from).or_else(windows_exe).ok_or("没找到官方 C2 Cloud，先安装它，或在设置里填 exe 位置")?;
        // DETACHED_PROCESS：官方程序不跟着本程序的控制台
        std::process::Command::new(&path).creation_flags(0x0000_0008).spawn().map_err(|e| e.to_string())?;
        Ok(json!({ "launched": true, "path": path }))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let path = exe.filter(|s| !s.is_empty()).ok_or("这个系统上要指定官方程序位置")?;
        std::process::Command::new(&path).spawn().map_err(|e| e.to_string())?;
        Ok(json!({ "launched": true }))
    }
}
