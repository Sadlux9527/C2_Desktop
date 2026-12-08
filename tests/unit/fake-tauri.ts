// Tauri 那一侧的替身：命令由这里回答，核心推来的事件从这里发。界面和 store 都是真的。
// 要写在第一个 import：bridge.ts 一加载就要看是不是在 Tauri 里。
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

type Obj = Record<string, any>;
export const fake = {
  prefs: {
    privacy: "x", active: "c1", connected: true, folders: [],
    connections: [{ id: "c1", name: "甲", url: "wss://a", joined: true, profile: "a" }, { id: "c2", name: "乙", url: "wss://b", joined: true, profile: "b" }],
  } as Obj,
  /** 界面发给服务器的消息 */
  sent: [] as Obj[],
  /** 另外要回答的命令 */
  on: {} as Record<string, (args: Obj) => unknown>,
};
(globalThis as { isTauri?: boolean }).isTauri = true;
// 草稿会存进 localStorage（drafts.ts）；每个测试文件从空的开始，别读到上一个文件打的字
localStorage.removeItem("c2desk-drafts");
mockWindows("main");
mockIPC((cmd, a) => {
  const args = (a ?? {}) as Obj;
  if (cmd in fake.on) return fake.on[cmd](args);
  if (cmd === "core_prefs") { if (args.patch) fake.prefs = { ...fake.prefs, ...args.patch }; return fake.prefs; }
  if (cmd === "core_snapshot") return { generation: 1, seq: 0, events: [], outbox: [] };
  if (cmd === "control") { fake.sent.push(args.msg); return null; }
  if (cmd === "core_send_tracked") { fake.sent.push(args.entry.msg); return null; }
  if (cmd === "kernel_info") return { found: false, alive: false, running: false, port: 0, token: "" };
  if (cmd === "native") return args.op === "hello" ? { bundleId: "test", platform: "mac" } : {};
  return cmd === "is_running" ? true : null;
}, { shouldMockEvents: true });

let seq = 0;
/** 核心推来一件事 */
export const push = (name: string, payload: unknown) => emit("core-event", { generation: 1, seq: ++seq, name, payload });
/** 服务器来的对话消息 */
export const chat = (payload: object) => push("c2ly-chat", payload);
