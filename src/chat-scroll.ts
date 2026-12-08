import type { Item } from "./timeline";

type ReadingRow = { eventId?: number; kind: Item["k"]; index: number; top: number };
type ReadingPosition = ReadingRow[] | "bottom";
let positions = new Map<string, ReadingPosition>();

export const readingPositions = () => positions;
export function clearReadingPositions() { positions = new Map(); }

// 每个条目占一行，只有「加载更早」在条目之前。二分查找，不量完整列。
export function topRow(rows: HTMLCollection, top: number, start: number, end: number): number {
  let lo = start, hi = end;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function captureReading(box: HTMLElement, col: HTMLElement, items: Item[]): ReadingRow[] {
  const rows = col.children, start = rows[0]?.classList.contains("more") ? 1 : 0;
  const top = box.getBoundingClientRect().top;
  const index = Math.min(items.length - 1, topRow(rows, top, start, start + items.length) - start);
  const saved: ReadingRow[] = [];
  for (const i of [index, index + 1, index - 1, index + 2, index - 2]) {
    const item = items[i], row = rows[start + i];
    if (item && row) saved.push({ eventId: item.eventId, kind: item.k, index: i, top: row.getBoundingClientRect().top - top });
  }
  return saved;
}

export function restoreReading(box: HTMLElement, col: HTMLElement, items: Item[], saved: ReadingRow[]): boolean {
  const start = col.firstElementChild?.classList.contains("more") ? 1 : 0;
  const locate = (a: ReadingRow) => a.eventId === undefined
    ? (items[a.index]?.k === a.kind ? a.index : -1)
    : items.findIndex((it) => it.eventId === a.eventId && it.k === a.kind);
  for (const a of saved) {
    const index = locate(a);
    if (index < 0) continue;
    const row = col.children[start + index];
    if (!row) continue;
    // Replayed rows can still have an intrinsic placeholder from content-visibility.
    box.dataset.restoring = "";
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - a.top;
    delete box.dataset.restoring;
    return true;
  }
  return false;
}
