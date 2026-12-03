// Cmd+K 全局搜索面板（照 DSH search.css：760px 顶部浮卡、17px 无边框输入、分类滑块、键盘导航、全文检索）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { customCommands, type Custom } from "../cli";
import { baseName, keys } from "../paths";
import { folderOf, useC2, type SearchTab } from "../store";
import { useUiPrefs } from "../ui-prefs";
import { Segments } from "./ui";

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  sub?: string;
  badge?: string;
  kbd?: string;
  run: () => void;
}

const relTime = (sec: number) => {
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - sec));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
};

export function SearchPalette() {
  const s = useC2(useShallow((st) => ({
    open: st.searchOpen,
    tab: st.searchTab,
    sessions: st.sessions,
    hits: st.hits,
    folders: st.prefs.folders,
    snippets: st.prefs.snippets,
    where: folderOf(st),
    current: st.current,
  })));
  const viewMode = useUiPrefs((u) => u.viewMode);
  const toggleViewMode = useUiPrefs.getState().toggleViewMode;
  const {
    closeSearch, openSearch, open, newChat, search, setPick, insertDraft,
    openSettings, togglePanel, setShortcutsOpen, exportChat, createWorktree,
  } = useC2.getState();

  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [cmds, setCmds] = useState<Custom[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!s.open) return;
    setQ("");
    setIdx(0);
    search("");
    requestAnimationFrame(() => inputRef.current?.focus());
    if (s.where) {
      customCommands(s.where).then(setCmds).catch(() => setCmds([]));
    } else {
      setCmds([]);
    }
  }, [s.open, s.where, search]);

  useEffect(() => {
    if (!s.open) return;
    search(q);
    setIdx(0);
  }, [q, s.open, search]);

  const items = useMemo<PaletteItem[]>(() => {
    const kw = q.trim().toLowerCase();
    const match = (a: string, b = "") => !kw || a.toLowerCase().includes(kw) || b.toLowerCase().includes(kw);
    const out: PaletteItem[] = [];

    if (s.tab === "all" || s.tab === "sessions") {
      const sorted = [...s.sessions].sort((a, b) => Number(!!b.running) - Number(!!a.running) || b.updated_at - a.updated_at);
      for (const c of sorted) {
        const title = c.title || "（无标题）";
        const hit = s.hits[c.id];
        if (!kw || title.toLowerCase().includes(kw) || hit || (c.folder || "").toLowerCase().includes(kw)) {
          out.push({
            id: `sess:${c.id}`,
            group: "对话",
            title,
            sub: hit || (c.folder ? baseName(c.folder) : undefined),
            badge: c.running ? "运行中" : c.archived ? "已归档" : relTime(c.updated_at),
            run: () => { closeSearch(); open(c.id); },
          });
        }
      }
    }

    if (s.tab === "all" || s.tab === "folders") {
      for (const f of s.folders) {
        if (match(baseName(f), f)) {
          out.push({
            id: `dir:${f}`,
            group: "项目文件夹",
            title: baseName(f),
            sub: f,
            badge: f === s.where ? "当前" : "新对话",
            run: () => { closeSearch(); setPick({ folder: f }); newChat(); },
          });
        }
      }
      if (s.where && match("新建 Git Worktree", "worktree")) {
        out.push({
          id: "act:wt",
          group: "项目文件夹",
          title: `为 ${baseName(s.where)} 新建 Git Worktree`,
          sub: "在独立分支工作树里开启新对话",
          run: () => { closeSearch(); createWorktree(s.where); },
        });
      }
    }

    if (s.tab === "all" || s.tab === "skills") {
      for (const c of cmds) {
        if (match("/" + c.name, c.desc)) {
          out.push({
            id: `cmd:${c.kind}:${c.name}`,
            group: "技能与项目命令",
            title: "/" + c.name,
            sub: c.desc || (c.kind === "skill" ? "项目技能" : "项目命令"),
            badge: c.kind === "skill" ? "技能" : "命令",
            run: () => { closeSearch(); insertDraft(`/${c.name} `); },
          });
        }
      }
      for (const sn of s.snippets) {
        if (match(";" + sn.n, sn.v)) {
          out.push({
            id: `snip:${sn.n}`,
            group: "技能与项目命令",
            title: `;${sn.n}`,
            sub: sn.v.replace(/\s+/g, " ").slice(0, 80),
            badge: "片段",
            run: () => { closeSearch(); insertDraft(sn.v); },
          });
        }
      }
    }

    if (s.tab === "all" || s.tab === "actions") {
      const actions: PaletteItem[] = [
        { id: "a:new", group: "快捷操作", title: "开始新对话", kbd: "⌘N", run: () => { closeSearch(); newChat(); } },
        { id: "a:view", group: "快捷操作", title: viewMode === "chat" ? "切换到「轨迹」详细视图" : "切换到「对话」精简视图", kbd: "⌃O", run: () => { closeSearch(); toggleViewMode(); } },
        { id: "a:panel", group: "快捷操作", title: "打开 / 收起右侧工作区面板", kbd: "⌘J", run: () => { closeSearch(); togglePanel(); } },
        { id: "a:settings", group: "快捷操作", title: "打开设置中心", kbd: "⌘,", run: () => { closeSearch(); openSettings("general"); } },
        { id: "a:appear", group: "快捷操作", title: "外观、配色与字体设置", run: () => { closeSearch(); openSettings("appearance"); } },
        { id: "a:mcp", group: "快捷操作", title: "管理 MCP 扩展 (/mcp)", run: () => { closeSearch(); openSettings("mcp"); } },
        { id: "a:memory", group: "快捷操作", title: "编辑长期指令 CLAUDE.md (/memory)", run: () => { closeSearch(); openSettings("instructions"); } },
        { id: "a:cost", group: "快捷操作", title: "查看账号与用量 (/cost)", run: () => { closeSearch(); openSettings("account"); } },
        { id: "a:keys", group: "快捷操作", title: "查看全部键盘快捷键", kbd: "⌘/", run: () => { closeSearch(); setShortcutsOpen(true); } },
      ];
      if (s.current) {
        actions.push({ id: "a:exp", group: "快捷操作", title: "导出当前对话为 Markdown", run: () => { closeSearch(); exportChat("md"); } });
      }
      for (const a of actions) {
        if (match(a.title, a.sub || a.kbd || "")) out.push(a);
      }
    }

    return out.slice(0, 60);
  }, [q, s.tab, s.sessions, s.hits, s.folders, s.where, s.snippets, s.current, viewMode, cmds, closeSearch, open, newChat, setPick, insertDraft, openSettings, togglePanel, toggleViewMode, setShortcutsOpen, exportChat, createWorktree]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${idx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  if (!s.open) return null;

  const safeIdx = items.length ? Math.min(idx, items.length - 1) : 0;

  return (
    <div className="spal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeSearch(); }}>
      <div className="spal-dialog" role="dialog" aria-modal="true" aria-label="全局搜索">
        <div className="spal-head">
          <svg className="spal-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            ref={inputRef}
            className="spal-input"
            value={q}
            placeholder="搜索对话、项目文件夹、技能或快捷操作…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
              else if (e.key === "ArrowDown" && items.length) { e.preventDefault(); setIdx((safeIdx + 1) % items.length); }
              else if (e.key === "ArrowUp" && items.length) { e.preventDefault(); setIdx((safeIdx - 1 + items.length) % items.length); }
              else if (e.key === "Enter" && items[safeIdx]) { e.preventDefault(); items[safeIdx].run(); }
            }}
          />
          <button type="button" className="spal-close" onClick={closeSearch} aria-label="关闭搜索">×</button>
        </div>

        <div className="spal-filters">
          <Segments<SearchTab>
            small
            label="搜索分类"
            value={s.tab}
            onChange={(t) => { openSearch(t); setIdx(0); }}
            options={[
              { value: "all", label: "全部" },
              { value: "sessions", label: "对话" },
              { value: "folders", label: "文件夹" },
              { value: "skills", label: "技能" },
              { value: "actions", label: "快捷操作" },
            ]}
          />
        </div>

        <div className="spal-list" ref={listRef} role="listbox">
          {!items.length ? (
            <div className="spal-empty">没有匹配结果</div>
          ) : (
            items.map((it, i) => {
              const showHead = i === 0 || items[i - 1].group !== it.group;
              return (
                <div key={it.id}>
                  {showHead && <div className="spal-group">{it.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === safeIdx}
                    data-idx={i}
                    className={"spal-row" + (i === safeIdx ? " cur" : "")}
                    onMouseEnter={() => setIdx(i)}
                    onClick={it.run}
                  >
                    <div className="spal-row-copy">
                      <span className="spal-row-title">{it.title}</span>
                      {it.sub && <span className="spal-row-sub">{it.sub}</span>}
                    </div>
                    {it.badge && <span className="spal-badge">{it.badge}</span>}
                    {it.kbd && <kbd className="spal-kbd">{keys(it.kbd)}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="spal-foot">
          <span>↑↓ 选择</span>
          <span>↵ 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
