// 设置中心（能力 B + 界面第 6 批）：通用与权限、外观与动效（含对比度检查）、Claude Code 设置、长期指令、MCP、提示片段、账号与用量。
import { CardIcon, ChevronDownIcon, ClockIcon, CloseIcon, CloudIcon, FileIcon, McpIcon, PackageIcon, PaletteIcon, SlidersIcon, SupportIcon, TerminalIcon, UserIcon, ZapIcon, type Icon } from "./icons";
import { WaitDots } from "./WaitDots";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isEmbedded, isShell } from "../bridge";
import { mcpIsOn, mcpKey, sameMcp, type McpRuntimeState, type McpServerCfg } from "../mcp";
import { AppVersionCtl } from "./AppUpdate";
import { McpForm } from "./McpForm";
import { cloudOn, useC2, type ConsentMode, type SettingsTab } from "../store";
import {
  useUiPrefs,
  type ComposerGap, type MessageEnter, type RunningStyle, type SidebarCollapsedMode,
  type SidebarDensity, type SidebarEntryId, type SidebarStatusSide, type ThinkMode, type TurnNavPosition,
} from "../ui-prefs";
import { keys } from "../paths";
import { motionMs, motionReduced } from "../motion";
import {
  PALETTES, PROSE_SONG_STACK, contrastRatio, resolveCssColor, resolveCssHex, updateTheme, useTheme,
  type Appearance, type BrandMode, type CodeFont, type CustomColors, type Motion, type ProseFont, type Theme, type UiFont,
} from "../theme";
import { Sweep } from "./Motion";
import { useAttentionPrefs } from "./Mascot";
import { saveHomePrefs, useHomePrefs, type HomeLayout } from "./Home";
import {
  playCue, saveAttentionPrefs, sendTestNotification,
  type MascotPos, type SoundLevel,
} from "../attention";
import { PopItem, Popover, Segments, Switch, ask, menuKeys } from "./ui";
import { previewMcpCommand } from "../preview-bus";
import { SchedulesTab } from "./CoreAuto";
import { CoreAccounts, CoreNet } from "./CoreConn";
import { CoreMode } from "./CoreMode";
import { CloudTab, PluginsTab } from "./CloudSettings";
import { SubscriptionTab, SupportTab } from "./CloudBilling";
import { LimitResets, VscodeExtRow } from "./Cloud";
import { unreadOf, useBilling } from "../cloud/billing";
import { expiryLeft } from "../cloud/resets";
import * as native from "../native";
import {
  callInstalledMcpbTool,
  cancelInspectMcpb,
  inspectMcpb,
  installMcpb,
  isMcpbOwnedServer,
  listInstalledMcpb,
  probeInstalledMcpb,
  setMcpbEnabled,
  uninstallMcpb,
  type McpbInspectResult,
  type McpbInstalledExt,
} from "../mcpb";

const TABS: { id: SettingsTab; label: string; group: string; icon: Icon }[] = [
  { id: "general", label: "通用与权限", group: "基本", icon: SlidersIcon },
  { id: "appearance", label: "外观与动效", group: "基本", icon: PaletteIcon },
  { id: "claude", label: "Claude Code", group: "Claude", icon: TerminalIcon },
  { id: "instructions", label: "长期指令", group: "Claude", icon: FileIcon },
  { id: "snippets", label: "提示片段", group: "Claude", icon: ZapIcon },
  ...(isCoreMode ? [{ id: "schedules" as const, label: "定时任务", group: "Claude", icon: ClockIcon }] : []),
  { id: "mcp", label: "MCP 扩展", group: "扩展", icon: McpIcon },
  { id: "plugins", label: "插件", group: "扩展", icon: PackageIcon },
  { id: "cloud", label: "云端与登录", group: "账号", icon: CloudIcon },
  { id: "subscription", label: "订阅", group: "账号", icon: CardIcon },
  { id: "support", label: "支持", group: "账号", icon: SupportIcon },
  { id: "account", label: "账号与用量", group: "账号", icon: UserIcon },
];
/** 只有 C2 Cloud 才有的页 */
const CLOUD_TABS = new Set<SettingsTab>(["cloud", "plugins", "subscription", "support"]);

const EDITORS: [string, string][] = [
  ["vscode", "VS Code"], ["cursor", "Cursor"], ["zed", "Zed"], ["windsurf", "Windsurf"], ["idea", "IntelliJ IDEA"], ["system", "系统默认"],
];

function SettingRow({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-meta">
        <div className="set-t">{title}</div>
        {desc && <div className="set-d">{desc}</div>}
      </div>
      <div className="set-ctl">{children}</div>
    </div>
  );
}

