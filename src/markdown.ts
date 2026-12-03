// Markdown → 安全的 HTML。代码块带轻量高亮、复制和换行按钮（由 Chat 里的事件委托处理点击），
// 表格套一层可横向滚动的盒子。
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { esc, highlight } from "./highlight";
import { kindOfLang } from "./artifacts/kind";
import { barePathExtension, imageHtml, linkHtml, parseCodePath, parseImageSrc, parseLinkTarget } from "./localpath";

// 代码换行：全局开关，记在本机
const WRAP_KEY = "c2-refresh-codewrap";
export const codeWrap = {
  get: () => document.documentElement.dataset.codewrap === "1",
  set(on: boolean) {
    if (on) document.documentElement.dataset.codewrap = "1"; else delete document.documentElement.dataset.codewrap;
    try { localStorage.setItem(WRAP_KEY, on ? "1" : "0"); } catch { /* 存不下就只管这次 */ }
  },
};
try { if (localStorage.getItem(WRAP_KEY) === "1") document.documentElement.dataset.codewrap = "1"; } catch { /* 无痕模式 */ }

const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  // 正文里裸写的 /Users/…、~/…、/tmp/…；链接文字里不认（不然 <a> 套 <a>）
  extensions: [{
    ...barePathExtension,
    tokenizer(this: { lexer: { state: { inLink: boolean } } }, src: string, tokens: { raw?: string }[]) {
      return this.lexer.state.inLink ? undefined : barePathExtension.tokenizer(src, tokens);
    },
  }],
  renderer: {
    // 本机路径的链接不走浏览器，渲染成 local-link 由 Chat 里的点击委托处理
    link({ href, tokens }) {
      const ref = parseLinkTarget(href);
      return ref ? linkHtml(ref, this.parser.parseInline(tokens)) : false;
    },
    codespan({ text }) {
      const ref = parseCodePath(text);
      return ref ? linkHtml(ref, `<code>${esc(text)}</code>`) : false;
    },
    image({ href, text }) {
      const p = parseImageSrc(href);
      return p ? imageHtml(p, text) : false;
    },
    code({ text, lang }) {
      const l = (lang || "").split(/\s/)[0];
      // html / svg / markdown / jsx / tsx 的代码块可以存成成品，在右侧「成品」标签里打开（点击由 Chat 里的委托处理）
      const art = kindOfLang(l, text);
      return `<div class="code"${art ? ` data-art="${art}"` : ""}><div class="code-bar"><span>${esc(l) || "text"}</span>` +
        (art ? `<button type="button" class="code-art" title="在右侧「成品」里打开，存在本机">预览成品</button>` : "") +
        `<button type="button" class="code-wrap" title="长行自动换行（所有代码块）">换行</button>` +
        `<button type="button" class="code-copy">复制</button></div><pre><code>${highlight(text, l)}</code></pre></div>`;
    },
  },
});

const cache = new Map<string, string>();
const MAX_CACHE = 400;
/** streaming=true 时跳过写入缓存，避免流式中间前缀冲掉整个对话的已完成消息缓存。 */
export function md(text: string, streaming = false): string {
  const hit = cache.get(text);
  if (hit !== undefined) {
    // 命中时移到末尾维持 LRU 顺序
    cache.delete(text);
    cache.set(text, hit);
    return hit;
  }
  let html = marked.parse(text, { async: false }) as string;
  html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");
  html = DOMPurify.sanitize(html, { ADD_ATTR: ["target"] });
  if (!streaming) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(text, html);
  }
  return html;
}

/**
 * 流式增量拆块：把已完成的前置顶层 Markdown 块和末尾正在生长的最后一块分开，
 * 避免长回答流式输出时每帧重解析、重高亮、重消毒前面已经写完的代码块与段落。
 * 含引用链接定义（tokens.links 非空）或不足 2 块时返回 null，退回整段渲染。
 */
export function mdStreamParts(text: string): { stable: string[]; tail: string } | null {
  if (!text || text.length < 120) return null;
  const tokens = marked.lexer(text);
  if (tokens.links && Object.keys(tokens.links).length > 0) return null;
  const blocks: string[] = [];
  for (const tok of tokens) {
    if (tok.type === "space") continue;
    if (tok.raw) blocks.push(tok.raw);
  }
  if (blocks.length <= 1) return null;
  return { stable: blocks.slice(0, -1), tail: blocks[blocks.length - 1] };
}

// 网页链接都在系统浏览器里开；本机链接（local-link，没有 href）由点击委托处理
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && !node.classList.contains("local-link")) { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
});
