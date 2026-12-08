// 权限确认：Claude 要运行命令或写文件、而设置要求先问时弹出；120 秒没回就自动拒绝（对齐 DSH 卡片视觉规范）。
import { useEffect, useState } from "react";
import { useC2, type Consent } from "../store";

export function Consents() {
  const consents = useC2((s) => s.consents);
  const autoAllowed = useC2((s) => s.autoAllowedConsent);
  if (!consents.length && autoAllowed === null) return null;
  return (
    <div className="asks">
      {autoAllowed !== null && <div className="qstate consent-note" title={autoAllowed}>已按之前的选择允许：{autoAllowed}</div>}
      {consents.map((c) => <Ask key={c.id} c={c} />)}
    </div>
  );
}

function Ask({ c }: { c: Consent }) {
  const reply = useC2((s) => s.consentReply);
  const replying = useC2((s) => s.consentReplies.has(c.id));
  const [now, setNow] = useState(Date.now);
  const left = Math.max(0, 120 - Math.floor((now - c.at) / 1000));
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { if (left === 0) reply(c.id, false); }, [left, c.id, reply]);
  return (
    <div className="ask" role="group" aria-label="权限确认" tabIndex={0} onKeyDown={(e) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        if (e.key === "Enter") e.preventDefault();
        return;
      }
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== "Escape")) return;
      e.preventDefault();
      if (e.key === "Escape") e.stopPropagation();
      reply(c.id, e.key === "Enter");
    }}>
      <div className="qhead">
        <span className="qh">权限确认</span>
        <h2 className="qt">Claude 想要{c.tool === "exec" ? "运行命令" : "写入文件"}</h2>
        <span className="left">{left} 秒后自动拒绝</span>
      </div>
      <div className="ask-body">
        <code>{c.summary}</code>
      </div>
      <div className="qfoot qrow row">
        <button type="button" className="primary" disabled={replying} onClick={() => reply(c.id, true)}>允许</button>
        <button type="button" className="danger" disabled={replying} onClick={() => reply(c.id, false)}>拒绝</button>
        {c.tool === "exec" && <button type="button" className="ghost" disabled={replying} onClick={() => reply(c.id, true, true)}>这条命令以后不问</button>}
        <span className="hint">Enter 允许 · Esc 拒绝</span>
      </div>
    </div>
  );
}
