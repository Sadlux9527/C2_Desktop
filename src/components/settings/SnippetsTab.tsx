import { useState } from "react";
import { useC2 } from "../../store";

// ---- 6. 提示片段（;name） ----
export function SnippetsTab() {
  const snippets = useC2((s) => s.prefs.snippets);
  const { saveSnippets } = useC2.getState();
  const [name, setName] = useState("");
  const [val, setVal] = useState("");

  const add = () => {
    const n = name.trim();
    const v = val.trim();
    if (!n || !v) return;
    saveSnippets([...snippets.filter((x) => x.n !== n), { n, v }]);
    setName("");
    setVal("");
  };

  return (
    <div className="set-pane">
      <h3>提示片段（在输入框打 <code>;名称</code> 插入）</h3>
      <div className="snip-add">
        <input type="text" className="set-input" placeholder="简短名称，同名会覆盖" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea className="set-textarea" rows={3} placeholder="片段正文内容…" value={val} onChange={(e) => setVal(e.target.value)} />
        <div className="set-actions">
          <button type="button" className="primary" disabled={!name.trim() || !val.trim()} onClick={add}>{snippets.some((x) => x.n === name.trim()) ? "覆盖片段" : "保存片段"}</button>
        </div>
      </div>
      {snippets.length ? (
        <div className="mcp-list">
          {snippets.map((sn) => (
            <div key={sn.n} className="mcp-card">
              <div className="mcp-info">
                <b>;{sn.n}</b>
                <span className="set-d">{sn.v}</span>
              </div>
              <button type="button" className="p-btn danger" onClick={() => saveSnippets(snippets.filter((x) => x.n !== sn.n))}>删除</button>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-empty">还没有保存任何片段。</div>
      )}
    </div>
  );
}
