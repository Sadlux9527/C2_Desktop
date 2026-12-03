import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { usePresence } from "./motion";
import { useShallow } from "zustand/react/shallow";
import { isEmbedded, transport } from "./bridge";
import { useC2 } from "./store";
import { useProject } from "./project/store";
import { Sidebar } from "./components/Sidebar";
import { Header } from "./components/Header";
import { HomeView } from "./components/Home";
import { Chat } from "./components/Chat";
import { Composer } from "./components/Composer";
import { Consents } from "./components/Consent";
import { UpdateBar } from "./components/Update";
import { ConnBar } from "./components/ConnBar";
import { DialogHost } from "./components/ui";

// 重型面板、设置页、分屏、搜索与弹窗按需拆包：首屏不解析未打开的功能代码
const SplitPane = lazy(() => import("./components/SplitPane").then((m) => ({ default: m.SplitPane })));
const RightPanel = lazy(() => import("./components/Panel").then((m) => ({ default: m.RightPanel })));
const SettingsModal = lazy(() => import("./components/Settings").then((m) => ({ default: m.SettingsModal })));
const SearchPalette = lazy(() => import("./components/SearchPalette").then((m) => ({ default: m.SearchPalette })));
const ShortcutsModal = lazy(() => import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })));
const BtwModal = lazy(() => import("./components/DevFlowModals").then((m) => ({ default: m.BtwModal })));
const BtwReturnBar = lazy(() => import("./components/DevFlowModals").then((m) => ({ default: m.BtwReturnBar })));
const CrossSessionModal = lazy(() => import("./components/DevFlowModals").then((m) => ({ default: m.CrossSessionModal })));
const ProjectPage = lazy(() => import("./components/ProjectPage").then((m) => ({ default: m.ProjectPage })));
const DecisionDialog = lazy(() => import("./components/ProjectPage").then((m) => ({ default: m.DecisionDialog })));

const inTerminal = (t: EventTarget | null) => t instanceof Element && !!t.closest(".xterm");

