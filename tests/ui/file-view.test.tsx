// 右侧文件页：看各种文件、改文件。文件在假硬盘上，解析和显示都是真的。
import { conv, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";
import { put, textOf, useDisk } from "./disk";

const st = () => useC2.getState();
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });

beforeEach(async () => {
  useDisk();
  sessionStorage.clear();
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  st().open("a"); st().setPanel(true); st().setPanelTab("files");
});
/** 打开项目里的一个文件 */
const open = async (rel: string, line?: number) => { await show(<RightPanel />); await st().openPanelFile(rel, line); };

test("编辑：没保存的改动留着，再打开接着改，保存写进文件", async () => {
  put("/work/a.txt", "一\n二\n");
  await open("a.txt");
  await userEvent.click(button("编辑"));
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "一\n三\n");
  await userEvent.click(button("返回"));
  await expect.element(page.getByText("未保存")).toBeVisible();
  await userEvent.click(page.getByText("a.txt"));
  await expect.element(area).toHaveValue("一\n三\n");
  await userEvent.click(button("保存"));
  await expect.poll(() => textOf("/work/a.txt")).toBe("一\n三\n");
  await userEvent.click(button("完成"));
  await expect.element(page.getByText("三", { exact: true })).toBeVisible();
});

test("编辑期间文件被改了：先问，不直接盖掉", async () => {
  put("/work/a.txt", "旧");
  await open("a.txt");
  await userEvent.click(button("编辑"));
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "我改的");
  put("/work/a.txt", "Claude 改的");
  await userEvent.click(button("保存"));
  await expect.element(page.getByText(/在你编辑期间被改过/)).toBeVisible();
  expect(textOf("/work/a.txt")).toBe("Claude 改的");
});
