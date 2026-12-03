// 多 C2 内核（desktop / cloud）之间切换账号。
// C2 桌面版（com.c2ly.desk）和 C2 Cloud（com.c2ly.cloud）是两个独立内核，
// 账号表各存各的 localStorage，需要互通时通过 C2Refresh/kernels/ 协调：
//   kernels/<bundle id>.json          每个内核把自己的账号表、当前账号写在这里，另一边读来合并进账号菜单
//   kernels/<bundle id>.request.json  请对方切到某个账号（对方被叫到前台、或启动时看一眼，做完删掉）
// 切到另一个内核的账号 = 把对方程序叫到前台（没开就打开），再把自己藏起来。两边都不退出，避免断开已有设备连接。
import * as native from "./native";
import { isCoreMode, isShell } from "./bridge";
import { useC2, type Account } from "./store";

export type KernelKey = "desk" | "cloud";
export interface KernelInfo { key: KernelKey; id: string; name: string }

export const KERNELS: Record<KernelKey, KernelInfo> = {
  desk: { key: "desk", id: "com.c2ly.desk", name: "C2" },
  cloud: { key: "cloud", id: "com.c2ly.cloud", name: "C2 Cloud" },
};

/** 另一个内核里的账号，带上它属于哪个内核。 */
export interface KernelAccount extends Account { kernel: KernelKey; active?: boolean }

interface KernelFile { bundleId: string; appVersion: string; pid: number; accounts: Account[]; active: string; at: number }
interface RequestFile { account: string; from: string; at: number }

const REQUEST_TTL = 2 * 60_000;
const isTest = (id: string) => id.endsWith(".uitest");

let selfP: Promise<{ self: KernelInfo; bundleId: string; dataDir: string; appVersion: string } | null> | null = null;

/** 当前界面跑在哪个内核里。未报 bundleId 时默认按 desk 算。 */
export function selfKernel() {
  if (!selfP) selfP = native.hello().then((h) => {
    if (!h) return null;
    const bundleId = h.bundleId || KERNELS.desk.id;
    const base = bundleId.replace(/\.uitest$/, "");
    const self = base === KERNELS.cloud.id ? KERNELS.cloud : KERNELS.desk;
    return { self, bundleId, dataDir: h.dataDir, appVersion: h.appVersion || "" };
  });
  return selfP;
}

export function otherOf(k: KernelKey): KernelInfo { return k === "desk" ? KERNELS.cloud : KERNELS.desk; }

async function readJson<T>(abs: string): Promise<T | null> {
  try {
    const st = await native.stat(abs);
    if (!st.exists) return null;
    return JSON.parse(await native.readText(abs, 256 * 1024)) as T;
  } catch { return null; }
}

let lastPublished = "";
/** 把本内核的账号表写给另一边看。内容没变就不写。 */
async function publish() {
  const me = await selfKernel();
  if (!me || isTest(me.bundleId)) return;
  const { accounts, active } = useC2.getState().prefs;
  if (!accounts.length) return;
  const sig = JSON.stringify([accounts, active]);
  if (sig === lastPublished) return;
  const h = await native.hello();
  const body: KernelFile = { bundleId: me.self.id, appVersion: me.appVersion, pid: h?.pid || 0, accounts, active, at: Date.now() };
  try {
    await native.writeData(`kernels/${me.self.id}.json`, JSON.stringify(body, null, 2));
    lastPublished = sig;
  } catch { /* 下次账号变化再写 */ }
}

/** 读另一个内核的账号（它至少开过一次、打过 1.3.0 以上的补丁才有）。 */
export async function otherAccounts(): Promise<KernelAccount[]> {
  const me = await selfKernel();
  if (!me) return [];
  const other = otherOf(me.self.key);
  const f = await readJson<KernelFile>(`${me.dataDir}/kernels/${other.id}.json`);
  if (!f || !Array.isArray(f.accounts)) return [];
  return f.accounts
    .filter((a) => a && typeof a.id === "string")
    .map((a) => ({ id: String(a.id), name: String(a.name || other.name), kernel: other.key, active: a.id === f.active }));
}

/** 对方是不是在运行（按 bundle id 查进程，不看 pid 文件：pid 可能是上次的）。 */
async function running(id: string): Promise<boolean> {
  try {
    const r = await native.runProc("/usr/bin/osascript", ["-l", "JavaScript", "-e",
      `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationsWithBundleIdentifier(${JSON.stringify(id)}).count > 0`], { timeoutMs: 8000 });
    return r.stdout.trim() === "true";
  } catch { return false; }
}

