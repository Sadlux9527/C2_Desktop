import { show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Steps } from "../../src/components/Steps";
import { useUiPrefs } from "../../src/ui-prefs";
import { call, open, result, seal, stats, user } from "../unit/events";

test("很长的工具结果先显示开头，点「显示全部」看到最后一行", async () => {
  useUiPrefs.getState().setViewMode("trace");
  const out = Array.from({ length: 3000 }, (_, i) => `第 ${i + 1} 行输出`).join("\n");
  const t = open(seal([user("跑一下"), call("exec", { command: "ls" }), result(out), stats()]));
  const item = t.items.find((x) => x.k === "steps")!;
  await show(<Steps item={item as never} />);
  await expect.element(page.getByText(/第 1 行输出/)).toBeVisible();
  expect(document.body.textContent).not.toContain("第 3000 行输出");
  await userEvent.click(page.getByRole("button", { name: /显示全部/ }));
  expect(document.body.textContent).toContain("第 3000 行输出");
  useUiPrefs.getState().setViewMode("chat");
});
