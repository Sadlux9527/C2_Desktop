import { isChangeRecord, loadAllActivity, putActivity, trimRecords, type ActivityRecord } from "../activity";
import { folderOf } from "./selectors";
import type { SetC2, GetC2 } from "./types";

export function bindActivity(set: SetC2, get: GetC2) {
  let actSeq = 0;
  // 启动时从同源 IndexedDB 恢复持久化活动记录
  loadAllActivity().then((loaded) => {
    if (!loaded.length) return;
    set((s) => {
      const byId = new Map<string, ActivityRecord>();
      for (const r of loaded) byId.set(r.id, r);
      for (const r of s.activities) byId.set(r.id, r);
      const { kept } = trimRecords([...byId.values()]);
      return { activities: kept };
    });
  }).catch(() => {});

  const appendActivity = (raw: Omit<ActivityRecord, "id"> & { id?: string }) => {
    const s = get();
    const running = s.sessions.filter((c) => c.running);
    const rec: ActivityRecord = {
      ...raw,
      id: raw.id || `act-${Date.now()}-${++actSeq}`,
      at: raw.at || Date.now(),
      conv: raw.conv || (running.length === 1 ? running[0].id : undefined),
    };
    const { kept, droppedIds } = trimRecords([...s.activities, rec]);
    const recFolder = rec.root || folderOf(s);
    const curFolder = folderOf(s);
    const isSame = !curFolder || recFolder === curFolder;
    const isCh = isChangeRecord(rec);
    const unseen = { ...s.unseen };
    if (isSame) {
      const shown = s.panelOpen && s.panelTabs.includes(s.panelTab) ? s.panelTab : "";
      if (isCh && shown !== "changes") unseen.changes++;
      if (!isCh && shown !== "output") unseen.output++;
    }
    set({ activities: kept, unseen });
    putActivity(rec, droppedIds).catch(() => {});
  };
  return appendActivity;
}
