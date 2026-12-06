// 发出去的消息要等服务器确认（accepted）。连接断了自己不知道时，写进去的就丢了，所以没确认的留着：
// 3 秒没确认先查一下连接，重连后再发一次（服务器按 id 去重），3 分钟还没到就把文字还给人。
// 规则照原版 app.js 的 unacked / resendUnacked。只有 Cloud 的服务器会回确认，desk 不走这里。
// 比原版多三样：正在重连时先留着、连上再发；确认之后一直留到那条消息真的出现（服务器收下以后还可能不办，见 REFUSED）；
// 1 秒还没出现就显示在输入框上方（components/Outbox.tsx），不然输入框清空了、对话里又没有，看着像没发出去。
import { create } from "zustand";
import { transport, isCoreMode } from "../bridge";
import { isOnline, newId } from "./files";

const GIVE_UP = 3 * 60_000;
const SHOW_AFTER = 1000;
/** 从哪里发的：主输入框、分屏右侧、别处（@ 另一个对话之类）。没送到时文字还到哪里。 */
export type SentFrom = "main" | "split" | "other";
export interface Unacked {
  msg: any; typed: string; at: number; account: string; from: SentFrom;
  /** 「从这里重来」：没有 id 也没有确认，不能自动重发，断了线就还给人 */
  rewind?: { session: string; at: string | null; text: string; atMs: number };
}
export interface Waiting extends Unacked {
  id: string;
  /** 写的时候没连上，还没发出去过 */
  held?: boolean;
  /** 服务器确认收到了，那条消息还没出现 */
  accepted?: boolean;
  /** 等久了，显示出来 */
  shown?: boolean;
}
/** 按发出的先后排 */
export const useOutbox = create<{ list: Waiting[] }>(() => ({ list: [] }));
const all = () => useOutbox.getState().list;
const find = (id: string) => all().find((u) => u.id === id);
const patch = (id: string, p: Partial<Waiting>) => useOutbox.setState({ list: all().map((u) => (u.id === id ? { ...u, ...p } : u)) });
const drop = (u: Waiting) => { useOutbox.setState({ list: all().filter((x) => x.id !== u.id) }); return u; };
const creationListeners = new WeakMap<object, (session: string) => void>();
const forget = (id: string) => { if (isCoreMode) void transport.invoke("core_forget_send", { id }).catch(() => {}); };

/** 写的时候停在哪个对话里；新对话是 null */
export const whereOf = (u: Unacked): string | null => u.rewind?.session ?? u.msg.session ?? null;
const startsNew = (u: Unacked) => !!u.rewind || !u.msg.session;
/** 带图的消息传得慢：按 50 KB/s 多给些时间。没传完就查连接的话，核心会把好好的连接当成断了。 */
const extra = (u: Unacked) => (u.msg.images || []).reduce((n: number, i: { data?: string }) => n + (i.data?.length || 0), 0) / 50;
const expired = (u: Unacked) => Date.now() - u.at >= GIVE_UP + extra(u);

function watch(u: Waiting) {
  setTimeout(() => { if (find(u.id)) patch(u.id, { shown: true }); }, SHOW_AFTER);
  setTimeout(() => { const x = find(u.id); if (x && !x.accepted && !x.held) transport.invoke("probe_link").catch(() => {}); }, 3000 + extra(u));
}

/** hold：正在重连，连不上时留着等连上再发，不报错 */
export async function sendAcked(msg: any, typed: string, account: string, from: SentFrom, hold: boolean, onCreated?: (session: string) => void) {
  const id = newId("m");
  msg = { ...msg, id };
  if (onCreated) creationListeners.set(msg, onCreated);
  const entry: Unacked = { msg, typed, at: Date.now(), account, from };
  const u: Waiting = { ...entry, id };
  useOutbox.setState({ list: [...all(), u] });
  try {
    const sent = await (isCoreMode ? transport.invoke<boolean>("core_send_tracked", { entry, hold })
      : transport.invoke("control", { msg }).then(() => true, (e) => { if (hold && /not connected|尚未连接/i.test(String(e?.message || e))) return false; throw e; }));
    if (sent !== false) watch(u);
    else if (isOnline()) resend(u); // 刚好在这一下连上了
    else patch(id, { held: true, shown: true });
  } catch (e) { drop(u); throw e; }
}
export async function sendRewind(msg: any, typed: string, account: string, rewind: NonNullable<Unacked["rewind"]>, from: "main" | "other", onCreated?: (session: string) => void) {
  if (onCreated) creationListeners.set(msg, onCreated);
  const u: Waiting = { msg, typed, at: Date.now(), account, from, rewind, id: newId("r") };
  useOutbox.setState({ list: [...all(), u] });
  try { await transport.invoke("control", { msg }); } catch (e) { drop(u); throw e; }
  watch(u);
}
export function restoreUnacked(entries: Unacked[]) {
  useOutbox.setState({ list: entries.map((e) => ({ ...e, id: e.msg.id, shown: true })) });
}
export const onAccepted = (id: string) => patch(id, { accepted: true });

