// 云端容器里的文件：一问一答地取（file_get / file_list / file_remove），下载逐块校验 sha256，
// 由原版的 Rust 侧写进「下载」文件夹（download_begin / write / end）。
// 回包是 c2ly-chat 里的 file_* 事件，store 收到后交给 onFileAnswer。规则照原版 app.js 的 cloudAsk / downloadCloud。
import { transport } from "../bridge";

const FILE_EVENT = /^file_(part|done|error|list|data|removed)$/;
export const isFileEvent = (kind: string) => FILE_EVENT.test(kind);

export class Refused extends Error { refused = true }
export const refused = (e: unknown) => !!(e as any)?.refused;
export const newId = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function b64bytes(b64: string) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export async function sha256hex(bytes: Uint8Array) {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---- 断线时等重连 ----
let online = true;
const waiters = new Set<() => void>();
const backSubs = new Set<() => void>();
/** 断线后又连上时调 fn（远程终端要重新接上：服务器只把画面发给打开它的那条连接）。 */
export function onReconnect(fn: () => void) { backSubs.add(fn); return () => { backSubs.delete(fn); }; }
/** store 在连接状态变化时告诉这里。 */
export function setOnline(v: boolean) {
  const back = v && !online;
  online = v;
  if (v) { for (const w of [...waiters]) w(); }
  if (back) for (const f of [...backSubs]) { try { f(); } catch { /* */ } }
}
export const isOnline = () => online;
export function whenOnline(ms: number): Promise<boolean> {
  if (online) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); waiters.delete(up); resolve(ok); };
    const up = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    waiters.add(up);
  });
}

/** 一问一答。断线丢的是回答，不是任务：同一问再发一次（服务器每一步都能重复做）。
 *  离线时等重连，不算次数；服务器明确拒绝的（Refused）不重试。 */
export async function askAgain<T>(msg: any, wait: (ok: (a: T) => void, bad: (e: Error) => void) => () => void, timeout: number): Promise<T> {
  for (let tries = 0; ; tries++) {
    let timer: ReturnType<typeof setTimeout> | undefined, off = () => {};
    try {
      const answer = new Promise<T>((resolve, reject) => {
        off = wait(resolve, reject);
        timer = setTimeout(() => reject(new Error("服务器没有回应")), timeout);
      });
      answer.catch(() => {}); // 下面会 await，这里只是不让它变成未处理的拒绝
      await transport.invoke("control", { msg });
      return await answer;
    } catch (e) {
      if (refused(e)) throw e;
      if (!online) { if (!(await whenOnline(9 * 60_000))) throw e; tries--; continue; }
      if (tries >= 7) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    } finally { clearTimeout(timer); off(); }
  }
}

interface Wait { kinds: string[]; match?: (a: any, kind: string) => boolean; ok: (a: any) => void; bad: (e: Error) => void }
const waits = new Map<string, Wait>();

export function onFileAnswer(kind: string, text: string) {
  let a: any; try { a = JSON.parse(text); } catch { return; }
  const w = waits.get(a?.id);
  if (!w) return;
  if (kind === "file_error") w.bad(new Refused(a.error || "服务器拒绝了"));
  else if (w.kinds.includes(kind) && (!w.match || w.match(a, kind))) w.ok({ kind, ...a });
}

export function cloudAsk(msg: any, kinds: string[], match?: (a: any, kind: string) => boolean): Promise<any> {
  return askAgain(msg, (ok, bad) => {
    const w: Wait = { kinds, match, ok, bad };
    waits.set(msg.id, w);
    return () => { if (waits.get(msg.id) === w) waits.delete(msg.id); };
  }, 30_000);
}

export interface CloudEntry { name: string; dir: boolean; size?: number }
/** 容器里一个文件夹的内容（"" 是工作文件夹本身）；more：太多了没列全。 */
export async function cloudList(path: string): Promise<{ entries: CloudEntry[]; more: boolean }> {
  const a = await cloudAsk({ t: "file_list", id: newId("l"), path }, ["file_list"]);
  return { entries: Array.isArray(a.entries) ? a.entries : [], more: !!a.more };
}
export const cloudRemove = (path: string) => cloudAsk({ t: "file_remove", id: newId("r"), path }, ["file_removed"]);

/** 取文件的一块，校验过再给。 */
export async function cloudPart(id: string, path: string, offset: number) {
  const a = await cloudAsk({ t: "file_get", id, path, offset }, ["file_data"], (x) => x.offset === offset);
  const bytes = b64bytes(a.data || "");
  if (await sha256hex(bytes) !== a.sum) throw new Error("有一块数据传坏了，请重新下载");
  return { bytes, data: a.data as string, size: a.size as number, at: a.at, last: !!a.last };
}

/** 下载到这台电脑的「下载」文件夹，返回本机路径。 */
export async function downloadCloud(path: string, onProgress: (got: number, size: number) => void): Promise<string> {
  const id = newId("d");
  await transport.invoke("download_begin", { id, name: path.slice(path.lastIndexOf("/") + 1) });
  try {
    let size: number | null = null, at: unknown = null;
    for (let offset = 0; ;) {
      const p = await cloudPart(id, path, offset);
      if (size !== null && (p.size !== size || p.at !== at)) throw new Error("下载时文件变了，请重新下载");
      size = p.size; at = p.at;
      await transport.invoke("download_write", { id, data: p.data });
      offset += p.bytes.length;
      onProgress(offset, p.size);
      if (p.last) break;
      if (!p.bytes.length) throw new Error("下载时文件变了，请重新下载");
    }
    return await transport.invoke("download_end", { id, ok: true });
  } catch (e) {
    transport.invoke("download_end", { id, ok: false }).catch(() => {});
    throw e;
  }
}
