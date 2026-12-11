import { chat, conv, fake, got, list, show } from "./mount";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SchedulesTab } from "../../src/components/CoreAuto";
import { writeParentPrefs } from "../../src/bridge";
import { useC2 } from "../../src/store";
import type { Schedule } from "../../src/core/schedule";
import { useConn } from "../../src/core/conn";

test("run now persists and runs the current prompt draft", async () => {
  const task = { id:"schedule-test", n:"Test", v:"old prompt", folder:"/project", at:"09:00", days:"daily" as const, on:true, last:"" };
  const saved: Schedule[] = [task];
  await writeParentPrefs({ schedules: saved });
  useConn.setState({ running: true });
  useC2.getState().openSettings("schedules");
  await show(<SchedulesTab/>);
  const prompt = page.getByRole("textbox",{name:"要发送的提示"});
  await userEvent.fill(prompt,"new prompt");
  await userEvent.click(page.getByRole("button",{name:"立即运行"}));
  await expect.poll(() => (fake.prefs.schedules as Schedule[])[0]?.v).toBe("new prompt");
  await expect.poll(() => fake.sent.some((message) => message.t === "chat_send" && message.text === "new prompt")).toBe(true);
  // 新对话建好，发件箱里不留这一条（不然下一条测试建的对话会被认成这条开的）
  await chat({ t: "event", session: "run-0", kind: "created", text: "" });
});

const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const card = () => page.getByRole("group", { name: /定时任务 日报/ });
async function setup() {
  await writeParentPrefs({ schedules: [{ id: "s-run", n: "日报", v: "写一份日报", folder: "", at: "09:00", days: "daily", on: true, last: "" }] });
  useConn.setState({ running: true });
  await show(<SchedulesTab />);
}
async function runNow() {
  const before = got("chat_send").length;
  await userEvent.click(card().getByRole("button", { name: "立即运行" }));
  await expect.poll(() => got("chat_send").length).toBe(before + 1);
}

test("定时任务跑完：卡片上写着结果，能点开那次的对话", async () => {
  await setup();
  await runNow();
  await expect.poll(() => card().element().textContent).toContain("发出了");
  await event("run-1", "created");
  await list(conv("run-1", "日报"));
  await event("run-1", "status", "running");
  await event("run-1", "status", "idle");
  await expect.poll(() => card().element().textContent).toContain("跑完了");
  expect((fake.prefs.schedules as Schedule[])[0].run).toMatchObject({ session: "run-1", state: "done" });
  useC2.getState().open("other");
  await userEvent.click(card().getByRole("button", { name: "打开对话" }));
  await expect.poll(() => useC2.getState().current).toBe("run-1");
});

test("定时任务出错：写出出错的那句；自己停下的写被停下", async () => {
  await setup();
  await runNow();
  await event("run-2", "created");
  await event("run-2", "status", "running");
  await event("run-2", "error", "额度用完了");
  await expect.poll(() => card().element().textContent).toContain("出错：额度用完了");
  await runNow();
  await event("run-3", "created");
  await event("run-3", "status", "running");
  await event("run-3", "error", "stopped by the user");
  await expect.poll(() => card().element().textContent).toContain("被停下");
});

test("上一次修改还没写完又改一处，两处都存下来", async () => {
  await setup();
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  fake.on.core_prefs = async ({ patch }) => {
    if (patch) { await gate; fake.prefs = { ...fake.prefs, ...patch }; }
    return fake.prefs;
  };
  onTestFinished(() => { delete fake.on.core_prefs; });
  await userEvent.click(card().getByRole("switch", { name: "启用 日报" }));
  await userEvent.click(card().getByRole("radio", { name: "工作日" }));
  release();
  await expect.poll(() => (fake.prefs.schedules as Schedule[])[0]).toMatchObject({ on: false, days: "weekdays" });
});

test("卡片上写下次运行的时间；停用的不写", async () => {
  await writeParentPrefs({ schedules: [
    { id: "s-on", n: "开着的", v: "做事", folder: "", at: "09:00", days: "daily", on: true, last: "" },
    { id: "s-off", n: "关着的", v: "做事", folder: "", at: "09:00", days: "daily", on: false, last: "" },
  ] });
  await show(<SchedulesTab />);
  await expect.poll(() => page.getByRole("group", { name: /开着的/ }).element().textContent).toMatch(/下次：(今天|明天) 09:00/);
  expect(page.getByRole("group", { name: /关着的/ }).element().textContent).not.toMatch(/下次/);
});

test("新建定时任务先填再保存：没保存前设置里没有，取消什么都不留，保存后开着", async () => {
  await writeParentPrefs({ schedules: [] });
  await show(<SchedulesTab />);
  await userEvent.click(page.getByRole("button", { name: "新建定时任务" }));
  await expect.element(page.getByRole("textbox", { name: "要发送的提示" })).toBeVisible();
  expect(fake.prefs.schedules).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  await expect.element(page.getByRole("textbox", { name: "要发送的提示" })).not.toBeInTheDocument();
  expect(fake.prefs.schedules).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "新建定时任务" }));
  const save = page.getByRole("button", { name: "保存", exact: true });
  await expect.element(save).toBeDisabled();
  await userEvent.fill(page.getByRole("textbox", { name: "名称" }), "周报");
  await userEvent.fill(page.getByRole("textbox", { name: "要发送的提示" }), "写周报");
  await userEvent.click(save);
  await expect.poll(() => fake.prefs.schedules as Schedule[]).toEqual([expect.objectContaining({ n: "周报", v: "写周报", on: true })]);
  await expect.element(page.getByRole("switch", { name: "启用 周报" })).toBeVisible();
});
