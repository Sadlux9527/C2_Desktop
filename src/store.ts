// 全局状态：连接、会话列表、当前对话的时间线、权限确认、吉祥物状态。
// 只有这里和 bridge.ts 碰协议；组件只读状态、调这里的动作。
import { create } from "zustand";
import { control, isCoreMode, isEmbedded, isShell, kernelCtl, officialEdit, readParentLastUpdate, readParentPrefs, readParentUsage, transport, writeParentPrefs, type C2Info, type ConnState } from "./bridge";
import { Timeline, emptyStats, type Item, type SessionStats } from "./timeline";
import { avgTtft, noteTtft } from "./ctx-stats";
import {
  isChangeRecord, loadAllActivity, putActivity, trimRecords,
  type ActivityRecord,
} from "./activity";
import type { RawEvent } from "./export";
import { reportAttention, syncParentNotifyDedup } from "./attention";
import { splitMessage } from "./attach/format";
import * as native from "./native";
import { FILE_MANAGER, IS_WIN, joinPath } from "./paths";
import { bootMark, peekPage, readPage, readSessionsCache, samePage, savePage, saveSessionsCache } from "./history-cache";
import type { ChatEvent } from "./timeline";
import { isConvEvent, listLocal, localEvents, moveHere, onConvAnswer, removeLocal, searchLocal, sendBack, type LocalConv } from "./cloud/convs";
import { downloadCloud, isFileEvent, isOnline, onFileAnswer, setOnline } from "./cloud/files";
import { cloudUndo, isUndoEvent, onUndoAnswer, type CloudRecord } from "./cloud/panel";
import { setUploadNote, useUploads } from "./cloud/upload";
import { cloudShell, isShellEvent, onShellDone } from "./cloud/shell";
import { isTermEvent, onTermEvent } from "./cloud/term";
import { onSettingsError, onSettingsMsg, resetCloudSet, serverText, watchClipboardCode } from "./cloud/settings";
import { billingOnline, isBilling, onBilling, resetBilling } from "./cloud/billing";
import {
  CTX_ADVICE_AT, HANDOFF_PROMPT, HANDOFF_READY, checkIdleAdvice, ctxAdvice, dropHandoff, keepSummary, noteIdleSession,
  onHandoffEvent, onHandoffHistory, resetHandoff, takeSummary, touchIdleSession, watchHandoff, withIntro,
} from "./cloud/handoff";
import { isShare, onShare, resetShare } from "./cloud/share";
import { isBackup, onBackup, resetBackup } from "./cloud/backup";
import {
  loadOwnMcp, mcpForKernel, mcpKey, coreMcp, normalizeMcp, prepareMcp, sameMcp, saveOwnMcp,
  type McpRuntimeState, type McpServerCfg,
} from "./mcp";
import { KERNEL_CMD, officialPrefs, type PrefKey } from "./kernel-prefs";
import { isLocalBackup, onLocalBackup, resetLocalBackup } from "./core/local-backup";
import { PREFS_EVENT, ownsCore, switchTo } from "./core/conn";
import { parseInvite } from "./core/invite";
import { PROXY_BAD, onProxyStatus, resetNet, watchNetworkBack } from "./cloud/net";
import { fetchResets, isResetEvent, onResetEvent, resetResets } from "./cloud/resets";
import { asDraftImg, useDrafts } from "./drafts";
import { lostRewinds, onAccepted, onCreated, onHistoryUsers, onIdle, onLanded, onRefused, restoreUnacked, resendUnacked, sendAcked, sendRewind, takeBack, watchUnacked, whereOf, type SentFrom, type Waiting } from "./cloud/send";
import { displayTitle } from "./title";

let rewindModP: Promise<typeof import("./rewind")> | null = null;
const loadRewind = () => (rewindModP ??= import("./rewind"));

export const PANEL_TABS = ["changes", "files", "output", "terminal", "preview", "artifacts", "tasks", "details"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];
/** 启动时面板上开着哪些标签。没存过的（新装、从老版本升上来）是改动、文件，加上上次停着的那个 */
export function openTabs(o: { panelTabs?: unknown; panelTab?: unknown }): PanelTab[] {
  const want = Array.isArray(o.panelTabs) ? o.panelTabs : ["changes", "files", o.panelTab];
  return [...new Set(want)].filter((t) => PANEL_TABS.includes(t as PanelTab)) as PanelTab[];
}
export type SettingsTab = "general" | "appearance" | "claude" | "instructions" | "mcp" | "snippets" | "schedules" | "cloud" | "plugins" | "subscription" | "support" | "account";
export type ExportFormat = "md" | "html" | "full" | "raw" | "copy";
export type SearchTab = "all" | "sessions" | "folders" | "skills" | "actions";

export interface Session {
  id: string; title?: string; running?: boolean; archived?: boolean; updated_at: number;
  folder?: string; project_id?: string; project?: string; device?: string;
  /** C2 Cloud：只存在这台电脑上，服务器没有（cloud/convs.ts）；size 是文件大小 */
  local?: boolean; size?: number;
  /** C2 Cloud：这个对话在这台电脑上跑（没有就是在云端容器里跑）；开始时定下，之后不变 */
  on_computer?: boolean;
}
/** C2 Cloud 的容器状态（cloud_get 的回答）：磁盘用量和单个文件上限 */
export interface CloudState { running?: boolean; folder?: string; files?: { used?: number; quota?: number; file_max?: number } }
export interface Consent { id: string; tool: string; summary: string; at: number }
export type MascotMood = "idle" | "thinking" | "typing" | "conducting" | "notification" | "error" | "happy" | "sleeping" | "compacting";

export interface Account { id: string; name: string }
export interface Snippet { n: string; v: string }
export type ConsentMode = "skip" | "exec" | "all";
export interface Prefs {
  folders: string[]; lastFolder: string; model: string; effort: string; name: string;
  accounts: Account[]; active: string; snippets: Snippet[]; editor: string;
  consent: ConsentMode; denyAsk: boolean; writesInFolder: boolean; net: boolean;
  hooks: boolean; keepRunning: boolean; mcp: McpServerCfg[];
  /** C2 Cloud：云端对话改动前先问我；新对话在哪里运行 */
  askFirst: boolean;
  /** 文件页看本机还是云端（原版 prefs.filesPlace）；空 = 跟着当前对话 */
  filesPlace: "pc" | "cloud" | "";
  /** 导出账号数据时带上云端的工作文件（原版 prefs.exportWork） */
  exportWork: boolean;
  /** 当前账号在 Cloud 服务器上的成员 id（原版记的），本机对话按它分文件夹 */
  me: string;
}
/** 从某条消息重来：发送时用 chat_rewind 开一个新对话，记得到 at 为止的内容；atMs 用于查找该时间点之后可撤销的文件改动。 */
export interface Rewind { session: string; at: string | null; text: string; atMs: number; seq: number }
/** 输入框里 ! 跑的命令：输出会附在下一条消息前面交给 Claude。 */
export interface ShellRun {
  id: number; command: string; folder: string; running: boolean; code: number | null; out: string;
  /** C2 Cloud：在云端容器里跑的 */
  cloud?: boolean;
  /** 没跑起来（服务器拒绝、没回应）：out 是原因，不附进下一条消息 */
  never?: boolean;
}
/** 切换账号的进度，来自本地服务 GET /api/account/switch（server/accounts.mjs）。 */
export interface SwitchJob { id: string; name: string; phase: string; detail: string; ok?: boolean; error?: string }
/** C2 的升级通知和"下载并对比"的进度，来自本地服务 GET /api/update（server/update.mjs）。 */
export interface UpdateNotice { version: string; current: string; notes: string; platform: string; artifact: { platform: string; url: string; sha256: string } | null }
/** 一个云端文件的下载：进度 / 下到哪了 / 为什么没成。按容器里的路径记，步骤行、文件卡、面板共用。 */
export interface CloudDownload { state: "busy" | "done" | "bad"; got: number; size: number; local?: string; error?: string }
export interface Delta { added: string[]; removed: string[] }
export interface UpdateSummary {
  from: string; to: string; appVersion: string; dir: string; bridgeChanged: boolean; missing: string[];
  files: { added: string[]; removed: string[]; changed: { file: string; plus?: number; minus?: number }[] };
  invoke: Delta; listen: Delta; msgs: Delta;
}
export interface UpdateJob { version: string; phase: string; detail: string; got?: number; total?: number; ok?: boolean; error?: string; summary?: UpdateSummary }
export interface UpdateView { notice: UpdateNotice | null; current: string; dismissed: boolean; job: UpdateJob | null }
/** 打开 / 重开窗口 / 重启 C2 的进度，来自本地服务 GET /api/c2（server/c2ctl.mjs）。 */
export interface CtlJob { kind: "open" | "window" | "restart" | "pair"; phase: string; detail: string; ok?: boolean; error?: string }

const { invoke, on, onConn, onInfo, start } = transport;

interface S {
  conn: ConnState; connDetail?: string; status: string; member: string; usage: any;
  sessions: Session[]; current: string | null;
  items: Item[]; todos: Timeline["todos"]; context: number; compactedFrom: number | null; stats: SessionStats; hasMore: boolean; loading: boolean;
  consents: Consent[];
  prefs: Prefs; model: string; effort: string; folder: string; planBy: Record<string, boolean>;
  /** 下一个新对话在哪跑。每次都从本机开始，选云端只管那一个，不存盘（官方 0.1.49 起） */
  newPlace: "cloud" | "computer";
  filter: string; hits: Record<string, string>;
  flash: MascotMood | null; lastActivity: number; lastKind: string;
  error: string;
  switchJob: SwitchJob | null;
  /** 当前界面跑在哪个内核里（kernels.ts）；另一个内核的账号，合并进账号菜单 */

  update: UpdateView | null; applying: "" | "working" | string; // applying：空 / 正在装 / 失败原因
  c2: C2Info | null; ctlJob: CtlJob | null;
  rewind: Rewind | null; shell: ShellRun[];
  // 右侧面板与持久化活动记录
  activities: ActivityRecord[];
  panelOpen: boolean; panelTab: PanelTab; /** 开着的标签，按顺序；panelTab 不在里面就是全关掉了 */ panelTabs: PanelTab[]; panelWidth: number; panelFile: string | null; panelFileLine: number | null;
  unseen: { changes: number; output: number };
  draftInsert: { text: string; seq: number; /** 没送到的消息还回来，这里写原因（已经说过就空着）：输入框空着才放，否则写成提示 */ lost?: string; images?: { media_type: string; data: string }[]; /** 在输入框上方说一句，改完或发出就没了 */ note?: string; /** 替换整框草稿（空白页模板） */ replace?: boolean; /** 替换后选中的字符范围（如【…】） */ select?: [number, number] } | null;
  /** C2 Cloud 接力：正在哪个对话里写交接摘要（一次一个） */
  handoff: string | null;
  /** 让 Claude 写交接摘要，再带着它开新对话；不给就是当前对话。摘要已经写好的直接带走。 */
  startHandoff(session?: string): Promise<void>;
  // 能力 D：旁路提问 /btw、跨会话引用与发消息
  /** 正在搬的对话：back 送回云端，here 移到这台电脑（一次一个）。done / size 是搬了多少字节，刚开始还不知道 */
  convMove: { id: string; to: "back" | "here"; done?: number; size?: number } | null;
  /** auto：到时间自己移的，没移成也不在对话里说 */
  moveConvHere(id: string, auto?: boolean): Promise<boolean>; reloadLocal(): Promise<void>; sendConvBack(id: string): Promise<boolean>;
  btwOpen: boolean;
  btwReturnSession: string | null;
  crossOpen: "ref" | "send" | null;
  // 顺序 10：多窗格分屏（独立第二条 Timeline，支持双会话同时流式阅读与发送）
  splitSession: string | null;
  splitRatio: number;
  splitItems: Item[];
  splitHasMore: boolean;
  splitLoading: boolean;
  // 设置中心（能力 B + 界面第 6 批）
  settingsTab: SettingsTab | null;
  ccValues: Record<string, any> | null; ccSaving: boolean;
  instructions: string | null; instSaving: boolean; instNotice: string;
  accountInfo: any; cardNotice: { ok: boolean; text: string } | null;
  /** 「通知管理员」按钮：发出中 / 已通知（原版 acctAskBusy、acctAskNote）。 */
  acctAsk: "" | "busy" | "sent";
  mcpState: McpRuntimeState[]; adminNet: boolean;
  // 弹窗与会话状态标记（纯界面偏好已拆至 ui-prefs.ts）
  searchOpen: boolean;
  searchTab: SearchTab;
  shortcutsOpen: boolean;
  unreadSessions: Record<string, true>;
  awaitingSessions: Record<string, true>;
  exporting: boolean;
  /** C2 Cloud：云端文件的下载状态 */
  downloads: Record<string, CloudDownload>;
  /** C2 Cloud：容器状态（null 是还没问过）；已经撤销的云端步骤，键是「对话:步骤」 */
  cloudState: CloudState | null; cloudUndone: Record<string, true>;
  /** C2 Cloud：自己在容器里用 ! 跑的命令，和 Claude 的命令一起进面板「输出」 */
  cloudBangs: CloudRecord[];
  fetchCloud(): void;
  /** 撤销云端对话里的一处改动；later 是同一个文件之后的改动，服务器会一起放回去，一并记成已撤销。 */
  undoCloud(rec: CloudRecord, later: CloudRecord[]): Promise<boolean>;
  // 动作
  downloadCloudFile(path: string): Promise<void>; showDownload(path: string): void;
  /** 额度重置后的自动继续：取消它 */
  cancelResume(session: string, itemId: number): Promise<void>;
  /** 任务到了单次上限：让它接着做 */
  continueTask(session: string): Promise<void>;
  open(id: string): void; newChat(): void; send(text: string, images: { media_type: string; data: string }[], expectedSession?: string | null): Promise<void>;
  stop(): void; loadOlder(): void; answer(session: string, qid: string, answer: unknown): Promise<void>;
  consentReply(id: string, allow: boolean): void; setConsentMode(mode: ConsentMode): Promise<void>;
  setLocalPref(key: "denyAsk" | "writesInFolder" | "net" | "hooks" | "keepRunning" | "editor" | "askFirst" | "filesPlace" | "exportWork", value: any): Promise<void>;
  saveSnippets(snippets: Snippet[]): void;
  openSettings(tab?: SettingsTab): void; closeSettings(): void;
  openSearch(tab?: SearchTab): void; closeSearch(): void;
  setShortcutsOpen(on: boolean): void;
  exportChat(fmt: ExportFormat): Promise<void>;
  createWorktree(root: string): Promise<void>;
  addAllowedFolder(folderPath: string): Promise<void>;
  /** 弹系统的选文件夹框，选中就加成工作区 */
  pickWorkspace(): Promise<void>;
  fetchCCSettings(): void; saveCCSettings(values: Record<string, any>): void;
  fetchInstructions(): void; saveInstructions(text: string): void;
  fetchAccountInfo(): void; askAdmin(): void; redeemCard(code: string): Promise<void>; redeemMonth(): Promise<void>;
  refreshMcp(): Promise<void>; toggleMcp(name: string, on: boolean): Promise<void>; reconnectMcp(name: string): Promise<void>; importMcp(): Promise<string>; addMcpServer(cfg: McpServerCfg, replace?: string): Promise<{ ok: boolean; message: string }>; removeMcpServer(name: string): Promise<{ ok: boolean; message: string }>;
  setPick(p: Partial<Pick<S, "model" | "effort" | "folder">>): void; togglePlan(): void;
  rename(id: string, title: string): void; archive(id: string, archived: boolean): void; remove(id: string): void; search(q: string): void;
  switchAccount(id: string): Promise<void>; dismissSwitch(): void;
  refreshUpdate(): Promise<void>; inspectUpdate(): Promise<void>; applyUpdate(): Promise<void>; dismissUpdate(): void; revealUpdate(): void;
  c2Action(act: "open" | "window" | "restart" | "pair"): Promise<void>; trustVersion(): Promise<void>;
  startRewind(session: string, at: string | null, text: string, atMs?: number): void; cancelRewind(): void;
  runShell(command: string): Promise<void>; dropShell(id: number): void;
  setPanel(open: boolean): void; togglePanel(): void; setPanelTab(tab: PanelTab): void; closePanelTab(tab: PanelTab): void; setPanelWidth(w: number): void;
  openPanelFile(rel: string, line?: number | null): Promise<void>; closePanelFile(): void;
  setBtwOpen(on: boolean): void;
  startBtw(question: string): Promise<void>;
  finishBtw(): void;
  setCrossOpen(mode: "ref" | "send" | null): void;
  fetchSessionDigest(sessionId: string): Promise<string>;
  sendToSession(sessionId: string, text: string): Promise<void>;
  /** 还没发出去的消息不等了，放回输入框 */
  takeBackSend(id: string): void;
  openSplit(sessionId?: string): void;
  closeSplit(): void;
  swapSplit(): void;
  setSplitRatio(ratio: number): void;
  loadOlderSplit(): void;
  sendSplit(text: string): Promise<boolean>;
  stopSplit(): void;
  undoChange(id: string, quiet?: boolean): Promise<boolean>;
  undoAllChanges(ids: string[]): Promise<{ ok: number; failed: number }>;
  changesSince(session: string, atMs: number): ActivityRecord[];
  restoreSince(session: string, atMs: number): Promise<boolean>;
  runPanelShell(command: string): Promise<void>;
  openInEditor(rel: string, line?: number | null): Promise<void>;
  /** rel 为空就是项目文件夹自己 */ revealInFinder(rel: string): Promise<void>;
  insertDraft(text: string, opts?: { replace?: boolean; select?: [number, number] }): void;
  /** 只在新界面里显示的一行提示（不发给 Claude）。 */
  localNote(text: string, tone?: "err" | "warn"): void;
  /** 按指定会话投递本地提示：若用户已切走则暂存，回到该会话再显示，绝不串会话。 */
  localNoteFor(session: string | null, text: string, tone?: "err" | "warn", handoff?: boolean): void;
}

