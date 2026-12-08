import { show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Steps } from "../../src/components/Steps";
import { useUiPrefs } from "../../src/ui-prefs";
import { call, ev, open, result, seal, stats, user } from "../unit/events";

test("很长的工具结果先显示开头，点「显示全部」看到最后一行", async () => {
  useUiPrefs.getState().setViewMode("trace");
  const out = Array.from({ length: 3000 }, (_, i) => `第 ${i + 1} 行输出`).join("\n");
  const t = open(seal([user("跑一下"), call("exec", { command: "ls" }), result(out), stats()]));
  const item = t.items.find((x) => x.k === "steps")!;
  await show(<Steps item={item as never} />);
  await expect.element(page.getByText(/第 1 行输出/)).toBeVisible();
  expect(document.body.textContent).not.toContain("第 3000 行输出");
  await userEvent.click(page.getByRole("button", { name: /显示全部/ }));
  expect(document.body.textContent).toContain("第 3000 行输出");
  useUiPrefs.getState().setViewMode("chat");
});

test("本机命令和合并文件收起时显示错误首行，展开后只显示一份完整错误", async () => {
  useUiPrefs.getState().setViewMode("chat");
  const cmdError = "命令执行失败";
  const fileError = "文件不能修改";
  const t = open(seal([
    user("检查工作区"),
    call("exec", { command: "ls" }), ev("tool_error", `\n \n${cmdError}\n命令错误详情`),
    call("fs_read", { path: "a.txt" }), result("正常读取"),
    call("fs_edit", { path: "a.txt" }), ev("tool_error", `\n${fileError}\n文件错误详情`),
    stats(),
  ]));
  const item = t.items.find((x) => x.k === "steps")!;
  await show(<Steps item={item} />);
  await userEvent.click(page.getByRole("button", { name: /查看文件.*运行/ }));
  await expect.element(page.getByText(cmdError, { exact: true })).toBeVisible();
  await expect.element(page.getByText(fileError, { exact: true })).toBeVisible();
  await expect.element(page.getByText(/命令错误详情|文件错误详情/)).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: /ls/ }));
  await expect.element(page.getByText(`${cmdError} 命令错误详情`, { exact: true })).toBeVisible();
  await expect.element(page.getByText(cmdError, { exact: true })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: /读写 a\.txt/ }));
  await expect.poll(() => page.getByText(fileError, { exact: true }).elements()).toHaveLength(1);
  await userEvent.click(page.getByRole("button", { name: /修改 a\.txt/ }));
  await expect.element(page.getByText(`${fileError} 文件错误详情`, { exact: true })).toBeVisible();
  await expect.element(page.getByText(fileError, { exact: true })).not.toBeInTheDocument();
});
