import { conv, fake, list, push, show } from "./mount";
import { afterEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { AppUpdateBar, AppVersionCtl } from "../../src/components/AppUpdate";
import { Composer } from "../../src/components/Composer";
import { flushDrafts, useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";

afterEach(() => {
  useDrafts.setState({ buckets: {} });
  flushDrafts();
  for (const cmd of ["plugin:updater|check", "plugin:updater|download", "plugin:updater|install"]) delete fake.on[cmd];
});

it("确认更新后，安装程序启动前已经保存刚输入的草稿", async ({ onTestFinished }) => {
  fake.on["plugin:updater|check"] = () => ({ rid: 1, version: "9.0.0", currentVersion: "1.0.0" });
  const beforeInstall: unknown[] = [];
  const atInstall: unknown[] = [];
  const readDraft = () => JSON.parse(localStorage.getItem("c2desk-drafts") ?? "{}")["c1::a"]?.text;
  const listener = new AbortController();
  onTestFinished(() => listener.abort());
  fake.on["plugin:updater|download"] = () => new Promise<number>((finishDownload) => {
    // 同一个输入事件里结束下载，不让防抖或窗口切到后台先写盘。
    window.addEventListener("input", () => {
      beforeInstall.push(readDraft());
      finishDownload(2);
    }, { once: true, signal: listener.signal });
  });
  fake.on["plugin:updater|install"] = () => { atInstall.push(readDraft()); };
  await push("c2ly-usage", { me: "member", cloud: true });
  await list(conv("a"), conv("b", "另一个对话", { running: true }));
  useC2.getState().open("a");
  await show(<><AppVersionCtl /><AppUpdateBar /><Composer /></>);
  await userEvent.click(page.getByRole("button", { name: "检查更新" }));
  await userEvent.click(page.getByRole("button", { name: "更新并重启" }));
  await expect.element(page.getByText(/有 1 个对话还在运行/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "更新", exact: true }));
  await expect.element(page.getByRole("progressbar", { name: "下载进度" })).toBeVisible();
  await userEvent.fill(page.getByRole("combobox"), "更新前还没发的话");
  expect(beforeInstall).toEqual([undefined]);
  await expect.poll(() => atInstall).toEqual(["更新前还没发的话"]);
});