/** 当前对话的项目文件夹；新对话用底栏选的那个。 */
export function folderOf(s: Pick<S, "current" | "sessions" | "folder">): string {
  if (!s.current) return s.folder;
  return s.sessions.find((c) => c.id === s.current)?.folder || "";
}

let tl: Timeline | null = null;
const pendingSessionNotes = new Map<string, { text: string; tone?: "err" | "warn"; handoff?: boolean }[]>();
function flushSessionNotes(sid: string) {
  if (!tl || tl.session !== sid) return;
  const queued = pendingSessionNotes.get(sid);
  if (!queued?.length) return;
  pendingSessionNotes.delete(sid);
  for (const n of queued) tl.note(n.text, n.tone, n.handoff);
}
let splitTl: Timeline | null = null;
let splitOldestId: number | undefined;
let splitEchoText: string | null = null;
let wantNew = false;
let echoText: string | null = null;
let pendingSendSnap: { folder: string; snapId: string } | null = null;
// null 表示本轮未保存快照，结束时不把这一轮的改动记到上一轮。
const turnSnapshots = new Map<string, string | null>();
const SEND_SNAPSHOT_WAIT_MS = 5000;
let oldestId: number | undefined;
/** 先用本机缓存画出来的那一页（服务器回包到了就清掉）；以及这次打开是什么时候点的，记耗时用 */
let cacheShown: { session: string; events: ChatEvent[] } | null = null;
let openedAt = 0;
let bootMarks = 0;
const mark = (label: string) => { if (bootMarks++ < 40) bootMark(label); };
let searchTimer = 0;
let flashTimer = 0;
let rewinding = false; // 正在等重来出来的新对话：它的第一条不是对话开头
let rewindSeq = 0;
let shellSeq = 0;
let draftSeq = 0;
let actSeq = 0;
const backJobs = new Map<string, Promise<boolean>>();
let exportJob: { session: string; fmt: ExportFormat; events: RawEvent[] } | null = null;
let fullExportJob: { session: string; fmt: "full" | "raw"; parts: string[] } | null = null;
let peekJob: { session: string; events: RawEvent[]; resolve: (s: string) => void; reject: (e: Error) => void; timer: number } | null = null;
/* 照 DSH chat-wait/wait-state.ts：等待行「想得比较久」的门槛（12-02 起不再直接喊暂未响应，见 Chat.tsx Working）是本会话平均首字时间的两倍，最少 10 秒。
   首字时间 = 轮到模型（发出消息 / 工具结果回来）到它第一次出声（思考、回答、调工具）之间的间隔。 */
/** 额度只在发消息后从回复里拿到；刷新（Cmd+R / Cmd+Shift+R）后原版和新界面都没有，先用本机记下的最近一次。 */
const USAGE_KEY = "c2-refresh-usage";
function saveUsageCache(active: string, usage: any) {
  try { if (Array.isArray(usage?.quota) && usage.quota.length) localStorage.setItem(USAGE_KEY, JSON.stringify({ active, at: Date.now(), usage })); } catch { /* */ }
}
function loadUsageCache(active: string): any {
  try {
    const c = JSON.parse(localStorage.getItem(USAGE_KEY) || "null");
    if (!c || c.active !== active || !c.usage) return null;
    return { ...c.usage, cachedAt: c.at };
  } catch { return null; }
}
export interface QuotaWindow { name: string; utilization: number; resets_at: number; reset?: boolean }
/** 额度窗口：已经过了重置时间的按 0% 算，标 reset。 */
export function liveQuota(usage: any, now = Date.now()): QuotaWindow[] {
  const q: QuotaWindow[] = Array.isArray(usage?.quota) ? usage.quota : [];
  return q.map((w) => (w.resets_at && w.resets_at * 1000 <= now ? { ...w, utilization: 0, reset: true } : w));
}

export const WAIT_OVERTIME_MS = 10_000;
/** 轮到模型的那一刻：之后它出声之前都在等它。 */
export const MOVE_TO_MODEL = new Set(["user", "send", "tool_result", "tool_error", "agent_done", "answer", "compaction", "step_done"]);
const FIRST_TOKEN = new Set(["thinking_delta", "thinking", "delta", "text", "tool_call", "web_search", "agent", "question", "plan", "step", "approve"]);
function noteFirstToken(session: string, prevKind: string, prevAt: number, kind: string) {
  if (!MOVE_TO_MODEL.has(prevKind) || !FIRST_TOKEN.has(kind)) return;
  const gap = Date.now() - prevAt;
  if (gap <= 0 || gap > 10 * 60_000) return;
  noteTtft(session, gap);
}
export function overtimeMargin(session: string | null): number {
  return Math.max(2 * avgTtft(session), WAIT_OVERTIME_MS);
}

const LS = "c2-refresh";
const LS_UPD_DISMISS = "c2-refresh-update-dismissed";
let switchingNative = false;
const readSaved = (): Record<string, any> => { try { return JSON.parse(localStorage.getItem(LS) || "{}"); } catch { return {}; } };
const saved = readSaved();
/** 写 c2-refresh 时先读最新存储再合并，不覆盖 ui-prefs.ts 写入的界面偏好键 */
const save = (o: Record<string, unknown>) => {
  Object.assign(saved, o);
  try { localStorage.setItem(LS, JSON.stringify({ ...readSaved(), ...o })); } catch { /* */ }
};

let pickingFolder = false;

