//! Adapted from c2lycloud/c2-cloud-client 162274b apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors. See third-party/c2-cloud-client.
pub(crate) mod commands;
mod identity;

use c2ly_core::{
    consent::{Ask, Consent, Mode},
    supervisor::{run_device_loop, Control},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    url: String,
    pin: String,
    profile: Option<String>,
    root: String,
    alt: Option<String>,
    proxy: Option<String>,
    wait: u64,
    consent: String,
    deny_ask: bool,
    writes_in_folder: bool,
    net: bool,
    folders: Vec<String>,
}
struct Prepared {
    conn: Connection,
    identity: identity::Identity,
}
struct Running {
    ctl: Arc<Control>,
    task: tauri::async_runtime::JoinHandle<()>,
}
#[derive(Default)]
struct Lifecycle {
    prepared: Option<Prepared>,
    running: Option<Running>,
}
#[derive(Clone, Serialize)]
struct Event {
    generation: u64,
    seq: u64,
    name: String,
    payload: Value,
}
#[derive(Default)]
struct Events {
    outbox: BTreeMap<String, Value>,
    generation: u64,
    seq: u64,
    latest: BTreeMap<String, Event>,
    pending: BTreeMap<u64, (Event, oneshot::Sender<bool>)>,
}
impl Events {
    fn event(&mut self, name: &str, payload: Value) -> Event {
        self.seq += 1;
        Event {
            generation: self.generation,
            seq: self.seq,
            name: name.into(),
            payload,
        }
    }
    fn queue_question(&mut self, generation: u64, ask: Ask) -> Option<Event> {
        if self.generation != generation {
            return None;
        }
        self.pending.retain(|_, (_, tx)| !tx.is_closed());
        let id = self.seq + 1;
        let event = self.event(
            "c2ly-consent",
            json!({"id": id, "tool": ask.tool, "summary": ask.summary}),
        );
        self.pending.insert(id, (event.clone(), ask.reply));
        Some(event)
    }

    fn answer(&mut self, id: u64, allow: bool) -> bool {
        self.pending.remove(&id).is_some_and(|(_, tx)| tx.send(allow).is_ok())
    }

    fn snapshot(&mut self) -> Value {
        self.pending.retain(|_, (_, tx)| !tx.is_closed());
        json!({
            "generation": self.generation,
            "seq": self.seq,
            "outbox": self.outbox.values().collect::<Vec<_>>(),
            "events": self.latest.values().chain(self.pending.values().map(|(e, _)| e)).collect::<Vec<_>>()
        })
    }

    fn reset(&mut self) {
        self.generation += 1;
        self.latest.clear();
        self.pending.clear();
        self.outbox.clear();
    }
}
#[derive(Default)]
pub struct Core {
    embedded: std::sync::atomic::AtomicBool,
    keep_running: std::sync::atomic::AtomicBool,
    prefs: Mutex<Value>,
    lifecycle: AsyncMutex<Lifecycle>,
    events: Mutex<Events>,
    consent: Mutex<Option<Arc<Consent>>>,
}

#[tauri::command]
pub async fn core_prepare(
    state: State<'_, Core>,
    connection: Connection,
) -> Result<String, String> {
    let mut lifecycle = state.lifecycle.lock().await;
    if lifecycle.running.is_some() {
        return Err("请先断开内置核心".into());
    }
    lifecycle.prepared = None;
    if Mode::parse(&connection.consent).is_none() || connection.consent.trim().is_empty() {
        return Err("请选择权限模式".into());
    }
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let identity = identity::Identity::read(connection.profile.as_deref())?;
        Ok::<_, &'static str>(Prepared {
            conn: connection,
            identity,
        })
    })
    .await
    .map_err(|_| "设备身份预检中断")??;
    let id = prepared.identity.device_id.clone();
    lifecycle.prepared = Some(prepared);
    Ok(id)
}

fn install_asker(app: AppHandle, generation: u64, consent: &Consent) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Ask>();
    consent.set_asker(tx);
    tauri::async_runtime::spawn(async move {
        while let Some(ask) = rx.recv().await {
            let state = app.state::<Core>();
            let mut events = state.events.lock().unwrap();
            if let Some(event) = events.queue_question(generation, ask) {
                let _ = app.emit("core-event", event);
            }
        }
    });
}

