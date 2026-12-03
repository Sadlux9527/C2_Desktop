// 本机 MCP 服务器的列表：内核（官方 C2）只管启动和重试，列表由这边存。
// 官方窗口每次加载都拿它自己存的那份盖掉内核的列表，而这边写不进它那份，所以另存一份 mcp.json，连上后再推给内核。
// Tauri 壳用系统凭据库保管密钥，本地 MCP 配置加密保存。
import { invoke, isTauri } from "@tauri-apps/api/core";
import * as native from "./native";
import { ensureScripts } from "./scripts";

/** 官方用 off: true 表示停用（app.js mcpOn）。enabled 是早先新界面写错的字段，读的时候折算成 off。 */
export interface McpServerCfg { name: string; command?: string; url?: string; env?: Record<string, string>; off?: boolean; enabled?: boolean; [k: string]: any }
export interface McpRuntimeState { name: string; state: "connecting" | "ready" | "failed"; tools: string[]; error?: string | null; since?: number }

export const mcpIsOn = (m: McpServerCfg) => !m.off;
export const normalizeMcp = (m: McpServerCfg): McpServerCfg => {
  if (!("enabled" in m)) return m;
  const { enabled, ...rest } = m;
  return enabled === false ? { ...rest, off: true } : rest;
};

/** 内核里的名字（mcp.rs tool_part）：只留字母、数字、_、-，最多 24 个。状态和重连都认它。 */
export const mcpKey = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
export const sameMcp = (a: string, b: string) => (mcpKey(a) || a) === (mcpKey(b) || b);

/** 这个名字内核用不了的原因；能用是空 */
export function mcpNameProblem(name: string): string {
  const key = mcpKey(name);
  if (!key) return "名称里至少要有一个英文字母或数字。";
  // 工具叫 <服务器>__<工具>，内核从第一个 __ 处拆开
  if (key.includes("__") || key.endsWith("_")) return "名称里不能有连着的两个下划线，也不能以下划线结尾。";
  return "";
}

/** 内核支持的地址：只有本机 */
export const mcpUrlOk = (url: string) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?=[:/?#]|$)/.test(url);

/** 交给内核的列表：开着的，只带它认识的字段 */
export const mcpForKernel = (list: McpServerCfg[]) =>
  list.filter(mcpIsOn).map(({ name, command, url, env }) => ({ name, ...(command ? { command } : {}), ...(url ? { url } : {}), ...(env ? { env } : {}) }));

// ---- mcp.json ----
const FILE = "mcp.json";
/** gone：在这边删掉、但官方窗口那份里可能还有的 */
interface Own { servers: McpServerCfg[]; gone: string[] }
let own: Own | null = null;
let ownP: Promise<void> | null = null;

/** 读一次，之后以内存里的为准。 */
export function loadOwnMcp(): Promise<void> {
  return (ownP ??= (async () => {
    const h = await native.hello();
    if (!h) return;
    const v: Own | null = isTauri()
      ? await invoke("mcp_prefs")
      : await native.stat(`${h.dataDir}/${FILE}`).then((st) => st.exists ? native.readText(st.path).then(JSON.parse) : null);
    if (!v) return;
    own ??= { servers: (v.servers || []).filter((m: any) => typeof m?.name === "string").map(normalizeMcp), gone: v.gone || [] };
  })().catch((e) => { ownP = null; throw e; }));
}

export const hasOwnMcp = () => !!own;

/** 这边存的 + 官方窗口里另外加的 */
export function mergeMcp(official: McpServerCfg[]): McpServerCfg[] {
  if (!own) return official;
  const { servers, gone } = own;
  return [...servers, ...official.filter((m) => !servers.some((x) => sameMcp(x.name, m.name)) && !gone.some((g) => sameMcp(g, m.name)))];
}

/** 内核里的和这边的对不上：该开的没有，或者关掉、删掉的又回来了。官方窗口里新加的不算。 */
export function mcpDrifted(list: McpServerCfg[], have: McpRuntimeState[]): boolean {
  if (!own) return false;
  const inKernel = (name: string) => have.some((x) => x.name === mcpKey(name));
  return list.some((m) => (m.command || m.url) && mcpKey(m.name) && mcpIsOn(m) !== inKernel(m.name)) || own.gone.some(inKernel);
}

export async function saveOwnMcp(next: McpServerCfg[], prev: McpServerCfg[]): Promise<void> {
  if (!(await native.available())) return;
  await loadOwnMcp();
  const gone = [...new Set([...(own?.gone || []), ...prev.map((m) => m.name)])].filter((g) => !next.some((m) => sameMcp(m.name, g)));
  const config = { servers: next, gone };
  if (isTauri()) await invoke("mcp_prefs", { next: config });
  else await native.writeData(FILE, JSON.stringify(config, null, 2));
  own = config;
}

/** 列表里用到的自带脚本先写好（新装的电脑、脚本随版本更新） */
export const prepareMcp = (list: McpServerCfg[]) => ensureScripts((rel) => list.some((m) => mcpIsOn(m) && m.command?.includes(rel)));
