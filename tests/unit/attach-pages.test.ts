// 6 张图的名额给哪几页：看不清的先占。
import { expect, test } from "vitest";
import { pagesToAttach, type Att, type PdfPage } from "../../src/attach/extract";

const text = (page: number): PdfPage => ({ page, text: "一页正常的文字", chars: 7 });
const scan = (page: number): PdfPage => ({ page, text: "", chars: 0 });
const read = (page: number, ocr: number): PdfPage => ({ page, text: "识别出来的字", chars: 6, ocr });
const none = (page: number): PdfPage => ({ page, text: "", chars: 0, ocr: 0 });
const bad = (page: number): PdfPage => ({ ...none(page), ocrErr: "坏了" });
const nums = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const pdf = (id: string, pages: PdfPage[], more: Partial<Att> = {}): Att =>
  ({ id, name: id, path: "/u/" + id, kind: "pdf", size: 1, notes: [], status: "ok", pageSpec: "", pageCount: pages.length, pages, ...more });
const scanned = (id: string, pages: PdfPage[], more: Partial<Att> = {}) => pdf(id, pages, { status: "scan", ...more });
const plan = (atts: Att[], used = 0) => pagesToAttach(atts, used).pages;

test("有文字的普通页不附图", () => {
  expect(plan([pdf("a", nums(3).map(text))])).toEqual({});
});

test("扫描件放得下就全附，还没识别的也一样", () => {
  expect(plan([scanned("a", [read(1, 1), scan(2), read(3, 0.5)])])).toEqual({ a: [1, 2, 3] });
});

test("扫描件放不下：只给看不清的页，排在第 9 页也轮得到", () => {
  const pages = nums(20).map((n) => read(n, n === 9 ? 0.3 : 1));
  pages[13] = none(14);
  expect(plan([scanned("a", pages)])).toEqual({ a: [9, 14] });
});

test("看不清的超过 6 页：没认出字的最先，其次是把握最低的", () => {
  const low = [0.44, 0.31, 0.43, 0.32, 0.42, 0.33, 0.41].map((c, i) => read(i + 1, c));
  expect(plan([scanned("a", [...low, bad(8), none(9)])])).toEqual({ a: [2, 4, 6, 7, 8, 9] });
});

test("几份附件抢名额：先给看不清的，不管它在哪一份", () => {
  expect(plan([pdf("a", nums(8).map(text), { withImages: true }), scanned("b", [...nums(7).map((n) => read(n, 1)), none(8)])]))
    .toEqual({ a: [1, 2, 3, 4, 5], b: [8] });
});

test("输入框里已经有 4 张图：只剩两个名额", () => {
  expect(plan([scanned("a", [read(1, 0.4), read(2, 0.3), none(3)])], 4)).toEqual({ a: [2, 3] });
  expect(plan([scanned("a", [none(1)])], 6)).toEqual({});
});

test("识别全部失败：按页码附前 6 页", () => {
  expect(plan([scanned("a", nums(9).map(bad))])).toEqual({ a: [1, 2, 3, 4, 5, 6] });
});

test("空白页不占名额", () => {
  const blank = (n: number): PdfPage => ({ ...none(n), blank: true });
  expect(plan([scanned("a", nums(16).map((n) => (n % 2 ? read(n, n === 11 ? 0.3 : 1) : blank(n))))])).toEqual({ a: [11] });
});

test("关掉自动附图就不附；勾了附图的按页码补满，看不清的照样先占", () => {
  const pages = nums(9).map((n) => read(n, n === 9 ? 0.3 : 1));
  expect(plan([scanned("a", pages, { autoImages: false })])).toEqual({});
  expect(plan([scanned("a", pages, { withImages: true })])).toEqual({ a: [1, 2, 3, 4, 5, 9] });
});

test("只看选中的页", () => {
  expect(plan([scanned("a", [none(1), ...nums(8).map((n) => read(n + 1, 1))], { pageSpec: "2-3" })])).toEqual({ a: [2, 3] });
});

test("PPT 里的图片接着用剩下的名额", () => {
  const ppt: Att = { id: "p", name: "p", kind: "pptx", size: 1, notes: [], status: "ok", pageSpec: "", pageCount: 1, withImages: true,
    slides: [{ n: 1, title: "", md: "", chars: 0, notes: "", noteChars: 0, images: nums(9).map((i) => ({ path: `i${i}.png`, ext: "png" })) } as unknown as NonNullable<Att["slides"]>[number]] };
  expect(pagesToAttach([scanned("a", [none(1), none(2)]), ppt], 1)).toEqual({ pages: { a: [1, 2] }, slides: { p: 3 } });
});
