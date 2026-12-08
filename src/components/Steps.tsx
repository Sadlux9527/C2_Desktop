// 一轮里的思考和工具调用（DSH 第 1 批：chat-fold 滑动门 + 1500ms 扫光 + chat-files 同文件合并 + 思考三种显示模式）。
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AgentIcon, ChevronRightIcon, FileEditIcon, FileIcon, GlobeIcon, McpIcon, PackageIcon, ScreenIcon, TerminalIcon, ThinkIcon, type Icon } from "./icons";
import { RollCount, Sweep } from "./Motion";
import type { Item, Step } from "../timeline";
import { toolKind, toolLine } from "../timeline";
import { useC2 } from "../store";
import { useUiPrefs, type ThinkMode } from "../ui-prefs";
import { md } from "../markdown";
import { cloudDownloadable, cloudKind, splitTitle, stepOutput, stepUnder, type CloudStep } from "../cloud/steps";
import { DiffView, DownloadButton } from "./Cloud";

export type { ThinkMode };

const secs = (ms: number) =>
  ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} 秒`;
const ICON: Record<string, Icon> = { read: FileIcon, edit: FileEditIcon, run: TerminalIcon, web: GlobeIcon, screen: ScreenIcon, mcp: McpIcon, other: PackageIcon, think: ThinkIcon, agent: AgentIcon };
const KindIcon = ({ kind }: { kind: string }) => { const I = ICON[kind] || PackageIcon; return <I size={13} />; };

type FileToolStep = Extract<Step, { k: "tool" }>;
type MergedEntry =
  | { kind: "single"; step: Step; key: string }
  | { kind: "files"; path: string; ops: FileToolStep[]; reads: number; edits: number; writes: number; live: boolean; err: boolean; key: string };

const filePathCache = new WeakMap<Step, string | null>();
function filePathOf(s: Step): string | null {
  if (filePathCache.has(s)) return filePathCache.get(s)!;
  let res: string | null = null;
  if (s.k === "tool" && /^fs_(read|edit|write)$/.test(s.name)) {
    const m = s.raw.match(/^[\w-]+\(([\s\S]*)\)$/);
    if (m) {
      try {
        const a = JSON.parse(m[1]);
        if (typeof a.path === "string" && a.path) res = a.path;
      } catch { /* ignore */ }
    }
  }
  filePathCache.set(s, res);
  return res;
}

/** 合并同组内对同一文件的多次 fs_read/fs_edit/fs_write 操作（照 DSH chat-files）。 */
function mergeFileSteps(steps: Step[]): MergedEntry[] {
  const out: MergedEntry[] = [];
  const fileIndex = new Map<string, number>();

  steps.forEach((s, i) => {
    const fp = filePathOf(s);
    if (!fp) {
      out.push({ kind: "single", step: s, key: `s-${i}` });
      return;
    }
    const ts = s as FileToolStep;
    const prevIdx = fileIndex.get(fp);
    if (prevIdx !== undefined) {
      const entry = out[prevIdx];
      if (entry.kind === "files") {
        entry.ops.push(ts);
        if (ts.name === "fs_read") entry.reads++;
        else if (ts.name === "fs_edit") entry.edits++;
        else entry.writes++;
        entry.live = entry.live || ts.live;
        entry.err = entry.err || ts.err;
        return;
      }
    }
    const idx = out.length;
    fileIndex.set(fp, idx);
    out.push({
      kind: "files",
      path: fp,
      ops: [ts],
      reads: ts.name === "fs_read" ? 1 : 0,
      edits: ts.name === "fs_edit" ? 1 : 0,
      writes: ts.name === "fs_write" ? 1 : 0,
      live: ts.live,
      err: ts.err,
      key: `f-${fp}`,
    });
  });

  // 仅出现 1 次的文件还原为单行，保持简洁
  return out.map((e) => (e.kind === "files" && e.ops.length === 1 ? { kind: "single", step: e.ops[0], key: e.key } : e));
}

export const Steps = memo(function Steps({ item }: { item: Extract<Item, { k: "steps" }> }) {
  const viewMode = useUiPrefs((s) => s.viewMode);
  const thinkMode = useUiPrefs((s) => s.thinkMode);
  const trace = viewMode === "trace";
  const [open, setOpen] = useState<boolean | null>(null);
  const n = item.steps.filter((s) => s.k !== "think").length;
  const isOpen = trace ? (open ?? true) : (open ?? !item.closed);
  const live = item.steps.find((s) => ("live" in s && s.live) || ((s.k === "agent" || s.k === "cc") && s.running));
  const summary = item.closed
    ? [item.ms ? `用时 ${secs(item.ms)}` : "", digest(item.steps)].filter(Boolean).join(" · ")
    : live ? lineOf(live) : `${n} 步`;
  const failed = item.closed ? item.steps.filter((s) => "err" in s && s.err).length : 0;

  const merged = useMemo(() => (trace ? item.steps.map((step, i) => ({ kind: "single" as const, step, key: `t-${i}` })) : mergeFileSteps(item.steps)), [item.steps, trace]);

  return (
    <div className={"steps" + (item.closed ? " closed" : " running") + (isOpen ? " open" : "") + (trace ? " is-trace" : "")}>
      <button type="button" className="steps-head" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <ChevronRightIcon size={12} className="chev" />
        <Sweep className="steps-sum" text={summary} on={!item.closed} />
        {failed > 0 && <span className="steps-err">· {failed} 步失败</span>}
      </button>
      <div className="steps-door" data-open={isOpen ? "1" : undefined}>
        <div className="steps-door-inner">
          {isOpen && (
            <div className="steps-list">
              {merged.map((entry) =>
                entry.kind === "files"
                  ? <MergedFileRow key={entry.key} entry={entry} />
                  : <StepRow key={entry.key} s={entry.step} thinkMode={thinkMode} forceOpen={trace} />,
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

// 收起后的一行摘要：「查看文件 3 次 · 运行 2 条命令 · 修改 1 处」
function digest(steps: Step[]) {
  const c: Record<string, number> = {};
  for (const s of steps) {
    const k = s.k === "tool" ? toolKind(s.name) : s.k === "cc" ? cloudKind(s.name) : s.k;
    c[k] = (c[k] || 0) + 1;
  }
  const parts: string[] = [];
  if (c.read) parts.push(`查看文件 ${c.read} 次`);
  if (c.edit) parts.push(`修改 ${c.edit} 处`);
  if (c.run) parts.push(`运行 ${c.run} 条命令`);
  if (c.web) parts.push(`网页 ${c.web} 步`);
  if (c.screen) parts.push(`看了 ${c.screen} 次屏幕`);
  if (c.mcp) parts.push(`MCP ${c.mcp} 次`);
  if (c.agent) parts.push(`${c.agent} 个子任务`);
  if (c.other) parts.push(`其他 ${c.other} 步`);
  if (!parts.length && c.think) parts.push("思考过程");
  return parts.join(" · ");
}

const lineCache = new WeakMap<Step, string>();
function lineOf(s: Step) {
  const hit = lineCache.get(s);
  if (hit !== undefined) return hit;
  const res = s.k === "think"
    ? "思考" + (s.text ? "：" + firstLine(s.text) : "…")
    : s.k === "tool"
      ? toolLine(s.raw)
      : s.k === "agent"
        ? `子任务：${s.desc}`
        : s.k === "cc"
          ? s.title
          : `搜索网页：${s.q}`;
  lineCache.set(s, res);
  return res;
}
const firstLine = (t: string) => (t.split("\n").map((l) => l.replace(/[*`#>]/g, "").trim()).find(Boolean) || "").slice(0, 120);
const errorLine = (s: FileToolStep) => s.err ? s.result.split("\n").find((l) => l.trim())?.trim() : undefined;

