// 右侧面板：改动（diff / 撤销 / 行内评论）、文件（目录树 / 高亮查看 / 编辑保存 / 右键菜单）、输出（命令记录 + 命令框）、预览（本机应用 iframe）、任务（子任务与后台命令）、详情（DSH 会话面板卡片）。
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePresence } from "../motion";
import { useShallow } from "zustand/react/shallow";
import { transport } from "../bridge";
import { PANEL_TABS, cloudOn, convCloud, folderOf, useC2, type PanelTab } from "../store";
import { crawl, forgetFiles, matchFiles } from "../cli";
import { openDefault } from "../localpath";
import { AgentIcon, Caret, CheckIcon, ChevronLeftIcon, CloseIcon, DiffIcon, ExternalIcon, FileKindIcon, FilesIcon, FolderOpenIcon, GlobeIcon, InfoIcon, NoteIcon, OutputIcon, PackageIcon, PlusIcon, RefreshIcon, TerminalIcon, type Icon } from "./icons";
import { CloudChangesTab, CloudFilesTab, CloudOutputTab, useCloudRecords } from "./CloudPanel";
import {
  buildDiffRows, changedLine, diffLines, isChangeRecord, splitLines,
  type ActivityRecord, type DiffOp,
} from "../activity";
import { contextScale, dur, timeRows, tokenRows } from "../ctx-stats";
import { highlight } from "../highlight";
import { draftRels, getDraft } from "../file-save";
import * as native from "../native";
import { FILE_MANAGER, IS_WIN, baseName, keys } from "../paths";
import { PANEL_TITLES, POPPABLE, closeSelf, dock, popOut, popoutSupported, usePopouts } from "../popout";
import { PopItem, Popover, Segments, ask, menuKeys } from "./ui";

const FileEditor = lazy(() => import("./FileEditor").then((m) => ({ default: m.FileEditor })));
const ArtifactsTab = lazy(() => import("./ArtifactView").then((m) => ({ default: m.ArtifactsTab })));
const TerminalTab = lazy(() => import("./Terminal").then((m) => ({ default: m.TerminalTab })));
const CloudTerminalTab = lazy(() => import("./CloudTerminal").then((m) => ({ default: m.CloudTerminalTab })));
const PreviewTab = lazy(() => import("./Preview").then((m) => ({ default: m.PreviewTab })));

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const tk = (n: number) => (n >= 1_000_000 ? (n / 1_000_000).toFixed(2).replace(/\.?0+$/, "") + "M" : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n));
const usd = (n: number) => (n <= 0 ? "$0" : n < 0.01 ? "<$0.01" : "$" + n.toFixed(2));

const EDITOR_NAME: Record<string, string> = { vscode: "VS Code", cursor: "Cursor", zed: "Zed", windsurf: "Windsurf", idea: "IDEA", system: "默认应用" };

// 每条改动的差异只算一次：写审查意见时每敲一个字整页都会重画
const NO_DIFF: { ops: DiffOp[]; added: number; removed: number } = { ops: [], added: 0, removed: 0 };
const diffs = new WeakMap<ActivityRecord, typeof NO_DIFF>();
function diffOf(a: ActivityRecord) {
  let d = diffs.get(a);
  if (!d) {
    const ops = diffLines(splitLines(a.old), splitLines(a.new));
    diffs.set(a, d = { ops, added: ops.filter((o) => o[0] === "+").length, removed: ops.filter((o) => o[0] === "-").length });
  }
  return d;
}

// ---- Diff 评论条目 ----
interface DiffComment { key: string; file: string; line: number; text: string }

