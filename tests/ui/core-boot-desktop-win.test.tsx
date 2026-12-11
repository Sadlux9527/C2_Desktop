import { expect, test } from "vitest";
import { bootWithDesktopOn } from "./core-boot-desktop";

test("Windows 上存着的开关是开的，启动时也推关", async () => {
  expect(await bootWithDesktopOn("Win32")).toEqual({ on: false });
});
