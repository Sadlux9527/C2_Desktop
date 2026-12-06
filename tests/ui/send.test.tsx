// 发出去的消息：服务器没回话、没连上、不收的时候，人看到什么、服务器收到什么。按一次就该够。
import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { mark, seal, stats, text, user } from "../unit/events";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";

const box = page.getByRole("combobox");
const waiting = () => [...document.querySelectorAll(".outbox-row")].map((x) => x.textContent!);
const notes = () => useC2.getState().items.flatMap((x) => (x.k === "note" ? [x.text] : []));
const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const texts = () => got("chat_send").map((m) => [m.session, m.text]);
const type = async (text: string) => { await userEvent.fill(box, text); await userEvent.keyboard("{Enter}"); };
/** 服务器收下并开始处理，免得留到下一个测试 */
const arrive = async () => {
  for (const m of got("chat_send")) { await event("", "accepted", m.id); await event(m.session || "new1", m.session ? "user" : "created", m.text); }
};

beforeEach(async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a"), conv("b"));
  await history("a", []);
});
afterEach(async () => {
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  await push("c2ly-status", "online");
  await arrive();
  useC2.setState({ error: "", convMove: null });
});
const inChat = async () => {
  useC2.getState().open("a");
  await history("a", [[1, "user", "旧的一句"]] as unknown as ChatEvent[]);
  await show(<Composer />);
};

test("服务器一直没回话：看得到这条还在送，开始处理后收起来", async () => {
  await inChat();
  await type("在吗");
  await expect.element(box).toHaveValue("");
  await expect.poll(waiting, { timeout: 4000 }).toEqual([expect.stringMatching(/在吗.*服务器还没回话/)]);
  await event("", "accepted", got("chat_send")[0].id);
  await expect.poll(waiting).toEqual([expect.stringMatching(/在吗.*服务器已收到/)]);
  await event("a", "user", "在吗");
  await expect.poll(waiting).toEqual([]);
});

test("新对话也一样，建好就收起来", async () => {
  await show(<Composer home />);
  await type("帮我看看");
  await expect.poll(waiting, { timeout: 4000 }).toEqual([expect.stringContaining("帮我看看")]);
  await event("", "accepted", got("chat_send")[0].id);
  await event("new1", "created", "看看");
  await expect.poll(() => useC2.getState().current).toBe("new1");
  expect(waiting()).toEqual([]);
});

test("正在重连时按一次 Enter 就够：连上后自动发出，只发一次", async () => {
  await inChat();
  let online = false;
  fake.on.core_send_tracked = ({ entry, hold }) => {
    if (online) { fake.sent.push(entry.msg); return true; }
    if (!hold) throw "尚未连接";
    return false;
  };
  await push("c2ly-status", "offline|session ended; reconnecting");
  await type("断线时写的");
  await expect.element(box).toHaveValue("");
  await expect.poll(waiting).toEqual([expect.stringMatching(/断线时写的.*连上后自动发出/)]);
  expect(texts()).toEqual([]);
  online = true;
  await push("c2ly-status", "online");
  await expect.poll(texts).toEqual([["a", "断线时写的"]]);
});

test("等连接的消息可以取回来改", async () => {
  await inChat();
  fake.on.core_send_tracked = ({ hold }) => { if (!hold) throw "尚未连接"; return false; };
  await push("c2ly-status", "connecting");
  await type("先别发");
  await page.getByRole("button", { name: "取回" }).click();
  await expect.element(box).toHaveValue("先别发");
  expect(waiting()).toEqual([]);
  await push("c2ly-status", "online");
  expect(texts()).toEqual([]);
});

test("已经断开、没在重连：不替人排队，照旧说没发出", async () => {
  await inChat();
  fake.on.core_send_tracked = ({ hold }) => { if (hold) return false; throw "尚未连接"; };
  await push("c2ly-status", "stopped");
  await type("没人接");
  await expect.poll(notes).toContainEqual("没有发出：尚未连接");
  await expect.element(box).toHaveValue("没人接");
  await userEvent.fill(box, "");
});

test("服务器不收这条：字和图放回输入框，不用重打", async () => {
  await inChat();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const dt = new DataTransfer();
  dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }));
  box.element().dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  await vi.waitFor(() => expect(document.querySelectorAll(".composer img").length).toBe(1));
  await type("第二件事");
  await vi.waitFor(() => expect(texts()).toEqual([["a", "第二件事"]]));
  await expect.element(box).toHaveValue("");
  await event("", "accepted", got("chat_send")[0].id);
  await event("a", "error", "1 conversations are already working (your limit); wait for one or stop it first");
  await expect.element(box).toHaveValue("第二件事");
  expect(document.querySelectorAll(".composer img").length).toBe(1);
  expect(waiting()).toEqual([]);
  expect(notes().join()).toContain("已有 1 个对话在运行");
  await userEvent.fill(box, "");
  (document.querySelector(".composer img")!.parentElement!.querySelector("button") as HTMLButtonElement).click();
});

test("服务器不收新对话：字放回首页的输入框；别处的报错不动它", async () => {
  await show(<Composer home />);
  await type("开个新的");
  await vi.waitFor(() => expect(texts()).toEqual([[null, "开个新的"]]));
  await event("", "accepted", got("chat_send")[0].id);
  await event("", "error", "the sign-in failed; start again");
  await expect.element(box).toHaveValue("");
  await event("", "error", "the server is busy (memory); try again in a moment");
  await expect.element(box).toHaveValue("开个新的");
  await userEvent.fill(box, "");
});

