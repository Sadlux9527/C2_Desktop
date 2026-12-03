import { invoke } from "@tauri-apps/api/core";
import { writeCorePrefs } from "./transport";
import { settle, type OwnPrefs } from "../own-prefs";
import type { Prefs } from "../store";

/** A single read from the already-running official window. Never launch, probe,
 * switch background mode, subscribe to its events, or mirror its localStorage. */
async function readOfficial() {
  const k = await invoke<{ alive: boolean; port: number; token: string }>("kernel_info", { id: "com.c2ly.cloud" });
  if (!k.alive) throw new Error("请打开官方 C2 Cloud，然后读取当前连接");
  return new Promise<Record<string, any>>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${k.port}/`);
    const fail = () => { reject(new Error("无法读取官方连接，请确认官方窗口已打开")); socket.close(); };
    const timer = setTimeout(fail, 10000);
    socket.onopen = () => socket.send(JSON.stringify({ t:"hello", token:k.token }));
    socket.onclose = () => { clearTimeout(timer); reject(new Error("官方窗口已断开")); };
    socket.onerror = fail;
    socket.onmessage = ({ data }) => {
      try {
        const m = JSON.parse(data);
        if (m.t === "hello") socket.send(JSON.stringify({ t:"invoke", id:1, cmd:"__prefs", args:{} }));
        if (m.t === "reply" && m.id === 1) {
          if (!m.ok) return fail();
          resolve(JSON.parse(m.value["c2ly-prefs"])); clearTimeout(timer); socket.close();
        }
      } catch { fail(); }
    };
  });
}

export async function prepareCore() {
  const p = await readOfficial();
  const c = p.connections?.find((x: {id:string}) => x.id === p.active);
  if (!c?.url) throw new Error("找不到当前连接的 profile");
  if (c.pending || c.needInvite || c.invite) throw new Error("请先在官方窗口完成当前账号的激活");
  // The original c1 has no profile field. A missing active record is never c1.
  const profile = c.profile ?? (c.id === "c1" ? "" : null);
  if (typeof profile !== "string") throw new Error("当前连接缺少 profile");
  if (!["skip", "exec", "all"].includes(p.consent)) throw new Error("请在官方设置里确认权限模式，再读取连接");
  const saved = JSON.parse(localStorage.getItem("c2-refresh") || "{}");
  const baseline = { ...p, consent:p.consent || "skip", net:p.net !== false, denyAsk:!!p.denyAsk,
    writesInFolder:!!p.writesInFolder, hooks:!!p.hooks, keepRunning:!!p.keepRunning };
  const effective = { ...baseline, ...settle((saved.own || {}) as OwnPrefs, baseline as Prefs).prefs };
  const folders = [...new Set([...(p.folders || []), ...(saved.added || []), ...(c.root ? [c.root] : [])])];
  const id = await invoke<string>("core_prepare", { connection: { url:c.url.trim(), pin:c.pin || "", root:c.root || "", profile,
    proxy:p.proxy || null, alt:c.alt || (c.url === "wss://37.59.109.180:8443" ? "wss://c2ly.cloud/link" : null), wait:Number(p.wait) || 15,
    folders, consent:effective.consent, net:effective.net, denyAsk:effective.denyAsk, writesInFolder:effective.writesInFolder } });
  // Only projection for this UI. In particular never forward invite history, proxy or credentials into the UI store.
  const {consent, net, denyAsk, writesInFolder, hooks, keepRunning} = effective;
  await writeCorePrefs({ active:c.id, connections:[{id:c.id,name:c.name}], me:{[c.id]:p.me?.[c.id] || ""}, folders,
    consent, net, denyAsk, writesInFolder, hooks, keepRunning, lastFolder:p.lastFolder || "", autoMove:false });
  await invoke("set_keep_running",{on:keepRunning});
  await invoke("set_hooks",{on:hooks});
  window.dispatchEvent(new Event("c2desk-core-prepared"));
  return id;
}
