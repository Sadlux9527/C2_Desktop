// 和本地转发服务 /c2 的连接。协议见 ../docs/Bridge协议.md：
//   下行 {state:[{name,payload}]} 握手快照；{t:"event",name,payload} 事件；{t:"reply",id,ok,value} 回包；
//        {t:"relay",state,detail?} 转发服务自己的状态（ready / window_closed / window_ok / c2_not_running / switching / restarting / disconnected）。
//   上行 {t:"invoke",id,cmd,args}。
// 断线后每 2 秒重连；重连后快照会把状态补齐。
//
// 页面其他部分只通过 C2Transport 这组方法碰连接；以后换成别的通道（比如直接连 Bridge）只要另写一个实现。

export type ConnState =
  | "connecting"
  | "ready"
  | "window_closed" // C2 在运行，但它的窗口被关了：事件照常收，命令发不出去
  | "c2_not_running"
  | "disconnected"
  | "switching" // 正在切换账号
  | "restarting"; // 正在打开或重启 C2
import { askHost, isPopout } from "./popout-link";
import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { createCoreTransport, runningMode, readCorePrefs, writeCorePrefs } from "./core/transport";

type Handler = (payload: unknown) => void;
type ConnListener = (s: ConnState, detail?: string) => void;
/** 转发服务在 ready 时带来的 C2 信息：bridge.json 里的版本号，以及这个版本核对过没有。 */
export interface C2Info { version: string; tested: boolean }

export interface C2Transport {
  start(): void;
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  on(name: string, h: Handler): () => void;
  onConn(f: ConnListener): () => void;
  onInfo(f: (i: C2Info) => void): () => void;
  state(): ConnState;
}

const handlers = new Map<string, Set<Handler>>();
const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
const connListeners = new Set<ConnListener>();
const infoListeners = new Set<(i: C2Info) => void>();
let ws: WebSocket | null = null;
let nextId = 1;
let state: ConnState = "connecting";
let info: C2Info | null = null;

function setState(s: ConnState, detail?: string) {
  state = s;
  connListeners.forEach((f) => f(s, detail));
}

function emit(name: string, payload: unknown) {
  handlers.get(name)?.forEach((h) => {
    try { h(payload); } catch (e) { console.error(name, e); }
  });
}

// 事件 payload 有的是 JSON 字符串（c2ly-chat / usage …），有的是对象（c2ly-consent）。
function parsePayload(p: unknown) {
  if (typeof p !== "string") return p;
  const s = p.trim();
  if (s.startsWith("{") || s.startsWith("[")) { try { return JSON.parse(s); } catch { /* 原样 */ } }
  return p;
}

