import { show } from "./mount";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { Sidebar } from "../../src/components/Sidebar";

function Host() {
  const [width, setWidth] = useState(268);
  return <div className="app"><Sidebar width={width} onResize={setWidth} /></div>;
}

afterEach(() => page.viewport(1200, 800));

test("窄窗口里侧栏被压窄以后，拖边缘是从看得到的宽度拖起", async () => {
  await page.viewport(820, 800);
  await show(<Host />);
  const side = document.querySelector<HTMLElement>("aside.side")!, grip = side.querySelector(".grip")!;
  const shown = side.getBoundingClientRect().width;
  expect(shown).toBeLessThan(268);
  const x = grip.getBoundingClientRect().left;
  grip.dispatchEvent(new MouseEvent("mousedown", { clientX: x, bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: x - 10 }));
  window.dispatchEvent(new MouseEvent("mouseup"));
  await expect.poll(() => side.getBoundingClientRect().width).toBeLessThan(shown);
});
