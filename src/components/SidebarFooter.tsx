// 侧栏底栏：额度条、切换账号菜单、设置入口与快速外观（从 Sidebar.tsx 拆出；使用统一 useTheme，不再持有过期主题副本覆盖设置页）。
import { Fragment, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isEmbedded } from "../bridge";
import { askKey, disconnect, pairPhone, useConn } from "../core/conn";
import type { KernelKey } from "../kernels";
import { liveQuota, useC2 } from "../store";
import { PALETTES, updateTheme, useTheme, type Appearance, type Motion } from "../theme";
import { Popover, PopItem, Segments, menuKeys } from "./ui";
import { LimitResets } from "./Cloud";
import { unreadOf, useBilling } from "../cloud/billing";
import { paceText } from "../cloud/resets";
import { keys } from "../paths";

/** C2 Cloud 内核的账号标记 */
function CloudMark() {
  return (
    <svg className="acct-cloud" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" role="img" aria-label="Cloud">
      <path d="M4.6 12.5h7a2.6 2.6 0 0 0 .3-5.2A3.9 3.9 0 0 0 4.4 6.6a3 3 0 0 0 .2 5.9z" />
    </svg>
  );
}

function AccountMenu({ label, row }: { label: string; row: React.RefObject<HTMLDivElement | null> }) {
  const { accounts, active, running, conn, switchJob, c2, kernel, others } = useC2(useShallow((s) => ({
    accounts: s.prefs.accounts,
    active: s.prefs.active,
    running: s.sessions.reduce((n, c) => n + (c.running ? 1 : 0), 0),
    conn: s.conn,
    switchJob: s.switchJob,
    c2: s.c2,
    kernel: s.kernel,
    others: s.otherAccounts,
  })));
  const { switchAccount, switchKernel } = useC2.getState();
  const rows: { id: string; name: string; kernel: KernelKey | null; other: boolean }[] = [
    ...accounts.map((a) => ({ ...a, kernel, other: false })),
    ...others.map((a) => ({ id: a.id, name: a.name, kernel: a.kernel, other: true })),
  ];
  const keyOf = (r: { id: string; other: boolean }) => (r.other ? "k:" : "") + r.id;
  const untested = !!c2 && !c2.tested;
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; name: string; other: boolean } | null>(null);
  const go = useRef<HTMLButtonElement>(null);
  const link = useConn(useShallow((s) => ({ busy: !!s.busy, running: s.running })));
  const busy = link.busy || conn === "switching" || (!!switchJob && switchJob.ok === undefined);
  const close = () => { setOpen(false); setConfirm(null); };
  useEffect(() => { if (confirm) go.current?.focus(); }, [confirm]);
  const doSwitch = (r: { id: string; other: boolean }) => {
    close();
    const o = r.other ? others.find((a) => a.id === r.id) : null;
    (o ? switchKernel(o) : switchAccount(r.id)).catch(() => {});
  };
  const otherName = kernel === "cloud" ? "C2" : "C2 Cloud";
  return (
    <>
      <button ref={btn} type="button" className="name acct" aria-haspopup="menu" aria-expanded={open} disabled={busy || (rows.length === 0 && !isCoreMode)}
        onClick={(e) => {
          const next = !open; setOpen(next); setConfirm(null);
          if (next && kernel) void import("../kernels").then(async (k) => useC2.setState({ otherAccounts: await k.otherAccounts() }));
          if (next && e.detail === 0) requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
        }}
        title={rows.length > 1 ? "切换账号" : "账号"}>
        <span>{label}</span>
        <svg className="acct-chev" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 4.75 6 7.25l2.5-2.5" />
        </svg>
      </button>
      <Popover open={open} onClose={close} anchor={btn} fit={row} side="above-left" className="acctpop" label="切换账号">
        <div ref={list} role="menu" className="pop-body" onKeyDown={menuKeys}>
          {confirm && <>
            <div className="acct-confirm" role="status">
              <p className="acct-confirm-title">切换到“{confirm.name}”？</p>
              <p className="acct-confirm-body">{confirm.other
                ? `这个账号在 ${otherName} 里。会把 ${otherName} 叫到前面（没开就打开），当前窗口藏起来，两边的对话都照常跑。`
                : isEmbedded ? "会断开当前账号，马上切过去，不重启 C2。" : "C2 会退出再重新打开，几秒钟。"}</p>
              {running > 0 && !confirm.other && <p className="acct-confirm-body warn">有 {running} 个对话在运行，切换后它们连不上这台电脑（跑命令、读写文件会失败）。</p>}
            </div>
            <div className="pop-sep" role="separator" />
          </>}
          {rows.map((a, i) => {
            const cur = !a.other && a.id === active;
            const text = <>{a.name}{a.kernel === "cloud" && <CloudMark />}</>;
            const sep = a.other && i > 0 && !rows[i - 1].other ? <div className="pop-sep" role="separator" /> : null;
            if (confirm && keyOf(confirm) === keyOf(a)) return (
              <Fragment key={keyOf(a)}>{sep}
                <div className="pop-item acct-pending">
                  <span className="pop-text">{text}</span>
                  <button type="button" className="acct-btn ghost" onClick={() => setConfirm(null)}>取消</button>
                  <button ref={go} type="button" className="acct-btn primary" onClick={() => doSwitch(a)}>切换</button>
                </div>
              </Fragment>
            );
            return (
              <Fragment key={keyOf(a)}>{sep}
                <PopItem tick={cur} disabled={!cur && !a.other && untested}
                  onClick={() => { if (cur) close(); else setConfirm({ id: a.id, name: a.name, other: a.other }); }}>{text}</PopItem>
              </Fragment>
            );
          })}
          <div className="pop-sep" role="separator" />
          <PopItem onClick={() => { close(); useC2.getState().openSettings("account"); }}>账号与用量…</PopItem>
          {isCoreMode && <>
            <PopItem onClick={() => { close(); askKey(rows.length ? "add" : "first"); }}>{rows.length ? "添加账号…" : "输入激活码…"}</PopItem>
            {link.running && <PopItem onClick={() => { close(); void pairPhone().catch((e) => useC2.getState().localNote(`没拿到二维码：${e?.message || e}`, "err")); }}>在手机上使用…</PopItem>}
            {link.running && <PopItem onClick={() => { close(); void disconnect(); }}>断开连接</PopItem>}
          </>}
          <PopItem onClick={() => { close(); useC2.getState().openSettings("general"); }}>设置中心…</PopItem>
          {untested && <><div className="pop-sep" role="separator" /><p className="pop-note">C2 {c2!.version} 还没核对过，先按顶部提示核对再切换</p></>}
        </div>
      </Popover>
    </>
  );
}