export default function App() {
  const s = useC2(useShallow((s) => ({
    current: s.current,
    error: s.error,
    splitSession: s.splitSession,
    splitRatio: s.splitRatio,
    panelOpen: s.panelOpen,
    settingsOpen: !!s.settingsTab,
    searchOpen: s.searchOpen,
    shortcutsOpen: s.shortcutsOpen,
    btwOpen: s.btwOpen,
    btwReturn: !!s.btwReturnSession,
    crossOpen: !!s.crossOpen,
  })));
  const projPageOpen = useProject((p) => !!p.page);
  const projDraftOpen = useProject((p) => !!p.draft);
  const [panelLoaded, setPanelLoaded] = useState(s.panelOpen);
  useEffect(() => { if (s.panelOpen && !panelLoaded) setPanelLoaded(true); }, [s.panelOpen, panelLoaded]);
  const [side, setSide] = useState(() => Number(localStorage.getItem("c2-refresh-side")) || 268);
  const [hidden, setHidden] = useState(false);
  const sidePresence = usePresence(!hidden, "--side-exit", 180);
  const stageRef = useRef<HTMLDivElement>(null);
  const resize = (w: number) => { setSide(w); localStorage.setItem("c2-refresh-side", String(w)); };

  // 支持浏览器新开窗口 URL 参数 ?session=<id> 直接打开对应对话
  useEffect(() => {
    const sid = new URLSearchParams(location.search).get("session");
    if (sid) useC2.getState().open(sid);
  }, []);

  // 全局快捷键：Cmd+K 搜索、Cmd+N 新对话、Cmd+J 右侧面板、Cmd+, 设置、Cmd+/ 快捷键表、Ctrl+O 对话/轨迹、Ctrl+Tab 切会话
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      // 终端里 Ctrl/Alt 组合键都归 shell（Ctrl+K、Ctrl+O、Ctrl+J …），只有 Cmd 开头的还是全局快捷键
      if (!ev.metaKey && inTerminal(ev.target)) return;
      const meta = ev.metaKey || ev.ctrlKey;
      const k = ev.key.toLowerCase();

      // Ctrl+O 切换对话 / 轨迹视图（macOS 独立 Ctrl 键）
      if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && k === "o") {
        ev.preventDefault();
        useC2.getState().toggleViewMode();
        return;
      }
      // Ctrl+Tab / Ctrl+Shift+Tab 在最近活跃对话间切换
      if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === "Tab") {
        ev.preventDefault();
        const st = useC2.getState();
        const list = st.sessions.filter((c) => !c.archived).sort((a, b) => b.updated_at - a.updated_at);
        if (!list.length) return;
        const i = list.findIndex((c) => c.id === st.current);
        const dir = ev.shiftKey ? -1 : 1;
        const next = list[(i < 0 ? 0 : i + dir + list.length) % list.length];
        if (next) st.open(next.id);
        return;
      }

      if (!meta || ev.shiftKey || ev.altKey) return;
      if (k === "k") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.searchOpen) st.closeSearch(); else st.openSearch("all");
      } else if (k === "n") {
        ev.preventDefault();
        useC2.getState().newChat();
      } else if (k === "j") {
        ev.preventDefault();
        useC2.getState().togglePanel();
      } else if (k === ",") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.settingsTab) st.closeSettings(); else st.openSettings("general");
      } else if (k === "/") {
        ev.preventDefault();
        const st = useC2.getState();
        st.setShortcutsOpen(!st.shortcutsOpen);
      } else if (k === ";") {
        ev.preventDefault();
        const st = useC2.getState();
        st.setBtwOpen(!st.btwOpen);
      } else if (k === "\\") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.splitSession) st.closeSplit(); else st.openSplit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 内嵌在 C2.app 里时，外部链接通过 C2 原生 open_url 在系统浏览器打开
  useEffect(() => {
    if (!isEmbedded) return;
    const onClick = (ev: MouseEvent) => {
      const a = (ev.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (/^https?:\/\//i.test(href)) {
        ev.preventDefault();
        transport.invoke("open_url", { url: href }).catch(() => {});
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <div className="app" data-side={hidden ? "hidden" : undefined}>
      {/* 收起后只能点顶栏按钮展开。原来有悬停预览，但浮出的侧栏会盖住展开按钮，导致点不到 */}
      {sidePresence.mounted && (
        <Sidebar width={side} onResize={resize} closing={sidePresence.closing} anim={sidePresence.anim} />
      )}
      <main className="main">
        <Header
          sideHidden={hidden}
          onToggleSide={() => setHidden(!hidden)}
        />
        <ConnBar />
        <UpdateBar />
        {s.btwReturn && <Suspense fallback={null}><BtwReturnBar /></Suspense>}
        {s.error && <div className="connbar err" onClick={() => useC2.setState({ error: "" })}>{s.error}（点击关闭）</div>}
        <div className={"split-stage" + (s.splitSession ? " is-split" : "")} ref={stageRef}>
          <div className="primary-pane" style={s.splitSession ? { flex: s.splitRatio } : undefined}>
            {s.current ? (
              <>
                <Chat />
                <div className="dock"><Consents /><Composer /></div>
              </>
            ) : (
              <HomeView />
            )}
          </div>
          {s.splitSession && (
            <>
              <div
                className="split-grip"
                title="拖动调整左右分屏宽度"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const stage = stageRef.current;
                  if (!stage) return;
                  const rect = stage.getBoundingClientRect();
                  const move = (ev: MouseEvent) => {
                    if (rect.width <= 0) return;
                    useC2.getState().setSplitRatio((ev.clientX - rect.left) / rect.width);
                  };
                  const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
                  addEventListener("mousemove", move);
                  addEventListener("mouseup", up);
                }}
              />
              <div className="secondary-pane" style={{ flex: 1 - s.splitRatio }}>
                <Suspense fallback={null}><SplitPane /></Suspense>
              </div>
            </>
          )}
        </div>
      </main>
      {panelLoaded && <Suspense fallback={null}><RightPanel /></Suspense>}
      {s.settingsOpen && <Suspense fallback={null}><SettingsModal /></Suspense>}
      {s.searchOpen && <Suspense fallback={null}><SearchPalette /></Suspense>}
      {s.shortcutsOpen && <Suspense fallback={null}><ShortcutsModal /></Suspense>}
      {s.btwOpen && <Suspense fallback={null}><BtwModal /></Suspense>}
      {s.crossOpen && <Suspense fallback={null}><CrossSessionModal /></Suspense>}
      {projPageOpen && <Suspense fallback={null}><ProjectPage /></Suspense>}
      {projDraftOpen && <Suspense fallback={null}><DecisionDialog /></Suspense>}
      <DialogHost />
    </div>
  );
}
