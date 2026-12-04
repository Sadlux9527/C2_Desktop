// 手动添加 / 编辑一个本机 MCP 服务器（设置 › MCP）
import { useEffect, useRef, useState, type FormEvent } from "react";
import { mcpNameProblem, mcpUrlOk, sameMcp, type McpServerCfg } from "../mcp";
import { useC2 } from "../store";

/** 一行一个 KEY=VALUE；从 .env 或终端里粘过来的 export、引号都认，双引号里的 \n 是换行。 */
export function parseEnv(text: string): { env: Record<string, string>; bad?: string } {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) return { env, bad: line.split("=")[0].slice(0, 40) };
    const q = /^(["'])(.*)\1$/.exec(m[2]);
    env[m[1]] = !q ? m[2] : q[1] === "'" ? q[2] : q[2].replace(/\\([\\n"])/g, (_, c) => (c === "n" ? "\n" : c));
  }
  return { env };
}

export const formatEnv = (env: Record<string, string> = {}) =>
  Object.entries(env).map(([k, v]) =>
    `${k}=${/\n|^\s|\s$|^(["']).*\1$/s.test(v) ? `"${v.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n")}"` : v}`).join("\n");

type Field = "name" | "run" | "env";

export function McpForm({ old, onDone }: { old?: McpServerCfg; onDone: (message?: string) => void }) {
  const [name, setName] = useState(old?.name || "");
  const [run, setRun] = useState(old?.url || old?.command || "");
  const [env, setEnv] = useState(() => formatEnv(old?.env));
  const [err, setErr] = useState<{ at?: Field; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
    form.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);

  const check = (): { at: Field; text: string } | null => {
    const n = name.trim(), r = run.trim();
    if (!n) return { at: "name", text: "请填写名称。" };
    const p = mcpNameProblem(n);
    if (p) return { at: "name", text: p };
    const same = useC2.getState().prefs.mcp.find((m) => sameMcp(m.name, n) && m.name !== old?.name);
    if (same) return { at: "name", text: `已经有一个「${same.name}」，换个名称。` };
    if (!r) return { at: "run", text: "请填写启动命令或本机网址。" };
    const e = parseEnv(env);
    if (e.bad !== undefined) return { at: "env", text: `环境变量这一行看不懂：${e.bad}。每行写一个 KEY=VALUE。` };
    return null;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const bad = check();
    setErr(bad);
    if (bad) { form.current?.querySelector<HTMLElement>(`[name="${bad.at}"]`)?.focus(); return; }
    const n = name.trim(), r = run.trim(), vars = parseEnv(env).env;
    // 内核只直连本机 http；远程地址交给 mcp-remote 转一道。双引号在 sh 和 cmd 里都能把 & ? 包住
    const remote = /^https?:\/\//i.test(r) && !mcpUrlOk(r);
    const command = remote ? `npx -y mcp-remote "${r.replace(/"/g, "%22")}"` : r;
    const { command: _c, url: _u, env: _e, ...rest } = old || { name: n };
    setBusy(true);
    const res = await useC2.getState().addMcpServer({
      ...rest, name: n,
      ...(mcpUrlOk(r) ? { url: r } : { command }),
      ...(Object.keys(vars).length ? { env: vars } : {}),
    }, old?.name);
    setBusy(false);
    if (res.ok) onDone(remote ? `${res.message}。远程服务器通过 mcp-remote 接入，需要本机有 Node。` : res.message);
    else setErr({ text: res.message });
  };

  const props = (at: Field, hint?: string) => ({
    id: `mcp-f-${at}`, name: at, readOnly: busy, spellCheck: false, autoCapitalize: "none", autoCorrect: "off", autoComplete: "off",
    "aria-invalid": err?.at === at || undefined,
    "aria-describedby": [err?.at === at && "mcp-f-err", hint].filter(Boolean).join(" ") || undefined,
  });
  const edit = (put: (v: string) => void) => (e: { target: { value: string } }) => { put(e.target.value); if (err) setErr(null); };

  return (
    <form ref={form} className="mcp-card tk-form mcp-form" noValidate onSubmit={submit} aria-labelledby="mcp-f-title"
      onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); onDone(); } }}>
      <b id="mcp-f-title">{old ? `编辑 ${old.name}` : "添加 MCP 服务器"}</b>
      <label htmlFor="mcp-f-name">名称</label>
      <input {...props("name")} className="set-input" required placeholder="playwright" value={name} onChange={edit(setName)} />
      <label htmlFor="mcp-f-run">启动命令或本机网址</label>
      <input {...props("run", "mcp-f-run-d")} className="set-input code" required placeholder="npx -y @playwright/mcp@latest" value={run} onChange={edit(setRun)} />
      <span className="set-d" id="mcp-f-run-d">命令和在终端里敲的一样，参数写在后面。已经在跑的服务填 http://localhost 开头的地址；远程的 https 地址会自动改用 mcp-remote 接入。</span>
      <label htmlFor="mcp-f-env">环境变量（可不填）</label>
      <textarea {...props("env", "mcp-f-env-d")} className="set-textarea" rows={3} placeholder="API_KEY=xxxx" value={env} onChange={edit(setEnv)} />
      <span className="set-d" id="mcp-f-env-d">每行一个。存在这台电脑上，只有你的系统账户能读。</span>
      {err && <div className="p-err" role="alert" id="mcp-f-err">{err.text}</div>}
      <div className="set-actions">
        <button type="submit" className="p-btn primary" disabled={busy}>{busy ? "正在保存…" : old ? "保存" : "添加"}</button>
        <button type="button" className="p-btn" onClick={() => onDone()}>取消</button>
      </div>
    </form>
  );
}
