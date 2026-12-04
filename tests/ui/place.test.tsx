import { fake, got, list, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";

const chip = page.getByRole("button", { name: /^(本机|云端)$/ });

test("云端只管这一次：发完再开新对话，又是本机，也不存盘", async () => {
  await list();
  await show(<Composer home />);
  await expect.element(chip).toHaveTextContent("本机");
  await userEvent.click(chip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /云端/ }));
  await expect.element(chip).toHaveTextContent("云端");
  await userEvent.fill(page.getByRole("combobox"), "夜里跑的活");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").map((m) => m.place)).toEqual(["cloud"]);
  useC2.getState().newChat();
  await expect.element(chip).toHaveTextContent("本机");
  await userEvent.fill(page.getByRole("combobox"), "下一件");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").map((m) => m.place)).toEqual(["cloud", "computer"]);
  expect(fake.prefs.place).toBeUndefined();
});
