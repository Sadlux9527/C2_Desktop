import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { C2Transport, ConnState } from "../bridge";

export const modeKey = "c2desk-core-mode";
export const selectedMode = () => localStorage.getItem(modeKey) || (import.meta.env.VITE_C2_CORE_TEST === "1" ? "builtin" : "official");
/** Keep the running mode on a WebView reload. A new process gets a fresh session. */
export function runningMode() {
  const key = `${modeKey}-running`;
  const mode = sessionStorage.getItem(key) || selectedMode();
  sessionStorage.setItem(key, mode);
  return mode;
}
type Prefs = Record<string, any>;
let prefs: Prefs | null = null;
export const readCorePrefs = () => prefs;
export async function writeCorePrefs(patch: Prefs) {
  prefs = await invoke<Prefs>("core_prefs", { patch });
  return true;
}

export interface CoreEvent { generation: number; seq: number; name: string; payload: any }
export function createCoreTransport(): C2Transport {
  const handlers = new Map<string, Set<(v: unknown) => void>>();
  const listeners = new Set<(s: ConnState, detail?: string) => void>();
  let state: ConnState = "connecting", started = false, generation = 0, lastSeq = 0;
  const emit = (name: string, value: unknown) => handlers.get(name)?.forEach(f => f(value));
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
      const snap = await invoke<{ generation: number; seq: number; events: CoreEvent[]; outbox: unknown[] }>("core_snapshot");
      generation = snap.generation;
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
      if (name.startsWith("tauri://")) { const off = getCurrentWebviewWindow().listen(name, e => h(e.payload)); return () => { void off.then(f => f()); }; }
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(h);
      return () => { handlers.get(name)?.delete(h); };
    },
    onConn(f) { listeners.add(f); f(state); return () => { listeners.delete(f); }; },
    onInfo(f) { f({ version: "0.1.47", tested: true }); return () => {}; },
    state: () => state,
  };
}
