import { expect, test } from "vitest";
import { bootWithDesktopOn } from "./core-boot-desktop";

test("macOS 启动时把存着的鼠标键盘开关推给核心", async () => {
  expect(await bootWithDesktopOn("MacIntel")).toEqual({ on: true });
});
