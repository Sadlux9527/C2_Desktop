// 第一次用内置核心时，从正在运行的官方 C2 Cloud 读一次它存的设置，搬到 C2 Desktop 自己这份里。
import { invoke } from "@tauri-apps/api/core";
import { hasOwnMcp, loadOwnMcp, mergeMcp, normalizeMcp, saveOwnMcp, type McpServerCfg } from "../mcp";
import { importOfficial } from "./official";
import { writeCorePrefs } from "./transport";

export interface OfficialInfo { found: boolean; alive: boolean; running?: boolean; port: number; token: string }
/** 官方 C2 Cloud：装过没有（found）、在不在跑（running） */
export const officialInfo = () => invoke<OfficialInfo>("kernel_info");
export const quitOfficial = () => invoke("kernel_ctl", { action: "quit" });
export const openOfficial = () => invoke("kernel_ctl", { action: "open" });

/** 只读它窗口里存的设置，不订阅事件、不改它的东西 */
async function readOfficial(): Promise<Record<string, any>> {
  const k = await officialInfo();
  if (!k.running) throw new Error("官方 C2 Cloud 没有在运行");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${k.port}/`);
    const fail = () => { clearTimeout(timer); reject(new Error("没能读到官方 C2 Cloud 的设置，请确认它的窗口开着")); socket.close(); };
    const timer = setTimeout(fail, 10_000);
    socket.onopen = () => socket.send(JSON.stringify({ t: "hello", token: k.token }));
    socket.onclose = fail;
    socket.onerror = fail;
    socket.onmessage = ({ data }) => {
      try {
        const m = JSON.parse(data);
        if (m.t === "hello") socket.send(JSON.stringify({ t: "invoke", id: 1, cmd: "__prefs", args: {} }));
        if (m.t === "reply" && m.id === 1) {
          if (!m.ok) return fail();
          resolve(JSON.parse(m.value["c2ly-prefs"])); clearTimeout(timer); socket.close();
        }
      } catch { fail(); }
    };
  });
}

/** wait：官方刚被打开时，等它的窗口就绪最多这么久 */
export async function importFromOfficial(wait = 0): Promise<void> {
  const until = Date.now() + wait;
  let official: Record<string, any>;
  for (;;) {
    try { official = await readOfficial(); break; }
    catch (e) { if (Date.now() >= until) throw e; await new Promise((r) => setTimeout(r, 1500)); }
  }
  const ui = JSON.parse(localStorage.getItem("c2-refresh") || "{}");
  const { prefs, proxy, mcp } = importOfficial(official, ui.own, Array.isArray(ui.added) ? ui.added : []);
  if (!prefs.active) throw new Error("官方 C2 Cloud 里还没有账号");
  // 密码进系统钥匙串，设置里只留地址
  if (proxy) prefs.proxy = await invoke<string>("core_proxy", { proxy });
  await loadOwnMcp();
  if (mcp.length || hasOwnMcp()) await saveOwnMcp(mergeMcp((mcp as McpServerCfg[]).map(normalizeMcp)), []);
  await writeCorePrefs({ ...prefs, importedAt: new Date().toISOString() });
}