test("「从这里重来」发出时断了线：字放回来，还停在重来", async () => {
  await inChat();
  useC2.getState().startRewind("a", null, "旧的一句", 1000);
  await expect.element(box).toHaveValue("旧的一句");
  await type("改成这样");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样"]));
  await expect.element(box).toHaveValue("");
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(box).toHaveValue("改成这样");
  expect(useC2.getState().rewind?.session).toBe("a");
  expect(notes().join()).toContain("不确定");
  useC2.getState().cancelRewind();
  await userEvent.fill(box, "");
});

async function showRewindActions() {
  useC2.getState().open("a");
  await history("a", seal([user("第一问"), text("第一答"), mark("previous"), stats(), user("第二问"), text("第二答"), stats()]));
  await show(<div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}><Chat /><Composer /></div>);
  await userEvent.fill(box, "底部还有一份草稿");
}

test("行内编辑发送失败，保留行内改动和底部草稿", async () => {
  await showRewindActions();
  fake.on.control = ({ msg }) => {
    if (msg.t === "chat_rewind") throw new Error("回退请求未送达");
    fake.sent.push(msg);
  };
  await userEvent.click(page.getByRole("button", { name: "编辑", exact: true }).last());
  const inline = page.getByRole("textbox");
  await userEvent.fill(inline, "编辑后的问题");
  await userEvent.click(page.getByRole("button", { name: "保存并重来" }));
  await expect.element(page.getByText(/没有发出.*回退请求未送达/)).toBeVisible();
  await expect.element(inline).toHaveValue("编辑后的问题");
  expect((box.element() as HTMLTextAreaElement).value).toBe("底部还有一份草稿");
  expect(useC2.getState().rewind).toBeNull();
});

test("重跑等待发送和发送后断线都保留底部草稿", async () => {
  await showRewindActions();
  let finishSend!: () => void;
  const held = new Promise<void>((resolve) => { finishSend = resolve; });
  fake.on.control = ({ msg }) => { fake.sent.push(msg); if (msg.t === "chat_rewind") return held; };
  await userEvent.click(page.getByRole("button", { name: "重跑这一轮" }).last());
  await userEvent.click(page.getByRole("button", { name: "重跑", exact: true }));
  try {
    await expect.poll(() => got("chat_rewind").at(-1)).toMatchObject({ session: "a", at: "previous", text: "第二问" });
    expect((box.element() as HTMLTextAreaElement).value).toBe("底部还有一份草稿");
    expect(useC2.getState().rewind).toBeNull();
  } finally { finishSend(); }
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(page.getByText(/不确定.*请再发一次/s)).toBeVisible();
  await expect.element(box).toHaveValue("底部还有一份草稿");
  expect(useC2.getState().rewind).toBeNull();
});

test("@ 后面没有匹配的文件，或者路径已经打全：一次 Enter 就发出", async () => {
  fake.on.list_dir = () => [["a.ts", false], ["a.tsx", false]];
  await list(conv("a", "a", { folder: "/tmp/p1" }), conv("b"));
  await inChat();
  await userEvent.fill(box, "问一下 @zzz");
  await expect.element(page.getByText("文件夹里没有匹配的文件")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(texts, { timeout: 8000 }).toEqual([["a", "问一下 @zzz"]]);
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "看 @a.ts");
  await vi.waitFor(() => expect(page.getByRole("option").elements().length).toBe(2));
  await userEvent.keyboard("{Enter}");
  await expect.poll(texts, { timeout: 8000 }).toContainEqual(["a", "看 @a.ts"]);
});

test("正在搬另一个对话时发给存在本机的对话：等它搬完就发，不用再按", async () => {
  let held = [{ id: "old", head: { title: "旧对话", updated_at: 1 }, size: 1000 }];
  Object.assign(fake.on, {
    conv_list: () => held, conv_events: () => [[1, "user", "你好"]], conv_digest: () => ({ digest: "d", size: 1000 }),
    conv_read: () => btoa("x".repeat(1000)), conv_remove: () => { held = []; return null; },
  });
  await push("c2ly-usage", { me: "m2", cloud: true });
  await useC2.getState().reloadLocal();
  await vi.waitFor(() => expect(useC2.getState().sessions.some((c) => c.id === "old" && c.local)).toBe(true));
  useC2.getState().open("old");
  await show(<Composer />);
  useC2.setState({ convMove: { id: "b", to: "here" } }); // 后台自动在搬别的
  await type("接着说");
  await expect.element(page.getByText(/正在搬另一个对话/)).toBeVisible();
  expect(got("conv_put")).toEqual([]);
  useC2.setState({ convMove: null });
  await vi.waitFor(() => expect(got("conv_put").length).toBe(1));
  await chat({ t: "event", session: "old", kind: "conv_back", text: JSON.stringify({ session: "old" }) });
  await expect.poll(texts).toEqual([["old", "接着说"]]);
});

test("带大图的消息传得慢，不当成断线去查连接；小消息照旧 3 秒查一次", async () => {
  let probes = 0;
  fake.on.probe_link = () => { probes++; return null; };
  await inChat();
  const { send } = useC2.getState();
  await send("看图", [{ media_type: "image/png", data: "x".repeat(2_000_000) }]);
  await new Promise((ok) => setTimeout(ok, 3500));
  expect(probes).toBe(0);
  await send("小的", []);
  await expect.poll(() => probes, { timeout: 5000 }).toBe(1);
}, 15_000);
