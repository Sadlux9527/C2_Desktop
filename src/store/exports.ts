import { control, transport } from "../bridge";
import type { RawEvent } from "../export";
import { localEvents } from "../cloud/convs";
import { displayTitle } from "../title";
import type { ExportFormat, Session, C2State, SetC2, GetC2 } from "./types";

type Actions = Pick<C2State, "exportChat" | "fetchSessionDigest">;

export function createExports(set: SetC2, get: GetC2, isLocal: (id: string) => boolean, account: () => string, onChat: (event: unknown) => void) {
  const { invoke } = transport;
  let exportJob: { session: string; fmt: ExportFormat; events: RawEvent[] } | null = null;
  let fullExportJob: { session: string; fmt: "full" | "raw"; parts: string[] } | null = null;
  let peekJob: { session: string; events: RawEvent[]; resolve: (s: string) => void; reject: (e: Error) => void; timer: number } | null = null;
  const actions: Actions = {
    async exportChat(fmt) {
      const cur = get().current;
      if (!cur || get().exporting) return;
      if (isLocal(cur) && (fmt === "full" || fmt === "raw")) { get().localNote("保存在这台电脑上的对话没有完整记录，可以导出 Markdown 或 HTML；要完整记录先送回云端。", "warn"); return; }
      set({ exporting: true });
      try {
        if (isLocal(cur)) {
          const events = await localEvents(account(), cur);
          exportJob = { session: cur, fmt, events: [] };
          onChat({ t: "history", session: cur, events, more: false });
        } else if (fmt === "full" || fmt === "raw") {
          fullExportJob = { session: cur, fmt, parts: [] };
          await control({ t: "chat_transcript", session: cur });
        } else {
          exportJob = { session: cur, fmt, events: [] };
          await control({ t: "chat_export", session: cur });
        }
      } catch (e: any) {
        exportJob = null; fullExportJob = null;
        set({ exporting: false });
        get().localNote(`导出失败：${e?.message || e}`, "err");
      }
    },
    async fetchSessionDigest(sessionId) {
      if (isLocal(sessionId)) {
        const events = await localEvents(account(), sessionId);
        const conv: Partial<Session> = get().sessions.find((c) => c.id === sessionId) || {};
        const { exportToMarkdown } = await import("../export");
        return exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, events).slice(-8000);
      }
      return new Promise<string>((resolve, reject) => {
        if (peekJob) { clearTimeout(peekJob.timer); peekJob.reject(new Error("已有正在读取的会话")); peekJob = null; }
        const timer = window.setTimeout(() => {
          if (peekJob?.session === sessionId) { peekJob = null; reject(new Error("读取会话记录超时")); }
        }, 12000);
        peekJob = { session: sessionId, events: [], resolve, reject, timer };
        control({ t: "chat_export", session: sessionId }).catch((e) => {
          if (peekJob?.session === sessionId) { clearTimeout(peekJob.timer); peekJob = null; reject(e instanceof Error ? e : new Error(String(e))); }
        });
      });
    },
  };

  function consumeTranscript(v: any) {
    if (v.t === "transcript" && fullExportJob && v.session === fullExportJob.session) {
      fullExportJob.parts.push(String(v.text || ""));
      if (!v.done) return true;
      const job = fullExportJob; fullExportJob = null;
      set({ exporting: false });
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      const title = displayTitle(conv.title, "未命名对话");
      const raw = job.parts.join("");
      void import("../export").then(({ fullTranscriptToMarkdown, safeFileName }) => {
        const name = safeFileName(title) + (job.fmt === "raw" ? ".jsonl" : "（完整记录）.md");
        const content = job.fmt === "raw" ? raw : fullTranscriptToMarkdown(title, conv, raw);
        return invoke<string>("save_text", { name, text: content });
      })
        .then((p) => { if (p) get().localNote(`已导出到 ${p}`); })
        .catch((e: any) => get().localNote(`导出失败：${e?.message || e}`, "err"));
      return true;
    }
    return false;
  }

  function consumeHistory(v: any) {
    if (peekJob && v.session === peekJob.session) {
      peekJob.events = (v.events || []).concat(peekJob.events);
      if (v.more && v.events?.length && peekJob.events.length < 160) return true;
      const job = peekJob; peekJob = null;
      clearTimeout(job.timer);
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      void import("../export").then(({ exportToMarkdown }) => {
        const md = exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, job.events);
        job.resolve(md.length > 8000 ? md.slice(-8000) : md);
      }).catch(job.reject);
      return true;
    }
    if (exportJob && v.session === exportJob.session) {
      exportJob.events = (v.events || []).concat(exportJob.events);
      if (v.more && v.events?.length) return true;
      const job = exportJob; exportJob = null;
      set({ exporting: false });
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      const title = displayTitle(conv.title, "未命名对话");
      void import("../export").then(({ exportToHtml, exportToMarkdown, safeFileName }) => {
        if (job.fmt === "copy") {
          return navigator.clipboard.writeText(exportToMarkdown(title, conv, job.events))
            .then(() => get().localNote("已复制 Markdown 到剪贴板"));
        }
        const isHtml = job.fmt === "html";
        const name = safeFileName(title) + (isHtml ? ".html" : ".md");
        const text = isHtml ? exportToHtml(title, conv, job.events) : exportToMarkdown(title, conv, job.events);
        return invoke<string>("save_text", { name, text })
          .then((p) => { if (p) get().localNote(`已导出到 ${p}`); });
      }).catch((e: any) => get().localNote(`${job.fmt === "copy" ? "复制" : "导出"}失败：${e?.message || e}`, "err"));
      return true;
    }
    return false;
  }

  function consumeError(session: string, text: string) {
    if (exportJob && session === exportJob.session) exportJob = null;
    else if (fullExportJob && session === fullExportJob.session) fullExportJob = null;
    else return false;
    set({ exporting: false });
    get().localNote(`导出失败：${text}`, "err");
    return true;
  }

  return { actions, consumeTranscript, consumeHistory, consumeError };
}
