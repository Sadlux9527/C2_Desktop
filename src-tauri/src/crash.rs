//! 出错留记录：页面报的错和 Rust 的 panic 写进日志（tauri-plugin-log，在应用的日志文件夹），
//! panic 另写一份报告，下次启动时提示；启动失败弹系统对话框，不再一闪就没。
//! 只记错误信息、调用栈、版本和系统。网址只留到主机，长串和登录码打码（凭据不落盘）。

use regex::Regex;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

/// 上次 panic 的报告。下次启动时改名成 crash-<秒>.txt 留着，再提示一次
const PENDING: &str = "last-crash.txt";
/// 留几份旧报告
const KEEP: usize = 5;

static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// 跟 Tauri 的 app_log_dir 一样的位置；建窗口之前就要用，那时还没有 AppHandle
pub fn guess_dir(identifier: &str) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        dirs::home_dir().map(|h| h.join("Library/Logs").join(identifier))
    } else {
        dirs::data_local_dir().map(|d| d.join(identifier).join("logs"))
    }
}

pub fn set_dir(dir: PathBuf) {
    *DIR.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
}

fn dir() -> Option<PathBuf> {
    DIR.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

static URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)\b((?:https?|wss?)://[^/\s?#"'<>)\]]+)[^\s"'<>)\]]*"#).unwrap());
/// 登录码、激活码、卡密：四个一组用 - 连起来
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b[A-Z0-9]{4}(?:-[A-Z0-9]{4})+\b").unwrap());
/// token、c2ly1. 长码这类：32 个字符以上不带 / 和 . 的一串
static LONG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_\-+=]{32,}").unwrap());

/// 去掉可能是凭据的部分：网址只留主机，登录码和长串换成 …
pub fn scrub(s: &str) -> String {
    let s = URL.replace_all(s, |c: &regex::Captures| {
        let all = &c[0];
        let host = &c[1];
        if all.len() > host.len() { format!("{host}/…") } else { host.to_string() }
    });
    let s = CODE.replace_all(&s, "…");
    LONG.replace_all(&s, "…").into_owned()
}

fn now() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

fn head(what: &str) -> String {
    format!(
        "Urd {} {what}\n时间（UTC）：{}\n系统：{} {}\n",
        env!("CARGO_PKG_VERSION"),
        now(),
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

fn panic_text(info: &std::panic::PanicHookInfo) -> String {
    let msg = info
        .payload()
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "（没有说明）".into());
    let at = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
    let thread = std::thread::current().name().unwrap_or("?").to_string();
    let bt = std::backtrace::Backtrace::force_capture();
    scrub(&format!("{}线程：{thread}\n位置：{at}\n原因：{msg}\n\n调用栈：\n{bt}\n", head("出错")))
}

/// 装 panic 钩子：先写报告和日志，再交给原来的钩子（照常打印、照常退出）
pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let text = panic_text(info);
        log::error!(target: "urd_desktop_lib::panic", "{text}");
        if let Some(d) = dir() {
            let _ = std::fs::create_dir_all(&d);
            let _ = std::fs::write(d.join(PENDING), &text);
        }
        prev(info);
    }));
}

/// 启动失败：写一份报告，弹系统对话框说原因和日志在哪
pub fn startup_failed(err: &str) {
    let text = scrub(&format!("{}原因：{err}\n", head("启动失败")));
    let file = dir().map(|d| {
        let _ = std::fs::create_dir_all(&d);
        let f = d.join("startup-error.txt");
        let _ = std::fs::write(&f, &text);
        f
    });
    eprintln!("{text}");
    let where_ = file.map(|f| format!("\n\n记录在：{}", f.display())).unwrap_or_default();
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Urd 启动失败")
        .set_description(format!("{}{where_}", scrub(err)))
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

/// 上次是不是 panic 退出的：有就把报告改名留着，返回它的路径；只提示这一次
pub fn take_pending(d: &Path) -> Option<PathBuf> {
    let p = d.join(PENDING);
    if !p.is_file() {
        return None;
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|t| t.as_secs())
        .unwrap_or(0);
    let kept = d.join(format!("crash-{secs}.txt"));
    std::fs::rename(&p, &kept).ok()?;
    prune(d);
    Some(kept)
}

fn prune(d: &Path) {
    let Ok(rd) = std::fs::read_dir(d) else { return };
    let mut old: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("crash-") && n.ends_with(".txt"))
        })
        .collect();
    old.sort();
    while old.len() > KEEP {
        let _ = std::fs::remove_file(old.remove(0));
    }
}

