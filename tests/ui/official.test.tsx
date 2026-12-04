// 官方 C2 Cloud 模式：store、桥接和界面是真的，假的是官方程序（照 c2-cloud-client c4f1b6e apps/desktop/src-tauri/src/bridge.rs 回话）和系统钥匙串。
import { fake } from "../unit/fake-tauri";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import "../../src/tokens.css";
import "../../src/styles.css";

type Obj = Record<string, any>;
const wait = { timeout: 15_000 };
const PORT = 4999;

/** 官方程序：记下收到的每条消息，照真程序的规矩回 */
const app = {
  bridge: 2 as number | undefined, keys: new Set<string>(), answer: "allow" as "allow" | "deny" | "later",
  first: [] as Obj[], calls: [] as Obj[], live: null as Conn | null, n: 0,
  deny: new Set(["set_consent", "set_folders", "consent_reply"]),
};
const ctl: string[] = [];
let vault: string | null = null;

class Conn {
  readyState = 0;
  onopen?: () => void; onclose?: () => void; onerror?: () => void; onmessage?: (e: { data: string }) => void;
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }); }
  say(v: Obj) { setTimeout(() => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(v) }); }); }
  close() { setTimeout(() => { if (this.readyState === 3) return; this.readyState = 3; if (app.live === this) app.live = null; this.onclose?.(); }); }
  refuse(error: string) { this.say({ t: "error", error }); this.close(); }
  enter() {
    app.live = this;
    this.say({ t: "hello", version: app.bridge ? "0.1.48" : "0.1.47", ...(app.bridge ? { scope: "full" } : {}), state: [{ name: "c2ly-status", payload: "online" }] });
  }
  send(text: string) {
    const m = JSON.parse(text);
    if (m.t === "invoke") {
      app.calls.push(m);
      if (app.bridge && app.deny.has(m.cmd)) { this.say({ t: "reply", id: m.id, ok: false, value: `not allowed over the bridge: ${m.cmd}; do this in the C2 Cloud window` }); return; }
      if (m.cmd === "show_window") { this.say({ t: "reply", id: m.id, ok: false, value: "Command show_window not found" }); return; }
      this.say({ t: "reply", id: m.id, ok: true, value: m.cmd === "__prefs" ? { "c2ly-prefs": JSON.stringify(fake.prefs) } : null });
      return;
    }
    app.first.push(m);
    if (!app.bridge) { if (m.token === "tok") this.enter(); else this.close(); return; }
    if (m.t === "hello") { if (app.keys.has(m.key)) this.enter(); else this.refuse(m.token ? "pair first: this app needs a key of its own" : "unknown key: pair again"); return; }
    if (m.t !== "pair" || m.token !== "tok") { this.refuse("wrong token"); return; }
    if (app.answer === "deny") this.refuse("the owner did not allow this app");
    if (app.answer !== "allow") return;
    const key = `key-${++app.n}`;
    app.keys.add(key);
    this.say({ t: "paired", key, scope: m.scope });
    this.enter();
  }
}
const Real = globalThis.WebSocket;
globalThis.WebSocket = new Proxy(Real, { construct: (T, a) => (String(a[0]).includes(`:${PORT}`) ? new Conn() : Reflect.construct(T, a)) as object });

Object.assign(fake.on, {
  kernel_info: () => ({ id: "x", found: true, alive: true, running: true, port: PORT, token: "tok", pid: 1, version: "x", bridge: app.bridge, age: 60_000 }),
  kernel_ctl: (a: Obj) => { ctl.push(a.action); return {}; },
  bridge_key: (a: Obj) => { if (typeof a.next === "string") vault = a.next || null; return vault; },
});

let useC2: typeof import("../../src/store").useC2;
let root: ReturnType<typeof createRoot>;
const conn = () => useC2.getState().conn;
/** 官方重启：断开，按 bridge.json 重新连 */
const restart = async () => { app.first.length = 0; app.live?.close(); await vi.waitFor(() => expect(app.first.length).toBeGreaterThan(0), wait); };

beforeAll(async () => {
  // 运行模式在加载时就定下；定完马上去掉，不影响同一个浏览器里的别的测试
  sessionStorage.setItem("c2desk-core-mode-running", "official");
  ({ useC2 } = await import("../../src/store"));
  sessionStorage.removeItem("c2desk-core-mode-running");
  const { ConnBar } = await import("../../src/components/ConnBar");
  const { Consents } = await import("../../src/components/Consent");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  root.render(<><ConnBar /><Consents /></>);
  await vi.waitFor(() => expect(conn()).toBe("ready"), wait);
});
beforeEach(() => { app.calls.length = 0; ctl.length = 0; });
afterEach(() => { app.bridge = 2; app.answer = "allow"; });

