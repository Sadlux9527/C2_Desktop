import { conv, fake, got, hide, list, push, show } from "./mount";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { resetUploads } from "../../src/cloud/upload";
import { Composer } from "../../src/components/Composer";
import { SplitPane } from "../../src/components/SplitPane";
import * as drafts from "../../src/drafts";
import { quoteToComposer } from "../../src/quote";
import { useC2 } from "../../src/store";

// 用命名空间取存盘函数，让没有存盘功能的原版也能跑到行为断言。
const { asDraftImg, flushDrafts, savedDrafts, useDrafts } = drafts;
const state = useC2.getState;
const box = page.getByRole("combobox");
const quote = page.getByRole("button", { name: "移除 引用" });
const thumbnail = page.getByRole("button", { name: "去掉这张图" });
const lostTip = page.getByText(/有 1 个附件没留下/);
const acknowledge = page.getByRole("button", { name: "知道了" });
const disk = () => JSON.parse(localStorage.getItem("c2desk-drafts") ?? "{}");
const session = (id: string) => `${state().prefs.active}::${id}`;
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL2EAAAAASUVORK5CYII=";

async function restart(ui: ReactNode) {
  hide();
  resetUploads();
  useDrafts.setState({ buckets: savedDrafts?.() ?? {} });
  await show(ui);
}

function drop(file: File) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  box.element().dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
}

beforeEach(async () => {
  await push("c2ly-usage", { me: "member", cloud: true });
  await list(conv("a"), conv("b"));
});

afterEach(() => {
  resetUploads();
  state().closeSplit();
  useDrafts.setState({ buckets: {} });
  flushDrafts?.();
  vi.useRealTimers();
  delete fake.on.control;
  delete fake.on.conv_list;
  delete fake.on.conv_remove;
});

it("恢复对话草稿，发送后重开不再出现", async () => {
  state().open("a");
  await show(<Composer />);
  await userEvent.fill(box, "准备发给甲");
  await expect.poll(() => disk()[session("a")]?.text).toBe("准备发给甲");
  await restart(<Composer />);
  await expect.element(box).toHaveValue("准备发给甲");

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").map((m) => m.text)).toEqual(["准备发给甲"]);
  await expect.poll(() => disk()[session("a")]).toBeUndefined();
  await restart(<Composer />);
  await expect.element(box).toHaveValue("");
});

it("防抖尚未到期时，pagehide 会立即保存草稿", async () => {
  state().open("a");
  await show(<Composer />);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await userEvent.fill(box, "关闭前打的字");
  expect(disk()[session("a")]).toBeUndefined();
  window.dispatchEvent(new Event("pagehide"));
  expect(disk()[session("a")]?.text).toBe("关闭前打的字");
  vi.useRealTimers();
  await restart(<Composer />);
  await expect.element(box).toHaveValue("关闭前打的字");
});

it("首页恢复文字和引用，不恢复图片，关闭提示后重开也不再提示", async () => {
  state().newChat();
  await show(<Composer home />);
  await userEvent.fill(box, "首页没发的字");
  quoteToComposer({ text: "要记住的引用" });
  drop(new File([Uint8Array.from(atob(pixel), (c) => c.charCodeAt(0))], "pixel.png", { type: "image/png" }));
  await expect.element(quote).toBeVisible();
  await expect.element(thumbnail).toBeVisible();
  await expect.poll(() => disk()[session("__new__")]?.lost).toBe(1);

  await restart(<Composer home />);
  await expect.element(box).toHaveValue("首页没发的字");
  await expect.element(quote).toBeVisible();
  await expect.element(thumbnail).not.toBeInTheDocument();
  await expect.element(lostTip).toBeVisible();
  await userEvent.click(acknowledge);
  await expect.element(lostTip).not.toBeInTheDocument();
  await expect.poll(() => disk()[session("__new__")]?.lost).toBe(0);
  await restart(<Composer home />);
  await expect.element(lostTip).not.toBeInTheDocument();
});

it("云端对话只有待上传文件时，重开也会提示", async () => {
  state().open("a");
  await show(<Composer />);
  drop(new File(["contents"], "pending.txt", { type: "text/plain" }));
  await expect.element(page.getByText("pending.txt")).toBeVisible();
  await expect.poll(() => got("file_put").map((m) => m.name)).toEqual(["pending.txt"]);
  await expect.poll(() => disk()[session("a")]?.lost).toBe(1);

  await restart(<Composer />);
  await expect.element(box).toHaveValue("");
  await expect.element(page.getByText("pending.txt")).not.toBeInTheDocument();
  await expect.element(lostTip).toBeVisible();
});

it("本机和云端只清除删除成功的对话草稿", async () => {
  let local = [{ id: "local-ok" }, { id: "local-fail" }];
  fake.on.conv_list = () => local;
  await state().reloadLocal();
  const removed: string[] = [];
  fake.on.conv_remove = ({ id }) => {
    removed.push(id);
    if (id === "local-fail") throw new Error("本机删除失败");
    local = local.filter((c) => c.id !== id);
  };
  fake.on.control = ({ msg }) => {
    if (msg.t !== "chat_delete") return;
    removed.push(msg.session);
    if (msg.session === "b") throw new Error("云端删除失败");
  };
  const ids = ["local-fail", "b", "local-ok", "a"];
  for (const id of ids) useDrafts.getState().setText(session(id), id);
  useDrafts.getState().setText(session("untouched"), "untouched");
  await expect.poll(() => Object.keys(disk())).toHaveLength(5);
  for (const id of ids) state().remove(id);
  expect(removed.sort()).toEqual([...ids].sort());
  await expect.poll(() => Object.keys(disk()).sort()).toEqual(["b", "local-fail", "untouched"].map(session));

  state().open("b");
  await restart(<Composer />);
  await expect.element(box).toHaveValue("b");
  state().open("local-fail");
  await expect.element(box).toHaveValue("local-fail");
});

it("分屏恢复右侧对话草稿，并显示可关闭的附件提示", async () => {
  state().openSplit("b");
  await show(<SplitPane />);
  const right = page.getByPlaceholder(/发消息给/);
  await userEvent.fill(right, "写在右边");
  useDrafts.getState().setImgs(session("b"), [asDraftImg({ media_type: "image/png", data: pixel })]);
  await expect.poll(() => disk()[session("b")]).toMatchObject({ text: "写在右边", lost: 1 });

  await restart(<SplitPane />);
  await expect.element(right).toHaveValue("写在右边");
  await expect.element(lostTip).toBeVisible();
  await userEvent.click(acknowledge);
  await expect.element(lostTip).not.toBeInTheDocument();
});

it("大引用超出真实存储配额时，两份草稿的文字仍可恢复", async () => {
  state().open("a");
  await show(<Composer />);
  await userEvent.fill(box, "草稿甲");
  const large = "x".repeat(16 * 1024 * 1024);
  expect(() => localStorage.setItem("quota-probe", large)).toThrow(/quota|storage/i);
  quoteToComposer({ text: large });
  await expect.element(quote).toBeVisible();
  state().open("b");
  await userEvent.fill(box, "草稿乙");
  await expect.poll(() => disk()[session("b")]?.text).toBe("草稿乙");

  await restart(<Composer />);
  await expect.element(box).toHaveValue("草稿乙");
  state().open("a");
  await expect.element(box).toHaveValue("草稿甲");
  await expect.element(quote).not.toBeInTheDocument();
  await expect.element(lostTip).toBeVisible();
});
