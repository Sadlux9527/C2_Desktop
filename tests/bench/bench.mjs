// 性能和内存基准。一般用 pnpm bench 跑，它会先构建。也可以：
// node tests/bench/bench.mjs <coretest 可执行文件> [只跑名字含这个词的项]
// 在真程序里量，数据由固定种子生成。毫秒数只和同一台机器、同一种窗口状态（前台 / 看不见）的基准比。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { boot, chats, js, online, open, pid, q, run, server, shut, until } from '../smoke/harness.mjs';
import { conversation, stream } from './data.mjs';
import { footprint, squeeze, watchWebkit } from './procs.mjs';

const root = join(import.meta.dirname, '../..'), out = join(root, 'tmp/bench'), baseFile = join(import.meta.dirname, 'baseline.json');
spawn('caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }); // 量的时候别让屏幕睡了，帧率会变

const TIERS = [300, 1200, 4800], COPIES = 5, TALKS = 600;
const median = (l) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const tests = [], results = {};
const test = (name, fn) => tests.push([name, fn]);
/** 记一个数。base：和基准比，不超过 1.25 倍（很小的数允许多 2 毫秒） */
const note = (name, value, { unit = '毫秒', base = true } = {}) => { results[name] = { value: Math.round(value * 100) / 100, unit, base }; console.log(`  ${name}：${results[name].value} ${unit}`); };
const over = [];
const limit = (what, value, max, unit = '') => { if (value > max) { over.push(`${what}：${value.toFixed(2)}${unit}，上限 ${Math.round(max * 100) / 100}${unit}`); console.log(`  ✖ 超标 ${over.at(-1)}`); } };

let visible = null;
/** 一轮测量里窗口状态不能变 */
async function same() {
  const v = await js('return app.bench.visible()');
  if (visible !== null && v !== visible) throw new Error(v ? '窗口中途变成看得见了，这次的数字不能用' : '窗口中途被挡住或锁屏了，这次的数字不能用');
  visible = v;
}

const title = (n, i) => `${n} 条 ${i}`;
/** 600 个对话，其中每档 5 个长对话，另外 20 个给内存测试来回切 */
async function world(name) {
  const s = await server(name), c = chats(s, { pageSize: Infinity });
  const folder = (i) => `/项目 ${String(i).padStart(2, '0')}`;
  for (let i = 0; i < TALKS - TIERS.length * COPIES - 20; i++) c.add(`t-${i}`, `对话 ${i}`, conversation(`对话 ${i}`, 12, i), { folder: folder(i % 20) });
  for (let i = 0; i < 20; i++) c.add(`m-${i}`, `来回 ${i}`, conversation(`来回 ${i}`, 300, 5000 + i), { folder: '/来回切' });
  for (const n of TIERS) for (let i = 0; i < COPIES; i++) c.add(`l-${n}-${i}`, title(n, i), conversation(title(n, i), n, n + i), { folder: '/长对话' });
  return { s, c };
}
const last = (v) => `${v.title} 第 ${v.events.filter((e) => e.kind === 'user').length} 答完`;
const openTalk = (v) => js(`return app.bench.open(${q(v.title)}, ${q(last(v))})`);
const expand = () => until('列表齐了', async () => (await js('return app.bench.expand()')) >= TALKS);

test('启动', async () => {
  const { s } = await world('boot'), frames = [], lists = [];
  const home = await boot('boot', s); await expand(); await shut();
  for (let i = 0; i < 5; i++) {
    await delay(800);
    const t = Date.now(); await open(home); await online(); await same();
    const b = await until('列表出来', async () => { const x = await js('return app.bench.boot'); return x.frame > 0 && x.list > 0 && x; });
    frames.push(b.frame - t); lists.push(b.list - t);
    if (i < 4) await shut();
  }
  note('启动到第一帧', median(frames)); note('启动到对话列表出来', median(lists));
});

test('点开对话、操作响应、流式输出', async () => {
  const { c, s } = await world('talk');
  await boot('talk', s); await expand(); await same();
  const of = (n) => Array.from({ length: COPIES }, (_, i) => c.get(`l-${n}-${i}`)), idle = () => delay(400);
  const times = {};
  // 先热一遍身：第一次点开要编译脚本、建字体缓存，不算在哪一档头上
  await openTalk(c.get('t-1')); await idle();
  for (let i = 0; i < COPIES; i++) for (const n of TIERS) { (times[`点开 ${n} 条的对话，没有缓存`] ??= []).push(await openTalk(of(n)[i])); await idle(); }
  for (let r = 0; r < 2; r++) for (let i = 0; i < COPIES; i++) for (const n of TIERS) { (times[`点开 ${n} 条的对话，有缓存`] ??= []).push(await openTalk(of(n)[i])); await idle(); }
  for (const [k, l] of Object.entries(times)) note(k, median(l));
  await same();

  await openTalk(of(1200)[0]); await idle();
  // 同一个快捷键轮流打开和关闭，两种快慢不同，分开取中位数
  const acts = [
    [['输入框打一个字'], 'app.bench.type("打字".repeat(i + 1))', 30], [['打开设置', '关闭设置'], 'app.bench.key(",")', 30], [['打开搜索', '关闭搜索'], 'app.bench.key("k")', 30],
  ];
  const inp = [];
  for (const [names, act, times] of acts) {
    const all = await js(`const l = []; for (let i = 0; i < ${times}; i++) { l.push(await app.bench.respond(() => { ${act} })); await new Promise((ok) => setTimeout(ok, 120)); } return l`);
    names.forEach((name, k) => {
      const l = all.filter((_, i) => i % names.length === k);
      note(`${name}，到下一帧`, median(l)); inp.push(...l);
    });
  }
  // 照 INP 的算法：每 50 次操作忽略最慢的一次（偶尔会碰上一次完整的垃圾回收），剩下最慢的不超过 200 毫秒
  inp.sort((a, b) => b - a);
  console.log(`  ${inp.length} 次操作里最慢的三次：${inp.slice(0, 3).map(Math.round).join('、')} 毫秒`);
  limit('操作响应（INP）', inp[Math.floor(inp.length / 50)], 200, ' 毫秒');
  await js('app.bench.type("")');

  const text = stream(1000, 6, 42), got = Object.fromEntries(TIERS.map((n) => [n, { work: [], gap: [], slow: [] }]));
  for (let i = 0; i < 3; i++) for (const n of TIERS) {
    const v = of(n)[i];
    await openTalk(v); await idle();
    c.say(v, 'status', 'running'); c.say(v, 'user', '流式'); await delay(200);
    await js('app.bench.watchStream()');
    await c.write(v, text, { size: 6, gap: 6 }); await delay(200);
    const r = await js('return app.bench.stopStream()');
    c.done(v); await idle();
    got[n].work.push(r.work / r.updates);
    if (r.visible) { const m = median(r.intervals); got[n].gap.push(m); got[n].slow.push(r.intervals.filter((x) => x > 1.5 * m).length / r.intervals.length * 100); }
  }
  await same();
  for (const n of TIERS) note(`流式，${n} 条，每次刷新占主线程`, median(got[n].work));
  limit('流式，每次刷新占主线程，1200 条是 300 条的几倍', median(got[1200].work) / median(got[300].work), 2, ' 倍');
  if (visible) {
    for (const n of TIERS) { note(`流式，${n} 条，帧间隔`, median(got[n].gap)); note(`流式，${n} 条，掉帧的比例`, median(got[n].slow), { unit: '%', base: false }); }
    limit('流式，帧间隔，1200 条是 300 条的几倍', median(got[1200].gap) / median(got[300].gap), 2, ' 倍');
  } else console.log('  窗口看不见，没量帧间隔');
});

test('内存', async () => {
  const { s, c } = await world('mem'), fresh = watchWebkit();
  await boot('mem', s); await expand(); await same();
  const pids = [pid(), ...fresh()], used = [], rounds = 10;
  if (pids.length < 2) throw new Error('没找到网页进程');
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < 20; i++) { await openTalk(c.get(`m-${i}`)); await delay(60); }
    await squeeze(); used.push(footprint(pids));
  }
  await same();
  console.log(`  每轮之后：${used.map((x) => x.toFixed(0)).join('、')} MB（${pids.length} 个进程）`);
  note('来回切 10 轮之后的内存', median(used.slice(-3)), { unit: 'MB' });
  // 后 5 轮的涨幅：头尾各取两轮平均，单次起伏影响小
  const late = used.slice(5), avg = (l) => l.reduce((a, b) => a + b) / l.length;
  limit('后 5 轮内存涨了', (avg(late.slice(-2)) / avg(late.slice(0, 2)) - 1) * 100, 5, '%');
});

