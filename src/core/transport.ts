import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { C2Info, C2Transport, ConnState } from "../bridge";

export const modeKey = "c2desk-core-mode";
export const runningModeKey = `${modeKey}-running`;
export const selectedMode = () => localStorage.getItem(modeKey) || "builtin";
/** Keep the running mode on a WebView reload. A new process gets a fresh session. */
export function runningMode() {
  const mode = sessionStorage.getItem(runningModeKey) || selectedMode();
  sessionStorage.setItem(runningModeKey, mode);
  return mode;
}
type Prefs = Record<string, any>;
let prefs: Prefs | null = null;
export const readCorePrefs = () => prefs;
export async function writeCorePrefs(patch: Prefs) {
  prefs = await invoke<Prefs>("core_prefs", { patch });
  return true;
}

/** 壳自己的 Tauri 事件（拖放文件 tauri://drag-drop 等）直接听本窗口。每种只订一次，收到后由 emit 分给各处。 */
export function tauriEvents(emit: (name: string, payload: unknown) => void) {
  const subs = new Set<string>();
  return (name: string) => {
    if (!name.startsWith("tauri://") || subs.has(name)) return;
    subs.add(name);
    void getCurrentWebviewWindow().listen(name, (e) => emit(name, e.payload)).catch(() => subs.delete(name));
  };
}

export interface CoreEvent { generation: number; seq: number; name: string; payload: any }
export function createCoreTransport(): C2Transport {
  const handlers = new Map<string, Set<(v: unknown) => void>>();
  const listeners = new Set<(s: ConnState, detail?: string) => void>();
  let state: ConnState = "connecting", started = false, generation = 0, lastSeq = 0;
  const infoListeners = new Set<(i: C2Info) => void>();
  let info: C2Info | null = null;
  const emit = (name: string, value: unknown) => handlers.get(name)?.forEach(f => f(value));
  const subTauri = tauriEvents(emit);
  const change = (s: ConnState, detail?: string) => { state = s; listeners.forEach(f => f(s, detail)); };
  const dispatch = (e: CoreEvent) => {
    if (e.generation < generation || e.seq <= lastSeq) return;
    lastSeq = e.seq;
    generation = e.generation;
    emit(e.name, e.payload);
  };
  async function connect() {
    let early: CoreEvent[] | null = [];
    const w = getCurrentWebviewWindow();
    const unlisten = await w.listen<CoreEvent>("core-event", ({ payload }) => {
      if (early) early.push(payload); else dispatch(payload);
    });
    try {
      prefs = await invoke<Prefs | null>("core_prefs");
      const snap = await invoke<{ version?: string; generation: number; seq: number; events: CoreEvent[]; outbox: unknown[] }>("core_snapshot");
      generation = snap.generation;
      info = { version: snap.version || "", tested: true };
      infoListeners.forEach((f) => f(info!));
      // Snapshot is authoritative for state and unanswered questions. During the
      // handshake preserve transient messages the snapshot cannot contain.
      const buffered = early.filter(e => e.seq > snap.seq || ["c2ly-chat","c2ly-activity","c2ly-update","c2ly-log"].includes(e.name));
      const events = new Map([...snap.events, ...buffered].map(e => [e.seq, e]));
      early = null;
      emit("core-outbox", snap.outbox);
      change("ready");
      for (const e of [...events.values()].sort((a,b) => a.seq - b.seq)) dispatch(e);
      lastSeq = Math.max(lastSeq, snap.seq);
    } catch (e) { unlisten(); throw e; }
  }
  return {
    start() { if (started) return; started = true; void connect().catch(() => { started = false; change("disconnected", "内置核心事件通道初始化失败"); }); },
    async invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
      if (cmd === "__prefs") {
        if (!prefs) throw new Error("请先载入连接设置");
        return { "c2ly-prefs": JSON.stringify(prefs) } as T;
      }
      if (cmd === "consent_reply") return invoke<T>(cmd, { ...args, id: Number(args.id) });
      if (cmd === "open_url") return invoke<T>("plugin:opener|open_url", args);
      return invoke<T>(cmd, args);
    },
    on(name, h) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(h);
      subTauri(name);
      return () => { handlers.get(name)?.delete(h); };
    },
    onConn(f) { listeners.add(f); f(state); return () => { listeners.delete(f); }; },
    onInfo(f) { infoListeners.add(f); if (info) f(info); return () => { infoListeners.delete(f); }; },
    state: () => state,
  };
}
