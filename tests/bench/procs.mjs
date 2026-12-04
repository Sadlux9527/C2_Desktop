// 被测程序的内存：主进程，加上它开的 WebKit 进程。
// WebKit 进程由系统启动，不是它的子进程，只能对比启动前后的进程列表来认。
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const webkit = () => execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n')
  .filter((l) => /com\.apple\.WebKit\.(WebContent|Networking|GPU)$/.test(l.trim())).map((l) => Number(l.trim().split(/\s+/)[0]));

/** 启动之前调用，启动之后再调返回的函数，得到新出现的 WebKit 进程 */
export function watchWebkit() {
  const before = new Set(webkit());
  return () => webkit().filter((p) => !before.has(p));
}

/**
 * 让 WebKit 当成系统内存紧张：扔掉绘制缓存，做一次完整回收。这是 WebKit 自带的调试通知，这台电脑上的网页进程都会收到，只是清一次缓存。
 * 不清的话，窗口看得见时每切一次对话都攒一些缓存，到内存紧张才放，量出来一直在涨；真被抓着不放的东西清不掉，照样量得到。
 */
export async function squeeze() {
  execFileSync('notifyutil', ['-p', 'org.WebKit.lowMemory']);
  await delay(2500);
}

/** 物理内存占用，和活动监视器的「内存」一列是同一个数，单位 MB。进程没了返回 null */
export function footprint(pids) {
  let sum = 0;
  for (const pid of pids) {
    let out;
    try { out = execFileSync('/usr/bin/footprint', [String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
    const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(out);
    if (!m) return null;
    sum += Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]];
  }
  return sum;
}
