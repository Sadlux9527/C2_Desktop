// 回答末尾的一行「改了 5 个文件 +120 −34」，点开是清单，点文件去改动页看这一轮的差别。
import { useEffect, useRef, useState } from "react";
import type { ActivityRecord } from "../activity";
import { splitMessage } from "../attach/format";
import { convCloud, folderOf, useC2 } from "../store";
import { KIND, editsIn, filesFromEdits, markDoubt, ranOthers, type ShownFile, type TurnFound, type TurnSpan } from "../turn-files";
import { DOUBT, Delta } from "./Delta";
import { Caret } from "./icons";

/** 一次最多列这么多，剩下的去改动页看 */
const LIST_MAX = 100;
const NONE: ActivityRecord[] = [];

// 滚到看得见才去比快照：长对话里有几百轮
const waiting = new WeakMap<Element, () => void>();
let io: IntersectionObserver | undefined;
function whenSeen(el: Element, fn: () => void) {
  io ??= new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { io!.unobserve(e.target); waiting.get(e.target)?.(); waiting.delete(e.target); }
  });
  waiting.set(el, fn);
  io.observe(el);
  return () => { io!.unobserve(el); waiting.delete(el); };
}

function useTurn(session: string, { user, prevAt, nextAt }: TurnSpan, seen: boolean): (TurnFound & { folder: string }) | null {
  const folder = useC2(folderOf), cloud = useC2(convCloud), rev = useC2((s) => s.turnRev);
  const saving = useC2((s) => nextAt === undefined && !!s.turnSaving[session]);
  /** undefined 还不知道；null 没有快照，从编辑记录凑 */
  const [snap, setSnap] = useState<TurnFound | null>();
  const go = seen && !!folder && !cloud && !saving;
  useEffect(() => {
    if (!go) return;
    let on = true;
    void import("../rewind").then((rw) => rw.turnChanges({ folder, session, atMs: user.at * 1000, mark: user.mark, near: [prevAt, nextAt].filter((x) => x !== undefined).map((x) => x * 1000), rev })).catch(() => null).then((r) => {
      if (!on) return;
      if (!r) { setSnap(null); return; }
      const { files, startMs, endMs, from, to } = r, st = useC2.getState();
      setSnap({ files: markDoubt(files, st.activities, { folder, session, startMs, endMs }, ranOthers(st.items, user)), range: { from, to }, startMs, endMs });
    });
    return () => { on = false; };
  }, [go, folder, session, user, prevAt, nextAt, rev]);
  // 没有快照的才跟着编辑记录变
  const acts = useC2((s) => (go && snap === null ? s.activities : NONE));
  if (!go || snap === undefined) return null;
  if (snap) return { ...snap, folder };
  const span = { folder, session, startMs: user.at * 1000 - 1000, endMs: nextAt ? nextAt * 1000 - 1000 : Number.MAX_SAFE_INTEGER };
  return { files: filesFromEdits(editsIn(acts, span), folder), ...span };
}

export function TurnFiles({ session, span }: { session: string; span: TurnSpan }) {
  const box = useRef<HTMLDivElement>(null); // 自己没有框（display: contents），看上一层
  const [seen, setSeen] = useState(false), [open, setOpen] = useState(false);
  useEffect(() => whenSeen(box.current!.parentElement!, () => setSeen(true)), []);
  const found = useTurn(session, span, seen);
  const files = found?.files ?? [];
  const sum = (i: 0 | 1) => files.reduce((n, f) => n + (f.lines?.[i] ?? 0), 0);

  const showChanges = (f: ShownFile) => {
    const ask = splitMessage(span.user.text).rest.trim().split("\n")[0].slice(0, 80) || "这条消息";
    useC2.getState().showTurn({ ...found!, session, title: ask, open: f.path, seq: Date.now() });
  };
  const show = (f: ShownFile) => {
    // 图片、PDF 这类没法逐行比的，直接看文件
    if (found!.range && !f.lines && f.status !== "D") { void useC2.getState().openPanelFile(f.path); return; }
    showChanges(f);
  };
  return (
    <div className="turn-files" ref={box}>
      {files.length > 0 && (
        <button type="button" className="turn-files-sum" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Caret open={open} />改了 {files.length} 个文件<Delta added={sum(0)} removed={sum(1)} />
        </button>
      )}
      {open && files.length > 0 && (
        <div className="turn-files-list">
          {files.slice(0, LIST_MAX).map((f) => (
            <button type="button" key={f.path} onClick={() => show(f)} title={f.path}>
              <span className="p-path">{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</span>
              <span className="p-kind">{KIND[f.status]}</span>
              {f.lines && <Delta added={f.lines[0]} removed={f.lines[1]} />}
              {f.doubt && <span className="p-muted">{DOUBT}</span>}
            </button>
          ))}
          {files.length > LIST_MAX && <button type="button" onClick={() => showChanges(files[LIST_MAX])}>还有 {files.length - LIST_MAX} 个，去改动页看</button>}
          {!found!.range && <p className="p-muted">这一轮没有文件快照，只列了 Claude 直接编辑的，不含命令改的。</p>}
        </div>
      )}
    </div>
  );
}
