import { chat, conv, fake, got, list, push, show } from "./mount";
import { disk, put, useDisk } from "./disk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Header } from "../../src/components/Header";
import { Sidebar } from "../../src/components/Sidebar";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

const rows = () => [...document.querySelectorAll(".conv .t")].map((x) => x.textContent);
const row = (title: string) => page.getByText(title, { exact: true });

beforeEach(async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    ...Array.from({ length: 8 }, (_, i) => conv(`w${i}`, `工作 ${i}`, { folder: "/work", updated_at: now - i * 60 })),
    conv("h", "家里的", { folder: "/home", updated_at: now - 5 }),
  );
  await show(<Sidebar width={268} onResize={() => {}} />);
});

afterEach(() => {
  useC2.getState().closeSplit();
  useC2.setState({ unreadSessions: {}, awaitingSessions: {} });
  useUiPrefs.getState().setSidebarDateView(false);
  useUiPrefs.getState().setSidebarGroup("workspace");
});

test("对话按文件夹分组，多出来的点「显示更多」才展开", async () => {
  await expect.element(row("家里的")).toBeVisible();
  expect(rows()).toContain("工作 0");
  expect(rows()).not.toContain("工作 7");
  await userEvent.click(page.getByRole("button", { name: /显示更多/ }));
  await expect.poll(rows).toContain("工作 7");
  expect(rows()).toHaveLength(9);
  // 组内新的在前
  expect(rows().filter((t) => t!.startsWith("工作"))).toEqual(Array.from({ length: 8 }, (_, i) => `工作 ${i}`));
  await userEvent.click(page.getByRole("button", { name: "收起", exact: true }));
  await expect.poll(rows).not.toContain("工作 7");
});

test("点一下打开那个对话，并标成当前", async () => {
  await userEvent.click(row("工作 2"));
  await expect.poll(() => document.querySelector(".conv.cur .t")?.textContent).toBe("工作 2");
  expect(useC2.getState().current).toBe("w2");
  expect(got("chat_history").map((m) => m.session)).toEqual(["w2"]);
});

test("重连只收到列表也显示等待确认，新到的实时问题不被列表盖掉", async () => {
  const waiting = page.getByLabelText("等待确认");
  await push("c2ly-status", "offline");
  await push("c2ly-status", "online");
  await list(conv("w0", "工作 0", { running: true, waiting: "approve" }));
  await expect.element(waiting).toBeVisible();
  await list(conv("w0", "工作 0", { running: true }));
  await expect.element(waiting).not.toBeInTheDocument();
  await chat({ t: "event", session: "w0", kind: "question", text: JSON.stringify({ id: "q", questions: [] }) });
  await list(conv("w0", "列表刚刷新", { running: true }));
  await expect.element(row("列表刚刷新")).toBeVisible();
  await expect.element(waiting).toBeVisible();
  await chat({ t: "event", session: "w0", kind: "text", text: "继续了" });
  await expect.element(waiting).not.toBeInTheDocument();
});

test("手动排序可见对话时保留筛选隐藏项的相对位置", async () => {
  const prefs = useUiPrefs.getState();
  await list(
    conv("a", "可见甲", { updated_at: 300 }),
    conv("hidden", "隐藏项", { updated_at: 200, archived: true }),
    conv("b", "可见乙", { updated_at: 100 }),
  );
  prefs.setSidebarSort("manual");
  prefs.setSidebarFilter("active");
  prefs.setConvOrder(["a", "hidden", "b"]);
  await expect.element(row("可见甲")).toBeVisible();
  await expect.element(row("可见乙")).toBeVisible();
  const a = document.querySelector<HTMLElement>('[data-drag-conv="a"]')!;
  const b = document.querySelector<HTMLElement>('[data-drag-conv="b"]')!;
  const rect = b.getBoundingClientRect();
  a.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
  window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: rect.left + 4, clientY: rect.bottom - 1 }));
  window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: rect.left + 4, clientY: rect.bottom - 1 }));
  await expect.poll(() => useUiPrefs.getState().convOrder).toEqual(["b", "hidden", "a"]);
});

test("窗口失焦取消拖拽且不保留重排状态", async () => {
  useUiPrefs.getState().setSidebarSort("manual");
  const a = document.querySelector<HTMLElement>('[data-drag-conv="w0"]')!;
  a.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
  window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 30, clientY: 30 }));
  expect(document.body.classList.contains("c2-reordering")).toBe(true);
  window.dispatchEvent(new Event("blur"));
  expect(document.body.classList.contains("c2-reordering")).toBe(false);
  expect(document.querySelector('[data-dragging="true"]')).toBeNull();
});

