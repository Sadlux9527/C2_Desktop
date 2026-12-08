import { transport } from "../bridge";
import * as native from "../native";
import { IS_WIN, slash, trimSlash } from "../paths";
import type { C2State, SetC2, GetC2 } from "./types";
import { persistToC2 } from "./settings";

export function createWorkspaceActions(set: SetC2, get: GetC2): Pick<C2State, "createWorktree" | "addAllowedFolder" | "removeAllowedFolder" | "pickWorkspace"> {
  const { invoke } = transport;
  let pickingFolder = false;
  const samePath = (a: string, b: string) => {
    const x = slash(trimSlash(a)), y = slash(trimSlash(b));
    return IS_WIN ? x.toLowerCase() === y.toLowerCase() : x === y;
  };
  /** 把文件夹列表同步给内核，落盘并更新 store */
  const saveFolders = async (folders: string[]) => {
    await invoke("set_folders", { folders });
    await persistToC2(get, { folders });
    set((st) => ({ prefs: { ...st.prefs, folders } }));
  };
  /** 把文件夹加到工作区列表最前面，告诉内核，并记下来 */
  const allowFolder = (path: string) => saveFolders([...new Set([path, ...get().prefs.folders])]);
  return {
    async createWorktree(root) {
      if (!root) { get().localNote("请先选择一个项目文件夹再建 worktree", "warn"); return; }
      try {
        const path = await invoke<string>("new_worktree", { root }, 20000);
        if (!path) return;
        await allowFolder(path);
        get().setPick({ folder: path });
        get().newChat();
        const { applyWorktreeInclude, formatWorktreeIncludeNote } = await import("../worktree");
        const inc = await applyWorktreeInclude(root, path).catch(() => null);
        const incNote = inc ? formatWorktreeIncludeNote(inc) : "";
        const tone = inc && (inc.error || inc.failed.length) ? "warn" : undefined;
        get().localNote(`已新建 Git Worktree：${path}${incNote ? `（${incNote}）` : ""}`, tone);
      } catch (e: any) {
        get().localNote(`新建 worktree 失败：${e?.message || e}`, "err");
      }
    },
    async addAllowedFolder(folderPath) {
      const clean = folderPath.trim();
      if (!clean) return;
      try {
        await allowFolder(clean);
        // 新对话：直接选中，按钮上的名字会变，不用再提示。对话中：当前工作区不变，告诉 Claude 多了一个能用的文件夹
        if (!get().current) get().setPick({ folder: clean });
        else get().insertDraft(`另外你也可以访问这个文件夹：${clean} `);
      } catch (e: any) {
        get().localNote(`添加工作区失败：${e?.message || e}`, "err");
      }
    },
    async removeAllowedFolder(folderPath) {
      const prev = get().prefs.folders;
      const folders = prev.filter((f) => !samePath(f, folderPath));
      if (folders.length === prev.length) return;
      try {
        await saveFolders(folders);
        if (samePath(get().folder, folderPath)) get().setPick({ folder: folders[0] || "" });
      } catch (e: any) {
        get().localNote(`移除工作区失败：${e?.message || e}`, "err");
      }
    },
    async pickWorkspace() {
      if (pickingFolder) return;
      pickingFolder = true;
      try {
        const r = await native.call<{ paths?: string[]; cancelled?: boolean }>("dlg.open", { dirsOnly: true, title: "选择工作区文件夹" }, 600_000);
        const p = r.paths?.[0];
        // 内核和会话里的文件夹在 Windows 上都是反斜杠，换成一样的写法，免得同一个文件夹出现两次
        if (p) await get().addAllowedFolder(IS_WIN ? p.replace(/\//g, "\\") : p);
      } catch (e: any) {
        get().localNote(`打不开选文件夹窗口：${e?.message || e}`, "err");
      } finally { pickingFolder = false; }
    },
  };
}
