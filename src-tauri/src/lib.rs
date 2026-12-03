//! C2 Desktop：可通过本机 bridge 连接官方窗口，也可手动接管到内置核心。
//! 页面连 bridge 在 src/bridge.ts；页面要的本机能力走 native 命令（src-tauri/src/native）。

mod c2;
mod kernel;
mod native;

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

/// 页面调原生操作：native.call(op, args)
#[tauri::command]
async fn native(
    app: AppHandle,
    window: WebviewWindow,
    op: String,
    args: Option<Value>,
) -> Result<Value, String> {
    native::dispatch(app, window, op, args.unwrap_or(Value::Null)).await
}

/// 读官方的 bridge.json，看进程在不在。
#[tauri::command]
fn kernel_info(id: Option<String>) -> Value {
    kernel::info(&kernel::kernel_id(id))
}

/// 官方没在跑时拉起它。
#[tauri::command]
async fn kernel_launch(id: Option<String>, exe: Option<String>) -> Result<Value, String> {
    let id = kernel::kernel_id(id);
    tauri::async_runtime::spawn_blocking(move || kernel::launch(&id, exe))
        .await
        .map_err(|e| e.to_string())?
}

/// 打开 / 叫出窗口 / 重启官方内核：action = open | window | hide | restart | quit
#[tauri::command]
async fn kernel_ctl(
    id: Option<String>,
    action: String,
    exe: Option<String>,
) -> Result<Value, String> {
    let id = kernel::kernel_id(id);
    tauri::async_runtime::spawn_blocking(move || kernel::ctl(&id, &action, exe))
        .await
        .map_err(|e| e.to_string())?
}

/// 更新装好后重启自己（走正常退出，终端会收掉）。
#[tauri::command]
fn relaunch(app: AppHandle) {
    app.request_restart();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut ctx = tauri::generate_context!();
    // 开发用：C2DESK_START=tests/smoke/index.html 让主窗口直接打开某个页面（冒烟测试）。
    // 要在建窗口前换：Windows 上窗口刚建好时 url() 还是 about:blank，拼不出地址
    if let (Ok(p), Some(w)) = (
        std::env::var("C2DESK_START"),
        ctx.config_mut().app.windows.first_mut(),
    ) {
        w.url = tauri::WebviewUrl::App(p.into());
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(c2::Core::default())
        .invoke_handler(tauri::generate_handler![
            native,
            kernel_info,
            kernel_launch,
            kernel_ctl,
            relaunch,
            c2::core_prepare,
            c2::start,
            c2::stop,
            c2::is_running,
            c2::network_back,
            c2::core_snapshot,
            c2::core_send_tracked,
            c2::core_forget_send,
            c2::consent_reply,
            c2::control,
            c2::set_consent,
            c2::set_consent_deny,
            c2::set_writes_in_folder,
            c2::set_network,
            c2::set_folders,
            c2::set_keep_running,
            c2::core_prefs,
            c2::core_proxy,
            c2::mcp_prefs::mcp_prefs,
            c2::quit_app,
            c2::probe_link,
            c2::pause,
            c2::resume,
            c2::commands::new_worktree,
            c2::commands::installer_code,
            c2::commands::set_hooks,
            c2::commands::set_mcp,
            c2::commands::test_mcp,
            c2::commands::mcp_status,
            c2::commands::mcp_reconnect,
            c2::commands::import_mcp,
            c2::commands::list_dir,
            c2::commands::find_file,
            c2::commands::read_text,
            c2::commands::run_shell,
            c2::commands::read_attachment,
            c2::commands::set_member_name,
            c2::commands::seats,
            c2::commands::undo_change,
            c2::commands::save_text,
            c2::commands::backup_append,
            c2::commands::backup_finish,
            c2::commands::backup_list,
            c2::commands::backup_remove,
            c2::commands::backup_read,
            c2::commands::pick_files,
            c2::commands::file_stat,
            c2::commands::file_read,
            c2::commands::download_begin,
            c2::commands::download_write,
            c2::commands::download_end,
            c2::commands::download_show,
            c2::commands::conv_begin,
            c2::commands::conv_write,
            c2::commands::conv_end,
            c2::commands::conv_digest,
            c2::commands::conv_read,
            c2::commands::conv_remove,
            c2::commands::conv_list,
            c2::commands::conv_events,
            c2::commands::conv_search,
            c2::commands::pick_folder,
            c2::commands::notify,
            c2::commands::clipboard_code,
            c2::commands::open_url,
            c2::commands::open_in_editor,
            c2::commands::chat_send,
            c2::commands::chat_stop,
            c2::commands::chat_list,
            c2::commands::chat_history
        ])
        .on_window_event(|w, e| {
            c2::window_event(w, e);
            native::on_window_event(w, e);
        })
        .build(ctx)
        .expect("启动失败")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                c2ly_core::browser::shutdown();
                native::shutdown();
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main(app),
            _ => {
                let _ = app;
            }
        });
}