test("右键改名：名字发给服务器，服务器回来后列表跟着变；取消就什么都不发", async () => {
  const rename = async () => { await userEvent.click(row("家里的"), { button: "right" }); await userEvent.click(page.getByText("重命名…")); };
  await rename();
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "取消" }));
  expect(got("chat_rename")).toEqual([]);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await rename();
  await userEvent.fill(page.getByRole("dialog").getByRole("textbox"), "新名字");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_rename")).toEqual([{ t: "chat_rename", session: "h", title: "新名字" }]);
  await list(conv("h", "新名字", { folder: "/home" }));
  await expect.element(row("新名字")).toBeVisible();
});

test("重命名时选中文字的 Enter 不会提交，选完再按才保存", async () => {
  await userEvent.click(row("家里的"), { button: "right" });
  await userEvent.click(page.getByText("重命名…"));
  const dialog = page.getByRole("dialog", { name: "重命名对话" });
  const input = dialog.getByRole("textbox");
  await userEvent.fill(input, "新名字");
  // macOS 输入法选字时，WebKit 有时只保留 keyCode 229。阻止默认动作才能避免表单隐式提交。
  const enter = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  input.element().dispatchEvent(enter);
  const blockedSubmit = enter.defaultPrevented;
  const sentWhileComposing = got("chat_rename");
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_rename")).toEqual([{ t: "chat_rename", session: "h", title: "新名字" }]);
  expect(blockedSubmit).toBe(true);
  expect(sentWhileComposing).toEqual([]);
});

test("删除要先确认，确认后才告诉服务器", async () => {
  const remove = async () => { await userEvent.click(row("家里的"), { button: "right" }); await userEvent.click(page.getByText("删除…")); };
  await remove();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(got("chat_delete")).toEqual([]);
  await remove();
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: /删除/ }));
  await expect.poll(() => got("chat_delete")).toEqual([{ t: "chat_delete", session: "h" }]);
});

test("拿附件和路径开头的对话显示文件名，重命名框里还是原来的标题", async () => {
  const raw = '<c2-attachment name="修改说明.pptx" type="pptx" path="/Users/me/doc';
  await list(conv("x", raw), conv("y", "/Users/me/work/接续提示词.md 你来接着做"));
  await expect.poll(rows).toEqual(expect.arrayContaining(["修改说明.pptx", "接续提示词.md 你来接着做"]));
  await userEvent.click(row("修改说明.pptx"), { button: "right" });
  await userEvent.click(page.getByText("重命名…"));
  await expect.element(page.getByRole("dialog", { name: "重命名对话" }).getByRole("textbox")).toHaveValue(raw);
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "取消" }));
  await expect.element(page.getByRole("dialog", { name: "重命名对话" })).not.toBeInTheDocument();
});

test("额度直接摊在侧栏底部：进度条、百分比、重置时间都不用点开", async () => {
  const at = Math.floor(Date.now() / 1000);
  const usage = (h5: number) => push("c2ly-usage", { me: "me-a", quota: [{ name: "five_hour", utilization: h5, resets_at: at + 9000 }, { name: "seven_day", utilization: 7, resets_at: at + 400000 }] });
  await usage(11);
  await expect.element(page.getByRole("progressbar", { name: "5 小时" })).toHaveAttribute("value", "11");
  await expect.element(page.getByRole("progressbar", { name: "本周" })).toHaveAttribute("value", "7");
  await expect.element(page.getByText(/^2 小时 \d+ 分后重置$/)).toBeVisible();
  await expect.element(page.getByText("11%", { exact: true })).toBeVisible();
  await usage(91);
  await expect.element(page.getByRole("progressbar", { name: "5 小时" })).toHaveAttribute("value", "91");
  await expect.element(page.getByText("91%", { exact: true })).toBeVisible();
});

test("复制对话 ID：右键菜单和标题栏菜单里都有", async () => {
  const copied: string[] = [];
  const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (t) => { copied.push(t); });
  await userEvent.click(row("家里的"), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "复制对话 ID" }));
  await expect.poll(() => copied).toEqual(["h"]);
  useC2.getState().open("w3");
  await show(<Header sideHidden={false} onToggleSide={() => {}} />);
  await userEvent.click(page.getByRole("button", { name: "对话操作" }));
  await userEvent.click(page.getByRole("menuitem", { name: "复制对话 ID" }));
  await expect.poll(() => copied).toEqual(["h", "w3"]);
  write.mockRestore();
});

