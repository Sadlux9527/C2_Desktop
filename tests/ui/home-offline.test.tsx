import { fake, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { HomeView } from "../../src/components/Home";
import { useConn } from "../../src/core/conn";
import { writeCorePrefs } from "../../src/core/transport";
import { useC2 } from "../../src/store";

const defaultConns = [...fake.prefs.connections];

afterEach(async () => {
  await writeCorePrefs({ active: "c1", connections: defaultConns, connected: true });
  useConn.setState({ busy: "", why: "", running: true, official: false, privacy: false, key: null });
  useC2.setState((s) => ({
    usage: null,
    status: "online",
    prefs: { ...s.prefs, active: "c1", accounts: defaultConns.map((c: any) => ({ id: c.id, name: c.name })) },
  }));
  await push("c2ly-status", "online");
});

test("首页没有账号时：不闪骨架，显示提示和输入激活码入口，输入框写明先连上", async () => {
  await writeCorePrefs({ active: "", connections: [], connected: false });
  useConn.setState({ running: false, why: "", busy: "", official: false, key: null });
  useC2.setState((s) => ({
    usage: null,
    status: "",
    prefs: { ...s.prefs, active: "", accounts: [] },
  }));

  await show(<HomeView />);
  const prompt = page.getByRole("region", { name: "账号连接提示" });
  await expect.element(prompt).toBeVisible();
  await expect.element(prompt.getByText("还没有账号。")).toBeVisible();
  await expect.element(prompt.getByRole("button", { name: "输入激活码" })).toBeVisible();
  await expect.element(prompt.getByRole("button", { name: "从官方 C2 Cloud 导入" })).toBeVisible();
  expect(document.querySelector("[data-computing]")).toBeNull();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "还没有账号，先连接账号再开始对话");

  await userEvent.click(prompt.getByRole("button", { name: "输入激活码" }));
  expect(useConn.getState().key?.kind).toBe("first");
});

test("首页连接已停时：显示原因和连接按钮，输入框写明已断开；正在重连时保持原样", async () => {
  useConn.setState({ running: false, why: "连接任务异常退出", busy: "", official: false });
  useC2.setState({ usage: null, status: "stopped|连接任务异常退出" });

  await show(<HomeView />);
  const prompt = page.getByRole("region", { name: "账号连接提示" });
  await expect.element(prompt).toBeVisible();
  await expect.element(prompt.getByText("连接任务异常退出")).toBeVisible();
  await expect.element(prompt.getByRole("button", { name: "连接", exact: true })).toBeVisible();
  await expect.element(prompt.getByRole("button", { name: "连接设置", exact: true })).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "连接已断开，先重新连接再发消息");

  // 正在重连（running: true，status 离线）：保持原样（概览卡和正常占位字）
  useConn.setState({ running: true, why: "网络波动，正在重连" });
  useC2.setState({ status: "offline|reconnecting" });
  await expect.element(prompt).not.toBeInTheDocument();
  await expect.element(page.getByRole("region", { name: "用量与活跃概览" })).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "描述任务或提出问题");
});
