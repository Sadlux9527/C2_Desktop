// 在 C2 Desktop 里改的设置存不存得住：真界面、真内核，官方按没有 __setPrefs 的 0.1.47 来（prefs-old.ts）。
// 改设置 → 重启内核 → 界面重开 → 官方窗口里也改 → 改回去。
// 开法：C2_KERNEL_ID=<测试副本> C2DESK_START=tests/smoke/prefs.html pnpm tauri dev。会重启内核、改它的设置，别对着真 C2 跑。
// 测试副本要带 __setPrefs（用来当作在官方窗口里改）。结果在数据目录的 test/prefs.json，截图是 test/prefs-*.png。
import "./official-mode";
import { official, readOfficial, sent } from "./prefs-old";
import "../../src/main";
import { invoke } from "@tauri-apps/api/core";
import { kernelCtl } from "../../src/bridge";
import * as native from "../../src/native";
import { useC2 } from "../../src/store";

const KEY = "smoke-prefs";
const R: Record<string, unknown> = JSON.parse(sessionStorage.getItem(KEY) || "{}");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => unknown, ms = 20_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(150)) if (await f()) return;
  throw new Error(`等不到：${what}`);
}
const out = () => native.writeData("test/prefs.json", JSON.stringify(R, null, 2));
async function step(name: string, f: () => Promise<unknown>) {
  const t0 = Date.now();
  try { R[name] = { ok: true, v: (await f()) ?? null, ms: Date.now() - t0 }; }
  catch (e) { R[name] = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  await out();
}
const need = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const st = () => useC2.getState();
const own = () => JSON.parse(localStorage.getItem("c2-refresh") || "{}").own || {};
const ready = () => until("连上内核", () => st().conn === "ready" && st().prefs.accounts.length, 90_000);
const sw = (label: string) => document.querySelector<HTMLElement>(`[role="switch"][aria-label="${label}"]`)!;
const shot = async (n: string) => { await sleep(400); const s = await native.snapshot({}); await native.call("fs.write", { path: `test/prefs-${n}.png`, b64: s.png }); };
const START = { consent: "skip", denyAsk: false, writesInFolder: false, net: true, hooks: false, keepRunning: false, editor: "vscode", askFirst: false, exportWork: false, snippets: [{ n: "old", v: "原来的" }] };
const MINE = { consent: "exec", denyAsk: true, writesInFolder: true, net: false, hooks: true, keepRunning: true, editor: "cursor", askFirst: true, exportWork: true, snippets: [{ n: "old", v: "原来的" }, { n: "mine", v: "这边加的" }] };
const PUSHED = [["set_consent", { mode: "exec" }], ["set_consent_deny", { on: true }], ["set_writes_in_folder", { on: true }], ["set_network", { allowed: false }], ["set_hooks", { on: true }], ["set_keep_running", { on: true }]];
const shows = (want: Record<string, unknown>) => {
  const bad = Object.keys(want).filter((k) => !eq((st().prefs as any)[k], want[k]));
  need(!bad.length, `不对的：${bad.map((k) => `${k}=${JSON.stringify((st().prefs as any)[k])}`)}`);
};
const pushed = (from: number) => until("六项都重新下发", () => PUSHED.every((p) => sent.slice(from).some((s) => eq(s, p))), 40_000);

async function main() {
  if ((await invoke<{ id: string }>("kernel_info")).id === "com.c2ly.cloud") throw new Error("没设 C2_KERNEL_ID，不对着真 C2 跑");
  await ready();
  if (!sessionStorage.getItem(KEY)) {
    await official(START);
    const ls = JSON.parse(localStorage.getItem("c2-refresh") || "{}");
    delete ls.own;
    localStorage.setItem("c2-refresh", JSON.stringify(ls));
    sessionStorage.setItem(KEY, "{}");
    location.reload();
    return;
  }
  await sleep(1500);

  if (!R.changed) {
    await step("changed", async () => {
      shows(START);
      st().openSettings("general");
      await until("设置页", () => sw("运行 Hooks"));
      for (const l of ["写文件仅限项目文件夹", "不等确认，直接拒绝", "运行 Hooks", "关闭窗口后保持运行"]) { sw(l).click(); await sleep(150); }
      await st().setConsentMode("exec");
      for (const k of ["net", "editor", "askFirst", "exportWork"] as const) await st().setLocalPref(k, MINE[k]);
      st().saveSnippets(MINE.snippets);
      shows(MINE);
      await shot("general");
      const o = await readOfficial();
      need(o.consent === "skip" && o.net === true, "官方那份不该变");
      return Object.keys(own());
    });
    await step("kernelRestarted", async () => {
      const from = sent.length;
      await kernelCtl("restart");
      await until("断开", () => st().conn !== "ready", 30_000);
      await ready();
      await pushed(from);
      shows(MINE);
    });
    await step("officialReloaded", async () => { const from = sent.length; await pushed(from); });
    sessionStorage.setItem(KEY, JSON.stringify(R));
    location.reload();
    return;
  }

  await step("reopened", async () => { await pushed(0); shows(MINE); });
  await step("changedInOfficial", async () => {
    await official({ consent: "all", snippets: [...START.snippets, { n: "theirs", v: "官方窗口里加的" }] });
    await until("界面跟上官方", () => st().prefs.consent === "all", 40_000);
    need(!own().consent, "还记着旧的");
    need(eq(st().prefs.snippets.map((s) => s.n), ["old", "mine", "theirs"]), `提示片段：${JSON.stringify(st().prefs.snippets)}`);
    const from = sent.length;
    await until("下一轮核对", () => sent.length > from, 40_000);
    need(!sent.slice(from).some(([c]) => c === "set_consent"), "又把官方窗口里改的盖回去了");
    shows({ ...MINE, consent: "all", snippets: st().prefs.snippets });
  });
  await step("autoMove", async () => {
    const before = (await readOfficial()).autoMove;
    const { setAutoMove, autoMoveOn } = await import("../../src/cloud/local");
    const shown = autoMoveOn();
    need(!(await setAutoMove(!shown)) && autoMoveOn() === shown, "没写进去却显示成改了");
    return { before, shown };
  });
  await step("back", async () => {
    for (const k of ["denyAsk", "writesInFolder", "net", "hooks", "keepRunning", "editor", "askFirst", "exportWork"] as const) await st().setLocalPref(k, START[k]);
    st().saveSnippets([...START.snippets, { n: "theirs", v: "官方窗口里加的" }]);
    need(eq(own(), {}), `还记着：${JSON.stringify(own())}`);
  });
  await official({ ...START, snippets: [] });
  sessionStorage.removeItem(KEY);
  R.done = true;
  await out();
}
main().catch(async (e) => { R.crash = String(e); await out(); });