test("运行中置顶区按工作区排列时也各自显示项目名", async () => {
  const now = Math.floor(Date.now() / 1000);
  useUiPrefs.getState().setSidebarDateView(false);
  useUiPrefs.getState().setSidebarGroup("workspace");
  await list(
    conv("r1", "修登录", { folder: "/work/alpha", on_computer: true, running: true, updated_at: now }),
    conv("r2", "改样式", { folder: "/work/beta", on_computer: true, running: true, updated_at: now - 10 }),
  );
  await expect.element(page.getByRole("button", { name: /修登录/ })).toHaveTextContent("修登录alpha");
  await expect.element(page.getByRole("button", { name: /改样式/ })).toHaveTextContent("改样式beta");
});

const seedWorkspace = async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(...Array.from({ length: 8 }, (_, i) => conv(`w${i}`, `工作 ${i}`, { folder: "/work", on_computer: true, updated_at: now - i * 60 })));
};

test("工作区折叠时不藏未读的对话，保持原顺序且显示更多只算藏起来的条数", async () => {
  await seedWorkspace();
  useC2.getState().markUnread("w7");
  await expect.element(row("工作 7")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "显示更多（2）", exact: true })).toBeVisible();
  expect(rows().filter((t) => t!.startsWith("工作"))).toEqual(["工作 0", "工作 1", "工作 2", "工作 3", "工作 4", "工作 7"]);
});

test("工作区折叠时不藏等待确认的对话", async () => {
  await seedWorkspace();
  await chat({ t: "event", session: "w7", kind: "question", text: JSON.stringify({ id: "q1", questions: [{ question: "继续？", options: [{ label: "是" }] }] }) });
  await expect.element(row("工作 7")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "显示更多（2）", exact: true })).toBeVisible();
});

test("工作区折叠时不藏分屏里开着的对话", async () => {
  await seedWorkspace();
  useC2.getState().openSplit("w7");
  await expect.element(row("工作 7")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "显示更多（2）", exact: true })).toBeVisible();
});

test("工作区从列表移除：不删磁盘目录、通知核心去掉它、下面对话还在、选中切到剩余首个", async ({ onTestFinished }) => {
  const prevOn = { ...fake.on };
  const prevFolders = useC2.getState().prefs.folders;
  const prevFolder = useC2.getState().folder;
  onTestFinished(() => {
    for (const k of Object.keys(fake.on)) delete fake.on[k];
    Object.assign(fake.on, prevOn);
    useC2.setState((s) => ({ prefs: { ...s.prefs, folders: prevFolders }, folder: prevFolder }));
  });
  useDisk();
  put("/tmp/rm-a/keep.txt", "still here");
  const folderCalls: string[][] = [];
  fake.on.set_folders = ({ folders }) => { folderCalls.push([...folders]); return null; };
  useC2.setState((s) => ({
    prefs: { ...s.prefs, folders: ["/tmp/rm-a", "/tmp/rm-b"] },
    folder: "/tmp/rm-a",
  }));
  const now = Math.floor(Date.now() / 1000);
  await list(conv("rm-conv-1", "旧目录的对话", { folder: "/tmp/rm-a", on_computer: true, updated_at: now }));
  await expect.element(row("旧目录的对话")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "rm-a 的项目操作" }));
  await userEvent.click(page.getByRole("menuitem", { name: "从列表移除" }));

  // 不弹确认框，直接移除
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.poll(() => folderCalls).toEqual([["/tmp/rm-b"]]);
  expect(useC2.getState().prefs.folders).toEqual(["/tmp/rm-b"]);
  expect(useC2.getState().folder).toBe("/tmp/rm-b");
  expect(disk.has("/tmp/rm-a/keep.txt")).toBe(true);
  await expect.element(row("旧目录的对话")).toBeVisible();

  // 最后一个没有对话的工作区移除后，从侧栏消失且当前选中变空
  await userEvent.click(page.getByRole("button", { name: "rm-b 的项目操作" }));
  await userEvent.click(page.getByRole("menuitem", { name: "从列表移除" }));
  await expect.poll(() => folderCalls).toEqual([["/tmp/rm-b"], []]);
  expect(useC2.getState().folder).toBe("");
  await expect.element(page.getByRole("button", { name: "rm-b 的项目操作" })).not.toBeInTheDocument();
});
