// 设置 › MCP 的整套流程，在真界面上点，连真内核：添加、状态、编辑改名、停用、删除，
// 以及确认外部清空运行列表后，重开界面和定时器都不会重发。
// 开法：C2_KERNEL_ID=<测试副本> C2DESK_START=tests/smoke/mcp.html pnpm tauri dev。会换掉内核的 MCP 列表，别对着真 C2 跑。
// 结果在数据目录的 test/mcp.json，截图是 test/mcp-*.png。使用带 __setPrefs 的空白测试副本。
import "./official-mode";
import "../../src/main";
import * as native from "../../src/native";
import { transport } from "../../src/bridge";
import { useC2 } from "../../src/store";
import type { McpRuntimeState } from "../../src/mcp";
import { invoke } from "@tauri-apps/api/core";

const ECHO = `import readline from "node:readline";
const out = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const q = JSON.parse(l);
  if (q.method === "initialize") out(q.id, { protocolVersion: q.params.protocolVersion, serverInfo: { name: "echo", version: "1" }, capabilities: { tools: {} } });
  else if (q.method === "tools/list") out(q.id, { tools: [{ name: "env_" + Buffer.from(process.env.TOKEN || "").toString("hex"), inputSchema: { type: "object" } }, { name: "echo", inputSchema: { type: "object" } }] });
  else if (q.id !== undefined) out(q.id, {});
});`;

const KEY = "smoke-mcp";
const R: Record<string, unknown> = JSON.parse(sessionStorage.getItem(KEY) || "{}");
const second = !!sessionStorage.getItem(KEY);
const save = () => native.writeData("test/mcp.json", JSON.stringify(R, null, 2));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(150)) {
    const v = await f();
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`等不到：${what}`);
}
async function step(name: string, f: () => Promise<unknown>) {
  const t0 = Date.now();
  try { R[name] = { ok: true, v: (await f()) ?? null, ms: Date.now() - t0 }; }
  catch (e) { R[name] = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  await save();
}
const need = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const card = (name: string) => [...document.querySelectorAll<HTMLElement>(".mcp-card")].find((c) => c.querySelector("b")?.textContent === name);
const btn = (text: string, root: ParentNode = document) => [...root.querySelectorAll("button")].find((b) => b.textContent === text);
const click = async (text: string, root?: ParentNode) => (await until(`按钮 ${text}`, () => btn(text, root))).click();
const fill = (field: string, v: string) => {
  const el = $<HTMLInputElement>(`#mcp-f-${field}`)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = async () => { await sleep(50); $<HTMLFormElement>(".mcp-form")!.requestSubmit(); await sleep(100); };
const status = () => transport.invoke<McpRuntimeState[]>("mcp_status", {});
const inKernel = (name: string) => status().then((l) => l.find((x) => x.name === name));
const cardText = (name: string, t: string, ms?: number) => until(`${name} 显示「${t}」`, () => card(name)?.textContent?.includes(t), ms);
const shot = async (n: string) => { await sleep(300); const s = await native.snapshot({}); await native.call("fs.write", { path: `test/mcp-${n}.png`, b64: s.png }); };

async function main() {
  const h = (await native.hello())!;
  if ((await invoke<{ id: string }>("kernel_info")).id === "com.c2ly.cloud") throw new Error("没设 C2_KERNEL_ID，不对着真 C2 跑");
  await until("连上内核", () => useC2.getState().conn === "ready" && useC2.getState().prefs.accounts, 60_000);
  await sleep(1500);
  useC2.getState().openSettings("mcp");

  if (!second) {
    need(!useC2.getState().prefs.mcp.length, "需要空白官方测试副本");
    await step("validate", async () => {
      await click("添加"); await until("表单", () => $(".mcp-form"));
      await submit();
      need(document.activeElement?.id === "mcp-f-name" && $("#mcp-f-err"), "空名称没有报错或没聚焦");
      fill("name", "只有中文"); await submit();
      const e1 = $("#mcp-f-err")?.textContent;
      fill("name", "远程"); fill("name", "remote"); fill("run", "https://mcp.example.com/mcp"); await submit();
      need(document.activeElement?.id === "mcp-f-run", "远程网址没有拦在这一栏");
      await shot("form");
      return [e1, $("#mcp-f-err")?.textContent];
    });
    await step("added", async () => {
      await native.writeData("test/mcp-echo.mjs", ECHO);
      fill("name", "测试 Echo"); fill("run", `${native.cmdPath((await native.findNode())!)} "${h.dataDir}/test/mcp-echo.mjs"`);
      fill("env", `# 注释\nexport TOKEN="a b\\nc"\n`); await submit();
      await cardText("测试 Echo", "已连接 · 2 个工具");
      const tools = (await inKernel("Echo"))!.tools;
      need(tools.some((t) => t.endsWith("env_6120620a63")), `环境变量没传对：${tools}`);
      return tools;
    });
    await step("failed", async () => {
      await click("添加"); await until("表单", () => $(".mcp-form"));
      fill("name", "bad"); fill("run", "no-such-mcp-command"); await submit();
      await cardText("bad", "启动失败，会自动重试", 40_000);
      return card("bad")!.querySelector(".mcp-st")!.textContent;
    });
    await step("preview", async () => {
      await click("启用预览 MCP");
      await cardText("c2-preview", "个工具");
      await shot("list");
      return (await inKernel("c2-preview"))!.tools.length;
    });
    await step("edit", async () => {
      await click("编辑", card("测试 Echo")); await until("表单", () => $(".mcp-form"));
      const env = $<HTMLTextAreaElement>("#mcp-f-env")!.value;
      need(env === 'TOKEN="a b\\nc"', `回显：${env}`);
      await shot("edit");
      fill("name", "echo2"); await submit();
      await cardText("echo2", "已连接 · 2 个工具");
      need(!(await inKernel("Echo")), "旧名字还在内核里");
      need(useC2.getState().prefs.mcp[0].name === "echo2", "位置变了");
    });
    await step("off", async () => {
      card("bad")!.querySelector<HTMLElement>('[role="switch"]')!.click();
      await cardText("bad", "已停用");
      need(!(await inKernel("bad")), "停用后还在内核里");
    });
    await transport.invoke("set_mcp", { servers: [] });
    sessionStorage.setItem(KEY, JSON.stringify(R));
    location.reload();
    return;
  }

  await step("reopened", async () => {
    await until("官方存储中的 echo2", () => card("echo2"));
    await sleep(31_000);
    await cardText("bad", "已停用");
    need(!(await status()).length, "页面重开或定时器又下发了 MCP");
  });
  await step("removed", async () => {
    for (const n of ["echo2", "bad", "c2-preview"]) {
      await click("删除", card(n));
      await click("删除", await until("确认框", () => $("form.dlg")));
      await until(`${n} 没了`, () => !card(n) && !$(".dlg-host"));
    }
    need(!(await status()).length, "内核里还有");
    await shot("empty");
  });
  await transport.invoke("set_mcp", { servers: [] }).catch(() => {});
  sessionStorage.removeItem(KEY);
  R.done = true;
  await save();
}
main().catch(async (e) => { R.crash = String(e); await save(); });
