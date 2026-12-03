// 内置核心：设置「账号与用量」里的账号和连接，以及主界面顶上的连接条。
import { useState, type FormEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { readParentPrefs } from "../bridge";
import { activeConn, askKey, connect, disconnect, importNow, pairPhone, removeAccount, saveLink, switchTo, useConn } from "../core/conn";
import { useC2 } from "../store";
import { Row } from "./CloudSettings";
import { Switch, ask } from "./ui";

/** 停着、在重试还是在线，加上该点什么 */
function useLink() {
  const c = useConn(useShallow((s) => ({ busy: s.busy, why: s.why, running: s.running, official: s.official, privacy: s.privacy })));
  const status = useC2((s) => s.status);
  useC2((s) => s.prefs); // 账号变了要重画
  return { ...c, conn: activeConn(), online: c.running && status === "online" };
}

export function CoreBar() {
  const s = useLink();
  if (s.privacy || (s.online && !s.busy)) return null;
  const btn = (label: string, onClick: () => void, primary = false) =>
    <button type="button" className={primary ? "primary" : "ghost"} disabled={!!s.busy} onClick={onClick}>{label}</button>;
  const settings = btn("连接设置", () => useC2.getState().openSettings("account"));
  let text = s.busy, actions = null;
  if (!s.busy) {
    if (s.official) {
      text = "官方 C2 Cloud 开着，C2 Desktop 没有连接。两边用同一个设备身份，只能有一个连着。";
      actions = btn(s.conn ? "退出官方并接管" : "导入设置并接管", () => void connect(true), true);
    } else if (!s.conn) {
      text = s.why || "还没有账号。";
      actions = <>{btn("输入激活码", () => askKey("first"), true)}{btn("从官方 C2 Cloud 导入", () => void importNow())}</>;
    } else if (!s.running) {
      text = s.why || "已断开。";
      actions = <>{btn("连接", () => void connect(), true)}{settings}</>;
    } else {
      text = s.why || "正在连接…";
      actions = s.why ? <>{btn("重新连接", () => void connect())}{settings}</> : null;
    }
  }
  return (
    <section className="updbar connstate" aria-label="连接状态">
      <div className="updrow"><span className="updtitle" role="status">{text}</span>{actions}</div>
    </section>
  );
}

export function CoreConnSec() {
  const s = useLink();
  const { accounts, active } = useC2(useShallow((x) => ({ accounts: x.prefs.accounts, active: x.prefs.active })));
  const p = readParentPrefs() || {};
  const [proxy, setProxy] = useState<string | null>(null);
  const busy = !!s.busy;
  const saveProxy = (e: FormEvent) => { e.preventDefault(); if (proxy !== null) void saveLink({ proxy }).then(() => setProxy(null)); };
  const state = s.busy || (s.online ? "已连接" : s.official ? "官方 C2 Cloud 占着" : s.running ? "正在连接…" : "已断开");
  return (
    <section data-core="conn">
      <h3>账号和连接</h3>
      <div className="mcp-list">
        {accounts.map((a) => (
          <div key={a.id} className="mcp-card">
            <div className="mcp-info">
              <b>{a.name}</b>
              {a.id === active && <span className="set-d" role="status">{state}</span>}
            </div>
            <div className="set-actions">
              {a.id === active
                ? s.running
                  ? <button type="button" className="p-btn" disabled={busy} onClick={() => void disconnect()}>断开连接</button>
                  : <button type="button" className="p-btn primary" disabled={busy} onClick={() => void connect()}>连接</button>
                : <button type="button" className="p-btn" disabled={busy} onClick={() => void switchTo(a.id)}>切换</button>}
              {accounts.length > 1 && <button type="button" className="p-btn danger" disabled={busy} onClick={async () => {
                if (await ask({ title: `从这台电脑上去掉「${a.name}」？`, body: "服务器上的账号和对话不受影响。以后要在这台电脑上再用它，得向管理员要一个新的激活码。", ok: "去掉", danger: true })) void removeAccount(a.id);
              }}>去掉</button>}
            </div>
          </div>
        ))}
      </div>
      {s.why && <div className="p-err" role="alert">{s.why}</div>}
      <div className="set-actions">
        <button type="button" className="p-btn" disabled={busy} onClick={() => askKey(accounts.length ? "add" : "first")}>{accounts.length ? "添加账号…" : "输入激活码…"}</button>
        {accounts.length > 0 && !s.running && <button type="button" className="p-btn" disabled={busy} onClick={() => askKey("first")}>重新激活当前账号…</button>}
        <button type="button" className="p-btn" disabled={!s.online} onClick={() => void pairPhone().catch((e) => useC2.getState().localNote(`没拿到二维码：${e?.message || e}`, "err"))}>在手机上使用…</button>
      </div>

      <h3>网络</h3>
      <Row title="打开时自动连接" desc="关掉后，每次打开要自己点「连接」。">
        <Switch on={p.autoConnect !== false} onChange={(v) => void saveLink({ autoConnect: v })} label="打开时自动连接" />
      </Row>
      <Row title="连接等待时间" desc="网络慢、总是连不上时调长一些。">
        <select className="set-sel" aria-label="连接等待时间" disabled={busy} value={String(Number(p.wait) || 15)} onChange={(e) => void saveLink({ wait: Number(e.target.value) })}>
          {[...new Set([10, 15, 30, 60, Number(p.wait) || 15])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} 秒</option>)}
        </select>
      </Row>
      <form className="core-field" onSubmit={saveProxy}>
        <label htmlFor="core-proxy">代理</label>
        <div className="set-actions">
          <input id="core-proxy" className="set-input core-grow" value={proxy ?? String(p.proxy || "")} placeholder="http://用户名:密码@主机:端口" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            aria-describedby="core-proxy-d" onChange={(e) => setProxy(e.target.value)} />
          <button type="submit" className="p-btn" disabled={busy || proxy === null}>保存</button>
        </div>
        <small id="core-proxy-d" className="set-d">只有公司网络要走代理时才填，清空就是直连。密码存在系统钥匙串里，保存后这里不再显示；正连着会马上用新的重连。</small>
      </form>
    </section>
  );
}
