import { conv, got, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";

const box = page.getByRole("combobox");
const el = () => box.element() as HTMLTextAreaElement;
const sent = () => got("chat_send").map((m) => [m.session, m.text]);

beforeEach(async () => {
  await list(conv("a"), conv("b"));
  useC2.getState().open("a");
  await show(<Composer />);
});

test("Enter 发送并清空，Shift+Enter 换行", async () => {
  await userEvent.click(box);
  await userEvent.keyboard("第一行{Shift>}{Enter}{/Shift}第二行");
  await expect.element(box).toHaveValue("第一行\n第二行");
  expect(sent()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).toHaveValue("");
  expect(sent()).toEqual([["a", "第一行\n第二行"]]);
});

test("中文输入法选字时按 Enter 不会发出去", async () => {
  await userEvent.fill(box, "你好");
  // 两种引擎报法不同：Chromium 带 isComposing，Safari 在选字结束之后才来，只有 keyCode 229
  for (const how of [{ isComposing: true }, { keyCode: 229 }]) el().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...how }));
  await new Promise((ok) => setTimeout(ok, 50));
  expect(sent()).toEqual([]);
  await expect.element(box).toHaveValue("你好");
});

test("没写完的字按对话分开存，切回来还在", async () => {
  await userEvent.fill(box, "写给甲的");
  useC2.getState().open("b");
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "写给乙的");
  useC2.getState().open("a");
  await expect.element(box).toHaveValue("写给甲的");
  useC2.getState().open("b");
  await expect.element(box).toHaveValue("写给乙的");
});

test("输入框跟着内容长高，到上限后在里面滚，清空后缩回去", async () => {
  const empty = el().offsetHeight;
  await userEvent.fill(box, "一行\n二行\n三行\n四行");
  await expect.poll(() => el().offsetHeight).toBeGreaterThan(empty);
  expect(el().scrollHeight, "每一行都看得见").toBeLessThanOrEqual(el().clientHeight + 1);
  await userEvent.fill(box, Array.from({ length: 60 }, (_, i) => `第 ${i} 行`).join("\n"));
  await expect.poll(() => el().scrollHeight).toBeGreaterThan(el().clientHeight * 2);
  expect(el().offsetHeight).toBeLessThan(innerHeight / 2);
  await userEvent.fill(box, "");
  await expect.poll(() => el().offsetHeight).toBe(empty);
});

test("斜杠菜单：打字筛选，方向键和 Enter 选中，Esc 关掉，都不会发出去", async () => {
  const menu = page.getByRole("listbox", { name: "补全" });
  await userEvent.click(box);
  await userEvent.keyboard("/");
  await expect.element(menu).toBeVisible();
  const all = menu.getByRole("option").elements().length;
  await userEvent.keyboard("co");
  await expect.poll(() => menu.getByRole("option").elements().length).toBeLessThan(all);
  const names = menu.getByRole("option").elements().map((x) => x.textContent!);
  expect(names.length).toBeGreaterThan(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(menu).not.toBeInTheDocument();
  expect(names[1]).toContain(el().value.trim());
  await userEvent.fill(box, "");
  await userEvent.keyboard("/");
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  expect(sent()).toEqual([]);
});

test("命令不用打全：字母按顺序出现就找得到，从头匹配的排前面", async () => {
  const opts = () => [...document.querySelectorAll(".popup [role=option]")].map((x) => x.textContent!.split(/[^/\w-]/)[0]);
  await userEvent.fill(box, "/c");
  await expect.poll(() => opts().slice(0, 5)).toEqual(["/compact", "/clear", "/context", "/cost", "/code-review"]);
  await userEvent.fill(box, "/cpt");
  await expect.poll(opts).toEqual(["/compact"]);
  await userEvent.fill(box, "/review");
  await expect.poll(opts).toEqual(["/code-review"]);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).toHaveValue("/code-review ");
  await userEvent.fill(box, "/zzz");
  await expect.poll(opts).toEqual([]);
});
