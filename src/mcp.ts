// 内置核心的 MCP 配置加密保存在本机。桥接模式直接使用官方窗口的列表。
import { invoke } from "@tauri-apps/api/core";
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
let servers: McpServerCfg[] = [];
let loaded: Promise<void> | null = null;

export const coreMcp = () => servers;
export function loadOwnMcp(): Promise<void> {
  return loaded ??= invoke<{ servers: McpServerCfg[] } | null>("mcp_prefs").then((v) => {
    servers = (v?.servers || []).filter((m) => typeof m?.name === "string").map(normalizeMcp);
  }).catch((e) => { loaded = null; throw e; });
}

export async function saveOwnMcp(next: McpServerCfg[]): Promise<void> {
  await loadOwnMcp();
  await invoke("mcp_prefs", { next: { servers: next } });
  servers = next;
}

/** 列表里用到的自带脚本先写好（新装的电脑、脚本随版本更新） */
export const prepareMcp = (list: McpServerCfg[]) => ensureScripts((rel) => list.some((m) => mcpIsOn(m) && m.command?.includes(rel)));
