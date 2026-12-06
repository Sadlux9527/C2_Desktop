import { fake } from "./mount";
import { emit } from "@tauri-apps/api/event";
import { expect, test } from "vitest";
import { push } from "../unit/fake-tauri";
import { popOut } from "../../src/popout";
import { encode } from "../../src/popout-link";
import { switchTo } from "../../src/core/conn";
import { useC2 } from "../../src/store";

test("switching the built-in account closes cloud popouts and stops forwarding replies to them", async () => {
  const calls: { op: string; args: any }[] = [];
  fake.on.native = ({ op, args }) => {
    calls.push({ op, args });
    if (op === "hello") return { dataDir: "/data", win: 0, ops: ["win.open", "win.post"] };
    if (op === "win.open") return { id: 17 };
    return null;
  };
  await popOut("files");
  await emit("c2native", { type: "win.message", from: 17, msg: encode({ t: "ready" }) });
  await expect.poll(() => calls.some(({ op, args }) => op === "win.post" && args.to === 17)).toBe(true);
  await switchTo("c2");
  await expect.poll(() => useC2.getState().prefs.active).toBe("c2");
  expect(calls.some(({ op, args }) => op === "win.close" && args.id === 17)).toBe(true);
  calls.length = 0;
  await push("c2ly-chat", { t: "event", kind: "file_list", text: "{}" });
  expect(calls.some(({ op, args }) => op === "win.post" && args.to === 17)).toBe(false);
});
