// 回答里的 markdown 链接指向本机文件：做成 local-link（点了在右侧打开或用默认程序打开），网址照旧是网页链接。
import { expect, test } from "vitest";
import { md } from "../../src/markdown";

const link = (source: string) => {
  const root = document.createElement("div");
  root.innerHTML = md(source);
  return root.querySelector("a")!;
};

test.each([
  ["[sorted.txt](src/sorted.txt)", "src/sorted.txt", undefined],
  ["[说明](./README.md)", "README.md", undefined],
  ["[第 3 行](src/a.ts:3)", "src/a.ts", "3"],
  ["[有空格的](docs/%E8%AF%B4%E6%98%8E.md)", "docs/说明.md", undefined],
  ["[绝对路径](/Users/me/app/sorted.txt)", "/Users/me/app/sorted.txt", undefined],
  ["[file 网址](file:///Users/me/app/sorted.txt)", "/Users/me/app/sorted.txt", undefined],
])("项目里的文件链接做成本机链接：%s", (source, path, line) => {
  const a = link(source);
  expect(a.classList.contains("local-link")).toBe(true);
  expect(a.dataset.path).toBe(path);
  expect(a.dataset.line).toBe(line);
  expect(a.hasAttribute("href")).toBe(false);
});

test.each([
  ["[官网](https://example.com/a.html)", "https://example.com/a.html"],
  ["[上面](#install)", "#install"],
  ["[写信](mailto:me@example.com)", "mailto:me@example.com"],
  ["[指南](docs/guide)", "docs/guide"],
])("网址、锚点、没有扩展名的不算文件：%s", (source, href) => {
  const a = link(source);
  expect(a.classList.contains("local-link")).toBe(false);
  expect(a.getAttribute("href")).toBe(href);
});
