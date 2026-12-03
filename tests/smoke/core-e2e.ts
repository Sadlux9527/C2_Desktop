// 端到端测试的页面一侧：整个界面照常跑，另外听 core-e2e.mjs 的指挥（读状态、点按钮）。只打进冒烟构建。
import { invoke } from "@tauri-apps/api/core";
import * as native from "../../src/native";
import { useC2 } from "../../src/store";
import { useConn } from "../../src/core/conn";
import * as conn from "../../src/core/conn";
import { HOME_SERVER } from "../../src/core/invite";
import * as auto from "../../src/core/auto";
import * as backup from "../../src/core/local-backup";
import { readParentPrefs, writeParentPrefs } from "../../src/bridge";
import { listSnapshots, takeSnapshot } from "../../src/rewind";

const shown = (e: Element) => !!(e as HTMLElement).offsetParent || e.closest("dialog[open], .dlg-host") !== null;
const top = () => document.querySelector("dialog[open]") || document.querySelector(".dlg-host:not([data-leaving]) .dlg") || document.body;
const app = {
  invoke, native, useC2, useConn, conn, auto, backup, readParentPrefs, writeParentPrefs, listSnapshots, takeSnapshot,
  useTestHome(url: string, pin: string) {
    if (new URL(url).hostname !== "127.0.0.1") throw new Error("测试主服必须在回环地址");
    Object.assign(HOME_SERVER, { u: url, p: pin, a: "" });
  },
  text: () => (top() as HTMLElement).innerText,
  dialog: () => (top() === document.body ? "" : (top() as HTMLElement).innerText),
  click(label: string) {
    const b = [...top().querySelectorAll("button")].find((x) => x.textContent!.trim() === label && shown(x) && !x.disabled);
    if (!b) throw new Error(`没有按钮「${label}」：${(top() as HTMLElement).innerText.slice(0, 300)}`);
    b.click();
  },
  fill(label: string, value: string) {
    const l = [...top().querySelectorAll("label")].find((x) => x.textContent!.trim() === label), i = l && document.getElementById(l.htmlFor) as HTMLInputElement | null;
    if (!i) throw new Error(`没有输入框「${label}」`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, value);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  },
};
const port = new URLSearchParams(location.search).get("port");
if (native.hello && port) void native.hello().then((h) => {
  if (h?.bundleId !== "io.foldlane.desktop.coretest") return;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  ws.onmessage = async ({ data }) => {
    const { id, js } = JSON.parse(data);
    let out: object;
    try { out = { id, value: await new Function("app", `return (async () => { ${js} })()`)(app) }; }
    catch (e) { out = { id, error: e instanceof Error ? e.message : String(e) }; }
    ws.send(JSON.stringify(out));
  };
});
