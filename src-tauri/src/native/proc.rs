//! proc.run：直接跑一个程序（不经过 shell），有超时和输出上限。
//! 老页面写死了 /usr/bin/git 之类的路径；路径不存在时按文件名去 PATH 里找，Windows 上也能跑。

use super::{b64, expand, home, s, shown, R, READ_MAX};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(unix)]
const EXTRA_PATH: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

fn search_path() -> Vec<PathBuf> {
    let v: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    #[cfg(unix)]
    let v: Vec<PathBuf> = v.into_iter().chain(EXTRA_PATH.split(':').map(PathBuf::from)).collect();
    // Git 和 Node 的安装包默认目录：装的时候没勾「加到 PATH」，或者装完还没重新登录，PATH 里就没有
    #[cfg(windows)]
    let v: Vec<PathBuf> = v.into_iter()
        .chain([("ProgramFiles", r"Git\cmd"), ("LOCALAPPDATA", r"Programs\Git\cmd"), ("ProgramFiles", "nodejs")].into_iter()
            .filter_map(|(k, d)| std::env::var_os(k).map(|b| PathBuf::from(b).join(d))))
        .collect();
    v
}

const WIN_EXT: [&str; 4] = [".exe", ".cmd", ".bat", ".com"];

/// 一个名字在 Windows 上可能对应的文件名。npm 会在 npm.cmd 旁边放一个没有扩展名的 sh 脚本，所以原名排最后。
fn names(name: &str, windows: bool) -> Vec<String> {
    let lower = name.to_ascii_lowercase();
    if !windows || WIN_EXT.iter().any(|e| lower.ends_with(e)) {
        return vec![name.to_string()];
    }
    WIN_EXT.iter().map(|e| format!("{name}{e}")).chain([name.to_string()]).collect()
}

fn executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0);
    }
    #[cfg(not(unix))]
    true
}

fn find_command(dirs: &[PathBuf], candidates: &[String]) -> Option<PathBuf> {
    dirs.iter()
        .flat_map(|dir| candidates.iter().map(move |name| dir.join(name)))
        .find(|candidate| executable_file(candidate))
}

/// 找可执行文件：给的路径存在就用；否则按文件名在 PATH 里找（Windows 补 .exe/.cmd/.bat）。
pub fn resolve(exe: &str) -> Option<PathBuf> {
    let p = expand(exe, &home());
    let names = names(&p.file_name()?.to_string_lossy(), cfg!(windows));
    let here = p.parent().map(Path::to_path_buf);
    let dirs: Vec<_> = here.into_iter().chain(search_path()).collect();
    find_command(&dirs, &names)
}

/// 超时后连同它拉起的子进程一起停，不然子进程还占着输出管道，读输出会一直等下去。
fn kill_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
}

fn reader<R: Read + Send + 'static>(mut r: R, cap: usize) -> std::thread::JoinHandle<(Vec<u8>, bool)> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 65536];
        let mut truncated = false;
        loop {
            match r.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let room = cap.saturating_sub(out.len());
                    if n > room {
                        truncated = true;
                    }
                    out.extend_from_slice(&buf[..n.min(room)]);
                }
            }
        }
        (out, truncated)
    })
}