function SwitchNote() {
  const switchJob = useC2((s) => s.switchJob);
  const { dismissSwitch } = useC2.getState();
  if (!switchJob) return null;
  const failed = switchJob.ok === false;
  return (
    <div className={"switchnote" + (failed ? " bad" : "")} role="status">
      <span>{switchJob.ok === undefined ? `切换到 ${switchJob.name || "…"}：${switchJob.detail}…` : failed ? `没有切换：${switchJob.detail}` : switchJob.detail}</span>
      {switchJob.ok !== undefined && <button type="button" onClick={dismissSwitch} aria-label="关闭">×</button>}
    </div>
  );
}

const DOT_TITLE: Partial<Record<string, string>> = {
  connecting: "正在连接 C2",
  switching: "正在切换账号",
  restarting: "正在重启 C2",
  window_closed: "C2 窗口被关了，发不了消息",
  c2_not_running: "C2 没有在运行",
  disconnected: "没连上 C2",
};

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 额度重置时间：一天内写「X 小时 Y 分后重置」，再远写「周四 09:00 重置」。 */
function resetText(resetsAt: number, now: number) {
  if (!resetsAt) return "";
  const at = resetsAt * 1000;
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 0) return "即将重置";
  if (min < 60) return `${min} 分后重置`;
  if (min < 24 * 60) { const h = Math.floor(min / 60), m = min % 60; return `${h} 小时${m ? ` ${m} 分` : ""}后重置`; }
  const d = new Date(at);
  return `${WEEKDAY[d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} 重置`;
}

