import { conv, got, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Sidebar } from "../../src/components/Sidebar";
import { useC2 } from "../../src/store";

const rows = () => [...document.querySelectorAll(".conv .t")].map((x) => x.textContent);
const row = (title: string) => page.getByText(title, { exact: true });

beforeEach(async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    ...Array.from({ length: 8 }, (_, i) => conv(`w${i}`, `工作 ${i}`, { folder: "/work", updated_at: now - i * 60 })),
    conv("h", "家里的", { folder: "/home", updated_at: now - 5 }),
  );
  await show(<Sidebar width={268} onResize={() => {}} />);
});

test("对话按文件夹分组，多出来的点「显示更多」才展开", async () => {
  await expect.element(row("家里的")).toBeVisible();
  expect(rows()).toContain("工作 0");
  expect(rows()).not.toContain("工作 7");
  await userEvent.click(page.getByRole("button", { name: /显示更多/ }));
  await expect.poll(rows).toContain("工作 7");
  expect(rows()).toHaveLength(9);
  // 组内新的在前
  expect(rows().filter((t) => t!.startsWith("工作"))).toEqual(Array.from({ length: 8 }, (_, i) => `工作 ${i}`));
  await userEvent.click(page.getByRole("button", { name: "收起", exact: true }));
  await expect.poll(rows).not.toContain("工作 7");
});

test("点一下打开那个对话，并标成当前", async () => {
  await userEvent.click(row("工作 2"));
  await expect.poll(() => document.querySelector(".conv.cur .t")?.textContent).toBe("工作 2");
  expect(useC2.getState().current).toBe("w2");
  expect(got("chat_history").map((m) => m.session)).toEqual(["w2"]);
});

test("右键改名：名字发给服务器，服务器回来后列表跟着变；取消就什么都不发", async () => {
  const rename = async () => { await userEvent.click(row("家里的"), { button: "right" }); await userEvent.click(page.getByText("重命名…")); };
  await rename();
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "取消" }));
  expect(got("chat_rename")).toEqual([]);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await rename();
  await userEvent.fill(page.getByRole("dialog").getByRole("textbox"), "新名字");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_rename")).toEqual([{ t: "chat_rename", session: "h", title: "新名字" }]);
  await list(conv("h", "新名字", { folder: "/home" }));
  await expect.element(row("新名字")).toBeVisible();
});

test("重命名时选中文字的 Enter 不会提交，选完再按才保存", async () => {
  await userEvent.click(row("家里的"), { button: "right" });
  await userEvent.click(page.getByText("重命名…"));
  const dialog = page.getByRole("dialog", { name: "重命名对话" });
  const input = dialog.getByRole("textbox");
  await userEvent.fill(input, "新名字");
  // macOS 输入法选字时，WebKit 有时只保留 keyCode 229。阻止默认动作才能避免表单隐式提交。
  const enter = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  input.element().dispatchEvent(enter);
  const blockedSubmit = enter.defaultPrevented;
  const sentWhileComposing = got("chat_rename");
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_rename")).toEqual([{ t: "chat_rename", session: "h", title: "新名字" }]);
  expect(blockedSubmit).toBe(true);
  expect(sentWhileComposing).toEqual([]);
});

test("删除要先确认，确认后才告诉服务器", async () => {
  const remove = async () => { await userEvent.click(row("家里的"), { button: "right" }); await userEvent.click(page.getByText("删除…")); };
  await remove();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(got("chat_delete")).toEqual([]);
  await remove();
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: /删除/ }));
  await expect.poll(() => got("chat_delete")).toEqual([{ t: "chat_delete", session: "h" }]);
});