test("第一次连：申请完全控制，拿到的 key 存起来，之后用 key 登录", async () => {
  expect(app.first).toEqual([{ t: "pair", token: "tok", name: "Urd Desktop", scope: "full" }]);
  expect(vault).toBe("key-1");
  await restart();
  expect(app.first).toEqual([{ t: "hello", key: "key-1" }]);
  await vi.waitFor(() => expect(conn()).toBe("ready"), wait);
});

test("在官方里被移除了：丢掉旧 key，重新申请，等的时候说清楚去哪里点", async () => {
  app.keys.clear(); app.answer = "later";
  await restart();
  await expect.element(page.getByText(/请在 C2 Cloud 的窗口里.*允许/), wait).toBeVisible();
  await vi.waitFor(() => expect(app.first.map((m) => m.t)).toEqual(["hello", "pair"]), wait);
  expect(vault).toBeNull();
  // 没看到弹窗：重新申请一次
  app.answer = "allow";
  await page.getByRole("button", { name: "重新请求" }).click();
  await vi.waitFor(() => expect(conn()).toBe("ready"), wait);
  expect(app.keys.has(vault!)).toBe(true);
});

test("点了拒绝：不再自己去问，点「重新请求」才问", async () => {
  app.keys.clear(); app.answer = "deny";
  await restart();
  await expect.element(page.getByText(/C2 Cloud 没有允许/), wait).toBeVisible();
  const asked = app.first.length;
  await new Promise((ok) => setTimeout(ok, 4500)); // 平时断线 2 秒就重连
  expect(app.first.length).toBe(asked);
  app.answer = "allow";
  await page.getByRole("button", { name: "重新请求" }).click();
  await vi.waitFor(() => expect(conn()).toBe("ready"), wait);
  expect(ctl).toContain("window");
});

test("只能在官方窗口里改的：说清楚，把它的窗口叫出来，改完回来重读", async () => {
  const before = useC2.getState().prefs.consent;
  await useC2.getState().setConsentMode("all");
  const said = useC2.getState().items.map((i) => ("text" in i ? i.text : "")).join("\n") + useC2.getState().error;
  expect(said).toMatch(/只能在 C2 Cloud 的窗口里/);
  expect(said).not.toMatch(/not allowed/);
  expect(useC2.getState().prefs.consent).toBe(before);
  await vi.waitFor(() => expect(ctl).toContain("window"), wait);
  fake.prefs = { ...fake.prefs, consent: "all" };
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(useC2.getState().prefs.consent).toBe("all"), wait);
});

test("本机操作的授权：这里不能代答，指到官方窗口；执行完卡片自己收起", async () => {
  const ask = () => app.live!.say({ t: "event", name: "c2ly-consent", payload: { id: 7, tool: "exec", summary: "rm -rf build" } });
  ask();
  await expect.element(page.getByText("rm -rf build")).toBeVisible();
  expect(page.getByRole("button", { name: "允许", exact: true }).elements()).toEqual([]);
  await page.getByRole("button", { name: "打开 C2 Cloud 窗口" }).click();
  await vi.waitFor(() => expect(ctl).toContain("window"), wait);
  app.live!.say({ t: "event", name: "c2ly-chat", payload: JSON.stringify({ t: "event", session: "a", kind: "tool_result", text: "ok" }) });
  await vi.waitFor(() => expect(page.getByText("rm -rf build").elements()).toEqual([]), wait);
  expect(app.calls.some((c) => c.cmd === "consent_reply")).toBe(false);
});

test("0.1.47 的官方：照旧用 token 登录，授权在这里就能答", async () => {
  app.bridge = undefined;
  await restart();
  expect(app.first).toEqual([{ t: "hello", token: "tok" }]);
  await vi.waitFor(() => expect(conn()).toBe("ready"), wait);
  app.live!.say({ t: "event", name: "c2ly-consent", payload: { id: 8, tool: "exec", summary: "ls" } });
  await page.getByRole("button", { name: "允许", exact: true }).click();
  await vi.waitFor(() => expect(app.calls.find((c) => c.cmd === "consent_reply")?.args).toEqual({ id: "8", allow: true }), wait);
});
