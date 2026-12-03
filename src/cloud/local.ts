import { readParentPrefs, writeParentPrefs } from "../bridge";

/** 原版的自动移动现在开着没有（autoMove 不是 false 就算开）。拿不到原版 prefs 时返回 null。 */
export function autoMoveOn(): boolean | null {
  const p = readParentPrefs();
  return p ? p.autoMove !== false : null;
}

/** 搬对话的是原版窗口，只认它自己存的设置，写不进去（返回 false）就只能到它的窗口里改。 */
export const setAutoMove = (on: boolean): Promise<boolean> => writeParentPrefs({ autoMove: on });