pub fn run(a: &Value) -> R {
    let exe_arg = s(a, "exe").filter(|e| !e.is_empty()).ok_or("缺少 exe")?;
    let exe = resolve(exe_arg).ok_or_else(|| format!("程序不存在：{exe_arg}"))?;
    let args: Vec<String> = a["args"].as_array().map(|v| v.iter().map(|x| x.as_str().map(String::from).unwrap_or_else(|| x.to_string())).collect()).unwrap_or_default();
    let timeout = Duration::from_millis(a["timeoutMs"].as_f64().map(|t| t.clamp(100.0, 600_000.0) as u64).unwrap_or(30_000));
    let cap = a["maxOutput"].as_u64().map(|c| c.clamp(1024, READ_MAX)).unwrap_or(1024 * 1024) as usize;
    let b64out = s(a, "encoding") == Some("base64");
    let stdin: Option<Vec<u8>> = match (s(a, "stdin"), s(a, "stdinB64")) {
        (Some(t), _) => Some(t.as_bytes().to_vec()),
        (None, Some(b)) => Some(b64().decode(b).map_err(|e| e.to_string())?),
        _ => None,
    };

    let mut cmd = Command::new(&exe);
    cmd.args(&args);
    // macOS / Linux：最小环境 + 常用 PATH（GUI 程序拿不到 shell 的 PATH）；Windows 照常继承，少了 SystemRoot 之类会跑不起来
    #[cfg(unix)]
    {
        cmd.env_clear();
        for k in ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "SHELL"] {
            if let Ok(v) = std::env::var(k) {
                cmd.env(k, v);
            }
        }
        cmd.env("PATH", EXTRA_PATH);
        // 自成一个进程组，超时好一起停
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(env) = a["env"].as_object() {
        for (k, v) in env {
            if let Some(v) = v.as_str() {
                cmd.env(k, v);
            }
        }
    }
    if let Some(cwd) = s(a, "cwd").filter(|c| !c.is_empty()) {
        cmd.current_dir(expand(cwd, &home()));
    }
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());

    let t0 = Instant::now();
    let mut child = cmd.spawn().map_err(|e| format!("启动失败：{e}"))?;
    if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || { let _ = w.write_all(&data); });
    }
    let out = reader(child.stdout.take().ok_or("no stdout")?, cap);
    let err = reader(child.stderr.take().ok_or("no stderr")?, cap);

    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) if t0.elapsed() >= timeout => {
                timed_out = true;
                kill_tree(&mut child);
                break child.wait().ok();
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break None,
        }
    };
    let (o, ot) = out.join().unwrap_or_default();
    let (e, et) = err.join().unwrap_or_default();
    let code = status.and_then(|s| s.code()).unwrap_or(-1);
    #[cfg(unix)]
    let signal = { use std::os::unix::process::ExitStatusExt; status.and_then(|s| s.signal()).unwrap_or(0) };
    #[cfg(not(unix))]
    let signal = 0;
    let text = |b: Vec<u8>| if b64out { b64().encode(b) } else { String::from_utf8_lossy(&b).into_owned() };
    Ok(json!({
        "code": code, "signal": signal, "stdout": text(o), "stderr": text(e),
        "truncated": ot || et, "timedOut": timed_out, "ms": t0.elapsed().as_millis() as u64, "exe": shown(&exe),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_names_prefer_real_programs() {
        assert_eq!(names("npm", true), ["npm.exe", "npm.cmd", "npm.bat", "npm.com", "npm"]);
        assert_eq!(names("Git.EXE", true), ["Git.EXE"]);
        assert_eq!(names("python3.11", true)[0], "python3.11.exe");
        assert_eq!(names("git", false), ["git"]);
    }

    #[cfg(unix)]
    #[test]
    fn skips_non_executable_command_and_uses_later_path_match() {
        use std::os::unix::fs::PermissionsExt;
        let dirs = tempfile::tempdir().unwrap();
        let first = dirs.path().join("first");
        let second = dirs.path().join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(first.join("probe-command"), "not executable").unwrap();
        let executable = second.join("probe-command");
        std::fs::write(&executable, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(find_command(&[first, second], &["probe-command".into()]), Some(executable));
    }

    /// 页面写死的 /usr/bin/git 换个目录也找得到
    #[test]
    fn falls_back_to_path() {
        let git = resolve("/no/such/dir/git").expect("本机应该有 git");
        assert!(git.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn timeout_stops_grandchildren() {
        let t = Instant::now();
        let r = run(&json!({ "exe": "/bin/sh", "args": ["-c", "sleep 20 & sleep 20; echo no"], "timeoutMs": 300 })).unwrap();
        assert_eq!(r["timedOut"], true);
        assert!(t.elapsed() < Duration::from_secs(5));
    }
}
