// 定时任务到没到点（对应原版 app.js 的 scheduleDue），纯判断；到点后怎么跑见 auto.ts。
/** 最近一次运行：开始时间（毫秒）、开的对话、结果。sent 是发出了、还没等到结束（Urd 中途关了也停在这） */
export interface ScheduleRun { at: number; session?: string; state: "sent" | "done" | "error" | "stopped" | "failed"; note?: string }
export interface Schedule { id: string; n: string; v: string; folder?: string; at: string; days: "daily" | "weekdays"; on: boolean; last?: string; run?: ScheduleRun }

const two = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** 一天一次；错过两小时以内还补，再久就等明天 */
export function scheduleDue(s: Schedule, now: Date): boolean {
  if (!s.on || !s.v?.trim() || !/^\d{1,2}:\d{2}$/.test(s.at || "") || s.last === dayKey(now)) return false;
  if (s.days === "weekdays" && (now.getDay() === 0 || now.getDay() === 6)) return false;
  const [h, m] = s.at.split(":").map(Number), due = new Date(now);
  due.setHours(h, m, 0, 0);
  const late = now.getTime() - due.getTime();
  return late >= 0 && late < 2 * 3600_000;
}

/** 下一次什么时候跑：已经到点等着跑的就是今天这次；停用、没写提示、时间不对时没有 */
export function nextRun(s: Schedule, now: Date): Date | null {
  if (!s.on || !s.v?.trim() || !/^\d{1,2}:\d{2}$/.test(s.at || "")) return null;
  const [h, m] = s.at.split(":").map(Number);
  for (let d = 0; d <= 7; d++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, h, m);
    if (s.days === "weekdays" && (t.getDay() === 0 || t.getDay() === 6)) continue;
    if (d === 0 && !(t > now || scheduleDue(s, now))) continue;
    if (d === 0 && s.last === dayKey(now)) continue;
    return t;
  }
  return null;
}
