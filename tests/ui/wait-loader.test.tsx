import { expect, test } from "vitest";
import { buildWaitLoader, releaseWaitLoader, startWaitLoader } from "../../src/wait-loader";
import "../../src/tokens.css";
import "../../src/styles.css";

test("卸载等待行时清除淡入效果，再挂上时圆点可见", () => {
  const loader = document.createElement("span");
  loader.className = "wait-dots";
  document.body.append(loader);
  try {
    buildWaitLoader(loader);
    startWaitLoader(loader);
    const dots = [...loader.querySelectorAll(".is-active .wl-dot")];
    const opacity = () => dots.map((dot) => Number(getComputedStyle(dot).opacity));
    expect(dots.length).toBeGreaterThan(0);
    expect(opacity().some((n) => n < 1)).toBe(true);
    loader.remove();
    releaseWaitLoader(loader);
    document.body.append(loader);
    expect(opacity().every((n) => n === 1)).toBe(true);
  } finally {
    loader.remove();
  }
});