/**
 * 切到另一个内核里的账号 accountId：
 * 1. 对方当前账号不是它时，留一张"请切到 accountId"的条子；
 * 2. open -b 把对方叫到前台（没开就打开、窗口关了会重开）；
 * 3. 把自己藏起来（不退出）。
 */
export async function switchToOtherKernel(target: KernelAccount, say: (s: string) => void): Promise<void> {
  const me = await selfKernel();
  if (!me) throw new Error("原生通道不可用，没法切到另一个程序");
  if (!(await native.has("proc.run"))) throw new Error("这个 C2 补丁还不能跑命令，跨程序切换要 1.1.3 以上");
  const other = KERNELS[target.kernel];
  if (other.key === me.self.key) throw new Error("这个账号就在当前程序里");
  if (!target.active) {
    const req: RequestFile = { account: target.id, from: me.self.id, at: Date.now() };
    await native.writeData(`kernels/${other.id}.request.json`, JSON.stringify(req));
  }
  const wasRunning = await running(other.id);
  say(wasRunning ? `正在切到 ${other.name}` : `正在打开 ${other.name}`);
  const r = await native.runProc("/usr/bin/open", ["-b", other.id], { timeoutMs: 20_000 });
  if (r.code !== 0) throw new Error(`打不开 ${other.name}：${(r.stderr || r.stdout).trim() || `退出码 ${r.code}`}`);
  // 等对方出来再藏自己，免得中间露出桌面
  await new Promise((ok) => setTimeout(ok, wasRunning ? 250 : 1200));
  await native.runProc("/usr/bin/osascript", ["-l", "JavaScript", "-e",
    `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(${JSON.stringify(me.bundleId)}); if (a.count) a.objectAtIndex(0).hide;`], { timeoutMs: 8000 }).catch(() => undefined);
}

let handling = false;
/** 看有没有另一边留的切换条子；有就切到那个账号，然后删掉条子。 */
async function takeRequest() {
  if (handling) return;
  const me = await selfKernel();
  if (!me || isTest(me.bundleId)) return;
  const rel = `kernels/${me.self.id}.request.json`;
  const req = await readJson<RequestFile>(`${me.dataDir}/${rel}`);
  if (!req) return;
  handling = true;
  try {
    await native.call("fs.remove", { path: rel }).catch(() => undefined);
    if (typeof req.account !== "string" || Date.now() - (req.at || 0) > REQUEST_TTL) return;
    const s = useC2.getState();
    // 账号表还没从原版读进来时等一会儿（冷启动）
    for (let i = 0; i < 40 && !useC2.getState().prefs.accounts.length; i++) await new Promise((ok) => setTimeout(ok, 250));
    const { accounts, active } = useC2.getState().prefs;
    if (req.account === active || !accounts.some((a) => a.id === req.account)) return;
    await s.switchAccount(req.account);
  } finally { handling = false; }
}

/** main.tsx 启动时调一次：发布自己的账号表、处理条子、拉另一边的账号。 */
export async function initKernels() {
  // C2 Desktop 壳：内核固定为官方 C2 Cloud，单账号为主，不覆写 kernels/ 目录下的共享账号表
  if (isShell) {
    useC2.setState({ kernel: "cloud" });
    if (!isCoreMode) void import("./cloud/local").then((m) => m.initLocal(120)); // 官方可能要冷启动，多等一会儿 prefs
    return;
  }
  const me = await selfKernel();
  if (!me) return;
  useC2.setState({ kernel: me.self.key });
  if (me.self.key === "cloud") void import("./cloud/local").then((m) => m.initLocal());
  const refreshOther = async () => useC2.setState({ otherAccounts: await otherAccounts() });
  useC2.subscribe((s, p) => { if (s.prefs.accounts !== p.prefs.accounts || s.prefs.active !== p.prefs.active) void publish(); });
  void publish();
  void refreshOther();
  void takeRequest();
  const onBack = () => { if (document.visibilityState === "visible") { void takeRequest(); void refreshOther(); } };
  window.addEventListener("focus", onBack);
  document.addEventListener("visibilitychange", onBack);
  // 程序被 open -b 叫到前台时，焦点不一定落进 iframe：父页面的 focus 也听一下（同源）
  try { window.parent?.addEventListener("focus", onBack); } catch { /* 不在 C2 里 */ }
  // 兜底：前台时每 4 秒看一眼条子（只是一次 fs.stat）
  setInterval(() => { if (document.visibilityState === "visible") void takeRequest(); }, 4000);
}
