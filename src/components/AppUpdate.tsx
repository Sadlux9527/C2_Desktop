// C2 Desktop 有新版本时的横条，和设置里的「检查更新」。官方 C2 Cloud 的更新在 Update.tsx。
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { checkAppUpdate, installAppUpdate, skipAppUpdate, useAppUpdate } from "../app-update";
import { transport } from "../bridge";
import { useC2 } from "../store";
import { ask } from "./ui";

const mb = (n: number) => (n / 1048576).toFixed(1);
const NOTES = "https://github.com/Sadlux9527/C2_Desktop/releases/tag/v";

export function AppUpdateBar() {
  const s = useAppUpdate();
  const running = useC2((c) => c.sessions.filter((x) => x.running).length);
  if (!s.version || s.version === s.skipped) return null;
  const busy = s.busy === "download" || s.busy === "install";

  const apply = async () => {
    const warn = running ? `有 ${running} 个对话还在运行，最好等它们跑完。\n` : "";
    if (await ask({ title: `现在更新到 C2 Desktop ${s.version}？`, body: `${warn}下载装好后 C2 Desktop 会自动重启，开着的终端会关掉。C2 Cloud 不用重启。`, ok: "更新" })) void installAppUpdate();
  };
  const status = s.busy === "install" ? "正在安装，装好会自己重启…"
    : s.busy === "download" ? `正在下载 ${mb(s.got)}${s.total ? ` / ${mb(s.total)}` : ""} MB`
    : s.bad ? s.note : "";

  return (
    <section className="updbar" aria-label="C2 Desktop 更新">
      <div className="updrow">
        <span className="updtitle">C2 Desktop 有新版本 <b>{s.version}</b></span>
        <button className="ghost" onClick={() => void transport.invoke("open_url", { url: NOTES + s.version })}>更新说明</button>
        <button className="primary" disabled={busy} onClick={apply}>更新并重启</button>
        <button className="ghost" disabled={busy} onClick={skipAppUpdate} title="这个版本不再提示；有更新的版本时还会出现">这版先不装</button>
      </div>
      {s.busy === "download" && <progress aria-label="下载进度" max={s.total || undefined} value={s.total ? s.got : undefined} />}
      <p className={`updstatus${s.bad ? " bad" : ""}`} role={s.busy === "download" ? undefined : "status"}>{status}</p>
    </section>
  );
}

/** 设置里那一行右边的内容 */
export function AppVersionCtl() {
  const s = useAppUpdate();
  const [cur, setCur] = useState("");
  useEffect(() => { void getVersion().then(setCur); }, []);
  const note = s.busy === "check" ? "正在查…" : s.note || (s.version ? `有新版本 ${s.version}，在对话上方点「更新并重启」` : "");
  return (
    <div className="set-actions">
      <span className="set-d" role="status">{note || (cur && `现在是 ${cur}`)}</span>
      <button type="button" className="p-btn" disabled={!!s.busy} onClick={() => void checkAppUpdate(true)}>检查更新</button>
    </div>
  );
}
