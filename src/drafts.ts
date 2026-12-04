// 跨组件挂载的会话草稿存储（首页 Composer、对话 Composer、分屏 SplitPane 共享同一份按 scope 分桶的响应式存储）。
// 异步附件提取与异步发送清理直接写入 store，不会因组件卸载或发送期间继续输入而丢失或覆盖新草稿。
import { create } from "zustand";
import type { Att } from "./attach/extract";
import type { SentAttachment } from "./attach/format";

export interface DraftImg {
  media_type: string;
  data: string;
  url: string;
  /** 太大，缩小过才附上的 */
  small?: boolean;
}

/** 发出去的图变回输入框里的缩略图 */
export const asDraftImg = (i: { media_type: string; data: string }): DraftImg => ({ ...i, url: `data:${i.media_type};base64,${i.data}` });

export interface DraftBucket {
  text: string;
  imgs: DraftImg[];
  atts: Att[];
  carried: SentAttachment[];
}

export const EMPTY_DRAFT: DraftBucket = Object.freeze({
  text: "",
  imgs: [],
  atts: [],
  carried: [],
}) as DraftBucket;

interface DraftStore {
  buckets: Record<string, DraftBucket>;
  patch(scope: string, fn: (b: DraftBucket) => DraftBucket): void;
  setText(scope: string, u: string | ((prev: string) => string)): void;
  setImgs(scope: string, u: DraftImg[] | ((prev: DraftImg[]) => DraftImg[])): void;
  setAtts(scope: string, u: Att[] | ((prev: Att[]) => Att[])): void;
  setCarried(scope: string, u: SentAttachment[] | ((prev: SentAttachment[]) => SentAttachment[])): void;
  /** 发送完成后只清掉当时发出去的那份文字与附件；等待期间用户新打的字或新拖的附件原样保留。 */
  clearSent(
    scope: string,
    sent: { text: string; imgs?: DraftImg[]; attIds?: string[]; carried?: SentAttachment[] },
  ): void;
}

const getBucket = (buckets: Record<string, DraftBucket>, scope: string): DraftBucket =>
  buckets[scope] ?? { text: "", imgs: [], atts: [], carried: [] };

export const useDrafts = create<DraftStore>((set) => ({
  buckets: {},
  patch(scope, fn) {
    set((s) => ({
      buckets: { ...s.buckets, [scope]: fn(getBucket(s.buckets, scope)) },
    }));
  },
  setText(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const text = typeof u === "function" ? u(cur.text) : u;
      if (text === cur.text) return s;
      return { buckets: { ...s.buckets, [scope]: { ...cur, text } } };
    });
  },
  setImgs(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const imgs = typeof u === "function" ? u(cur.imgs) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, imgs } } };
    });
  },
  setAtts(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const atts = typeof u === "function" ? u(cur.atts) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, atts } } };
    });
  },
  setCarried(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const carried = typeof u === "function" ? u(cur.carried) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, carried } } };
    });
  },
  clearSent(scope, sent) {
    set((s) => {
      const cur = s.buckets[scope];
      if (!cur) return s;
      const sentImgs = sent.imgs?.length ? new Set(sent.imgs) : null;
      const sentAttIds = sent.attIds?.length ? new Set(sent.attIds) : null;
      const sentCarried = sent.carried?.length ? new Set(sent.carried) : null;
      const next: DraftBucket = {
        // 只有当前原始正文仍然完全等于发送时的草稿快照才清空；等待期间新增的任何字符（含换行/空格）都保留
        text: cur.text === sent.text ? "" : cur.text,
        imgs: sentImgs ? cur.imgs.filter((x) => !sentImgs.has(x)) : cur.imgs,
        atts: sentAttIds ? cur.atts.filter((x) => !sentAttIds.has(x.id)) : cur.atts,
        carried: sentCarried ? cur.carried.filter((x) => !sentCarried.has(x)) : cur.carried,
      };
      return { buckets: { ...s.buckets, [scope]: next } };
    });
  },
}));

export const draftBucketOf = (scope: string) => (s: DraftStore) => s.buckets[scope] ?? EMPTY_DRAFT;
