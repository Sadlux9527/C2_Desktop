import { chat, conv, got, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { seal, stats, text, user } from "../unit/events";

const frame = () => new Promise((ok) => requestAnimationFrame(ok));
const live = (kind: string, t = "") => chat({ t: "event", session: "a", kind, text: t });
const long = (n: number) => Array.from({ length: n }, (_, i) => `第 ${i + 1} 段，这里写几句话，让它占上一两行。`).join("\n\n");

// 输入框随内容长高时要量高度。量的时候若先缩回一行，对话区会跟着变高一下，停在最底下时浏览器就把滚动位置收回去，
// 恢复以后对话往下掉一截；「定在提问那一行」答完以后底部留着空白，每打一个字都会再掉一截
test("在输入框里打字、换行、删字，对话区停着不动", async () => {
  useUiPrefs.getState().setChatAnchor(true);
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  const host = await show(
    <div className="primary-pane" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <div className="dock"><Composer /></div>
    </div>,
  );
  await history("a", seal([user("问一"), text(long(30)), stats()]));
  await vi.waitFor(() => expect(host.querySelectorAll(".m.ai")).toHaveLength(1));
  void useC2.getState().send("再问一句", []);
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  await live("status", "running"); await live("user", "再问一句"); await live("delta", "很短的回答。");
  await live("text", "很短的回答。"); await live("mark", "m-2");
  await live("stats", JSON.stringify({ ms: 1000, output: 9, context: 9000 })); await live("status", "idle");
  const answer = () => [...host.querySelectorAll(".m.ai")].at(-1)!;
  await vi.waitFor(() => expect(answer().textContent).toContain("很短的回答"));
  // 等收尾的动效停下
  let last = NaN;
  await expect.poll(async () => { const y = answer().getBoundingClientRect().top, still = y === last; last = y; for (let i = 0; i < 6; i++) await frame(); return still; }, { interval: 100, timeout: 5000 }).toBe(true);

  const box = page.getByRole("combobox");
  await userEvent.click(box);
  const oneLine = box.element().getBoundingClientRect().height;
  const at = answer().getBoundingClientRect().top, seen: number[] = [];
  for (const k of ["第一行", "{Shift>}{Enter}{/Shift}", "第二行", "{Shift>}{Enter}{/Shift}", "第三行", "再", "多", "写", "{Backspace}", "{Backspace}"]) {
    await userEvent.keyboard(k);
    await frame(); await frame();
    seen.push(Math.round(answer().getBoundingClientRect().top - at));
  }
  await expect.element(box).toHaveValue("第一行\n第二行\n第三行再");
  // 输入框照样随内容长高
  expect(box.element().getBoundingClientRect().height).toBeGreaterThan(oneLine * 2);
  expect(seen, `每次按键后回答的位移：${seen.join(" ")}`).toEqual(seen.map(() => 0));
});
