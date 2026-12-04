// 从访达拖文件进来。在电脑上运行的对话：能读出文字的做附件，其余写成 @路径，让 Claude 自己去打开（和官方一样）。
import { conv, fake, got, history, list, push, show } from "./mount";
import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";

const box = page.getByRole("combobox");
const notes = () => useC2.getState().items.flatMap((x) => (x.k === "note" ? [x.text] : [])).join("\n");
const drop = (...paths: string[]) => emit("tauri://drag-drop", { paths });
const files: Record<string, string> = {}; // 路径 → 内容；以 / 结尾的是文件夹

beforeEach(async () => {
  Object.assign(files, { "/w/app/src/main.py": "print(1)", "/w/app/子目录/": "", "/u/桌面/旧版 合同.doc": "x", "/u/a.zip": "x", "/u/说明.txt": "你好" });
  fake.on.native = ({ op, args, ...more }: any) => {
    const a = args ?? more;
    if (op === "hello") return { bundleId: "test", platform: "mac", dataDir: "/data", ops: [], limits: { readMax: 8 << 20 } };
    if (op === "fs.stat") {
      const dir = a.path + "/" in files, text = files[a.path];
      return { path: a.path, exists: dir || text !== undefined, type: dir ? "dir" : "file", size: text?.length ?? 0, mtimeMs: 1 };
    }
    if (op === "fs.read") { const b = new TextEncoder().encode(files[a.path]); return { b64: btoa(String.fromCharCode(...b)), offset: 0, length: b.length, size: b.length, eof: true, mtimeMs: 1 }; }
    throw "没有这个操作";
  };
  fake.on.read_attachment = ({ path }) => { if (/大图/.test(path)) throw "larger than 5 MB"; return { media_type: "image/png", data: "iVBORw0KGgo=" }; };
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a", "a", { folder: "/w/app", on_computer: true }), conv("c"));
  useC2.getState().open("a");
  await history("a", []);
  await show(<Composer />);
});
afterEach(() => { for (const k of Object.keys(fake.on)) delete fake.on[k]; useDrafts.setState({ buckets: {} }); });

test("读不了的文件、文件夹写成 @路径：项目里的用相对路径，别处的用完整路径，有空格的加引号", async () => {
  await userEvent.fill(box, "看看");
  await drop("/w/app/src/main.py", "/w/app/子目录", "/u/a.zip", "/u/桌面/旧版 合同.doc");
  await expect.element(box).toHaveValue('看看 @src/main.py @子目录/ @/u/a.zip @"/u/桌面/旧版 合同.doc" ');
  expect(notes()).not.toContain("不支持");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send").map((m) => m.text)).toEqual(['看看 @src/main.py @子目录/ @/u/a.zip @"/u/桌面/旧版 合同.doc"']), { timeout: 8000 });
});

test("能读的照旧做附件；读失败的改成路径，不留一张发不出去的卡片", async () => {
  await drop("/u/说明.txt");
  await expect.element(page.getByText("说明.txt")).toBeVisible();
  await expect.element(box).toHaveValue("");
  files["/u/坏的.docx"] = "不是真的 docx";
  await drop("/u/坏的.docx");
  await expect.element(box).toHaveValue("@/u/坏的.docx ");
  expect(notes()).toContain("坏的.docx");
  expect(document.querySelector(".composer")!.textContent).not.toContain("失败");
});

test("图片照旧做缩略图；太大的、超过 6 张的改成路径", async () => {
  await drop("/u/1.png", "/u/大图.png");
  await expect.element(box).toHaveValue("@/u/大图.png ");
  await vi.waitFor(() => expect(document.querySelectorAll(".composer .thumb").length).toBe(1));
  await drop("/u/2.png", "/u/3.png", "/u/4.png", "/u/5.png", "/u/6.png", "/u/7.png");
  await expect.element(box).toHaveValue("@/u/大图.png @/u/7.png ");
  expect(document.querySelectorAll(".composer .thumb").length).toBe(6);
});

test("云端对话不变：文件传到容器，不写本机路径", async () => {
  useC2.getState().open("c");
  await history("c", []);
  await drop("/u/a.zip");
  await vi.waitFor(() => expect(got("file_put")[0]).toMatchObject({ name: "a.zip" }));
  await expect.element(box).toHaveValue("");
});
