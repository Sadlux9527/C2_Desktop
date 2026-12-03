// 文件窗格编辑保存。Windows 上用壳自己的 fs.write 直接写；macOS 上走 run_shell（zsh，工作目录就是项目文件夹）：
// 内容先转成 UTF-8 的 base64，分段 `printf | base64 --decode` 写进同目录的临时文件，再 `cat 临时 > 目标`。
// 用 cat 覆盖而不是 mv，文件的权限、硬链接、软链接都保持原样。
// 实测（12-01）：read_text 只读 512KB 以内的文本，更大的或二进制直接报错，不会截断；
// run_shell 一条命令约 800KB 能过，3MB 报「Argument list too long」，所以每段 256KB。
import { transport } from "./bridge";
import * as native from "./native";
import { IS_WIN, joinPath } from "./paths";

const CHUNK = 256 * 1024; // base64 字符数，4 的倍数，每段单独解码也对
const SHELL_TIMEOUT = 30_000;

/** 保存前发现文件在编辑期间被改过（多半是 Claude 改的）。current 是现在磁盘上的内容。 */
export class SaveConflict extends Error {
  constructor(public current: string) { super("文件在你编辑期间被改过"); }
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function sh(root: string, command: string): Promise<string> {
  const r = await transport.invoke<{ code: number | null; out: string }>("run_shell", { root, command }, SHELL_TIMEOUT);
  if (r?.code !== 0) throw new Error((r?.out || "").trim() || `命令退出码 ${r?.code ?? "?"}`);
  return r.out || "";
}

/**
 * 把 text 写进 root/rel。base 是开始编辑时读到的内容：磁盘上现在的内容和它不同就抛 SaveConflict，
 * force=true 时不比，直接覆盖。写完按字节数核对一遍。
 */
export async function saveFile(root: string, rel: string, text: string, base: string, force = false): Promise<void> {
  if (!force) {
    const now = await transport.invoke<string>("read_text", { root, rel });
    if (now !== base) throw new SaveConflict(now);
  }
  if (IS_WIN) {
    const want = new TextEncoder().encode(text).length;
    const r = await native.call<{ length: number }>("fs.write", { path: joinPath(root, rel), text });
    if (r.length !== want) throw new Error(`写完核对大小不一致（应为 ${want} 字节，实际 ${r.length}）`);
    return;
  }
  const slash = rel.lastIndexOf("/");
  const dir = slash >= 0 ? rel.slice(0, slash + 1) : "";
  const tmp = `./${dir}.${rel.slice(slash + 1)}.c2-save-${Date.now().toString(36)}`;
  const target = `./${rel}`;
  const b64 = toBase64(text);
  const bytes = new TextEncoder().encode(text).length;
  try {
    if (!b64) await sh(root, `: > ${q(tmp)}`);
    for (let i = 0; i < b64.length; i += CHUNK) {
      await sh(root, `printf %s ${q(b64.slice(i, i + CHUNK))} | base64 --decode ${i ? ">>" : ">"} ${q(tmp)}`);
    }
    const size = (await sh(root, `wc -c < ${q(tmp)}`)).trim();
    if (Number(size) !== bytes) throw new Error(`临时文件大小不对（应为 ${bytes} 字节，实际 ${size}），没有覆盖原文件`);
    await sh(root, `cat ${q(tmp)} > ${q(target)} && rm -f ${q(tmp)}`);
  } catch (e) {
    sh(root, `rm -f ${q(tmp)}`).catch(() => {});
    throw e;
  }
  const size = (await sh(root, `wc -c < ${q(target)}`)).trim();
  if (Number(size) !== bytes) throw new Error(`写完核对大小不一致（应为 ${bytes} 字节，实际 ${size}）`);
}

// ---- 没保存的草稿：存在 sessionStorage，切到别的文件、关掉面板、Cmd+R 都不丢 ----
const DRAFT_KEY = "c2-file-drafts";
export interface FileDraft { base: string; text: string }
type DraftMap = Record<string, FileDraft>;
const dkey = (root: string, rel: string) => `${root}\n${rel}`;
function readDrafts(): DraftMap {
  try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "{}") || {}; } catch { return {}; }
}
function writeDrafts(m: DraftMap) {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(m)); } catch { /* 太大存不下就只留在内存里 */ }
}
const memDrafts: DraftMap = readDrafts();
export function getDraft(root: string, rel: string): FileDraft | null { return memDrafts[dkey(root, rel)] || null; }
export function setDraft(root: string, rel: string, d: FileDraft | null) {
  const k = dkey(root, rel);
  if (d) memDrafts[k] = d; else delete memDrafts[k];
  writeDrafts(memDrafts);
}
export function draftRels(root: string): Set<string> {
  const pre = `${root}\n`;
  return new Set(Object.keys(memDrafts).filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length)));
}
