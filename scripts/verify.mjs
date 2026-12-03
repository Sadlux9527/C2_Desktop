// 一条命令验证整个项目：node scripts/verify.mjs（pnpm verify）。依次执行，第一个失败就停，最后列出每步用时。
// 每步的输出和端到端失败时的截图在 tmp/verify/，CI 失败时上传这个文件夹。
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const win = process.platform === 'win32', mac = process.platform === 'darwin';
const root = join(import.meta.dirname, '..'), out = join(root, 'tmp/verify');
const bin = join(root, 'src-tauri/target/debug', win ? 'urd-desktop.exe' : 'urd-desktop');
// 从图形界面或 sh 里跑时，rustup 装的 cargo 常常不在 PATH 里
const env = { ...process.env, PATH: process.env.PATH + delimiter + join(homedir(), '.cargo/bin'), C2DESK_E2E_OUT: out };

const macOnly = !mac && '假官方程序和凭据隔离目前只有 macOS 版';
const steps = [
  ['类型检查和前端测试', 'pnpm', ['test']],
  ['Rust 测试', 'cargo', ['test', '--locked', '--lib'], { cwd: join(root, 'src-tauri') }],
  ['构建 coretest', 'pnpm', ['tauri', 'build', '--config', 'src-tauri/tauri.core-test.conf.json', '--debug', '--no-bundle', '--', '--locked'], { env: { ...env, C2DESK_SMOKE: '1' } }],
  ['双窗口冒烟', 'node', ['tests/smoke/run-core.mjs', bin]],
  ['端到端：对话', 'node', ['tests/smoke/chat-e2e.mjs', bin], { skip: macOnly }],
  ['端到端：核心', 'node', ['tests/smoke/core-e2e.mjs', bin], { skip: macOnly }],
];

function run(name, cmd, args, opt = {}) {
  return new Promise((ok) => {
    const log = createWriteStream(join(out, `${name.replace(/[：\s]/g, '-')}.log`));
    // Windows 上 pnpm 是 .cmd，要经过 shell
    const p = spawn(cmd, args, { cwd: root, env, ...opt, stdio: ['ignore', 'pipe', 'pipe'], shell: win && cmd === 'pnpm' });
    for (const [from, to] of [[p.stdout, process.stdout], [p.stderr, process.stderr]]) from.on('data', (d) => { to.write(d); log.write(d); });
    p.on('error', (e) => { console.error(e.message); ok(false); });
    p.on('close', (code) => { log.end(); ok(code === 0); });
  });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const t0 = Date.now(), rows = [];
const sec = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
let failed = '';
for (const [name, cmd, args, opt] of steps) {
  if (failed) { rows.push(`－ ${name}：没跑到`); continue; }
  if (opt?.skip) { rows.push(`－ ${name}：跳过（${opt.skip}）`); continue; }
  console.log(`\n▶ ${name}`);
  const t = Date.now(), good = await run(name, cmd, args, opt);
  rows.push(`${good ? '✔' : '✖'} ${name}：${sec(Date.now() - t)}`);
  if (!good) failed = name;
}
console.log(`\n${rows.join('\n')}\n${failed ? `✖ 没通过：${failed}` : '✔ 全部通过'}，共 ${sec(Date.now() - t0)}`);
process.exit(failed ? 1 : 0);
