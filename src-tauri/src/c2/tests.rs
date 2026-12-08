//! Loopback integration of the pinned supervisor, protocol, OS-independent identity
//! adapter, and first-task consent. No external service or real keychain is used.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use c2ly_protocol::{
    crypto::{verify_b64, DeviceKey},
    transport::{mux, recv_json},
    ClientMsg, RpcRequest, RpcResponse, ServerMsg, PLANE_CONTROL, PLANE_DEVICE, PROTOCOL_VERSION,
};
use sha2::{Digest, Sha256};
use tokio::{
    net::TcpListener,
    time::{timeout, Duration},
};
use tokio_rustls::{
    rustls::{
        pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer},
        ServerConfig,
    },
    TlsAcceptor,
};
use zeroize::Zeroizing;

#[tokio::test]
async fn unexpected_exit_clears_running_and_reports_failure() {
    let core = Core::default();
    let (reply, answer) = oneshot::channel();
    let generation = {
        let mut events = core.events.lock().unwrap();
        events.reset();
        let generation = events.generation;
        events.queue_question(generation, Ask { tool: "fixture".into(), summary: "".into(), reply }).unwrap();
        generation
    };
    for panics in [true, false] {
        let (exit, task, finished, run) = controlled_connection(generation, panics);
        core.lifecycle.lock().await.running = Some(run);
        assert!(core.is_running().await);
        exit.send(()).unwrap();
        let mut emitted = None;
        watch_connection(&core, generation, task, finished, |event| emitted = Some(event)).await;
        assert!(!core.is_running().await, "finished connection still reports running");
        let emitted = emitted.unwrap();
        assert_eq!(emitted.generation, generation);
        assert_eq!(emitted.name, "c2ly-status");
        assert_eq!(emitted.payload, "stopped|连接任务异常退出");
        assert_eq!(core.events.lock().unwrap().snapshot()["events"][0]["payload"], emitted.payload);
    }
    assert!(answer.await.is_err(), "unanswered permission must not survive the task");
}

fn controlled_connection(generation: u64, panics: bool) -> (
    oneshot::Sender<()>,
    tauri::async_runtime::JoinHandle<()>,
    oneshot::Sender<bool>,
    Running,
) {
    let (exit, wait) = oneshot::channel();
    let task = tauri::async_runtime::JoinHandle::Tokio(tokio::spawn(async move {
        wait.await.unwrap();
        assert!(!panics, "controlled connection failure");
    }));
    let (finished, completed) = oneshot::channel();
    (exit, task, finished, Running { generation, ctl: Control::new(), wake: Arc::new(Notify::new()), completed })
}

#[tokio::test]
async fn stopped_connection_observer_ignores_a_new_generation() {
    let core = Core::default();
    core.events.lock().unwrap().reset();
    let (exit, task, finished, old) = controlled_connection(1, false);
    let (exit_new, task_new, finished_new, new) = controlled_connection(2, false);
    let mut life = core.lifecycle.lock().await;
    life.running = Some(old);
    exit.send(()).unwrap();
    let state = &core;
    tokio::join!(
        watch_connection(&core, 1, task, finished, |_| panic!("stopped connection reported failure")),
        async move {
            halt(state, &mut life).await.unwrap();
            state.events.lock().unwrap().reset();
            life.running = Some(new);
            drop(life);
        }
    );
    assert!(core.is_running().await);
    assert!(core.events.lock().unwrap().latest.is_empty());
    exit_new.send(()).unwrap();
    let mut life = core.lifecycle.lock().await;
    tokio::join!(
        watch_connection(&core, 2, task_new, finished_new, |_| panic!("stopped connection reported failure")),
        async move {
            halt(state, &mut life).await.unwrap();
            drop(life);
        }
    );
}

#[test]
fn non_json_update_notice_is_routed_as_log() {
    let (name, value) = classify_report_line("update: notice ignored: fixture".into());
    assert_eq!(name, "c2ly-log");
    assert_eq!(value, Value::from("update: notice ignored: fixture"));
}

#[test]
fn json_update_notice_keeps_update_event_route() {
    let (name, value) = classify_report_line("update: {\"version\":\"1.2\"}".into());
    assert_eq!(name, "c2ly-update");
    assert_eq!(value["version"], "1.2");
}

