import { chat, fake, push, show } from "./mount";
import { beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SettingsModal } from "../../src/components/Settings";
import { switchTo } from "../../src/core/conn";
import { useC2 } from "../../src/store";

const tab = (name: string) => userEvent.click(page.getByRole("dialog").getByRole("button", { name }).first());

beforeEach(async () => {
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
});

test("改一个开关：马上生效，也写进了存设置的文件，重启后还在", async () => {
  const net = page.getByRole("switch", { name: "允许联网" });
  const was = net.element().getAttribute("aria-checked") === "true";
  await userEvent.click(net);
  await expect.element(net).toHaveAttribute("aria-checked", String(!was));
  // fake.prefs 就是核心存设置的那个文件，重启后界面从它读
  await expect.poll(() => fake.prefs.net).toBe(!was);
  await userEvent.click(net);
  await expect.poll(() => fake.prefs.net).toBe(was);
});

test("切到外观页选深色：整个界面跟着变，存了下来", async () => {
  await tab("外观与动效");
  const modes = page.getByRole("radiogroup", { name: "外观模式" });
  const color = () => getComputedStyle(document.documentElement).getPropertyValue("color-scheme") + getComputedStyle(document.body).backgroundColor;
  await userEvent.click(modes.getByRole("radio", { name: "浅色" }));
  const light = color();
  await userEvent.click(modes.getByRole("radio", { name: "深色" }));
  await expect.poll(color).not.toBe(light);
  await expect.element(modes.getByRole("radio", { name: "深色" })).toHaveAttribute("aria-checked", "true");
  expect(JSON.parse(localStorage.getItem("c2-refresh-theme")!).appearance).toBe("dark");
  // 键盘也能换
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(modes.getByRole("radio", { name: "浅色" })).toHaveAttribute("aria-checked", "true");
});

test("去掉账号在「…」里，点了还要确认；取消就什么都不动", async () => {
  await tab("账号与用量");
  const remove = page.getByRole("menuitem", { name: "从这台电脑上去掉…" });
  await expect.element(remove).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "「乙」的更多操作" }));
  await userEvent.click(remove);
  const dlg = page.getByRole("dialog", { name: "从这台电脑上去掉「乙」？" });
  await userEvent.click(dlg.getByRole("button", { name: "取消" }));
  await expect.element(dlg).not.toBeInTheDocument();
  expect(fake.prefs.connections.map((c: { name: string }) => c.name)).toEqual(["甲", "乙"]);
  // 账号名在这一页只出现一次
  expect(page.getByText("甲", { exact: true }).elements()).toHaveLength(1);
});

test("切账号后，长期指令不再是上一个账号的", async () => {
  await tab("长期指令");
  await chat({ t: "instructions", text: "甲的长期指令" });
  const text = () => page.getByRole("dialog").getByRole("textbox").elements().map((x) => (x as HTMLTextAreaElement).value).join();
  await expect.poll(text).toContain("甲的长期指令");
  await switchTo("c2");
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c2"));
  await expect.poll(text).not.toContain("甲");
  await push("c2ly-status", "online");
  await chat({ t: "instructions", text: "乙的长期指令" });
  await expect.poll(text).toContain("乙的长期指令");
  await switchTo("c1");
  await push("c2ly-status", "online");
});

test("Esc 关掉设置", async () => {
  expect(useC2.getState().settingsTab).toBe("general");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => useC2.getState().settingsTab).toBe(null);
});
