import { isCoreMode, isEmbedded, isShell, kernelCtl, officialEdit, readParentPrefs, transport } from "../bridge";
import { readSessionsCache } from "../history-cache";
import { loadOwnMcp, coreMcp, normalizeMcp } from "../mcp";
import { officialPrefs } from "../kernel-prefs";
import { PREFS_EVENT, ownsCore, switchTo } from "../core/conn";
import type { Session, Account, Prefs, SwitchJob, C2State, SetC2, GetC2 } from "./types";
import { saved, loadUsageCache } from "./local-cache";
import { resetAccountServices } from "./service-events";

interface AccountHooks {
  cacheAfterLogin(active: string): void;
  loadLocal(): void;
  resetSessionState(): void;
}

export function bindAccount(set: SetC2, get: GetC2, hooks: AccountHooks) {
  const { invoke } = transport;
  let switchingNative = false;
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
    hooks.cacheAfterLogin(prefs.active);
    hooks.loadLocal();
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
  /** 换账号：上一个账号的对话、额度、弹窗都清掉 */
  const forgetAccount = (more: Partial<C2State>) => {
    get().newChat();
    hooks.resetSessionState();
    resetAccountServices();
    set({
      sessions: [], consents: [], usage: null, member: "", accountInfo: null, cloudState: null, handoff: null,
      // 这两份按账号存在服务器上：不清的话，设置页显示的是上一个账号的值，长期指令还会存到新账号里
      ccValues: null, ccSaving: false, instructions: null, instSaving: false, instNotice: "",
      ...more,
    });
  };
  const actions: Pick<C2State, "switchAccount" | "dismissSwitch"> = {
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
  };
  return { loadPrefsFromC2, actions };
}
