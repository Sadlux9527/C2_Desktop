// 核心给鼠标键盘每一步写的英文说明（官方 crates/core/src/desktop.rs 的 summary）翻成中文。
// 要打的字、要放进剪贴板的字原样保留（核心不转义，里面可以有换行和引号），确认卡片上要让人看清。
// 认不出的原样返回。
const DIR: Record<string, string> = { up: "向上", down: "向下", left: "向左", right: "向右" };
const NUM = String.raw`(-?\d+)`;

export function desktopText(raw: string): string {
  let m = raw.match(new RegExp(String.raw`^(click|double-click|right-click) at ${NUM}, ${NUM}$`));
  if (m) return `${m[1] === "double-click" ? "双击" : m[1] === "right-click" ? "右键点击" : "点击"} ${m[2]}, ${m[3]}`;
  m = raw.match(/^type "([\s\S]*)"$/);
  if (m) return `输入“${m[1]}”`;
  m = raw.match(/^press (.+)$/);
  if (m) return `按键 ${m[1]}`;
  m = raw.match(new RegExp(String.raw`^scroll (up|down|left|right) at ${NUM}, ${NUM}$`));
  if (m) return `在 ${m[2]}, ${m[3]} ${DIR[m[1]]}滚动`;
  m = raw.match(/^bring ([\s\S]+) to the front$/);
  if (m) return `切换到 ${m[1]}`;
  m = raw.match(/^put "([\s\S]*)" on the clipboard$/);
  if (m) return `把“${m[1]}”放进剪贴板`;
  if (raw === "read the clipboard") return "读取剪贴板";
  return raw;
}
