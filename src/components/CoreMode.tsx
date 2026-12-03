import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isCoreMode } from "../bridge";
import { importNow, leaveCore, useConn } from "../core/conn";
import { modeKey, selectedMode } from "../core/transport";
import { Row } from "./CloudSettings";
import { ask } from "./ui";

/** 用哪个核心连服务器。换了要重启才生效 */
export function CoreMode() {
  const [mode, setMode] = useState(selectedMode);
  const busy = useConn((s) => !!s.busy);
  const change = async (to: string) => {
    if (to === (isCoreMode ? "builtin" : "official")) { localStorage.setItem(modeKey, to); setMode(to); return; }
    if (!(await ask(to === "official" ? {
      title: "换回官方 C2 Cloud？", ok: "断开并重启",
      body: "C2 Desktop 会断开连接并重启，之后由官方 C2 Cloud 连服务器，正在运行的命令会中断。\n\n在这里加的账号、改过的设置和 MCP 不会带回官方：它现在的版本没有写回的入口，要在它的窗口里再改一次。存在这台电脑上的对话两边共用。",
    } : {
      title: "换用内置核心？", ok: "重启",
      body: "重启后由 C2 Desktop 自己连服务器，不再需要官方 C2 Cloud 开着。第一次会先把官方里的账号和设置导入过来，再请它退出。随时可以换回来。",
    }))) return;
    if (to === "official") await leaveCore();
    localStorage.setItem(modeKey, to); setMode(to);
    await invoke("relaunch");
  };
  return (
    <section data-core="mode">
      <h3>核心</h3>
      <Row title="由谁连接服务器" desc="内置核心和官方 C2 Cloud 用的是同一份开源代码、同一个设备身份，同时只能有一个连着。">
        <select aria-label="由谁连接服务器" className="set-sel" value={mode} disabled={busy} onChange={(e) => void change(e.target.value)}>
          <option value="official">官方 C2 Cloud</option>
          <option value="builtin">C2 Desktop 内置核心</option>
        </select>
      </Row>
      {isCoreMode && (
        <Row title="重新从官方导入" desc="会打开官方 C2 Cloud，读一遍它的设置，再让它退出。">
          <button type="button" className="p-btn" disabled={busy} onClick={async () => {
            if (await ask({ title: "用官方里的设置覆盖这边？", body: "账号、权限、文件夹、提示片段、定时任务和备份位置会换成官方里的。在这边改过的 MCP 保留。", ok: "导入" })) void importNow();
          }}>导入…</button>
        </Row>
      )}
    </section>
  );
}
