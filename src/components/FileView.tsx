// 文件页里打开的一个文件：只读查看、编辑。换文件时由外面换 key，状态不用清。
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { transport } from "../bridge";
import { useC2 } from "../store";
import { openDefault } from "../localpath";
import { highlight } from "../highlight";
import { getDraft } from "../file-save";
import { FILE_MANAGER } from "../paths";
import { ChevronLeftIcon } from "./icons";

const FileEditor = lazy(() => import("./FileEditor").then((m) => ({ default: m.FileEditor })));

export const EDITOR_NAME: Record<string, string> = { vscode: "VS Code", cursor: "Cursor", zed: "Zed", windsurf: "Windsurf", idea: "IDEA", system: "默认应用" };

export function FileView({ root, rel }: { root: string; rel: string }) {
  const focusLine = useC2((s) => s.panelFileLine);
  const editor = useC2((s) => s.prefs.editor || "vscode");
  const { closePanelFile, openInEditor, revealInFinder, insertDraft } = useC2.getState();
  const codeRef = useRef<HTMLPreElement>(null);
  const [file, setFile] = useState<{ text?: string; err?: string }>({});
  // 打开一个有草稿的文件时直接进编辑
  const [editing, setEditing] = useState(() => !!getDraft(root, rel));

  useEffect(() => {
    let dead = false;
    transport.invoke<string>("read_text", { root, rel })
      .then((text) => { if (!dead) setFile({ text }); })
      .catch((e: any) => { if (!dead) setFile({ err: e?.message || String(e) }); });
    return () => { dead = true; };
  }, [root, rel]);

  useEffect(() => {
    if (!focusLine || !file.text || !codeRef.current) return;
    const row = codeRef.current.querySelector<HTMLElement>(`[data-ln="${focusLine}"]`);
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusLine, file.text]);

  if (editing && file.text != null) {
    return (
      <Suspense fallback={<div className="p-empty">加载编辑器…</div>}>
        <FileEditor root={root} rel={rel} base={file.text} onBack={closePanelFile} onSaved={(text) => setFile({ text })} onDone={() => setEditing(false)} />
      </Suspense>
    );
  }

  const lang = (rel.match(/\.(\w+)$/) || [])[1]?.toLowerCase() || "";
  const lines = file.text != null ? file.text.replace(/\n$/, "").split("\n") : [];
  return (
    <div className="p-fileview">
      <div className="p-toolbar">
        <button type="button" className="p-btn" onClick={closePanelFile}><ChevronLeftIcon size={12} /> 返回</button>
        <span className="p-path" title={rel}>{rel}</span>
        <span className="grow" />
        <button type="button" className="p-btn" disabled={file.text == null} onClick={() => setEditing(true)}>编辑</button>
        <button type="button" className="p-btn" onClick={() => insertDraft(`@${rel} `)} title="插入到输入框">@</button>
        <button type="button" className="p-btn" onClick={() => revealInFinder(rel)} title={`在 ${FILE_MANAGER} 中显示`}>{FILE_MANAGER}</button>
        <button type="button" className="p-btn" onClick={() => void openDefault(rel)} title="用系统默认的程序打开">默认程序</button>
        <button type="button" className="p-btn" onClick={() => openInEditor(rel, 1)}>{EDITOR_NAME[editor] || editor}</button>
      </div>
      {file.err ? <div className="p-err">{file.err}</div> : file.text == null ? <div className="p-empty">读取中…</div> : (
        <pre className="p-code" ref={codeRef}>
          {lines.map((l, i) => (
            <div key={i} data-ln={i + 1} className={"p-code-ln" + (focusLine === i + 1 ? " is-focus" : "")}>
              <span className="ln">{i + 1}</span>
              <span className="tx" dangerouslySetInnerHTML={{ __html: l ? highlight(l, lang) : " " }} />
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}