function ChangesTab({ items, root }: { items: ActivityRecord[]; root: string }) {
  const editor = useC2((s) => s.prefs.editor || "vscode");
  const { undoChange, undoAllChanges, openInEditor, openPanelFile, send, setPanelTab } = useC2.getState();
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [comments, setComments] = useState<Record<string, DiffComment>>({});
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [sending, setSending] = useState(false);

  const live = useMemo(() => items.filter((a) => a.ok && !a.undone && !a.cut), [items]);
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

  const sendAllComments = async () => {
    if (!commentList.length || sending) return;
    setSending(true);
    const body = "请按以下文件行审查意见修改：\n\n" +
      commentList.map((c) => `- \`${c.file}:${c.line}\` — ${c.text}`).join("\n");
    try {
      await send(body, []);
      setComments({});
      setDraftKey(null);
      setDraftText("");
    } catch { /* store 已提示 */ } finally {
      setSending(false);
    }
  };

  if (!root) return <div className="p-empty">当前对话没有关联项目文件夹。</div>;
  if (!items.length) return (
    <div className="p-empty">
      Claude 改过的文件会列在这里。
      <div className="p-empty-acts">
        <button type="button" className="p-btn" onClick={() => setPanelTab("files")}>看文件</button>
        <button type="button" className="p-btn" onClick={() => setPanelTab("terminal")}>开终端</button>
      </div>
    </div>
  );

  return (
    <div className="p-stack">
      {live.length > 1 && (
        <div className="p-toolbar">
          <span className="p-muted">{live.length} 处改动可撤销</span>
          <span className="grow" />
          <button type="button" className="p-btn danger" onClick={async () => {
            if (await ask({ title: `撤销全部 ${live.length} 处改动？`, body: "会按从新到旧的顺序逐条恢复文件，遇到冲突会自动停下。", ok: "全部撤销", danger: true })) {
              await undoAllChanges(live.map((a) => a.id));
            }
          }}>全部撤销</button>
        </div>
      )}

      {items.map((a, idx) => {
        const isOpen = opened[a.id] ?? idx === 0;
        const { ops, added, removed } = a.ok ? diffOf(a) : NO_DIFF;
        const kind = a.undone ? "已撤销" : !a.ok ? "失败" : a.tool === "fs_edit" ? "编辑" : a.old == null ? "新建" : "改写";
        const rows = isOpen && a.ok ? buildDiffRows(ops) : [];
        const filePath = a.path || "";

        return (
          <div key={a.id} className={"p-card" + (!a.ok ? " is-err" : "") + (a.undone ? " is-undone" : "")}>
            <div className="p-card-head" onClick={() => setOpened((m) => ({ ...m, [a.id]: !isOpen }))}>
              <span className="p-caret"><Caret open={isOpen} /></span>
              <button type="button" className="p-path" title="在文件标签中查看"
                onClick={(e) => { e.stopPropagation(); if (filePath) openPanelFile(filePath); }}>
                {filePath || "（未知文件）"}
              </button>
              <span className="p-kind">{kind}</span>
              {a.ok && (
                <span className="p-delta">
                  {added > 0 && <b className="plus">+{added}</b>}
                  {removed > 0 && <b className="minus">−{removed}</b>}
                </span>
              )}
              <span className="p-time">{clock(a.at)}</span>
            </div>
            {a.ok && (
              <div className="p-card-acts">
                <button type="button" className="p-btn" title={`用 ${EDITOR_NAME[editor] || editor} 打开`}
                  onClick={() => openInEditor(filePath, a.old != null ? changedLine(a) : 1)}>
                  {EDITOR_NAME[editor] || editor}
                </button>
                {!a.undone && !a.cut && (
                  <button type="button" className="p-btn" onClick={() => undoChange(a.id)}>撤销</button>
                )}
              </div>
            )}
            {isOpen && (
              <div className="p-card-body">
                {!a.ok ? (
                  <div className="p-err">{a.error || "执行失败"}</div>
                ) : (
                  <div className="p-diff" role="region" aria-label={`${filePath} 差异`}>
                    {rows.map((r, ri) => {
                      if (r.kind === "fold") return <div key={`f-${ri}`} className="p-diff-fold">⋯ 省略 {r.count} 行未改动 ⋯</div>;
                      const lineNo = r.newLine ?? r.oldLine ?? 1;
                      const cKey = `${a.id}:${r.op}:${lineNo}:${ri}`;
                      const existing = comments[cKey];
                      const editing = draftKey === cKey;
                      return (
                        <div key={`l-${ri}`}>
                          <div
                            className={"p-diff-row " + (r.op === "+" ? "add" : r.op === "-" ? "del" : "same") + (existing?.text ? " has-cmt" : "")}
                            title="点击在这一行写审查评论"
                            onClick={() => openEditorFor(cKey, filePath, lineNo)}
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
                                placeholder={`针对 ${filePath}:${lineNo} 的修改意见…（Enter 保存，${keys("Cmd+Enter")} 立即发送全部评论）`}
                                onChange={(e) => setDraftText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                  if (e.key === "Escape") { e.preventDefault(); setDraftKey(null); setDraftText(""); }
                                  else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                                    e.preventDefault();
                                    const nextVal = draftText.trim();
                                    const merged = nextVal
                                      ? { ...comments, [cKey]: { key: cKey, file: filePath, line: lineNo, text: nextVal } }
                                      : comments;
                                    const all = Object.values(merged).filter((c) => c.text.trim());
                                    if (!all.length) return;
                                    setComments(merged); setDraftKey(null); setDraftText("");
                                    setSending(true);
                                    send("请按以下文件行审查意见修改：\n\n" + all.map((c) => `- \`${c.file}:${c.line}\` — ${c.text}`).join("\n"), [])
                                      .then(() => setComments({})).catch(() => {}).finally(() => setSending(false));
                                  } else if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    commitDraft(cKey, filePath, lineNo, draftText);
                                  }
                                }}
                              />
                              <div className="p-cmt-acts">
                                <button type="button" className="p-btn" onClick={() => { setDraftKey(null); setDraftText(""); }}>取消</button>
                                <button type="button" className="p-btn primary" onClick={() => commitDraft(cKey, filePath, lineNo, draftText)}>保存评论</button>
                              </div>
                            </div>
                          )}
                          {!editing && existing?.text && (
                            <div className="p-cmt-pill" onClick={() => openEditorFor(cKey, filePath, lineNo)}>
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
                )}
              </div>
            )}
          </div>
        );
      })}

      {commentList.length > 0 && (
        <div className="p-cmt-bar">
          <span>已写 {commentList.length} 条评论</span>
          <span className="grow" />
          <button type="button" className="p-btn" onClick={() => setComments({})}>清空</button>
          <button type="button" className="p-btn primary" disabled={sending} onClick={sendAllComments}>
            {sending ? "发送中…" : "一并发送给 Claude"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- 文件树、查看器与编辑器 ----
function FilesTab({ root, touched, head }: { root: string; touched: Set<string>; head?: React.ReactNode }) {
  const { viewing, focusLine } = useC2(useShallow((s) => ({ viewing: s.panelFile, focusLine: s.panelFileLine })));
  const editor = useC2((s) => s.prefs.editor || "vscode");
  const { openPanelFile, closePanelFile, openInEditor, revealInFinder, insertDraft } = useC2.getState();
  const codeRef = useRef<HTMLPreElement>(null);

  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set([""]));
  const [entries, setEntries] = useState<Record<string, [string, boolean][]>>({});
  const [dirErr, setDirErr] = useState<Record<string, string>>({});
  const [fileText, setFileText] = useState<{ rel: string; text?: string; err?: string; loading?: boolean } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ rel: string; isDir: boolean; x: number; y: number; open: boolean } | null>(null);
  // 编辑中的文件；打开一个有草稿的文件时直接进编辑
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => { setEditing(root && viewing && getDraft(root, viewing) ? viewing : null); }, [root, viewing]);

  const loadDir = useCallback(async (rel: string) => {
    if (!root) return;
    try {
      const list = await transport.invoke<[string, boolean][]>("list_dir", { root, rel });
      setEntries((m) => ({ ...m, [rel]: Array.isArray(list) ? list : [] }));
      setDirErr((m) => { if (!m[rel]) return m; const n = { ...m }; delete n[rel]; return n; });
    } catch (e: any) {
      setDirErr((m) => ({ ...m, [rel]: e?.message || String(e) }));
    }
  }, [root]);

  useEffect(() => {
    setOpenDirs(new Set([""]));
    setEntries({});
    setDirErr({});
    if (root) loadDir("");
  }, [root, loadDir]);

  useEffect(() => {
    if (!root || !viewing) { setFileText(null); return; }
    let dead = false;
    setFileText({ rel: viewing, loading: true });
    transport.invoke<string>("read_text", { root, rel: viewing })
      .then((text) => { if (!dead) setFileText({ rel: viewing, text }); })
      .catch((e: any) => { if (!dead) setFileText({ rel: viewing, err: e?.message || String(e) }); });
    return () => { dead = true; };
  }, [root, viewing]);

  useEffect(() => {
    if (!focusLine || !fileText?.text || !codeRef.current) return;
    const row = codeRef.current.querySelector<HTMLElement>(`[data-ln="${focusLine}"]`);
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusLine, fileText?.text]);

  // 按名字找：在整个项目里找，不只是展开的这几层
  const [find, setFind] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  useEffect(() => { setFind(""); }, [root]);
  useEffect(() => {
    const q = find.trim();
    if (!root || !q) { setFound(null); return; }
    let dead = false;
    void crawl(root).then((all) => { if (!dead) setFound(matchFiles(all, q, 200)); });
    return () => { dead = true; };
  }, [root, find]);

  const toggleDir = (rel: string) => {
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else { next.add(rel); if (!entries[rel]) loadDir(rel); }
      return next;
    });
  };

  if (!root) return (
    <div className="p-files">
      {head && <div className="p-toolbar">{head}</div>}
      <div className="p-empty">当前对话没有关联项目文件夹。</div>
    </div>
  );

  if (viewing && editing === viewing && fileText?.rel === viewing && fileText.text != null) {
    return (
      <Suspense fallback={<div className="p-empty">加载编辑器…</div>}>
        <FileEditor
          key={`${root}\n${viewing}`}
          root={root}
          rel={viewing}
          base={fileText.text}
          onBack={closePanelFile}
          onSaved={(raw) => setFileText({ rel: viewing, text: raw })}
          onDone={() => setEditing(null)}
        />
      </Suspense>
    );
  }

  if (viewing) {
    const lang = (viewing.match(/\.(\w+)$/) || [])[1]?.toLowerCase() || "";
    const lines = fileText?.text != null ? fileText.text.replace(/\n$/, "").split("\n") : [];
    return (
      <div className="p-fileview">
        <div className="p-toolbar">
          <button type="button" className="p-btn" onClick={closePanelFile}><ChevronLeftIcon size={12} /> 返回</button>
          <span className="p-path" title={viewing}>{viewing}</span>
          <span className="grow" />
          <button type="button" className="p-btn" disabled={fileText?.text == null} onClick={() => setEditing(viewing)}>编辑</button>
          <button type="button" className="p-btn" onClick={() => insertDraft(`@${viewing} `)} title="插入到输入框">@</button>
          <button type="button" className="p-btn" onClick={() => revealInFinder(viewing)} title={`在 ${FILE_MANAGER} 中显示`}>{FILE_MANAGER}</button>
          <button type="button" className="p-btn" onClick={() => void openDefault(viewing)} title="用系统默认的程序打开">默认程序</button>
          <button type="button" className="p-btn" onClick={() => openInEditor(viewing, 1)}>{EDITOR_NAME[editor] || editor}</button>
        </div>
        {fileText?.loading ? (
          <div className="p-empty">读取中…</div>
        ) : fileText?.err ? (
          <div className="p-err">{fileText.err}</div>
        ) : (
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

  const drafts = draftRels(root);
  const renderDir = (rel: string, depth: number): React.ReactNode => {
    if (dirErr[rel]) return <div key={`err-${rel}`} className="p-err" style={{ paddingLeft: 12 + depth * 14 }}>{dirErr[rel]}</div>;
    const list = entries[rel];
    if (!list) return <div key={`ld-${rel}`} className="p-muted" style={{ paddingLeft: 12 + depth * 14 }}>加载中…</div>;
    if (!list.length && depth === 0) return <div className="p-empty">文件夹为空。</div>;
    return list.map(([name, isDir]) => {
      const full = rel ? `${rel}/${name}` : name;
      const expanded = isDir && openDirs.has(full);
      const isTouched = touched.has(full);
      // 文件夹收着时也要看得出里面有没保存的修改
      const hasDraft = isDir ? !expanded && [...drafts].some((d) => d.startsWith(full + "/")) : drafts.has(full);
      return (
        <div key={full}>
          <div
            className={"p-trow" + (isDir ? " is-dir" : "") + (isTouched ? " is-touched" : "")}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={full}
            onClick={() => (isDir ? toggleDir(full) : openPanelFile(full))}
            onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ rel: full, isDir, x: e.clientX, y: e.clientY, open: true }); }}
          >
            <span className="p-caret">{isDir && <Caret open={expanded} />}</span>
            <FileKindIcon name={name} dir={isDir} />
            <span className="p-tname">{name}</span>
            {hasDraft && <span className="p-draft-tag" title="有没保存的修改">未保存</span>}
            {isTouched && <i className="p-dot" title="本次有改动" />}
          </div>
          {expanded && renderDir(full, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="p-files">
      <div className="p-toolbar">
        {head}
        <input type="search" className="p-find" value={find} placeholder="按文件名找" aria-label="按文件名找" spellCheck={false}
          onFocus={() => { if (!find) forgetFiles(root); }}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && find) { e.preventDefault(); e.stopPropagation(); setFind(""); } }} />
        <button type="button" className="ghost icon" onClick={() => { for (const d of openDirs) loadDir(d); }} title="刷新目录" aria-label="刷新目录"><RefreshIcon size={14} /></button>
        <button type="button" className="ghost icon" onClick={() => void revealInFinder("")} title={`在 ${FILE_MANAGER} 中显示`} aria-label={`在 ${FILE_MANAGER} 中显示`}><FolderOpenIcon size={14} /></button>
      </div>
      <div className="p-where" title={root}>{root}</div>
      <div className="p-tree">
        {!find.trim() ? renderDir("", 0) : !found ? <div className="p-muted p-where">正在找…</div> : !found.length ? <div className="p-empty">没有名字带「{find.trim()}」的文件。</div> : found.map((p) => {
          const name = baseName(p);
          return (
            <div key={p} className={"p-trow" + (touched.has(p) ? " is-touched" : "")} style={{ paddingLeft: 8 }} title={p} onClick={() => openPanelFile(p)}
              onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ rel: p, isDir: false, x: e.clientX, y: e.clientY, open: true }); }}>
              <FileKindIcon name={name} />
              <span className="p-tname">{name}</span>
              <span className="p-tdir">{p.slice(0, -name.length - 1)}</span>
            </div>
          );
        })}
      </div>
      <Popover open={!!ctxMenu?.open} onClose={() => setCtxMenu((m) => m && { ...m, open: false })}
        at={ctxMenu ? { x: ctxMenu.x, y: ctxMenu.y } : undefined} label="文件操作">
        {ctxMenu && (
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            {!ctxMenu.isDir && <PopItem onClick={() => { openInEditor(ctxMenu.rel, 1); setCtxMenu(null); }}>用 {EDITOR_NAME[editor] || editor} 打开</PopItem>}
            {!ctxMenu.isDir && <PopItem onClick={() => { void openDefault(ctxMenu.rel); setCtxMenu(null); }}>用默认程序打开</PopItem>}
            <PopItem onClick={() => { revealInFinder(ctxMenu.rel); setCtxMenu(null); }}>在 {FILE_MANAGER} 中显示</PopItem>
            <PopItem onClick={() => { navigator.clipboard.writeText(ctxMenu.rel).catch(() => {}); setCtxMenu(null); }}>复制相对路径</PopItem>
            <PopItem onClick={() => { insertDraft(`@${ctxMenu.rel} `); setCtxMenu(null); }}>加到输入框（@路径）</PopItem>
          </div>
        )}
      </Popover>
    </div>
  );
}