// ---- 1. 通用与权限 ----
function GeneralTab() {
  const { prefs, adminNet } = useC2(useShallow((s) => ({ prefs: s.prefs, adminNet: s.adminNet })));
  const { setConsentMode, setLocalPref } = useC2.getState();
  const { thinkMode, turnNavPosition } = useUiPrefs(useShallow((u) => ({
    thinkMode: u.thinkMode,
    turnNavPosition: u.turnNavPosition,
  })));
  const { setThinkMode, setTurnNavPosition } = useUiPrefs.getState();
  const attn = useAttentionPrefs();

  return (
    <div className="set-pane">
      <h3>本机工具权限</h3>
      <SettingRow title="执行前确认方式" desc="Claude 运行命令、改文件之前要不要先问你">
        <Segments<ConsentMode>
          small
          label="确认方式"
          value={prefs.consent}
          onChange={(v) => setConsentMode(v)}
          options={[
            { value: "skip", label: "跳过确认" },
            { value: "exec", label: "命令前问" },
            { value: "all", label: "全确认" },
          ]}
        />
      </SettingRow>
      <SettingRow title="写文件仅限项目文件夹" desc="Claude 改不了项目文件夹外面的文件">
        <Switch on={prefs.writesInFolder} onChange={(v) => setLocalPref("writesInFolder", v)} label="写文件仅限项目文件夹" />
      </SettingRow>
      <SettingRow title="不等确认，直接拒绝" desc="该问你的直接拒绝，Claude 跳过它接着做。适合人不在的时候">
        <Switch on={prefs.denyAsk} onChange={(v) => setLocalPref("denyAsk", v)} label="不等确认，直接拒绝" />
      </SettingRow>
      <SettingRow title="允许本机工具访问网络" desc={adminNet ? "命令和网页工具可以联网" : "管理员关掉了本机联网"}>
        <Switch on={adminNet && prefs.net} disabled={!adminNet} onChange={(v) => setLocalPref("net", v)} label="允许联网" />
      </SettingRow>
      <SettingRow title="运行项目 Hooks" desc="运行项目 .claude/settings.json 里写的钩子脚本">
        <Switch on={prefs.hooks} onChange={(v) => setLocalPref("hooks", v)} label="运行 Hooks" />
      </SettingRow>

      <h3>对话与界面</h3>
      <SettingRow title="思考过程显示" desc="Claude 的思考默认展开还是收起">
        <Segments<ThinkMode>
          small
          label="思考显示"
          value={thinkMode}
          onChange={setThinkMode}
          options={[
            { value: "progressive", label: "逐步" },
            { value: "continuous", label: "连续" },
            { value: "collapsed", label: "收起" },
          ]}
        />
      </SettingRow>
      <SettingRow title="消息导航位置" desc="对话边上的轮次刻度。Alt+↑ / Alt+↓ 跳到上一轮 / 下一轮">
        <Segments<TurnNavPosition>
          small
          label="消息导航位置"
          value={turnNavPosition}
          onChange={setTurnNavPosition}
          options={[
            { value: "left-top", label: "左上角" },
            { value: "left-center", label: "左侧居中" },
            { value: "right-center", label: "右侧居中" },
          ]}
        />
      </SettingRow>
      <SettingRow title="默认外部编辑器" desc="从右侧面板打开代码文件时用">
        <select className="set-sel" value={prefs.editor} onChange={(e) => setLocalPref("editor", e.target.value)}>
          {EDITORS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      </SettingRow>
      <VscodeExtRow />
      <SettingRow title="关闭窗口后保持运行" desc="关掉主窗口后不断开连接">
        <Switch on={prefs.keepRunning} onChange={(v) => setLocalPref("keepRunning", v)} label="关闭窗口后保持运行" />
      </SettingRow>
      <h3>通知和提示音</h3>
      <SettingRow title="后台系统通知" desc="窗口在后台时，用系统通知提醒">
        <div className="set-actions">
          <button type="button" className="p-btn" onClick={() => sendTestNotification()}>发一条测试</button>
          <Switch on={attn.notifyEnabled} onChange={(v) => saveAttentionPrefs({ notifyEnabled: v })} label="后台系统通知" />
        </div>
      </SettingRow>
      <SettingRow title="完成时提醒" desc="Claude 做完的时候">
        <Switch on={attn.notifyDone} onChange={(v) => saveAttentionPrefs({ notifyDone: v })} label="完成时提醒" />
      </SettingRow>
      <SettingRow title="需要处理或出错时提醒" desc="要你批准、要你回答或者出错的时候">
        <Switch on={attn.notifyAttention} onChange={(v) => saveAttentionPrefs({ notifyAttention: v })} label="需要处理时提醒" />
      </SettingRow>
      <SettingRow title="提示音音量" desc="点一下试听">
        <div className="set-actions">
          <Segments<SoundLevel>
            small
            label="提示音音量"
            value={attn.soundLevel}
            onChange={(level) => {
              saveAttentionPrefs({ soundLevel: level });
              if (level !== "off") playCue("done", level, true);
            }}
            options={[
              { value: "off", label: "关闭" },
              { value: "quiet", label: "轻柔" },
              { value: "medium", label: "适中" },
              { value: "loud", label: "清晰" },
            ]}
          />
          {attn.soundLevel !== "off" && (
            <button type="button" className="p-btn" onClick={() => playCue("attention", attn.soundLevel, true)} title="试听需要处理时的提醒音">
              试听提醒音
            </button>
          )}
        </div>
      </SettingRow>

      <h3>天鹅</h3>
      <SettingRow title="天鹅位置" desc="像素天鹅站在输入框哪一边">
        <Segments<MascotPos>
          small
          label="天鹅位置"
          value={attn.mascotPos}
          onChange={(mascotPos) => saveAttentionPrefs({ mascotPos })}
          options={[
            { value: "left", label: "左侧" },
            { value: "right", label: "右侧" },
            { value: "hidden", label: "隐藏" },
          ]}
        />
      </SettingRow>
      {attn.mascotPos !== "hidden" && (
        <SettingRow title="天鹅头顶像素气泡" desc="鼠标停上去、做完或等你操作时冒出来">
          <Switch on={attn.mascotBubble} onChange={(v) => saveAttentionPrefs({ mascotBubble: v })} label="头顶像素气泡" />
        </SettingRow>
      )}
      {attn.mascotPos !== "hidden" && attn.mascotBubble && (
        <div className="set-sub">
          <SettingRow title="气泡显示 5 小时额度">
            <Switch on={attn.mascotFiveHour} onChange={(v) => saveAttentionPrefs({ mascotFiveHour: v })} label="气泡显示 5 小时额度" />
          </SettingRow>
          <SettingRow title="气泡显示本周额度">
            <Switch on={attn.mascotWeek} onChange={(v) => saveAttentionPrefs({ mascotWeek: v })} label="气泡显示本周额度" />
          </SettingRow>
          <SettingRow title="气泡显示本会话花费" desc="还没花钱时显示回合数">
            <Switch on={attn.mascotSession} onChange={(v) => saveAttentionPrefs({ mascotSession: v })} label="气泡显示本会话花费" />
          </SettingRow>
        </div>
      )}

      {isShell && <h3>版本</h3>}
      {isShell && (
        <SettingRow title="Urd 版本" desc="有新版时会在对话上方提示，点了才安装">
          <AppVersionCtl />
        </SettingRow>
      )}

      {isShell && <CoreMode />}
    </div>
  );
}

// ---- 2. 外观与动效（DSH settings-cards / settings-brand / typeface-cards / settings-zoom 风格） ----
const COLOR_FIELDS: { key: keyof CustomColors; label: string; varName: string; against: string; minRatio: number }[] = [
  { key: "accent", label: "强调色", varName: "--accent", against: "--canvas", minRatio: 3.0 },
  { key: "canvas", label: "背景色", varName: "--canvas", against: "--ink", minRatio: 4.5 },
  { key: "ink", label: "正文色", varName: "--ink", against: "--canvas", minRatio: 4.5 },
  { key: "codeInk", label: "行内代码色", varName: "--code-ink", against: "--surface", minRatio: 4.5 },
  { key: "link", label: "链接色", varName: "--link", against: "--canvas", minRatio: 4.5 },
];

type FontOpt<T extends string> = { value: T; label: string; desc: string; family: string };

const PROSE_OPTS: FontOpt<ProseFont>[] = [
  { value: "serif", label: "Anthropic 衬线", desc: "默认长文阅读衬线体", family: "var(--dsh-claude-font-serif)" },
  { value: "serif-song", label: "衬线 + 中文宋体", desc: "英文 Anthropic 衬线，中文思源宋体（没装则用系统宋体）", family: PROSE_SONG_STACK },
  { value: "sans", label: "无衬线", desc: "与界面一致的现代无衬线", family: "var(--dsw-font-family)" },
  { value: "system", label: "系统默认", desc: "苹方 / SF Pro 原生体", family: "-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif" },
];
const UI_OPTS: FontOpt<UiFont>[] = [
  { value: "default", label: "Anthropic Sans", desc: "默认 Claude 界面无衬线", family: "var(--dsw-font-family)" },
  { value: "inter", label: "Inter", desc: "紧凑清晰的几何无衬线", family: "'Claude Style Inter',-apple-system,'PingFang SC',sans-serif" },
  { value: "system", label: "系统默认", desc: "SF Pro / 苹方原生体", family: "-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC',sans-serif" },
];
const CODE_OPTS: FontOpt<CodeFont>[] = [
  { value: "anthropic", label: "Anthropic Mono", desc: "默认等宽代码体", family: "var(--dsh-claude-font-code)" },
  { value: "jetbrains", label: "JetBrains Mono", desc: "高辨识度编程等宽体", family: "'JetBrains Mono',ui-monospace,'SF Mono',Menlo,monospace" },
  { value: "system", label: "系统等宽", desc: "SF Mono / Menlo 原生体", family: "ui-monospace,'SF Mono',Menlo,Monaco,monospace" },
];

function TypefaceCard<T extends string>({
  roleLabel,
  sampleTitle,
  sampleSub,
  value,
  options,
  onChange,
}: {
  roleLabel: string;
  sampleTitle: string;
  sampleSub: string;
  value: T;
  options: FontOpt<T>[];
  onChange: (v: T) => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.value === value) || options[0];

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"dsh-card tf-card" + (open ? " is-open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <div className="tf-stage" style={{ fontFamily: cur.family }}>
          <div className="tf-sample-title">{sampleTitle}</div>
          <div className="tf-sample-sub">{sampleSub}</div>
        </div>
        <div className="tf-foot">
          <div className="tf-meta">
            <span className="tf-role">{roleLabel}</span>
            <span className="tf-name">{cur.label}</span>
          </div>
          <ChevronDownIcon size={12} className="tf-chev" />
        </div>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} side="below-left" label={roleLabel}>
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">{roleLabel}</div>
          {options.map((o) => (
            <PopItem key={o.value} tick={o.value === value} desc={o.desc} onClick={() => { onChange(o.value); setOpen(false); }}>
              <span style={{ fontFamily: o.family }}>{o.label}</span>
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** DSH settings-zoom.css 风格：窄数字框 + % 后缀 + 静默「恢复默认」 + 悬停/聚焦上浮滑块 */
function ZoomControl({
  value,
  min,
  max,
  step,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (v: number) => void;
}) {
  const pct = Math.round(value * 100);
  const [draft, setDraft] = useState(String(pct));
  useEffect(() => { setDraft(String(pct)); }, [pct]);

  const commit = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) { setDraft(String(pct)); return; }
    const clamped = Math.min(max, Math.max(min, Math.round(n / (step * 100)) * step));
    onChange(Number(clamped.toFixed(2)));
    setDraft(String(Math.round(clamped * 100)));
  };

  return (
    <div className="zoom-ctl">
      {value !== 1 && (
        <button type="button" className="zoom-reset" onClick={() => onChange(1)}>恢复默认</button>
      )}
      <div className="zoom-field">
        <input
          type="text"
          inputMode="numeric"
          aria-label={label}
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ""))}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commit(draft); (e.currentTarget as HTMLInputElement).blur(); }
            if (e.key === "ArrowUp") { e.preventDefault(); onChange(Math.min(max, Number((value + step).toFixed(2)))); }
            if (e.key === "ArrowDown") { e.preventDefault(); onChange(Math.max(min, Number((value - step).toFixed(2)))); }
          }}
        />
        <span className="zoom-unit" aria-hidden="true">%</span>
        <div className="zoom-pop" role="presentation">
          <span className="zoom-end">{Math.round(min * 100)}%</span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            aria-label={`${label}滑块`}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <span className="zoom-end">{Math.round(max * 100)}%</span>
        </div>
      </div>
    </div>
  );
}

type LookPage = "theme" | "type" | "home" | "side" | "chat";
const LOOK_PAGES: { value: LookPage; label: string }[] = [
  { value: "theme", label: "主题" }, { value: "type", label: "文字" }, { value: "home", label: "首页与动效" }, { value: "side", label: "侧栏与品牌" }, { value: "chat", label: "对话与输入" },
];

