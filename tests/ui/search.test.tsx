import { chat, conv, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SearchPalette } from "../../src/components/SearchPalette";
import { useC2 } from "../../src/store";

const tab = () => page.getByRole("radiogroup", { name: "搜索分类" }).getByRole("radio", { checked: true });

beforeEach(async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    conv("a", "整理发票", { folder: "/work/账本", updated_at: now - 120 }),
    conv("b", "周报草稿", { folder: "/work/周报", updated_at: now - 7200 }),
  );
  useC2.getState().openSearch("all");
  await show(<SearchPalette />);
});

test("一条结果一行：标题、项目名、时间；只有全文命中才多一行摘录", async () => {
  await expect.element(page.getByPlaceholder("搜索", { exact: true })).toBeVisible();
  const row = page.getByRole("option", { name: /整理发票/ });
  await expect.element(row).toHaveTextContent("整理发票账本2 分钟前");
  expect(document.querySelectorAll(".spal-row-sub")).toHaveLength(0);

  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "报销");
  await expect.poll(() => useC2.getState().filter).toBe("报销");
  await chat({ t: "chat_search_hits", q: "报销", hits: [{ session: "b", snippet: "…下周把报销单交了…" }] });
  const hit = page.getByRole("option", { name: /周报草稿/ });
  await expect.element(hit).toHaveTextContent("周报草稿周报…下周把报销单交了…2 小时前");
  // 摘录在标题下面另起一行
  const box = (sel: string) => hit.element().querySelector(sel)!.getBoundingClientRect();
  expect(box(".spal-row-sub").top).toBeGreaterThanOrEqual(box(".spal-row-title").bottom);
  await expect.element(page.getByRole("option", { name: /整理发票/ })).not.toBeInTheDocument();
});

test("Tab 换到下一个分类，Shift+Tab 换回来，焦点留在输入框；底下写着怎么换", async () => {
  const input = page.getByPlaceholder("搜索", { exact: true });
  await expect.element(input).toHaveFocus();
  await expect.element(tab()).toHaveTextContent("全部");
  await userEvent.keyboard("{Tab}");
  await expect.element(tab()).toHaveTextContent("对话");
  await userEvent.keyboard("{Tab}");
  await expect.element(tab()).toHaveTextContent("文件夹");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(tab()).toHaveTextContent("对话");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Shift>}{Tab}{/Shift}");
  await expect.element(tab()).toHaveTextContent("快捷操作");
  await expect.element(input).toHaveFocus();
  await expect.element(page.getByText("Tab 换分类")).toBeVisible();
});

test("搜文件夹不用打全，名字里有的排在前面", async () => {
  useC2.setState((s) => ({ prefs: { ...s.prefs, folders: ["/w/design-export-site", "/w/my-desk"] } }));
  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "des");
  const titles = () => [...document.querySelectorAll(".spal-row-title")].map((x) => x.textContent).filter((t) => /de/.test(t!));
  await expect.poll(titles).toEqual(["design-export-site", "my-desk"]);
  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "mdk");
  await expect.poll(titles).toEqual(["my-desk"]);
});
