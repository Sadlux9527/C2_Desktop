// 收起后的 52px 快捷图标轨（从 Sidebar.tsx 拆出；读取统一 useUiPrefs 与 useTheme）。
import { UrdMark } from "./Brand";
import { useShallow } from "zustand/react/shallow";
import { useProject } from "../project/store";
import { folderOf, useC2 } from "../store";
import { useUiPrefs } from "../ui-prefs";
import { useTheme } from "../theme";
import { keys } from "../paths";

export function SidebarRail({
  onExpand,
  onPeekEnter,
  onPeekLeave,
}: {
  onExpand: () => void;
  onPeekEnter?: () => void;
  onPeekLeave?: () => void;
}) {
  const entries = useUiPrefs((s) => s.sidebarEntries);
  const { unreadCount, awaitingCount, runningCount } = useC2(useShallow((s) => ({
    unreadCount: Object.keys(s.unreadSessions).length,
    awaitingCount: Object.keys(s.awaitingSessions).length + (s.consents.length > 0 ? 1 : 0),
    runningCount: s.sessions.reduce((n, c) => n + (c.running ? 1 : 0), 0),
  })));
  const curFolder = useC2(folderOf);
  const { newChat, openSearch, setShortcutsOpen, openSettings, pickWorkspace } = useC2.getState();
  const brandTheme = useTheme();
  const brandMode = brandTheme.brandMode || "default";

  return (
    <aside className="side-rail" aria-label="收起的侧栏快捷轨">
      <div className="side-rail-top">
        {brandMode !== "hidden" && (
          <button type="button" className="rail-btn rail-brand" onClick={onExpand} title="展开侧栏" aria-label="展开侧栏">
            {brandMode === "custom" && brandTheme.brandIcon ? (
              <img className="brand-custom-img" src={brandTheme.brandIcon} alt="" />
            ) : (
              <UrdMark />
            )}
          </button>
        )}
        <button type="button" className="rail-btn" onClick={newChat} title={keys("新对话（Cmd+N）")} aria-label="新对话">
          <svg viewBox="0 0 16 16" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        {entries.search && (
          <button type="button" className="rail-btn" onClick={() => openSearch("all")} title={keys("搜索（Cmd+K）")} aria-label="搜索">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" />
            </svg>
          </button>
        )}
        {entries.skills && (
          <button type="button" className="rail-btn" onClick={() => openSearch("skills")} title="技能与命令" aria-label="技能与命令">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 2 4 9h4l-1 5 5-7H8l1-5Z" />
            </svg>
          </button>
        )}
        {entries.shortcuts && (
          <button type="button" className="rail-btn" onClick={() => setShortcutsOpen(true)} title={keys("快捷键（Cmd+/）")} aria-label="快捷键">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="1.75" y="3.5" width="12.5" height="9" rx="1.75" />
              <path d="M4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.5h6" />
            </svg>
          </button>
        )}
        {entries.project && curFolder && (
          <button type="button" className="rail-btn" onClick={() => useProject.getState().openPage(curFolder)} title="项目资料" aria-label="项目资料">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
              <path d="M5.5 9h5M5.5 11h3" />
            </svg>
          </button>
        )}
        <button type="button" className="rail-btn" onClick={() => void pickWorkspace()} title="添加工作区…" aria-label="添加工作区">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M13.5 7.4V12a1.1 1.1 0 0 1-1.1 1.1H3.6A1.1 1.1 0 0 1 2.5 12V4.1A1.1 1.1 0 0 1 3.6 3h2.7l1.35 1.4h1.6" />
            <path d="M12.2 2.4v3.6M10.4 4.2h3.6" />
          </svg>
        </button>
      </div>
      <div
        className="side-rail-mid"
        onPointerEnter={onPeekEnter}
        onPointerLeave={onPeekLeave}
        onClick={onExpand}
        title="点击展开侧栏"
      >
        {awaitingCount > 0 ? <span className="st-dot st-await" title="有对话等待你的确认" /> : runningCount > 0 ? <span className="run" title={`${runningCount} 个对话运行中`} /> : unreadCount > 0 ? <span className="st-dot st-unread" title={`${unreadCount} 个对话有新回复`} /> : null}
      </div>
      <div className="side-rail-foot">
        <button type="button" className="rail-btn" onClick={() => openSettings("general")} title={keys("设置中心（Cmd+,）")} aria-label="设置中心">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>
    </aside>
  );
}
