import { chat, conv, fake, got, history, list, push } from "./mount";
import { afterEach, expect, test } from "vitest";
import { useC2 } from "../../src/store";
import { seal, text, user } from "../unit/events";

const state = useC2.getState;
afterEach(() => { delete fake.on.core_send_tracked; delete fake.on.control; state().closeSplit(); });

test("上一轮最后的分屏回答排在下一条提问之前", async () => {
  await list(conv("split", "分屏", { running: true }));
  state().openSplit("split");
  await history("split", seal([user("第一问"), text("第一答")]));
  await chat({ t: "event", session: "split", kind: "delta", text: "上一轮最后一段" });
  await state().sendSplit("第二问");
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(state().splitItems.slice(-2)).toMatchObject([{ k: "ai", text: "上一轮最后一段" }, { k: "user", text: "第二问" }]);
  await chat({ t: "event", session: "split", kind: "user", text: "第二问" });
  expect(state().splitItems.filter((item) => item.k === "user" && item.text === "第二问")).toHaveLength(1);
});

test("撤掉发送失败的分屏气泡，重连时补拉两个窗格", async () => {
  await list(conv("main"), conv("split"));
  state().open("main"); state().openSplit("split");
  fake.on.control = ({ msg }) => { if (msg.t === "chat_send") throw new Error("发送未送达"); fake.sent.push(msg); };
  fake.on.core_send_tracked = () => { throw new Error("发送未送达"); };
  expect(await state().sendSplit("没有发出")).toBe(false);
  expect(state().splitItems).toMatchObject([{ k: "note", text: expect.stringContaining("发送未送达") }]);
  fake.sent.length = 0;
  await push("c2ly-status", "offline"); await push("c2ly-status", "online");
  expect(got("chat_history").map((m) => m.session)).toEqual(["main", "split"]);
});

test("切走的分屏请求失败时，新窗格仍独立加载", async () => {
  await list(conv("main"), conv("old"), conv("new"));
  let reject!: (error: Error) => void;
  const old = new Promise<never>((_, fail) => { reject = fail; });
  fake.on.control = ({ msg }) => msg.session === "old" ? old : null;
  state().open("main"); state().openSplit("old"); state().openSplit("new");
  expect(state()).toMatchObject({ loading: true, splitLoading: true });
  reject(new Error("旧窗格失败"));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(state()).toMatchObject({ loading: true, splitLoading: true, splitItems: [] });
  await history("new", seal([user("新窗格的内容")]));
  expect(state()).toMatchObject({ loading: true, splitLoading: false, splitItems: [{ k: "user", text: "新窗格的内容" }] });
});
