// 内置核心自己要按时做的几件事（用官方核心时由官方窗口做）：把闲置的对话移到这台电脑、核对两边都有的对话、
// 每日备份、定时任务。只在主窗口跑一份；弹出窗口和预览里没有。
import { control, readParentPrefs, transport, writeParentPrefs } from "../bridge";
import { listLocal, reconcile } from "../cloud/convs";
import { isOnline } from "../cloud/files";
import { draftBucketOf, useDrafts } from "../drafts";
import { getAttentionPrefs } from "../attention";
import { cloudOn, useC2 } from "../store";
import { backup } from "./local-backup";
import { dayKey, scheduleDue, type Schedule } from "./schedule";

const st = () => useC2.getState();
/** 当前对话的输入框里有没写完的东西（分桶见 Composer.tsx 的 draftScope） */
const typing = () => {
  const s = st(), d = draftBucketOf(`${s.prefs.active || ""}::${s.current || "__new__"}`)(useDrafts.getState());
  return !!(d.text.trim() || d.imgs.length || d.atts.length);
};

// ---- 移到这台电脑 ----
const failed = new Set<string>();
async function moveTick() {
  const s = st(), p = readParentPrefs() || {}, minutes = Number(s.usage?.move_min) || 0;
  if (!minutes || p.autoMove === false || !isOnline() || s.convMove || !cloudOn(s) || !s.prefs.me) return;
  const before = Date.now() / 1000 - minutes * 60, pinned: string[] = p.pinned || [];
  const next = s.sessions.filter((c) => !c.local && !c.project_id && !c.running && c.updated_at < before && !pinned.includes(c.id) && !failed.has(c.id)
    && !((c.id === s.current || c.id === s.splitSession) && (typing() || s.handoff))).sort((a, b) => a.updated_at - b.updated_at)[0];
  if (!next) return;
  if (await s.moveConvHere(next.id, true)) setTimeout(moveTick, 2000);
  else failed.add(next.id);
}

let checking = false;
/** 本机和服务器都有的：问服务器留哪份 */
async function reconcileAll() {
  const me = st().prefs.me;
  if (checking || !me || !isOnline()) return;
  checking = true;
  try {
    const there = new Set(st().sessions.filter((c) => !c.local).map((c) => c.id));
    const both = (await listLocal(me)).filter((c) => there.has(c.id));
    let done = 0;
    for (const c of both) {
      if (st().prefs.me !== me) return;
      if (st().convMove?.id !== c.id) await reconcile(me, c.id).then(() => { done++; }, (e) => console.warn("[core] 核对本机对话", e));
    }
    if (done) { await st().reloadLocal(); control({ t: "chat_list" }).catch(() => {}); }
  } finally { checking = false; }
}

// ---- 定时任务 ----
export const schedules = (): Schedule[] => readParentPrefs()?.schedules || [];
export const saveSchedules = (list: Schedule[]) => writeParentPrefs({ schedules: list });

let starting = false;
export async function runSchedule(task: Schedule) {
  if (starting) return;
  starting = true;
  try {
    // 先记下今天跑过再发：中途退出也不会再跑一次
    await saveSchedules(schedules().map((x) => (x.id === task.id ? { ...x, last: dayKey(new Date()) } : x)));
    st().newChat();
    if (task.folder) st().setPick({ folder: task.folder });
    if (getAttentionPrefs().notifyEnabled && !document.hasFocus()) transport.invoke("notify", { title: "C2 Desktop", body: `定时任务“${task.n}”已开始`, sound: false }).catch(() => {});
    await st().send(task.v, [], null);
  } catch (e) {
    st().localNote(`定时任务“${task.n}”没有发出：${e instanceof Error ? e.message : e}`, "err");
  } finally { starting = false; }
}
function scheduleTick() {
  const s = st();
  if (!isOnline() || s.status !== "online" || s.rewind || s.convMove || s.sessions.some((c) => c.running) || typing()) return;
  const now = new Date(), task = schedules().find((x) => scheduleDue(x, now));
  if (task) void runSchedule(task);
}

export function startAuto() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  transport.on("c2ly-chat", (v: any) => {
    if (v?.t !== "sessions") return;
    clearTimeout(timer);
    timer = setTimeout(() => void reconcileAll().then(moveTick), 4000);
  });
  transport.on("c2ly-status", (raw) => { if (String(raw).startsWith("online")) setTimeout(() => void backup(), 3000); });
  setInterval(() => void moveTick(), 2 * 60_000);
  setInterval(() => void backup(), 30 * 60_000);
  setInterval(scheduleTick, 30_000);
}
