import { chat, conv, got, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { seal, stats, text, user } from "../unit/events";

const frame = () => new Promise((ok) => requestAnimationFrame(ok));
const live = (kind: string, text = "") => chat({ t: "event", session: "a", kind, text });
const long = (n: number) => Array.from({ length: n }, (_, i) => `第 ${i + 1} 段，这里写几句话，让它占上一两行，看看收尾的时候画面动不动。`).join("\n\n");

/** 发一条消息，流式收完回答和一次工具，返回收尾前后每一帧里同一段文字的位移 */
async function finish(anchor: boolean, paragraphs: number) {
  useUiPrefs.getState().setChatAnchor(anchor);
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  const host = await show(<Chat />);
  await history("a", seal([user("先问一句"), text(long(12)), stats()]));
  await vi.waitFor(() => expect(host.querySelectorAll(".m.ai")).toHaveLength(1));
  void useC2.getState().send("再问一句", []);
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  await live("status", "running"); await live("user", "再问一句");
  await live("thinking", "想一想"); await live("tool_call", 'exec({"command":"ls"})'); await live("tool_result", "a\nb\nc");
  const answer = long(paragraphs), chars = [...answer];
  for (let i = 0; i < chars.length; i += 12) { await live("delta", chars.slice(i, i + 12).join("")); if (i % 48 === 0) await frame(); }
  const mark = () => [...[...host.querySelectorAll(".m.ai")].at(-1)!.querySelectorAll("p")].find((p) => p.textContent!.startsWith(`第 ${paragraphs - 1} 段`))!;
  // 等滑动停下来
  let last = NaN;
  await expect.poll(async () => { const y = mark().getBoundingClientRect().top, still = y === last; last = y; await frame(); await frame(); return still; }, { interval: 100 }).toBe(true);

  const before = mark().getBoundingClientRect().top, moves: number[] = [];
  let on = true;
  const watch = (async () => { while (on) { await frame(); moves.push(Math.round(mark().getBoundingClientRect().top - before)); } })();
  await live("text", answer); await frame(); await frame();
  await live("mark", "m-2"); await live("stats", JSON.stringify({ ms: 1000, output: 9, context: 9000 })); await live("status", "idle");
  await new Promise((ok) => setTimeout(ok, 800));
  on = false; await watch;
  expect(moves.length).toBeGreaterThan(10);
  return moves;
}

// 收尾会多出一行时间和用量，跟着底部走时可以往上让一点，但不能来回甩
test.each([
  ["跟着底部走，回答比窗口长", false, 24], ["定在提问那一行，回答很短", true, 3], ["定在提问那一行，回答比窗口长", true, 24],
])("回答收尾时画面不上下跳：%s", async (_, anchor, paragraphs) => {
  const moves = await finish(anchor, paragraphs), down = moves.map((y, i) => y - (moves[i - 1] ?? 0));
  expect(Math.max(...down), `每一帧的位移：${moves.join(" ")}`).toBeLessThanOrEqual(2);
  expect(Math.min(...moves), `每一帧的位移：${moves.join(" ")}`).toBeGreaterThan(anchor ? -3 : -80);
});
