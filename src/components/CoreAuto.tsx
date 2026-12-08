// 内置核心：设置里的每日备份（「云端与登录」页）和「定时任务」页。逻辑在 core/local-backup.ts、core/auto.ts。
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { writeParentPrefs } from "../bridge";
import { useConn } from "../core/conn";
import { runSchedule, saveSchedules, schedules } from "../core/auto";
import { backup, backupPrefs, backupWhen, listBackups, restore, useLocalBackup } from "../core/local-backup";
import type { Schedule } from "../core/schedule";
import { useC2 } from "../store";
import { SettingRow as Row } from "./settings/SettingRow";
import { Segments, Switch, ask } from "./ui";

const useOnline = () => { const on = useC2((s) => s.status === "online"); return useConn((s) => s.running) && on; };

export function BackupSec() {
  const b = useLocalBackup(), online = useOnline();
  const [p, setP] = useState(backupPrefs);
  const reload = () => { setP(backupPrefs()); void listBackups(); };
  useEffect(reload, [b.busy]);
  const pick = async () => {
    const dir = await invoke<string | null>("pick_folder").catch(() => null);
    if (dir) { await writeParentPrefs({ backupDir: dir }); reload(); }
    return !!dir;
  };
  const working = b.busy || b.restoring;
  return (
    <section data-cloud="backup">
      <h3>备份到这台电脑</h3>
      <p className="set-d">选好文件夹后，每天第一次连上时把你的全部对话备份一份。登录信息和记忆不在备份里。</p>
      <Row title="备份文件夹" desc={p.dir || "还没选"}>
        <button type="button" className="p-btn" disabled={b.busy} onClick={() => void pick()}>{p.dir ? "更改…" : "选择文件夹…"}</button>
      </Row>
      <Row title="保留几份" desc="1 到 30 份，多出来的从最旧的删起。">
        <input type="number" className="set-input core-num" aria-label="保留几份" min={1} max={30} key={p.keep} defaultValue={p.keep}
          onBlur={(e) => void writeParentPrefs({ backupKeep: Math.max(1, Math.min(30, Math.round(Number(e.target.value)) || 7)) }).then(reload)} />
      </Row>
      <Row title="立即备份" desc={p.day ? `最近一次：${p.day.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")}` : "还没备份过"}>
        <button type="button" className="p-btn" disabled={working || !online} onClick={async () => { if (p.dir || await pick()) void backup(true); }}>{b.busy ? "正在备份…" : "立即备份"}</button>
      </Row>
      <div role="status">{b.done && <span className="set-ok">{b.done}</span>}</div>
      {b.error && <div className="p-err" role="alert">{b.error}</div>}
      {p.dir && !b.list.length && <p className="set-d">这个文件夹里还没有备份。</p>}
      {b.list.map((f) => (
        <Row key={f.name} title={backupWhen(f.name)} desc={`${(f.size / 1048576).toFixed(1)} MB`}>
          <button type="button" className="p-btn" disabled={working || !online} aria-label={`从 ${backupWhen(f.name)} 的备份恢复`} onClick={async () => {
            if (await ask({ title: "从这份备份恢复？", body: "只放回现在已经不存在的对话，现有的都不改动。", ok: "恢复" })) void restore(f.name);
          }}>{b.restoring ? "正在恢复…" : "恢复…"}</button>
        </Row>
      ))}
    </section>
  );
}

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

export function SchedulesTab() {
  const [list, setList] = useState<Schedule[]>(schedules);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const folders = useC2((s) => s.prefs.folders), online = useOnline();
  const save = (fn: (all: Schedule[]) => Schedule[]) => void saveSchedules(fn(schedules())).then(() => setList(schedules()));
  const edit = (id: string, patch: Partial<Schedule>) => save((all) => all.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  return (
    <div className="set-pane">
      <p className="set-d">到点自动开一个新对话并发出提示，Urd 要开着。</p>
      {!list.length && <p className="p-empty">还没有定时任务。</p>}
      {list.map((s) => (
        <fieldset key={s.id} className="core-task">
          <legend className="vh">定时任务 {s.n}</legend>
          <div className="core-task-top">
            <Switch on={s.on} onChange={(on) => edit(s.id, { on })} label={`启用 ${s.n}`} />
            <input className="set-input core-grow" aria-label="名称" defaultValue={s.n} onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== s.n) edit(s.id, { n }); }} />
            <input type="time" className="set-input core-num" aria-label="时间" defaultValue={s.at} onChange={(e) => { if (e.target.value) edit(s.id, { at: e.target.value, last: "" }); }} />
            <Segments<Schedule["days"]> small label="哪几天" value={s.days} onChange={(days) => edit(s.id, { days })} options={[{ value: "daily", label: "每天" }, { value: "weekdays", label: "工作日" }]} />
          </div>
          <textarea className="set-textarea" rows={3} aria-label="要发送的提示" placeholder="要发送的提示，例如：检查昨天的提交，列出风险" value={drafts[s.id] ?? s.v}
            onChange={(e) => setDrafts((all) => ({ ...all, [s.id]: e.target.value }))}
            onBlur={(e) => { if (e.target.value !== s.v) { edit(s.id, { v: e.target.value }); setDrafts((all) => { const next = { ...all }; delete next[s.id]; return next; }); } }} />
          <div className="core-task-top">
            <select className="set-sel core-grow" aria-label="文件夹" value={s.folder || ""} onChange={(e) => edit(s.id, { folder: e.target.value })}>
              <option value="">当时选着的文件夹</option>
              {[...new Set([s.folder, ...folders].filter(Boolean) as string[])].map((f) => <option key={f} value={f}>{base(f)}</option>)}
            </select>
            {s.last && <small className="set-d">上次运行：{s.last}</small>}
            <button type="button" className="p-btn" disabled={!online || !(drafts[s.id] ?? s.v).trim()} onClick={async () => {
              const prompt = drafts[s.id] ?? s.v;
              const now = schedules().map((x) => x.id === s.id ? { ...x, v: prompt } : x);
              if (drafts[s.id] !== undefined) { await saveSchedules(now); setList(now); setDrafts((all) => { const next = { ...all }; delete next[s.id]; return next; }); }
              useC2.getState().closeSettings();
              const task = now.find((x) => x.id === s.id);
              if (task) void runSchedule(task);
            }}>立即运行</button>
            <button type="button" className="p-btn danger" onClick={async () => { if (!s.v.trim() || await ask({ title: `删除定时任务「${s.n}」？`, ok: "删除", danger: true })) save((all) => all.filter((x) => x.id !== s.id)); }}>删除</button>
          </div>
        </fieldset>
      ))}
      {list.length > 0 && <p className="set-d">当时有对话在运行或你正在输入，会等到空闲再开始（最多等两小时），使用正常额度。</p>}
      <div className="set-actions">
        <button type="button" className="p-btn" onClick={() => save((all) => [...all, { id: "s" + Date.now(), n: "每日检查", v: "", folder: useC2.getState().folder || "", at: "09:00", days: "weekdays", on: true, last: "" }])}>新建定时任务</button>
      </div>
    </div>
  );
}
