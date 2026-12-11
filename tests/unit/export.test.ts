import { expect, test } from "vitest";
import { exportToHtml, exportToMarkdown } from "../../src/export";

const ev = (kind: string, data: unknown) => ({ kind, text: JSON.stringify(data) });
const events = [
  ev("question", { id: "1", questions: [{ question: "用哪个", options: [{ label: "甲方案" }, { label: "乙方案" }] }] }),
  ev("answer", { id: "1", answers: { 用哪个: "乙方案" } }),
  ev("plan", { id: "2", plan: "先拆再装" }),
  ev("answer", { id: "2", approve: false, feedback: "先量尺寸" }),
  ev("approve", { id: "3", title: "删掉 dist", command: "rm -rf dist" }),
  ev("answer", { id: "3", act: true, approve: true }),
];

test.each([["Markdown", exportToMarkdown], ["网页", exportToHtml]])("导出成%s：问了什么、怎么答的、批没批都在", (_, to) => {
  const out = to("对话", {}, events);
  const at = ["用哪个", "已回答：乙方案", "先拆再装", "已发回修改：先量尺寸", "删掉 dist", "已允许"].map((s) => out.indexOf(s));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});
