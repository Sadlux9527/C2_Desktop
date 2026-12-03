// 壳和官方内核的连接测试（路线文档第 2 步第 3 条的 ①，不含发消息）：记下连接状态变化，每次连上都读一遍会话列表。
// 只读，不发消息、不动账号。开着它去重启官方，看 test/link.json 里有没有自己连回来。
// 开法：C2DESK_START=tests/smoke/link.html，默认连真内核，C2_KERNEL_ID 可以换成测试副本。
// 地址后面带 #restart：第一次连上 10 秒后由壳来重启官方（设置里的「重启 C2」走的就是它）。别对着真账号用。
import "./official-mode";
import { assertReady } from "./common";
import * as native from "../../src/native";
import { control, kernelCtl, transport } from "../../src/bridge";

const t0 = Date.now();
const R: Record<string, unknown>[] = [];
let saving = Promise.resolve();
const add = (o: Record<string, unknown>) => {
  R.push({ s: +((Date.now() - t0) / 1000).toFixed(1), ...o });
  document.getElementById("log")!.textContent = R.map((r) => JSON.stringify(r)).join("\n");
  saving = saving.then(() => native.writeData("test/link.json", JSON.stringify(R, null, 1))).then(() => {}, () => {});
};
const errStr = (e: unknown) => (e instanceof Error ? e.message : String(e));

let restarted = location.hash !== "#restart";
let waiting = 0; // 等会话列表的开始时间，0 = 没在等
transport.on("c2ly-chat", (p) => {
  const v = p as { t?: string; sessions?: unknown[] };
  if (waiting && v?.t === "sessions") { add({ sessions: v.sessions?.length ?? 0, ms: Date.now() - waiting }); waiting = 0; }
});
transport.on("c2ly-status", (p) => add({ status: String(p || "").split("|")[0] }));
transport.onInfo((i) => add({ version: i.version }));
transport.onConn((s, detail) => {
  add({ conn: s, ...(detail ? { detail } : {}) });
  if (s !== "ready") return;
  assertReady(transport);
  // 官方版本里有没有后台模式那几个命令
  transport.invoke("set_background_mode", { on: true }, 5000).then(() => add({ bgMode: true }), (e) => add({ bgMode: errStr(e) }));
  setTimeout(() => {
    waiting = Date.now();
    control({ t: "chat_list" }).catch((e) => { waiting = 0; add({ sessions: errStr(e) }); });
  }, 1500);
  if (!restarted) {
    restarted = true;
    setTimeout(() => { add({ restart: "开始" }); kernelCtl("restart").then(() => add({ restart: "ok" }), (e) => add({ restart: errStr(e) })); }, 10000);
  }
});
transport.start();