function AppearanceTab() {
  const [sub, setSub] = useState<LookPage>("theme");
  const theme = useTheme();
  const [ratios, setRatios] = useState<Record<string, number | null>>({});
  const [resolvedHex, setResolvedHex] = useState<Record<string, string>>({});
  const homePrefs = useHomePrefs();

  const update = (patch: Partial<Theme>, flip = false) => {
    updateTheme(patch, flip);
  };

  const setCustom = (key: keyof CustomColors, val: string | undefined) => {
    const custom = { ...theme.custom };
    if (!val) delete custom[key];
    else custom[key] = val;
    update({ custom });
  };

  useEffect(() => {
    const r: Record<string, number | null> = {};
    const h: Record<string, string> = {};
    const canvasRgb = resolveCssColor("--canvas");
    for (const f of COLOR_FIELDS) {
      r[f.key] = contrastRatio(resolveCssColor(f.varName), resolveCssColor(f.against), canvasRgb);
      h[f.key] = resolveCssHex(f.varName);
    }
    setRatios(r);
    setResolvedHex(h);
  }, [theme]);

  return (
    <div className="set-pane">
      <Segments<LookPage> label="外观分类" value={sub} onChange={setSub} options={LOOK_PAGES} />

      {sub === "theme" && <>
      <SettingRow title="外观模式">
        <Segments<Appearance>
          small
          label="外观模式"
          value={theme.appearance}
          onChange={(a) => update({ appearance: a }, true)}
          options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }]}
        />
      </SettingRow>
      <div className="set-block">
        <div className="set-t">配色方案</div>
        <div className="pal-grid" role="radiogroup" aria-label="配色方案">
          {PALETTES.map((p) => {
            const active = theme.palette === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={"dsh-card pal-card" + (active ? " is-active" : "")}
                onClick={() => update({ palette: p.id }, true)}
              >
                <div className="pal-swatches" aria-hidden="true">
                  {p.swatches.map((hex, i) => (
                    <span key={i} className="pal-disc" style={{ color: hex }} />
                  ))}
                </div>
                <div className="pal-name">{p.name}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="set-block">
        <div className="set-head-row">
          <div>
            <div className="set-t">自定义颜色</div>
            <div className="set-d">改当前配色里的某个颜色，看不清的会标黄</div>
          </div>
          {Object.keys(theme.custom).length > 0 && (
            <button type="button" className="p-btn" onClick={() => update({ custom: {} })}>恢复预设</button>
          )}
        </div>
        <div className="color-grid">
          {COLOR_FIELDS.map((f) => {
            const val = theme.custom[f.key] || "";
            const ratio = ratios[f.key];
            const low = ratio != null && ratio < f.minRatio;
            return (
              <div key={f.key} className="color-row">
                <span className="color-name">{f.label}</span>
                <input
                  type="color"
                  value={val || resolvedHex[f.key] || "#d97757"}
                  aria-label={f.label}
                  onChange={(e) => setCustom(f.key, e.target.value)}
                />
                <input
                  type="text"
                  className="color-hex"
                  value={val}
                  placeholder="预设"
                  onChange={(e) => setCustom(f.key, e.target.value.trim() || undefined)}
                />
                <span className={"contrast-tag" + (low ? " warn" : "")} title={`建议至少 ${f.minRatio}:1`}>
                  {ratio != null ? `${ratio.toFixed(1)}:1${low ? " 偏低" : ""}` : "—"}
                </span>
                {val && <button type="button" className="p-btn" onClick={() => setCustom(f.key, undefined)}>重置</button>}
              </div>
            );
          })}
        </div>
      </div>

      </>}

      {sub === "type" && <>
      <div className="set-block">
        <div className="set-t">字体</div>
        <div className="set-d">点卡片换字体</div>
        <div className="tf-grid">
          <TypefaceCard
            roleLabel="正文字体"
            sampleTitle="Aa 正文"
            sampleSub="清晰自然的长文节奏"
            value={theme.proseFont}
            options={PROSE_OPTS}
            onChange={(proseFont) => update({ proseFont })}
          />
          <TypefaceCard
            roleLabel="界面字体"
            sampleTitle="Aa 界面"
            sampleSub="按钮、侧栏与控件"
            value={theme.uiFont}
            options={UI_OPTS}
            onChange={(uiFont) => update({ uiFont })}
          />
          <TypefaceCard
            roleLabel="代码字体"
            sampleTitle="fn() {}"
            sampleSub="const ok = true;"
            value={theme.codeFont}
            options={CODE_OPTS}
            onChange={(codeFont) => update({ codeFont })}
          />
        </div>
      </div>
      <SettingRow title="页面缩放" desc="整个界面一起放大缩小">
        <ZoomControl label="页面缩放" value={theme.zoom} min={0.85} max={1.25} step={0.05} onChange={(zoom) => update({ zoom })} />
      </SettingRow>
      <SettingRow title="界面字号" desc="只改文字大小">
        <ZoomControl label="界面字号" value={theme.fontScale} min={0.9} max={1.2} step={0.05} onChange={(fontScale) => update({ fontScale })} />
      </SettingRow>

      </>}

      {sub === "side" && <><SidebarSettingsSection /><BrandSection theme={theme} update={update} /></>}
      {sub === "chat" && <ChatComposerSettingsSection />}

      {sub === "home" && <>
      <SettingRow title="新会话页版面" desc="概览有用量和活跃热力图，经典只有居中的输入框">
        <Segments<HomeLayout>
          small
          label="新会话页版面"
          value={homePrefs.layout}
          onChange={(layout) => saveHomePrefs({ layout })}
          options={[
            { value: "studio", label: "概览版面" },
            { value: "classic", label: "经典居中" },
          ]}
        />
      </SettingRow>
      <SettingRow title="新会话页水波纹背景" desc="鼠标经过时泛起点阵波纹">
        <Switch on={homePrefs.ripple} onChange={(v) => saveHomePrefs({ ripple: v })} label="新会话页水波纹背景" />
      </SettingRow>
      <SettingRow title="动效档位" desc="「减弱」会关掉大部分动画">
        <Segments<Motion> small label="动效档位" value={theme.motion} onChange={(motion) => update({ motion })}
          options={[{ value: "system", label: "随系统" }, { value: "reduced", label: "减弱" }, { value: "always", label: "总是" }]} />
      </SettingRow>
      <MotionCards />
      </>}
    </div>
  );
}

/** 把选中的本地图片按最长边压缩成 data URL，避免塞爆 localStorage */
function readImageDataUrl(file: File, maxEdge: number, mime: "image/png" | "image/jpeg"): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const ctx = cv.getContext("2d");
        if (!ctx) { reject(new Error("canvas 不可用")); return; }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(mime === "image/jpeg" ? cv.toDataURL(mime, 0.82) : cv.toDataURL(mime));
      } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("图片读取失败")); };
    img.src = url;
  });
}

