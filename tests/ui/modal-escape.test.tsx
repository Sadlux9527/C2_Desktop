import { show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { SettingsModal } from "../../src/components/Settings";
import { ask } from "../../src/components/ui";

test("Escape in a stacked dialog closes only the top dialog", async () => {
  useC2.getState().openSettings("general");
  await show(<SettingsModal/>);
  void ask({ title: "上层确认", ok: "继续" });
  await expect.element(page.getByRole("dialog",{name:"上层确认"})).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog",{name:"上层确认"})).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog",{name:"设置中心"})).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog",{name:"设置中心"})).not.toBeInTheDocument();
});