export const useC2 = create<S>((set, get) => {
  const sync = (extra?: Partial<S>) => {
    if (tl && tl.session === get().current) {
      set({ items: tl.items, todos: tl.todos, context: tl.context, compactedFrom: tl.compactedFrom, stats: tl.stats, ...extra });
    } else if (extra) {
      set(extra);
    }
  };
  const syncSplit = () => { if (splitTl && splitTl.session === get().splitSession) set({ splitItems: splitTl.items }); };
  const flash = (m: MascotMood, ms = 2600) => { clearTimeout(flashTimer); set({ flash: m }); flashTimer = window.setTimeout(() => set({ flash: null }), ms); };
  const touch = (kind: string) => set({ lastActivity: Date.now(), lastKind: kind });

  // 高频流式增量按动画帧合并（rAF）：同一帧里来的多个 delta / thinking_delta 合并成一次 Timeline 更新和一次 Zustand set，
  // 遇到非增量事件、切换会话或回合结束前立即同步 flush，保证顺序和首字耗时统计完全一致。
  let streamRaf = 0;
  let pendingDelta = "";
  let pendingThink = "";
  let pendingDirty = false;
  let pendingKind = "";
  let pendingAt = 0;
  const resetStream = () => {
    if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
    pendingDelta = ""; pendingThink = ""; pendingDirty = false; pendingKind = ""; pendingAt = 0;
  };
  const flushStream = () => {
    if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
    if (!pendingDelta && !pendingThink && !pendingDirty) return;
    const d = pendingDelta, th = pendingThink, k = pendingKind, at = pendingAt;
    pendingDelta = ""; pendingThink = ""; pendingDirty = false; pendingKind = ""; pendingAt = 0;
    if (tl && tl.session === get().current) {
      tl.removeStarting();
      if (th) tl.apply("thinking_delta", th);
      if (d) tl.apply("delta", d);
      sync(k ? { lastActivity: at || Date.now(), lastKind: k } : undefined);
    }
  };
  const scheduleStream = () => {
    if (!streamRaf) streamRaf = requestAnimationFrame(flushStream);
  };

  let splitRaf = 0;
  let splitDelta = "";
  let splitThink = "";
  let splitDirty = false;
  const resetSplitStream = () => {
    if (splitRaf) { cancelAnimationFrame(splitRaf); splitRaf = 0; }
    splitDelta = ""; splitThink = ""; splitDirty = false;
  };
  const flushSplitStream = () => {
    if (splitRaf) { cancelAnimationFrame(splitRaf); splitRaf = 0; }
    if (!splitDelta && !splitThink && !splitDirty) return;
    const d = splitDelta, th = splitThink;
    splitDelta = ""; splitThink = ""; splitDirty = false;
    if (splitTl && splitTl.session === get().splitSession) {
      splitTl.removeStarting();
      if (th) splitTl.apply("thinking_delta", th);
      if (d) splitTl.apply("delta", d);
      syncSplit();
    }
  };
  const scheduleSplitStream = () => {
    if (!splitRaf) splitRaf = requestAnimationFrame(flushSplitStream);
  };

  // 启动时从同源 IndexedDB 恢复持久化活动记录
  loadAllActivity().then((loaded) => {
    if (!loaded.length) return;
    set((s) => {
      const byId = new Map<string, ActivityRecord>();
      for (const r of loaded) byId.set(r.id, r);
      for (const r of s.activities) byId.set(r.id, r);
      const { kept } = trimRecords([...byId.values()]);
      return { activities: kept };
    });
  }).catch(() => {});

  const appendActivity = (raw: Omit<ActivityRecord, "id"> & { id?: string }) => {
    const s = get();
    const running = s.sessions.filter((c) => c.running);
    const rec: ActivityRecord = {
      ...raw,
      id: raw.id || `act-${Date.now()}-${++actSeq}`,
      at: raw.at || Date.now(),
      conv: raw.conv || (running.length === 1 ? running[0].id : undefined),
    };
    const { kept, droppedIds } = trimRecords([...s.activities, rec]);
    const recFolder = rec.root || folderOf(s);
    const curFolder = folderOf(s);
    const isSame = !curFolder || recFolder === curFolder;
    const isCh = isChangeRecord(rec);
    const unseen = { ...s.unseen };
    if (isSame) {
      const shown = s.panelOpen && s.panelTabs.includes(s.panelTab) ? s.panelTab : "";
      if (isCh && shown !== "changes") unseen.changes++;
      if (!isCh && shown !== "output") unseen.output++;
    }
    set({ activities: kept, unseen });
    putActivity(rec, droppedIds).catch(() => {});
  };

  // 设置写回原版 C2：只在内嵌模式下有意义（浏览器开发模式没有原版窗口可写）。
  const persistToC2 = async (patch: Record<string, unknown>) => {
    if (isEmbedded && !(await writeParentPrefs(patch))) {
      get().localNote("改动仅对本次使用生效。要保留这个设置，请在 C2 Cloud App 中修改。", "warn");
    }
  };
  const changePref = async <K extends PrefKey>(key: K, value: Prefs[K]) => {
    const cmd = KERNEL_CMD[key]?.(value);
    if (cmd) await invoke(...cmd);
    set((s) => ({ prefs: { ...s.prefs, [key]: value } }));
    await persistToC2({ [key]: value });
  };

  /** 把文件夹加到工作区列表最前面，告诉内核，并记下来 */
  const allowFolder = async (path: string) => {
    const folders = [...new Set([path, ...get().prefs.folders])];
    await invoke("set_folders", { folders });
    await persistToC2({ folders });
    set((st) => ({ prefs: { ...st.prefs, folders } }));
  };

  const pushMcp = async (list: McpServerCfg[]) => {
    await prepareMcp(list).catch((e) => console.warn("[mcp] 写脚本", e));
    await invoke("set_mcp", { servers: mcpForKernel(list) });
  };
  /** 改 MCP 列表都走这里：内核收下了才存 */
  const changeMcp = async (next: McpServerCfg[]) => {
    await pushMcp(next);
    set((s) => ({ prefs: { ...s.prefs, mcp: next } }));
    if (isCoreMode) await saveOwnMcp(next);
    else await persistToC2({ mcp: next });
    await get().refreshMcp();
  };
  const officialBridge = isShell && isEmbedded && !isCoreMode;
  const loadPrefsFromC2 = () => Promise.all([invoke<Record<string, string>>("__prefs"), isCoreMode ? loadOwnMcp().catch(() => {}) : undefined]).then(([v]) => {
    let p: any = {}; try { p = JSON.parse(v["c2ly-prefs"] || "{}"); } catch { /* */ }
    const accounts: Account[] = (p.connections || []).map((c: any) => ({ id: String(c.id), name: String(c.name || "C2") }));
    const name = accounts.find((c) => c.id === p.active)?.name || "";
    const official = officialPrefs(p);
    const folders = Array.isArray(p.folders) ? p.folders : [];
    const mcp = isCoreMode ? coreMcp() : (Array.isArray(p.mcp) ? p.mcp : []).filter((m: any) => m && typeof m.name === "string").map(normalizeMcp);
    const prefs: Prefs = {
      folders, lastFolder: p.lastFolder || "", model: p.model || "", effort: p.effort || "",
      name, accounts, active: String(p.active || ""), mcp,
      ...official,
      me: String(p.me?.[p.active] || ""),
    };
    set((s) => ({
      prefs,
      sessions: s.sessions.length ? s.sessions : (readSessionsCache<Session>(prefs.active) || []),
      usage: s.usage || loadUsageCache(prefs.active),
      member: s.member || (isEmbedded ? name : ""),
      model: officialBridge ? prefs.model : saved.model ?? prefs.model,
      effort: officialBridge ? prefs.effort : saved.effort ?? prefs.effort,
      folder: (!officialBridge && (s.folder || saved.folder)) || prefs.lastFolder || prefs.folders[0] || "",
    }));
    // 若刚才已有服务器会话列表到了但 prefs.active 还没回来，这里顺手落一份缓存
    const curSessions = get().sessions;
    if (sessionsFromServer && prefs.active && curSessions.length) saveSessionsCache(prefs.active, onServer(curSessions));
    void loadLocal();
  }).catch(() => {});

  if (officialBridge) window.addEventListener("focus", () => {
    if (get().conn !== "ready" || !(get().settingsTab || officialEdit.pending)) return;
    officialEdit.pending = false;
    void loadPrefsFromC2();
  });

  // 内置核心：core/conn.ts 改了连接或切了账号。换了账号就先把上一个账号的东西清掉
  if (ownsCore) window.addEventListener(PREFS_EVENT, () => {
    const was = get().prefs.active, now = String(readParentPrefs()?.active || "");
    if (was !== now) {
      if (was) forgetAccount({ status: "" });
      set((s) => ({ prefs: { ...s.prefs, active: now, me: String(readParentPrefs()?.me?.[now] || "") } }));
    }
    void loadPrefsFromC2();
  });

  /** 没连上，但正在重连：消息先留着，连上自动发 */
  const reconnecting = () => ["offline", "connecting", "error"].includes(get().status);
  /** 发消息都走这里。Cloud 的服务器会回确认，没确认的重连后重发；desk 照旧。 */
  const chatSend = (msg: any, typed: string, from: SentFrom) => {
    const s = get();
    if (!cloudOn(s)) return control({ t: "chat_send", ...msg });
    return sendAcked({ t: "chat_send", ...msg, place: msg.session ? null : s.newPlace, ask: s.prefs.askFirst }, typed, s.prefs.active, from, reconnecting());
  };
  if (isCoreMode) on("core-outbox", (entries: any) => restoreUnacked(entries));
  /** 没办成的消息把字和图还给人：还停在原处就放回输入框，不然写成提示。why 空着表示原因已经显示过了。 */
  const giveBack = (u: Waiting, why: string) => {
    const s = get(), session = whereOf(u);
    if ((!session || u.rewind) && echoText === u.msg.text) { wantNew = false; echoText = null; rewinding = false; pendingSendSnap = null; }
    if (u.account !== s.prefs.active) return; // 另一个账号写的，不放到这边
    if (u.msg.text === HANDOFF_PROMPT && session === s.handoff) { dropHandoff(); set({ handoff: null }); }
    const images: { media_type: string; data: string }[] = u.msg.images || [];
    const line = `${why || "有一条消息没有发出"}${images.length ? "（图片要重新添加）" : ""}，请再发一次：\n${u.typed}`;
    if (u.from === "split" && s.splitSession === session && splitTl) { flushSplitStream(); splitTl.note(line, "err"); syncSplit(); return; }
    if (u.from === "main" && session === s.current && (u.typed || images.length)) {
      // 重来的字由 rewind 那一路放进输入框
      if (u.rewind && !s.rewind) {
        set({ rewind: { ...u.rewind, text: u.typed, seq: ++rewindSeq } });
        useDrafts.getState().setImgs(`${u.account}::${session}`, images.map(asDraftImg));
        if (why) s.localNote(`${why}，文字已放回输入框。`, "err");
        return;
      }
      set({ draftInsert: { text: u.typed, images, seq: ++draftSeq, lost: why } });
      return;
    }
    if (!session && s.current) { s.localNote(`新对话：${line}`, "err"); return; }
    s.localNoteFor(session, line, "err");
  };
  const REWIND_LOST = "「从这里重来」发出时断了线，不确定服务器收到没有（收到的话左边会多出一个新对话）";
  watchUnacked((u) => giveBack(u, u.rewind ? REWIND_LOST : "有一条消息几分钟都没送达服务器"));

  // ---- C2 Cloud：保存在这台电脑上的对话 ----
  // 列表合在 sessions 里（local: true）；历史、导出、摘要都读本机文件，再照服务器的格式交给 onChat，后面的路一样。
  let localList: LocalConv[] = [];
  // 搜索：服务器和本机各回各的，同一个词的合在一起
  let found = { q: "", server: {} as Record<string, string>, local: {} as Record<string, string> };
  const showHits = (q: string, part: "server" | "local", map: Record<string, string>) => {
    if (q !== get().filter) return;
    if (found.q !== q) found = { q, server: {}, local: {} };
    found[part] = map;
    set({ hits: { ...found.local, ...found.server } });
  };
  const onServer = (list: Session[]) => list.filter((c) => !c.local);
  const account = () => String(get().usage?.me || get().prefs.me || "");
  const isLocal = (id: string | null | undefined) => !!id && !!get().sessions.find((c) => c.id === id)?.local;
  /** 服务器的列表 + 本机的。两边都有时听服务器的；服务器的列表还没来（只有缓存）时听本机的。 */
  const setLists = (server: Session[]) => {
    const was = new Set(get().sessions.filter((c) => c.local).map((c) => c.id));
    const mine = new Set(localList.map((c) => c.id));
    const base = sessionsFromServer ? server : server.filter((c) => !mine.has(c.id));
    const there = new Set(base.map((c) => c.id));
    set({ sessions: base.concat(localList.filter((c) => !there.has(c.id))) });
    // 开着的对话换了地方（两边的事件编号不同）：重新加载，往前翻才接得上
    const st = get();
    for (const id of new Set([st.current, st.splitSession])) {
      if (id && was.has(id) !== isLocal(id) && st.sessions.some((c) => c.id === id)) loadHistory(id);
    }
  };
  const loadLocal = async () => {
    const me = account();
    const list = await listLocal(me);
    if (account() !== me) return; // 等的时候切了账号
    if (!list.length && !localList.length) return;
    localList = list;
    setLists(onServer(get().sessions));
  };
  const localPage = async (id: string, before?: number) => {
    const all = await localEvents(account(), id);
    const end = before ? before - 1 : all.length, from = Math.max(0, end - 400);
    onChat({ t: "history", session: id, before, events: all.slice(from, end), more: from > 0 });
  };
  /** 往对话里发东西之前：只在本机的先送回云端。失败时已经在那个对话里写明原因，再抛出来让发送停下。 */
  const ensureOnServer = async (id: string | null | undefined) => {
    if (id && isLocal(id) && !(await get().sendConvBack(id))) throw new Error("对话没能送回云端");
  };

  const loadHistory = (id: string, before?: number) => {
    set(id === get().current ? { loading: true } : { splitLoading: true });
    (isLocal(id) ? localPage(id, before) : control({ t: "chat_history", session: id, before: before ?? null })).catch((e) => {
      set({ loading: false, splitLoading: false });
      const why = `对话没有加载出来：${e?.message || e}`;
      if (id === get().current) { tl?.note(why, "err"); sync(); } else { splitTl?.note(why, "err"); syncSplit(); }
    });
  };

  // ---- 事件 ----
  onConn((conn, connDetail) => {
    set({ conn, connDetail });
    mark(`conn ${conn}`);
    if (conn === "ready") {
      if (isCoreMode) {
        void loadPrefsFromC2();
        if (!get().status) set({ status: "stopped" });
        return; // the snapshot/live online event triggers chat/history requests once
      }
      syncParentNotifyDedup();
      // 内嵌模式没有握手快照，iframe 刷新后不知道当前连接状态：先问原版设备循环在不在跑。
      // 没在跑就记成 stopped（和原版 c2ly-status 同名），不再等会话列表回来后猜成 online。
      if (isEmbedded) {
        invoke<boolean>("is_running", {}, 5000).then((running) => {
          if (!running && get().status !== "stopped") set({ status: "stopped" });
        }).catch(() => {});
      }
      control({ t: "chat_list" }).catch(() => {});
      get().fetchCCSettings(); // 上下文圆环要按自动压缩阈值算
      loadPrefsFromC2();
      const cur = get().current;
      setOnline(true);
      resendUnacked(get().prefs.active);
      if (cur && !isLocal(cur)) loadHistory(cur); // 重连后补上断开期间的内容
      if (get().applying === "working") set({ applying: "" }); // C2 装完重启后又连上了
      if (!isEmbedded) get().refreshUpdate();
    }
  });
  onInfo((c2) => set({ c2 }));
  // 升级通知：转发模式由本地服务整理；内嵌模式直接接收 c2ly-update 事件并记录在本地。
  const takeUpdate = (payload: any) => {
    if (!payload || typeof payload !== "object" || !payload.version) return;
    const notice: UpdateNotice = {
      version: String(payload.version),
      current: String(payload.current || get().c2?.version || ""),
      notes: String(payload.notes || ""),
      platform: String(payload.platform || ""),
      artifact: payload.artifact || null,
    };
    const dismissedVer = (() => { try { return localStorage.getItem(LS_UPD_DISMISS) || ""; } catch { return ""; } })();
    set({ update: { notice, current: notice.current, dismissed: dismissedVer === notice.version, job: null } });
  };
  on("c2ly-update", (payload: any) => {
    if (isCoreMode) { if (payload?.version) get().localNote(`官方核心有新版 ${payload.version}，等 Urd 更新后就会用上。`); return; }
    if (!isEmbedded) { setTimeout(() => get().refreshUpdate(), 400); return; }
    takeUpdate(payload);
  });
  // iframe 刷新期间推来的更新由父页面 boot.js 记着，启动时补上
  // 延后一拍：这里还在 create() 里，现在 set 会被初始状态盖掉
  if (isEmbedded) setTimeout(() => takeUpdate(readParentLastUpdate()), 0);
  // 刷新后补读原版记着的最近一次额度，不然左下角额度要等 C2 下一次推送才出来
  if (isEmbedded) setTimeout(() => { const u = readParentUsage(); if (u && typeof u === "object" && !get().usage) set({ usage: u }); }, 0);
  let resetsAsked = false;
  /** 换账号：上一个账号的对话、额度、弹窗都清掉 */
  const forgetAccount = (more: Partial<S>) => {
    get().newChat();
    turnSnapshots.clear();
    localList = []; sessionsFromServer = false; resetsAsked = false;
    resetCloudSet(); resetBilling(); resetHandoff(); resetShare(); resetBackup(); resetLocalBackup(); resetNet(); resetResets();
    set({
      sessions: [], consents: [], usage: null, member: "", accountInfo: null, cloudState: null, handoff: null,
      // 这两份按账号存在服务器上：不清的话，设置页显示的是上一个账号的值，长期指令还会存到新账号里
      ccValues: null, ccSaving: false, instructions: null, instSaving: false, instNotice: "",
      ...more,
    });
  };
  watchNetworkBack(() => cloudOn(get()));
  setInterval(() => { if (get().status === "online" && cloudOn(get())) fetchResets(); }, 15 * 60_000);
  on("c2ly-status", (p) => {
    const raw = String(p || "");
    const next = raw.split("|")[0] || raw;
    const prev = get().status;
    set({ status: next });
    setOnline(next === "online");
    if (!isCoreMode) onProxyStatus(raw, cloudOn(get()), (msg) => set({ error: msg })); // 内置核心在 core/conn.ts 处理
    if (next === "online" && get().error === PROXY_BAD) set({ error: "" });
    if (prev === "online" && next !== "online") for (const u of lostRewinds()) giveBack(u, REWIND_LOST);
    if (next === "online" && prev !== "online") resendUnacked(isCoreMode ? readParentPrefs()?.active : get().prefs.active);
    // 冷启动或热切换账号后服务器刚变成 online 时，补拉会话列表、设置和当前历史
    if (next === "online" && (prev !== "online" || get().sessions.length === 0)) {
      control({ t: "chat_list" }).catch(() => {});
      get().fetchCCSettings();
      if (cloudOn(get())) { resetsAsked = true; fetchResets(); }
      loadPrefsFromC2();
      const cur = get().current;
      if (cur && !isLocal(cur)) loadHistory(cur);
    }
  });
  on("c2ly-member", (p: any) => set({ member: p?.name || "" }));
  // C2 Cloud：等登录时回到窗口，剪贴板里的登录代码直接交上去（cloud/settings.ts）
  watchClipboardCode(() => get().accountInfo);
  // C2 Cloud：Claude 登录还剩不到 10 天，一天提醒一次（原版 app.js:280 也提醒，但写在它藏起来的页面里）
  const loginReminder = (a: any) => {
    if (!a.logged_in || !a.login_expires_at) return;
    const left = Math.floor((a.login_expires_at * 1000 - Date.now()) / 86400000);
    if (left > 10) return;
    const day = new Date().toDateString();
    try { if (localStorage.getItem("c2uiLoginNoteDay") === day) return; localStorage.setItem("c2uiLoginNoteDay", day); } catch { /* */ }
    get().localNote(left < 0 ? "Claude 登录已经失效，到 设置 → 云端与登录 重新登录。" : `Claude 登录还有 ${left} 天失效，失效后无法对话。到 设置 → 云端与登录 重新登录。`, "warn");
  };
  on("c2ly-usage", (p: any) => {
    const me = account();
    set({ usage: p }); saveUsageCache(get().prefs.active, p);
    if (p?.cloud && !resetsAsked && get().status === "online") { resetsAsked = true; fetchResets(); }
    if (account() !== me) void loadLocal();
  });
  on("c2ly-policy", (p: any) => { if (p && typeof p === "object" && "network" in p) set({ adminNet: p.network !== false }); });
  on("c2ly-consent", (q: any) => {
    if (!q || !q.id) return;
    set((s) => ({ consents: [...s.consents.filter((c) => c.id !== String(q.id)), { id: String(q.id), tool: q.tool, summary: q.summary, at: Date.now() }] }));
    reportAttention("permission", `${q.tool || "工具"}：${String(q.summary || "等待确认").slice(0, 90)}`, "需要你批准");
  });
  on("c2ly-activity", (a: any) => {
    if (!a || typeof a !== "object" || !a.tool) return;
    appendActivity({
      ...a,
      at: Number(a.at) || Date.now(),
      conv: a.session || a.conv || undefined,
    });
  });
  let sessionsFromServer = false;
  const onChat = (v: any) => {
    if (!v || typeof v !== "object") return;
    // 订阅和工单：里面有带密钥的链接，先于别的处理交过去，不经过时间线和日志
    if (v.t === "event" && !v.session && isBilling(v.kind)) { onBilling(v.kind, String(v.text ?? "")); return; }
    // 分享链接：拿到的人就能看，同样不进记录
    if (v.t === "event" && isShare(v.kind)) { onShare(String(v.session || ""), String(v.text ?? "")); return; }
    if (v.t === "event" && v.kind === "mobile_pair") return; // 带登录链接，只给 core/conn.ts 画二维码
    if (v.t === "event" && isLocalBackup(v.kind)) { onLocalBackup(v.kind, String(v.text ?? "")); return; }
    if (v.t === "event" && isBackup(v.kind)) { onBackup(v.kind, String(v.text ?? "")); return; }
    if (v.t === "event" && isResetEvent(v.kind)) { onResetEvent(v.kind, String(v.text ?? ""), (msg, tone) => get().localNote(msg, tone)); return; }
    const s = get();
    if (v.t === "sessions") {
      const list: Session[] = v.sessions || [];
      if (!sessionsFromServer) { sessionsFromServer = true; mark(`会话列表 ${list.length} 个`); }
      if (s.prefs.active) saveSessionsCache(s.prefs.active, list);
      set((st) => ({ status: st.status || (isEmbedded ? "online" : st.status) }));
      // 服务器少了对话：可能是移到这台电脑了（原版自动移的，或者另一个窗口），看一眼本机
      const now = new Set(list.map((c) => c.id));
      const gone = s.sessions.some((c) => !c.local && !now.has(c.id) && !localList.some((l) => l.id === c.id));
      setLists(list);
      if (gone && cloudOn(get())) void loadLocal();
      return;
    }
    if (v.t === "settings") { set({ ccValues: v.values || {}, ccSaving: false }); return; }
    if (v.t === "instructions") {
      set((st) => ({ instructions: String(v.text ?? ""), instNotice: st.instSaving ? "已保存" : "", instSaving: false }));
      return;
    }
    if (onSettingsMsg(v)) return;
    if (v.t === "account") { set({ accountInfo: v.state || null }); if (v.state?.cloud) loginReminder(v.state); return; }
    if (v.t === "cloud") { set({ cloudState: v.state || {} }); return; }
    // 原版 app.js:1916：管理员已收到通知；没有会话的错误说明没发成，按钮恢复可点。
    if (v.t === "event" && v.kind === "account_ask_ok") { set({ acctAsk: "sent" }); return; }
    if (v.t === "event" && v.kind === "error" && !v.session && s.acctAsk === "busy") set({ acctAsk: "" });
    if (v.t === "card") {
      const when = v.expires_at ? new Date(v.expires_at * 1000).toLocaleString() : "";
      set({ cardNotice: { ok: !!v.ok, text: v.ok ? (when ? `续期成功，有效期至 ${when}` : serverText(String(v.message || "兑换成功"))) : serverText(String(v.message || "兑换失败")) } });
      return;
    }
    if (v.t === "chat_search_hits") {
      if (v.q !== s.filter) return;
      const hits: Record<string, string> = {}; for (const h of v.hits || []) hits[h.session] = h.snippet;
      showHits(v.q, "server", hits); return;
    }
    if (v.t === "transcript" && fullExportJob && v.session === fullExportJob.session) {
      fullExportJob.parts.push(String(v.text || ""));
      if (!v.done) return;
      const job = fullExportJob; fullExportJob = null;
      set({ exporting: false });
      const conv: Partial<Session> = s.sessions.find((c) => c.id === job.session) || {};
      const title = displayTitle(conv.title, "未命名对话");
      const raw = job.parts.join("");
      void import("./export").then(({ fullTranscriptToMarkdown, safeFileName }) => {
        const name = safeFileName(title) + (job.fmt === "raw" ? ".jsonl" : "（完整记录）.md");
        const content = job.fmt === "raw" ? raw : fullTranscriptToMarkdown(title, conv, raw);
        return invoke<string>("save_text", { name, text: content });
      })
        .then((p) => { if (p) get().localNote(`已导出到 ${p}`); })
        .catch((e: any) => get().localNote(`导出失败：${e?.message || e}`, "err"));
      return;
    }
    if (v.t === "history") {
      if (!v.before) { onHandoffHistory(v.session, v.events || []); onHistoryUsers(v.session, v.events || []); }
      if (peekJob && v.session === peekJob.session) {
        peekJob.events = (v.events || []).concat(peekJob.events);
        if (v.more && v.events?.length && peekJob.events.length < 160) return;
        const job = peekJob; peekJob = null;
        clearTimeout(job.timer);
        const conv: Partial<Session> = s.sessions.find((c) => c.id === job.session) || {};
        void import("./export").then(({ exportToMarkdown }) => {
          const md = exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, job.events);
          job.resolve(md.length > 8000 ? md.slice(-8000) : md);
        }).catch(job.reject);
        return;
      }
      if (exportJob && v.session === exportJob.session) {
        exportJob.events = (v.events || []).concat(exportJob.events);
        if (v.more && v.events?.length) return;
        const job = exportJob; exportJob = null;
        set({ exporting: false });
        const conv: Partial<Session> = s.sessions.find((c) => c.id === job.session) || {};
        const title = displayTitle(conv.title, "未命名对话");
        void import("./export").then(({ exportToHtml, exportToMarkdown, safeFileName }) => {
          if (job.fmt === "copy") {
            return navigator.clipboard.writeText(exportToMarkdown(title, conv, job.events))
              .then(() => get().localNote("已复制 Markdown 到剪贴板"));
          }
          const isHtml = job.fmt === "html";
          const name = safeFileName(title) + (isHtml ? ".html" : ".md");
          const text = isHtml ? exportToHtml(title, conv, job.events) : exportToMarkdown(title, conv, job.events);
          return invoke<string>("save_text", { name, text })
            .then((p) => { if (p) get().localNote(`已导出到 ${p}`); });
        }).catch((e: any) => get().localNote(`${job.fmt === "copy" ? "复制" : "导出"}失败：${e?.message || e}`, "err"));
        return;
      }
      if (v.session === s.splitSession && splitTl) {
        if (!v.before) resetSplitStream();
        else flushSplitStream();
        const curSplit = s.sessions.find((c) => c.id === s.splitSession);
        splitTl.loadPage(v.events || [], !!v.before, !!curSplit?.running, !!v.more);
        if (v.events?.length) splitOldestId = v.events[0].id;
        if (!v.before && !curSplit?.running) splitTl.expireCards();
        set({ splitHasMore: !!v.more, splitLoading: false });
        syncSplit();
        if (v.session !== s.current) return;
      }
      if (v.session !== s.current || !tl) return;
      const cur = s.sessions.find((c) => c.id === s.current);
      const evs: ChatEvent[] = v.events || [];
      let same = false;
      if (!v.before) {
        savePage(v.session, evs, !!v.more);
        // 缓存先画的那一页和服务器的一样（对话没在跑、没新内容）：不重画，省得整列闪一下
        same = !!cacheShown && cacheShown.session === v.session && !cur?.running && samePage(cacheShown.events, evs);
        if (openedAt) mark(`历史回来 ${evs.length} 条，点开后 ${Math.round(performance.now() - openedAt)}ms${cacheShown?.session === v.session ? (same ? "（缓存已先画，一致）" : "（缓存已先画，有变化，重画）") : ""}`);
        openedAt = 0; cacheShown = null;
      }
      if (!same) {
        if (!v.before) resetStream();
        else flushStream();
        tl.loadPage(evs, !!v.before, !!cur?.running, !!v.more);
      }
      if (v.events?.length) oldestId = v.events[0].id;
      if (!v.before && !cur?.running) tl.expireCards();
      if (!v.before) {
        flushSessionNotes(v.session);
        const lastAt = evs.length ? (evs[evs.length - 1].at || 0) : 0;
        noteIdleSession(v.session, lastAt);
        const idleMsg = checkIdleAdvice(v.session, tl.context, !!cur?.running, cloudOn(get()), get().handoff === v.session);
        if (idleMsg) tl.note(idleMsg, "warn", true);
      }
      sync({ hasMore: !!v.more, loading: false }); return;
    }
    if (v.t !== "event") return;
    const kind: string = v.kind;
    // 官方窗口里答过了、那一步也做完了：这边只看不答的授权卡片收起来（官方不另外通知）
    if ((kind === "tool_result" || kind === "tool_error") && s.c2?.windowOnly && s.consents.length) set({ consents: [] });
    if (kind === "accepted") { onAccepted(String(v.text || "")); return; }
    if (isConvEvent(kind)) { onConvAnswer(kind, String(v.text || "")); return; }
    if (isFileEvent(kind)) { onFileAnswer(kind, String(v.text || "")); return; }
    if (isUndoEvent(kind)) { onUndoAnswer(kind, String(v.text || "")); return; }
    // 终端输出是你的屏幕内容：先交出去，不进下面任何记录
    if (isTermEvent(kind)) { onTermEvent(kind, String(v.text || "")); return; }
    if (isShellEvent(kind)) { onShellDone(String(v.text || "")); return; }
    if (v.session) onHandoffEvent(v.session, kind, String(v.text ?? ""));
    if (kind === "user") onLanded(v.session, String(v.text ?? ""));
    if (kind === "status" && v.text === "idle") onIdle(v.session);
    if (kind === "error" && exportJob && v.session === exportJob.session) {
      exportJob = null; set({ exporting: false }); get().localNote(`导出失败：${v.text}`, "err"); return;
    }
    if (kind === "error" && fullExportJob && v.session === fullExportJob.session) {
      fullExportJob = null; set({ exporting: false }); get().localNote(`导出失败：${v.text}`, "err"); return;
    }
    if (kind === "created") {
      const opened = onCreated();
      if (wantNew && opened) echoText = opened.msg.text; // 断线时连着写了几条新对话：对上是哪一条
      if (wantNew || !s.current) {
        const sentHere = wantNew;
        wantNew = false;
        resetStream();
        tl = new Timeline(v.session, rewinding ? undefined : null);
        rewinding = false;
        if (echoText != null) { tl.apply("user", echoText); tl.note("正在启动 Claude…", "starting"); }
        set((st) => ({
          current: v.session,
          planBy: { ...st.planBy, [v.session]: st.planBy[""] || false, "": false },
          items: tl!.items, todos: tl!.todos, context: tl!.context, compactedFrom: tl!.compactedFrom, stats: tl!.stats,
        }));
        const bound = sentHere ? pendingSendSnap : null;
        pendingSendSnap = null;
        if (sentHere) turnSnapshots.set(v.session, bound?.snapId ?? null);
        if (bound) void loadRewind().then((rw) => rw.bindSnapshotById(bound.folder, bound.snapId, v.session)).catch(() => {});
        else if (!sentHere) {
          const dir = folderOf(get());
          if (dir) void loadRewind().then((rw) => rw.bindPendingSnapshot(dir, v.session)).catch(() => {});
        }
      }
      control({ t: "chat_list" }).catch(() => {});
      return;
    }
    if (kind === "status") {
      const target = s.sessions.find((c) => c.id === v.session);
      const was = target?.running;
      const nextRunning = v.text === "running";
      const patch: Partial<S> = { sessions: s.sessions.map((c) => (c.id === v.session ? { ...c, running: nextRunning } : c)) };
      if (!nextRunning && v.session) {
        if (s.awaitingSessions[v.session]) {
          const { [v.session]: _drop, ...rest } = s.awaitingSessions;
          patch.awaitingSessions = rest;
        }
        if (was && v.session !== s.current && v.session !== s.splitSession) {
          patch.unreadSessions = { ...s.unreadSessions, [v.session]: true };
        }
      }
      set(patch);
      if (was && v.text === "idle") {
        flash("happy");
        reportAttention("finished", `「${displayTitle(target?.title, "对话")}」已完成`, "Claude 已完成");
        if (v.session === s.current) { flushStream(); tl?.expireCards(); sync(); }
        if (v.session === s.splitSession) { flushSplitStream(); splitTl?.expireCards(); syncSplit(); }
        const dir = target?.folder || (v.session === s.current ? folderOf(get()) : "");
        const snapId = turnSnapshots.get(v.session);
        if (snapId !== null) {
          turnSnapshots.delete(v.session);
          if (dir) void loadRewind().then((rw) => rw.markTurnEnd(dir, v.session, snapId)).catch(() => {});
        }
      }
      return;
    }
    if (kind === "plan" && v.text === "off") { set({ planBy: { ...s.planBy, [v.session]: false } }); return; }
    if (kind === "question") {
      if (v.session) set((st) => ({ awaitingSessions: { ...st.awaitingSessions, [v.session]: true } }));
      reportAttention("question", "Claude 向你提出了一个问题", "等你回答");
    }
    if (kind === "plan" && v.text !== "off") {
      if (v.session) set((st) => ({ awaitingSessions: { ...st.awaitingSessions, [v.session]: true } }));
      reportAttention("plan", "Claude 提交了执行计划，等你审批", "计划待审批");
    }
    if (kind === "approve") {
      if (v.session) set((st) => ({ awaitingSessions: { ...st.awaitingSessions, [v.session]: true } }));
      reportAttention("permission", "Claude 想执行一个操作，等你允许", "需要你批准");
    }
    if ((kind === "delta" || kind === "text" || kind === "thinking_delta" || kind === "tool_call") && v.session && s.awaitingSessions[v.session]) {
      set((st) => {
        if (!st.awaitingSessions[v.session]) return st;
        const { [v.session]: _drop, ...rest } = st.awaitingSessions;
        return { awaitingSessions: rest };
      });
    }
    if (kind === "queued") { if (!v.session || v.session === s.current) { flushStream(); tl?.note(/restarting for an update/.test(String(v.text)) ? "服务器正在更新，你的消息已经存下，更新完会自动开始。" : "服务器繁忙，你的消息正在排队，请稍等…"); sync({ lastActivity: Date.now(), lastKind: "queued" }); } return; }
    if (kind === "error" && !v.session) {
      // C2 Cloud 设置页的出错（登录、记忆、插件、容器）：开着「云端与登录」或「插件」页就显示在页里
      const r = onSettingsError(String(v.text ?? ""), s.accountInfo, s.settingsTab === "cloud" || s.settingsTab === "plugins");
      if (r.clearLink && s.accountInfo) set({ accountInfo: { ...s.accountInfo, login_url: null } });
      if (!r.handled) set({ error: serverText(String(v.text ?? "")) });
      const back = !r.handled && onRefused("", String(v.text ?? ""));
      if (back) giveBack(back, "");
      // 服务器拒绝了保存：不会再有 settings / instructions 回包，把控件放开（原版 app.js:3134）
      if (s.ccSaving || s.instSaving) set({ ccSaving: false, instSaving: false });
      return;
    }
    if (kind === "error") {
      const back = onRefused(v.session, String(v.text ?? ""));
      if (back) queueMicrotask(() => giveBack(back, "")); // 先让下面把原因写进对话
    }
    if (v.session === s.splitSession && splitTl) {
      if (kind === "delta" || kind === "thinking_delta") {
        if (kind === "delta") { if (splitThink) flushSplitStream(); splitDelta += (v.text ?? ""); }
        else { if (splitDelta) flushSplitStream(); splitThink += (v.text ?? ""); }
        scheduleSplitStream();
      } else if (kind === "agent_text") {
        if (splitDelta || splitThink) flushSplitStream();
        splitTl.apply(kind, v.text);
        splitDirty = true;
        scheduleSplitStream();
      } else {
        flushSplitStream();
        splitTl.removeStarting();
        if (kind === "user" && splitEchoText != null && v.text === splitEchoText) {
          splitEchoText = null;
          syncSplit();
        } else {
          if (kind === "user") splitEchoText = null;
          const was = splitTl.context;
          splitTl.apply(kind, v.text);
          if (v.session !== s.current) adviseContext(splitTl, was);
          syncSplit();
        }
      }
      if (v.session !== s.current) return;
    }
    if (v.session !== s.current || !tl) {
      if (kind === "error" && v.text !== "stopped by the user") {
        flash("error");
        reportAttention("error", serverText(String(v.text || "执行出错")).slice(0, 90), "任务出错");
      }
      return;
    }
    const prevKind = pendingKind || s.lastKind;
    const prevAt = pendingAt || s.lastActivity;
    noteFirstToken(v.session, prevKind, prevAt, kind);
    if (kind === "delta" || kind === "thinking_delta") {
      if (kind === "delta") { if (pendingThink) flushStream(); pendingDelta += (v.text ?? ""); }
      else { if (pendingDelta) flushStream(); pendingThink += (v.text ?? ""); }
      pendingKind = kind;
      pendingAt = Date.now();
      scheduleStream();
      return;
    }
    if (kind === "agent_text") {
      if (pendingDelta || pendingThink) flushStream();
      tl.removeStarting();
      tl.apply(kind, v.text);
      pendingDirty = true;
      pendingKind = kind;
      pendingAt = Date.now();
      scheduleStream();
      return;
    }
    flushStream();
    tl.removeStarting();
    if (kind === "user" && echoText != null && v.text === echoText) { echoText = null; sync({ lastActivity: Date.now(), lastKind: "user" }); return; }
    if (kind === "user") echoText = null;
    if (kind === "error" && v.text !== "stopped by the user") {
      flash("error");
      reportAttention("error", serverText(String(v.text || "执行出错")).slice(0, 90), "任务出错");
    }
    if (kind === "compaction") flash("compacting", 3000);
    const was = tl.context;
    tl.apply(kind, v.text);
    if (kind === "user" || kind === "text" || kind === "stats") touchIdleSession(v.session);
    adviseContext(tl, was);
    sync({ lastActivity: Date.now(), lastKind: kind });
  };
  /** 停在长对话里超过 1 小时未动，每 5 分钟检查一次，提前提醒带摘要开新对话。 */
  setInterval(() => {
    const st = get();
    if (!tl || !st.current || tl.session !== st.current) return;
    const running = !!st.sessions.find((c) => c.id === st.current)?.running;
    const msg = checkIdleAdvice(st.current, tl.context, running, cloudOn(st), st.handoff === st.current);
    if (msg) { tl.note(msg, "warn", true); sync(); }
  }, 5 * 60_000);
  /** C2 Cloud：上下文第一次越过 130k 时提醒一次，带「带摘要开新对话」（照原版）。正在写交接摘要时不说。 */
  const adviseContext = (t: Timeline, was: number) => {
    if (was < CTX_ADVICE_AT && t.context >= CTX_ADVICE_AT && cloudOn(get()) && get().handoff !== t.session) t.note(ctxAdvice(t.context), "warn", true);
  };

  // ---- C2 Cloud：接力 ----
  /** 带着摘要开新对话：文件夹、运行位置跟原对话一样，摘要放进输入框由用户看过再发。 */
  const carryOver = (session: string, summary: string) => {
    const s = get(), from = s.sessions.find((c) => c.id === session);
    if (from?.on_computer && from.folder) { set({ folder: from.folder }); save({ folder: from.folder }); }
    s.newChat();
    if (from) set({ newPlace: from.on_computer ? "computer" : "cloud" });
    set({ draftInsert: { text: withIntro(summary), seq: ++draftSeq, note: HANDOFF_READY } });
  };
  const endHandoff = ({ session, summary }: { session: string; summary: string | null }) => {
    if (get().handoff === session) set({ handoff: null });
    if (!summary) { get().localNoteFor(session, "没有写出交接摘要，没有开新对话。", "warn"); return; }
    // 还停在原对话、输入框也空着才直接换过去；不然留着，用户点了再开
    const typing = !!document.querySelector<HTMLTextAreaElement>(".composer-wrap textarea")?.value.trim();
    if (get().current === session && !typing) { carryOver(session, summary); return; }
    keepSummary(session, summary);
    get().localNoteFor(session, "交接摘要写好了。", undefined, true);
  };
  on("c2ly-chat", onChat);
  start();

  // 首屏同步补读当前账号缓存的会话列表：冷启 / Cmd+R 第 1 帧就能画出侧栏和首页热力图，不必空等远端 chat_list
  const bootSessions: Session[] = (() => {
    try {
      const liveActive = isEmbedded ? readParentPrefs()?.active : undefined;
      const storedActive = liveActive || JSON.parse(localStorage.getItem("c2ly-prefs") || "{}")?.active;
      return (storedActive ? readSessionsCache<Session>(String(storedActive)) : null) || [];
    } catch { return []; }
  })();

  return {
    conn: "connecting", status: "", member: "", usage: null,
    sessions: bootSessions, current: null,
    items: [], todos: [], context: 0, compactedFrom: null, stats: emptyStats(), hasMore: false, loading: false,
    consents: [],
    prefs: {
      folders: [], lastFolder: "", model: "", effort: "", name: "", accounts: [], active: "", snippets: [], editor: "vscode",
      consent: "skip", denyAsk: false, writesInFolder: false, net: true, hooks: false, keepRunning: false, mcp: [], askFirst: false, filesPlace: "", exportWork: false, me: "",
    },
    model: "", effort: "", folder: "", planBy: {}, newPlace: "computer",
    filter: "", hits: {},
    flash: null, lastActivity: Date.now(), lastKind: "",
    error: "",
    switchJob: null,
    update: null, applying: "",
    c2: null, ctlJob: null,
    rewind: null, shell: [],
    activities: [],
    panelOpen: !!saved.panelOpen,
    panelTab: (saved.panelTab as PanelTab) || "changes",
    panelTabs: openTabs(saved),
    panelWidth: Number(saved.panelWidth) || 400,
    panelFile: null,
    panelFileLine: null,
    unseen: { changes: 0, output: 0 },
    draftInsert: null,
    handoff: null,
    async startHandoff(id) {
      const s = get(), session = id || s.current;
      if (!session) { set({ error: "先打开一个对话。" }); return; }
      const ready = takeSummary(session);
      if (ready) { carryOver(session, ready); return; }
      if (s.handoff) { s.localNoteFor(session, s.handoff === session ? "正在写交接摘要，写好后会带进新对话。" : "正在给另一个对话写交接摘要，等它写完再试。", "warn"); return; }
      if (s.sessions.find((c) => c.id === session)?.running) { s.localNoteFor(session, "这个对话还在运行，等它停下再试。", "warn"); return; }
      set({ handoff: session });
      try {
        await ensureOnServer(session);
      } catch { set({ handoff: null }); return; } // 原因已经写在那个对话里
      if (get().handoff !== session) return; // 等的时候切了账号
      get().localNoteFor(session, "正在写交接摘要，写好后会带进新对话。");
      watchHandoff(session, endHandoff);
      try {
        await chatSend({ session, text: HANDOFF_PROMPT, model: s.model || null, effort: s.effort || null, images: [], folder: null, plan: false }, "/handoff", "other");
      } catch (e: any) {
        dropHandoff(); set({ handoff: null });
        get().localNoteFor(session, `交接摘要没有开始写：${e?.message || e}`, "err");
      }
    },
    convMove: null,
    btwOpen: false,
    btwReturnSession: null,
    crossOpen: null,
    splitSession: null,
    splitRatio: Number(saved.splitRatio) || 0.5,
    splitItems: [],
    splitHasMore: false,
    splitLoading: false,
    settingsTab: null,
    ccValues: null, ccSaving: false,
    instructions: null, instSaving: false, instNotice: "",
    accountInfo: null, cardNotice: null, acctAsk: "",
    mcpState: [], adminNet: true,
    searchOpen: false,
    searchTab: "all",
    shortcutsOpen: false,
    unreadSessions: {},
    awaitingSessions: {},
    exporting: false,
    downloads: {},
    cloudState: null, cloudUndone: {}, cloudBangs: [],

    fetchCloud() { control({ t: "cloud_get" }).catch(() => {}); },
    async undoCloud(rec, later) {
      if (!rec.ok || rec.undone || rec.running || !rec.path) return false;
      const err = await cloudUndo(rec.conv, rec.id);
      if (err !== null) { get().localNoteFor(rec.conv, `${rec.path}：没有撤销（${err}）`, "err"); return false; }
      set((st) => {
        const u = { ...st.cloudUndone, [`${rec.conv}:${rec.id}`]: true as const };
        for (const x of later) u[`${x.conv}:${x.id}`] = true;
        return { cloudUndone: u };
      });
      useUploads.setState((s) => ({ landed: s.landed + 1 })); // 文件面板跟着刷新
      return true;
    },

    async downloadCloudFile(path) {
      const put = (d: CloudDownload) => set((st) => ({ downloads: { ...st.downloads, [path]: d } }));
      if (get().downloads[path]?.state === "busy") return;
      put({ state: "busy", got: 0, size: 0 });
      try {
        const local = await downloadCloud(path, (got, size) => put({ state: "busy", got, size }));
        put({ state: "done", got: 0, size: 0, local });
      } catch (e: any) {
        put({ state: "bad", got: 0, size: 0, error: e?.message || String(e) });
      }
    },
    showDownload(path) {
      const d = get().downloads[path];
      if (d?.local) invoke("download_show", { path: d.local }).catch((e: any) => {
        // 已经被挪走或删了：回到「下载」，能再下一次
        set((st) => { const { [path]: _gone, ...rest } = st.downloads; return { downloads: rest }; });
        get().localNote(`打不开文件夹：${e?.message || e}`, "warn");
      });
    },
    async cancelResume(session, itemId) {
      try {
        await control({ t: "chat_stop", session });
        tl?.cancelResume(itemId); sync();
        splitTl?.cancelResume(itemId); syncSplit();
      } catch (e: any) { get().localNoteFor(session, `没能取消：${e?.message || e}`, "err"); }
    },
    async continueTask(session) {
      const s = get();
      if (session === s.splitSession && session !== s.current) { await s.sendSplit("继续"); return; }
      return s.send("继续", [], session);
    },

    openSearch(tab = "all") { set({ searchOpen: true, searchTab: tab }); },
    closeSearch() { set({ searchOpen: false }); },
    setShortcutsOpen(on) { set({ shortcutsOpen: on }); },
    async exportChat(fmt) {
      const cur = get().current;
      if (!cur || get().exporting) return;
      if (isLocal(cur) && (fmt === "full" || fmt === "raw")) { get().localNote("保存在这台电脑上的对话没有完整记录，可以导出 Markdown 或 HTML；要完整记录先送回云端。", "warn"); return; }
      set({ exporting: true });
      try {
        if (isLocal(cur)) {
          const events = await localEvents(account(), cur);
          exportJob = { session: cur, fmt, events: [] };
          onChat({ t: "history", session: cur, events, more: false });
        } else if (fmt === "full" || fmt === "raw") {
          fullExportJob = { session: cur, fmt, parts: [] };
          await control({ t: "chat_transcript", session: cur });
        } else {
          exportJob = { session: cur, fmt, events: [] };
          await control({ t: "chat_export", session: cur });
        }
      } catch (e: any) {
        exportJob = null; fullExportJob = null;
        set({ exporting: false });
        get().localNote(`导出失败：${e?.message || e}`, "err");
      }
    },
    async createWorktree(root) {
      if (!root) { get().localNote("请先选择一个项目文件夹再建 worktree", "warn"); return; }
      try {
        const path = await invoke<string>("new_worktree", { root }, 20000);
        if (!path) return;
        await allowFolder(path);
        get().setPick({ folder: path });
        get().newChat();
        const { applyWorktreeInclude, formatWorktreeIncludeNote } = await import("./worktree");
        const inc = await applyWorktreeInclude(root, path).catch(() => null);
        const incNote = inc ? formatWorktreeIncludeNote(inc) : "";
        const tone = inc && (inc.error || inc.failed.length) ? "warn" : undefined;
        get().localNote(`已新建 Git Worktree：${path}${incNote ? `（${incNote}）` : ""}`, tone);
      } catch (e: any) {
        get().localNote(`新建 worktree 失败：${e?.message || e}`, "err");
      }
    },
    async addAllowedFolder(folderPath) {
      const clean = folderPath.trim();
      if (!clean) return;
      try {
        await allowFolder(clean);
        // 新对话：直接选中，按钮上的名字会变，不用再提示。对话中：当前工作区不变，告诉 Claude 多了一个能用的文件夹
        if (!get().current) get().setPick({ folder: clean });
        else get().insertDraft(`另外你也可以访问这个文件夹：${clean} `);
      } catch (e: any) {
        get().localNote(`添加工作区失败：${e?.message || e}`, "err");
      }
    },
    async pickWorkspace() {
      if (pickingFolder) return;
      pickingFolder = true;
      try {
        const r = await native.call<{ paths?: string[]; cancelled?: boolean }>("dlg.open", { dirsOnly: true, title: "选择工作区文件夹" }, 600_000);
        const p = r.paths?.[0];
        // 内核和会话里的文件夹在 Windows 上都是反斜杠，换成一样的写法，免得同一个文件夹出现两次
        if (p) await get().addAllowedFolder(IS_WIN ? p.replace(/\//g, "\\") : p);
      } catch (e: any) {
        get().localNote(`打不开选文件夹窗口：${e?.message || e}`, "err");
      } finally { pickingFolder = false; }
    },

    open(id) {
      if (id === get().current && tl) return;
      resetStream();
      tl = new Timeline(id); oldestId = undefined; echoText = null; wantNew = false; rewinding = false;
      openedAt = performance.now(); cacheShown = null;
      const t0 = openedAt;
      const memHit = peekPage(id);
      const running = !!get().sessions.find((c) => c.id === id)?.running;
      if (memHit) {
        // 内存命中（已打开过或侧栏按下已预取）：同步直接画出，0ms 无空白帧
        tl.loadPage(memHit.events, false, running, memHit.more);
        if (!running) tl.expireCards();
        if (memHit.events.length) oldestId = memHit.events[0].id;
        cacheShown = { session: id, events: memHit.events };
      }
      const queued = pendingSessionNotes.get(id);
      if (queued?.length) {
        for (const n of queued) tl.note(n.text, n.tone, n.handoff);
      }
      set((st) => {
        const unreadSessions = st.unreadSessions[id]
          ? (() => { const { [id]: _d, ...r } = st.unreadSessions; return r; })()
          : st.unreadSessions;
        return {
          current: id,
          unreadSessions,
          items: tl!.items,
          todos: tl!.todos,
          context: tl!.context,
          compactedFrom: tl!.compactedFrom,
          stats: tl!.stats,
          hasMore: memHit ? memHit.more : false,
          rewind: null,
          panelFile: null,
          lastKind: "",
        };
      });
      loadHistory(id);
      if (memHit) {
        mark(`内存缓存瞬画 ${memHit.events.length} 条，0ms`);
        return;
      }
      void readPage(id).then((page) => {
        // 服务器已经回了、或者已经切走了，就不用缓存
        if (!page || !tl || tl.session !== id || get().current !== id || openedAt !== t0) return;
        const stillRunning = !!get().sessions.find((c) => c.id === id)?.running;
        tl.loadPage(page.events, false, stillRunning, page.more);
        if (!stillRunning) tl.expireCards();
        if (page.events.length) oldestId = page.events[0].id;
        cacheShown = { session: id, events: page.events };
        sync({ hasMore: page.more });
        mark(`缓存先画 ${page.events.length} 条，点开后 ${Math.round(performance.now() - t0)}ms`);
      });
    },
    newChat() { resetStream(); tl = null; wantNew = false; echoText = null; rewinding = false; noteIdleSession(null, 0); set({ current: null, items: [], todos: [], context: 0, compactedFrom: null, stats: emptyStats(), hasMore: false, rewind: null, panelFile: null, newPlace: "computer" }); },
    async send(typed, images, expectedSession) {
      const s = get();
      const cur = s.current;
      if (expectedSession !== undefined && cur !== expectedSession) {
        get().localNoteFor(expectedSession, "发送准备期间切换了会话，已取消本次发送以免发错会话", "warn");
        throw new Error("session changed");
      }
      const rw = s.rewind;
      if (isLocal(rw ? rw.session : cur)) {
        await ensureOnServer(rw ? rw.session : cur);
        if (get().current !== cur) { get().localNoteFor(cur, "对话已送回云端；期间切换了会话，这条消息没有发出", "warn"); throw new Error("session changed"); }
      }
      const createsNewSession = !cur || !!rw;
      const snapDir = folderOf(s);
      let takenSnap: { folder: string; snapId: string } | null = null;
      if (snapDir) {
        try {
          const rwMod = await loadRewind();
          // 新会话和 chat_rewind 都会创建新分支会话：先暂不绑定到旧会话 cur，等 created 拿到新 sessionId 后精确绑定
          const snap = await rwMod.takeSnapshot(snapDir, {
            session: createsNewSession ? null : cur,
            label: typed.slice(0, 60),
            kind: "turn",
            backgroundPrune: true,
            maxWaitMs: SEND_SNAPSHOT_WAIT_MS,
          });
          takenSnap = { folder: snapDir, snapId: snap.id };
          // 跳过了哪些文件不在这里提示，回退确认框里会列出来
        } catch (e: any) {
          const msg = e?.message || String(e);
          if (msg !== "原生通道不可用" && !/不适合作为快照工作区/.test(msg)) {
            get().localNoteFor(cur, `本轮未拍下文件快照（${msg}），消息将继续发送`, "warn");
          }
        }
        // 等待快照期间可能切换会话、账号或工作区。
        const current = get();
        if (current.current !== cur || current.prefs.active !== s.prefs.active || folderOf(current) !== snapDir) {
          get().localNoteFor(cur, "发送准备期间会话、账号或工作区发生变化，已取消发送", "warn");
          throw new Error("send target changed");
        }
      }
      // ! 跑过的命令和输出放在前面（格式同 Claude Code 和原版 cli.js）
      const done = s.shell.filter((r) => !r.running);
      // 没跑起来的（云端服务器拒绝、没回应）不告诉 Claude，发出后一起清掉
      const notes = done.filter((r) => !r.never).map((r) => `<bash-input>${r.command}</bash-input>\n<bash-stdout>${r.out}</bash-stdout>` + (r.code ? `\n<bash-exit-code>${r.code}</bash-exit-code>` : "")).join("\n\n");
      const text = notes ? notes + "\n\n" + typed : typed;
      if (createsNewSession) { wantNew = true; echoText = text; pendingSendSnap = takenSnap; }
      const snapshotSession = createsNewSession ? null : cur;
      const previousSnap = snapshotSession ? turnSnapshots.get(snapshotSession) : undefined;
      if (snapshotSession) turnSnapshots.set(snapshotSession, takenSnap?.snapId ?? null);
      try {
        touch("send"); // 等待行从这一刻算「轮到模型」
        if (rw) {
          rewinding = true;
          set((st) => ({ planBy: { ...st.planBy, "": !!st.planBy[cur || ""] } })); // 新对话沿用计划模式
          await sendRewind({ t: "chat_rewind", session: rw.session, at: rw.at || undefined, text, model: s.model || null, effort: s.effort || null, images, plan: !!s.planBy[cur || ""] }, typed, s.prefs.active, rw);
          set({ rewind: null });
        } else {
          await chatSend({ session: cur, text, model: s.model || null, effort: s.effort || null, images,
            folder: !cur ? s.folder || null : null, plan: !!s.planBy[cur || ""] }, typed, "main");
        }
        if (done.length) set((st) => ({ shell: st.shell.filter((r) => !done.includes(r)) }));
      } catch (e) {
        wantNew = false; echoText = null; rewinding = false; pendingSendSnap = null;
        if (snapshotSession) {
          if (previousSnap === undefined) turnSnapshots.delete(snapshotSession);
          else turnSnapshots.set(snapshotSession, previousSnap);
        }
        get().localNoteFor(cur, `没有发出：${e instanceof Error ? e.message : String(e)}`, "err");
        throw e;
      }
    },
    stop() {
      const c = get().current;
      if (c && c === get().handoff) { dropHandoff(); set({ handoff: null }); get().localNote("已停下，没有开新对话。"); } // 只写了一半的摘要不带走
      if (c) control({ t: "chat_stop", session: c }).catch(() => {});
    },
    loadOlder() { const c = get().current; if (c && oldestId !== undefined) loadHistory(c, oldestId); },
    async answer(session, qid, answer) {
      await control({ t: "chat_answer", session, id: qid, answer });
      set((st) => {
        if (!st.awaitingSessions[session]) return st;
        const { [session]: _drop, ...rest } = st.awaitingSessions;
        return { awaitingSessions: rest };
      });
    },
    async consentReply(id, allow) {
      try {
        const delivered = await invoke("consent_reply", { id, allow });
        set((s) => ({ consents: s.consents.filter((c) => c.id !== id) }));
        if (delivered === false) get().localNote("这条权限请求已结束。", "warn");
      } catch {
        get().localNote("权限选择发送失败，请重试。", "err");
      }
    },
    async setConsentMode(mode) {
      try {
        await changePref("consent", mode);
      } catch (e: any) {
        get().localNote(`切换权限档位失败：${e?.message || String(e)}`, "err");
      }
    },
    async setLocalPref(key, value) {
      try {
        await changePref(key, value);
      } catch (e: any) {
        get().localNote(`更新设置失败：${e?.message || String(e)}`, "err");
      }
    },
    saveSnippets(snippets) {
      void changePref("snippets", snippets);
    },
    openSettings(tab = "general") {
      if (officialBridge && get().conn === "ready") void loadPrefsFromC2();
      set({ settingsTab: tab, cardNotice: null, instNotice: "" });
      if (tab === "mcp") get().refreshMcp();
      if (tab === "account" || tab === "cloud") get().fetchAccountInfo();
    },
    closeSettings() { set({ settingsTab: null }); },
    fetchCCSettings() { control({ t: "settings_get" }).catch(() => {}); },
    saveCCSettings(values) {
      set({ ccSaving: true });
      control({ t: "settings_set", values }).catch((e: any) => {
        set({ ccSaving: false });
        get().localNote(`保存 Claude Code 设置失败：${e?.message || String(e)}`, "err");
      });
    },
    fetchInstructions() { control({ t: "instructions_get" }).catch(() => {}); },
    saveInstructions(text) {
      set({ instSaving: true, instNotice: "", instructions: text });
      control({ t: "instructions_set", text }).catch((e: any) => {
        set({ instSaving: false });
        get().localNote(`保存长期指令失败：${e?.message || String(e)}`, "err");
      });
    },
    fetchAccountInfo() { control({ t: "account_get" }).catch(() => {}); },
    askAdmin() {
      set({ acctAsk: "busy" });
      control({ t: "account_ask" }).catch(() => set({ acctAsk: "" }));
    },
    async redeemCard(code) {
      set({ cardNotice: null });
      if (parseInvite(code)) { set({ cardNotice: { ok: false, text: "这是加入码，用来添加账号，不能续期。" } }); return; }
      try { await control({ t: "redeem_card", code: code.trim() }); }
      catch (e: any) { set({ cardNotice: { ok: false, text: e?.message || String(e) } }); }
    },
    async redeemMonth() {
      set({ cardNotice: null });
      try { await control({ t: "redeem_month" }); }
      catch (e: any) { set({ cardNotice: { ok: false, text: e?.message || String(e) } }); }
    },
    async refreshMcp() {
      try {
        const st = await invoke<McpRuntimeState[]>("mcp_status");
        if (JSON.stringify(st) !== JSON.stringify(get().mcpState)) set({ mcpState: st });
      } catch { /* */ }
    },
    async toggleMcp(name, on) {
      const next = get().prefs.mcp.map((m) => {
        if (m.name !== name) return m;
        const { off: _off, ...rest } = m;
        return on ? rest : { ...rest, off: true };
      });
      try { await changeMcp(next); } catch (e: any) { get().localNote(`更新 MCP 失败：${e?.message || String(e)}`, "err"); }
    },
    async reconnectMcp(name) {
      try { set({ mcpState: await invoke<McpRuntimeState[]>("mcp_reconnect", { name: mcpKey(name) }) }); }
      catch { await get().refreshMcp(); }
    },
    async importMcp() {
      try {
        const r = await invoke<{ servers: McpServerCfg[]; found: string[]; skipped: string[] }>("import_mcp");
        if (!r.found.length) return "没找到 Claude Desktop 或 Claude Code 的 MCP 配置。";
        const have = get().prefs.mcp;
        const added = r.servers.filter((m) => !have.some((x) => sameMcp(x.name, m.name)));
        if (added.length) await changeMcp([...have, ...added]);
        const skipped = r.skipped.length ? ` 远程服务器内核接不了，没有导入：${r.skipped.join("、")}。` : "";
        return (added.length ? `已导入 ${added.length} 个 MCP 服务器：${added.map((x) => x.name).join("、")}。` : "没有发现新的 MCP 配置。") + skipped;
      } catch (e: any) {
        return `导入失败：${e?.message || String(e)}`;
      }
    },
    /** 加一个；replace 或同名的已有时换掉那一个，位置不变 */
    async addMcpServer(cfg, replace = cfg.name) {
      const prev = get().prefs.mcp;
      const at = prev.findIndex((m) => sameMcp(m.name, replace));
      try {
        await changeMcp(at < 0 ? [...prev, cfg] : prev.map((m, i) => (i === at ? cfg : m)));
        return { ok: true, message: at < 0 ? `已添加 ${cfg.name}` : `已更新 ${cfg.name}` };
      } catch (e: any) {
        return { ok: false, message: `保存 ${cfg.name} 失败：${e?.message || String(e)}` };
      }
    },
    async removeMcpServer(name) {
      const prev = get().prefs.mcp;
      const next = prev.filter((m) => !sameMcp(m.name, name));
      if (next.length === prev.length) return { ok: true, message: `列表里没有 ${name}` };
      try {
        await changeMcp(next);
        return { ok: true, message: `已删除 ${name}` };
      } catch (e: any) {
        return { ok: false, message: `删除 ${name} 失败：${e?.message || String(e)}` };
      }
    },
    setPick(p) {
      set(p);
      if (officialBridge) {
        const { folder, ...patch } = p;
        void persistToC2(folder === undefined ? patch : { ...patch, lastFolder: folder });
      } else save(p);
    },
    togglePlan() { const k = get().current || ""; set((s) => ({ planBy: { ...s.planBy, [k]: !s.planBy[k] } })); },
    rename(id, title) { control({ t: "chat_rename", session: id, title }).catch(() => {}); },
    archive(id, archived) { control({ t: "chat_archive", session: id, archived }).catch(() => {}); if (archived && id === get().current) get().newChat(); },
    remove(id) {
      if (isLocal(id)) {
        removeLocal(account(), id).catch((e) => get().localNote(`没有删掉：${e?.message || e}`, "err")).then(loadLocal);
        if (id === get().current) get().newChat();
        return;
      }
      control({ t: "chat_delete", session: id }).catch(() => {}); if (id === get().current) get().newChat();
    },
    reloadLocal: loadLocal,
    async moveConvHere(id, auto = false) {
      const me = account();
      const busy = get().convMove;
      if (busy) { if (!auto) get().localNote("正在搬另一个对话，等它搬完再移。", "warn"); return false; }
      if (!me || !isOnline()) { if (!auto) get().localNote("没有连上服务器，先等连接恢复。", "warn"); return false; }
      set({ convMove: { id, to: "here" } });
      try {
        await moveHere(me, id, loadLocal, (done, size) => set({ convMove: { id, to: "here", done, size } }));
        // 开着的话会从本机重新加载一遍，提示排在加载完之后
        const q = pendingSessionNotes.get(id) || [];
        q.push({ text: "这个对话已移到这台电脑，服务器上已清除。", tone: undefined });
        pendingSessionNotes.set(id, q);
        setLists(onServer(get().sessions).filter((c) => c.id !== id));
        return true;
      } catch (e: any) {
        if (!auto) get().localNoteFor(id, `没有移走，对话仍在服务器上：${e?.message || e}`, "err");
        return false;
      } finally {
        set({ convMove: null });
        void loadLocal();
        control({ t: "chat_list" }).catch(() => {});
      }
    },
    sendConvBack(id) {
      // 同一个对话同时要送两次（点了菜单又发消息）：等同一趟
      const going = backJobs.get(id);
      if (going) return going;
      const job = (async () => {
        const fail = (why: string) => { get().localNoteFor(id, `没能送回云端，对话仍在这台电脑上：${why}`, "err"); return false; };
        // 后台在搬别的对话：排在它后面，不叫人再发一次
        while (get().convMove) await new Promise<void>((ok) => { const off = useC2.subscribe((st) => { if (!st.convMove) { off(); ok(); } }); });
        if (!isOnline()) return fail("没有连上服务器");
        set({ convMove: { id, to: "back" } });
        try { await sendBack(account(), id, (done, size) => set({ convMove: { id, to: "back", done, size } })); } catch (e: any) { return fail(e?.message || String(e)); } finally { set({ convMove: null }); }
        localList = localList.filter((c) => c.id !== id);
        const st = get();
        set({ sessions: st.sessions.map((c) => { if (c.id !== id || !c.local) return c; const { local: _l, size: _s, ...rest } = c; return rest; }) });
        for (const open of new Set([st.current, st.splitSession])) if (open === id) loadHistory(id);
        control({ t: "chat_list" }).catch(() => {});
        return true;
      })().finally(() => backJobs.delete(id));
      backJobs.set(id, job);
      return job;
    },
    search(q) {
      const filter = q.trim().toLowerCase();
      set({ filter, hits: filter.length < 2 ? {} : get().hits });
      clearTimeout(searchTimer);
      if (filter.length >= 2) searchTimer = window.setTimeout(() => {
        control({ t: "chat_search", q: filter }).catch(() => {});
        // 本机的对话在本机搜（断线时也行），两边的结果合在一起
        if (localList.length) void searchLocal(account(), filter).then((map) => showHits(filter, "local", map));
      }, 250);
    },
    async switchAccount(id) {
      if (ownsCore) { await switchTo(id); return; }
      if (isShell) {
        // 壳里以单账号为主：账号在官方 C2 Cloud 窗口里切，这里只把它叫出来
        const name = get().prefs.accounts.find((a) => a.id === id)?.name || id;
        set({ switchJob: { id, name, phase: "failed", detail: "Urd 里请在 C2 Cloud 窗口切换账号，已把它叫出来", ok: false } });
        void kernelCtl("window").catch(() => undefined);
        return;
      }
      if (isEmbedded) {
        if (switchingNative) return;
        const fn = (window.parent as any)?.switchAccount;
        if (typeof fn !== "function") {
          set({ switchJob: { id, name: "", phase: "failed", detail: "原版页面缺少 switchAccount 函数", ok: false } });
          return;
        }
        const acct = get().prefs.accounts.find((a) => a.id === id);
        switchingNative = true;
        forgetAccount({ status: "", switchJob: { id, name: acct?.name || id, phase: "switching", detail: "正在切换账号" } });
        try {
          await fn(id);
          await loadPrefsFromC2();
          set({ switchJob: { id, name: acct?.name || id, phase: "done", detail: `已切换到 ${acct?.name || id}`, ok: true } });
          setTimeout(() => { if (get().switchJob?.ok) set({ switchJob: null }); }, 3000);
        } catch (e: any) {
          set({ switchJob: { id, name: acct?.name || id, phase: "failed", detail: e?.message || String(e), ok: false } });
        } finally {
          switchingNative = false;
        }
        return;
      }
      const r = await fetch("/api/account/switch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
      const job: SwitchJob = await r.json();
      if (r.status !== 202) { set({ switchJob: { ...job, ok: false, detail: job.detail || job.error || `切换没有开始（${r.status}）` } }); return; }
      // 新账号有自己的对话：先清空，等重连后 chat_list 重新拉。终端是本机的，跟账号无关，留着
      forgetAccount({ switchJob: job });
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 800));
        let j: SwitchJob;
        try { j = await (await fetch("/api/account/switch", { cache: "no-store" })).json(); } catch { continue; }
        set({ switchJob: j });
        if (j.ok !== undefined) break;
      }
      if (get().switchJob?.ok) setTimeout(() => { if (get().switchJob?.ok) set({ switchJob: null }); }, 4000);
    },
    dismissSwitch() { set({ switchJob: null }); },

    async refreshUpdate() {
      if (isEmbedded) return;
      try { set({ update: await (await fetch("/api/update", { cache: "no-store" })).json() }); } catch { /* 本地服务是旧版时没有这个接口 */ }
    },
    async inspectUpdate() {
      if (isEmbedded) return;
      const post = await fetch("/api/update/inspect", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      set({ update: await post.json() });
      while (get().update?.job && get().update!.job!.ok === undefined) {
        await new Promise((ok) => setTimeout(ok, 700));
        await get().refreshUpdate();
      }
    },
    async applyUpdate() {
      // C2 自己下载、验签、替换并重启；成功的话连接会断开，重连后 bridge.json 里是新版本号。
      set({ applying: "working" });
      try { await invoke("apply_update", {}, 10 * 60 * 1000); }
      catch (e: any) {
        if (/连接断开/.test(e.message)) return; // C2 已经在重启
        set({ applying: e.message || String(e) });
      }
    },
    dismissUpdate() {
      const v = get().update?.notice?.version;
      if (!v) return;
      if (isEmbedded) {
        try { localStorage.setItem(LS_UPD_DISMISS, v); } catch { /* */ }
        set((s) => (s.update ? { update: { ...s.update, dismissed: true } } : {}));
        return;
      }
      fetch("/api/update/dismiss", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: v }) })
        .then((r) => r.json()).then((u) => set({ update: u })).catch(() => {});
    },
    revealUpdate() {
      if (isEmbedded) return;
      fetch("/api/update/reveal", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    },

    async c2Action(act) {
      if (isShell) {
        const label = { open: "正在打开 C2 Cloud…", window: "正在叫出 C2 Cloud 窗口…", restart: "正在重启 C2 Cloud…", pair: "正在重新请求…" }[act];
        set({ ctlJob: { kind: act, phase: "run", detail: label } });
        try {
          await kernelCtl(act);
          set({ ctlJob: { kind: act, phase: "done", detail: act === "window" ? "已叫出 C2 Cloud 窗口" : act === "pair" ? "已重新请求" : "已打开，马上连上", ok: true } });
          setTimeout(() => { if (get().ctlJob?.ok) set({ ctlJob: null }); }, 5000);
        } catch (e) {
          set({ ctlJob: { kind: act, phase: "failed", detail: String((e as Error)?.message ?? e), ok: false } });
        }
        return;
      }
      if (isEmbedded) return;
      const post = (p: string) => fetch(p, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      let r: Response;
      try { r = await post(`/api/c2/${act}`); } catch { set({ ctlJob: { kind: act, phase: "failed", detail: "本地服务没有响应", ok: false } }); return; }
      const v = await r.json().catch(() => ({}));
      if (r.status !== 202) { set({ ctlJob: { kind: act, phase: "failed", detail: r.status === 409 ? "另一个操作还在进行，等一下再试" : v.error || `没有开始（${r.status}）`, ok: false } }); return; }
      set({ ctlJob: v.job });
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 800));
        let j: CtlJob | null;
        try { j = (await (await fetch("/api/c2", { cache: "no-store" })).json()).job; } catch { continue; }
        set({ ctlJob: j });
        if (!j || j.ok !== undefined) break;
      }
      if (get().ctlJob?.ok) setTimeout(() => { if (get().ctlJob?.ok) set({ ctlJob: null }); }, 5000);
    },
    startRewind(session, at, text, atMs = Date.now()) { set({ rewind: { session, at, text, atMs, seq: ++rewindSeq } }); },
    cancelRewind() { set({ rewind: null }); },
    async runShell(command) {
      if (convCloud(get())) {
        // 云端对话：在容器的工作文件夹里跑，最长 2 分钟；只发一次
        const id = ++shellSeq, conv = get().current || "";
        set((s) => ({ shell: [...s.shell, { id, command, folder: "", cloud: true, running: true, code: null, out: "" }] }));
        const a = await cloudShell(command);
        const never = !!a.error;
        const out = never ? String(a.error) : (String(a.out || "") + (a.timed_out ? "\n（超过 2 分钟，已停止）" : "")).replace(/\s+$/, "");
        const code = never ? null : a.code ?? -1;
        set((s) => ({ shell: s.shell.map((x) => (x.id === id ? { ...x, running: false, code, out, never } : x)) }));
        if (!never) {
          if (conv) {
            const rec: CloudRecord = { cloud: true, conv, id: `bang${id}`, at: Date.now(), ok: true, tool: "exec", command: "! " + command, stdout: out, bad: code !== 0, cut: true };
            set((s) => ({ cloudBangs: [...s.cloudBangs, rec].slice(-200) }));
          }
          useUploads.setState((s) => ({ landed: s.landed + 1 })); // 命令可能改了文件：文件面板重读
        }
        return;
      }
      const folder = folderOf(get());
      if (!folder) { get().localNote("先选一个项目文件夹，命令会在那里运行。", "warn"); return; }
      const id = ++shellSeq;
      set((s) => ({ shell: [...s.shell, { id, command, folder, running: true, code: null, out: "" }] }));
      let r: { code: number | null; out: string };
      try { r = await invoke<{ code: number | null; out: string }>("run_shell", { root: folder, command }, 10 * 60 * 1000); }
      catch (e: any) { r = { code: null, out: e.message || String(e) }; }
      const out = String(r?.out || "").replace(/\s+$/, "");
      set((s) => ({ shell: s.shell.map((x) => (x.id === id ? { ...x, running: false, code: r.code ?? -1, out } : x)) }));
    },
    dropShell(id) { set((s) => ({ shell: s.shell.filter((x) => x.id !== id) })); },

    setPanel(open) {
      save({ panelOpen: open });
      set((s) => {
        const unseen = { ...s.unseen };
        const shown = open && s.panelTabs.includes(s.panelTab) ? s.panelTab : "";
        if (shown === "changes" || shown === "output") unseen[shown] = 0;
        return { panelOpen: open, unseen };
      });
    },
    togglePanel() { get().setPanel(!get().panelOpen); },
    setPanelTab(tab) {
      const panelTabs = openTabs({ panelTabs: [...get().panelTabs, tab] });
      save({ panelTab: tab, panelTabs });
      set((s) => {
        const unseen = { ...s.unseen };
        if (s.panelOpen && tab === "changes") unseen.changes = 0;
        if (s.panelOpen && tab === "output") unseen.output = 0;
        return { panelTab: tab, panelTabs, unseen };
      });
    },
    closePanelTab(tab) {
      const { panelTabs: was, panelTab, setPanelTab } = get();
      const i = was.indexOf(tab), panelTabs = was.filter((t) => t !== tab);
      save({ panelTabs });
      set({ panelTabs });
      if (tab === panelTab && panelTabs.length) setPanelTab(panelTabs[Math.min(i, panelTabs.length - 1)]);
    },
    setPanelWidth(w) {
      const clamped = Math.round(Math.max(300, Math.min(window.innerWidth * 0.65, w)));
      save({ panelWidth: clamped });
      set({ panelWidth: clamped });
    },
    async openPanelFile(rel, line = null) {
      let clean = String(rel || "").replace(/:\d+(:\d+)?$/, "").replace(/^\.\//, "");
      const root = folderOf(get());
      if (!clean || !root) return;
      try {
        const hits = await invoke<string[]>("find_file", { root, rel: clean });
        if (Array.isArray(hits) && hits.length === 1) clean = hits[0];
      } catch { /* */ }
      get().setPanelTab("files");
      save({ panelOpen: true });
      set({ panelOpen: true, panelFile: clean, panelFileLine: line ?? null });
    },
    closePanelFile() { set({ panelFile: null, panelFileLine: null }); },
    setBtwOpen(on) { set({ btwOpen: on }); },
    async startBtw(question) {
      const q = question.trim();
      if (!q) return;
      const st = get();
      const origSession = st.current;
      const origFolder = folderOf(st);
      const origTitle = displayTitle(st.sessions.find((c) => c.id === origSession)?.title, "当前对话");
      // 提取当前对话最近几轮用户与回答摘要，限制在 6000 字符内
      const snippets: string[] = [];
      for (const it of st.items) {
        if (it.k === "user") {
          // 附件正文不进摘要，只写文件名和范围，免得一份大附件挤掉别的轮次
          const sp = splitMessage(it.text);
          snippets.push(`【你】${sp.attachments.map((a) => `［附件 ${a.name}，${a.range}］\n`).join("")}${sp.uploads.map((p) => `［传到云端的文件 ${p}］\n`).join("")}${sp.rest}`);
        }
        else if (it.k === "ai") snippets.push(`【Claude】${it.text.slice(0, 1200)}`);
      }
      const digest = snippets.join("\n\n").slice(-6000);
      const payload = digest
        ? `（这是一次临时旁路提问 /btw，背景来自对话「${origTitle}」，请简洁直接回答，不要改动项目文件。）\n\n<conversation-context>\n${digest}\n</conversation-context>\n\n问题：${q}`
        : `（临时旁路提问 /btw，请简洁直接回答，不要改动项目文件。）\n\n${q}`;
      if (origFolder) { set({ folder: origFolder }); save({ folder: origFolder }); }
      st.newChat();
      set({ btwOpen: false, btwReturnSession: origSession });
      await get().send(payload, []);
    },
    finishBtw() {
      const st = get();
      const tempId = st.current;
      const back = st.btwReturnSession;
      set({ btwReturnSession: null });
      if (tempId) st.archive(tempId, true);
      if (back) st.open(back);
      else st.newChat();
    },
    setCrossOpen(mode) { set({ crossOpen: mode }); },
    async fetchSessionDigest(sessionId) {
      if (isLocal(sessionId)) {
        const events = await localEvents(account(), sessionId);
        const conv: Partial<Session> = get().sessions.find((c) => c.id === sessionId) || {};
        const { exportToMarkdown } = await import("./export");
        return exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, events).slice(-8000);
      }
      return new Promise<string>((resolve, reject) => {
        if (peekJob) { clearTimeout(peekJob.timer); peekJob.reject(new Error("已有正在读取的会话")); peekJob = null; }
        const timer = window.setTimeout(() => {
          if (peekJob?.session === sessionId) { peekJob = null; reject(new Error("读取会话记录超时")); }
        }, 12000);
        peekJob = { session: sessionId, events: [], resolve, reject, timer };
        control({ t: "chat_export", session: sessionId }).catch((e) => {
          if (peekJob?.session === sessionId) { clearTimeout(peekJob.timer); peekJob = null; reject(e instanceof Error ? e : new Error(String(e))); }
        });
      });
    },
    async sendToSession(sessionId, text) {
      const t = text.trim();
      if (!sessionId || !t) return;
      const s = get();
      await ensureOnServer(sessionId);
      await chatSend({ session: sessionId, text: t, model: s.model || null, effort: s.effort || null, images: [], plan: false }, t, "other");
      const target = displayTitle(s.sessions.find((c) => c.id === sessionId)?.title, sessionId);
      get().localNote(`已向对话「${target}」发送消息`);
    },
    takeBackSend(id) {
      const u = takeBack(id);
      if (!u) return;
      if (!u.msg.session && echoText === u.msg.text) { wantNew = false; echoText = null; pendingSendSnap = null; }
      set({ draftInsert: { text: u.typed, images: u.msg.images, seq: ++draftSeq } });
    },
    openSplit(sessionId) {
      const st = get();
      let id = sessionId;
      if (!id) {
        const other = st.sessions.filter((c) => !c.archived && c.id !== st.current).sort((a, b) => b.updated_at - a.updated_at)[0];
        id = other?.id || st.current || undefined;
      }
      if (!id) {
        get().localNote("先有至少一个对话才能开启分屏", "warn");
        return;
      }
      resetSplitStream();
      splitTl = new Timeline(id);
      splitOldestId = undefined;
      splitEchoText = null;
      set((s) => {
        const unreadSessions = s.unreadSessions[id!]
          ? (() => { const { [id!]: _d, ...r } = s.unreadSessions; return r; })()
          : s.unreadSessions;
        return { splitSession: id, unreadSessions, splitItems: [], splitHasMore: false, splitLoading: true };
      });
      loadHistory(id);
    },
    closeSplit() {
      resetSplitStream();
      splitTl = null;
      splitOldestId = undefined;
      splitEchoText = null;
      set({ splitSession: null, splitItems: [], splitHasMore: false, splitLoading: false });
    },
    swapSplit() {
      const st = get();
      if (!st.splitSession || !st.current || st.splitSession === st.current) return;
      const a = st.current;
      const b = st.splitSession;
      st.open(b);
      st.openSplit(a);
    },
    setSplitRatio(ratio) {
      const r = Math.max(0.3, Math.min(0.7, ratio));
      save({ splitRatio: r });
      set({ splitRatio: r });
    },
    loadOlderSplit() {
      const st = get();
      if (!st.splitSession || st.splitLoading || !st.splitHasMore || splitOldestId === undefined) return;
      loadHistory(st.splitSession, splitOldestId);
    },
    async sendSplit(typed) {
      const st = get();
      const sid = st.splitSession;
      const text = typed.trim();
      if (!sid || !text || !splitTl) return false;
      await ensureOnServer(sid);
      if (get().splitSession !== sid || !splitTl) return false;
      splitEchoText = text;
      splitTl.apply("user", text);
      syncSplit();
      try {
        await chatSend({ session: sid, text, model: st.model || null, effort: st.effort || null, images: [], plan: false }, text, "split");
        return true;
      } catch (e: any) {
        splitEchoText = null;
        splitTl.note(`发送失败：${e?.message || e}`, "err");
        syncSplit();
        return false;
      }
    },
    stopSplit() {
      const sid = get().splitSession;
      if (sid && sid === get().handoff) { dropHandoff(); set({ handoff: null }); get().localNoteFor(sid, "已停下，没有开新对话。"); }
      if (sid) control({ t: "chat_stop", session: sid }).catch(() => {});
    },
    async undoChange(id, quiet) {
      const s = get();
      const rec = s.activities.find((a) => a.id === id);
      if (!rec || !rec.path || rec.undone || !rec.ok || rec.cut) return false;
      const root = rec.root || folderOf(s);
      try {
        await invoke("undo_change", {
          root,
          rel: rec.path,
          old: rec.old == null ? null : rec.old,
          new: rec.new,
          edit: rec.tool === "fs_edit",
          all: !!rec.all,
        });
        const updated: ActivityRecord = { ...rec, undone: true };
        set((st) => ({ activities: st.activities.map((x) => (x.id === id ? updated : x)) }));
        putActivity(updated).catch(() => {});
        return true;
      } catch (e: any) {
        if (!quiet) get().localNote(`撤销 ${rec.path} 失败：${e?.message || String(e)}`, "err");
        return false;
      }
    },
    async undoAllChanges(ids) {
      let ok = 0, failed = 0;
      for (const id of ids) {
        if (await get().undoChange(id, true)) ok++;
        else { failed++; break; }
      }
      if (failed) get().localNote(`已撤销 ${ok} 处改动，遇到冲突停下。`, "err");
      return { ok, failed };
    },
    changesSince(session, atMs) {
      const s = get();
      const curRoot = folderOf(s);
      return s.activities
        .filter((a) => {
          if (!isChangeRecord(a) || !a.ok || a.cut || a.undone || a.at < atMs) return false;
          if (a.conv) return a.conv === session;
          return !!curRoot && a.root === curRoot;
        })
        .reverse();
    },
    async restoreSince(session, atMs) {
      const list = get().changesSince(session, atMs);
      if (!list.length) return true;
      const { ok, failed } = await get().undoAllChanges(list.map((a) => a.id));
      get().localNote(failed ? `已恢复 ${ok} 处文件改动，部分未能恢复。` : `已恢复 ${ok} 处文件改动。`, failed ? "err" : undefined);
      return !failed;
    },
    async runPanelShell(command) {
      const root = folderOf(get());
      if (!root) { get().localNote("先选一个项目文件夹，命令会在那里运行。", "warn"); return; }
      const cmd = command.trim();
      if (!cmd) return;
      try {
        const r = await invoke<{ code: number | null; out: string }>("run_shell", { root, command: cmd }, 10 * 60 * 1000);
        appendActivity({
          tool: "local_shell",
          root,
          command: cmd,
          ok: true,
          code: r?.code ?? 0,
          stdout: String(r?.out || ""),
          at: Date.now(),
          conv: get().current || undefined,
        });
      } catch (e: any) {
        appendActivity({
          tool: "local_shell",
          root,
          command: cmd,
          ok: false,
          error: e?.message || String(e),
          at: Date.now(),
          conv: get().current || undefined,
        });
      }
    },
    async openInEditor(rel, line = null) {
      const root = folderOf(get());
      if (!root || !rel) return;
      try {
        await invoke("open_in_editor", { editor: get().prefs.editor || "vscode", root, rel, line });
      } catch (e: any) {
        get().localNote(`用编辑器打开失败：${e?.message || String(e)}`, "err");
      }
    },
    async revealInFinder(rel) {
      const root = folderOf(get());
      if (!root) return;
      try {
        await native.call("ws.reveal", { path: rel ? joinPath(root, rel) : root });
      } catch (e: any) {
        get().localNote(`在 ${FILE_MANAGER} 中显示失败：${e?.message || String(e)}`, "err");
      }
    },
    insertDraft(text, opts) { set({ draftInsert: { text, seq: ++draftSeq, replace: opts?.replace, select: opts?.select } }); },
    localNote(text, tone) {
      if (tl && tl.session === get().current) { flushStream(); tl.note(text, tone); sync(); } else set({ error: text });
    },
    localNoteFor(session, text, tone, handoff) {
      if (!session) {
        // 新对话（尚无 session id）发起的提示：仅当前仍停在新对话时展示，绝不串投到已打开的其他会话
        if (get().current === null) set({ error: text });
        return;
      }
      if (tl && tl.session === session && get().current === session) {
        flushStream();
        tl.note(text, tone, handoff);
        sync();
        return;
      }
      if (splitTl && get().splitSession === session) { flushSplitStream(); splitTl.note(text, tone, handoff); syncSplit(); return; }
      let q = pendingSessionNotes.get(session);
      if (!q) pendingSessionNotes.set(session, (q = []));
      q.push({ text, tone, handoff });
      if (q.length > 20) q.shift();
    },

    async trustVersion() {
      const version = get().c2?.version;
      if (!version) return;
      try {
        const r = await fetch("/api/c2/trust", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version }) });
        const v = await r.json();
        if (r.ok) set({ c2: { version, tested: !!v.tested } }); else set({ error: v.error || "没有记下" });
      } catch { /* */ }
    },
  };
});