function connect() {
  setState("connecting");
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/c2`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onmessage = (e) => {
    let m: any;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.t === "relay") {
      if (m.state === "ready") { // 等 C2 的快照到了才算真的连上；这里只记下版本
        info = { version: String(m.version || ""), tested: m.tested !== false };
        infoListeners.forEach((f) => f(info!));
        return;
      }
      if (m.state === "window_ok") { if (state === "window_closed") setState("ready"); return; }
      setState(m.state, m.detail);
      return;
    }
    if (Array.isArray(m.state)) {
      if (state !== "window_closed") setState("ready");
      for (const x of m.state) emit(x.name, parsePayload(x.payload));
      return;
    }
    if (m.t === "event") { emit(m.name, parsePayload(m.payload)); return; }
    if (m.t === "reply") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.ok(m.value); else p.fail(new Error(/window is not open/i.test(String(m.value)) ? "C2 的窗口被关了，命令发不出去" : String(m.value)));
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    for (const [id, p] of pending) { clearTimeout(p.timer); p.fail(new Error("与 C2 的连接断开了")); pending.delete(id); }
    if (state === "ready" || state === "connecting" || state === "window_closed") setState("disconnected");
    setTimeout(connect, state === "switching" || state === "restarting" ? 1000 : 2000);
  };
}

function start() { if (!ws) connect(); }

function invoke<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> {
  return new Promise((ok, fail) => {
    if (state === "window_closed") { fail(new Error("C2 的窗口被关了，命令发不出去")); return; }
    if (!ws || ws.readyState !== WebSocket.OPEN || state !== "ready") { fail(new Error("还没连上 C2")); return; }
    const id = nextId++;
    const timer = window.setTimeout(() => { pending.delete(id); fail(new Error(`${cmd} 超时`)); }, timeoutMs);
    pending.set(id, { ok: ok as (v: unknown) => void, fail, timer });
    ws.send(JSON.stringify({ t: "invoke", id, cmd, args }));
  });
}

function on(name: string, h: Handler) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name)!.add(h);
  return () => { handlers.get(name)!.delete(h); };
}

function onConn(f: ConnListener) {
  connListeners.add(f);
  f(state);
  return () => { connListeners.delete(f); };
}

function onInfo(f: (i: C2Info) => void) {
  infoListeners.add(f);
  if (info) f(info);
  return () => { infoListeners.delete(f); };
}

function getParentTauri(): any {
  try {
    if (window.parent && window.parent !== window && window.location.protocol === "tauri:") {
      return (window.parent as any).__TAURI__ || null;
    }
  } catch { /* 非同源 */ }
  return null;
}

/** 老做法：直接运行在 C2.app 的同源 iframe 里。 */
export const isFrame = !!getParentTauri();
/** 新做法：自己的 Tauri 壳，经官方的 bridge.json 连 C2 Cloud 内核。 */
export const isShell = !isFrame && isTauri();
/**
 * 直连 C2（不经 Node 转发服务）：老 iframe 或壳的主窗口。很多地方拿它判断“有没有 /api 本地服务”，
 * 壳里同样没有，所以算进来；碰 window.parent 的地方在壳里 parent 就是自己，都会自然落空。
 */
export const isCoreMode = isShell && runningMode() === "builtin";
export const isEmbedded = isFrame || (isShell && !isPopout);

interface ParentPrefsApi { get(): any; save(): boolean }

/** 父页面 boot.js 挂的 __c2uiPrefs；旧版 boot.js 没有它时，退到用父窗口自己的 Function 取（受 CSP 影响，可能失败）。 */
function parentPrefsApi(): ParentPrefsApi | null {
  if (!isFrame) return null;
  try {
    const pw = window.parent as any;
    if (pw.__c2uiPrefs && typeof pw.__c2uiPrefs.get === "function") return pw.__c2uiPrefs;
    const get = new pw.Function("try { return typeof prefs === 'object' && prefs ? prefs : null; } catch (_) { return null; }");
    return { get, save: () => { if (typeof pw.savePrefs !== "function") return false; pw.savePrefs(); return true; } };
  } catch {
    return null;
  }
}

/** 父页面 boot.js 记下的最近一条 c2ly-update（iframe 刷新期间推来的也在）；没有时返回 null。 */
export function readParentLastUpdate(): unknown {
  if (!isFrame) return null;
  try {
    const v = (window.parent as any).__c2uiLastUpdate;
    return v == null ? null : parsePayload(v);
  } catch {
    return null;
  }
}

/**
 * 原版 app.js 记下的最近一次额度（lastUsage）。c2ly-usage 只在有变化时推，iframe 刷新后要靠这里补上；
 * 新版 boot.js 挂了 __c2uiUsage，旧版父页面还没刷新时退到父窗口的 Function 去读（受 CSP 影响，可能失败）。
 */
export function readParentUsage(): unknown {
  if (!isFrame) return null;
  try {
    const pw = window.parent as any;
    const raw = pw.__c2uiUsage && typeof pw.__c2uiUsage.get === "function"
      ? pw.__c2uiUsage.get()
      : new pw.Function("try { return typeof lastUsage === 'object' && lastUsage ? JSON.stringify(lastUsage) : null; } catch (_) { return null; }")();
    return raw == null ? null : parsePayload(raw);
  } catch {
    return null;
  }
}

/** 原版 C2 窗口内存里的 prefs 对象（只读用途）；拿不到时返回 null。 */
export function readParentPrefs(): any | null {
  if (isCoreMode) return readCorePrefs();
  if (isShell) return shellPrefs;
  try {
    const p = parentPrefsApi()?.get();
    return p && typeof p === "object" ? p : null;
  } catch {
    return null;
  }
}

/**
 * 把改动写进原版 C2 的 prefs：改它内存里的对象，再调原版的 savePrefs() 落盘。
 * 不能直接写 localStorage["c2ly-prefs"]：原版下次 savePrefs() 会用内存里的旧值盖回去。
 * 值先在父窗口的 realm 里重建一份，iframe 刷新后对象仍然可用。
 * 返回 false 表示没写进去（不在 C2 里、拿不到原版 prefs，或者官方版本不支持从外面写）。
 */
export async function writeParentPrefs(patch: Record<string, unknown>): Promise<boolean> {
  if (isCoreMode) return writeCorePrefs(patch);
  if (isShell) return writeShellPrefs(patch);
  const api = parentPrefsApi();
  if (!api) return false;
  try {
    const p = api.get();
    if (!p || typeof p !== "object") return false;
    const PJSON = (window.parent as any).JSON as JSON;
    for (const [k, v] of Object.entries(patch)) p[k] = v === undefined ? undefined : PJSON.parse(JSON.stringify(v));
    return api.save();
  } catch {
    return false;
  }
}

function createFrameTransport(): C2Transport {
  const fHandlers = new Map<string, Set<Handler>>();
  const fConnListeners = new Set<ConnListener>();
  const fInfoListeners = new Set<(i: C2Info) => void>();
  const subscribed = new Set<string>();
  const unlisteners: (() => void)[] = [];
  let fState: ConnState = "connecting";
  let fInfo: C2Info | null = null;
  let started = false;
  let disposed = false;

  const setFState = (s: ConnState, detail?: string) => {
    fState = s;
    fConnListeners.forEach((f) => f(s, detail));
  };

  const emitF = (name: string, payload: unknown) => {
    fHandlers.get(name)?.forEach((h) => {
      try { h(payload); } catch (e) { console.error(name, e); }
    });
  };

  const subscribe = (name: string): Promise<void> => {
    if (disposed || subscribed.has(name)) return Promise.resolve();
    const tauri = getParentTauri();
    if (!tauri?.event?.listen) return Promise.resolve();
    subscribed.add(name);
    return Promise.resolve(tauri.event.listen(name, (ev: any) => {
      if (!disposed) emitF(name, parsePayload(ev?.payload));
    })).then((unlisten: () => void) => {
      if (disposed) { try { unlisten(); } catch { /* */ } return; }
      unlisteners.push(unlisten);
    }).catch((err: unknown) => {
      subscribed.delete(name);
      console.error("listen failed:", name, err);
    });
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    for (const u of unlisteners.splice(0)) {
      try { u(); } catch { /* */ }
    }
    subscribed.clear();
  };
  window.addEventListener("pagehide", cleanup);
  window.addEventListener("beforeunload", cleanup);

  const fStart = () => {
    if (started) return;
    started = true;
    const subs = [...fHandlers.keys()].map((name) => subscribe(name));
    const tauri = getParentTauri();
    Promise.resolve(tauri?.app?.getVersion?.()).then((ver: unknown) => {
      if (disposed) return;
      fInfo = { version: String(ver || ""), tested: true };
      fInfoListeners.forEach((f) => f(fInfo!));
    }).catch(() => {});
    // 等所有 event.listen 在 Rust 侧注册完成再通知 ready：
    // 1. 避免在 Zustand create() 同步执行期间被初始 conn: "connecting" 覆盖；
    // 2. 保证 chat_list 发出前 c2ly-chat / c2ly-status 监听已经就绪，不丢首包。
    Promise.allSettled(subs).then(() => {
      if (!disposed) setFState("ready");
    });
  };

  const fInvoke = <T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> => {
    const tauri = getParentTauri();
    if (!tauri) return Promise.reject(new Error("C2 原生通道不可用"));
    if (cmd === "__prefs") {
      const value: Record<string, string> = {};
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith("c2ly-")) value[k] = localStorage.getItem(k) || "";
        }
      } catch { /* */ }
      // 以原版内存里的 prefs 为准，localStorage 可能还没落盘
      const live = readParentPrefs();
      if (live) { try { value["c2ly-prefs"] = JSON.stringify(live); } catch { /* */ } }
      return Promise.resolve(value as unknown as T);
    }
    if (cmd === "__version") return Promise.resolve(tauri.app.getVersion()) as Promise<T>;
    if (cmd === "__recent") return Promise.resolve([] as unknown as T);

    return new Promise<T>((ok, fail) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        fail(new Error(`${cmd} 超时`));
      }, timeoutMs);
      Promise.resolve(tauri.core.invoke(cmd, args)).then(
        (v: T) => { if (!settled) { settled = true; clearTimeout(timer); ok(v); } },
        (e: unknown) => { if (!settled) { settled = true; clearTimeout(timer); fail(e instanceof Error ? e : new Error(String(e))); } },
      );
    });
  };

  const fOn = (name: string, h: Handler) => {
    if (!fHandlers.has(name)) fHandlers.set(name, new Set());
    fHandlers.get(name)!.add(h);
    if (started) subscribe(name);
    return () => { fHandlers.get(name)?.delete(h); };
  };

  const fOnConn = (f: ConnListener) => {
    fConnListeners.add(f);
    f(fState);
    return () => { fConnListeners.delete(f); };
  };

  const fOnInfo = (f: (i: C2Info) => void) => {
    fInfoListeners.add(f);
    if (fInfo) f(fInfo);
    return () => { fInfoListeners.delete(f); };
  };

  return { start: fStart, invoke: fInvoke, on: fOn, onConn: fOnConn, onInfo: fOnInfo, state: () => fState };
}

/**
 * 弹出窗口里的实现：子窗口没有 __TAURI__，组件直接调的几个只读命令（list_dir、read_text 等）经主窗口转办。
 * 连接状态永远停在 connecting：这样 store 初始化时不会自己去拉会话列表，所有状态都由主窗口推过来（popout.ts）。
 * 事件也不转发，同样因为状态是主窗口推的。
 */
const popoutTransport: C2Transport = {
  start() {},
  invoke: <T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000) =>
    askHost<T>({ t: "invoke", cmd, args, timeoutMs }, timeoutMs + 5000),
  on: () => () => {},
  onConn: (f) => { f("connecting"); return () => {}; },
  onInfo: () => () => {},
  state: () => "connecting",
};

// ---------------------------------------------------------------------------
// 壳里的实现：直接连官方内核的 bridge（协议见官方仓 apps/desktop/src-tauri/src/bridge.rs）。
//   连上先发 {t:"hello",token}，回 {t:"hello",version,state:[{name,payload}]}；之后 {t:"invoke",id,cmd,args} / {t:"reply"} / {t:"event"}。
//   bridge.json 由 Rust 读（kernel_info），token 只在内存里。每次重连重新读，官方重启后端口和 token 都会变。
//   官方没在跑就拉起一次（kernel_launch）；连上后把官方设成后台模式（窗口不显示、不占 Dock）。
// ---------------------------------------------------------------------------

let shellPrefs: any = null;
const KERNEL_KEY = "c2desk-kernel"; // 测试时可指到别的内核副本，比如 com.c2ly.cloud.bgtest
const BG_KEY = "c2desk-bg"; // "0" = 不把官方设成后台模式

export const kernelId = (): string | undefined => { try { return localStorage.getItem(KERNEL_KEY) || undefined; } catch { return undefined; } };

interface KernelInfo { id: string; found: boolean; alive: boolean; port?: number; token?: string; pid?: number; version?: string }

/** 官方的 __setPrefs：写进它窗口里的 prefs 并立刻生效。0.1.47 还没有这个命令，会失败。 */
async function writeShellPrefs(patch: Record<string, unknown>): Promise<boolean> {
  try { await shellTransport.invoke("__setPrefs", { prefs: patch }, 10000); }
  catch (e) { console.warn("[bridge] __setPrefs", e); return false; }
  shellPrefs = { ...(shellPrefs || {}), ...JSON.parse(JSON.stringify(patch)) };
  return true;
}

function createShellTransport(): C2Transport {
  const sHandlers = new Map<string, Set<Handler>>();
  const sConn = new Set<ConnListener>();
  const sInfo = new Set<(i: C2Info) => void>();
  const sPending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
  const tauriSubs = new Set<string>();
  let sock: WebSocket | null = null;
  let st: ConnState = "connecting";
  let sInfoV: C2Info | null = null;
  let id = 1;
  let started = false;
  let launchTried = false;
  let launchErr = "";
  let probeTimer = 0;
  let kernelPid = 0;
  let hiddenPid = 0;
  let hideWanted = false;
  let online = false;

  const setSt = (s: ConnState, detail?: string) => { st = s; sConn.forEach((f) => f(s, detail)); };
  const emitS = (name: string, payload: unknown) => {
    sHandlers.get(name)?.forEach((h) => { try { h(payload); } catch (e) { console.error(name, e); } });
  };
  const later = (ms: number) => window.setTimeout(connect, ms);

  /** 发一个 invoke；force 为 true 时不管当前状态（探窗口、就绪后的初始化用）。 */
  const send = <T,>(cmd: string, args: Record<string, unknown>, timeoutMs: number, force = false): Promise<T> => new Promise((ok, fail) => {
    if (!force && st === "window_closed") { fail(new Error("C2 的窗口被关了，命令发不出去")); return; }
    if (!sock || sock.readyState !== WebSocket.OPEN || (!force && st !== "ready")) { fail(new Error("还没连上 C2")); return; }
    const n = id++;
    const timer = window.setTimeout(() => { sPending.delete(n); fail(new Error(`${cmd} 超时`)); }, timeoutMs);
    sPending.set(n, { ok: ok as (v: unknown) => void, fail, timer });
    sock.send(JSON.stringify({ t: "invoke", id: n, cmd, args }));
  });

  const WINDOW_CLOSED = /window is not open/i;
  /**
   * 用 __version 探官方窗口在不在：在就 ready，不在就 window_closed。
   * 官方窗口的 bridge.js 还没加载完时，发过去的调用会被直接丢掉、没有回音，所以要一直问到有回音为止。
   */
  const startProbe = (ms: number) => {
    if (!probeTimer) probeTimer = window.setInterval(() => void probe(), ms);
  };
  const probe = async () => {
    try {
      await send("__version", {}, 8000, true);
      clearInterval(probeTimer); probeTimer = 0;
      if (st !== "ready") { setSt("ready"); void afterReady(); }
    } catch (e) {
      if (WINDOW_CLOSED.test(String((e as Error)?.message))) {
        if (st !== "window_closed") setSt("window_closed", String((e as Error).message));
        startProbe(3000);
      }
    }
  };

  /** 收起官方窗口：等它登录在线了再收（第一次用要在它窗口里同意条款、登录），同一个官方进程只收一次，之后用户自己叫出来的不再动。 */
  const hideKernel = () => {
    if (!hideWanted || !online || !kernelPid || hiddenPid === kernelPid) return;
    hiddenPid = kernelPid;
    tauriInvoke("kernel_ctl", { id: kernelId(), action: "hide" }).catch((e) => console.warn("[bridge] hide", e));
  };
  const noteStatus = (name: string, payload: unknown) => {
    if (name !== "c2ly-status") return;
    online = String(payload || "").split("|")[0] === "online";
    hideKernel();
  };

  const afterReady = async () => {
    let bg = true;
    try { bg = localStorage.getItem(BG_KEY) !== "0"; } catch { /* */ }
    // 官方没合进后台模式时这个命令不存在，改由壳把它的窗口收起来
    send("set_background_mode", { on: bg }, 5000, true).catch(() => { hideWanted = bg; hideKernel(); });
    try {
      const v = await send<Record<string, string>>("__prefs", {}, 10000, true);
      shellPrefs = JSON.parse(v["c2ly-prefs"] || "{}");
    } catch { /* */ }
  };

  async function connect() {
    if (sock) return;
    let k: KernelInfo;
    try { k = await tauriInvoke<KernelInfo>("kernel_info", { id: kernelId() }); }
    catch (e) { setSt("c2_not_running", String(e)); later(3000); return; }
    if (!k.found || !k.alive || !k.port) {
      if (!launchTried) {
        launchTried = true;
        setSt("restarting", "正在打开 C2 Cloud…");
        try { await tauriInvoke("kernel_launch", { id: kernelId() }); launchErr = ""; }
        catch (e) { launchErr = String(e); setSt("c2_not_running", launchErr); later(3000); return; }
        later(1000);
        return;
      }
      if (st !== "restarting") setSt("c2_not_running", launchErr || (k.found ? `C2 进程 ${k.pid} 不在` : "没找到 bridge.json（C2 Cloud 没在运行）"));
      later(st === "restarting" ? 1000 : 3000);
      return;
    }
    if (st !== "restarting" && st !== "switching") setSt("connecting");
    const ws = new WebSocket(`ws://127.0.0.1:${k.port}/`);
    sock = ws;
    kernelPid = k.pid || 0;
    hideWanted = online = false;
    let helloed = false;
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", token: k.token }));
    ws.onmessage = (e) => {
      let m: any;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.t === "hello") {
        helloed = true;
        launchTried = false;
        launchErr = "";
        sInfoV = { version: String(m.version || k.version || ""), tested: true };
        sInfo.forEach((f) => f(sInfoV!));
        for (const x of Array.isArray(m.state) ? m.state : []) { const p = parsePayload(x.payload); emitS(x.name, p); noteStatus(x.name, p); }
        void probe();
        startProbe(1500);
        return;
      }
      if (m.t === "event") { const p = parsePayload(m.payload); emitS(m.name, p); noteStatus(m.name, p); return; }
      if (m.t === "reply") {
        const p = sPending.get(m.id);
        if (!p) return;
        sPending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) { p.ok(m.value); return; }
        const msg = String(m.value);
        if (WINDOW_CLOSED.test(msg) && st === "ready") { setSt("window_closed", msg); startProbe(3000); }
        p.fail(new Error(WINDOW_CLOSED.test(msg) ? "C2 的窗口被关了，命令发不出去" : msg));
      }
    };
    ws.onclose = () => {
      if (sock !== ws) return;
      sock = null;
      clearInterval(probeTimer); probeTimer = 0;
      for (const [n, p] of sPending) { clearTimeout(p.timer); p.fail(new Error("与 C2 的连接断开了")); sPending.delete(n); }
      // token 不对时对方直接关：多半是 bridge.json 过期了，重读即可
      if (st === "ready" || st === "connecting" || st === "window_closed" || !helloed) {
        if (st !== "restarting" && st !== "switching") setSt("disconnected");
      }
      later(st === "switching" || st === "restarting" ? 1000 : 2000);
    };
  }

  /** 壳自己的 Tauri 事件（拖放文件 tauri://drag-drop 等）不经 bridge，直接听本窗口。 */
  const subTauri = (name: string) => {
    if (tauriSubs.has(name)) return;
    tauriSubs.add(name);
    void getCurrentWebviewWindow().listen(name, (ev) => emitS(name, ev.payload)).catch(() => tauriSubs.delete(name));
  };

  return {
    start() { if (started) return; started = true; void connect(); },
    invoke<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> {
      // 打开链接不必经官方窗口，壳自己开
      if (cmd === "open_url") return tauriInvoke<T>("plugin:opener|open_url", { url: args.url });
      return send<T>(cmd, args, timeoutMs);
    },
    on(name: string, h: Handler) {
      if (!sHandlers.has(name)) sHandlers.set(name, new Set());
      sHandlers.get(name)!.add(h);
      if (name.startsWith("tauri://")) subTauri(name);
      return () => { sHandlers.get(name)?.delete(h); };
    },
    onConn(f: ConnListener) { sConn.add(f); f(st); return () => { sConn.delete(f); }; },
    onInfo(f: (i: C2Info) => void) { sInfo.add(f); if (sInfoV) f(sInfoV); return () => { sInfo.delete(f); }; },
    state: () => st,
  };
}