test('和基准比', async () => {
  if (visible === null) throw new Error('前面什么都没量到');
  const sys = (...a) => execFileSync(a[0], a.slice(1), { encoding: 'utf8' }).trim();
  const machine = `${sys('sysctl', '-n', 'hw.model')}，${sys('sysctl', '-n', 'machdep.cpu.brand_string')}，macOS ${sys('sw_vers', '-productVersion')}，${visible ? '窗口在前台' : '窗口看不见'}`;
  const all = existsSync(baseFile) ? JSON.parse(readFileSync(baseFile, 'utf8')) : {}, base = all[machine];
  mkdirSync(out, { recursive: true });
  const record = { at: new Date().toISOString(), commit: sys('git', '-C', root, 'rev-parse', '--short', 'HEAD'), machine, results };
  writeFileSync(join(out, `${record.at.replace(/[:.]/g, '-')}.json`), JSON.stringify(record, null, 2));
  if (process.env.C2DESK_BENCH_SAVE) {
    if (over.length) throw new Error(`有项目超标，不存成基准：\n${over.join('\n')}`);
    const { machine: _, ...keep } = record;
    all[machine] = { ...keep, results: { ...base?.results, ...results } };
    writeFileSync(baseFile, JSON.stringify(all, null, 2) + '\n');
    console.log(`  已存成基准：${machine}`); return;
  }
  if (!base) console.log(`  还没有这种情况的基准：${machine}。确认数字正常后用 pnpm bench --save 存一份`);
  else for (const [name, r] of Object.entries(results)) {
    const b = base.results[name]; if (!r.base || !b) continue;
    console.log(`  ${name}：${r.value} ${r.unit}，基准 ${b.value}，${(r.value / b.value).toFixed(2)} 倍`);
    limit(name, r.value, Math.max(b.value * 1.25, b.value + 2), ` ${r.unit}`);
  }
  if (over.length) throw new Error(`超标 ${over.length} 项：\n${over.join('\n')}`);
});

await run('bench', tests, { always: '和基准比' });