function landed(u: Waiting) {
  if (!u.rewind && !u.accepted) forget(u.id);
  return drop(u);
}

/** 那条消息出现在对话里了。 */
export function onLanded(account: string, session: string, text: string) {
  const mine = all().filter((u) => u.account === account && !u.held && !startsNew(u) && u.msg.session === session);
  const u = mine.find((x) => x.msg.text === text) || mine.find((x) => x.accepted);
  if (u) landed(u);
}
/** 新对话建好了。返回它是哪条消息开的 */
export function onCreated(account: string, session: string): Waiting | undefined {
  const mine = all().filter((u) => u.account === account && startsNew(u) && !u.held);
  const u = mine.find((x) => x.accepted) || mine[0];
  if (!u) return;
  const cb = creationListeners.get(u.msg);
  creationListeners.delete(u.msg);
  landed(u);
  cb?.(session);
  return u;
}
/** 重连、打开对话时拿到的历史里已经有那条了 */
export function onHistoryUsers(account: string, session: string, events: { kind: string; text?: string; at?: number }[]) {
  for (const u of all()) {
    if (u.account !== account || u.held || startsNew(u) || u.msg.session !== session) continue;
    if (events.some((e) => e.kind === "user" && e.text === u.msg.text && (e.at || 0) * 1000 > u.at - 60_000)) landed(u);
  }
}
/** 一轮结束：服务器收下的都办完了 */
export function onIdle(session: string) {
  for (const u of all()) if (u.accepted && u.msg.session === session) drop(u);
}

// 服务器收下以后又说不办的原话（官方仓 docs/limits-errors.md「对话」）。别的错误是这一轮里出的，消息已经在对话里了。
const REFUSED = /^(the message is too long|at most \d+ images|images must be|an image is larger|unknown model|\d+ conversations are already working|the model or effort can change|this conversation is working on another|no such conversation|this device has used its|the service is locked|paused:|the server is busy|too many messages are waiting|no Claude Code sign-in|the administrator has paused)/;
/** 服务器不办这条：返回它，把字还给人 */
export function onRefused(session: string, text: string): Waiting | undefined {
  if (!REFUSED.test(text)) return;
  const u = all().find((x) => (x.accepted || x.rewind) && (session ? whereOf(x) === session : startsNew(x)));
  return u && drop(u);
}

/** 不等了，拿回来改。只给还没发出去过的用 */
export function takeBack(id: string): Waiting | undefined {
  const u = find(id);
  if (!u) return;
  forget(id);
  return drop(u);
}
/** 断线时还没等到新对话的「从这里重来」：不知道送到没有，也不能重发 */
export const lostRewinds = (): Waiting[] => all().filter((u) => u.rewind).map(drop);

const resend = (u: Waiting) => void transport.invoke("control", { msg: u.msg }).then(() => { patch(u.id, { held: false }); watch(u); }).catch(() => {});
/** 重连后再发一次。哪个账号写的，只在那个账号里重发。 */
export function resendUnacked(account: string, refreshing: ReadonlySet<string> = new Set()) {
  const pending = all().filter((u) => u.account === account && !u.accepted && !u.rewind && !expired(u));
  if (isCoreMode) {
    for (const session of new Set(pending.map(u => u.msg.session).filter(Boolean))) {
      if (!refreshing.has(session)) void transport.invoke("control", {msg:{t:"chat_history",session}}).catch(() => {});
    }
  }
  // ChatRecord.id is a transcript cursor. Only accepted carries the send ID.
  pending.forEach(resend);
}
export function watchUnacked(giveUp: (u: Waiting) => void) {
  setInterval(() => {
    for (const u of all()) {
      if (!expired(u)) continue;
      // 收到了但一直没出现（事件漏了）：只把提示收起来，再发就重复了
      if (u.accepted) { if (Date.now() - u.at > 10 * 60_000) drop(u); continue; }
      drop(u);
      if (!u.rewind) forget(u.id);
      giveUp(u);
    }
  }, 5000);
}
