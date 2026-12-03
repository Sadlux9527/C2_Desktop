// 输入框上沿的像素小螃蟹（DSH 第 7 批：头顶像素气泡 + 左侧 / 右侧 / 隐藏位置选项）。
// 精灵图和帧表来自 dsh-claude-style（features/mascot/sheets.ts 的 CRAB_SHEETS）：
// 画在 52×36 的格子上，图里 1 像素 = 1 格，一行 8 帧，每帧 80ms；这里放大 2 倍。
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { getAttentionPrefs, subscribeAttentionPrefs, type AttentionPrefs } from "../attention";
import { liveQuota, mascotMood, useC2, type MascotMood } from "../store";

const SHEETS: Record<string, { frames: number; box: [number, number, number, number] }> = {
  idle: { frames: 24, box: [24, 20, 24, 16] },
  "idle-look": { frames: 31, box: [24, 20, 24, 16] },
  "idle-wave": { frames: 12, box: [24, 15, 24, 21] },
  thinking: { frames: 48, box: [20, 0, 30, 36] },
  typing: { frames: 6, box: [15, 22, 28, 14] },
  conducting: { frames: 24, box: [20, 12, 29, 24] },
  error: { frames: 24, box: [23, 11, 26, 25] },
  happy: { frames: 32, box: [18, 6, 34, 30] },
  notification: { frames: 16, box: [24, 8, 24, 28] },
  compacting: { frames: 20, box: [21, 20, 30, 16] },
  sleeping: { frames: 32, box: [18, 1, 31, 35] },
};
const FRAME_MS = 80, SCALE = 2, COLS = 8;
const LABEL: Record<MascotMood, string> = {
  idle: "空闲", thinking: "思考中", typing: "在写回答 / 调用工具", conducting: "在指挥子任务", notification: "等你操作",
  error: "出错了", happy: "完成", sleeping: "睡着了", compacting: "在压缩上下文",
};

const FLASH_MOODS = new Set<MascotMood>(["happy", "notification", "error", "compacting"]);

export function useAttentionPrefs(): AttentionPrefs {
  const [p, setP] = useState<AttentionPrefs>(getAttentionPrefs);
  useEffect(() => subscribeAttentionPrefs(setP), []);
  return p;
}

export function Mascot() {
  const prefs = useAttentionPrefs();
  const [now, setNow] = useState(Date.now());
  const { mood, usage, stats } = useC2(useShallow((s) => ({
    mood: mascotMood(s, now),
    usage: s.usage,
    stats: s.stats,
  })));
  const [variant, setVariant] = useState("idle");
  const [hover, setHover] = useState(false);
  const [autoShow, setAutoShow] = useState(false);
  const round = useRef(0);
  const frameRef = useRef(0);
  const spriteRef = useRef<HTMLDivElement>(null);
  const prevMood = useRef<MascotMood>(mood);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  // 状态切到完成/提醒/出错/压缩时，头顶气泡自动弹出 3.2 秒
  useEffect(() => {
    if (mood !== prevMood.current) {
      prevMood.current = mood;
      if (FLASH_MOODS.has(mood)) {
        setAutoShow(true);
        const t = window.setTimeout(() => setAutoShow(false), 3200);
        return () => clearTimeout(t);
      }
    }
  }, [mood]);

  const sheetName = mood === "idle" ? variant : mood;
  const sheet = SHEETS[sheetName] || SHEETS.idle;
  const [bx, by, w, h] = sheet.box;

  // 逐帧动画直接写 DOM style.backgroundPosition（0 次 React 重渲染/秒），窗口不可见时自动暂停
  useEffect(() => {
    frameRef.current = 0;
    round.current = 0;
    const applyPos = (f: number) => {
      const el = spriteRef.current;
      if (!el) return;
      const col = f % COLS, row = Math.floor(f / COLS);
      el.style.backgroundPosition = `${-col * w * SCALE}px ${-row * h * SCALE}px`;
    };
    applyPos(0);
    if (prefs.mascotPos === "hidden") return;
    let t = 0;
    const step = () => {
      const n = frameRef.current + 1;
      if (n < sheet.frames) {
        frameRef.current = n;
        applyPos(n);
        return;
      }
      frameRef.current = 0;
      applyPos(0);
      if (mood === "idle") {
        round.current++;
        if (variant !== "idle") setVariant("idle");
        else if (round.current % 4 === 3) setVariant(Math.random() < 0.5 ? "idle-look" : "idle-wave");
      }
    };
    const start = () => { if (!t && !document.hidden) t = window.setInterval(step, FRAME_MS); };
    const stop = () => { if (t) { clearInterval(t); t = 0; } };
    const onVis = () => { if (document.hidden) stop(); else start(); };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => { stop(); document.removeEventListener("visibilitychange", onVis); };
  }, [sheet, w, h, mood, variant, prefs.mascotPos]);

  if (prefs.mascotPos === "hidden") return null;

  const quota = liveQuota(usage);
  const q5 = quota.find((q) => q.name === "five_hour");
  const q7 = quota.find((q) => q.name === "seven_day");

  // 状态行只在有事时出现（完成 / 等你操作 / 出错 / 压缩中），其余各行看设置里勾了哪些
  const rows: [string, string][] = [];
  if (mood === "notification") rows.push(["提醒", "等你操作"]);
  else if (mood === "error") rows.push(["状态", "出错了"]);
  else if (mood === "happy") rows.push(["状态", "已完成!"]);
  else if (mood === "compacting") rows.push(["状态", "压缩中"]);
  if (prefs.mascotFiveHour && q5) rows.push(["5H 额度", `${Math.round(q5.utilization)}%`]);
  if (prefs.mascotWeek && q7) rows.push(["7D 额度", `${Math.round(q7.utilization)}%`]);
  if (prefs.mascotSession) {
    if (stats.costUsd >= 0.005) rows.push(["本会话", `$${stats.costUsd.toFixed(2)}`]);
    else if (stats.turns > 0) rows.push(["本会话", `${stats.turns} 回合`]);
  }

  const hasBubble = prefs.mascotBubble && rows.length > 0;
  const showBubble = hasBubble && (hover || autoShow);

  return (
    <div
      className={"mascot" + (prefs.mascotPos === "right" ? " is-right" : "")}
      title={LABEL[mood]}
      aria-label={LABEL[mood]}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={() => { if (mood === "idle") setVariant("idle-wave"); }}
    >
      {hasBubble && (
        <div className="mascot-bubble" data-open={showBubble ? "1" : undefined} aria-hidden={!showBubble}>
          {rows.map(([k, v], i) => (
            <div key={k} className={i ? "mb-row is-sub" : "mb-row"}>
              <span className="mb-k">{k}</span>
              <span className="mb-v">{v}</span>
            </div>
          ))}
        </div>
      )}
      <div
        ref={spriteRef}
        className="mascot-frame"
        style={{
          left: bx * SCALE, top: by * SCALE, width: w * SCALE, height: h * SCALE,
          backgroundImage: `url(./mascot/${sheetName}.png)`,
          backgroundSize: `${COLS * w * SCALE}px auto`,
        }}
      />
    </div>
  );
}
