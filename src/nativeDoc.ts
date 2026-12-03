// 壳里的 doc.pdf / doc.render / doc.ocr。老补丁用 PDFKit + Vision 在原生层做（tools/c2ui/c2native-doc.m），
// 壳要跨 macOS / Windows，所以 PDF 解析和渲染放到前端用 pdfjs，OCR 交给 Rust 的 ocr.image（系统自带识别）。
// 返回结构和老补丁一致，native.ts 的 pdfInfo / renderPage / ocr 不用改。
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { bytesToB64, call, readFile, type FsStat, type OcrResult, type PdfInfo } from "./native";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const TEXT_MAX = 4 * 1024 * 1024;
const RENDER_MAX = 2000;
const OCR_MAX = 3000;
const PDF_MAX_BYTES = 512 * 1024 * 1024;

// cMap、标准字体、wasm 由 vite.config.ts 原样拷到 dist/pdfjs/
// 按本模块的地址算（打包后在 assets/ 下，dev 时在 /src/ 下，上一级都是根），不受页面所在目录影响
// import.meta.url 先放进变量：直接写在 new URL 第二个参数里会被 Vite 当成资源导入改写
const here = import.meta.url;
const asset = (dir: string) => new URL(`../pdfjs/${dir}/`, here).href;

// 同一个文件（路径 + 修改时间 + 大小不变）复用已打开的文档：附件解析会连着 doc.pdf → 多页 doc.render / doc.ocr
let cache: { key: string; doc: Promise<PDFDocumentProxy> } | null = null;

async function openPdf(path: string): Promise<PDFDocumentProxy> {
  const st = await call<FsStat>("fs.stat", { path });
  if (!st.exists || st.type !== "file") throw new Error("文件不存在或不是普通文件");
  const key = `${st.realpath || st.path}|${st.mtimeMs}|${st.size}`;
  if (cache?.key === key) return cache.doc;
  const old = cache;
  const doc = loadPdf(path);
  cache = { key, doc };
  doc.catch(() => { if (cache?.key === key) cache = null; });
  old?.doc.then((d) => d.loadingTask.destroy()).catch(() => undefined);
  return doc;
}

async function loadPdf(path: string): Promise<PDFDocumentProxy> {
  const data = await readFile(path, PDF_MAX_BYTES);
  try {
    return await pdfjs.getDocument({
      data,
      cMapUrl: asset("cmaps"),
      cMapPacked: true,
      standardFontDataUrl: asset("standard_fonts"),
      wasmUrl: asset("wasm"),
      iccUrl: asset("iccs"),
    }).promise;
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === "PasswordException") throw new Error("PDF 有密码");
    if (name === "InvalidPDFException") throw new Error("不是 PDF 或打不开");
    throw e;
  }
}

// 不少 PDF（尤其 macOS 生成的）把“一 文 行 页”映射成康熙部首 / 部首补充字符，只还原这一段，全角标点不动
// 部首补充区里简化字形的那些 NFKC 不管，单独列
const SUPP: Record<string, string> = {
  "⻄": "西", "⻅": "见", "⻆": "角", "⻉": "贝", "⻋": "车", "⻓": "长", "⻔": "门", "⻘": "青", "⻚": "页", "⻛": "风",
  "⻜": "飞", "⻝": "食", "⻢": "马", "⻥": "鱼", "⻦": "鸟", "⻨": "麦", "⻩": "黄", "⻬": "齐", "⻮": "齿", "⻰": "龙", "⻳": "龟",
};
const fixRadicals = (s: string) => s.replace(/[⺀-⻿⼀-⿟]/gu, (c) => SUPP[c] ?? c.normalize("NFKC"));
const nonSpace = (s: string) => s.replace(/\s+/gu, "").length;
const int = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : d);

