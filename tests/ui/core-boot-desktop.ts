import { fake } from "../unit/fake-tauri";
import { expect } from "vitest";
import { PRIVACY_VERSION } from "../../src/core/privacy-text";

// 开关存在核心设置里，进程级的开关在核心那边默认是关的：每次启动都要推一次。
// initCore 一个文件只能跑一次，macOS 和 Windows 各用一个测试文件。
export async function bootWithDesktopOn(platform: string) {
  const was = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
  const pushed: unknown[] = [];
  fake.on.core_prefs = ({ patch }) => {
    if (patch) fake.prefs = { ...fake.prefs, ...patch };
    return { ...fake.prefs, privacy: PRIVACY_VERSION, desktop: true };
  };
  fake.on.is_running = () => false;
  fake.on.start = () => {};
  fake.on.set_desktop = (args) => { pushed.push(args); };
  try {
    const { initCore } = await import("../../src/core/conn");
    void initCore(() => {});
    await import("../../src/store"); // 和 App 一样：store 加载时才启动核心传输，initCore 先等着它就绪
    await expect.poll(() => pushed.length).toBe(1);
    return pushed[0];
  } finally {
    for (const k of ["core_prefs", "is_running", "start", "set_desktop"]) delete fake.on[k];
    if (was) Object.defineProperty(navigator, "platform", was); else delete (navigator as { platform?: string }).platform;
  }
}