export function SidebarFooter() {
  const { member, usage, conn, status } = useC2(useShallow((s) => ({
    member: s.member, usage: s.usage, conn: s.conn, status: s.status,
  })));
  const unread = useBilling(unreadOf);
  const theme = useTheme();
  const [openLook, setOpenLook] = useState(false);
  const lookBtn = useRef<HTMLButtonElement>(null);
  const whoRow = useRef<HTMLDivElement>(null);

  const label: Record<string, string> = { five_hour: "5 小时", seven_day: "本周" };
  const online = conn === "ready" && status === "online";
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(i); }, []);
  const quota = liveQuota(usage, now).filter((q) => label[q.name]);
  const cachedAt: number | undefined = usage?.cachedAt;

  return (
    <div className="side-foot">
      {quota.length === 0 && conn === "ready" && <div className="quota-empty">额度：发出一条消息后显示</div>}
      {quota.map((q) => (
        <div key={q.name} className="quota">
          <span id={`quota-${q.name}`}>{label[q.name]}</span>
          <div className="bar" role="progressbar" aria-labelledby={`quota-${q.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(q.utilization)}>
            <i style={{ width: `${Math.min(100, q.utilization)}%` }} className={q.utilization > 85 ? "hot" : ""} />
          </div>
          <span className="pct">{Math.round(q.utilization)}%</span>
          <span className="quota-reset">{q.reset ? "已重置" : resetText(q.resets_at, now)}</span>
          {q.name === "five_hour" && !q.reset && usage?.forecast ? (() => {
            const p = paceText(usage.forecast, now);
            return p ? <span className="quota-pace">{p}</span> : null;
          })() : null}
        </div>
      ))}
      <LimitResets compact />
      {quota.length > 0 && cachedAt && <div className="quota-empty" title="刷新后先显示上次记下的额度，发出消息后更新">截至 {new Date(cachedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}，发消息后更新</div>}
      <SwitchNote />
      <div className="who" ref={whoRow}>
        <span className={"dot " + (online ? "ok" : conn === "ready" || conn === "switching" || conn === "restarting" || conn === "window_closed" ? "warn" : "bad")} title={DOT_TITLE[conn] ?? `C2：${status || "?"}`} />
        <AccountMenu label={member || "…"} row={whoRow} />
        <button type="button" className="look" onClick={() => useC2.getState().openSettings("general")} aria-label="设置中心"
          title={keys(unread ? `设置中心（Cmd+,）：支持有 ${unread} 条新回复` : "设置中心（Cmd+,）")} aria-description={unread ? `支持有 ${unread} 条新回复` : undefined}>
          {unread > 0 && <i className="look-dot" aria-hidden="true" />}
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <button ref={lookBtn} type="button" className="look" aria-expanded={openLook} onClick={() => setOpenLook(!openLook)} title="快速外观" aria-label="快速外观">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
            <circle cx="8" cy="8" r="6.1" />
            <path d="M8 1.9a6.1 6.1 0 0 1 0 12.2z" fill="currentColor" stroke="none" />
          </svg>
        </button>
      </div>
      <Popover open={openLook} onClose={() => setOpenLook(false)} anchor={lookBtn} side="above" className="lookpop" label="外观">
        <div className="pop-label">外观</div>
        <Segments<Appearance> label="外观" value={theme.appearance} onChange={(appearance) => updateTheme({ appearance }, true)}
          options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }]} />
        <div className="pop-label">配色</div>
        <div className="swatches" role="radiogroup" aria-label="配色">
          {PALETTES.map((p) => (
            <button key={p.id} role="radio" aria-checked={theme.palette === p.id} onClick={() => updateTheme({ palette: p.id }, true)} title={p.name}>
              <i style={{ background: p.accent }} /><span>{p.name}</span>
            </button>
          ))}
        </div>
        <div className="pop-label">动效</div>
        <Segments<Motion> label="动效" value={theme.motion} onChange={(motion) => updateTheme({ motion })}
          options={[{ value: "system", label: "随系统", title: "系统开了「减弱动态效果」就减弱" }, { value: "reduced", label: "减弱" }, { value: "always", label: "总是", title: "不管系统设置都播放" }]} />
      </Popover>
    </div>
  );
}
