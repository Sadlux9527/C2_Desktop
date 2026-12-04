// 定时任务到没到点（对应原版 app.js 的 scheduleDue），纯判断；到点后怎么跑见 auto.ts。
export interface Schedule { id: string; n: string; v: string; folder?: string; at: string; days: "daily" | "weekdays"; on: boolean; last?: string }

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
