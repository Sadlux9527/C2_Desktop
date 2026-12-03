// 发出去的消息要等服务器确认（accepted）。连接断了自己不知道时，写进去的就丢了，所以没确认的留着：
// 3 秒没确认先查一下连接，重连后再发一次（服务器按 id 去重），3 分钟还没到就把文字还给人。
// 规则照原版 app.js 的 unacked / resendUnacked。只有 Cloud 的服务器会回确认，desk 不走这里。
import { transport, isCoreMode } from "../bridge";
import { newId } from "./files";

const GIVE_UP = 3 * 60_000;
/** 从哪里发的：主输入框、分屏右侧、别处（@ 另一个对话之类）。没送到时文字还到哪里。 */
export type SentFrom = "main" | "split" | "other";
export interface Unacked { msg: any; typed: string; at: number; account: string; from: SentFrom }
const unacked = new Map<string, Unacked>();

export async function sendAcked(msg: any, typed: string, account: string, from: SentFrom) {
  const id = newId("m");
  msg = { ...msg, id };
  const entry = { msg, typed, at: Date.now(), account, from };
  unacked.set(id, entry);
  await (isCoreMode ? transport.invoke("core_send_tracked", { entry }) : transport.invoke("control", { msg })).catch((e) => { unacked.delete(id); throw e; });
  setTimeout(() => { if (unacked.has(id)) transport.invoke("probe_link").catch(() => {}); }, 3000);
}
export function restoreUnacked(entries: Unacked[]) {
  unacked.clear();
  for (const entry of entries) unacked.set(entry.msg.id, entry);
}
export const onAccepted = (id: string) => { unacked.delete(id); };

/** 重连后再发一次。哪个账号写的，只在那个账号里重发。 */
export function resendUnacked(account: string) {
  const pending = [...unacked.values()].filter(u => u.account === account && Date.now() - u.at < GIVE_UP);
  if (isCoreMode) {
    for (const session of new Set(pending.map(u => u.msg.session).filter(Boolean))) {
      void transport.invoke("control", {msg:{t:"chat_history",session}}).catch(() => {});
    }
  }
  // ChatRecord.id is a transcript cursor. Only accepted carries the send ID.
  for (const u of pending) void transport.invoke("control", { msg:u.msg }).catch(() => {});
}
export function watchUnacked(giveUp: (u: Unacked) => void) {
  setInterval(() => {
    for (const [id, u] of unacked) if (Date.now() - u.at >= GIVE_UP) { unacked.delete(id); if (isCoreMode) void transport.invoke("core_forget_send", {id}).catch(() => {}); giveUp(u); }
  }, 5000);
}
