import { chat, conv, history, list, push, show } from "./mount";
import { expect, test, vi } from "vitest";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { seal, text, user } from "../unit/events";

// 内置核心的升级跟着 Urd 统一发版，核心推来的新版通知不该打扰用户
test("a new built-in core version does not show any notice to the user", async () => {
  await list(conv("quiet", "安静"));
  useC2.getState().open("quiet");
  const host = await show(<Chat />);
  await history("quiet", seal([user("先问一句"), text("回答")]));
  await vi.waitFor(() => expect(host.querySelectorAll(".m.ai")).toHaveLength(1));

  await push("c2ly-update", { version: "9.9.9", current: "0.1.51", notes: "", platform: "darwin-aarch64" });
  // 之后再来一条，等它画出来，说明前面那条也处理完了
  await chat({ t: "event", session: "quiet", kind: "user", text: "再问一句" });
  await vi.waitFor(() => expect(host.textContent).toContain("再问一句"));

  expect(host.textContent).not.toContain("9.9.9");
  expect(useC2.getState().error || "").not.toContain("9.9.9");
  expect(useC2.getState().update).toBeNull();
});
