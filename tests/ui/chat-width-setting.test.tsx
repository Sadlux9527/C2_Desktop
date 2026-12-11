// 设置里的「对话宽度」四档：栏和输入框跟着变、中线对齐、记得住；切档时正在读的那一段不被推走。
import { conv, history, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { seal, stats, text, user } from "../unit/events";

const original = useUiPrefs.getState();
afterEach(() => {
  original.setChatWidth("default");
  original.setShowTurnNav(original.showTurnNav);
  original.setChatAnchor(original.chatAnchor);
  useC2.getState().closeSettings();
});

const para = (i: number) => `段落${i}：${"这一段写得很长，换宽度时会重新折行。".repeat(6)}`;
const LONG = Array.from({ length: 40 }, (_, i) => para(i + 1)).join("\n\n");

const box = () => document.querySelector<HTMLElement>(".chat")!;
const col = () => document.querySelector<HTMLElement>(".chat .col")!;
const bottomGap = () => box().scrollHeight - box().scrollTop - box().clientHeight;
/** 栏里放字的那一块（去掉左右内边距） */
function textBox(el: HTMLElement) {
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el), z = r.width / el.offsetWidth || 1;
  const left = r.left + parseFloat(cs.paddingLeft) * z, right = r.right - parseFloat(cs.paddingRight) * z;
  return { left, right, width: right - left, center: (left + right) / 2 };
}

async function open(turns = 3) {
  original.setChatAnchor(false);
  await list(conv("w", "宽度"));
  useC2.getState().open("w");
  // 别的测试文件可能留着右侧面板、分屏开着（也有一个「收起侧栏」按钮）
  useC2.getState().setPanel(false);
  useC2.getState().closeSplit();
  await show(<App />, false);
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  // 侧栏收起的动画放完才量
  await expect.poll(() => document.querySelector("aside.side")).toBeNull();
  await history("w", seal(Array.from({ length: turns }, (_, i) => [
    user(`第 ${i + 1} 问`),
    text(i === turns - 1 ? LONG : `第 ${i + 1} 答`),
    stats(),
  ]).flat()));
  await expect.element(page.getByText("段落40", { exact: false })).toBeVisible();
}

async function pick(label: string) {
  useC2.getState().openSettings("appearance");
  await page.getByRole("radio", { name: "对话与输入" }).click();
  const group = page.getByRole("radiogroup", { name: "对话宽度" });
  await group.getByRole("radio", { name: label, exact: true }).click();
  await expect.element(group.getByRole("radio", { name: label, exact: true })).toBeChecked();
  useC2.getState().closeSettings();
}

test("没设过时就是「默认」那一档，窄的更窄、宽的更宽", async () => {
  original.setShowTurnNav(false);
  await open();
  // 比栏的最宽值，和窗口多宽、动画放没放完无关
  const most = () => parseFloat(getComputedStyle(col()).maxWidth);
  const unset = most();
  await pick("默认");
  expect(most()).toBe(unset);
  await pick("窄");
  await expect.poll(most).toBeLessThan(unset);
  await pick("宽");
  await expect.poll(most).toBeGreaterThan(unset);
});

test("切到铺满：对话栏和输入框都变宽，中线对齐；设置记在本机", async () => {
  original.setShowTurnNav(false);
  await open();
  const composer = () => document.querySelector<HTMLElement>(".dock > .composer-wrap")!;
  const before = { col: textBox(col()).width, dock: composer().getBoundingClientRect().width };
  await pick("铺满");
  await expect.poll(() => textBox(col()).width).toBeGreaterThan(before.col);
  expect(composer().getBoundingClientRect().width).toBeGreaterThan(before.dock);
  const c = composer().getBoundingClientRect();
  expect(Math.abs(textBox(col()).center - (c.left + c.right) / 2)).toBeLessThan(c.width / 50);
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").chatWidth).toBe("full");
});

test("读到长回答中间时切档：屏幕最上面那一段还在最上面", async () => {
  original.setShowTurnNav(false);
  await open();
  const target = page.getByText("段落20", { exact: false }).element() as HTMLElement;
  const topOf = () => target.getBoundingClientRect().top - box().getBoundingClientRect().top;
  box().scrollTop += topOf();
  await expect.poll(() => Math.abs(topOf())).toBeLessThan(2);
  await expect.poll(() => bottomGap()).toBeGreaterThan(box().clientHeight);
  for (const label of ["窄", "宽"]) {
    const was = topOf();
    await pick(label);
    // scrollTop 按整像素取，每次切档差不到两个像素
    await expect.poll(() => Math.abs(topOf() - was), { message: label }).toBeLessThan(2);
  }
});

test("停在底部切到窄：还在底部", async () => {
  original.setShowTurnNav(false);
  await open();
  box().scrollTop = box().scrollHeight;
  await expect.poll(bottomGap).toBeLessThan(2);
  const lastLine = page.getByText("段落40", { exact: false });
  await pick("窄");
  await expect.poll(bottomGap).toBeLessThan(2);
  await expect.element(lastLine).toBeInViewport();
});

test("铺满且有轮次导航：文字不压在导航上", async () => {
  original.setShowTurnNav(true);
  await open();
  await pick("铺满");
  const rail = document.querySelector<HTMLElement>(".turn-rail")!;
  await expect.element(rail).toBeVisible();
  await expect.poll(() => textBox(col()).left).toBeGreaterThanOrEqual(rail.getBoundingClientRect().right);
});
