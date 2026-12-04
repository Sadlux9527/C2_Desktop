// 性能测试的页面一侧：在真界面里量时间。由 tests/smoke/core-e2e.ts 挂到 app.bench。
// WebKit 的 performance.now() 只精确到 1 毫秒，所以短的事情都重复很多次取平均。
import { useC2 } from "../../src/store";

/** 排在当前任务和它的微任务（React 的同步更新）之后，不等计时器 */
const tick = () => new Promise<void>((ok) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); ok(); }; c.port2.postMessage(0); });
const frame = () => new Promise<void>((ok) => requestAnimationFrame(() => void tick().then(ok)));
/** 让浏览器把欠着的样式和排版算完 */
const layout = () => document.querySelector(".chat")?.scrollHeight ?? document.body.offsetHeight;

/** 启动：界面第一帧、对话列表出来，都是绝对时间，外面减去启动进程那一刻 */
const boot = { frame: 0, list: 0 };
const root = document.getElementById("root");
if (root) {
  const mo = new MutationObserver(() => {
    if (!boot.frame && root.firstElementChild) { boot.frame = -1; requestAnimationFrame(() => requestAnimationFrame(() => { boot.frame = Date.now(); })); }
    if (!boot.list && root.querySelector(".conv")) { boot.list = Date.now(); mo.disconnect(); }
  });
  mo.observe(root, { childList: true, subtree: true });
}

const row = (title: string) => {
  const el = [...document.querySelectorAll<HTMLElement>(".conv")].find((x) => x.querySelector(".t")?.textContent === title);
  if (!el) throw new Error(`侧栏里没有「${title}」`);
  return el;
};
const press = (el: HTMLElement) => {
  const at = { bubbles: true, button: 0, pointerId: 1, isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", at)); el.dispatchEvent(new PointerEvent("pointerup", at)); el.click();
};

/** 从点击到这个对话的最后一段出现并排好版 */
async function open(title: string, last: string) {
  const el = row(title), t = performance.now();
  press(el);
  for (;;) {
    const ai = document.querySelector(".chat .col")?.querySelectorAll(".m.ai .prose");
    if (ai?.length && ai[ai.length - 1].textContent!.includes(last)) break;
    if (performance.now() - t > 30_000) throw new Error(`「${title}」30 秒没打开`);
    await tick();
  }
  layout();
  return performance.now() - t;
}

/** 一次操作到下一帧画完 */
async function respond(act: () => void) {
  const t = performance.now();
  act(); await frame(); layout();
  return performance.now() - t;
}
const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, metaKey: true, bubbles: true, cancelable: true }));
function type(text: string) {
  const el = document.querySelector<HTMLTextAreaElement>(".primary-pane .composer textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 流式：每次刷新占主线程多久（从数据进 store 到排完版），加上窗口看得见时的帧间隔 */
let stopStream: (() => { updates: number; work: number; intervals: number[]; visible: boolean }) | null = null;
function watchStream() {
  let updates = 0, work = 0, busy = false, on = true, visible = !document.hidden;
  const intervals: number[] = [];
  const off = useC2.subscribe((s, p) => {
    if (s.items === p.items || busy) return;
    busy = true; const t = performance.now();
    void tick().then(() => { layout(); work += performance.now() - t; updates++; busy = false; });
  });
  let last = 0;
  const loop = (t: number) => { if (!on) return; if (last) intervals.push(t - last); last = t; if (document.hidden) visible = false; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  stopStream = () => { on = false; off(); return { updates, work, intervals: visible ? intervals : [], visible }; };
}

export const bench = {
  boot, open, respond, key, type, press, row, watchStream,
  stopStream: () => stopStream!(),
  visible: () => !document.hidden,
  /** 每组对话都展开，侧栏里真的有几百行 */
  expand() { for (const b of document.querySelectorAll<HTMLElement>('.conv-more[aria-expanded="false"]')) b.click(); return document.querySelectorAll(".conv").length; },
};