const MergedFileRow = memo(function MergedFileRow({ entry }: { entry: Extract<MergedEntry, { kind: "files" }> }) {
  const [open, setOpen] = useState(false);
  const verb = entry.edits || entry.writes
    ? (entry.reads ? "读写" : entry.edits ? "修改" : "写入")
    : "读取";
  const kind = entry.edits || entry.writes ? "edit" : "read";
  const error = !open && entry.err && entry.ops.map(errorLine).find(Boolean);
  const detail = [
    entry.reads ? `读 ${entry.reads}` : "",
    entry.edits ? `改 ${entry.edits}` : "",
    entry.writes ? `写 ${entry.writes}` : "",
  ].filter(Boolean).join(" / ");

  return (
    <div className={`step k-${kind} merged-file` + (entry.live ? " live" : "") + (entry.err ? " err" : "") + (open ? " open" : "")}>
      <button type="button" className="step-head" onClick={() => setOpen(!open)}>
        <span className="ic"><KindIcon kind={kind} /></span>
        <span className="line">
          {verb}{" "}
          <span
            className="file-link"
            title="在右侧文件面板查看"
            onClick={(e) => { e.stopPropagation(); useC2.getState().openPanelFile(entry.path); }}
          >
            {entry.path}
          </span>
        </span>
        <RollCount value={"×" + entry.ops.length} title={detail} />
      </button>
      {error && <div className="cc-under tool-error-line">{error}</div>}
      {open && (
        <div className="merged-sub">
          {entry.ops.map((op, i) => <StepRow key={i} s={op} thinkMode="collapsed" />)}
        </div>
      )}
    </div>
  );
});