#[test]
fn core_snapshot_keeps_pending_sends_when_the_connection_changes() {
    let mut events = Events::default();
    let held = json!({"msg": {"id": "first"}, "account": "c1", "sent": false});
    let sent = json!({"msg": {"id": "second"}, "account": "c2", "sent": true});
    events.outbox.insert("first".into(), held.clone());
    events.outbox.insert("second".into(), sent.clone());

    events.reset();

    assert_eq!(events.snapshot()["outbox"], json!([held, sent]));
}

#[tokio::test]
async fn pinned_login_consent_messages_and_reconnect() {
    // These settings are process-wide in the upstream core. Run the entire scenario
    // in its own test process (including proxy env overrides), even under cargo test.
    const CHILD: &str = "C2DESK_LOOPBACK_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "c2::tests::pinned_login_consent_messages_and_reconnect",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env_remove("C2LY_KEY_FILE")
            .env("NO_PROXY", "")
            .env("no_proxy", "")
            .env_remove("HTTPS_PROXY")
            .env_remove("https_proxy")
            .env_remove("ALL_PROXY")
            .env_remove("all_proxy")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    timeout(Duration::from_secs(20), loopback())
        .await
        .expect("loopback scenario timed out");
}


async fn loopback() {
    let root = tempfile::tempdir().unwrap();
    let seed = [28; 32];
    let expected = DeviceKey::from_seed(&seed).device_id();
    identity::Identity::decode("device-key".into(), Zeroizing::new(STANDARD.encode(seed)))
        .unwrap()
        .install();
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let pin = format!("{:x}", Sha256::digest(cert.cert.der()));
    let config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.cert.der().clone()],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der())),
        )
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("wss://{}", listener.local_addr().unwrap());
    let accept = || async {
        let (tcp, _) = listener.accept().await.unwrap();
        acceptor.accept(tcp).await
    };
    let consent = Consent::new(Mode::AskAll);
    let (asker, mut questions) = mpsc::unbounded_channel();
    consent.set_asker(asker);
    let (error, tls) = {
        c2ly_core::tls::set_pin(Some("00".repeat(32)));
        tokio::join!(
            c2ly_core::run_m2_logged(&url, None, root.path().into(), consent.clone(), &|_| {}),
            accept()
        )
    };
    assert!(error.unwrap_err().to_string().contains("fingerprint"));
    assert!(tls.is_err());
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    c2ly_core::set_proxy(Some(format!("http://{}", proxy.local_addr().unwrap())));
    let (failure, ()) = tokio::join!(
        c2ly_core::run_m2_logged(&url, None, root.path().into(), consent.clone(), &|_| {}),
        async {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut tcp, _) = proxy.accept().await.unwrap();
            // Drain the request before closing so Windows delivers the 407 instead of a reset.
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                assert!(headers.len() < 8192);
                headers.push(tcp.read_u8().await.unwrap());
            }
            assert!(headers.starts_with(b"CONNECT "));
            tcp.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .await
                .unwrap();
        }
    );
    let rejection = failure.unwrap_err().to_string();
    assert!(rejection.contains("407 Proxy Authentication Required"), "{rejection}");
    c2ly_core::set_proxy(None);
    c2ly_core::tls::set_pin(Some(pin.clone()));
    let mut outbox = Events::default();
    let pending = json!({"msg": {"t": "chat_send", "id": "tracked", "text": "pending"}});
    assert_eq!(send_tracked(&mut outbox, pending.clone(), true), Ok(false));
    assert_eq!(outbox.snapshot()["outbox"][0]["sent"], false);
    let ctl = Control::new();
    let run_ctl = ctl.clone();
    let dir = root.path().to_owned();
    let (chats, mut chat_rx) = mpsc::unbounded_channel();
    let run = tokio::spawn(async move {
        run_registration(&url, "fixture-invite".into(), dir, run_ctl, Arc::new(Notify::new()), consent, &|line| {
            if line == "status:online" {
                c2ly_core::chat::send(ClientMsg::ChatList).unwrap();
            }
            if let Some(payload) = line.strip_prefix("chat:") {
                chats
                    .send(serde_json::from_str::<Value>(payload).unwrap())
                    .unwrap();
            }
        })
        .await;
    });
    for first in [true, false] {
        let tls = accept().await.unwrap();
        // 第一轮是旧服务器：不理 early=1 和 x-c2ly-login，收到 Hello 才出题。
        // 第二轮是新服务器（0.1.51 起）：升级请求里的快速登录对得上就直接回 Welcome。
        let mut path = String::new();
        let mut quick = None;
        let ws = tokio_tungstenite::accept_hdr_async(
            tls,
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request, res| {
                path = req.uri().to_string();
                quick = req
                    .headers()
                    .get(c2ly_protocol::QUICK_LOGIN_HEADER)
                    .and_then(|h| h.to_str().ok())
                    .map(str::to_owned);
                Ok(res)
            },
        )
        .await
        .unwrap();
        assert!(path.contains("early=1"), "连接地址没带 early=1：{path}");
        let quick = c2ly_protocol::QuickLogin::from_header(&quick.expect("升级请求里没有 x-c2ly-login"))
            .expect("x-c2ly-login 解不开");
        let (tx, mut control, mut device) = mux(ws);
        let ClientMsg::Hello {
            device_id,
            public_key,
            invite,
            takeover,
            ..
        } = recv_json(&mut control).await.unwrap()
        else {
            panic!("expected hello")
        };
        assert_eq!(device_id, expected);
        assert_eq!(invite.as_deref(), if first { Some("fixture-invite") } else { None });
        assert!(takeover);
        // 请求头里的 Hello 就是随后那一帧，签名绑定本机钉住的证书（login v3）
        let ClientMsg::Hello { device_id: quick_id, .. } = &quick.hello else {
            panic!("x-c2ly-login 里不是 hello")
        };
        assert_eq!(quick_id, &device_id);
        assert!(verify_b64(
            &public_key,
            &c2ly_protocol::quick_login_message(&quick.nonce, quick.at, &device_id, &pin),
            &quick.signature
        ));
        if first {
            tx.send_json(
                PLANE_CONTROL,
                &ServerMsg::Challenge {
                    nonce: "fixture".into(),
                    cert: None,
                    proof: None,
                },
            )
            .await
            .unwrap();
            let ClientMsg::Proof { signature } = recv_json(&mut control).await.unwrap() else {
                panic!("expected signed proof")
            };
            assert!(verify_b64(
                &public_key,
                &c2ly_protocol::login_message("fixture", &device_id, &pin),
                &signature
            ));
        }
        tx.send_json(
            PLANE_CONTROL,
            &ServerMsg::Welcome {
                proto: PROTOCOL_VERSION,
                server: "test".into(),
                session_id: "s".into(),
                member: None,
                zip: false,
                cert: None,
                proof: None,
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            recv_json::<ClientMsg>(&mut control).await.unwrap(),
            ClientMsg::ChatList
        ));
        if first {
            assert_eq!(send_tracked(&mut outbox, pending.clone(), true), Ok(true));
            assert_eq!(outbox.snapshot()["outbox"][0]["sent"], true);
            let ClientMsg::ChatSend { id, text, .. } = recv_json(&mut control).await.unwrap() else {
                panic!("expected tracked send");
            };
            assert_eq!(id.as_deref(), Some("tracked"));
            assert_eq!(text, "pending");
        }
        tx.send_json(PLANE_CONTROL, &ServerMsg::ChatSessions { sessions: vec![] })
            .await
            .unwrap();
        assert_eq!(chat_rx.recv().await.unwrap()["t"], "sessions");
        if first {
            tx.send_json(PLANE_DEVICE,&RpcRequest{id:1,method:"tools/call".into(),params:json!({"name":"fs_write","arguments":{"path":"first.txt","text":"test"}})}).await.unwrap();
            let question = questions.recv().await.unwrap();
            assert_eq!(question.tool, "fs_write");
            let mut events = Events::default();
            events.reset();
            let event = events.queue_question(events.generation, question).unwrap();
            let snapshot = events.snapshot();
            let restored = &snapshot["events"][0];
            assert_eq!(restored["name"], "c2ly-consent");
            let id = restored["payload"]["id"].as_u64().unwrap();
            assert_eq!(id, event.seq);
            assert!(!root.path().join("first.txt").exists());
            assert!(events.answer(id, false));
            assert!(!events.answer(id, true)); // A late second click cannot change the decision.
            assert_eq!(events.snapshot()["events"], json!([]));
            let answer: RpcResponse = recv_json(&mut device).await.unwrap();
            assert!(answer.error.is_some());
            assert!(!root.path().join("first.txt").exists());
        } else {
            ctl.stop();
        }
    }
    run.await.unwrap();
}