fn report(app: &AppHandle, generation: u64, line: String) {
    let state = app.state::<Core>();
    let mut events = state.events.lock().unwrap();
    if events.generation != generation {
        return;
    }
    let (name, value) = match line.split_once(':') {
        Some((
            kind @ ("status" | "usage" | "member" | "endpoint" | "policy" | "chat" | "activity"
            | "update"),
            data,
        )) => (
            format!("c2ly-{kind}"),
            if kind == "status" {
                Value::from(data)
            } else {
                serde_json::from_str(data).unwrap_or_else(|_| Value::from(data))
            },
        ),
        _ => ("c2ly-log".into(), Value::from(line)),
    };
    if name == "c2ly-chat" && value["kind"] == "accepted" {
        if let Some(id) = value["text"].as_str() {
            events.outbox.remove(id);
        }
    }
    let event = events.event(&name, value);
    if matches!(
        name.as_str(),
        "c2ly-status" | "c2ly-usage" | "c2ly-member" | "c2ly-endpoint" | "c2ly-policy"
    ) {
        events.latest.insert(name, event.clone());
    }
    let _ = app.emit("core-event", event);
}

#[tauri::command]
pub async fn start(app: AppHandle, state: State<'_, Core>) -> Result<(), String> {
    let mut life = state.lifecycle.lock().await;
    if life.running.is_some() {
        return Err("内置核心已运行".into());
    }
    if crate::kernel::info(crate::kernel::DEFAULT_ID)["alive"] == true {
        return Err("请先退出官方 C2 Cloud，再连接".into());
    }
    identity::check_backend()?;
    let prepared = life.prepared.as_ref().ok_or("请先预检设备身份并载入权限")?;
    let conn = &prepared.conn;
    let root = if conn.root.trim().is_empty() {
        app.path()
            .home_dir()
            .map_err(|_| "找不到主目录")?
            .join("C2 Cloud")
    } else {
        PathBuf::from(conn.root.trim())
    };
    std::fs::create_dir_all(&root).map_err(|_| "不能创建工作目录")?;
    let root = c2ly_core::plain_path(root.canonicalize().map_err(|_| "不能打开工作目录")?);
    let consent = Consent::new(Mode::parse(&conn.consent).ok_or("权限模式无效")?);
    consent.set_deny(conn.deny_ask);
    c2ly_core::sandbox::set_local_network(conn.net);
    c2ly_core::device::set_writes_in_folder(conn.writes_in_folder);
    c2ly_core::folders::set(&conn.folders);
    let generation = {
        let mut e = state.events.lock().unwrap();
        e.reset();
        e.generation
    };
    install_asker(app.clone(), generation, &consent);
    *state.consent.lock().unwrap() = Some(consent.clone());
    let Prepared { identity, conn } = life.prepared.take().unwrap();
    identity.install();
    c2ly_core::identity::set_profile(conn.profile.as_deref().unwrap_or(""));
    c2ly_core::tls::set_pin(Some(conn.pin));
    c2ly_core::set_proxy(conn.proxy);
    c2ly_core::set_alt(conn.alt.filter(|s| !s.is_empty()));
    c2ly_core::set_connect_timeout(conn.wait);
    let ctl = Control::new();
    let signal = ctl.clone();
    let task = tauri::async_runtime::spawn(async move {
        run_device_loop(&conn.url, None, root, signal, consent, &|line| {
            report(&app, generation, line)
        })
        .await;
    });
    life.running = Some(Running { ctl, task });
    Ok(())
}