// ---- 品牌（DSH brand） ----
function BrandSection({ theme, update }: { theme: Theme; update: (patch: Partial<Theme>, withFlip?: boolean) => void }) {
  const brandFile = useRef<HTMLInputElement>(null);
  const brandMode: BrandMode = theme.brandMode || "default";
  return (
    <>
      <h3>品牌</h3>
      <SettingRow title="侧栏品牌栏" desc="侧栏最上面那一行">
        <Segments<BrandMode>
          small
          label="侧栏品牌栏"
          value={brandMode}
          onChange={(m) => update({ brandMode: m })}
          options={[
            { value: "default", label: "Urd" },
            { value: "custom", label: "自定义" },
            { value: "hidden", label: "隐藏" },
          ]}
        />
      </SettingRow>
      {brandMode === "custom" && (
        <div className="set-block">
          <div className="brand-row">
            {theme.brandIcon && <img className="brand-custom-img" src={theme.brandIcon} alt="" />}
            <input
              type="text"
              className="dlg-input"
              placeholder="品牌名称（如 My Studio）"
              value={theme.brandName || ""}
              onChange={(e) => update({ brandName: e.target.value })}
            />
            <button type="button" className="p-btn" onClick={() => brandFile.current?.click()}>选图标…</button>
            {theme.brandIcon && <button type="button" className="p-btn" onClick={() => update({ brandIcon: undefined })}>清除图标</button>}
            <input
              ref={brandFile}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                try { update({ brandIcon: await readImageDataUrl(f, 128, "image/png") }); } catch { /* ignore */ }
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

// ---- 侧栏设置（密度 + 状态点位置 + 收起方式 + 悬停预览 + 快捷入口，同步 Sidebar.tsx） ----
function SidebarSettingsSection() {
  const { density, statusSide, collapsedMode, peek, entries } = useUiPrefs(useShallow((s) => ({
    density: s.sidebarDensity,
    statusSide: s.sidebarStatusSide,
    collapsedMode: s.sidebarCollapsedMode,
    peek: s.sidebarPeek,
    entries: s.sidebarEntries,
  })));
  const { setSidebarDensity, setSidebarStatusSide, setSidebarCollapsedMode, setSidebarPeek, toggleSidebarEntry } = useUiPrefs.getState();
  const entryList: [SidebarEntryId, string][] = [
    ["search", keys("搜索（⌘K）")],
    ["skills", "技能与命令"],
    ["shortcuts", keys("快捷键总表（⌘/）")],
    ["project", "项目资料"],
    ...(isCoreMode ? [["schedules", "定时任务"] as [SidebarEntryId, string]] : []),
  ];
  return (
    <>
      <h3>侧栏</h3>
      <SettingRow title="侧栏密度" desc="每一行的高度和间距">
        <Segments<SidebarDensity>
          small
          label="侧栏密度"
          value={density}
          onChange={setSidebarDensity}
          options={[
            { value: "relaxed", label: "舒展" },
            { value: "compact", label: "紧凑" },
          ]}
        />
      </SettingRow>
      <SettingRow title="会话状态点位置" desc="运行中、有新回复（蓝）、等你确认（黄）的小点">
        <Segments<SidebarStatusSide>
          small
          label="会话状态点位置"
          value={statusSide}
          onChange={setSidebarStatusSide}
          options={[
            { value: "right", label: "行尾" },
            { value: "left", label: "行首" },
          ]}
        />
      </SettingRow>
      <SettingRow title="侧栏收起形态" desc="收起后留一排图标，或完全隐藏">
        <Segments<SidebarCollapsedMode>
          small
          label="侧栏收起形态"
          value={collapsedMode}
          onChange={setSidebarCollapsedMode}
          options={[
            { value: "rail", label: "窄图标轨" },
            { value: "hidden", label: "完全隐藏" },
          ]}
        />
      </SettingRow>
      <SettingRow title="收起时悬停左缘预览侧栏" desc="鼠标停在窗口左边时，侧栏浮出来">
        <Switch on={peek} onChange={setSidebarPeek} label="收起时悬停左缘预览侧栏" />
      </SettingRow>
      <div className="set-block">
        <div className="set-t">顶部快捷入口</div>
        <div className="set-d">「新对话」下面显示哪些，在侧栏顶部点右键也能改</div>
        <div className="side-entry-grid">
          {entryList.map(([id, label]) => (
            <label key={id} className="side-entry-chk">
              <input type="checkbox" checked={entries[id]} onChange={() => toggleSidebarEntry(id)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

// ---- 阅读与输入设置（DSH chat-anchor / composer-markdown / composerBottomGap） ----
function ChatComposerSettingsSection() {
  const { chatAnchor, composerMarkdown, composerGap } = useUiPrefs(useShallow((s) => ({
    chatAnchor: s.chatAnchor,
    composerMarkdown: s.composerMarkdown,
    composerGap: s.composerGap,
  })));
  const { setChatAnchor, setComposerMarkdown, setComposerGap } = useUiPrefs.getState();
  return (
    <>
      <SettingRow title="回答首行定位" desc="发出消息后停在回答开头，不跟着长回答往下滚">
        <Switch on={chatAnchor} onChange={setChatAnchor} label="回答首行定位" />
      </SettingRow>
      <SettingRow title="输入框 Markdown 与公式实时预览" desc="输入里有 Markdown 或公式时，上方显示排好的样子">
        <Switch on={composerMarkdown} onChange={setComposerMarkdown} label="输入框 Markdown 与公式实时预览" />
      </SettingRow>
      <SettingRow title="输入框底部留白" desc="输入框离窗口底边多远">
        <Segments<ComposerGap>
          small
          label="输入框底部留白"
          value={composerGap}
          onChange={setComposerGap}
          options={[
            { value: "compact", label: "紧凑" },
            { value: "theme", label: "默认" },
            { value: "roomy", label: "舒展" },
          ]}
        />
      </SettingRow>
    </>
  );
}

// ---- 动效预览卡（DSH settings-cards + shared/preview-cards）：一张卡一个选项，点卡就是选；卡里的样例照这个选项的样子动 ----

/** 每 everyMs 走一步，走到 steps 回到 0；页面藏起来或 hold() 为真时停在原地（DSH use-preview-step） */
function usePreviewStep(everyMs: number, steps: number, hold?: () => boolean) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    setStep(0);
    const t = window.setInterval(() => {
      if (document.hidden || hold?.()) return;
      setStep((s) => (s + 1 >= steps ? 0 : s + 1));
    }, everyMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everyMs, steps]);
  return step;
}

interface CardOpt<V extends string> { value: V; label: string; content: React.ReactNode; attrs?: Record<string, string | undefined> }

function PreviewCards<V extends string>({ label, cardClass, options, value, onPick, showLabels, pickerRef }: {
  label: string; cardClass: string; options: CardOpt<V>[]; value: V; onPick: (v: V) => void; showLabels?: boolean; pickerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div className="pv-picker" role="group" aria-label={label} ref={pickerRef}>
      {options.map((o) => (
        <button key={o.value} type="button" className={"pv-card " + cardClass} {...o.attrs}
          data-active={o.value === value ? "" : undefined} aria-pressed={o.value === value} aria-label={o.label}
          onClick={() => { if (o.value !== value) onPick(o.value); }}>
          {showLabels && <span className="pv-label">{o.label}</span>}
          {o.content}
        </button>
      ))}
    </div>
  );
}

function RevealPicker() {
  const on = useUiPrefs((s) => s.chatReveal);
  const setOn = useUiPrefs((s) => s.setChatReveal);
  const chars = Array.from("新到的字先淡后实");
  const period = motionMs("--dsh-claude-period-preview-reveal", 4000);
  const arrival = Math.round(period * 0.45);
  const gap = Math.max(1, Math.round(arrival / chars.length));
  const steps = chars.length + Math.max(0, Math.round((period - arrival) / gap));
  const shown = Math.min(usePreviewStep(gap, steps), chars.length);
  const sample = (
    <span className="pv-reveal-sample" aria-hidden="true">
      {chars.map((c, i) => <span key={i} className="pv-reveal-piece" data-in={i < shown ? "" : undefined}>{c}</span>)}
    </span>
  );
  return (
    <PreviewCards<"on" | "off">
      label="流式新字" cardClass="pv-reveal" showLabels value={on ? "on" : "off"} onPick={(v) => setOn(v === "on")}
      options={[
        { value: "on", label: "淡入", content: sample, attrs: { "data-fade": "" } },
        { value: "off", label: "直接出现", content: sample },
      ]}
    />
  );
}

const ENTER_TEXTS = ["帮我看看这个报错", "顺手补一下测试", "提交一下"];

function EnterPicker() {
  const mode = useUiPrefs((s) => s.messageEnter);
  const setMode = useUiPrefs((s) => s.setMessageEnter);
  const picker = useRef<HTMLDivElement>(null);
  // 减弱动效时卡停在已有的两条上，不冒出没有入场的新消息（DSH hold: motionReduced）
  const step = usePreviewStep(motionMs("--dsh-claude-period-preview-enter", 2600), Number.MAX_SAFE_INTEGER, motionReduced);
  const shown: number[] = [];
  for (let id = Math.max(0, step - 1); id <= step + 1; id++) shown.push(id);
  const first = useRef(true);
  // 新消息已经把列顶上去一行：先无过渡压回原位，再放开让它滑上去（FLIP）
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return; }
    for (const stack of picker.current?.querySelectorAll<HTMLElement>(".pv-enter-stack") ?? []) {
      const row = parseFloat(getComputedStyle(stack).getPropertyValue("--pv-enter-row")) || 28;
      stack.style.transition = "none";
      stack.style.transform = `translateY(${row}px)`;
      void stack.offsetWidth;
      stack.style.transition = "";
      stack.style.transform = "";
    }
  }, [step]);
  const sample = (
    <span className="pv-enter-sample" aria-hidden="true">
      <span className="pv-enter-stack">
        {shown.map((id, at) => (
          <span key={id} className="pv-enter-bubble" data-standing={at < shown.length - 1 ? "" : undefined}>{ENTER_TEXTS[id % ENTER_TEXTS.length]}</span>
        ))}
      </span>
    </span>
  );
  return (
    <PreviewCards<MessageEnter>
      label="发送消息入场" cardClass="pv-enter" showLabels value={mode} onPick={setMode} pickerRef={picker}
      options={[
        { value: "grow", label: "在原地长出来", content: sample, attrs: { "data-enter": "grow" } },
        { value: "flight", label: "从输入框飞上来", content: sample, attrs: { "data-enter": "flight" } },
      ]}
    />
  );
}

function OngoingPicker() {
  const style = useUiPrefs((s) => s.runningStyle);
  const setStyle = useUiPrefs((s) => s.setRunningStyle);
  const opt = (v: RunningStyle, label: string): CardOpt<RunningStyle> => ({
    value: v, label,
    content: (
      <>
        <span className="pv-label">{label}</span>
        <span className={"conv pv-ongoing-sample" + (v === "shimmer" ? " is-shimmer" : "")} aria-hidden="true">
          <span className="t">后台对话示例</span>
          {v === "breathe" && <span className="run" />}
          {v === "ring" && <span className="run-ring" />}
        </span>
      </>
    ),
  });
  return (
    <PreviewCards<RunningStyle>
      label="进行中对话的动效" cardClass="pv-ongoing" value={style} onPick={setStyle}
      options={[opt("breathe", "灰色呼吸"), opt("ring", "转圈"), opt("shimmer", "扫光")]}
    />
  );
}

function MotionCards() {
  return (
    <>
      <div className="set-block"><div className="set-t">进行中对话的动效</div><OngoingPicker /></div>
      <div className="set-block">
        <div className="set-t">流式新字</div>
        <div className="set-d pv-reduced-note">当前动效档位为「减弱」，这项暂不生效</div>
        <RevealPicker />
      </div>
      <div className="set-block">
        <div className="set-t">发送消息入场</div>
        <div className="set-d pv-reduced-note">当前动效档位为「减弱」，这项暂不生效</div>
        <EnterPicker />
      </div>
      <div className="set-block">
        <div className="set-t">等待行与运行中摘要</div>
        <div className="pv-picker">
          <div className="pv-card pv-motion"><span className="pv-label">等待圆点</span><span className="pv-wait"><WaitDots demo /><span>正在思考</span></span></div>
          <div className="pv-card pv-motion"><span className="pv-label">扫光带</span><span className="steps running"><Sweep className="steps-sum" text="运行 3 条命令" /></span></div>
        </div>
      </div>
    </>
  );
}

// ---- 3. Claude Code 服务器端设置（照 c2-frontend/app.js:2490-2530） ----
interface CCField {
  key: string;
  kind: "toggle" | "choice" | "text";
  title: string;
  detail: string;
  options?: [string, string][];
  unset?: string;
  placeholder?: string;
  toNum?: boolean;
  isList?: boolean;
}

const CC_GROUPS: { name: string; fields: CCField[] }[] = [
  {
    name: "上下文与压缩",
    fields: [
      { key: "autoCompactEnabled", kind: "toggle", title: "自动压缩上下文", detail: "快满时自动把较早的对话浓缩成摘要" },
      {
        key: "autoCompactWindow", kind: "choice", title: "自动压缩阈值", detail: "到阈值前约 33k 就压缩，选 300k 就是约 267k。按账号分开存", unset: "默认（约 150k）", toNum: true,
        options: [100000, 200000, 300000, 400000, 500000, 750000, 1000000].map((v) => [String(v), `${v / 1000}k`]),
      },
      { key: "precomputeCompactionEnabled", kind: "toggle", title: "提前准备压缩摘要", detail: "后台提前算好摘要，真正压缩时少等" },
      { key: "autoMemoryEnabled", kind: "toggle", title: "自动记忆", detail: "允许读写自动记忆目录" },
      { key: "autoDreamEnabled", kind: "toggle", title: "后台整理记忆", detail: "空闲时在后台归并整理记忆" },
    ],
  },
  {
    name: "模型与额度",
    fields: [
      { key: "alwaysThinkingEnabled", kind: "toggle", title: "扩展思考", detail: "关闭后模型不再进行扩展思考" },
      { key: "showThinkingSummaries", kind: "toggle", title: "显示思考过程", detail: "在对话里展示思考摘要（默认开启）" },
      { key: "fallbackModel", kind: "text", title: "备用模型", detail: "主模型过载时依次改用，逗号分隔（最多 5 个）", placeholder: "例如 sonnet, haiku", isList: true },
      { key: "autoContinueAtUsageLimit", kind: "toggle", title: "额度用尽后自动继续", detail: "触顶时等待重置并自动接着做" },
      { key: "switchModelsOnFlag", kind: "toggle", title: "触发安全拦截时换模型", detail: "消息被拦截时自动换其他模型继续" },
      {
        key: "promptCacheTtl", kind: "choice", title: "提示缓存时长", detail: "主对话提示缓存保留时间", unset: "默认（自动）",
        options: [["5m", "5 分钟"], ["1h", "1 小时"]],
      },
      {
        key: "subagentPromptCacheTtl", kind: "choice", title: "子任务缓存时长", detail: "子任务请求的提示缓存时长", unset: "默认（自动）",
        options: [["5m", "5 分钟"], ["1h", "1 小时"]],
      },
    ],
  },
  {
    name: "行为与 Git",
    fields: [
      { key: "language", kind: "text", title: "回复语言", detail: "例如 chinese、japanese；留空由 Claude Code 决定", placeholder: "留空默认" },
      {
        key: "bashOutputMaxChars", kind: "choice", title: "命令输出上限", detail: "单条命令传给 Claude 的字符上限", unset: "默认（16K）", toNum: true,
        options: [10000, 30000, 60000, 100000, 128000].map((v) => [String(v), `${v / 1000}K 字符`]),
      },
      { key: "toolSearch", kind: "toggle", title: "工具搜索", detail: "按需检索工具说明" },
      {
        key: "attribution", kind: "choice", title: "提交与 PR 署名", detail: "Claude Code 默认在 commit 和 PR 里加署名", unset: "默认（加署名）",
        options: [["false", "不加署名"]],
      },
      { key: "includeGitInstructions", kind: "toggle", title: "内置 Git 流程说明", detail: "系统提示词里附带的提交与开 PR 规范" },
    ],
  },
];

function ClaudeTab() {
  const { ccValues, ccSaving, status } = useC2(useShallow((s) => ({ ccValues: s.ccValues, ccSaving: s.ccSaving, status: s.status })));
  const { fetchCCSettings, saveCCSettings } = useC2.getState();
  const [typed, setTyped] = useState<Record<string, string>>({});

  // 每次打开、每次重新连上都重读：值在服务器上，官方客户端或另一台电脑也会改；切账号后要等连上才读得到
  useEffect(() => { if (!status || status === "online") fetchCCSettings(); }, [status, fetchCCSettings]);

  if (status && status !== "online") return <div className="set-pane"><p className="p-empty">当前未在线，连上服务器后才能读写 Claude Code 设置。</p></div>;
  if (!ccValues) return <div className="set-pane"><p className="p-empty">正在读取服务器上的 Claude Code 设置…</p></div>;

  return (
    <div className="set-pane">
      {CC_GROUPS.map((g) => (
        <div key={g.name}>
          <h3>{g.name}</h3>
          {g.fields.map((f) => {
            const v = ccValues[f.key];
            if (f.kind === "text") {
              const display = typed[f.key] ?? (Array.isArray(v) ? v.join(", ") : String(v || ""));
              return (
                <SettingRow key={f.key} title={f.title} desc={f.detail}>
                  <input
                    type="text"
                    className="set-input"
                    disabled={ccSaving}
                    placeholder={f.placeholder || ""}
                    value={display}
                    onChange={(e) => setTyped((m) => ({ ...m, [f.key]: e.target.value }))}
                    onBlur={() => {
                      if (!(f.key in typed)) return;
                      const raw = typed[f.key].trim();
                      setTyped((m) => { const n = { ...m }; delete n[f.key]; return n; });
                      const val = f.isList ? (raw ? raw.split(/[,，\s]+/).filter(Boolean).slice(0, 5) : null) : (raw || null);
                      saveCCSettings({ [f.key]: val });
                    }}
                  />
                </SettingRow>
              );
            }
            const opts: [string, string][] = [
              ["", f.unset || "默认"],
              ...(f.kind === "toggle" ? ([["true", "开启"], ["false", "关闭"]] as [string, string][]) : (f.options || [])),
            ];
            const cur = v === null || v === undefined ? "" : String(v);
            return (
              <SettingRow key={f.key} title={f.title} desc={f.detail}>
                <select
                  className="set-sel"
                  disabled={ccSaving}
                  value={cur}
                  onChange={(e) => {
                    const s = e.target.value;
                    const val = s === "" ? null : f.kind === "toggle" ? s === "true" : f.toNum ? Number(s) : s === "false" ? false : s;
                    saveCCSettings({ [f.key]: val });
                  }}
                >
                  {opts.map(([ov, label]) => <option key={ov} value={ov}>{label}</option>)}
                </select>
              </SettingRow>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---- 4. 长期指令（/memory） ----
function InstructionsTab() {
  const { instructions, instSaving, instNotice, status } = useC2(useShallow((s) => ({
    instructions: s.instructions, instSaving: s.instSaving, instNotice: s.instNotice, status: s.status,
  })));
  const { fetchInstructions, saveInstructions } = useC2.getState();
  const [draft, setDraft] = useState(instructions ?? "");

  useEffect(() => { if (instructions === null && (!status || status === "online")) fetchInstructions(); }, [instructions, status, fetchInstructions]);
  useEffect(() => { if (instructions !== null) setDraft(instructions); }, [instructions]);

  if (instructions === null) return <div className="set-pane"><p className="p-empty">正在读取长期指令…</p></div>;

  return (
    <div className="set-pane">
      <h3>长期指令（全局 CLAUDE.md）</h3>
      <p className="set-d">每次对话都会带上这里写的内容，保存在服务器上。</p>
      <textarea
        className="set-textarea"
        rows={14}
        value={draft}
        placeholder="写下你的长期规则，例如代码风格、语言偏好、常用约束…"
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="set-actions">
        <button type="button" className="primary" disabled={instSaving} onClick={() => saveInstructions(draft)}>
          {instSaving ? "保存中…" : "保存指令"}
        </button>
        {instNotice && <span className="set-ok">{instNotice}</span>}
      </div>
    </div>
  );
}

// ---- 5. MCP 扩展（/mcp + 本机 .mcpb 安装） ----
function McpCard({ s, rt, owned, onEdit, onDelete }: { s: McpServerCfg; rt?: McpRuntimeState; owned: boolean; onEdit: () => void; onDelete: () => void }) {
  const { toggleMcp, reconnectMcp } = useC2.getState();
  const on = mcpIsOn(s), state = on ? rt?.state : undefined;
  const envN = Object.keys(s.env || {}).length;
  return (
    <div className="mcp-card">
      <div className="mcp-info">
        <b>{s.name}</b>
        <span className="set-d mcp-cmd">{s.url || s.command}{envN ? ` · ${envN} 个环境变量` : ""}</span>
        {state === "ready" && rt!.tools.length > 0
          ? (
            <details className="mcp-tools">
              <summary className="mcp-st ok">已连接 · {rt!.tools.length} 个工具</summary>
              <span className="set-d">{rt!.tools.join("、")}</span>
            </details>
          )
          : (
            <span className={"mcp-st" + (state === "failed" ? " bad" : state === "ready" ? " ok" : "")}>
              {!on ? "已停用" : state === "ready" ? "已连接，但没有提供工具" : state === "failed" ? `启动失败，会自动重试：${rt!.error || "没有说明原因"}` : state ? "正在启动…" : "未连接"}
            </span>
          )}
      </div>
      <div className="mcp-acts">
        {on && <button type="button" className="p-btn" disabled={state === "connecting"} onClick={() => reconnectMcp(s.name)}>重连</button>}
        {!owned && <button type="button" className="p-btn" onClick={onEdit}>编辑</button>}
        {!owned && <button type="button" className="p-btn danger" onClick={onDelete}>删除</button>}
        <Switch on={on} onChange={(v) => toggleMcp(s.name, v)} label={`开关 ${s.name}`} />
      </div>
    </div>
  );
}

function McpTab() {
  const { mcp, mcpState } = useC2(useShallow((s) => ({ mcp: s.prefs.mcp, mcpState: s.mcpState })));
  const [form, setForm] = useState<{ old?: McpServerCfg } | null>(null);
  const { refreshMcp, toggleMcp, reconnectMcp, importMcp, addMcpServer, removeMcpServer } = useC2.getState();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [exts, setExts] = useState<McpbInstalledExt[]>([]);
  const [nativeOk, setNativeOk] = useState(false);
  const [inspecting, setInspecting] = useState<McpbInspectResult | null>(null);
  const [cfgDraft, setCfgDraft] = useState<Record<string, string>>({});
  const [expandedExt, setExpandedExt] = useState<string | null>(null);
  const [callTool, setCallTool] = useState<Record<string, string>>({});
  const [callArgs, setCallArgs] = useState<Record<string, string>>({});
  const [callOut, setCallOut] = useState<Record<string, string>>({});
  const hasPreviewMcp = mcp.some((m) => sameMcp(m.name, "c2-preview"));

  const reloadExts = async () => {
    const ok = await native.available();
    setNativeOk(ok);
    if (ok) setExts(await listInstalledMcpb().catch(() => []));
  };

  useEffect(() => {
    refreshMcp();
    reloadExts();
    const t = setInterval(refreshMcp, 2000);
    return () => clearInterval(t);
  }, [refreshMcp]);

  const byName = Object.fromEntries(mcpState.map((x) => [x.name, x]));
  const showPreviewMcpBtn = !hasPreviewMcp || byName["c2-preview"]?.state === "failed";

  const done = (message = "") => { setForm(null); setNote(message); };

  const pickMcpb = async () => {
    setBusy(true); setNote("");
    try {
      const dlg = await native.call<{ cancelled?: boolean; paths?: string[] }>("dlg.open", {
        title: "选择 .mcpb 扩展包（首版支持自带依赖的 Node stdio 服务）",
        multiple: false,
      });
      if (dlg.cancelled || !dlg.paths?.length) return;
      if (inspecting?.stagingRel) await cancelInspectMcpb(inspecting.stagingRel);
      const res = await inspectMcpb(dlg.paths[0]);
      setInspecting(res);
      const initCfg: Record<string, string> = {};
      if (res.manifest?.userConfig) {
        for (const [k, f] of Object.entries(res.manifest.userConfig)) {
          if (f.sensitive) initCfg[k] = "";
          else initCfg[k] = res.existingConfig[k] ?? (f.default !== undefined ? String(f.default) : "");
        }
      }
      setCfgDraft(initCfg);
    } catch (e: any) {
      setNote(`打开或校验 .mcpb 失败：${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmInstallMcpb = async () => {
    if (!inspecting || !inspecting.manifest) return;
    // 防止覆盖用户已手工注册的同名 C2 MCP 服务器
    const existingMcp = mcp.find((m) => sameMcp(m.name, inspecting.manifest!.name));
    if (existingMcp && !isMcpbOwnedServer(existingMcp, inspecting.extId)) {
      setNote(`已阻止安装：C2 中已存在同名手工 MCP 配置「${existingMcp.name}」，为避免覆盖原有配置请先处理冲突项`);
      return;
    }
    setBusy(true); setNote("");
    try {
      const res = await installMcpb(inspecting, cfgDraft);
      if (!res.ok || !res.ext) {
        setNote(res.error || "安装失败");
        return;
      }
      const { message: regMsg } = await addMcpServer({ name: res.ext.mcpName, command: res.ext.command });
      if (res.upgradedFrom) await reconnectMcp(res.ext.mcpName);
      setInspecting(null);
      setCfgDraft({});
      await reloadExts();
      setExpandedExt(res.ext.extId);
      setNote(
        res.upgradedFrom
          ? `已从 v${res.upgradedFrom} 升级到 v${res.ext.activeVersion}（发现 ${res.ext.tools.length} 个工具，已保留旧版目录）；${regMsg}`
          : `已安装 ${res.ext.displayName} v${res.ext.activeVersion}（发现 ${res.ext.tools.length} 个工具）；${regMsg}`,
      );
    } catch (e: any) {
      setNote(`安装失败：${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const runToolTest = async (ext: McpbInstalledExt) => {
    const tool = callTool[ext.extId] || ext.tools[0]?.name;
    if (!tool) return;
    setBusy(true);
    setCallOut((m) => ({ ...m, [ext.extId]: "正在试调…" }));
    try {
      const raw = (callArgs[ext.extId] || "{}").trim();
      const parsed = raw ? JSON.parse(raw) : {};
      const r = await callInstalledMcpbTool(ext.extId, tool, parsed);
      setCallOut((m) => ({
        ...m,
        [ext.extId]: r.ok ? JSON.stringify(r.result, null, 2) : `调用失败：${r.error || "未知错误"}`,
      }));
    } catch (e: any) {
      setCallOut((m) => ({ ...m, [ext.extId]: `参数或调用出错：${e?.message || String(e)}` }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="set-pane">
      <div className="set-head-row">
        <div>
          <h3>本机 MCP 服务器</h3>
          <div className="set-d">在你的电脑上运行，Claude 可以调用</div>
        </div>
        <div className="set-actions">
          {nativeOk && (
            <button type="button" className="p-btn" disabled={busy} onClick={pickMcpb}>安装 .mcpb 扩展…</button>
          )}
          {showPreviewMcpBtn && (
            <button type="button" className="p-btn" disabled={busy} onClick={async () => {
              setBusy(true); setNote("");
              try {
                setNote((await addMcpServer({ name: "c2-preview", command: await previewMcpCommand() })).message);
                if (hasPreviewMcp) await reconnectMcp("c2-preview");
              } catch (e: any) {
                setNote(`启用预览 MCP 失败：${e?.message || String(e)}`);
              } finally { setBusy(false); }
            }}>{hasPreviewMcp ? "重试启用预览 MCP" : "启用预览 MCP"}</button>
          )}
          <button type="button" className="p-btn" disabled={busy} onClick={async () => {
            setBusy(true); setNote("");
            try { setNote(await importMcp()); } finally { setBusy(false); }
          }}>{busy ? "处理中…" : "从其他应用导入"}</button>
          <button type="button" className="p-btn primary" onClick={() => { setNote(""); setForm({}); }}>添加</button>
        </div>
      </div>
      {note && <div className="set-ok" role="status">{note}</div>}
      {form && !form.old && <McpForm onDone={done} />}

      {inspecting && (
        <div className="mcp-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div>
              <b>{inspecting.manifest ? `${inspecting.manifest.displayName} v${inspecting.manifest.version}` : "扩展校验未通过"}</b>
              {inspecting.manifest?.author && <span className="set-d"> · {inspecting.manifest.author}</span>}
              {inspecting.duplicateVersion
                ? <span className="set-ok" style={{ marginLeft: 8 }}>重装 v{inspecting.manifest?.version}（新包启动并列出工具后才替换，凭据沿用）</span>
                : inspecting.upgradeFrom && <span className="set-ok" style={{ marginLeft: 8 }}>从 v{inspecting.upgradeFrom} 升级（将保留旧版，新版启动并列出工具后才切换）</span>}
            </div>
            <button type="button" className="p-btn" disabled={busy} onClick={async () => {
              await cancelInspectMcpb(inspecting.stagingRel);
              setInspecting(null);
            }}>取消</button>
          </div>
          {inspecting.manifest?.description && <div className="set-d">{inspecting.manifest.description}</div>}
          {inspecting.manifest && (
            <div className="set-d">
              类型：{inspecting.manifest.serverType} · 入口：{inspecting.manifest.entryPoint || "（未指定）"} · Node：v{inspecting.manifest.currentNode}
              {inspecting.manifest.nodeRequirement ? `（要求 ${inspecting.manifest.nodeRequirement}）` : ""}
            </div>
          )}
          {inspecting.issues.length > 0 && (
            <div className="mcp-st bad">{inspecting.issues.join("；")}</div>
          )}
          {inspecting.notes?.length > 0 && (
            <div className="mcp-st">{inspecting.notes.join("；")}</div>
          )}
          {inspecting.ok && inspecting.manifest && Object.keys(inspecting.manifest.userConfig).length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {Object.entries(inspecting.manifest.userConfig).map(([k, f]) => {
                const keptSecret = f.sensitive && inspecting.existingSecretKeys.includes(k);
                return (
                  <label key={k} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span className="set-t">
                      {f.title}{f.required ? " *" : ""}{f.sensitive ? "（敏感凭据：仅存 0600 本机文件，不写入 C2 偏好）" : ""}
                    </span>
                    {f.description && <span className="set-d">{f.description}</span>}
                    <input
                      type={f.sensitive ? "password" : "text"}
                      className="set-input"
                      value={cfgDraft[k] ?? ""}
                      placeholder={keptSecret ? "已保存凭据（留空沿用旧值）" : (f.default !== undefined ? String(f.default) : "")}
                      onChange={(e) => setCfgDraft((d) => ({ ...d, [k]: e.target.value }))}
                    />
                  </label>
                );
              })}
            </div>
          )}
          <div className="set-actions">
            <button type="button" className="p-btn primary" disabled={busy || !inspecting.ok} onClick={confirmInstallMcpb}>
              {busy ? "启动校验中…" : inspecting.duplicateVersion ? "验证并重装" : inspecting.upgradeFrom ? "验证新版并升级" : "安装并校验工具"}
            </button>
          </div>
        </div>
      )}

      {exts.length > 0 && (
        <>
          <h3>已安装的 .mcpb 扩展</h3>
          <div className="mcp-list">
            {exts.map((ext) => {
              const open = expandedExt === ext.extId;
              const selTool = callTool[ext.extId] || ext.tools[0]?.name || "";
              return (
                <div key={ext.extId} className="mcp-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <div className="mcp-info">
                      <b>{ext.displayName} <span className="set-d">v{ext.activeVersion}</span></b>
                      <span className="set-d">
                        {ext.description || ext.mcpName}
                        {ext.versions.length > 1 ? ` · 已保留版本：${ext.versions.join(", ")}` : ""}
                        {ext.secretKeys.length ? ` · 已隔离保存 ${ext.secretKeys.length} 项凭据` : ""}
                      </span>
                      <span className={"mcp-st" + (ext.enabled ? " ok" : "")}>
                        {ext.enabled ? `已启用 · ${ext.tools.length} 个工具` : "已禁用"}
                      </span>
                    </div>
                    <div className="mcp-acts">
                      <button type="button" className="p-btn" disabled={busy} onClick={() => setExpandedExt(open ? null : ext.extId)}>
                        {open ? "收起工具" : `工具与试调 (${ext.tools.length})`}
                      </button>
                      <Switch
                        on={ext.enabled}
                        label={`开关扩展 ${ext.displayName}`}
                        onChange={async (v) => {
                          setBusy(true);
                          try {
                            await setMcpbEnabled(ext.extId, v);
                            await toggleMcp(ext.mcpName, v);
                            await reloadExts();
                          } finally { setBusy(false); }
                        }}
                      />
                      <button type="button" className="p-btn danger" disabled={busy} onClick={async () => {
                        const ok = await ask({
                          title: `卸载扩展「${ext.displayName}」？`,
                          body: `将从 C2 注销 ${ext.mcpName}，并删除 C2Refresh/extensions/${ext.extId} 下的全部版本和凭据。`,
                          ok: "卸载",
                          danger: true,
                        });
                        if (!ok) return;
                        setBusy(true); setNote("");
                        try {
                          const existingMcp = mcp.find((m) => sameMcp(m.name, ext.mcpName));
                          if (existingMcp && isMcpbOwnedServer(existingMcp, ext.extId)) {
                            const reg = await removeMcpServer(ext.mcpName);
                            if (!reg.ok) {
                              setNote(`卸载已中止：${reg.message}（保留扩展文件与凭据）`);
                              return;
                            }
                            await uninstallMcpb(ext.extId);
                            await reloadExts();
                            setNote(`已卸载 ${ext.displayName}（${reg.message}）`);
                          } else {
                            // 若 C2 里同名项不属于本扩展，仅删本扩展目录，不动手工 MCP
                            await uninstallMcpb(ext.extId);
                            await reloadExts();
                            setNote(`已卸载本地扩展 ${ext.displayName}${existingMcp ? `（未改动同名手工 MCP「${existingMcp.name}」）` : ""}`);
                          }
                        } finally { setBusy(false); }
                      }}>卸载</button>
                    </div>
                  </div>
                  {open && (
                    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <select
                          className="set-sel"
                          value={selTool}
                          onChange={(e) => setCallTool((m) => ({ ...m, [ext.extId]: e.target.value }))}
                        >
                          {ext.tools.map((t) => <option key={t.name} value={t.name}>{t.name}{t.description ? ` — ${t.description.slice(0, 40)}` : ""}</option>)}
                        </select>
                        <button type="button" className="p-btn" disabled={busy} onClick={async () => {
                          setBusy(true);
                          try {
                            const p = await probeInstalledMcpb(ext.extId);
                            await reloadExts();
                            setNote(p.ok ? `${ext.displayName} 探测成功：${(p.tools || []).length} 个工具` : `探测失败：${p.error}`);
                          } finally { setBusy(false); }
                        }}>重新探测工具</button>
                        <button type="button" className="p-btn primary" disabled={busy || !selTool} onClick={() => runToolTest(ext)}>试调工具</button>
                      </div>
                      <textarea
                        className="set-textarea"
                        rows={2}
                        placeholder='工具参数 JSON，例如 {"text":"hello"}'
                        value={callArgs[ext.extId] ?? "{}"}
                        onChange={(e) => setCallArgs((m) => ({ ...m, [ext.extId]: e.target.value }))}
                      />
                      {callOut[ext.extId] && (
                        <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "var(--surface)", overflow: "auto", maxHeight: 160, fontSize: 12 }}>
                          {callOut[ext.extId]}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {!mcp.length ? (
        !form && <div className="p-empty">还没有 MCP 服务器。点右上角「添加」填一条启动命令，或者「从其他应用导入」。</div>
      ) : (
        <div className="mcp-list">
          {mcp.map((s) => form?.old?.name === s.name ? <McpForm key={s.name} old={form.old} onDone={done} /> : (
            <McpCard
              key={s.name} s={s} rt={byName[mcpKey(s.name)]}
              owned={exts.some((x) => isMcpbOwnedServer(s, x.extId))}
              onEdit={() => { setNote(""); setForm({ old: s }); }}
              onDelete={async () => {
                if (!(await ask({ title: `删除「${s.name}」？`, body: "会停掉这个服务器，并从列表里去掉它的启动命令和环境变量。", ok: "删除", danger: true }))) return;
                done((await removeMcpServer(s.name)).message);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---- 6. 提示片段（;name） ----
function SnippetsTab() {
  const snippets = useC2((s) => s.prefs.snippets);
  const { saveSnippets } = useC2.getState();
  const [name, setName] = useState("");
  const [val, setVal] = useState("");

  const add = () => {
    const n = name.trim();
    const v = val.trim();
    if (!n || !v) return;
    saveSnippets([...snippets.filter((x) => x.n !== n), { n, v }]);
    setName("");
    setVal("");
  };

  return (
    <div className="set-pane">
      <h3>提示片段（在输入框打 <code>;名称</code> 插入）</h3>
      <div className="snip-add">
        <input type="text" className="set-input" placeholder="简短名称，例如 review" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea className="set-textarea" rows={3} placeholder="片段正文内容…" value={val} onChange={(e) => setVal(e.target.value)} />
        <div className="set-actions">
          <button type="button" className="primary" disabled={!name.trim() || !val.trim()} onClick={add}>添加 / 覆盖片段</button>
        </div>
      </div>
      {snippets.length ? (
        <div className="mcp-list">
          {snippets.map((sn) => (
            <div key={sn.n} className="mcp-card">
              <div className="mcp-info">
                <b>;{sn.n}</b>
                <span className="set-d">{sn.v}</span>
              </div>
              <button type="button" className="p-btn danger" onClick={() => saveSnippets(snippets.filter((x) => x.n !== sn.n))}>删除</button>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-empty">还没有保存任何片段。</div>
      )}
    </div>
  );
}

// ---- 7. 账号与用量（/cost） ----
const fmtTok = (n = 0) => (n >= 1_000_000 ? (n / 1_000_000).toFixed(2) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
const fmtUsd = (n = 0) => "$" + Number(n || 0).toFixed(2);

// 日期显示照原版 accountTab()（c2-frontend/app.js:2572）。
const fmtDay = (d: Date) => d.toLocaleDateString(undefined, { year: "numeric", month: "2-digit", day: "2-digit" });
const fmtWhen = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" className="sp-copy" onClick={() => navigator.clipboard.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); }).catch(() => {})}>
      {ok ? "已复制" : "复制"}
    </button>
  );
}

function AccountTab() {
  const { accountInfo, usage, member, cardNotice, acctAsk } = useC2(useShallow((s) => ({
    accountInfo: s.accountInfo, usage: s.usage, member: s.member, cardNotice: s.cardNotice, acctAsk: s.acctAsk,
  })));
  const { fetchAccountInfo, askAdmin, redeemCard, redeemMonth } = useC2.getState();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { fetchAccountInfo(); }, [fetchAccountInfo]);

  const a = accountInfo;
  // 订阅套餐：subscription 首字母大写，再按 tier 加 20x / 5x（同原版）。
  const plan = a?.subscription
    ? String(a.subscription).replace(/^./, (c) => c.toUpperCase()) + (/max_20x/i.test(a.tier || "") ? " 20x" : /max_5x/i.test(a.tier || "") ? " 5x" : "")
    : "";
  const loginLeft = a?.logged_in && a.login_expires_at ? Math.floor((a.login_expires_at * 1000 - Date.now()) / 86400000) : null;

  const spans: [string, any][] = usage ? [["24 小时", usage.today], ["7 天", usage.week], ["30 天", usage.month]].filter(([, s]) => !!s) as [string, any][] : [];
  const hit = (s: any) => {
    const a = (s?.input || 0) + (s?.cache_write || 0) + (s?.cache_read || 0);
    return a ? Math.round((100 * (s.cache_read || 0)) / a) + "%" : "—";
  };

  return (
    <div className="set-pane">
      <h3>账号</h3>
      {isCoreMode && <CoreAccounts />}
      <div className="sp-sec">
        {!isCoreMode && <div className="sp-row"><span className="sp-k">账号名</span><span className="sp-v">{member || "—"}</span></div>}
        {usage?.label && <div className="sp-row"><span className="sp-k">员工编号</span><span className="sp-v mono">{usage.label}</span></div>}
        <div className="sp-row">
          <span className="sp-k">C2 账号有效期至</span>
          {usage?.expires_at ? (() => {
            const left = expiryLeft(usage.expires_at);
            const color = left.tone === "bad" ? "var(--bad)" : left.tone === "warn" ? "var(--warn)" : undefined;
            return <span className="sp-v mono" style={color ? { color } : undefined}>{fmtWhen(usage.expires_at)} · {left.text}</span>;
          })() : <span className="sp-v mono">长期有效</span>}
        </div>
      </div>
      <LimitResets />

      <h3>Claude 订阅</h3>
      <div className="sp-sec">
        {!a ? (
          <div className="sp-row"><span className="sp-k">登录状态</span><span className="sp-v"><WaitDots /></span></div>
        ) : (
          <>
            <div className="sp-row"><span className="sp-k">登录状态</span>
              <span className="sp-v" style={{ color: a.logged_in ? "var(--ok)" : "var(--bad)" }}>
                {a.logged_in ? `已登录（${[a.method, a.subscription].filter(Boolean).join("，") || "正常"}）` : "未登录"}
              </span>
            </div>
            {a.logged_in && plan && <div className="sp-row"><span className="sp-k">订阅套餐</span><span className="sp-v">{plan}</span></div>}
            {a.logged_in && a.org_name && <div className="sp-row"><span className="sp-k">组织</span><span className="sp-v">{a.org_name}</span></div>}
            {a.logged_in && a.renews_on && <div className="sp-row"><span className="sp-k">订阅下次续费</span><span className="sp-v mono">{fmtDay(new Date(a.renews_on + "T12:00:00"))}</span></div>}
            {a.logged_in && a.login_expires_at && <div className="sp-row"><span className="sp-k">Claude 登录有效期至</span><span className="sp-v mono">{fmtDay(new Date(a.login_expires_at * 1000))}</span></div>}
            {a.logged_in && a.org_id && (
              <details className="set-more">
                <summary>更多信息</summary>
                <div className="sp-row"><span className="sp-k">组织号</span>
                  <span className="sp-v-wrap"><span className="sp-v mono" title={a.org_id}>{a.org_id}</span><CopyBtn text={a.org_id} /></span>
                </div>
              </details>
            )}
          </>
        )}
      </div>
      {a && (
        <div className="set-d">
          {a.cloud ? <>在「云端与登录」页登录或退出你自己的 Claude 账号。</>
            : a.logged_in ? "订阅登录由管理员在后台管理，你所有电脑共用。" : "还没有登录订阅，请联系管理员在后台为你登录。"}
          {a.logged_in && !a.renews_on && " 管理员还没有登记这个订阅的开始日期，所以无法显示续费日。"}
        </div>
      )}
      {loginLeft !== null && loginLeft <= 10 && (
        <div className="p-err" style={loginLeft < 0 ? undefined : { color: "var(--warn)", background: "color-mix(in oklch, var(--warn) 10%, transparent)" }}>
          {(loginLeft < 0 ? "Claude 登录已经失效，" : `Claude 登录还有 ${loginLeft} 天失效，失效后无法对话，`) + (a?.cloud ? "到「云端与登录」页重新登录。" : "请联系管理员重新登录。")}
        </div>
      )}
      {a?.ask_button && (
        <div className="set-actions">
          <button type="button" className="p-btn" disabled={acctAsk === "busy"} onClick={() => askAdmin()}>{a.ask_button}</button>
          {acctAsk === "sent" && <span className="set-ok">已通知管理员。</span>}
        </div>
      )}

      {isCoreMode ? <CoreNet /> : <>
      <h3>账号管理</h3>
      <div className="sp-sec">
        <div className="sp-row"><span className="sp-k">添加或删除账号</span><span className="sp-v">{isEmbedded ? "放 use-orig-ui 开关后按 Cmd+Shift+R，切回原版界面操作" : "菜单栏「Claude → 显示 C2 原窗口」"}</span></div>
      </div>
      </>}

      <h3>续期与兑换</h3>
      <div className="set-actions">
        <input
          type="text"
          className="set-input"
          placeholder="输入 16 位卡密（ABCD-EFGH-JKLM-NPQR）"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <button type="button" className="primary" disabled={busy || !code.trim()} onClick={async () => {
          setBusy(true);
          try { await redeemCard(code); setCode(""); } finally { setBusy(false); }
        }}>兑换卡密</button>
        {usage?.points != null && (
          <button type="button" className="p-btn" onClick={() => redeemMonth()}>积分兑月卡（{usage.points} 分）</button>
        )}
      </div>
      {cardNotice && <div className={cardNotice.ok ? "set-ok" : "p-err"}>{cardNotice.text}</div>}

      <h3>用量统计</h3>
      {spans.length ? (
        <div className="table-wrap">
          <table className="usage-tbl">
            <thead>
              <tr><th>指标</th>{spans.map(([n]) => <th key={n}>{n}</th>)}</tr>
            </thead>
            <tbody>
              <tr><td>费用</td>{spans.map(([n, s]) => <td key={n}>{fmtUsd(s.cost_usd)}</td>)}</tr>
              <tr><td>请求数</td>{spans.map(([n, s]) => <td key={n}>{s.requests || 0}</td>)}</tr>
              <tr><td>输入（含写缓存）</td>{spans.map(([n, s]) => <td key={n}>{fmtTok((s.input || 0) + (s.cache_write || 0))}</td>)}</tr>
              <tr><td>缓存读取</td>{spans.map(([n, s]) => <td key={n}>{fmtTok(s.cache_read || 0)}</td>)}</tr>
              <tr><td>输出</td>{spans.map(([n, s]) => <td key={n}>{fmtTok(s.output || 0)}</td>)}</tr>
              <tr><td>缓存命中率</td>{spans.map(([n, s]) => <td key={n}>{hit(s)}</td>)}</tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-empty">暂无用量统计数据。</div>
      )}
    </div>
  );
}

// ---- 设置中心主容器 ----
export function SettingsModal() {
  const tab = useC2((s) => s.settingsTab);
  const cloud = useC2((s) => cloudOn(s));
  const { openSettings, closeSettings } = useC2.getState();
  const supportOn = useBilling((b) => !!b.tickets?.on); // 服务器开了工单才有「支持」
  const unread = useBilling(unreadOf);
  const tabs = TABS.filter((t) => (cloud || !CLOUD_TABS.has(t.id)) && (t.id !== "support" || supportOn));

  useEffect(() => {
    if (!tab) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); closeSettings(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, closeSettings]);

  if (!tab) return null;

  return (
    <div className="set-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeSettings(); }}>
      <div className="set-modal" role="dialog" aria-modal="true" aria-label="设置中心">
        <aside className="set-nav">
          <div className="set-nav-title">设置</div>
          {[...new Set(tabs.map((t) => t.group))].map((g) => (
            <div key={g} className="set-nav-grp" role="group" aria-label={g}>
              <div className="set-nav-label" aria-hidden="true">{g}</div>
              {tabs.filter((t) => t.group === g).map((t) => (
                <button key={t.id} type="button" className={"set-nav-item" + (tab === t.id ? " cur" : "")} aria-current={tab === t.id ? "page" : undefined} onClick={() => openSettings(t.id)}>
                  <t.icon />{t.label}{t.id === "support" && unread > 0 ? ` (${unread})` : ""}
                </button>
              ))}
            </div>
          ))}
        </aside>
        <section className="set-main">
          <header className="set-top">
            <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
            <button type="button" className="ghost icon" onClick={closeSettings} aria-label="关闭设置"><CloseIcon /></button>
          </header>
          <div className="set-scroll" key={tab}>
            {tab === "general" && <GeneralTab />}
            {tab === "appearance" && <AppearanceTab />}
            {tab === "claude" && <ClaudeTab />}
            {tab === "instructions" && <InstructionsTab />}
            {tab === "mcp" && <McpTab />}
            {tab === "snippets" && <SnippetsTab />}
            {isCoreMode && tab === "schedules" && <SchedulesTab />}
            {cloud && tab === "cloud" && <CloudTab />}
            {cloud && tab === "plugins" && <PluginsTab />}
            {cloud && tab === "subscription" && <SubscriptionTab />}
            {cloud && tab === "support" && <SupportTab />}
            {tab === "account" && <AccountTab />}
          </div>
        </section>
      </div>
    </div>
  );
}
