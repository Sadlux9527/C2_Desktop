// 右侧面板的「改动」页：整个对话改过的文件，或者只看某一轮。点一行写审查意见，攒着一起发。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildDiffRows, changedLine, diffOf, type ActivityRecord, type DiffOp } from "../activity";
import { keys } from "../paths";
import { turnFileText } from "../rewind/turn";
import { useC2 } from "../store";
import { KIND, editsIn, type ShownFile, type TurnView } from "../turn-files";
import { useUiPrefs } from "../ui-prefs";
import { DOUBT, Delta } from "./Delta";
import { EDITOR_NAME } from "./FileView";
import { Caret, CheckIcon, ChevronLeftIcon, CloseIcon, NoteIcon } from "./icons";
import { ask } from "./ui";

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function DiffWrapToggle() {
  const wrap = useUiPrefs((u) => u.diffWrap);
  return (
    <button
      type="button"
      className={"p-btn" + (wrap ? " is-on" : "")}
      aria-pressed={wrap}
      onClick={() => useUiPrefs.getState().setDiffWrap(!wrap)}
    >{wrap && <CheckIcon size={12} />}自动换行</button>
  );
}

interface DiffComment { key: string; file: string; line: number; text: string }

/** 逐行的审查意见。diff 画一个文件的差别，bar 是攒着的意见和发送按钮 */
function useReview() {
  const { send } = useC2.getState();
  const diffWrap = useUiPrefs((u) => u.diffWrap);
  const [comments, setComments] = useState<Record<string, DiffComment>>({});
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const commentList = useMemo(() => Object.values(comments).filter((c) => c.text.trim()), [comments]);

  const openEditorFor = (key: string, file: string, line: number) => {
    setDraftKey(key);
    setDraftText(comments[key]?.text || "");
    if (!comments[key]) setComments((m) => ({ ...m, [key]: { key, file, line, text: "" } }));
  };

  const commitDraft = (key: string, file: string, line: number, val: string) => {
    const trimmed = val.trim();
    setComments((m) => {
      const next = { ...m };
      if (!trimmed) delete next[key];
      else next[key] = { key, file, line, text: trimmed };
      return next;
    });
    setDraftKey(null);
    setDraftText("");
  };

  const sendComments = async (all: DiffComment[]) => {
    if (!all.length || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    const body = "请按以下文件行审查意见修改：\n\n" +
      all.map((c) => `- \`${c.file}:${c.line}\` — ${c.text}`).join("\n");
    try {
      await send(body, []);
      setComments({});
      setDraftKey(null);
      setDraftText("");
    } catch { /* store 已提示 */ } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  const sendAllComments = () => sendComments(commentList);

  const diff = (id: string, file: string, ops: DiffOp[]) => {
    const rows = buildDiffRows(ops);
    return (
      <div className={"p-diff" + (diffWrap ? " is-wrap" : "")} role="region" aria-label={`${file} 差异`} data-file={file}>
        {rows.map((r, ri) => {
          if (r.kind === "fold") return <div key={`f-${ri}`} className="p-diff-fold">⋯ 省略 {r.count} 行未改动 ⋯</div>;
          const lineNo = r.newLine ?? r.oldLine ?? 1;
          const cKey = `${id}:${r.op}:${lineNo}:${ri}`;
          const existing = comments[cKey];
          const editing = draftKey === cKey;
          return (
            <div key={`l-${ri}`}>
              <div
                className={"p-diff-row " + (r.op === "+" ? "add" : r.op === "-" ? "del" : "same") + (existing?.text ? " has-cmt" : "")}
                title="点击在这一行写审查评论"
                onClick={() => { if (getSelection()?.isCollapsed !== false) openEditorFor(cKey, file, lineNo); /* 拖着选字不算点 */ }}
              >
                <span className="ln">{r.oldLine ?? ""}</span>
                <span className="ln">{r.newLine ?? ""}</span>
                <span className="sg">{r.op}</span>
                <span className="tx">{r.text || " "}</span>
              </div>
              {editing && (
                <div className="p-cmt-box">
                  <textarea
                    autoFocus
                    rows={2}
                    value={draftText}
                    placeholder={`针对 ${file}:${lineNo} 的修改意见…（Enter 保存，${keys("Cmd+Enter")} 立即发送全部评论）`}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Escape") { e.preventDefault(); setDraftKey(null); setDraftText(""); }
                      else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        const nextVal = draftText.trim();
                        const merged = { ...comments };
                        if (nextVal) merged[cKey] = { key: cKey, file, line: lineNo, text: nextVal };
                        else delete merged[cKey];
                        const all = Object.values(merged).filter((c) => c.text.trim());
                        if (!all.length) return;
                        setComments(merged); setDraftKey(null); setDraftText("");
                        void sendComments(all);
                      } else if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        commitDraft(cKey, file, lineNo, draftText);
                      }
                    }}
                  />
                  <div className="p-cmt-acts">
                    <button type="button" className="p-btn" onClick={() => { setDraftKey(null); setDraftText(""); }}>取消</button>
                    <button type="button" className="p-btn primary" onClick={() => commitDraft(cKey, file, lineNo, draftText)}>保存评论</button>
                  </div>
                </div>
              )}
              {!editing && existing?.text && (
                <div className="p-cmt-pill" onClick={() => openEditorFor(cKey, file, lineNo)}>
                  <span><NoteIcon size={12} /> {existing.text}</span>
                  <button type="button" aria-label="删除评论" onClick={(e) => {
                    e.stopPropagation();
                    setComments((m) => { const n = { ...m }; delete n[cKey]; return n; });
                  }}><CloseIcon size={12} /></button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };
  const bar = commentList.length > 0 && (
    <div className="p-cmt-bar">
      <span>已写 {commentList.length} 条评论</span>
      <span className="grow" />
      <button type="button" className="p-btn" onClick={() => { setComments({}); setDraftKey(null); setDraftText(""); }}>清空</button>
      <button type="button" className="p-btn primary" disabled={sending} onClick={sendAllComments}>
        {sending ? "发送中…" : "一并发送给 Claude"}
      </button>
    </div>
  );
  return { diff, bar };
}
type Review = ReturnType<typeof useReview>;

function Card({ path, kind, delta, side, open, onToggle, className = "", acts, children }: {
  path: string; kind: string; delta: ReactNode; side?: ReactNode; open: boolean; onToggle: () => void; className?: string; acts?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={"p-card" + className} data-path={path}>
      <div className="p-card-head" onClick={onToggle}>
        <span className="p-caret"><Caret open={open} /></span>
        <button type="button" className="p-path" title="在文件标签中查看"
          onClick={(e) => { e.stopPropagation(); if (path) void useC2.getState().openPanelFile(path); }}>
          {path || "（未知文件）"}
        </button>
        <span className="p-kind">{kind}</span>
        {delta}
        {side}
      </div>
      {acts && <div className="p-card-acts">{acts}</div>}
      {open && <div className="p-card-body">{children}</div>}
    </div>
  );
}

const EditorBtn = ({ path, line }: { path: string; line: number }) => {
  const editor = useC2((s) => s.prefs.editor || "vscode"), name = EDITOR_NAME[editor] || editor;
  return <button type="button" className="p-btn" title={`用 ${name} 打开`} onClick={() => useC2.getState().openInEditor(path, line)}>{name}</button>;
};

export function ChangesTab({ items, root }: { items: ActivityRecord[]; root: string }) {
  const turn = useC2((s) => s.panelTurn);
  const { setPanelTab } = useC2.getState();
  const review = useReview(); // 在两种看法之间切换时，写了一半的意见留着
  if (!root) return <div className="p-empty">当前对话没有关联项目文件夹。</div>;
  if (turn) return <TurnChangesView key={`${turn.session}\n${turn.startMs}`} turn={turn} items={items} review={review} />;
  if (!items.length) return (
    <div className="p-empty">
      Claude 改过的文件会列在这里。
      <div className="p-empty-acts">
        <button type="button" className="p-btn" onClick={() => setPanelTab("files")}>看文件</button>
        <button type="button" className="p-btn" onClick={() => setPanelTab("terminal")}>开终端</button>
      </div>
    </div>
  );
  return <Records items={items} review={review} />;
}

/** 编辑记录，新的在前 */
function Records({ items, review, open: wanted, inTurn = false }: { items: ActivityRecord[]; review: Review; open?: string; inTurn?: boolean }) {
  const { undoChange, undoAllChanges } = useC2.getState();
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const live = useMemo(() => items.filter((a) => a.ok && !a.undone && !a.cut), [items]);
  const showToolbar = !inTurn || live.length > 1;
  return (
    <div className="p-stack">
      {showToolbar && (
        <div className="p-toolbar">
          <span className="p-muted">{live.length > 1 ? `${live.length} 处改动可撤销` : `${items.length} 处改动`}</span>
          <span className="grow" />
          {!inTurn && <DiffWrapToggle />}
          {live.length > 1 && (
            <button type="button" className="p-btn danger" onClick={async () => {
              if (await ask({ title: `撤销全部 ${live.length} 处改动？`, body: "会按从新到旧的顺序逐条恢复文件，遇到冲突会自动停下。", ok: "全部撤销", danger: true })) {
                await undoAllChanges(live.map((a) => a.id));
              }
            }}>全部撤销</button>
          )}
        </div>
      )}
      {items.map((a, idx) => {
        const isOpen = opened[a.id] ?? (wanted ? a.path === wanted : idx === 0), path = a.path || "";
        const d = a.ok ? diffOf(a) : null;
        return (
          <Card key={a.id} path={path} open={isOpen} onToggle={() => setOpened((m) => ({ ...m, [a.id]: !isOpen }))}
            className={(a.ok ? "" : " is-err") + (a.undone ? " is-undone" : "")}
            kind={a.undone ? "已撤销" : !a.ok ? "失败" : a.tool === "fs_edit" ? "编辑" : a.old == null ? "新建" : "改写"}
            delta={d && <Delta {...d} />} side={<span className="p-time">{clock(a.at)}</span>}
            acts={a.ok && (
              <>
                <EditorBtn path={path} line={a.old != null ? changedLine(a) : 1} />
                {!a.undone && !a.cut && <button type="button" className="p-btn" onClick={() => undoChange(a.id)}>撤销</button>}
              </>
            )}>
            {isOpen && (d ? review.diff(a.id, path, d.ops) : <div className="p-err">{a.error || "执行失败"}</div>)}
          </Card>
        );
      })}
      {review.bar}
    </div>
  );
}

/** 只看一轮 */
function TurnChangesView({ turn, items, review }: { turn: TurnView; items: ActivityRecord[]; review: Review }) {
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setOpened((m) => ({ ...m, [turn.open]: true }));
    [...box.current!.querySelectorAll<HTMLElement>("[data-path]")].find((x) => x.dataset.path === turn.open)?.scrollIntoView({ block: "nearest" });
  }, [turn.open, turn.seq]);
  const mine = useMemo(() => (turn.range ? [] : editsIn(items, turn)), [items, turn]);
  return (
    <div className="p-stack" ref={box}>
      <div className="p-toolbar">
        <button type="button" className="p-btn" onClick={() => useC2.getState().showTurn(null)}><ChevronLeftIcon size={12} /> 整个对话</button>
        <span className="p-muted p-turn" title={turn.title}>只看这一轮：{turn.title}</span>
        <span className="grow" />
        <DiffWrapToggle />
      </div>
      {!turn.range ? <Records items={mine} review={review} open={turn.open} inTurn /> : (
        <>
          {turn.files.map((f) => {
            const isOpen = !!opened[f.path];
            return (
              <Card key={f.path} path={f.path} kind={KIND[f.status]} open={isOpen} onToggle={() => setOpened((m) => ({ ...m, [f.path]: !isOpen }))}
                delta={f.lines && <Delta added={f.lines[0]} removed={f.lines[1]} />}
                acts={(f.oldPath || f.doubt) && <span className="p-muted">{[f.oldPath && `原来叫 ${f.oldPath}`, f.doubt && DOUBT].filter(Boolean).join("，")}</span>}>
                {isOpen && <TurnFileDiff turn={turn} file={f} draw={review.diff} />}
              </Card>
            );
          })}
          {review.bar}
        </>
      )}
    </div>
  );
}

function TurnFileDiff({ turn, file, draw }: { turn: TurnView; file: ShownFile; draw: (id: string, file: string, ops: DiffOp[]) => ReactNode }) {
  const [got, setGot] = useState<Awaited<ReturnType<typeof turnFileText>> | { err: string }>();
  const { folder, range } = turn;
  useEffect(() => {
    let on = true;
    turnFileText(folder, range!, file).then((r) => { if (on) setGot(r); }, (e) => { if (on) setGot({ err: e?.message || String(e) }); });
    return () => { on = false; };
  }, [folder, range, file]);
  if (got === undefined) return <div className="p-empty">读取中…</div>;
  if (!got) return <div className="p-empty">{file.lines ? "文件太大，没法在这里比。" : "不是文本，没法逐行比。"}</div>;
  if ("err" in got) return <div className="p-err">{got.err}</div>;
  return <>{draw(`${range!.to}:${file.path}`, file.path, diffOf(got).ops)}</>;
}