/// 页面报的错（未处理的异常、Promise 拒绝、界面渲染出错），打码后写进日志
#[tauri::command]
pub fn log_error(text: String) {
    let text: String = text.chars().take(8000).collect();
    log::error!(target: "urd_desktop_lib::web", "{}", scrub(&text));
}

/// 上次意外退出的报告；没有就是 null
#[tauri::command]
pub fn last_crash(app: tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let d = app.path().app_log_dir().ok()?;
    take_pending(&d).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_keeps_hosts_and_hides_codes_and_tokens() {
        let s = scrub(
            "fetch https://c2ly.com/s/abcd?token=SECRET failed; wss://a.test:8443/link; code ABCD-EFGH-JKLM-NPQR; \
             invite K7QM-3XPA; c2ly1.eyJ1Ijoid3NzOi8vYS50ZXN0OjEiLCJjIjoiQ09ERS1BIn0; at src/components/Chat.tsx:12",
        );
        assert!(s.contains("https://c2ly.com/…"), "{s}");
        assert!(s.contains("wss://a.test:8443/…"), "{s}");
        for gone in ["SECRET", "/s/abcd", "ABCD-EFGH", "K7QM-3XPA", "eyJ1Ijoid3Nz"] {
            assert!(!s.contains(gone), "{gone} 还在：{s}");
        }
        assert!(s.contains("src/components/Chat.tsx:12"), "{s}");
    }

    const CHILD_DIR: &str = "URD_CRASH_TEST_DIR";

    /// 由下一条测试在单独的进程里跑：panic 钩子整个进程共用，同一进程里别的测试线程
    /// 这时 panic（c2::tests 故意让连接失败）也会写进这份报告
    #[test]
    #[ignore = "只在 panic_writes_a_report_that_is_picked_up_once 起的子进程里跑"]
    fn panic_in_own_process() {
        let Some(d) = std::env::var_os(CHILD_DIR) else { return };
        set_dir(PathBuf::from(d));
        install_panic_hook();
        panic!("测试用的 panic https://x.test/p?k=SECRET");
    }

    #[test]
    fn panic_writes_a_report_that_is_picked_up_once() {
        let d = tempfile::tempdir().unwrap();
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "crash::tests::panic_in_own_process", "--include-ignored"])
            .env(CHILD_DIR, d.path())
            .output()
            .unwrap();
        assert!(!out.status.success(), "子进程该 panic：{}", String::from_utf8_lossy(&out.stdout));
        let text = std::fs::read_to_string(d.path().join(PENDING)).unwrap();
        assert!(text.contains("测试用的 panic https://x.test/…"), "{text}");
        assert!(!text.contains("SECRET"));
        assert!(text.contains(env!("CARGO_PKG_VERSION")));
        let kept = take_pending(d.path()).expect("该有上次的报告");
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), text);
        assert!(take_pending(d.path()).is_none(), "只提示一次");
    }

    #[test]
    fn keeps_only_the_newest_reports() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..8 {
            std::fs::write(d.path().join(format!("crash-{}.txt", 1000 + i)), "x").unwrap();
        }
        std::fs::write(d.path().join(PENDING), "y").unwrap();
        take_pending(d.path()).unwrap();
        let n = std::fs::read_dir(d.path()).unwrap().count();
        assert_eq!(n, KEEP);
    }
}
