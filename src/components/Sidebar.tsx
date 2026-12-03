// 侧栏（照 DSH：顶部快捷入口、工作区视图下拉 + 日期切换铃铛 + 分组/排序/筛选菜单 + 添加工作区、按工作区/工作区树/单列表/按日期展示、跨平台指针拖拽排序、行尾相对时间与状态点）。
// 树/排序纯逻辑在 src/sidebar/tree.ts，底栏在 SidebarFooter.tsx，窄轨在 SidebarRail.tsx，UI 偏好在 src/ui-prefs.ts。
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { prefetchPage } from "../history-cache";
import { useProject } from "../project/store";
import { cloudOn, folderOf, useC2, type Session } from "../store";
import { useUiPrefs, type SidebarFilter } from "../ui-prefs";
import { useTheme } from "../theme";
import { Popover, PopItem, ask, askText, menuKeys, tell } from "./ui";
import { LocalIcon, MoveItem, ShareItem, askRemove } from "./Cloud";
import { SidebarFooter } from "./SidebarFooter";
import { copyLocalPath, revealLocal } from "../localpath";
import { FILE_MANAGER, folderLabels, baseName as lastName, keys } from "../paths";
import {
  CLOUD_GROUP,
  UNBOUND_GROUP,
  applyOrder,
  buildWorkspaceTree,
  dateGroupOf,
  folderBaseName,
  normKey,
  relTime,
  reorderList,
  type TreeNode,
  type WsGroup,
} from "../sidebar/tree";
import { useSidebarDrag } from "../sidebar/drag";

export { SidebarRail } from "./SidebarRail";

/** 每组先显示几条，多的收在「显示更多」里 */
const GROUP_PREVIEW = 5;

const VIEW_LABELS: Record<SidebarFilter, string> = {
  active: "工作区",
  archived: "已归档",
  all: "全部",
};

type ConvStatus = "awaiting" | "running" | "unread" | null;

