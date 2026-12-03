// 在这边改过的设置。官方窗口每次加载都拿它自己存的那份盖掉内核的，而 0.1.47 没法从这边写进它那份，
// 所以每一项另记：改之前官方是什么（was）、改成了什么（now）。官方那边还是 was 就用 now；
// 官方那边也变了，说明在它的窗口里又改过（或者写进去了），以官方为准。
import type { Prefs, Snippet } from "./store";

export type OwnKey =
  | "consent" | "denyAsk" | "writesInFolder" | "net" | "hooks" | "keepRunning"
  | "askFirst" | "place" | "filesPlace" | "exportWork" | "editor" | "snippets";
export type OwnPrefs = { [K in OwnKey]?: { was: Prefs[K]; now: Prefs[K] } };

/** 要告诉内核才生效的几项，重复发没有副作用（内核里只是存一个值） */
export const KERNEL_CMD: { [K in OwnKey]?: (v: Prefs[K]) => [cmd: string, args: Record<string, unknown>] } = {
  consent: (mode) => ["set_consent", { mode }],
  denyAsk: (on) => ["set_consent_deny", { on }],
  writesInFolder: (on) => ["set_writes_in_folder", { on }],
  net: (allowed) => ["set_network", { allowed }],
  hooks: (on) => ["set_hooks", { on }],
  keepRunning: (on) => ["set_keep_running", { on }],
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 官方那边新加、改过的提示片段并进来，其余用这边的 */
function mergeSnippets(was: Snippet[], mine: Snippet[], theirs: Snippet[]): Snippet[] {
  const touched = theirs.filter((t) => !was.some((w) => same(w, t)));
  return [...mine.filter((m) => !touched.some((t) => t.n === m.n)), ...touched];
}

/** 记下一项改动；改回官方的值就不用记了 */
export function remember<K extends OwnKey>(own: OwnPrefs, key: K, shown: Prefs[K], now: Prefs[K]): OwnPrefs {
  const was = own[key] ? own[key]!.was : shown;
  const { [key]: _old, ...rest } = own;
  return (same(was, now) ? rest : { ...rest, [key]: { was, now } }) as OwnPrefs;
}

/** 拿官方现在的值对一遍：own 是还要留着的，prefs 是该用的值（只含 own 里有的项） */
export function settle(own: OwnPrefs, official: Pick<Prefs, OwnKey>): { own: OwnPrefs; prefs: Partial<Prefs> } {
  const left: Record<string, unknown> = {}, prefs: Record<string, unknown> = {};
  for (const key of Object.keys(own) as OwnKey[]) {
    const e = own[key]!, theirs = official[key];
    prefs[key] = theirs;
    if (same(theirs, e.now)) continue;
    if (same(theirs, e.was)) left[key] = e;
    else if (key === "snippets") {
      const now = mergeSnippets(e.was as Snippet[], e.now as Snippet[], theirs as Snippet[]);
      if (!same(now, theirs)) left[key] = { was: theirs, now };
    }
    if (left[key]) prefs[key] = (left[key] as { now: unknown }).now;
  }
  return { own: left as OwnPrefs, prefs: prefs as Partial<Prefs> };
}
