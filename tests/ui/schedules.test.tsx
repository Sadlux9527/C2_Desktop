import { fake, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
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
});
