import { show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";

test("工作区多时可按路径区分同名目录，键盘编辑正常且关闭后清空搜索", async ({ onTestFinished }) => {
  const previousFolder = useC2.getState().folder;
  onTestFinished(() => useC2.getState().setPick({ folder: previousFolder }));
  const other = "/archive/alpha/projects/shared";
  const selected = "/current/beta/projects/shared";
  const folders = [other, selected, ...Array.from({ length: 7 }, (_, i) => `/work/repo-${i}`)];
  const setFolders = (paths: string[]) => useC2.setState(({ prefs }) => ({ prefs: { ...prefs, folders: paths } }));
  setFolders(folders.slice(0, 8));
  await show(<Composer home />);
  const picker = page.getByRole("button", { name: /^(选择工作区|shared)$/ });
  const add = page.getByRole("menuitem", { name: "添加工作区…" });
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await userEvent.click(picker);
  await expect.element(add).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");

  setFolders(folders);
  await userEvent.click(picker);
  await expect.element(search).toBeVisible();
  const query = "/current/beta/projects";
  await userEvent.fill(search, query);
  const input = search.element() as HTMLInputElement;
  await userEvent.keyboard("{ArrowLeft}");
  expect(input.selectionStart).toBe(query.length - 1);
  await userEvent.keyboard("{ArrowRight}");
  expect(input.selectionStart).toBe(query.length);
  // macOS 的 Home / End 按系统约定不移动输入框光标，其他系统移到首尾；菜单都不能抢焦点。
  const mac = /Mac/.test(navigator.userAgent);
  await userEvent.keyboard("{Home}");
  await expect.element(search).toHaveFocus();
  if (!mac) expect(input.selectionStart).toBe(0);
  await userEvent.keyboard("{End}");
  await expect.element(search).toHaveFocus();
  if (!mac) expect(input.selectionStart).toBe(query.length);
  await expect.element(add).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: /shared.*alpha/ })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitemradio", { name: /shared.*beta/ }));
  await expect.element(picker).toHaveAttribute("title", selected);

  await userEvent.click(picker);
  await expect.element(search).toHaveValue("");
  await expect.element(page.getByRole("menuitemradio", { name: /shared.*alpha/ })).toBeVisible();
  await userEvent.fill(search, "repo-1");
  await expect.element(page.getByRole("menuitemradio", { name: "repo-1", exact: true })).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: /shared/ })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(picker);
  await expect.element(search).toHaveValue("");
});
