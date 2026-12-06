import { expect, test } from "vitest";
import { md } from "../../src/markdown";

const render = (source: string) => {
  const root = document.createElement("div");
  root.innerHTML = md(source);
  return root;
};

test.each(["计算 $$x^2$$", "X$$x^2$$", String.raw`计算 \[x^2\]`])("段落内的公式留在段落中：%s", (source) => {
  const root = render(source);
  expect(root.querySelector(".md-math-blk")).toBeNull();
  expect(root.querySelector("p .md-math-in annotation")?.textContent).toBe("x^2");
});

test.each(["echo $$", String.raw`print \[`])("行内代码中的公式标记保持原样：%s", (code) => {
  const root = render(`命令是 \`${code}\`。`);
  expect(root.querySelector("p code")?.textContent).toBe(code);
  expect(root.querySelector(".md-math-in, .md-math-blk")).toBeNull();
});

test.each(["$$x^2$$", "$$\nx^2\n$$", String.raw`\[x^2\]`])("独占一行的公式仍为块级公式：%s", (formula) => {
  const root = render(`上文\n${formula}\n下文`);
  expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x^2");
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["上文", "下文"]);
});
