// 侧栏（DSH 第 3 批：可定制快捷入口、Cmd+K 搜索、运行中置顶与三态动效、按日期/文件夹分组、活跃/归档/全部切换）。左缘悬停预览已去掉：浮出的侧栏会盖住顶栏的展开按钮。
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { KernelKey } from "../kernels";
import { useShallow } from "zustand/react/shallow";
import { isEmbedded } from "../bridge";
import { prefetchPage } from "../history-cache";
import { useProject } from "../project/store";
import {
  cloudOn,
  folderOf,
  liveQuota,
  sessionInCloud,
  useC2,
  type RunningStyle,
  type Session,
  type SidebarFilter,
  type SidebarGroup,
} from "../store";
import { PALETTES, applyTheme, loadTheme, type Appearance, type Motion } from "../theme";
import { Popover, PopItem, Segments, ask, askText, menuKeys, tell } from "./ui";
import { LimitResets, LocalIcon, MoveItem, ShareItem, askRemove } from "./Cloud";
import { unreadOf, useBilling } from "../cloud/billing";
import { paceText } from "../cloud/resets";
import { copyLocalPath, revealLocal } from "../localpath";
import { FILE_MANAGER, baseName as lastName, keys } from "../paths";

const DAY = 86400;
function groupOf(t: number, t0: number) {
  return t >= t0 ? "今天" : t >= t0 - DAY ? "昨天" : t >= t0 - 7 * DAY ? "7 天内" : t >= t0 - 30 * DAY ? "30 天内" : "更早";
}
const baseName = (p?: string) => (p ? lastName(p) : "未关联文件夹");

type EntryId = "search" | "skills" | "shortcuts" | "project";
const ENTRIES_KEY = "c2-refresh-side-entries";
function loadEntries(): Record<EntryId, boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(ENTRIES_KEY) || "{}");
    return { search: raw.search !== false, skills: raw.skills !== false, shortcuts: raw.shortcuts === true, project: raw.project !== false };
  } catch {
    return { search: true, skills: true, shortcuts: false, project: true };
  }
}

/** 每组先显示几条，多的收在「显示更多」里（12-02：对话多了全展开太占地方） */
const GROUP_PREVIEW = 5;

/** 项目在侧栏里显示的名字（「重命名」只改显示，不动文件夹）：完整路径 → 名字 */
const ALIAS_KEY = "c2-refresh-folder-alias";
function loadAlias(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(ALIAS_KEY) || "{}") || {}; } catch { return {}; }
}

/** 按文件夹分组时收起了哪些组（存组名） */
const FOLD_KEY = "c2-refresh-side-folded";
/** 按文件夹分组时云端对话那一组的键（不会和文件夹名撞上） */
const CLOUD_GROUP = "\u0001cloud";
function loadFolded(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || "[]")); } catch { return new Set(); }
}

