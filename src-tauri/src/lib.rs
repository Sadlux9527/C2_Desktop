//! C2 Desktop：官方 C2 Cloud 当内核（经 bridge.json 的本机 WebSocket 连它），这里只是界面壳。
//! 页面连 bridge 在 src/bridge.ts；页面要的本机能力走 native 命令（src-tauri/src/native）。

mod kernel;
mod native;

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

/// 页面调原生操作：native.call(op, args)
#[tauri::command]
async fn native(app: AppHandle, window: WebviewWindow, op: String, args: Option<Value>) -> Result<Value, String> {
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
    tauri::async_runtime::spawn_blocking(move || kernel::launch(&id, exe)).await.map_err(|e| e.to_string())?
}

/// 打开 / 叫出窗口 / 重启官方内核：action = open | window | restart
#[tauri::command]
async fn kernel_ctl(id: Option<String>, action: String, exe: Option<String>) -> Result<Value, String> {
    let id = kernel::kernel_id(id);
    tauri::async_runtime::spawn_blocking(move || kernel::ctl(&id, &action, exe)).await.map_err(|e| e.to_string())?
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
    if let (Ok(p), Some(w)) = (std::env::var("C2DESK_START"), ctx.config_mut().app.windows.first_mut()) {
        w.url = tauri::WebviewUrl::App(p.into());
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![native, kernel_info, kernel_launch, kernel_ctl, relaunch])
        .on_window_event(native::on_window_event)
        .build(ctx)
        .expect("启动失败")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => native::shutdown(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main(app),
            _ => {
                let _ = app;
            }
        });
}