// ---- 命令输出与底部命令框 ----
function OutputTab({ items, root }: { items: ActivityRecord[]; root: string }) {
  const { runPanelShell } = useC2.getState();
  const [cmd, setCmd] = useState("");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  const runNow = async () => {
    const c = cmd.trim();
    if (!c || busy) return;
    setBusy(true);
    setCmd("");
    try { await runPanelShell(c); } finally { setBusy(false); }
  };

  return (
    <div className="p-output">
      <div className="p-stack p-output-list">
        {!items.length ? (
          <div className="p-empty">还没有命令执行记录。可以在下方直接运行一条命令。</div>
        ) : items.map((a, idx) => {
          const isOpen = opened[a.id] ?? idx === 0;
          let badge: React.ReactNode = "", cls = "good";
          if (!a.ok) { badge = "失败"; cls = "bad"; }
          else if (a.timed_out) { badge = "超时"; cls = "bad"; }
          else if (a.tool === "exec" && a.job != null) { badge = `后台 #${a.job}`; cls = "run"; }
          else if (a.running) { badge = "运行中"; cls = "run"; }
          else { badge = <>{a.code === 0 ? <CheckIcon size={12} /> : <CloseIcon size={12} />} {a.code}</>; cls = a.code === 0 ? "good" : "bad"; }
          const label = (a.tool === "job_output" ? `[#${a.job}] ` : a.tool === "local_shell" ? "$ " : "") + (a.command || a.tool);

          return (
            <div key={a.id} className={"p-card" + (!a.ok ? " is-err" : "")}>
              <div className="p-card-head" onClick={() => setOpened((m) => ({ ...m, [a.id]: !isOpen }))}>
                <span className="p-caret"><Caret open={isOpen} /></span>
                <code className="p-cmd" title={a.command || ""}>{label}</code>
                <span className={"p-badge " + cls}>{badge}</span>
                <span className="p-time">{clock(a.at)}</span>
              </div>
              {isOpen && (
                <div className="p-card-body">
                  {!a.ok ? (
                    <div className="p-err">{a.error || "执行失败"}</div>
                  ) : (
                    <pre className="p-out-pre">
                      {a.stdout || ""}
                      {a.stderr && <span className="stderr">{a.stderr}</span>}
                      {!a.stdout && !a.stderr && <span className="p-muted">（没有输出）</span>}
                      {a.truncated && <div className="p-diff-fold">⋯ 输出过长已截断 ⋯</div>}
                    </pre>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="p-cmdbar">
        <input
          type="text"
          value={cmd}
          disabled={!root || busy}
          placeholder={root ? `在 ${baseName(root)} 中运行命令…` : "先选一个项目文件夹"}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === "Enter") { e.preventDefault(); runNow(); } }}
        />
        <button type="button" className="p-btn primary" disabled={!root || busy || !cmd.trim()} onClick={runNow}>
          {busy ? "运行中…" : "运行"}
        </button>
      </div>
    </div>
  );
}

// ---- 会话详情（照 DSH session-panel 卡片堆叠） ----
const gitBranchCache = new Map<string, string>();

function DetailsTab({ root, changes }: { root: string; changes: ActivityRecord[] }) {
  const { current, sessions, stats, context, compactedFrom, cc } = useC2(useShallow((s) => ({
    current: s.current, sessions: s.sessions, stats: s.stats, context: s.context, compactedFrom: s.compactedFrom, cc: s.ccValues,
  })));
  const { openPanelFile } = useC2.getState();
  const [branch, setBranch] = useState(() => (root ? gitBranchCache.get(root) || "" : ""));
  const [foldStats, setFoldStats] = useState(true);
  const [foldUsage, setFoldUsage] = useState(true);

  useEffect(() => {
    if (!root) { setBranch(""); return; }
    if (gitBranchCache.has(root)) { setBranch(gitBranchCache.get(root)!); return; }
    let dead = false;
    native.runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, timeoutMs: 6000 })
      .then((r) => {
        const b = r.code === 0 ? r.stdout.trim() : "";
        gitBranchCache.set(root, b);
        if (!dead) setBranch(b);
      }).catch(() => {});
    return () => { dead = true; };
  }, [root]);

  const curSession = sessions.find((c) => c.id === current);
  const ctxVal = context || stats.context;
  const scale = contextScale(ctxVal, cc);

  const totalIn = stats.input + stats.cacheRead + stats.cacheWrite;
  const cacheHit = totalIn > 0 ? Math.round((stats.cacheRead / totalIn) * 100) + "%" : "—";
  const outputs = useMemo(() => {
    const map = new Map<string, { path: string; count: number; undone: boolean }>();
    for (const a of changes) {
      if (!a.ok || !a.path) continue;
      const prev = map.get(a.path);
      if (prev) { prev.count++; prev.undone = prev.undone && !!a.undone; }
      else map.set(a.path, { path: a.path, count: 1, undone: !!a.undone });
    }
    return [...map.values()];
  }, [changes]);

  return (
    <div className="p-details">
      {/* 环境 */}
      <section className="sp-sec">
        <div className="sp-head"><h2>环境</h2></div>
        <div className="sp-rows">
          <div className="sp-row"><span className="sp-k">设备</span><span className="sp-v">{curSession?.device || "本机"}</span></div>
          <div className="sp-row"><span className="sp-k">项目</span><span className="sp-v" title={root}>{root ? baseName(root) : "未选择"}</span></div>
          {branch && <div className="sp-row"><span className="sp-k">分支</span><span className="sp-v mono">{branch}</span></div>}
        </div>
      </section>

      {/* 上下文 */}
      <section className="sp-sec">
        <div className="sp-head">
          <h2>上下文</h2>
          {compactedFrom !== null ? <span className="sp-reading">已压缩</span> : ctxVal > 0 && <span className="sp-reading">已用 {scale.pct}%</span>}
        </div>
        {compactedFrom !== null ? (
          <div className="sp-ctx">
            <div className="sp-row"><span className="sp-k">压缩前</span><span className="sp-v mono">{tk(compactedFrom)}</span></div>
            <div className="sp-row"><span className="sp-k">压缩后</span><span className="sp-v">这一轮结束后更新</span></div>
          </div>
        ) : ctxVal > 0 ? (
          <div className="sp-ctx">
            <div className="sp-bar"><i style={{ width: `${scale.pct}%`, background: scale.color }} /></div>
            <div className="sp-row"><span className="sp-k">当前占用</span><span className="sp-v mono">{tk(ctxVal)} / {tk(scale.limit)}</span></div>
            <div className="sp-row" title={scale.note}><span className="sp-k">{scale.leftLabel}</span><span className="sp-v mono">{tk(scale.left)}</span></div>
          </div>
        ) : (
          <div className="sp-note">暂无上下文数据</div>
        )}
      </section>

      {/* 会话统计（默认折叠） */}
      <section className="sp-sec">
        <button type="button" className="sp-head clickable" onClick={() => setFoldStats(!foldStats)}>
          <h2>会话统计 <span className="sp-chev"><Caret open={!foldStats} /></span></h2>
          {foldStats && <span className="sp-reading">{stats.turns} 回合 · {stats.steps} 步</span>}
        </button>
        {!foldStats && (
          <div className="sp-rows">
            <div className="sp-row"><span className="sp-k">回合</span><span className="sp-v mono">{stats.turns}</span></div>
            <div className="sp-row"><span className="sp-k">工具步骤</span><span className="sp-v mono">{stats.steps}</span></div>
            <div className="sp-row"><span className="sp-k">子任务</span><span className="sp-v mono">{stats.agents}</span></div>
            <div className="sp-row"><span className="sp-k">请求数</span><span className="sp-v mono">{stats.requests}</span></div>
            <div className="sp-row"><span className="sp-k">累计用时</span><span className="sp-v mono">{stats.ms ? dur(stats.ms) : "—"}</span></div>
            {timeRows(stats, current).map((r) => <div key={r.k} className="sp-row" title={r.tip}><span className="sp-k">{r.k}</span><span className="sp-v mono">{r.v}</span></div>)}
          </div>
        )}
      </section>

      {/* Token 用量（默认折叠） */}
      <section className="sp-sec">
        <button type="button" className="sp-head clickable" onClick={() => setFoldUsage(!foldUsage)}>
          <h2>Token 用量 <span className="sp-chev"><Caret open={!foldUsage} /></span></h2>
          {foldUsage && <span className="sp-reading">{usd(stats.costUsd)} · 命中 {cacheHit}</span>}
        </button>
        {!foldUsage && (
          <div className="sp-rows">
            {tokenRows(stats).map((r) => <div key={r.k} className="sp-row" title={r.tip}><span className="sp-k">{r.k}</span><span className="sp-v mono">{r.v}</span></div>)}
            <div className="sp-row"><span className="sp-k">费用</span><span className="sp-v mono">{usd(stats.costUsd)}</span></div>
          </div>
        )}
      </section>

      {/* 产出 */}
      <section className="sp-sec">
        <div className="sp-head">
          <h2>产出</h2>
          {outputs.length > 0 && <span className="sp-reading">{outputs.length} 个文件</span>}
        </div>
        {outputs.length ? (
          <div className="sp-rows">
            {outputs.map((o) => (
              <button key={o.path} type="button" className={"sp-file" + (o.undone ? " is-undone" : "")}
                onClick={() => openPanelFile(o.path)} title={o.path}>
                <span className="p-tname">{o.path}</span>
                <span className="sp-v mono">{o.undone ? "已撤销" : `${o.count} 次`}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="sp-note">本次还没有改过文件</div>
        )}
      </section>
    </div>
  );
}

// ---- 后台任务窗格（能力 D：汇总当前对话子任务 + 后台命令作业） ----
function TasksTab({ outputs }: { outputs: ActivityRecord[] }) {
  const items = useC2((s) => s.items);

  const agents = useMemo(() => {
    const out: { id: string; desc: string; running: boolean; err: boolean; logCount: number; lastText: string }[] = [];
    for (const it of items) {
      if (it.k !== "steps") continue;
      for (const st of it.steps) {
        if (st.k === "agent") {
          const last = st.log[st.log.length - 1]?.text || "";
          out.push({
            id: st.id,
            desc: st.desc || "子任务",
            running: !!st.running,
            err: !!st.err,
            logCount: st.log.length,
            lastText: last.slice(0, 140),
          });
        }
      }
    }
    return out.reverse();
  }, [items]);

  const bgJobs = useMemo(
    () => outputs.filter((a) => a.job != null || a.running),
    [outputs],
  );

  if (!agents.length && !bgJobs.length) {
    return <div className="p-empty">当前没有运行中或历史子任务与后台命令。</div>;
  }

  return (
    <div className="p-stack">
      {agents.length > 0 && (
        <section className="sp-sec">
          <div className="sp-head">
            <h2>子任务</h2>
            <span className="sp-reading">{agents.filter((a) => a.running).length} 运行中 / {agents.length}</span>
          </div>
          <div className="sp-rows">
            {agents.map((a) => (
              <div key={a.id} className="p-task-row">
                <div className="p-task-top">
                  <span className="p-task-title">{a.desc}</span>
                  <span className={"p-badge " + (a.running ? "run" : a.err ? "bad" : "good")}>
                    {a.running ? "运行中" : a.err ? "出错" : "完成"}
                  </span>
                </div>
                {a.lastText && <div className="p-task-sub">{a.lastText}</div>}
              </div>
            ))}
          </div>
        </section>
      )}
      {bgJobs.length > 0 && (
        <section className="sp-sec">
          <div className="sp-head">
            <h2>后台命令</h2>
            <span className="sp-reading">{bgJobs.length} 条</span>
          </div>
          <div className="sp-rows">
            {bgJobs.map((j) => (
              <div key={j.id} className="p-task-row">
                <div className="p-task-top">
                  <code className="p-cmd">{j.job != null ? `#${j.job} ` : ""}{j.command || j.tool}</code>
                  <span className={"p-badge " + (j.running ? "run" : j.ok ? "good" : "bad")}>
                    {j.running ? "运行中" : j.ok ? "已结束" : "失败"}
                  </span>
                </div>
                {(j.stdout || j.stderr) && (
                  <pre className="p-out-pre">{(j.stdout || j.stderr || "").slice(-400)}</pre>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ---- 面板数据（侧栏和弹出窗口共用） ----
function countLiveAgents(items: ReturnType<typeof useC2.getState>["items"]): number {
  let n = 0;
  for (const it of items) {
    if (it.k !== "steps" || it.closed) continue;
    for (const st of it.steps) if (st.k === "agent" && st.running) n++;
  }
  return n;
}

function usePanelData() {
  // 只取运行中子任务数（标量）而不是整条 items：流式输出逐字更新时不会连带重绘右侧面板
  const s = useC2(useShallow((st) => ({
    activities: st.activities,
    liveAgents: countLiveAgents(st.items),
    root: folderOf(st),
    cloud: convCloud(st) && !!st.current,
    /** 终端：还没开始的新对话选了云端，也开云端的 */
    cloudTerm: convCloud(st),
  })));
  const cloudRecs = useCloudRecords(s.cloud);
  const here = useMemo(() => {
    if (!s.root) return [];
    return s.activities.filter((a) => !a.root || a.root === s.root);
  }, [s.activities, s.root]);

  const changes = useMemo(() => here.filter(isChangeRecord).reverse(), [here]);
  const outputs = useMemo(() => here.filter((a) => !isChangeRecord(a)).reverse(), [here]);
  const touched = useMemo(() => new Set(changes.filter((a) => a.ok && !a.undone && a.path).map((a) => a.path!)), [changes]);
  const liveTasks = useMemo(
    () => outputs.reduce((n, a) => n + (a.running ? 1 : 0), 0) + s.liveAgents,
    [outputs, s.liveAgents],
  );
  return { root: s.root, changes, outputs, touched, liveTasks, cloud: s.cloud, cloudTerm: s.cloudTerm, cloudRecs };
}

/** 文件页：开了云端就多一个「本机 | 云端」开关（记在 prefs.filesPlace，没动过时跟着当前对话）。 */
function FilesPage({ d }: { d: ReturnType<typeof usePanelData> }) {
  const on = useC2(cloudOn);
  const inCloud = useC2((st) => (st.prefs.filesPlace ? st.prefs.filesPlace === "cloud" : convCloud(st)));
  if (!on) return <FilesTab root={d.root} touched={d.touched} />;
  const head = (
    <Segments<"pc" | "cloud">
      small
      label="看哪里的文件"
      value={inCloud ? "cloud" : "pc"}
      onChange={(v) => void useC2.getState().setLocalPref("filesPlace", v)}
      options={[{ value: "pc", label: "本机" }, { value: "cloud", label: "云端" }]}
    />
  );
  return inCloud ? <CloudFilesTab head={head} /> : <FilesTab root={d.root} touched={d.touched} head={head} />;
}

function TabBody({ tab, d }: { tab: PanelTab; d: ReturnType<typeof usePanelData> }) {
  switch (tab) {
    case "changes": return d.cloud ? <CloudChangesTab all={d.cloudRecs} /> : <ChangesTab items={d.changes} root={d.root} />;
    case "files": return <FilesPage d={d} />;
    case "output": return d.cloud ? <CloudOutputTab all={d.cloudRecs} /> : <OutputTab items={d.outputs} root={d.root} />;
    case "terminal": return <Suspense fallback={<div className="p-empty">加载终端…</div>}>{d.cloudTerm ? <CloudTerminalTab /> : <TerminalTab root={d.root} />}</Suspense>;
    // 侧栏里的预览不走这里（RightPanel 里常驻），这里只有弹出窗口用
    case "preview": return <Suspense fallback={<div className="p-empty">加载预览…</div>}><PreviewTab root={d.root} outputs={d.outputs} popout /></Suspense>;
    case "artifacts": return <Suspense fallback={<div className="p-empty">加载成品…</div>}><ArtifactsTab /></Suspense>;
    case "tasks": return <TasksTab outputs={d.outputs} />;
    case "details": return <DetailsTab root={d.root} changes={d.changes} />;
  }
}

/** 弹出窗口里的整页：只放一个面板，标题条上有「收回到侧栏」。数据全部来自主窗口推送（popout.ts）。 */
export function PopoutPanel({ tab }: { tab: PanelTab }) {
  const d = usePanelData();
  useEffect(() => {
    document.title = `Urd Desktop · ${PANEL_TITLES[tab]}`;
    const onKey = (e: KeyboardEvent) => {
      // Windows 上是 Ctrl+W；终端里的 Ctrl+W 归 shell（删一个词）
      const mod = IS_WIN ? e.ctrlKey && !e.metaKey && tab !== "terminal" : e.metaKey && !e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") { e.preventDefault(); void closeSelf(); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [tab]);
  return (
    <div className="popout-page">
      <header className="popout-head">
        <strong>{PANEL_TITLES[tab]}</strong>
        <span className="p-muted popout-root" title={d.root}>{d.root ? baseName(d.root) : "没有项目文件夹"}</span>
        <span className="grow" />
        <button type="button" className="p-btn" onClick={() => void closeSelf()} title={keys("关掉这个窗口，面板回到主窗口右侧（Cmd+W）")}>收回到侧栏</button>
      </header>
      <div className="rpanel-body popout-body">
        <TabBody tab={tab} d={d} />
      </div>
    </div>
  );
}

// ---- 标签条 ----
const TAB_ICON: Record<PanelTab, Icon> = {
  changes: DiffIcon, files: FilesIcon, output: OutputIcon, terminal: TerminalIcon, preview: GlobeIcon, artifacts: PackageIcon, tasks: AgentIcon, details: InfoIcon,
};
const TAB_DESC: Record<PanelTab, string> = {
  changes: "Claude 改过的文件，能看差别和撤销", files: "项目文件夹里的文件", output: "Claude 跑过的命令", terminal: "在项目文件夹里开终端",
  preview: "打开本机的网页应用", artifacts: "Claude 做好的页面和图", tasks: "子任务和后台命令", details: "用量、用时和产出",
};
const count = (n: number) => (n > 0 ? <em className="p-tab-n">{n > 99 ? "99+" : n}</em> : null);

/** 开着的标签，右边「+」里是没开的。放不下时横着滚，选中的总在看得见的地方。 */
function PanelTabs({ cur, tabs, fresh }: { cur: PanelTab | null; tabs: PanelTab[]; fresh: Partial<Record<PanelTab, number>> }) {
  const { setPanelTab, closePanelTab } = useC2.getState();
  const box = useRef<HTMLDivElement>(null), more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const rest = PANEL_TABS.filter((t) => !tabs.includes(t));
  const focusCur = () => requestAnimationFrame(() => (box.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? more.current)?.focus());
  useEffect(() => {
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [cur, tabs]);
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(cur!), n = tabs.length;
    const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); setPanelTab(tabs[to]); focusCur(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); closePanelTab(cur!); focusCur(); }
  };
  return (
    <div className="ptabs">
      <div ref={box} className="term-tabs" role="tablist" aria-label="面板标签">
        {tabs.map((t) => (
          <div key={t} className="term-chip" role="presentation" data-on={t === cur || undefined}>
            <button type="button" role="tab" aria-selected={t === cur} tabIndex={t === cur ? 0 : -1} className="term-chip-main"
              onClick={() => setPanelTab(t)} onKeyDown={onKey}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
              onAuxClick={(e) => { if (e.button === 1) closePanelTab(t); }}>
              <span className="term-chip-label">{PANEL_TITLES[t]}</span>{count(fresh[t] ?? 0)}
            </button>
            <button type="button" tabIndex={-1} className="term-chip-x" aria-label={`关闭${PANEL_TITLES[t]}`} title="关闭" onClick={() => closePanelTab(t)}><CloseIcon size={12} /></button>
          </div>
        ))}
      </div>
      {rest.length > 0 && (
        <>
          <button ref={more} type="button" className="ghost icon term-add" title="打开其他标签" aria-label="打开其他标签" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <PlusIcon size={14} />{count(rest.reduce((n, t) => n + (fresh[t] ?? 0), 0))}
          </button>
          <Popover open={open} onClose={() => setOpen(false)} anchor={more} side="below-left" label="打开其他标签">
            <div role="menu" className="pop-body" onKeyDown={menuKeys}>
              {rest.map((t) => {
                const I = TAB_ICON[t];
                return <PopItem key={t} icon={<I />} title={TAB_DESC[t]} onClick={() => { setOpen(false); setPanelTab(t); }}>{PANEL_TITLES[t]}{count(fresh[t] ?? 0)}</PopItem>;
              })}
            </div>
          </Popover>
        </>
      )}
    </div>
  );
}

/** 标签全关掉以后 */
function PanelStart() {
  return (
    <div className="p-start">
      {(["files", "terminal", "preview", "artifacts"] as const).map((t) => {
        const I = TAB_ICON[t];
        return (
          <button key={t} type="button" onClick={() => useC2.getState().setPanelTab(t)}>
            <I /><b>{PANEL_TITLES[t]}</b><span>{TAB_DESC[t]}</span>
          </button>
        );
      })}
    </div>
  );
}

// ---- 右侧面板主组件 ----
export function RightPanel() {
  const open = useC2((st) => st.panelOpen);
  const presence = usePresence(open, "--side-exit", 180);
  if (!presence.mounted) return null;
  return <RightPanelInner open={open} anim={presence.anim} closing={presence.closing} />;
}

function RightPanelInner({ open, anim, closing }: { open: boolean; anim: boolean; closing: boolean }) {
  const s = useC2(useShallow((st) => ({
    tab: st.panelTabs.includes(st.panelTab) ? st.panelTab : null, tabs: st.panelTabs, width: st.panelWidth, unseen: st.unseen,
  })));
  const { setPanel, setPanelWidth } = useC2.getState();
  const drag = useRef<[number, number] | null>(null);
  const d = usePanelData();
  const popped = usePopouts();
  const [canPop, setCanPop] = useState(false);
  useEffect(() => { void popoutSupported().then(setCanPop); }, []);
  // 预览第一次打开以后就一直挂着，切到别的标签只是隐藏：iframe 一卸载页面状态就没了。
  // 关掉「预览」标签或者收起整个侧栏才会卸载（里面开着的页面和地址记着，再打开时重新加载）。
  const [pvSeen, setPvSeen] = useState(false);
  const pvOpen = s.tabs.includes("preview");
  useEffect(() => { if (open && s.tab === "preview") setPvSeen(true); }, [open, s.tab]);

  const away = s.tab && popped[s.tab] != null;

  return (
    <aside
      className="rpanel"
      style={{ width: s.width, "--rp-w": `${s.width}px` } as React.CSSProperties}
      aria-label="工作区侧栏"
      data-anim={anim || undefined}
      data-closing={closing || undefined}
      inert={closing || undefined}
    >
      <div
        className="pgrip"
        onMouseDown={(e) => {
          e.preventDefault();
          drag.current = [e.clientX, s.width];
          const move = (ev: MouseEvent) => {
            if (!drag.current) return;
            setPanelWidth(drag.current[1] + (drag.current[0] - ev.clientX));
          };
          const up = () => { drag.current = null; removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
          addEventListener("mousemove", move);
          addEventListener("mouseup", up);
        }}
      />
      <header className="rpanel-head">
        <PanelTabs cur={s.tab} tabs={s.tabs} fresh={{ ...s.unseen, tasks: d.liveTasks }} />
        <span className="rpanel-acts">
          {canPop && s.tab && POPPABLE.has(s.tab) && !away && !(d.cloudTerm && s.tab === "terminal") && (
            <button type="button" className="ghost icon" onClick={() => void popOut(s.tab!)}
              title={`把「${PANEL_TITLES[s.tab]}」弹出成独立窗口`} aria-label={`弹出${PANEL_TITLES[s.tab]}`}><ExternalIcon size={14} /></button>
          )}
          <button type="button" className="ghost icon" onClick={() => setPanel(false)} title={keys("收起侧栏（Cmd+J）")} aria-label="收起侧栏"><CloseIcon /></button>
        </span>
      </header>
      <div className="rpanel-body">
        {!s.tab ? <PanelStart /> : away ? (
          <div className="p-empty">
            「{PANEL_TITLES[s.tab]}」已在独立窗口中打开。<br />
            <button type="button" className="p-btn popout-dock" onClick={() => dock(s.tab!)}>收回到侧栏</button>
          </div>
        ) : s.tab !== "preview" ? <TabBody tab={s.tab} d={d} /> : null}
        {((pvSeen && pvOpen) || s.tab === "preview") && popped.preview == null && (
          <Suspense fallback={s.tab === "preview" ? <div className="p-empty">加载预览…</div> : null}>
            <PreviewTab root={d.root} outputs={d.outputs} shown={s.tab === "preview"} />
          </Suspense>
        )}
      </div>
    </aside>
  );
}