/** 当前账号是不是 C2 Cloud（桌面客户端固定使用 Cloud）。 */
export const cloudOn = (s: Pick<S, "usage" | "accountInfo">) => !!(s.usage?.cloud || s.accountInfo?.cloud || isShell || isEmbedded);

type PlaceS = Pick<S, "usage" | "accountInfo" | "current" | "sessions" | "newPlace">;
/** C2 Cloud：当前对话（新对话看底栏选的）在这台电脑上跑。 */
export function onComputer(s: PlaceS): boolean {
  if (!cloudOn(s)) return false;
  if (!s.current) return s.newPlace !== "cloud";
  return !!s.sessions.find((c) => c.id === s.current)?.on_computer;
}
/** 当前对话在云端容器里跑：文件要上传，改动和输出从步骤里来。 */
export const convCloud = (s: PlaceS) => cloudOn(s) && !onComputer(s);
/** 侧栏分组：云端对话（不是搬到本机的、也不是在本机跑的）。 */
export const sessionInCloud = (s: Pick<S, "usage" | "accountInfo">, c: Session) => cloudOn(s) && !c.local && !c.on_computer;

// 订阅和工单：连上服务器、也认出是 Cloud 账号了才问（两件事谁先到都行）；换账号、断线重连后再问一次
let billed = false;
useC2.subscribe((s) => {
  const on = s.conn === "ready" && s.status === "online" && cloudOn(s);
  if (on === billed) return;
  billed = on;
  if (on) billingOnline();
});

setUploadNote((name, error) => useC2.getState().localNote(`${name}：${error}`, "err"));

/** 吉祥物现在该是什么样：临时状态（完成 / 出错）优先，其次权限和提问，再看最近的事件。 */
export function mascotMood(s: S, now: number): MascotMood {
  if (s.flash) return s.flash;
  if (s.consents.length || s.items.some((i) => i.k === "card" && !i.answer && !i.expired)) return "notification";
  const cur = s.sessions.find((c) => c.id === s.current);
  if (cur?.running) {
    if (s.items.some((i) => i.k === "steps" && !i.closed && i.steps.some((st) => st.k === "agent" && st.running))) return "conducting";
    if (s.lastKind === "thinking_delta") return "thinking";
    return "typing";
  }
  return now - s.lastActivity > 10 * 60 * 1000 ? "sleeping" : "idle";
}
