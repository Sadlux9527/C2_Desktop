// 代码块的轻量高亮，不带依赖（markdown.ts 用）。
export const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

// 轻量高亮：注释、字符串、数字、关键字（规则同原版 app.js）；diff 按行上色。
const KEYWORDS = new Set(("as async await break case catch class const continue def default del do elif else enum export extends false " +
  "final finally fn for foreach from func function go if impl import in interface is let match mod mut new nil none not null or " +
  "package pass private protected pub public raise return self static struct super switch this throw throws trait true try type " +
  "typeof use using var void where while with yield and echo fi then esac done select insert update delete create table into values " +
  "join on group by order limit namespace override virtual readonly int float double bool string char long short unsigned").split(" "));
const PLAIN = /^(|text|txt|plain|plaintext|md|markdown|log|output|console)$/;
const HASH_LANG = /^(py|python|sh|bash|zsh|shell|yaml|yml|toml|rb|ruby|r|perl|ps1|powershell|dockerfile|makefile|conf|ini)$/;
const SQL_LANG = /^(sql|lua)$/;
const UPPER_KW = /^(True|False|None|SELECT|FROM|WHERE)$/;

function makeTokenRe(hash: boolean, sql: boolean) {
  return new RegExp([
    "(\\/\\*[\\s\\S]*?\\*\\/" + (hash ? "|#[^\\n]*" : "|\\/\\/[^\\n]*") + (sql ? "|--[^\\n]*" : "") + ")",
    "(\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)",
    "(\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|\\b0x[\\da-f]+\\b)",
    "([A-Za-z_][\\w]*)",
  ].join("|"), "gi");
}
// 预编译 4 种词法正则，避免每次渲染代码块都 new RegExp
const RE_TABLE = [
  makeTokenRe(false, false),
  makeTokenRe(false, true),
  makeTokenRe(true, false),
  makeTokenRe(true, true),
];

export function highlight(code: string, lang: string): string {
  lang = lang.toLowerCase();
  if (code.length > 20000 || PLAIN.test(lang)) return esc(code);
  if (lang === "diff" || lang === "patch") {
    return code.split("\n").map((l) => {
      const c = /^(\+\+\+|---|@@)/.test(l) ? "tk-c" : l.startsWith("+") ? "tk-add" : l.startsWith("-") ? "tk-del" : "";
      return c ? `<span class="${c}">${esc(l)}</span>` : esc(l);
    }).join("\n");
  }
  const hash = HASH_LANG.test(lang);
  const sql = SQL_LANG.test(lang);
  const re = RE_TABLE[(hash ? 2 : 0) | (sql ? 1 : 0)];
  re.lastIndex = 0;
  let out = "", last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const [w, c, s, n, id] = m;
    if (c) out += `<span class="tk-c">${esc(w)}</span>`;
    else if (s) out += `<span class="tk-s">${esc(w)}</span>`;
    else if (n) out += `<span class="tk-n">${esc(w)}</span>`;
    else if (id && KEYWORDS.has(id.toLowerCase()) && (sql || id === id.toLowerCase() || UPPER_KW.test(id))) out += `<span class="tk-k">${w}</span>`;
    else out += esc(w);
    last = m.index + w.length;
  }
  return out + esc(code.slice(last));
}
