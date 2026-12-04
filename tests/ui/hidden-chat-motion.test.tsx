import { expect, test } from "vitest";
import "../../src/theme";
import "../../src/tokens.css";
import "../../src/styles.css";
import "../../src/styles/sidebar.css";

test("遮挡时回答、轮次导航和侧栏直接显示，回到窗口后恢复动效", () => {
  // 只替换浏览器提供的遮挡状态，样式计算和动画都由浏览器执行。
  const descriptor = Object.getOwnPropertyDescriptor(document, "hidden");
  const visible = (shown: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: !shown });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const host = document.createElement("div");
  document.body.append(host);
  try {
    visible(false);
    host.innerHTML = `
      <div class="chat-wrap" style="width: 1100px">
        <div class="chat"><div class="m arrive">回答</div></div>
        <div class="turn-rail"><span class="turn-rail-mark" data-current></span></div>
      </div>
      <div class="conv"><i class="run"></i></div>`;
    const row = host.querySelector(".m")!, status = host.querySelector(".run")!, conv = status.parentElement!;
    const mark = host.querySelector(".turn-rail-mark")!;
    const markStyle = () => getComputedStyle(mark, "::before");
    const names = () => [row, status].map(el => getComputedStyle(el).animationName);
    expect(names()).toEqual(["none", "none"]);
    expect(getComputedStyle(row).opacity).toBe("1");
    expect(getComputedStyle(conv).transitionProperty).toBe("none");
    expect(markStyle().transform).toBe("none");
    expect(markStyle().transitionProperty).toBe("none");
    visible(true);
    expect(names()).toEqual(["enter", "status-breathe"]);
    expect(markStyle().transitionProperty).toContain("transform");
    expect(getComputedStyle(conv).transitionProperty).not.toBe("none");
  } finally {
    host.remove();
    if (descriptor) Object.defineProperty(document, "hidden", descriptor);
    else Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  }
});
