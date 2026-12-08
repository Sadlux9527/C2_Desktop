import { chat, conv, fake, got, list, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { Chat } from "../../src/components/Chat";

afterEach(() => {
  vi.restoreAllMocks();
  delete fake.on.notify;
  useUiPrefs.getState().setFolderAlias("/work/urd-app", null);
  useUiPrefs.getState().setFolderAlias("/work/tool/", null);
});

test("question answers only mark options in their own question and preserve commas", async () => {
  await list(conv("cards")); useC2.getState().open("cards"); await show(<Chat/>);
  const q = (question: string, labels: string[]) => ({question, options:labels.map(label => ({label}))});
  await chat({t:"event",session:"cards",kind:"question",text:JSON.stringify({id:"q",questions:[q("A",["Yes","No"]),q("B",["Yes","No"]),q("C",["Hello, world","Hello"]) ]})});
  await chat({t:"event",session:"cards",kind:"answer",text:JSON.stringify({id:"q",answers:{A:"Yes",B:"No",C:"Hello, world"}})});
  await expect.poll(() => [...document.querySelectorAll(".qcard [aria-checked]")].map(x=>x.getAttribute("aria-checked"))).toEqual(["true","false","false","true","true","false"]);
});

test("single-question custom answer has a submit button", async () => {
  await list(conv("custom")); useC2.getState().open("custom"); await show(<Chat/>);
  await chat({t:"event",session:"custom",kind:"question",text:JSON.stringify({id:"q",questions:[{question:"D",options:[{label:"Known"}]}]})});
  await userEvent.fill(page.getByPlaceholder("其他回答（可选）"),"custom");
  await userEvent.click(page.getByRole("button",{name:"提交",exact:true}));
  await expect.poll(() => got("chat_answer").at(-1)?.answer).toEqual({answers:{D:"custom"}});
});

test("窗口在后台时来了提问，系统通知标题写明项目名和对话标题", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: { title: string; body: string }[] = [];
  fake.on.notify = ({ title, body }) => { notices.push({ title, body }); };
  await list(
    conv("q1", "/Users/me/work/方案.md 核对需求", { folder: "/work/urd-app", on_computer: true }),
    conv("q2", "临时对话"),
    conv("q3", "云端跑的", { folder: "/home/claude/repo" }),
    conv("q4", "", { folder: "/work/tool", on_computer: true }),
    conv("q5", "共享的", { project_id: "p1", project: "团队项目", folder: "/srv/p1" }),
  );
  await chat({ t: "event", session: "q1", kind: "question", text: JSON.stringify({ id: "ask1", questions: [{ question: "确认？", options: [{ label: "好" }] }] }) });
  await expect.poll(() => notices).toEqual([{ title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" }]);

  useUiPrefs.getState().setFolderAlias("/work/urd-app", "桌面端");
  await chat({ t: "event", session: "q1", kind: "plan", text: JSON.stringify({ id: "p1", plan: "步骤 1" }) });
  await expect.poll(() => notices).toEqual([
    { title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" },
    { title: "桌面端 · 方案.md 核对需求", body: "Claude 提交了执行计划，等你审批" },
  ]);

  await chat({ t: "event", session: "q2", kind: "approve", text: JSON.stringify({ id: "a1", tool: "Bash", summary: "ls" }) });
  await expect.poll(() => notices).toEqual([
    { title: "urd-app · 方案.md 核对需求", body: "Claude 向你提出了一个问题" },
    { title: "桌面端 · 方案.md 核对需求", body: "Claude 提交了执行计划，等你审批" },
    { title: "临时对话", body: "Claude 想执行一个操作，等你允许" },
  ]);

  // 云端对话的目录在容器里，不当项目名；别名存的路径写法不一样（多个结尾斜杠，Windows 上是两种斜杠）也认；没标题的写（无标题）；共享项目用项目名
  useUiPrefs.getState().setFolderAlias("/work/tool/", "工具箱");
  const ask = (session: string, id: string) => chat({ t: "event", session, kind: "question", text: JSON.stringify({ id, questions: [{ question: "确认？", options: [{ label: "好" }] }] }) });
  for (const [session, title] of [["q3", "云端跑的"], ["q4", "工具箱 · （无标题）"], ["q5", "团队项目 · 共享的"], ["nobody", "等你回答"]]) {
    await ask(session, `ask-${session}`);
    await expect.poll(() => notices.at(-1)).toEqual({ title, body: "Claude 向你提出了一个问题" });
  }
});