async function docPdf(a: Record<string, unknown>): Promise<PdfInfo> {
  const doc = await openPdf(String(a.path ?? ""));
  const count = doc.numPages;
  const from = Math.max(1, int(a.from, 1));
  const to = Math.min(count, int(a.to, count));
  const withText = a.text === undefined ? true : !!a.text;
  const pages: PdfInfo["pages"] = [];
  let total = 0;
  let truncated = false;
  for (let i = from; i <= to; i++) {
    const pg = await doc.getPage(i);
    const tc = await pg.getTextContent();
    let s = "";
    for (const it of tc.items) if ("str" in it) s += it.str + (it.hasEOL ? "\n" : "");
    s = fixRadicals(s);
    const [x0, y0, x1, y1] = pg.view;
    const d: PdfInfo["pages"][number] = { page: i, chars: nonSpace(s), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), rotation: pg.rotate };
    if (withText) {
      if (total + s.length > TEXT_MAX) { s = s.slice(0, Math.max(0, TEXT_MAX - total)); truncated = true; }
      total += s.length;
      d.text = s;
    }
    pages.push(d);
    pg.cleanup();
    if (truncated) break;
  }
  const meta = await doc.getMetadata().catch(() => null);
  const title = (meta?.info as { Title?: unknown } | undefined)?.Title;
  const perms = await doc.getPermissions().catch(() => null);
  return { pageCount: count, pages, truncated, title: typeof title === "string" ? title : "", encrypted: perms !== null };
}

async function canvasPng(c: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
  if (!blob) throw new Error("PNG 编码失败");
  return bytesToB64(new Uint8Array(await blob.arrayBuffer()));
}

/** 画一页到白底画布，最长边不超过 maxSide。 */
async function renderPdfPage(path: string, pageNo: number, scale: number, maxSide: number) {
  const doc = await openPdf(path);
  if (pageNo < 1 || pageNo > doc.numPages) throw new Error(`页码超出范围（共 ${doc.numPages} 页）`);
  const pg = await doc.getPage(pageNo);
  const base = pg.getViewport({ scale: 1 });
  let s = scale > 0 ? scale : 1;
  const side = Math.max(base.width, base.height);
  if (side * s > maxSide) s = maxSide / side;
  const vp = pg.getViewport({ scale: s });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  await pg.render({ canvas, viewport: vp, background: "#ffffff" }).promise;
  const png = await canvasPng(canvas);
  pg.cleanup();
  const out = { page: pageNo, pageCount: doc.numPages, width: canvas.width, height: canvas.height, png };
  canvas.width = canvas.height = 0; // 早点放掉位图内存
  return out;
}

async function docRender(a: Record<string, unknown>) {
  const scale = typeof a.scale === "number" ? a.scale : 1.5;
  const maxSide = typeof a.maxSide === "number" ? Math.min(Math.max(Math.trunc(a.maxSide), 16), RENDER_MAX) : RENDER_MAX;
  return renderPdfPage(String(a.path ?? ""), int(a.page, 1), scale, maxSide);
}

const isPdfBytes = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF

/** 图片按 EXIF 方向摆正、缩到 OCR_MAX 以内，转 PNG。解不了（如 Windows 上的 HEIC）返回 null。 */
async function imagePng(bytes: Uint8Array): Promise<string | null> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" }); } catch { return null; }
  const k = Math.min(1, OCR_MAX / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * k));
  canvas.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const png = await canvasPng(canvas);
  canvas.width = canvas.height = 0;
  return png;
}

async function docOcr(a: Record<string, unknown>, timeoutMs: number): Promise<OcrResult> {
  const path = String(a.path ?? "");
  const extra = { languages: a.languages, fast: a.fast };
  const head = await call<{ b64: string }>("fs.read", { path, offset: 0, length: 8 });
  if (isPdfBytes(Uint8Array.from(atob(head.b64), (c) => c.charCodeAt(0)))) {
    const page = int(a.page, 1);
    const r = await renderPdfPage(path, page, 2, OCR_MAX);
    return call<OcrResult>("ocr.image", { b64: r.png, page, ...extra }, timeoutMs);
  }
  const png = await imagePng(await readFile(path));
  return call<OcrResult>("ocr.image", png ? { b64: png, page: 0, ...extra } : { path, page: 0, ...extra }, timeoutMs);
}

export const DOC_OPS = ["doc.pdf", "doc.render", "doc.ocr"] as const;

export function run(op: string, a: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  switch (op) {
    case "doc.pdf": return docPdf(a);
    case "doc.render": return docRender(a);
    case "doc.ocr": return docOcr(a, timeoutMs);
    default: return Promise.reject(new Error(`unknown op ${op}`));
  }
}
