import { conv, fake, list, push, show } from "./mount";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { AppUpdateBar, AppVersionCtl } from "../../src/components/AppUpdate";
import { Composer } from "../../src/components/Composer";
import { flushDrafts, useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";

afterEach(() => {
  vi.useRealTimers();
  useDrafts.setState({ buckets: {} });
  flushDrafts();
  for (const cmd of ["plugin:updater|check", "plugin:updater|download", "plugin:updater|install"]) delete fake.on[cmd];
});

it("确认更新后，安装程序启动前已经保存刚输入的草稿", async () => {
  fake.on["plugin:updater|check"] = () => ({ rid: 1, version: "9.0.0", currentVersion: "1.0.0" });
  fake.on["plugin:updater|download"] = () => 2;
  const atInstall: unknown[] = [];
  const readDraft = () => JSON.parse(localStorage.getItem("c2desk-drafts") ?? "{}")["c1::a"]?.text;
  fake.on["plugin:updater|install"] = () => { atInstall.push(readDraft()); };
  await push("c2ly-usage", { me: "member", cloud: true });
  await list(conv("a"), conv("b", "另一个对话", { running: true }));
  useC2.getState().open("a");
  await show(<><AppVersionCtl /><AppUpdateBar /><Composer /></>);
  await userEvent.click(page.getByRole("button", { name: "检查更新" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await userEvent.fill(page.getByRole("combobox"), "更新前还没发的话");
  await userEvent.click(page.getByRole("button", { name: "更新并重启" }));
  await expect.element(page.getByText(/有 1 个对话还在运行/)).toBeVisible();
  expect(readDraft()).toBeUndefined();
  await userEvent.click(page.getByRole("button", { name: "更新", exact: true }));
  await expect.poll(() => atInstall).toEqual(["更新前还没发的话"]);
});
