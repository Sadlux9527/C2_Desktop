// 装成官方 0.1.47：没有 __setPrefs。要比 src/main 先加载，store 一加载就把 invoke 取走了。
import { transport } from "../../src/bridge";

const real = transport.invoke;
export const sent: [cmd: string, args: unknown][] = [];
/** 直接发给官方，用来当作「在官方窗口里改」 */
export const official = (prefs: Record<string, unknown>) => real("__setPrefs", { prefs });
export const readOfficial = async () => JSON.parse((await real<Record<string, string>>("__prefs"))["c2ly-prefs"]);
transport.invoke = <T,>(cmd: string, args?: Record<string, unknown>, ms?: number): Promise<T> => {
  if (cmd === "__setPrefs") return Promise.reject(new Error("Command __setPrefs not found"));
  if (cmd.startsWith("set_")) sent.push([cmd, args]);
  return real<T>(cmd, args, ms);
};