export function Sidebar({
  width,
  onResize,
  closing = false,
  anim = false,
  peek = false,
  onPeekEnter,
  onPeekLeave,
}: {
  width: number;
  onResize: (w: number) => void;
  /** 正在收起：留在 DOM 里播退场，不可交互 */
  closing?: boolean;
  /** 用户开关过（首屏挂载不播入场） */
  anim?: boolean;
  /** 收起后悬停左缘浮出的预览侧栏（从顶栏下方 46px 开始，不遮挡顶栏展开按钮） */
  peek?: boolean;
  onPeekEnter?: () => void;
  onPeekLeave?: () => void;
}) {
  const {
    sessions, current, folders, unreadSessions, awaitingSessions, consents, moving,
  } = useC2(useShallow((s) => ({
    sessions: s.sessions,
    current: s.current,
    folders: s.prefs.folders,
    unreadSessions: s.unreadSessions,
    awaitingSessions: s.awaitingSessions,
    consents: s.consents.length,
    moving: s.convMove?.id,
  })));
  const cloud = useC2(cloudOn);
  const curFolder = useC2(folderOf);
  const { open, newChat, rename, archive, remove, pickWorkspace, openSearch, setShortcutsOpen } = useC2.getState();

  const {
    sidebarGroup, sidebarDateView, sidebarSort, sidebarFilter, sidebarDensity, sidebarStatusSide,
    entries, runningStyle, alias, foldedGroups, wsOrder, convOrder,
  } = useUiPrefs(useShallow((s) => ({
    sidebarGroup: s.sidebarGroup,
    sidebarDateView: s.sidebarDateView,
    sidebarSort: s.sidebarSort,
    sidebarFilter: s.sidebarFilter,
    sidebarDensity: s.sidebarDensity,
    sidebarStatusSide: s.sidebarStatusSide,
    entries: s.sidebarEntries,
    runningStyle: s.runningStyle,
    alias: s.folderAlias,
    foldedGroups: s.foldedGroups,
    wsOrder: s.wsOrder,
    convOrder: s.convOrder,
  })));
  const {
    setSidebarGroup, setSidebarDateView, setSidebarSort, setSidebarFilter, toggleSidebarEntry,
    setFolderAlias, toggleFoldedGroup, setWsOrder, setConvOrder,
  } = useUiPrefs.getState();

  const brandTheme = useTheme();

  const [menu, setMenu] = useState<{ c: Session; x: number; y: number; open: boolean } | null>(null);
  const [pmenu, setPmenu] = useState<{ g: string; path: string; x: number; y: number; open: boolean } | null>(null);
  const [navMenu, setNavMenu] = useState<{ x: number; y: number; open: boolean } | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [optsOpen, setOptsOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // 跨午夜时 dayKey 变化，自动触发日期分组重算
  const dayKey = new Date(nowMs).toDateString();

  const viewBtn = useRef<HTMLButtonElement>(null);
  const optsBtn = useRef<HTMLButtonElement>(null);

  const folded = useMemo(() => new Set(foldedGroups), [foldedGroups]);
  const isFoldedKey = (key: string, legacyName?: string) => folded.has(key) || (!!legacyName && folded.has(legacyName));

  const toggleExpand = (key: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const isCloudSession = (c: Session) => cloud && !c.on_computer && !c.local;

  const {
    runningList,
    flatList,
    dateGroups,
    wsGroups,
    treeSpecialTop,
    treeNodes,
    treeSpecialBottom,
    projects,
    wsNameByFolder,
    arcCount,
  } = useMemo(() => {
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const t0 = day0.getTime() / 1000;
    const arcCount = sessions.filter((c) => c.archived).length;
    const visible = sessions.filter((c) => {
      if (sidebarFilter === "active") return !c.archived;
      if (sidebarFilter === "archived") return !!c.archived;
      return true;
    });

    const regularRecent = visible.filter((c) => !c.project_id).sort((a, b) => b.updated_at - a.updated_at);
    const regular = sidebarSort === "manual" ? applyOrder(regularRecent, (c) => c.id, convOrder) : regularRecent;
    const runningList = sidebarFilter !== "archived" ? regular.filter((c) => c.running) : [];
    const rest = sidebarFilter !== "archived" ? regular.filter((c) => !c.running) : regular;

    const dateGroups = new Map<string, Session[]>();
    for (const c of rest) {
      const g = dateGroupOf(c.updated_at, t0);
      if (!dateGroups.has(g)) dateGroups.set(g, []);
      dateGroups.get(g)!.push(c);
    }

    const pathMap = new Map<string, { raw: string; list: Session[]; latest: number }>();
    const cloudSessions: Session[] = [];
    const unboundSessions: Session[] = [];

    for (const c of rest) {
      if (cloud && !c.on_computer && !c.local) {
        cloudSessions.push(c);
        continue;
      }
      if (!c.folder) {
        unboundSessions.push(c);
        continue;
      }
      const k = normKey(c.folder);
      let entry = pathMap.get(k);
      if (!entry) {
        entry = { raw: c.folder, list: [], latest: c.updated_at };
        pathMap.set(k, entry);
      }
      entry.list.push(c);
      if (c.updated_at > entry.latest) entry.latest = c.updated_at;
    }

    if (sidebarFilter !== "archived") {
      for (const f of folders) {
        if (!f) continue;
        const k = normKey(f);
        if (!pathMap.has(k)) pathMap.set(k, { raw: f, list: [], latest: 0 });
      }
    }

    const allRawPaths = [...pathMap.values()].map((v) => v.raw);
    const disambig = new Map(folderLabels(allRawPaths).map((l) => [normKey(l.path), l]));
    const wsNameByFolder = new Map<string, string>();

    const pathGroups: WsGroup[] = [];
    for (const [k, v] of pathMap) {
      const d = disambig.get(k);
      const custom = alias[v.raw];
      const name = custom || d?.name || folderBaseName(v.raw);
      wsNameByFolder.set(k, name);
      pathGroups.push({
        key: k,
        path: v.raw,
        name,
        hint: custom ? undefined : d?.hint || undefined,
        list: v.list,
        latest: v.latest,
      });
    }

    const sortedPathsRecent = pathGroups.slice().sort((a, b) => {
      if (a.latest && b.latest) return b.latest - a.latest;
      if (a.latest) return -1;
      if (b.latest) return 1;
      return 0;
    });

    const specialTop: WsGroup[] = [];
    if (cloudSessions.length) {
      specialTop.push({
        key: CLOUD_GROUP,
        name: "云端",
        list: cloudSessions,
        latest: Math.max(...cloudSessions.map((c) => c.updated_at)),
      });
    }
    const specialBottom: WsGroup[] = [];
    if (unboundSessions.length) {
      specialBottom.push({
        key: UNBOUND_GROUP,
        name: "未关联文件夹",
        list: unboundSessions,
        latest: Math.max(...unboundSessions.map((c) => c.updated_at)),
      });
    }

    const baseWs = [...specialTop, ...sortedPathsRecent, ...specialBottom];
    const wsGroups = sidebarSort === "manual" ? applyOrder(baseWs, (g) => g.key, wsOrder) : baseWs;

    const treePathGroups = sidebarSort === "manual" ? applyOrder(sortedPathsRecent, (g) => g.key, wsOrder) : sortedPathsRecent;
    const treeNodes = buildWorkspaceTree(treePathGroups);

    const projects = new Map<string, Session[]>();
    for (const c of visible.filter((c) => c.project_id)) {
      const k = c.project || c.project_id!;
      if (!projects.has(k)) projects.set(k, []);
      projects.get(k)!.push(c);
    }

    return {
      runningList,
      flatList: rest,
      dateGroups,
      wsGroups,
      treeSpecialTop: specialTop,
      treeNodes,
      treeSpecialBottom: specialBottom,
      projects,
      wsNameByFolder,
      arcCount,
    };
  }, [sessions, folders, sidebarFilter, sidebarSort, cloud, alias, wsOrder, convOrder, dayKey]);

  /** 组头的「+」：底栏文件夹切到这个项目，开一个空白新对话 */
  const newChatIn = (folder: string) => {
    useC2.getState().setPick({ folder });
    newChat();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".input-box textarea")?.focus());
  };

  const closePmenu = () => setPmenu((m) => m && { ...m, open: false });
  const inFolder = (path: string) => {
    const nk = normKey(path);
    return sessions.filter((c) => !c.project_id && c.folder && normKey(c.folder) === nk);
  };
  const renameProject = async (path: string, shown: string) => {
    closePmenu();
    const n = (await askText({ title: "重命名项目", value: shown, ok: "保存" }))?.trim();
    if (n === undefined) return;
    setFolderAlias(path, !n || n === folderBaseName(path) ? null : n);
  };
  const archiveProject = (path: string, on: boolean) => {
    closePmenu();
    for (const c of inFolder(path)) if (!c.local && !!c.archived !== on) archive(c.id, on);
  };
  const deleteProject = async (path: string, shown: string) => {
    closePmenu();
    const all = inFolder(path);
    const busy = all.filter((c) => c.running);
    const doomed = all.filter((c) => !c.running);
    if (!doomed.length) return tell({ title: "没有可删的对话", body: busy.length ? "这个项目里的对话都在运行，先停止再删。" : "这个工作区里还没有对话。" });
    const ok = await ask({
      title: `删除工作区「${shown}」的对话？`,
      body: `会删掉这个项目的 ${doomed.length} 个对话（含已归档的${doomed.some((c) => c.local) ? `和 ${doomed.filter((c) => c.local).length} 个只保存在这台电脑上的` : ""}），聊天记录无法恢复。` +
        (busy.length ? `${busy.length} 个正在运行的会留下。` : "") +
        `文件夹 ${path} 和里面的文件不动。`,
      ok: "删除",
      danger: true,
    });
    if (!ok) return;
    for (const c of doomed) remove(c.id);
    if (!busy.length && alias[path]) setFolderAlias(path, null);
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

  const manual = sidebarSort === "manual";
  const allWsKeys = useMemo(() => wsGroups.map((g) => g.key), [wsGroups]);
  const allConvIds = useMemo(() => flatList.map((c) => c.id), [flatList]);

  const dropWs = (from: string, to: string, after: boolean) => {
    const base = [...new Set([...wsOrder.filter((k) => allWsKeys.includes(k)), ...allWsKeys])];
    setWsOrder(reorderList(base, from, to, after));
  };
  const dropConv = (from: string, to: string, after: boolean) => {
    const base = [...new Set([...convOrder.filter((k) => allConvIds.includes(k)), ...allConvIds])];
    setConvOrder(reorderList(base, from, to, after));
  };

  const { dragState, startDrag: startPointerDrag, isClickSuppressed } = useSidebarDrag({
    manual,
    onDropWs: dropWs,
    onDropConv: dropConv,
  });

  const statusOf = (c: Session): ConvStatus => {
    if (awaitingSessions[c.id] || (consents > 0 && c.running && c.id === current)) return "awaiting";
    if (c.running) return "running";
    if (unreadSessions[c.id]) return "unread";
    return null;
  };
  const mergeStatus = (a: ConvStatus, b: ConvStatus): ConvStatus => {
    const rank = (x: ConvStatus) => (x === "awaiting" ? 3 : x === "running" ? 2 : x === "unread" ? 1 : 0);
    return rank(a) >= rank(b) ? a : b;
  };
  const renderStatus = (st: ConvStatus) => {
    if (st === "awaiting") return <span className="st-dot st-await" aria-label="等待确认" title="等待你的确认或回答" />;
    if (st === "running") {
      if (runningStyle === "breathe") return <span className="run" aria-label="运行中" />;
      if (runningStyle === "ring") return <span className="run-ring" aria-label="运行中" />;
      return null;
    }
    if (st === "unread") return <span className="st-dot st-unread" aria-label="有新回复" title="后台对话已完成（未读）" />;
    return null;
  };

  const row = (c: Session, opts?: { showWsChip?: boolean; draggable?: boolean }) => {
    const isCur = c.id === current;
    const isMenuOn = !!menu?.open && menu.c.id === c.id;
    const st = statusOf(c);
    const shimmerTitle = st === "running" && runningStyle === "shimmer" && !isCur;
    const wsChip = opts?.showWsChip
      ? (isCloudSession(c) ? "云端" : c.folder ? (wsNameByFolder.get(normKey(c.folder)) || lastName(c.folder)) : "")
      : "";
    const timeLabel = !wsChip ? relTime(c.updated_at, nowMs) : "";
    const canDrag = !!opts?.draggable && manual && !c.project_id;
    const isDropOver = dragState?.kind === "conv" && dragState.over === c.id && dragState.from !== c.id;
    const isDraggingSelf = dragState?.kind === "conv" && dragState.from === c.id;
    const statusMark = renderStatus(st);
    const meta = [c.local && "保存在这台电脑上", c.folder && lastName(c.folder), new Date(c.updated_at * 1000).toLocaleString()].filter(Boolean).join(" · ");
    const fullTitle = c.title || "（无标题）";

    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        aria-current={isCur || undefined}
        data-menu={isMenuOn || undefined}
        data-drag-conv={canDrag ? c.id : undefined}
        data-dragging={isDraggingSelf || undefined}
        data-drop={isDropOver ? (dragState.after ? "after" : "before") : undefined}
        className={"conv" + (isCur ? " cur" : "") + (c.archived ? " is-arc" : "") + (shimmerTitle ? " is-shimmer" : "") + (canDrag ? " is-drag" : "")}
        onPointerDown={(e) => {
          prefetchPage(c.id);
          if (canDrag) startPointerDrag("conv", c.id, e);
        }}
        onClick={() => { if (isClickSuppressed()) return; open(c.id); }}
        onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(c.id); } }}
        onContextMenu={(e) => { if (c.project_id) return; e.preventDefault(); setMenu({ c, x: e.clientX, y: e.clientY, open: true }); }}
        title={meta ? `${fullTitle}\n${meta}` : fullTitle}
      >
        {sidebarStatusSide === "left" && statusMark && <span className="conv-lead">{statusMark}</span>}
        <span className="t">{fullTitle}</span>
        <span className="conv-tail">
          {moving === c.id ? <span className="run-ring" aria-label="正在搬运" /> : c.local && <LocalIcon />}
          {sidebarStatusSide === "right" && statusMark}
          {wsChip ? <span className="conv-ws">{wsChip}</span> : timeLabel && <span className="conv-time">{timeLabel}</span>}
        </span>
        {!c.project_id && (
          <span className="conv-acts" onClick={(e) => e.stopPropagation()}>
            {c.archived && !c.local && (
              <button type="button" className="conv-act" title="取消归档" aria-label="取消归档" onClick={() => archive(c.id, false)}>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="3" width="12" height="3" rx="1" />
                  <path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M8 11.5V8M6.5 9.5 8 8l1.5 1.5" />
                </svg>
              </button>
            )}
            {c.archived && (
              <button type="button" className="conv-act is-danger" title="删除对话" aria-label="删除对话" onClick={() => void doRemove(c)}>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4 4.5l.6 8.6a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.6" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="conv-act"
              aria-label="更多"
              title="更多操作"
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ c, x: r.left, y: r.bottom + 2, open: true }); }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
                <circle cx="3.5" cy="8" r="1.15" /><circle cx="8" cy="8" r="1.15" /><circle cx="12.5" cy="8" r="1.15" />
              </svg>
            </button>
          </span>
        )}
      </div>
    );
  };

  const limited = (key: string, list: Session[], opts?: { showWsChip?: boolean; draggable?: boolean }) => {
    const extra = list.length - GROUP_PREVIEW;
    if (extra <= 1) return list.map((c) => row(c, opts));
    const openAll = expanded.has(key);
    const shown = openAll ? list : list.filter((c, i) => i < GROUP_PREVIEW || c.id === current);
    const hiddenN = list.length - shown.length;
    return (
      <>
        {shown.map((c) => row(c, opts))}
        <button type="button" className="conv-more" aria-expanded={openAll} onClick={() => toggleExpand(key)}>
          {openAll ? "收起" : `显示更多（${hiddenN}）`}
        </button>
      </>
    );
  };

  const collectTreeInfo = (nodes: TreeNode[]): { cur: Session | null; st: ConvStatus } => {
    let cur: Session | null = null;
    let st: ConvStatus = null;
    for (const n of nodes) {
      if (n.kind === "ws") {
        for (const c of n.ws.list) {
          if (c.id === current) cur = c;
          st = mergeStatus(st, statusOf(c));
        }
        if (n.children.length) {
          const sub = collectTreeInfo(n.children);
          if (sub.cur) cur = sub.cur;
          st = mergeStatus(st, sub.st);
        }
      } else {
        const sub = collectTreeInfo(n.children);
        if (sub.cur) cur = sub.cur;
        st = mergeStatus(st, sub.st);
      }
    }
    return { cur, st };
  };

  const renderWsGroup = (ws: WsGroup, depth = 0, children?: TreeNode[]) => {
    const isFolded = isFoldedKey(ws.key, ws.name);
    const shown = isFolded ? ws.list.filter((c) => c.id === current) : ws.list;
    const menuOn = !!pmenu?.open && pmenu.g === ws.key;
    const hasChildren = !!children?.length;
    const canDrag = manual && depth === 0;
    const isDropOver = dragState?.kind === "ws" && dragState.over === ws.key && dragState.from !== ws.key;
    const isDraggingSelf = dragState?.kind === "ws" && dragState.from === ws.key;
    const subInfo = isFolded && hasChildren ? collectTreeInfo(children!) : { cur: null, st: null as ConvStatus };
    const wsFoldStatus = isFolded
      ? ws.list.reduce<ConvStatus>((acc, c) => mergeStatus(acc, statusOf(c)), subInfo.st)
      : null;
    const foldedHasCur = isFolded && (shown.length > 0 || !!subInfo.cur);

    return (
      <section
        key={ws.key}
        className="grp-folder"
        style={depth > 0 ? ({ "--ws-indent": `${depth * 12}px` } as React.CSSProperties) : undefined}
        data-folded={isFolded || undefined}
        data-has-cur={foldedHasCur || undefined}
        data-drag-ws={canDrag ? ws.key : undefined}
        data-dragging={isDraggingSelf || undefined}
        data-drop={isDropOver ? (dragState.after ? "after" : "before") : undefined}
      >
        <div
          className={"day day-folder" + (canDrag ? " is-drag" : "")}
          data-menu={menuOn || undefined}
          onPointerDown={canDrag ? (e) => startPointerDrag("ws", ws.key, e) : undefined}
        >
          <button
            type="button"
            className="day-toggle"
            aria-expanded={ws.list.length > 0 || hasChildren ? !isFolded : undefined}
            onClick={() => {
              if (isClickSuppressed()) return;
              if (ws.list.length === 0 && !hasChildren && ws.path) newChatIn(ws.path);
              else toggleFoldedGroup(ws.key, ws.name);
            }}
            title={ws.list.length === 0 && !hasChildren && ws.path ? `${ws.path}（点击新建对话）` : (ws.path || ws.name)}
          >
            <span className="day-name">{ws.name}</span>
            {ws.hint && <span className="day-hint">{ws.hint}</span>}
            {(ws.list.length > 0 || hasChildren) && (
              <svg className="day-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4.5 6.25 8 9.75l3.5-3.5" />
              </svg>
            )}
            {isFolded && ws.list.length > 0 && <span className="day-count">{ws.list.length}</span>}
            {wsFoldStatus && <span className="day-status">{renderStatus(wsFoldStatus)}</span>}
          </button>
          {ws.path && (
            <div className="day-acts">
              <button
                type="button"
                className="day-act day-icon"
                aria-haspopup="menu"
                aria-expanded={menuOn}
                title="项目操作"
                aria-label={`${ws.name} 的项目操作`}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPmenu(menuOn ? null : { g: ws.key, path: ws.path!, x: r.left, y: r.bottom + 4, open: true });
                }}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
                  <circle cx="3.5" cy="8" r="1.15" /><circle cx="8" cy="8" r="1.15" /><circle cx="12.5" cy="8" r="1.15" />
                </svg>
              </button>
              <button
                type="button"
                className="day-act day-icon"
                onClick={() => newChatIn(ws.path!)}
                title={`在「${ws.name}」里新建对话`}
                aria-label={`在 ${ws.name} 里新建对话`}
              >
                <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 2.25a5.75 5.75 0 1 1-2.9 10.72l-2.6.78.78-2.6A5.75 5.75 0 0 1 8 2.25Z" />
                  <path d="M8 5.75v4.5M5.75 8h4.5" />
                </svg>
              </button>
            </div>
          )}
        </div>
        {ws.list.length > 0 && (isFolded ? shown.map((c) => row(c, { draggable: true })) : limited("f:" + ws.key, ws.list, { draggable: true }))}
        {isFolded && subInfo.cur && !shown.some((c) => c.id === subInfo.cur!.id) && row(subInfo.cur, { showWsChip: true })}
        {!isFolded && hasChildren && children!.map(renderTreeNode)}
      </section>
    );
  };

  const renderTreeNode = (node: TreeNode): React.ReactNode => {
    if (node.kind === "ws") return renderWsGroup(node.ws, node.depth, node.children);
    const isFolded = isFoldedKey(node.key);
    const subInfo = isFolded ? collectTreeInfo(node.children) : { cur: null, st: null as ConvStatus };
    return (
      <section
        key={node.key}
        className="grp-folder grp-tree-dir"
        style={node.depth > 0 ? ({ "--ws-indent": `${node.depth * 12}px` } as React.CSSProperties) : undefined}
        data-folded={isFolded || undefined}
        data-has-cur={!!subInfo.cur || undefined}
      >
        <div className="day day-folder day-tree-dir">
          <button
            type="button"
            className="day-toggle"
            aria-expanded={!isFolded}
            onClick={() => toggleFoldedGroup(node.key)}
            title={subInfo.cur ? `${node.name}（包含当前对话）` : node.name}
          >
            <svg className="tree-dir-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.25 4.5a1 1 0 0 1 1-1h2.8l1.35 1.4h5.35a1 1 0 0 1 1 1v5.85a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1Z" />
            </svg>
            <span className="day-name">{node.name}</span>
            <svg className="day-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4.5 6.25 8 9.75l3.5-3.5" />
            </svg>
            {subInfo.st && <span className="day-status">{renderStatus(subInfo.st)}</span>}
          </button>
        </div>
        {isFolded && subInfo.cur && row(subInfo.cur, { showWsChip: true })}
        {!isFolded && node.children.map(renderTreeNode)}
      </section>
    );
  };

  const hasContent = runningList.length > 0
    || projects.size > 0
    || (sidebarDateView ? dateGroups.size > 0
      : sidebarGroup === "flat" ? flatList.length > 0
        : sidebarGroup === "tree" ? (treeSpecialTop.length + treeNodes.length + treeSpecialBottom.length) > 0
          : wsGroups.length > 0);

  const brandMode = brandTheme.brandMode || "claude";

  return (
    <aside
      className={"side" + (peek ? " is-peek" : "")}
      style={{ width, "--side-w": `${width}px` } as React.CSSProperties}
      data-density={sidebarDensity}
      data-status-side={sidebarStatusSide}
      data-anim={anim || undefined}
      data-closing={closing || undefined}
      inert={closing || undefined}
      onPointerEnter={peek ? onPeekEnter : undefined}
      onPointerLeave={peek ? onPeekLeave : undefined}
    >
      <div
        className="side-top"
        onContextMenu={(e) => { e.preventDefault(); setNavMenu({ x: e.clientX, y: e.clientY, open: true }); }}
      >
        {brandMode !== "hidden" && (
          brandMode === "custom" ? (
            <div className="brand is-custom" aria-label={brandTheme.brandName || "Claude"}>
              {brandTheme.brandIcon ? <img className="brand-custom-img" src={brandTheme.brandIcon} alt="" /> : <span className="brand-mark" />}
              <span className="brand-custom-name">{brandTheme.brandName || "Claude"}</span>
            </div>
          ) : (
            <div className="brand" role="img" aria-label="Claude">
              <span className="brand-mark" />
              <span className="brand-word" />
            </div>
          )
        )}
        <button type="button" className="newchat" onClick={newChat} title={keys("新对话（Cmd+N）")}>
          <span className="nav-ic plus">
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </span>
          <span className="nav-label">新对话</span>
          <kbd className="nav-kbd">{keys("⌘N")}</kbd>
        </button>

        {entries.search && (
          <button type="button" className="side-nav" onClick={() => openSearch("all")} title={keys("全局搜索对话、文件夹与技能（Cmd+K）")}>
            <span className="nav-ic">
              <svg className="ni ni-search" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" />
              </svg>
            </span>
            <span className="nav-label">搜索</span>
            <kbd className="nav-kbd">{keys("⌘K")}</kbd>
          </button>
        )}

        {entries.skills && (
          <button type="button" className="side-nav" onClick={() => openSearch("skills")} title="浏览命令、技能与常用片段">
            <span className="nav-ic">
              <svg className="ni ni-bolt" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 2 4 9h4l-1 5 5-7H8l1-5Z" />
              </svg>
            </span>
            <span className="nav-label">技能与命令</span>
          </button>
        )}

        {entries.shortcuts && (
          <button type="button" className="side-nav" onClick={() => setShortcutsOpen(true)} title={keys("查看全部键盘快捷键（Cmd+/）")}>
            <span className="nav-ic">
              <svg className="ni ni-keys" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="1.75" y="3.5" width="12.5" height="9" rx="1.75" />
                <path d="M4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.5h6" />
              </svg>
            </span>
            <span className="nav-label">快捷键</span>
            <kbd className="nav-kbd">{keys("⌘/")}</kbd>
          </button>
        )}

        {entries.project && curFolder && (
          <button type="button" className="side-nav" onClick={() => useProject.getState().openPage(curFolder)} title={`「${folderBaseName(curFolder)}」的固定资料、约定、记住的决定和设计规范`}>
            <span className="nav-ic">
              <svg className="ni ni-folder" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
                <path d="M5.5 9h5M5.5 11h3" />
              </svg>
            </span>
            <span className="nav-label">项目资料</span>
          </button>
        )}
      </div>

      {/* DSH 工作区标题行：左「工作区 ∨」，右「铃铛 / 筛选滑块 / 添加工作区」 */}
      <div className="side-sec-head">
        <button
          ref={viewBtn}
          type="button"
          className="ws-view-btn"
          aria-haspopup="menu"
          aria-expanded={viewOpen}
          data-open={viewOpen || undefined}
          onClick={() => setViewOpen(!viewOpen)}
          title="切换工作区、已归档或全部会话视图"
        >
          <span>{VIEW_LABELS[sidebarFilter]}</span>
          <svg className="ws-view-caret" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4.5 6.25 8 9.75l3.5-3.5" />
          </svg>
        </button>

        <div className="side-sec-acts">
          <button
            type="button"
            className={"side-sec-btn" + (sidebarDateView ? " is-date" : "")}
            aria-pressed={sidebarDateView}
            aria-label={sidebarDateView ? "按工作区分组" : "按日期排列"}
            title={sidebarDateView ? "切换回工作区视图" : "按日期排列"}
            onClick={() => setSidebarDateView(!sidebarDateView)}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 2.6a3.6 3.6 0 0 0-3.6 3.6v2.2c0 1.4-.5 2.5-1.4 3.4h10c-.9-.9-1.4-2-1.4-3.4V6.2A3.6 3.6 0 0 0 8 2.6Z" />
              <path d="M6.6 12.2a1.4 1.4 0 0 0 2.8 0" />
            </svg>
          </button>

          <button
            ref={optsBtn}
            type="button"
            className={"side-sec-btn" + (optsOpen ? " on" : "")}
            aria-haspopup="menu"
            aria-expanded={optsOpen}
            aria-label="分组、排序与筛选"
            title="分组、排序与筛选"
            onClick={() => setOptsOpen(!optsOpen)}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 5.2h6.2M11.7 5.2h1.8" />
              <circle cx="10.2" cy="5.2" r="1.5" />
              <path d="M2.5 10.8h1.8M7.3 10.8h6.2" />
              <circle cx="5.8" cy="10.8" r="1.5" />
            </svg>
          </button>

          <button
            type="button"
            className="side-sec-btn"
            aria-label="添加工作区"
            title="添加工作区…"
            onClick={() => void pickWorkspace()}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13.5 7.4V12a1.1 1.1 0 0 1-1.1 1.1H3.6A1.1 1.1 0 0 1 2.5 12V4.1A1.1 1.1 0 0 1 3.6 3h2.7l1.35 1.4h1.6" />
              <path d="M12.2 2.4v3.6M10.4 4.2h3.6" />
            </svg>
          </button>
        </div>

        <Popover open={viewOpen} onClose={() => setViewOpen(false)} anchor={viewBtn} side="below-left" className="ws-view-pop" label="会话视图">
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            {([
              ["active", "工作区"],
              ["archived", arcCount ? `已归档（${arcCount}）` : "已归档"],
              ["all", "全部"],
            ] as [SidebarFilter, string][]).map(([id, label]) => (
              <PopItem key={id} tick={sidebarFilter === id} onClick={() => { setSidebarFilter(id); setViewOpen(false); }}>{label}</PopItem>
            ))}
          </div>
        </Popover>

        <Popover open={optsOpen} onClose={() => setOptsOpen(false)} anchor={optsBtn} side="below-right" className="side-opts-pop" label="分组、排序与筛选">
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <div className="pop-label">分组方式</div>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "workspace"}
              icon={<path d="M2.25 4.5a1 1 0 0 1 1-1h2.8l1.35 1.4h5.35a1 1 0 0 1 1 1v5.85a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1Z" />}
              onClick={() => setSidebarGroup("workspace")}
            >按工作区</PopItem>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "tree"}
              icon={<><path d="M2.25 4.5a1 1 0 0 1 1-1h2.8l1.35 1.4h5.35a1 1 0 0 1 1 1v5.85a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1Z" /><path d="M6.4 8.2v2.4M9.6 8.2v2.4" /></>}
              onClick={() => setSidebarGroup("tree")}
            >按工作区树</PopItem>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "flat"}
              icon={<><path d="M5.5 4.5h8M5.5 8h8M5.5 11.5h8" /><circle cx="2.75" cy="4.5" r=".6" fill="currentColor" /><circle cx="2.75" cy="8" r=".6" fill="currentColor" /><circle cx="2.75" cy="11.5" r=".6" fill="currentColor" /></>}
              onClick={() => setSidebarGroup("flat")}
            >单列表</PopItem>

            <div className="pop-sep" role="separator" />
            <div className="pop-label">排序方式</div>
            <PopItem
              tick={sidebarSort === "manual"}
              icon={<><path d="m5.5 6 2.5-2.5L10.5 6" /><path d="m5.5 10 2.5 2.5L10.5 10" /></>}
              onClick={() => setSidebarSort("manual")}
            >手动排序</PopItem>
            <PopItem
              tick={sidebarSort === "recent"}
              icon={<><circle cx="8" cy="8" r="5.6" /><path d="M8 5v3.2l2.1 1.3" /></>}
              onClick={() => setSidebarSort("recent")}
            >最近更新</PopItem>

            <div className="pop-sep" role="separator" />
            <div className="pop-label">筛选会话</div>
            <PopItem
              tick={sidebarFilter === "active"}
              icon={<><path d="M2.5 2.5 13.5 13.5" /><path d="M5.2 3.5h7.3a1 1 0 0 1 1 1V6H8.8M13 8.8V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6h-.5a1 1 0 0 1-1-1V4.5" /></>}
              onClick={() => setSidebarFilter("active")}
            >隐藏已归档</PopItem>
            <PopItem
              tick={sidebarFilter === "all"}
              icon={<><path d="M8 2.4a5.6 5.6 0 1 1-2.85 10.42L2.6 13.6l.78-2.55A5.6 5.6 0 0 1 8 2.4Z" /><path d="M5.75 7.25h4.5M5.75 9.5h2.75" /></>}
              onClick={() => setSidebarFilter("all")}
            >全部对话（显示已归档）</PopItem>
            <PopItem
              tick={sidebarFilter === "archived"}
              icon={<><rect x="2.25" y="3" width="11.5" height="3" rx=".9" /><path d="M3.25 6v6a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V6" /><path d="m6.4 9.5 1.3 1.3 2.2-2.4" /></>}
              onClick={() => setSidebarFilter("archived")}
            >仅显示已归档</PopItem>
          </div>
        </Popover>
      </div>

      <div className="convs" data-date-view={sidebarDateView || undefined}>
        {runningList.length > 0 && (
          <section className="active-shelf">
            <div className="day">运行中 · {runningList.length}</div>
            {runningList.map((c) => row(c, { showWsChip: sidebarDateView }))}
          </section>
        )}

        {sidebarDateView ? (
          [...dateGroups].map(([g, list]) => (
            <section key={g} className="grp-date">
              <div className="day">{g}</div>
              {limited("d:" + g, list, { showWsChip: true })}
            </section>
          ))
        ) : sidebarGroup === "flat" ? (
          <section className="grp-flat">
            {flatList.map((c) => row(c, { draggable: true }))}
          </section>
        ) : sidebarGroup === "tree" ? (
          <>
            {treeSpecialTop.map((ws) => renderWsGroup(ws, 0))}
            {treeNodes.map(renderTreeNode)}
            {treeSpecialBottom.map((ws) => renderWsGroup(ws, 0))}
          </>
        ) : (
          wsGroups.map((ws) => renderWsGroup(ws, 0))
        )}

        {!hasContent && (
          <div className="hint">{sidebarFilter === "archived" ? "没有已归档的对话" : "还没有对话"}</div>
        )}

        {[...projects].map(([p, list]) => (
          <section key={p} className="grp-date">
            <div className="day">★ {p}</div>
            {limited("p:" + p, list)}
          </section>
        ))}
      </div>

      <SidebarFooter />

      <Popover open={!!navMenu?.open} onClose={() => setNavMenu((m) => m && { ...m, open: false })} at={navMenu ? { x: navMenu.x, y: navMenu.y } : undefined} label="编辑侧栏入口">
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">编辑侧栏入口</div>
          <PopItem tick={entries.search} onClick={() => toggleSidebarEntry("search")}>{keys("搜索（⌘K）")}</PopItem>
          <PopItem tick={entries.skills} onClick={() => toggleSidebarEntry("skills")}>技能与命令</PopItem>
          <PopItem tick={entries.shortcuts} onClick={() => toggleSidebarEntry("shortcuts")}>{keys("快捷键总表（⌘/）")}</PopItem>
          <PopItem tick={entries.project} onClick={() => toggleSidebarEntry("project")}>项目资料</PopItem>
        </div>
      </Popover>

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
          const shown = alias[path] || folderBaseName(path);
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
              {all.length > 0 && (
                <>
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
                    onClick={() => deleteProject(path, shown)}>删除工作区对话</PopItem>
                </>
              )}
            </div>
          );
        })()}
      </Popover>
      {!peek && <Grip width={width} onResize={onResize} />}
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