// 渐进思考窗口：内容超出 4 行后往上推，始终露最新几行；推的过程走 CSS transition（500ms glide）
function ThinkWindow({ text, onOpen }: { text: string; onOpen: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLPreElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (box.current && body.current) setShift(Math.max(0, body.current.scrollHeight - box.current.clientHeight));
  }, [text]);
  return (
    <div className="think-window" ref={box} data-capped={shift > 0 ? "" : undefined} onClick={onOpen} title="点击展开全部思考内容">
      <pre className="think-body" ref={body} style={shift ? { transform: `translateY(${-shift}px)` } : undefined}>{text}</pre>
    </div>
  );
}

/** 云端容器里的一步：标题照 Claude Code（名字 + 参数），下面一两行摘要；点开看命令、改动和输出。
 *  路径是容器里的，不能进本机的文件面板，改过的文件能下载。 */
const CloudRow = memo(function CloudRow({ s, forceOpen }: { s: CloudStep; forceOpen: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? forceOpen;
  const [name, args] = splitTitle(s.title);
  const under = stepUnder(s);
  const out = stepOutput(s);
  const kind = cloudKind(s.name);
  const hasBody = !!s.command || s.new !== undefined || !!s.input || !!out;
  return (
    <div className={`step cc k-${kind}` + (s.running ? " live" : "") + (s.err ? " err" : "") + (isOpen && hasBody ? " open" : "")}>
      <div className="cc-row">
        <button type="button" className="step-head" aria-expanded={hasBody ? isOpen : undefined} onClick={() => hasBody && setOpen(!isOpen)}>
          <span className="ic"><KindIcon kind={kind} /></span>
          <span className="line" title={s.title}><b className="cc-name">{name}</b>{args}</span>
          {(s.added || s.removed) && (
            <span className="cc-count">{s.added ? <i className="plus">+{s.added}</i> : null}{s.removed ? <i className="minus">−{s.removed}</i> : null}</span>
          )}
        </button>
        {kind === "edit" && s.done && !s.err && cloudDownloadable(s.path) && <DownloadButton path={s.path!} small />}
      </div>
      {under && !(isOpen && out) && <div className="cc-under">{under}</div>}
      {isOpen && hasBody && (
        <div className="tool-body">
          {s.command && <pre className="args">$ {s.command}</pre>}
          {s.new !== undefined && <DiffView before={s.old ?? ""} after={s.new} />}
          {s.input && <pre className="args">{s.input}</pre>}
          {out && <pre className={"result" + (s.err ? " err" : "")}>{out}</pre>}
        </div>
      )}
    </div>
  );
});

const StepRow = memo(function StepRow({ s, thinkMode, forceOpen = false }: { s: Step; thinkMode: ThinkMode; forceOpen?: boolean }) {
  return s.k === "cc" ? <CloudRow s={s} forceOpen={forceOpen} /> : <DeskRow s={s} thinkMode={thinkMode} forceOpen={forceOpen} />;
});

/** 太长的先显示开头，免得一展开就卡 */
const RESULT_MAX = 20_000;
function ToolResult({ text, err }: { text: string; err?: boolean }) {
  const [all, setAll] = useState(false);
  const cut = !all && text.length > RESULT_MAX;
  return (
    <>
      <pre className={"result" + (err ? " err" : "")}>{cut ? text.slice(0, RESULT_MAX) : text}</pre>
      {cut && <button type="button" className="cloud-diff-more" onClick={() => setAll(true)}>后面还有 {(text.length - RESULT_MAX).toLocaleString()} 字，显示全部</button>}
    </>
  );
}

const DeskRow = memo(function DeskRow({ s, thinkMode, forceOpen }: { s: Exclude<Step, CloudStep>; thinkMode: ThinkMode; forceOpen: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? forceOpen;
  const kind = s.k === "tool" ? toolKind(s.name) : s.k === "think" ? "think" : s.k === "agent" ? "agent" : "web";
  const live = ("live" in s && s.live) || (s.k === "agent" && s.running);
  const err = (s.k === "tool" && s.err) || (s.k === "agent" && s.err);
  const hasBody = s.k !== "web";
  const fp = filePathOf(s);
  const error = !isOpen && s.k === "tool" && errorLine(s);

  // 思考三种模式：continuous 或轨迹模式持续展开；progressive 思考中显示 4 行渐隐窗口；collapsed 默认收起
  const showFullThink = s.k === "think" && (isOpen || thinkMode === "continuous");
  const showProgThink = s.k === "think" && !isOpen && thinkMode === "progressive" && live && !!s.text;

  return (
    <div className={`step k-${kind}` + (live ? " live" : "") + (err ? " err" : "") + (isOpen ? " open" : "")}>
      <button type="button" className="step-head" onClick={() => hasBody && setOpen(!isOpen)}>
        <span className="ic"><KindIcon kind={kind} /></span>
        <span className="line">
          {fp ? (
            <>
              {s.k === "tool" && s.name === "fs_read" ? "读取 " : s.k === "tool" && s.name === "fs_edit" ? "修改 " : "写入 "}
              <span
                className="file-link"
                title="在右侧文件面板查看"
                onClick={(e) => { e.stopPropagation(); useC2.getState().openPanelFile(fp); }}
              >
                {fp}
              </span>
            </>
          ) : lineOf(s)}
        </span>
      </button>
      {error && <div className="cc-under tool-error-line">{error}</div>}
      {showProgThink && (
        <ThinkWindow text={s.text} onOpen={() => setOpen(true)} />
      )}
      {showFullThink && <pre className="think-body">{s.text}</pre>}
      {isOpen && s.k === "tool" && (
        <div className="tool-body">
          <pre className="args">{s.raw}</pre>
          {s.result && <ToolResult text={s.result} err={s.err} />}
        </div>
      )}
      {s.k === "tool" && s.image && <img className="tool-img" src={s.image} alt="" />}
      {isOpen && s.k === "agent" && (
        <div className="agent-body">
          <pre className="args">{s.prompt}</pre>
          {s.log.map((l, i) => <div key={i} className={"prose " + (l.done ? "aresult" : "astep")} dangerouslySetInnerHTML={{ __html: md(l.text) }} />)}
        </div>
      )}
    </div>
  );
});
