// C2 Cloud：保存在这台电脑上的对话（对应原版 local.js）。
// 原版前端在新界面下面照常运行，它每 2 分钟把闲置超过 usage.move_min 分钟的对话移到本机、从服务器删掉，
// 本机的对话新界面能看能搜、发消息时自动送回（convs.ts），但搬不搬由用户定：第一次把原版的 prefs.autoMove 关掉。
// 只关一次（记 c2uiMoveOff）：之后在设置里打开就不再被改回去。
import { readParentPrefs, writeParentPrefs } from "../bridge";

const MARK = "c2uiMoveOff";

/** 原版的自动移动现在开着没有（autoMove 不是 false 就算开）。拿不到原版 prefs 时返回 null。 */
export function autoMoveOn(): boolean | null {
  const p = readParentPrefs();
  return p ? p.autoMove !== false : null;
}

/** 搬对话的是原版窗口，只认它自己存的设置，写不进去（返回 false）就只能到它的窗口里改。 */
export const setAutoMove = (on: boolean): Promise<boolean> => writeParentPrefs({ autoMove: on, [MARK]: 1 });

/** Cloud 内核启动时调：没关过就关一次。原版 prefs 可能还没就绪，隔一会儿再试几次。 */
export function initLocal(tries = 10) {
  const p = readParentPrefs();
  if (!p) { if (tries > 0) setTimeout(() => initLocal(tries - 1), 1000); return; }
  if (p[MARK]) return;
  void writeParentPrefs({ autoMove: false, [MARK]: 1 });
}
