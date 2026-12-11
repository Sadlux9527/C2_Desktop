import { chat, conv, fake, got, list, push } from "./mount";
import { expect, test, vi } from "vitest";
import { moveTick, startAuto } from "../../src/core/auto";
import { useC2 } from "../../src/store";

test("自动移到这台电脑失败一次，重新上线后再试", async () => {
  fake.on.conv_list = () => [];
  startAuto();
  fake.prefs.me = { c1: "m1" };
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await push("c2ly-usage", { me: "m1", cloud: true, move_min: 1 });
  await list(conv("old"));
  const moves = () => got("conv_move").length;

  void moveTick();
  await expect.poll(moves).toBe(1);
  await chat({ t: "event", session: "old", kind: "conv_error", text: JSON.stringify({ session: "old", error: "this conversation is in use again; it stays on the server" }) });
  await vi.waitFor(() => expect(useC2.getState().convMove).toBeNull());
  await moveTick();
  expect(moves()).toBe(1);

  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  void moveTick();
  await expect.poll(moves).toBe(2);
});
