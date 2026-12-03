import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isCoreMode } from "../bridge";
import { modeKey, selectedMode } from "../core/transport";
import { prepareCore } from "../core/prepare";

/** All handover actions are manual during the single-account trial. */
export function CoreMode() {
  const [mode, setMode] = useState(selectedMode);
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true); try { setMessage(await fn()); } catch(e) { setMessage(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <section><h3>运行核心</h3>
    <select aria-label="运行核心" className="set-sel" value={mode} onChange={e => { localStorage.setItem(modeKey,e.target.value); setMode(e.target.value); setMessage("重启 C2 Desktop 后生效"); }}>
      <option value="official">官方 C2 Cloud</option><option value="builtin">内置（内测）</option>
    </select>
    {isCoreMode && <><p>先从已打开的官方窗口读取连接，再退出官方 C2 Cloud 后连接。</p><div className="set-actions">
      <button className="p-btn" disabled={busy} onClick={() => act(async () => `权限已载入 · 设备 ${await prepareCore()}`)}>预检身份与权限</button>
      <button className="p-btn" disabled={busy} onClick={() => act(async () => { await invoke("start"); return "正在连接"; })}>连接</button>
      <button className="p-btn" disabled={busy} onClick={() => act(async () => { await invoke("stop"); return "已断开"; })}>断开</button>
      <button className="p-btn" disabled={busy} onClick={() => location.reload()}>刷新主窗口</button>
    </div></>}
    <p role="status">{message}</p></section>;
}
