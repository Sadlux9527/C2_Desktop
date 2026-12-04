// 窗格弹出：右侧面板的某个标签单独开成原生窗口（win.open），可以拖到第二块屏幕。
//
// 主窗口（这里的 host* 部分）：
// - win.open 打开 /claude/index.html?popout=<标签>；子窗口报到（ready）后推一份完整状态，之后只推变了的字段（节流）。
// - 子窗口要办的事经 win.post 回来：store 的动作（act）在主窗口执行；组件直接调的几个只读命令（invoke）按白名单转给 C2。
// - 子窗口关掉（win.closed）后，面板回到右侧并切到那个标签。
// - 主窗口刷新后旧的子窗口句柄会失效，所以刷新后先关掉、再按原样重开。
// - 切换 C2 账号时子窗口一起关。
//
// 子窗口（child* 部分）：store 只做主窗口的镜像，数据全部来自主窗口推送；store 里的函数都换成「请主窗口执行」。
import { useSyncExternalStore } from "react";
import * as native from "./native";
import { transport, isCoreMode } from "./bridge";
import { useC2, type PanelTab } from "./store";
import { applyTheme, loadTheme, type Theme } from "./theme";
import { askHost, decode, encode, onHost, postHost, selfId, type PopMsg } from "./popout-link";

export const PANEL_TITLES: Record<PanelTab, string> = {
  changes: "改动", files: "文件", output: "输出", terminal: "终端", preview: "预览", artifacts: "成品", tasks: "任务", details: "详情",
};

/** 能弹出的标签。终端不行：PTY 的输出只推给一个 frame，跨窗口接管留到以后。 */
export const POPPABLE = new Set<PanelTab>(["changes", "files", "output", "preview", "artifacts", "tasks", "details"]);

// 子窗口跑的是同一份新界面代码，不是外部内容，所以不按标签设白名单；只拦会动账号、升级、窗口布局的。
/** 子窗口能让主窗口代调的 C2 命令：都是面板组件里直接用到的。chat/control 一类不在里面，那些走 store 动作。 */
const INVOKE_OK = new Set(["list_dir", "read_text", "run_shell", "find_file", "open_url", "read_attachment"]);
/** 子窗口不能叫主窗口执行的 store 动作：会动账号、升级、窗口布局的。 */
const ACT_DENY = new Set(["switchAccount", "applyUpdate", "inspectUpdate", "openSplit", "closeSplit", "swapSplit", "setSplitRatio", "setPanelWidth"]);
/** 不推给子窗口的字段：分屏右侧的时间线；items 只有任务、详情两个标签用得到。 */
const SKIP_KEYS = new Set(["splitItems"]);
const ITEMS_TABS = new Set<PanelTab>(["tasks", "details"]);

// ===================================================================
// 主窗口
// ===================================================================

interface Pop { id: number; tab: PanelTab; ready: boolean }
const pops = new Map<number, Pop>();
const SS = "c2-refresh-popouts";

let popSnap: Partial<Record<PanelTab, number>> = {};
const popSubs = new Set<() => void>();
function popChanged() {
  popSnap = Object.fromEntries([...pops.values()].map((p) => [p.tab, p.id]));
  try { sessionStorage.setItem(SS, JSON.stringify([...pops.values()].map((p) => ({ id: p.id, tab: p.tab })))); } catch { /* */ }
  popSubs.forEach((f) => f());
}
/** 哪些标签现在在独立窗口里：{ 标签: 窗口 id } */
export function usePopouts() {
  return useSyncExternalStore((f) => { popSubs.add(f); return () => { popSubs.delete(f); }; }, () => popSnap);
}
export function popoutWinId(tab: PanelTab): number | null {
  return popSnap[tab] ?? null;
}

const pvWaits = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
let pvSeq = 0;