#[tauri::command]
pub async fn stop(state: State<'_, Core>) -> Result<(), String> {
    let mut life = state.lifecycle.lock().await;
    life.prepared = None;
    if let Some(run) = life.running.take() {
        run.ctl.stop();
        let result = run.task.await;
        *state.consent.lock().unwrap() = None;
        state.events.lock().unwrap().pending.clear();
        keyring::set_default_credential_builder(keyring::default::default_credential_builder());
        c2ly_core::set_proxy(None);
        result.map_err(|_| "连接任务异常退出")?;
    }
    Ok(())
}
#[tauri::command]
pub async fn is_running(state: State<'_, Core>) -> Result<bool, ()> {
    Ok(state.lifecycle.lock().await.running.is_some())
}
#[tauri::command]
pub async fn network_back(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.nudge();
    }
    Ok(())
}
#[tauri::command]
pub fn core_snapshot(state: State<Core>) -> Value {
    state
        .embedded
        .store(true, std::sync::atomic::Ordering::Relaxed);
    state.events.lock().unwrap().snapshot()
}
#[tauri::command]
pub fn consent_reply(state: State<Core>, id: u64, allow: bool) -> bool {
    state.events.lock().unwrap().answer(id, allow)
}
#[tauri::command]
pub fn control(msg: Value) -> Result<(), String> {
    let msg =
        serde_json::from_value::<c2ly_protocol::ClientMsg>(msg).map_err(|_| "请求格式错误")?;
    c2ly_core::chat::send(msg).map_err(|_| "尚未连接".into())
}
#[tauri::command]
pub async fn set_consent(state: State<'_, Core>, mode: String) -> Result<(), String> {
    let mode = Mode::parse(&mode).ok_or("权限模式无效")?;
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.consent = mode.as_str().into();
    }
    if let Some(c) = state.consent.lock().unwrap().as_ref() {
        c.set_mode(mode);
    }
    Ok(())
}
#[tauri::command]
pub async fn set_consent_deny(state: State<'_, Core>, on: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.deny_ask = on;
    }
    if let Some(c) = state.consent.lock().unwrap().as_ref() {
        c.set_deny(on);
    }
    Ok(())
}
#[tauri::command]
pub async fn set_writes_in_folder(state: State<'_, Core>, on: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.writes_in_folder = on;
    }
    c2ly_core::device::set_writes_in_folder(on);
    Ok(())
}
#[tauri::command]
pub async fn set_network(state: State<'_, Core>, allowed: bool) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.net = allowed;
    }
    c2ly_core::sandbox::set_local_network(allowed);
    Ok(())
}
#[tauri::command]
pub async fn set_folders(state: State<'_, Core>, folders: Vec<String>) -> Result<(), ()> {
    let mut life = state.lifecycle.lock().await;
    if let Some(p) = &mut life.prepared {
        p.conn.folders.clone_from(&folders);
    }
    c2ly_core::folders::set(&folders);
    Ok(())
}

#[cfg(test)]
mod tests;

#[tauri::command]
pub fn set_keep_running(state: State<Core>, on: bool) {
    state
        .keep_running
        .store(on, std::sync::atomic::Ordering::Relaxed);
}
pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            commands::offer(paths)
        }
        tauri::WindowEvent::CloseRequested { api, .. }
            if window.label() == "main"
                && window
                    .state::<Core>()
                    .keep_running
                    .load(std::sync::atomic::Ordering::Relaxed) =>
        {
            api.prevent_close();
            let _ = window.hide();
        }
        tauri::WindowEvent::CloseRequested { .. }
            if window.label() == "main"
                && window
                    .state::<Core>()
                    .embedded
                    .load(std::sync::atomic::Ordering::Relaxed) =>
        {
            for (label, child) in window.app_handle().webview_windows() {
                if label.starts_with("pop-") {
                    let _ = child.close();
                }
            }
        }
        _ => {}
    }
}
#[tauri::command]
pub fn core_prefs(state: State<Core>, patch: Option<serde_json::Map<String, Value>>) -> Value {
    let mut prefs = state.prefs.lock().unwrap();
    if let Some(patch) = patch {
        if !prefs.is_object() {
            *prefs = json!({});
        }
        prefs.as_object_mut().unwrap().extend(patch);
    }
    prefs.clone()
}
#[tauri::command]
pub async fn probe_link(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.probe();
    }
    Ok(())
}
#[tauri::command]
pub async fn pause(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.pause();
    }
    Ok(())
}
#[tauri::command]
pub async fn resume(state: State<'_, Core>) -> Result<(), ()> {
    if let Some(run) = &state.lifecycle.lock().await.running {
        run.ctl.resume();
    }
    Ok(())
}

/// Rust owns the pending send until its protocol acknowledgement, including when
/// the WebView is between reload and listen(). Nothing is written to storage.
#[tauri::command]
pub fn core_send_tracked(state: State<Core>, entry: Value) -> Result<(), String> {
    let msg: c2ly_protocol::ClientMsg =
        serde_json::from_value(entry["msg"].clone()).map_err(|_| "消息格式错误")?;
    let c2ly_protocol::ClientMsg::ChatSend { id: Some(id), .. } = &msg else {
        return Err("消息缺少确认 ID".into());
    };
    let id = id.clone();
    let mut events = state.events.lock().unwrap();
    c2ly_core::chat::send(msg).map_err(|_| "尚未连接")?;
    events.outbox.insert(id, entry);
    Ok(())
}
#[tauri::command]
pub fn core_forget_send(state: State<Core>, id: String) {
    state.events.lock().unwrap().outbox.remove(&id);
}
