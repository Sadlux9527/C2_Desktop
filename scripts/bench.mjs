// 性能和内存：pnpm bench（仅 macOS）。加 --save 把这次的结果存成这台机器的基准。
// 跑的时候别碰电脑，窗口留在最前面。锁屏或窗口被挡住也能跑，但量不到帧间隔，基准也分开存。
import { build, env, exe, mac, step } from './coretest.mjs';

if (!mac) { console.log('性能测试目前只有 macOS 版'); process.exit(1); }
const args = process.argv.slice(2), save = args.includes('--save');
const binary = args.find((a) => a.startsWith('--binary='))?.slice('--binary='.length);
if (!binary && !args.includes('--no-build') && !(await step(...build))) process.exit(1);
const good = await step('node', ['tests/bench/bench.mjs', binary ?? exe(), ...args.filter((a) => !a.startsWith('--'))], { env: { ...env, C2DESK_BENCH_SAVE: save ? '1' : '' } });
process.exit(good ? 0 : 1);