/** 主窗口把 c2-preview 只读查询转发给已弹出的「预览」子窗口执行。 */
export function askPopoutPreview(winId: number, op: string, args: Record<string, unknown>, timeoutMs = 12_000): Promise<unknown> {
  const id = ++pvSeq;
  return new Promise((ok, fail) => {
    const timer = window.setTimeout(() => { pvWaits.delete(id); fail(new Error("弹出预览窗口没有回应")); }, timeoutMs);
    pvWaits.set(id, { ok, fail, timer });
    send(winId, { t: "pv-query", id, op, args }).catch((e) => {
      pvWaits.delete(id);
      clearTimeout(timer);
      fail(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

let canPop: boolean | null = null;
export async function popoutSupported(): Promise<boolean> {
  if (canPop == null) {
    const h = await native.hello();
    canPop = !!h && h.win === 0 && h.ops.includes("win.open") && h.ops.includes("win.post");
  }
  return canPop;
}

const send = (id: number, m: PopMsg) => native.call("win.post", { to: id, msg: encode(m) }).catch(() => {});

function dataOf(s: Record<string, unknown>, tab: PanelTab, keys?: Iterable<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys ?? Object.keys(s)) {
    const v = s[k];
    if (typeof v === "function" || SKIP_KEYS.has(k)) continue;
    if (k === "items" && !ITEMS_TABS.has(tab)) continue;
    out[k] = v;
  }
  return out;
}

// 镜像：收集变了的字段，120ms 推一次
const dirty = new Set<string>();
let flushTimer = 0;
function flush() {
  flushTimer = 0;
  if (!dirty.size) return;
  const keys = [...dirty];
  dirty.clear();
  const s = useC2.getState() as unknown as Record<string, unknown>;
  for (const p of pops.values()) {
    if (!p.ready) continue;
    const patch = dataOf(s, p.tab, keys);
    if (Object.keys(patch).length) void send(p.id, { t: "state", full: false, patch });
  }
}

async function handle(from: number, m: PopMsg) {
  const p = pops.get(from);
  if (!p) return;
  if (m.t === "ready") {
    p.ready = true;
    const s = useC2.getState() as unknown as Record<string, unknown>;
    void send(p.id, { t: "state", full: true, patch: dataOf(s, p.tab), theme: loadTheme() });
    return;
  }
  if (m.t === "close") { void native.call("win.close", { id: from }).catch(() => {}); return; }
  if (m.t === "pv-reply") {
    const w = pvWaits.get(m.id);
    if (!w) return;
    pvWaits.delete(m.id);
    clearTimeout(w.timer);
    if (m.ok) w.ok(m.value); else w.fail(new Error(m.error || "弹出预览查询失败"));
    return;
  }
  if (m.t !== "invoke" && m.t !== "act") return;
  const reply = (ok: boolean, value?: unknown, error?: string) => send(from, { t: "reply", id: m.id, ok, value: value === undefined ? null : value, error });
  try {
    if (m.t === "invoke") {
      if (!INVOKE_OK.has(m.cmd)) throw new Error(`弹出窗口里不能调用 ${m.cmd}`);
      const args = m.args && typeof m.args === "object" ? { ...m.args } : {};
      if (m.cmd === "open_url") {
        const u = typeof args.url === "string" ? args.url.trim() : "";
        if (!/^https?:\/\//i.test(u)) throw new Error("弹出窗口只允许打开 http/https 链接");
      }
      void reply(true, await transport.invoke(m.cmd, args, Math.min(Number(m.timeoutMs) || 60_000, 120_000)));
    } else {
      const fn = (useC2.getState() as unknown as Record<string, unknown>)[m.name];
      if (typeof fn !== "function" || ACT_DENY.has(m.name)) throw new Error(`弹出窗口里不能执行 ${m.name}`);
      void reply(true, await (fn as (...a: unknown[]) => unknown)(...(Array.isArray(m.args) ? m.args : [])));
    }
  } catch (e) {
    void reply(false, undefined, e instanceof Error ? e.message : String(e));
  }
}

let hostHooked = false;
function hookHost() {
  if (hostHooked) return;
  hostHooked = true;
  native.on("win.message", (ev) => {
    const m = decode(ev.msg);
    if (m) void handle(ev.from, m);
  });
  native.on("win.closed", (ev) => {
    const p = pops.get(ev.id);
    if (!p) return;
    pops.delete(ev.id);
    popChanged();
    if (closingAll) return;
    // 面板回到原位置
    const st = useC2.getState();
    st.setPanelTab(p.tab);
    if (!st.panelOpen) st.setPanel(true);
  });
  useC2.subscribe((s, prev) => {
    if (!pops.size) return;
    // 切换账号：子窗口一起关
    if (s.switchJob?.phase === "switching" && prev.switchJob?.phase !== "switching") { closeAllPopouts(); return; }
    const a = s as unknown as Record<string, unknown>, b = prev as unknown as Record<string, unknown>;
    for (const k of Object.keys(a)) if (a[k] !== b[k] && typeof a[k] !== "function") dirty.add(k);
    if (dirty.size && !flushTimer) flushTimer = window.setTimeout(flush, 120);
  });
}

/** 把右侧面板的一个标签弹出成独立窗口；已经弹出的不重复开。 */
export async function popOut(tab: PanelTab): Promise<void> {
  if (!POPPABLE.has(tab) || !(await popoutSupported())) return;
  if ([...pops.values()].some((p) => p.tab === tab)) return;
  hookHost();
  const r = await native.call<{ id: number }>("win.open", {
    path: `/claude/index.html?popout=${encodeURIComponent(tab)}`,
    title: `Urd Desktop · ${PANEL_TITLES[tab]}`,
    w: 560, h: 760,
  });
  pops.set(r.id, { id: r.id, tab, ready: false });
  popChanged();
  // 弹出的标签不留在侧栏里占位：侧栏切到别的标签
  const st = useC2.getState();
  if (st.panelTab === tab) {
    const next = (["changes", "files", "output", "terminal", "preview", "artifacts", "tasks", "details"] as PanelTab[])
      .find((t) => t !== tab && ![...pops.values()].some((p) => p.tab === t));
    if (next) st.setPanelTab(next);
  }
}

/** 收回到侧栏：关掉对应的子窗口（win.closed 里会把面板切回来）。 */
export function dock(tab: PanelTab) {
  for (const p of pops.values()) if (p.tab === tab) void native.call("win.close", { id: p.id }).catch(() => {});
}

let closingAll = false;
export function closeAllPopouts() {
  closingAll = true;
  const ids = [...pops.keys()];
  for (const id of ids) void native.call("win.close", { id }).catch(() => {});
  setTimeout(() => { closingAll = false; }, 1000);
}

/** 主窗口启动时：上次（刷新前）开着的子窗口已经联系不上了，关掉按原样重开。 */
export async function restorePopouts(): Promise<void> {
  let saved: { id: number; tab: PanelTab }[] = [];
  try { saved = JSON.parse(sessionStorage.getItem(SS) || "[]"); } catch { /* */ }
  if (!Array.isArray(saved) || !saved.length) return;
  try { sessionStorage.removeItem(SS); } catch { /* */ }
  if (!(await popoutSupported())) return;
  hookHost();
  for (const s of saved) {
    if (!s || typeof s.id !== "number" || !POPPABLE.has(s.tab)) continue;
    if (isCoreMode) {
      pops.set(s.id, {id:s.id, tab:s.tab, ready:false});
      try { await native.call("win.post", {to:s.id, msg:encode({t:"host-ready"})}); }
      catch { pops.delete(s.id); }
      popChanged();
      continue;
    }
    await native.call("win.close", { id: s.id }).catch(() => {});
    await popOut(s.tab).catch(() => {});
  }
}

// ===================================================================
// 子窗口
// ===================================================================

/** 子窗口启动：store 改成主窗口的镜像，然后向主窗口报到。 */
export function startChildMirror(): void {
  const st = useC2.getState() as unknown as Record<string, unknown>;
  const proxied: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(st)) {
    if (typeof v === "function") proxied[k] = (...args: unknown[]) => askHost({ t: "act", name: k, args: args.map((a) => (a === undefined ? null : a)) });
  }
  useC2.setState(proxied as never);

  onHost((m) => {
    if (m.t === "host-ready") { void postHost({t:"ready"}); }
    else if (m.t === "state") {
      useC2.setState(m.patch as never);
      if (m.theme) applyTheme(m.theme as Theme, false, false);
    } else if (m.t === "pv-query") {
      void import("./preview-bus").then(async ({ handleLocalPreviewQuery }) => {
        try {
          const value = await handleLocalPreviewQuery(m.op, m.args || {});
          await postHost({ t: "pv-reply", id: m.id, ok: true, value });
        } catch (e) {
          await postHost({ t: "pv-reply", id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      });
    }
  });
  void postHost({ t: "ready" }).catch((e) => console.error("[popout] 报到失败", e));
}

/** 子窗口关自己（「收回到侧栏」、Cmd+W）。 */
export async function closeSelf(): Promise<void> {
  const id = await selfId();
  await native.call("win.close", { id }).catch(() => {});
}