const shellTransport: C2Transport = createShellTransport();

/** 壳里：打开 / 叫出官方窗口 / 重启官方内核。叫出窗口优先走 bridge 的 show_window（不影响 Dock 以外的状态）。 */
export async function kernelCtl(action: "open" | "window" | "restart"): Promise<void> {
  if (isCoreMode) throw new Error("当前使用内置核心，请到设置管理连接");
  if (action === "window" && shellTransport.state() === "ready") {
    try { await shellTransport.invoke("show_window", {}, 5000); return; } catch { /* 没合进后台模式的官方没有这个命令，退到再启动一次 */ }
  }
  await tauriInvoke("kernel_ctl", { id: kernelId(), action });
}

/** 经本地转发服务 /c2 的实现（token 留在服务里）。 */
export const relayTransport: C2Transport = { start, invoke, on, onConn, onInfo, state: () => state };
/** 在 C2.app 同源 iframe 内直连 parent.__TAURI__ 的实现。 */
export const frameTransport: C2Transport = createFrameTransport();
/** 页面用的通道：壳的主窗口直连 bridge；弹出窗口里经主窗口转办；老 iframe 直连原生；浏览器 pnpm dev 时走转发服务。 */
export const transport: C2Transport = isPopout ? popoutTransport : isFrame ? frameTransport : isCoreMode ? createCoreTransport() : isShell ? shellTransport : relayTransport;
/** 能不能让 C2 做本机动作（open_url 等）：内嵌或弹出窗口里都行。 */
export const hostNative = isEmbedded || isPopout;
/** 发给 C2 后端的 control 消息（chat_send / chat_list / chat_history …）。 */
export const control = (msg: Record<string, unknown>) => transport.invoke("control", { msg });
