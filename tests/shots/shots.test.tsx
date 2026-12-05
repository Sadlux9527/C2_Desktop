// 见 vitest.config.ts。加一张图：在 shots 里加一项，名字就是文件名。
import { chat, fake, history, push } from "../ui/mount";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { saveHomePrefs } from "../../src/components/Home";
import { put, useDisk } from "../ui/disk";
import { docx, png, pptx, textPdf, xlsx } from "../ui/samples";
import { closeAllPopovers } from "../../src/components/ui";
import { useConn } from "../../src/core/conn";
import { useC2 } from "../../src/store";
import { applyTheme, loadTheme, updateTheme } from "../../src/theme";

const now = Math.floor(Date.now() / 1000);
const F = "/Users/me/work/shop", G = "/Users/me/work/site";
const conv = (id: string, title: string, ago: number, folder: string, more: object = {}) => ({ id, title, running: false, updated_at: now - ago, folder, on_computer: true, ...more });
const sessions = [
  conv("a", "首页加载慢，看看原因", 60, F, { running: true }),
  conv("b", '<c2-attachment name="修改说明-第二版.pptx" type="pptx" path="/Users/me/x.pptx">', 4000, F),
  conv("c", "/Users/me/work/shop/docs/接续提示词.md 你来接着做", 9000, F),
  conv("d", "订单导出功能", 90000, F),
  conv("e", "@电池组二维码标签方案.md 你觉得这个方案怎么样", 190000, G),
  conv("f", "网站改版排期", 390000, G),
];
const talk = [
  { kind: "user", text: "首页加载慢，看看原因" },
  { kind: "thinking", text: "先看入口文件" },
  { kind: "tool_call", text: 'fs_read({"path":"src/main.tsx"})' },
  { kind: "tool_result", text: "ok" },
  { kind: "tool_call", text: 'exec({"command":"pnpm build"})' },
  { kind: "tool_result", text: "ok" },
  { kind: "text", text: "首屏一次加载了 **2.3 MB** 脚本。\n\n| 文件 | 大小 |\n|---|---|\n| pdf.js | 1.2 MB |\n| xlsx | 0.8 MB |\n\n建议把这两个改成用到时再加载。" },
] as never;
const tree: Record<string, [string, boolean][]> = {
  "": [["docs", true], ["public", true], ["src", true], [".gitignore", false], ["README.md", false], ["index.html", false], ["logo.png", false], ["package.json", false], ["vite.config.ts", false]],
  src: [["App.tsx", false], ["main.tsx", false], ["styles.css", false]],
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const st = () => useC2.getState();
const usage = (h5: number, d7: number) => push("c2ly-usage", {
  me: "me-a", quota: [{ name: "five_hour", utilization: h5, resets_at: now + 9000 }, { name: "seven_day", utilization: d7, resets_at: now + 400000 }],
  today: { cost_usd: 3.2, requests: 41, input: 9e4, output: 4e4, cache_read: 4e6, cache_write: 3e5 },
  week: { cost_usd: 21, requests: 260, input: 6e5, output: 3e5, cache_read: 3e7, cache_write: 2e6 },
  month: { cost_usd: 74, requests: 930, input: 2e6, output: 1.1e6, cache_read: 1e8, cache_write: 7e6 },
});
const talking = async () => { st().open("a"); await history("a", talk); };
const panel = (tab: string) => async () => { await talking(); st().setPanel(true); st().setPanelTab(tab as never); };
const settings = (tab: string) => () => st().openSettings(tab as never);

const shots: Record<string, () => unknown> = {
  home: () => {},
  search: () => st().openSearch("all"),
  chat: talking,
  "quota-high": () => usage(91, 64),
  "quota-pop": () => page.getByRole("button", { name: /^5 小时/ }).click(),
  rail: () => page.getByRole("button", { name: "收起侧栏" }).first().click(),
  "set-acct-more": async () => { settings("account")(); await page.getByRole("button", { name: "「乙」的更多操作" }).click(); },
  narrow: async () => { await page.viewport(820, 820); await panel("files")(); },
  split: async () => { await talking(); st().openSplit("d"); await history("d", talk); },
  "panel-none": async () => { await panel("files")(); useC2.setState({ panelTabs: [] }); },
  "panel-plus": async () => { await panel("files")(); await page.getByRole("button", { name: "打开其他标签" }).click(); },
  "panel-find": async () => { await panel("files")(); await page.getByRole("searchbox", { name: "按文件名找" }).fill("a"); },
  ...Object.fromEntries(["changes", "files", "output", "terminal", "preview", "artifacts", "tasks", "details"].map((t) => [`panel-${t}`, panel(t)])),
  ...Object.fromEntries(["general", "appearance", "claude", "instructions", "mcp", "snippets", "schedules", "cloud", "plugins", "subscription", "account"].map((t) => [`set-${t}`, settings(t)])),
};

/** 文件页里打开一个文件 */
const file = (rel: string, data: () => string | Uint8Array | Promise<Uint8Array>) => async () => { put(`${F}/${rel}`, await data()); await talking(); await st().openPanelFile(rel); };
Object.assign(shots, {
  "file-pdf": async () => {
    await file("合同.pdf", () => textPdf(["Purchase contract", "Payment terms", "Signatures"]))();
    await vi.waitFor(() => expect(document.querySelector(".fv-page canvas")).toBeTruthy(), { timeout: 10_000 });
  },
  "file-docx": file("合同.docx", () => docx("采购合同", "三万元")),
  "file-xlsx": async () => {
    await file("账目.xlsx", () => xlsx({ 一月: [["日期", "项目", "经手人", "金额"], ...Array.from({ length: 60 }, (_, i) => [`1月${(i % 31) + 1}日`, ["房租", "水电", "差旅，含酒店和高铁票", "打印纸"][i % 4], ["小王", "小李"][i % 2], 120 + i * 37]), ["合计", "", "", 73290]], 二月: [["空"]] }, { D62: "SUM(D2:D61)" }))();
    await page.getByRole("cell", { name: "73290" }).click();
  },
  "file-pptx": file("汇报.pptx", async () => pptx("季度汇报", "销量涨了两成", "这里停一下", await png(400, 220))),
  "file-img": file("海报.png", () => png(1600, 900)),
  "file-md": file("说明.md", () => "# 用法\n\n先装依赖，再启动：\n\n```sh\npnpm install\npnpm dev\n```\n\n- 端口是 **5198**\n- 改完会自动刷新\n\n| 命令 | 做什么 |\n|---|---|\n| `pnpm test` | 跑测试 |\n| `pnpm verify` | 提交前全跑一遍 |\n"),
  "file-code": file("src/cart.ts", () => 'import { price } from "./price";\n\n// 满 200 减 20\nexport function total(items: Item[]) {\n  const sum = items.reduce((n, i) => n + price(i) * i.count, 0);\n  return sum >= 200 ? sum - 20 : sum;\n}\n'),
  "file-none": file("素材.zip", () => new Uint8Array(3_400_000)),
});

for (const [k, label] of [["type", "文字"], ["home", "首页与动效"], ["side", "侧栏与品牌"], ["chat", "对话与输入"]])
  shots[`set-look-${k}`] = async () => { settings("appearance")(); await page.getByRole("radio", { name: label, exact: true }).click(); };

shots["home-classic"] = () => { saveHomePrefs({ layout: "classic" }); };
shots["search-hit"] = async () => {
  st().openSearch("all");
  await page.getByPlaceholder("搜索", { exact: true }).fill("首页");
  await vi.waitFor(() => expect(st().filter).toBe("首页"));
  await chat({ t: "chat_search_hits", q: "首页", hits: [{ session: sessions[0].id, snippet: "…把首页的输入框换成和对话页一样的细条…" }] });
};
for (const id of ["claude", "urd", "deepseek", "parchment", "forest", "dusk", "rose"]) {
  shots[`pal-${id}-home`] = () => { updateTheme({ palette: id }); };
  shots[`pal-${id}-chat`] = async () => { updateTheme({ palette: id }); await talking(); };
}

const only = new RegExp(import.meta.env.SHOTS_ONLY || ".");

test("拍图", { timeout: 300_000 }, async () => {
  fake.prefs = { ...fake.prefs, folders: [F, G] };
  for (const c of ["mcp_status", "mcp_reconnect", "conv_list"]) fake.on[c] = () => [];
  useDisk();
  fake.on.list_dir = ({ rel }) => tree[rel] ?? [];
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  applyTheme(loadTheme(), false, false);
  createRoot(host).render(<App />);
  await vi.waitFor(() => expect(host.childElementCount).toBeGreaterThan(0));
  await push("c2ly-status", "online");
  useConn.setState({ running: true });
  await chat({ t: "sessions", sessions });
  for (const mode of ["light", "dark"] as const) {
    updateTheme({ appearance: mode });
    for (const [name, go] of Object.entries(shots)) {
      if (!only.test(`${mode}-${name}`)) continue;
      await page.viewport(1280, 820);
      closeAllPopovers();
      document.querySelector<HTMLElement>('[aria-label="展开侧栏"]')?.click();
      updateTheme({ palette: "claude" }); saveHomePrefs({ layout: "studio" });
      st().closeSettings(); st().closeSearch(); st().setPanel(false); st().closeSplit(); st().newChat();
      useC2.setState({ panelTabs: ["changes", "files"] });
      await usage(11, 7);
      await go();
      await wait(900); // 等动画停下来
      await page.screenshot({ path: `../../tmp/shots/${import.meta.env.SHOTS}/${mode}-${name}.png` });
      expect(host.childElementCount, `${name} 把整个界面弄没了`).toBeGreaterThan(0);
    }
  }
});