export function Sidebar({
  width,
  onResize,
  closing = false,
  anim = false,
}: {
  width: number;
  onResize: (w: number) => void;
  /** 正在收起：留在 DOM 里播退场，不可交互 */
  closing?: boolean;
  /** 用户开关过（首屏挂载不播入场） */
  anim?: boolean;
}) {
  const {
    sessions, current, sidebarGroup, sidebarFilter, runningStyle,
  } = useC2(useShallow((s) => ({
    sessions: s.sessions, current: s.current, sidebarGroup: s.sidebarGroup, sidebarFilter: s.sidebarFilter, runningStyle: s.runningStyle,
  })));
  const cloud = useC2(cloudOn);
  const {
    open, newChat, rename, archive, remove,
    setSidebarGroup, setSidebarFilter, setRunningStyle,
    openSearch, setShortcutsOpen,
  } = useC2.getState();
  const curFolder = useC2(folderOf);

  const [menu, setMenu] = useState<{ c: Session; x: number; y: number; open: boolean } | null>(null);
  /** 项目组头的 ⋯ 菜单 */
  const [pmenu, setPmenu] = useState<{ g: string; path: string; x: number; y: number; open: boolean } | null>(null);
  const [alias, setAlias] = useState<Record<string, string>>(loadAlias);
  const [optsOpen, setOptsOpen] = useState(false);
  const [entries, setEntries] = useState<Record<EntryId, boolean>>(loadEntries);
  const [folded, setFolded] = useState<Set<string>>(loadFolded);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleExpand = (key: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  /** 组里只显示前 GROUP_PREVIEW 条（当前对话在后面也留着），末尾一个小按钮展开 / 收起 */
  const limited = (key: string, list: Session[]) => {
    const extra = list.length - GROUP_PREVIEW;
    if (extra <= 1) return list.map(row);   // 只多一条就不折了
    const open = expanded.has(key);
    const shown = open ? list : list.filter((c, i) => i < GROUP_PREVIEW || c.id === current);
    const hiddenN = list.length - shown.length;
    return (
      <>
        {shown.map(row)}
        <button type="button" className="conv-more" aria-expanded={open} onClick={() => toggleExpand(key)}>
          {open ? "收起" : `显示更多（${hiddenN}）`}
        </button>
      </>
    );
  };
  const optsBtn = useRef<HTMLButtonElement>(null);

  const toggleFold = (g: string) => {
    const next = new Set(folded);
    if (next.has(g)) next.delete(g); else next.add(g);
    setFolded(next);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...next])); } catch { /* */ }
  };

  const toggleEntry = (id: EntryId) => {
    const next = { ...entries, [id]: !entries[id] };
    setEntries(next);
    try { localStorage.setItem(ENTRIES_KEY, JSON.stringify(next)); } catch { /* */ }
  };

  const { runningList, groups, groupPath, projects, arcCount } = useMemo(() => {
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const t0 = day0.getTime() / 1000;
    const arcCount = sessions.filter((c) => c.archived).length;
    const visible = sessions.filter((c) => {
      if (sidebarFilter === "active") return !c.archived;
      if (sidebarFilter === "archived") return !!c.archived;
      return true;
    });

    const regular = visible.filter((c) => !c.project_id).sort((a, b) => b.updated_at - a.updated_at);
    const runningList = sidebarFilter !== "archived" ? regular.filter((c) => c.running) : [];
    const rest = sidebarFilter !== "archived" ? regular.filter((c) => !c.running) : regular;

    const groups = new Map<string, Session[]>();
    const groupPath = new Map<string, string>(); // 按文件夹分组时，组名对应的完整路径（给「资料」按钮用）
    // 开了云端时，按文件夹分组把云端对话放进最前面的「云端」组（原版 projOf）；它们不在本机文件夹里
    const st = useC2.getState();
    const byPlace = sidebarGroup === "folder" && cloud;
    if (byPlace && rest.some((c) => sessionInCloud(st, c))) groups.set(CLOUD_GROUP, []);
    for (const c of rest) {
      const g = byPlace && sessionInCloud(st, c) ? CLOUD_GROUP
        : sidebarGroup === "folder" ? baseName(c.folder) : groupOf(c.updated_at, t0);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(c);
      if (sidebarGroup === "folder" && c.folder && !groupPath.has(g)) groupPath.set(g, c.folder);
    }

    const projects = new Map<string, Session[]>();
    for (const c of visible.filter((c) => c.project_id)) {
      const k = c.project || c.project_id!;
      if (!projects.has(k)) projects.set(k, []);
      projects.get(k)!.push(c);
    }
    return { runningList, groups, groupPath, projects, arcCount };
  }, [sessions, sidebarFilter, sidebarGroup, cloud]);

  /** 组头的「+」：底栏文件夹切到这个项目，开一个空白新对话，光标放进输入框 */
  const newChatIn = (folder: string) => {
    useC2.getState().setPick({ folder });
    newChat();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".input-box textarea")?.focus());
  };

  const closePmenu = () => setPmenu((m) => m && { ...m, open: false });
  const saveAlias = (next: Record<string, string>) => {
    setAlias(next);
    try { localStorage.setItem(ALIAS_KEY, JSON.stringify(next)); } catch { /* */ }
  };
  const inFolder = (path: string) => sessions.filter((c) => !c.project_id && c.folder === path);
  const renameProject = async (path: string, shown: string) => {
    closePmenu();
    const n = (await askText({ title: "重命名项目", value: shown, ok: "保存" }))?.trim();
    if (n === undefined) return;
    const next = { ...alias };
    // 改回文件夹原名或清空，就是不要别名了
    if (!n || n === baseName(path)) delete next[path]; else next[path] = n;
    saveAlias(next);
  };
  const archiveProject = (path: string, on: boolean) => {
    closePmenu();
    for (const c of inFolder(path)) if (!c.local && !!c.archived !== on) archive(c.id, on); // 本机的先送回云端才能归档
  };
  const deleteProject = async (path: string, shown: string) => {
    closePmenu();
    const all = inFolder(path);
    const busy = all.filter((c) => c.running);
    const doomed = all.filter((c) => !c.running);
    if (!doomed.length) return tell({ title: "没有可删的对话", body: busy.length ? "这个项目里的对话都在运行，先停止再删。" : "" });
    const ok = await ask({
      title: `删除工作区「${shown}」？`,
      body: `会删掉这个项目的 ${doomed.length} 个对话（含已归档的${doomed.some((c) => c.local) ? `和 ${doomed.filter((c) => c.local).length} 个只保存在这台电脑上的` : ""}），聊天记录无法恢复。` +
        (busy.length ? `${busy.length} 个正在运行的会留下。` : "") +
        `文件夹 ${path} 和里面的文件不动。`,
      ok: "删除",
      danger: true,
    });
    if (!ok) return;
    for (const c of doomed) remove(c.id);
    if (!busy.length && alias[path]) { const next = { ...alias }; delete next[path]; saveAlias(next); }
  };

  const closeMenu = () => setMenu((m) => m && { ...m, open: false });
  const doRename = async (c: Session) => {
    closeMenu();
    const n = (await askText({ title: "重命名对话", value: c.title || "", ok: "保存" }))?.trim();
    if (n && n !== c.title) rename(c.id, n);
  };
  const doRemove = async (c: Session) => {
    closeMenu();
    if (c.running) return tell({ title: "这个对话正在运行", body: "先停止再删除。" });
    if (await askRemove(c)) remove(c.id);
  };

  const moving = useC2((s) => s.convMove?.id);
  const row = (c: Session) => {
    const isCur = c.id === current;
    const shimmerTitle = !!c.running && runningStyle === "shimmer" && !isCur;
    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        aria-current={isCur || undefined}
        className={"conv" + (isCur ? " cur" : "") + (c.archived ? " is-arc" : "") + (shimmerTitle ? " is-shimmer" : "")}
        onPointerDown={() => prefetchPage(c.id)}
        onClick={() => open(c.id)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(c.id); } }}
        onContextMenu={(e) => { if (c.project_id) return; e.preventDefault(); setMenu({ c, x: e.clientX, y: e.clientY, open: true }); }}
        title={[c.local && "保存在这台电脑上", c.folder && lastName(c.folder), new Date(c.updated_at * 1000).toLocaleString()].filter(Boolean).join(" · ")}
      >
        <span className="t">{c.title || "（无标题）"}</span>
        {moving === c.id ? <span className="run-ring" aria-label="正在搬运" /> : c.local && <LocalIcon />}
        {c.running && runningStyle === "breathe" && <span className="run" aria-label="运行中" />}
        {c.running && runningStyle === "ring" && <span className="run-ring" aria-label="运行中" />}
        {!c.project_id && (
          <button
            type="button"
            className="more"
            aria-label="更多"
            onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ c, x: r.left, y: r.bottom, open: true }); }}
          >
            ⋯
          </button>
        )}
      </div>
    );
  };

  return (
    <aside
      className="side"
      style={{ width, "--side-w": `${width}px` } as React.CSSProperties}
      data-anim={anim || undefined}
      data-closing={closing || undefined}
      inert={closing || undefined}
    >
      <div className="side-top">
        {/* DSH sidebar.css：星芒 + Claude 字标，都是 18px 高的蒙版，颜色取正文色 */}
        <div className="brand" role="img" aria-label="Claude">
          <span className="brand-mark" />
          <span className="brand-word" />
        </div>
        <button type="button" className="newchat" onClick={newChat} title={keys("新对话（Cmd+N）")}>
          <span className="plus">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M7 2.5v9M2.5 7h9" />
            </svg>
          </span>
          <span className="nav-label">新对话</span>
          <kbd className="nav-kbd">{keys("⌘N")}</kbd>
        </button>

        {entries.search && (
          <button type="button" className="side-nav" onClick={() => openSearch("all")} title={keys("全局搜索对话、文件夹与技能（Cmd+K）")}>
            <svg className="ni ni-search" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" />
            </svg>
            <span className="nav-label">搜索</span>
            <kbd className="nav-kbd">{keys("⌘K")}</kbd>
          </button>
        )}

        {entries.skills && (
          <button type="button" className="side-nav" onClick={() => openSearch("skills")} title="浏览命令、技能与常用片段">
            <svg className="ni ni-bolt" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 2 4 9h4l-1 5 5-7H8l1-5Z" />
            </svg>
            <span className="nav-label">技能与命令</span>
          </button>
        )}

        {entries.shortcuts && (
          <button type="button" className="side-nav" onClick={() => setShortcutsOpen(true)} title={keys("查看全部键盘快捷键（Cmd+/）")}>
            <svg className="ni ni-keys" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="1.75" y="3.5" width="12.5" height="9" rx="1.75" />
              <path d="M4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.5h6" />
            </svg>
            <span className="nav-label">快捷键</span>
            <kbd className="nav-kbd">{keys("⌘/")}</kbd>
          </button>
        )}

        {entries.project && curFolder && (
          <button type="button" className="side-nav" onClick={() => useProject.getState().openPage(curFolder)} title={`「${baseName(curFolder)}」的固定资料、约定、记住的决定和设计规范`}>
            <svg className="ni ni-folder" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
              <path d="M5.5 9h5M5.5 11h3" />
            </svg>
            <span className="nav-label">项目资料</span>
          </button>
        )}
      </div>

      <div className="side-list-head">
        <div className="side-pills" role="tablist" aria-label="会话筛选">
          {([
            ["active", "活跃"],
            ["archived", arcCount ? `归档 ${arcCount}` : "归档"],
            ["all", "全部"],
          ] as [SidebarFilter, string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={sidebarFilter === id}
              className={"side-pill" + (sidebarFilter === id ? " on" : "")}
              onClick={() => setSidebarFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          ref={optsBtn}
          type="button"
          className={"side-opt-btn" + (optsOpen ? " on" : "")}
          aria-haspopup="menu"
          aria-expanded={optsOpen}
          title="分组方式、运行动效与侧栏入口"
          onClick={() => setOptsOpen(!optsOpen)}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
          </svg>
        </button>
        <Popover open={optsOpen} onClose={() => setOptsOpen(false)} anchor={optsBtn} side="below-left" label="侧栏视图选项">
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <div className="pop-label">会话分组</div>
            {([["date", "按时间分组"], ["folder", "按项目文件夹分组"]] as [SidebarGroup, string][]).map(([g, label]) => (
              <PopItem key={g} tick={sidebarGroup === g} onClick={() => setSidebarGroup(g)}>{label}</PopItem>
            ))}
            <div className="pop-sep" role="separator" />
            <div className="pop-label">进行中动效</div>
            {([
              ["breathe", "呼吸圆点"],
              ["shimmer", "标题扫光"],
              ["ring", "细环转圈"],
            ] as [RunningStyle, string][]).map(([st, label]) => (
              <PopItem key={st} tick={runningStyle === st} onClick={() => setRunningStyle(st)}>{label}</PopItem>
            ))}
            <div className="pop-sep" role="separator" />
            <div className="pop-label">编辑侧栏入口</div>
            <PopItem tick={entries.search} onClick={() => toggleEntry("search")}>{keys("搜索（⌘K）")}</PopItem>
            <PopItem tick={entries.skills} onClick={() => toggleEntry("skills")}>技能与命令</PopItem>
            <PopItem tick={entries.shortcuts} onClick={() => toggleEntry("shortcuts")}>{keys("快捷键总表（⌘/）")}</PopItem>
            <PopItem tick={entries.project} onClick={() => toggleEntry("project")}>项目资料</PopItem>
          </div>
        </Popover>
      </div>

      <div className="convs">
        {runningList.length > 0 && (
          <section className="active-shelf">
            <div className="day">运行中 · {runningList.length}</div>
            {runningList.map(row)}
          </section>
        )}
        {[...groups].map(([g, list]) => {
          if (sidebarGroup !== "folder") {
            return <section key={g}><div className="day">{g}</div>{limited("d:" + g, list)}</section>;
          }
          // 按文件夹分组：组头是能收起的一行（箭头 + 文件夹名），组里的对话缩进到和文件夹名对齐；
          // 收起后当前对话仍然留在组里，不会找不到
          const isFolded = folded.has(g);
          const shown = isFolded ? list.filter((c) => c.id === current) : list;
          const path = g === CLOUD_GROUP ? undefined : groupPath.get(g);
          const name = g === CLOUD_GROUP ? "云端" : (path && alias[path]) || g;
          const menuOn = !!pmenu?.open && pmenu.g === g;
          return (
            <section key={g} className="grp-folder" data-folded={isFolded || undefined}>
              <div className="day day-folder" data-menu={menuOn || undefined}>
                <button type="button" className="day-toggle" aria-expanded={!isFolded} onClick={() => toggleFold(g)} title={path || g}>
                  <svg className="day-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 4l4 4-4 4" />
                  </svg>
                  <span className="day-name">{name}</span>
                  <span className="day-count">{list.length}</span>
                </button>
                {path && (
                  <button type="button" className="day-act day-icon" aria-haspopup="menu" aria-expanded={menuOn} title="项目操作" aria-label={`${name} 的项目操作`}
                    onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPmenu(menuOn ? null : { g, path, x: r.left, y: r.bottom + 4, open: true }); }}>
                    <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
                      <circle cx="3.5" cy="8" r="1.15" /><circle cx="8" cy="8" r="1.15" /><circle cx="12.5" cy="8" r="1.15" />
                    </svg>
                  </button>
                )}
                {path && (
                  <button type="button" className="day-act day-icon" onClick={() => newChatIn(path)} title={`在「${name}」里新建对话`} aria-label={`在 ${name} 里新建对话`}>
                    {/* DSH / 官方：带加号的对话气泡 */}
                    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M8 2.25a5.75 5.75 0 1 1-2.9 10.72l-2.6.78.78-2.6A5.75 5.75 0 0 1 8 2.25Z" />
                      <path d="M8 5.75v4.5M5.75 8h4.5" />
                    </svg>
                  </button>
                )}
              </div>
              {isFolded ? shown.map(row) : limited("f:" + g, list)}
            </section>
          );
        })}
        {!runningList.length && !groups.size && !projects.size && (
          <div className="hint">{sidebarFilter === "archived" ? "还没有已归档的对话" : "还没有对话"}</div>
        )}
        {[...projects].map(([p, list]) => (
          <section key={p}><div className="day">★ {p}</div>{limited("p:" + p, list)}</section>
        ))}
      </div>

      <Footer />

      <Popover open={!!menu?.open} onClose={closeMenu} at={menu ? { x: menu.x, y: menu.y } : undefined} label="对话菜单">
        {menu && (
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <PopItem onClick={() => { useC2.getState().openSplit(menu.c.id); closeMenu(); }}>在分屏右侧打开</PopItem>
            {!menu.c.local && <PopItem onClick={() => doRename(menu.c)}>重命名…</PopItem>}
            {!menu.c.local && <PopItem onClick={() => { archive(menu.c.id, !menu.c.archived); closeMenu(); }}>{menu.c.archived ? "移出归档" : "归档"}</PopItem>}
            <ShareItem c={menu.c} onDone={closeMenu} />
            <MoveItem c={menu.c} onDone={closeMenu} />
            <div className="pop-sep" role="separator" />
            <PopItem danger onClick={() => doRemove(menu.c)}>删除…</PopItem>
          </div>
        )}
      </Popover>
      <Popover open={!!pmenu?.open} onClose={closePmenu} at={pmenu ? { x: pmenu.x, y: pmenu.y } : undefined} label="项目菜单">
        {pmenu && (() => {
          const { path } = pmenu;
          const shown = alias[path] || baseName(path);
          const all = inFolder(path);
          const live = all.filter((c) => !c.archived).length;
          return (
            <div role="menu" className="pop-body" onKeyDown={menuKeys}>
              <PopItem icon={<><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" /><path d="M5.5 9h5M5.5 11h3" /></>}
                onClick={() => { closePmenu(); useProject.getState().openPage(path); }}>项目资料</PopItem>
              <PopItem icon={<><path d="M13 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1H7" /><path d="m11.5 2.5 2 2L8 10H6V8Z" /></>}
                onClick={() => renameProject(path, shown)}>重命名</PopItem>
              <PopItem icon={<><path d="M2 12.5V4a1 1 0 0 1 1-1h3l1.5 1.5H12a1 1 0 0 1 1 1V7" /><path d="M2 12.5 3.8 8a1 1 0 0 1 .93-.63H14l-1.9 4.9a1 1 0 0 1-.93.63H2Z" /></>}
                onClick={() => { closePmenu(); void revealLocal(path); }}>在 {FILE_MANAGER} 中显示</PopItem>
              <PopItem icon={<><rect x="5" y="5" width="8.5" height="8.5" rx="1.5" /><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" /></>}
                desc={path} onClick={() => { closePmenu(); copyLocalPath(path); }}>复制路径</PopItem>
              <div className="pop-sep" role="separator" />
              {live > 0 ? (
                <PopItem icon={<><rect x="2" y="3" width="12" height="3" rx="1" /><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" /></>}
                  onClick={() => archiveProject(path, true)}>归档全部对话（{live}）</PopItem>
              ) : (
                <PopItem icon={<><rect x="2" y="3" width="12" height="3" rx="1" /><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M8 12V8.5M6.5 10 8 8.5 9.5 10" /></>}
                  onClick={() => archiveProject(path, false)}>全部移出归档</PopItem>
              )}
              <div className="pop-sep" role="separator" />
              <PopItem danger icon={<><path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4 4.5l.6 8.6a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.6" /><path d="M6.75 7v4.5M9.25 7v4.5" /></>}
                onClick={() => deleteProject(path, shown)}>删除工作区</PopItem>
            </div>
          );
        })()}
      </Popover>
      <Grip width={width} onResize={onResize} />
    </aside>
  );
}

function Grip({ width, onResize }: { width: number; onResize: (w: number) => void }) {
  const start = useRef<[number, number] | null>(null);
  return (
    <div className="grip" onMouseDown={(e) => {
      e.preventDefault(); start.current = [e.clientX, width];
      const move = (ev: MouseEvent) => { if (start.current) onResize(Math.max(200, Math.min(440, start.current[1] + ev.clientX - start.current[0]))); };
      const up = () => { start.current = null; removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
      addEventListener("mousemove", move); addEventListener("mouseup", up);
    }} />
  );
}

/** C2 Cloud 内核的账号标记 */
function CloudMark() {
  return (
    <svg className="acct-cloud" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" role="img" aria-label="Cloud">
      <path d="M4.6 12.5h7a2.6 2.6 0 0 0 .3-5.2A3.9 3.9 0 0 0 4.4 6.6a3 3 0 0 0 .2 5.9z" />
    </svg>
  );
}

function AccountMenu({ label, row }: { label: string; row: React.RefObject<HTMLDivElement | null> }) {
  const { accounts, active, running, conn, switchJob, c2, kernel, others } = useC2(useShallow((s) => ({
    accounts: s.prefs.accounts,
    active: s.prefs.active,
    running: s.sessions.reduce((n, c) => n + (c.running ? 1 : 0), 0),
    conn: s.conn,
    switchJob: s.switchJob,
    c2: s.c2,
    kernel: s.kernel,
    others: s.otherAccounts,
  })));
  const { switchAccount, switchKernel } = useC2.getState();
  // 本内核的账号在前，另一个内核的跟在后面；C2 Cloud 的账号带云朵
  const rows: { id: string; name: string; kernel: KernelKey | null; other: boolean }[] = [
    ...accounts.map((a) => ({ ...a, kernel, other: false })),
    ...others.map((a) => ({ id: a.id, name: a.name, kernel: a.kernel, other: true })),
  ];
  const keyOf = (r: { id: string; other: boolean }) => (r.other ? "k:" : "") + r.id;
  const untested = !!c2 && !c2.tested;
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // 点了别的账号后在同一张卡片里确认：那一行右边出「取消 / 切换」，说明加在卡片顶上。
  // 卡片在按钮上方、底边不动，顶上多出来的内容只会往上长，点过的那一行停在鼠标底下。
  const [confirm, setConfirm] = useState<{ id: string; name: string; other: boolean } | null>(null);
  const go = useRef<HTMLButtonElement>(null);
  const busy = conn === "switching" || (!!switchJob && switchJob.ok === undefined);
  const close = () => { setOpen(false); setConfirm(null); };
  useEffect(() => { if (confirm) go.current?.focus(); }, [confirm]);
  const doSwitch = (r: { id: string; other: boolean }) => {
    close();
    const o = r.other ? others.find((a) => a.id === r.id) : null;
    (o ? switchKernel(o) : switchAccount(r.id)).catch(() => {});
  };
  const otherName = kernel === "cloud" ? "C2" : "C2 Cloud";
  return (
    <>
      <button ref={btn} type="button" className="name acct" aria-haspopup="menu" aria-expanded={open} disabled={busy || rows.length === 0}
        onClick={(e) => {
          const next = !open; setOpen(next); setConfirm(null);
          if (next && kernel) void import("../kernels").then(async (k) => useC2.setState({ otherAccounts: await k.otherAccounts() }));
          if (next && e.detail === 0) requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
        }}
        title={rows.length > 1 ? "切换账号" : "账号"}>
        <span>{label}</span>
        <svg className="acct-chev" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 4.75 6 7.25l2.5-2.5" />
        </svg>
      </button>
      <Popover open={open} onClose={close} anchor={btn} fit={row} side="above-left" className="acctpop" label="切换账号">
        <div ref={list} role="menu" className="pop-body" onKeyDown={menuKeys}>
          {confirm && <>
            <div className="acct-confirm" role="status">
              <p className="acct-confirm-title">切换到“{confirm.name}”？</p>
              <p className="acct-confirm-body">{confirm.other
                ? `这个账号在 ${otherName} 里。会把 ${otherName} 叫到前面（没开就打开），当前窗口藏起来，两边的对话都照常跑。`
                : isEmbedded ? "会断开当前账号，马上切过去，不重启 C2。" : "C2 会退出再重新打开，几秒钟。"}</p>
              {running > 0 && !confirm.other && <p className="acct-confirm-body warn">有 {running} 个对话在运行，切换后它们连不上这台电脑（跑命令、读写文件会失败）。</p>}
            </div>
            <div className="pop-sep" role="separator" />
          </>}
          {rows.map((a, i) => {
            const cur = !a.other && a.id === active;
            const label = <>{a.name}{a.kernel === "cloud" && <CloudMark />}</>;
            const sep = a.other && i > 0 && !rows[i - 1].other ? <div className="pop-sep" role="separator" /> : null;
            if (confirm && keyOf(confirm) === keyOf(a)) return (
              <Fragment key={keyOf(a)}>{sep}
                <div className="pop-item acct-pending">
                  <span className="pop-text">{label}</span>
                  <button type="button" className="acct-btn ghost" onClick={() => setConfirm(null)}>取消</button>
                  <button ref={go} type="button" className="acct-btn primary" onClick={() => doSwitch(a)}>切换</button>
                </div>
              </Fragment>
            );
            return (
              <Fragment key={keyOf(a)}>{sep}
                <PopItem tick={cur} disabled={!cur && !a.other && untested}
                  onClick={() => { if (cur) close(); else setConfirm({ id: a.id, name: a.name, other: a.other }); }}>{label}</PopItem>
              </Fragment>
            );
          })}
          <div className="pop-sep" role="separator" />
          <PopItem onClick={() => { close(); useC2.getState().openSettings("account"); }}>账号与用量…</PopItem>
          <PopItem onClick={() => { close(); useC2.getState().openSettings("general"); }}>设置中心…</PopItem>
          {untested && <><div className="pop-sep" role="separator" /><p className="pop-note">C2 {c2!.version} 还没核对过，先按顶部提示核对再切换</p></>}
        </div>
      </Popover>
    </>
  );
}

function SwitchNote() {
  const switchJob = useC2((s) => s.switchJob);
  const { dismissSwitch } = useC2.getState();
  if (!switchJob) return null;
  const failed = switchJob.ok === false;
  return (
    <div className={"switchnote" + (failed ? " bad" : "")} role="status">
      <span>{switchJob.ok === undefined ? `切换到 ${switchJob.name || "…"}：${switchJob.detail}…` : failed ? `没有切换：${switchJob.detail}` : switchJob.detail}</span>
      {switchJob.ok !== undefined && <button type="button" onClick={dismissSwitch} aria-label="关闭">×</button>}
    </div>
  );
}

const DOT_TITLE: Partial<Record<string, string>> = {
  connecting: "正在连接 C2",
  switching: "正在切换账号",
  restarting: "正在重启 C2",
  window_closed: "C2 窗口被关了，发不了消息",
  c2_not_running: "C2 没有在运行",
  disconnected: "没连上 C2",
};

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 额度重置时间：一天内写「X 小时 Y 分后重置」，再远写「周四 09:00 重置」。 */
function resetText(resetsAt: number, now: number) {
  if (!resetsAt) return "";
  const at = resetsAt * 1000;
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 0) return "即将重置";
  if (min < 60) return `${min} 分后重置`;
  if (min < 24 * 60) { const h = Math.floor(min / 60), m = min % 60; return `${h} 小时${m ? ` ${m} 分` : ""}后重置`; }
  const d = new Date(at);
  return `${WEEKDAY[d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} 重置`;
}

function Footer() {
  const { member, usage, conn, status } = useC2(useShallow((s) => ({
    member: s.member, usage: s.usage, conn: s.conn, status: s.status,
  })));
  const unread = useBilling(unreadOf); // 支持工单的新回复（只有 Cloud 账号才会有）
  const [theme, setTheme] = useState(loadTheme);
  const [openLook, setOpenLook] = useState(false);
  const lookBtn = useRef<HTMLButtonElement>(null);
  const whoRow = useRef<HTMLDivElement>(null);
  useEffect(() => { applyTheme(theme, true); }, [theme]);

  const label: Record<string, string> = { five_hour: "5 小时", seven_day: "本周" };
  const online = conn === "ready" && status === "online";
  // 重置时间直接写在额度条下面，每分钟刷新一次，不再藏在悬停提示里
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(i); }, []);
  const quota = liveQuota(usage, now).filter((q) => label[q.name]);
  const cachedAt: number | undefined = usage?.cachedAt;
  return (
    <div className="side-foot">
      {quota.length === 0 && conn === "ready" && <div className="quota-empty">额度：发出一条消息后显示</div>}
      {quota.map((q) => (
        <div key={q.name} className="quota">
          <span id={`quota-${q.name}`}>{label[q.name]}</span>
          <div className="bar" role="progressbar" aria-labelledby={`quota-${q.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(q.utilization)}>
            <i style={{ width: `${Math.min(100, q.utilization)}%` }} className={q.utilization > 85 ? "hot" : ""} />
          </div>
          <span className="pct">{Math.round(q.utilization)}%</span>
          <span className="quota-reset">{q.reset ? "已重置" : resetText(q.resets_at, now)}</span>
          {q.name === "five_hour" && !q.reset && usage?.forecast ? (() => {
            const p = paceText(usage.forecast, now);
            return p ? <span className="quota-pace">{p}</span> : null;
          })() : null}
        </div>
      ))}
      <LimitResets compact />
      {quota.length > 0 && cachedAt && <div className="quota-empty" title="刷新后先显示上次记下的额度，发出消息后更新">截至 {new Date(cachedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}，发消息后更新</div>}
      <SwitchNote />
      <div className="who" ref={whoRow}>
        <span className={"dot " + (online ? "ok" : conn === "ready" || conn === "switching" || conn === "restarting" || conn === "window_closed" ? "warn" : "bad")} title={DOT_TITLE[conn] ?? `C2：${status || "?"}`} />
        <AccountMenu label={member || "…"} row={whoRow} />
        <button type="button" className="look" onClick={() => useC2.getState().openSettings("general")} aria-label="设置中心"
          title={keys(unread ? `设置中心（Cmd+,）：支持有 ${unread} 条新回复` : "设置中心（Cmd+,）")} aria-description={unread ? `支持有 ${unread} 条新回复` : undefined}>
          {unread > 0 && <i className="look-dot" aria-hidden="true" />}
          {/* 齿轮：轮廓参照 Lucide settings（ISC），线宽换算成和侧栏 16 格图标一致 */}
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <button ref={lookBtn} type="button" className="look" aria-expanded={openLook} onClick={() => setOpenLook(!openLook)} title="快速外观" aria-label="快速外观">
          {/* 对比圆：细圆圈 + 右半实心，和齿轮同线宽 */}
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
            <circle cx="8" cy="8" r="6.1" />
            <path d="M8 1.9a6.1 6.1 0 0 1 0 12.2z" fill="currentColor" stroke="none" />
          </svg>
        </button>
      </div>
      <Popover open={openLook} onClose={() => setOpenLook(false)} anchor={lookBtn} side="above" className="lookpop" label="外观">
        <div className="pop-label">外观</div>
        <Segments<Appearance> label="外观" value={theme.appearance} onChange={(a) => { const n = { ...theme, appearance: a }; setTheme(n); applyTheme(n, true); }}
          options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }]} />
        <div className="pop-label">配色</div>
        <div className="swatches" role="radiogroup" aria-label="配色">
          {PALETTES.map((p) => (
            <button key={p.id} role="radio" aria-checked={theme.palette === p.id} onClick={() => setTheme({ ...theme, palette: p.id })} title={p.name}>
              <i style={{ background: p.accent }} /><span>{p.name}</span>
            </button>
          ))}
        </div>
        <div className="pop-label">动效</div>
        <Segments<Motion> label="动效" value={theme.motion} onChange={(m) => setTheme({ ...theme, motion: m })}
          options={[{ value: "system", label: "随系统", title: "系统开了「减弱动态效果」就减弱" }, { value: "reduced", label: "减弱" }, { value: "always", label: "总是", title: "不管系统设置都播放" }]} />
      </Popover>
    </div>
  );
}
