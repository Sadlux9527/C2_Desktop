// 内置核心端到端：真程序（coretest 开发构建）+ 本机假服务器 + 假官方，HOME 和凭据都在临时文件夹里，不碰真账号、真钥匙串。
// 用法（仅 macOS）：node tests/smoke/core-e2e.mjs <coretest 可执行文件> [跑到名字含这个词的场景为止]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as https } from 'node:https';
import { createServer as tcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';

const [binary, only = ''] = process.argv.slice(2);
if (!binary) throw new Error('Pass the path to the coretest executable');
const box = mkdtempSync(join(tmpdir(), 'c2-e2e-'));
const shotDir = process.env.C2DESK_E2E_SHOTS;
const KERNEL = 'com.c2ly.cloud.e2e', sha = (b) => createHash('sha256').update(b).digest('hex');
const long = (v) => 'c2ly1.' + Buffer.from(JSON.stringify(v)).toString('base64url');

async function until(what, fn, ms = 20_000) {
  const t0 = Date.now(); let last;
  for (;;) {
    try { const v = await fn(); if (v) return v; last = undefined; } catch (e) { last = e; }
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}${last ? `（${last.message}）` : ''}`);
    await delay(150);
  }
}

// ---- 假服务器：登录四步，其余按 on[t] 回答 ----
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost',
  '-keyout', join(box, 'k.pem'), '-out', join(box, 'c.pem')], { stdio: 'ignore' });
const tls = { key: readFileSync(join(box, 'k.pem')), cert: readFileSync(join(box, 'c.pem')) };
const pin = sha(new X509Certificate(tls.cert).raw);
async function server(name) {
  const web = https(tls), wss = new WebSocketServer({ server: web });
  await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
  const s = {
    name, url: `wss://127.0.0.1:${web.address().port}`, hellos: [], got: [], refuse: () => null, sessions: [], usage: {}, on: {},
    /** 现在连着的那条 */
    live: null,
    kick() { s.live?.terminate(); s.live = null; },
    send(v) { s.live?.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(v))])); },
    event(kind, v, session = '') { s.send({ t: 'chat_event', session, kind, text: typeof v === 'string' ? v : JSON.stringify(v) }); },
    last: (t) => s.got.filter((m) => m.t === t).at(-1), count: (t) => s.got.filter((m) => m.t === t).length,
  };
  wss.on('connection', (ws) => {
    const put = (v) => ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(v))]));
    let hello;
    ws.on('error', () => {});
    ws.on('message', (data) => {
      if (data[0] !== 0) return;
      const m = JSON.parse(data.subarray(1));
      if (m.t === 'hello') { hello = m; s.hellos.push(m); put({ t: 'challenge', nonce: 'n' }); return; }
      if (m.t === 'proof') {
        const no = s.refuse(hello);
        if (no) { put({ t: 'error', message: no }); return setTimeout(() => ws.close(), 50); }
        s.live = ws;
        put({ t: 'welcome', proto: hello.proto, server: name, session_id: 's', member: `员工${name}` });
        const zero = { requests: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, compactions: 0, cost_usd: 0 };
        put({ t: 'usage', today: zero, week: zero, month: zero, cloud: true, move_min: 0, me: `me-${name}`, ...s.usage });
        return;
      }
      s.got.push(m);
      if (m.t === 'chat_list') put({ t: 'chat_sessions', sessions: s.sessions });
      s.on[m.t]?.(m);
    });
  });
  return s;
}

// ---- 假官方：真的 .app（系统认得它的 identifier），设置由这边的 WebSocket 回答 ----
function fakeOfficial() {
  const dir = join(box, 'Fake.app/Contents');
  mkdirSync(join(dir, 'MacOS'), { recursive: true });
  writeFileSync(join(dir, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${KERNEL}</string><key>CFBundleExecutable</key><string>fake</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  writeFileSync(join(box, 'fake.swift'), 'import AppKit\nNSApplication.shared.setActivationPolicy(.accessory)\nNSApplication.shared.run()\n');
  execFileSync('swiftc', ['-o', join(dir, 'MacOS/fake'), join(box, 'fake.swift')]);
  return join(dir, 'MacOS/fake');
}
const officialExe = fakeOfficial();
let officialPrefs = {}, reads = 0;
const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
bridge.on('connection', (ws) => ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.t === 'hello') ws.send(JSON.stringify(m.token === 'tok' ? { t: 'hello' } : { t: 'denied' }));
  if (m.cmd === '__prefs') { reads++; ws.send(JSON.stringify({ t: 'reply', id: m.id, ok: true, value: { 'c2ly-prefs': JSON.stringify(officialPrefs) } })); }
}));
async function openOfficial(home) {
  const p = spawn(officialExe, { stdio: 'ignore' });
  p.gone = new Promise((ok) => p.on('exit', ok));
  children.add(p);
  await delay(700);
  const d = join(home, 'Library/Application Support', KERNEL);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'bridge.json'), JSON.stringify({ port: bridge.address().port, token: 'tok', pid: p.pid, version: 'fake' }));
  return p;
}

// ---- 被测程序 ----
const children = new Set();
const control = new WebSocketServer({ port: 0, host: '127.0.0.1' });
let page = null, calls = new Map(), seq = 0;
control.on('connection', (ws) => {
  page = ws;
  ws.on('message', (d) => { const r = JSON.parse(d), c = calls.get(r.id); calls.delete(r.id); r.error ? c?.bad(new Error(r.error)) : c?.ok(r.value); });
  ws.on('close', () => { if (page === ws) page = null; for (const c of calls.values()) c.bad(new Error('页面断开了')); calls.clear(); });
});
const js = (code) => new Promise((ok, bad) => {
  if (!page) return bad(new Error('页面还没连上'));
  const id = ++seq; calls.set(id, { ok, bad }); page.send(JSON.stringify({ id, js: code }));
});
const q = JSON.stringify;
const click = (label) => until(`按钮「${label}」`, () => js(`app.click(${q(label)}); return true`));
const sees = (re, ms) => until(`界面上的 ${re}`, async () => re.test(await js('return app.text()')), ms);
const dialog = (re, ms) => until(`对话框 ${re}`, async () => re.test(await js('return app.dialog()')), ms);
const noDialog = () => until('对话框关掉', async () => !(await js('return app.dialog()')));
const prefs = () => js('return app.readParentPrefs()');
async function screenshot(name, selector) {
  if (!shotDir) return;
  if (selector) await js(`document.querySelector(${q(selector)})?.scrollIntoView({ block: "center", behavior: "instant" })`);
  await delay(750);
  const { png } = await js('return await app.native.snapshot({ maxWidth: 1200 })');
  mkdirSync(shotDir, { recursive: true });
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(png, 'base64'));
}
/** 失败时留下程序输出和截图，CI 上传 */
async function keepFailure(name) {
  const dir = process.env.C2DESK_E2E_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}-app.log`), logs);
  const { png } = await js('return await app.native.snapshot({ maxWidth: 1200 })');
  writeFileSync(join(dir, `${name}-failed.png`), Buffer.from(png, 'base64'));
}
const online = (ms) => until('在线', () => js('return app.useConn.getState().running && !app.useConn.getState().busy && app.useC2.getState().status === "online"'), ms);
let child;
const appEnv = { ...process.env };
for (const k of ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete appEnv[k];
async function open(home) {
  mkdirSync(join(home, 'Library/Application Support'), { recursive: true });
  mkdirSync(join(home, '../keys'), { recursive: true });
  child = spawn(binary, [], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...appEnv, HOME: home, CFFIXED_USER_HOME: home, C2DESK_TEST_KEYS: join(home, '../keys'), C2_KERNEL_ID: KERNEL,
    C2DESK_START: `tests/smoke/core-e2e.html?port=${control.address().port}`,
  } });
  children.add(child);
  child.out = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { child.out += d; logs += d; });
  child.gone = new Promise((ok) => child.on('exit', ok));
  await until('页面连上', () => page, 30_000);
}
let logs = '';
async function shut(signal = 'SIGTERM') { child.kill(signal); await child.gone; await until('页面断开', () => !page); }
/** 临时 HOME 里每个文件都翻一遍 */
function leaks(home, secrets) {
  const bad = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) { const b = readFileSync(p); for (const s of secrets) if (b.includes(s) || b.includes(Buffer.from(s, 'utf16le'))) bad.push(`${p}: ${s}`); }
  } };
  walk(home);
  for (const s of secrets) if (logs.includes(s)) bad.push(`输出: ${s}`);
  return bad;
}
const dataFile = (home, name) => join(home, 'Library/Application Support/C2Refresh', name);
const corePrefs = (home) => JSON.parse(readFileSync(dataFile(home, 'core-prefs.io.urd.desktop.coretest.json'), 'utf8'));

// ---- 场景 ----
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const home1 = join(box, 'one/home'), home2 = join(box, 'two/home');
const A = await server('A'), B = await server('B'), C = await server('C');
const dead = await new Promise((ok) => { const t = tcp().listen(0, '127.0.0.1', () => { const { port } = t.address(); t.close(() => ok(port)); }); });

test('激活：同意条款前不连，乱填有提示，码属于另一台服务器就跟过去，上线', async () => {
  await open(home1);
  await dialog(/我已阅读并同意/);
  await screenshot("privacy");
  await delay(1500);
  assert.equal(A.hellos.length + B.hellos.length, 0);
  await click('我已阅读并同意');
  await dialog(/激活码或加入码/);
  await screenshot("activation");
  await js(`app.fill("激活码或加入码", "乱填的")`); await click('激活并连接');
  await dialog(/这不像激活码/);
  await js(`app.useTestHome(${q(A.url)}, ${q(pin)})`);
  A.refuse = () => `unknown device — this invite is for another server: ${long({ u: B.url, p: pin, c: 'CODE-FOR-B' })}`;
  await js(`app.fill("激活码或加入码", "C2TS-TEST")`); await click('激活并连接');
  await online();
  assert.deepEqual([A.hellos.map((h) => h.invite), B.hellos.map((h) => h.invite)], [['C2TS-TEST'], ['CODE-FOR-B']]);
  const c = (await until('记下已登记', async () => (await prefs()).connections[0].joined && await prefs())).connections[0];
  assert.deepEqual([c.url, c.joined], [B.url, true]);
  // 自动重连、断开再连都不再带码
  B.kick(); await until('重连', () => B.hellos.length === 2 && B.live); await online();
  await js('await app.conn.disconnect()'); await js('await app.conn.connect()'); await online();
  assert.ok(B.hellos.slice(1).every((h) => !h.invite));
  assert.deepEqual(leaks(home1, ['C2TS-TEST', 'CODE-FOR', 'c2ly1.']), []);
});

test('慢快照：发送立即有提示，超时仍能发送且不会补记快照', async () => {
  const work = join(home1, 'slow-snapshot');
  mkdirSync(work);
  writeFileSync(join(work, 'note.txt'), '快照基线');
  const baseline = await js(`return app.takeSnapshot(${q(work)}, { skipPrune: true })`);
  const repo = dataFile(home1, `snapshots/${baseline.projectId}.git`);
  const started = join(repo, 'filter-started'), release = join(repo, 'filter-release');
  // 让真实 git add 等待测试放行，不依赖机器本身的文件系统速度。
  execFileSync('/usr/bin/git', ['--git-dir', repo, 'config', 'filter.slow-test.clean',
    'touch "$GIT_DIR/filter-started"; while test ! -f "$GIT_DIR/filter-release"; do sleep 0.1; done; cat']);
  writeFileSync(join(work, '.gitattributes'), 'note.txt filter=slow-test\n');
  writeFileSync(join(work, 'note.txt'), '触发慢快照');
  const count = B.count('chat_send');
  B.on.chat_send = (m) => B.event('accepted', m.id);
  try {
    await js(`app.useC2.getState().newChat(); app.useC2.getState().setPick({ folder: ${q(work)} });`);
    await until('输入框可用', () => js('return !!document.querySelector(".composer textarea")'));
    await js(`const input = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '快照慢时也发出');
      input.dispatchEvent(new Event('input', { bubbles: true }));`);
    await until('点发送', () => js(`const btn = document.querySelector('.composer .sendbtn:not(:disabled)');
      if (!btn) return false;
      btn.click(); return true;`));
    await sees(/正在准备发送/, 2500);
    await until('Git 正在扫描', () => existsSync(started), 4000);
    assert.equal(B.count('chat_send'), count);
    await until('慢快照时消息仍发出', () => B.count('chat_send') === count + 1, 8000);
    assert.equal(B.last('chat_send').text, '快照慢时也发出');
    await sees(/工作区快照超时/);
  } finally {
    writeFileSync(release, '');
    delete B.on.chat_send;
  }
  const followup = await js(`return app.takeSnapshot(${q(work)}, { skipPrune: true })`);
  const snapshots = await js(`return app.listSnapshots(${q(work)})`);
  assert.deepEqual(snapshots.map((x) => x.id).sort(), [baseline.id, followup.id].sort());
  await js('app.useC2.getState().setPick({ folder: "" }); app.useC2.getState().newChat();');
});

test('停连原因：逐个触发，停下不再试，中文说清楚，手动能连回来', async () => {
  for (const [said, zh] of [
    ['this device is disabled', /已不在这个账号下/], ['this account has been blocked', /被拦下了/],
    ['this account moved to another computer', /已换到另一台电脑/], ['this device was signed out', /已被退出登录/],
  ]) {
    B.refuse = () => said; B.kick();
    await dialog(zh); await click('知道了'); await noDialog();
    const n = B.hellos.length;
    await delay(3500);
    assert.equal(B.hellos.length, n, `${said}：停下后还在连`);
    assert.equal((await prefs()).connected, false);
    await sees(zh);
    B.refuse = () => null;
    await click('连接'); await online();
    assert.equal(B.hellos.at(-1).takeover, true);
  }
  // 在另一台电脑上用着：不停，一直试，条上说明怎么办
  B.refuse = (h) => (h.takeover ? null : 'this account is online on another computer'); B.kick();
  await sees(/请手动点「连接」/);
  const n = B.hellos.length; await until('还在重试', () => B.hellos.length > n);
  await click('重新连接'); await online();
  // 登记没了：要新的激活码；取消后停着，填了新码用原来的身份登记回来
  const id = B.hellos.at(-1).device_id;
  B.refuse = (h) => (h.invite === 'CODE-AGAIN' ? null : h.invite ? 'unknown device — already used on 2026-11-02, by employee Ann' : 'unknown device — an invite is required to register'); B.kick();
  await dialog(/登记已失效/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: B.url, p: pin, c: 'CODE-OLD' }))})`); await click('激活并连接');
  await dialog(/2026-11-02 已经被 ID「Ann」用过/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: B.url, p: pin, c: 'CODE-AGAIN' }))})`); await click('激活并连接');
  await online();
  assert.equal(B.hellos.at(-1).device_id, id);
  B.refuse = () => null;
  assert.deepEqual(leaks(home1, ['CODE-AGAIN', 'CODE-OLD']), []);
});

test('换地址：新地址连上就换过去；连不上三次换回来', async () => {
  B.send({ t: 'endpoint', url: C.url, pin });
  await until('记下新地址', async () => (await prefs()).connections[0].prevUrl === B.url);
  await js('await app.conn.disconnect()'); await js('await app.conn.connect()'); await online();
  assert.equal(C.hellos.length, 1);
  const c = await until('丢掉旧地址', async () => { const x = (await prefs()).connections[0]; return !x.prevUrl && x; });
  assert.deepEqual([c.url, 'newFails' in c], [C.url, false]);
  C.send({ t: 'endpoint', url: `wss://127.0.0.1:${dead}`, pin });
  await until('记下坏地址', async () => (await prefs()).connections[0].prevUrl === C.url);
  await js('await app.conn.disconnect()'); await js('await app.conn.connect()');
  await until('用旧地址连回来', () => C.hellos.length === 2, 40_000); await online();
  const back = (await prefs()).connections[0];
  assert.deepEqual([back.url, 'prevUrl' in back, 'newFails' in back], [C.url, false, false]);
});

test('代理：连不上三次停下并打开连接设置，密码不落盘，清空后直连', async () => {
  await js(`await app.conn.saveLink({ proxy: "http://bob:PROXY-SECRET@127.0.0.1:${dead}" })`);
  await dialog(/代理连不上，已停止连接/, 40_000); await click('知道了'); await noDialog();
  await until("连接设置加载", async () => (await js('return document.getElementById("core-proxy")?.value')) === `http://bob@127.0.0.1:${dead}`);
  await screenshot("connection", "#core-proxy");
  assert.deepEqual(leaks(home1, ['PROXY-SECRET']), []);
  assert.ok(readdirSync(join(home1, '../keys')).some((f) => readFileSync(join(home1, '../keys', f), 'utf8') === 'PROXY-SECRET'), '密码应在凭据库里');
  await js('await app.conn.saveLink({ proxy: "" }); await app.conn.connect(); app.useC2.getState().closeSettings()'); await online();
});

test('账号：加错了切回原来的；加成功后来回切换，各用各的身份', async () => {
  const first = C.hellos.at(-1).device_id;
  A.refuse = () => 'unknown device — no such invite';
  await js('app.conn.askKey("add")'); await dialog(/添加账号/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: A.url, p: pin, c: 'CODE-BAD' }))})`); await click('添加并连接');
  await dialog(/没有这个激活码.*已切回原来的账号/s); await click('知道了'); await online();
  assert.equal((await prefs()).connections.length, 1);
  assert.equal(C.hellos.at(-1).device_id, first);
  A.refuse = () => null;
  await js('app.conn.askKey("add")'); await dialog(/添加账号/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: A.url, p: pin, c: 'CODE-TWO' }))})`); await click('添加并连接');
  await until('连到 A', () => A.hellos.at(-1)?.invite === 'CODE-TWO' && A.live); await online();
  const two = (await prefs()).active, second = A.hellos.at(-1).device_id;
  assert.notEqual(second, first);
  for (let i = 0; i < 2; i++) {
    await js('await app.conn.switchTo("c1")'); await online(); assert.equal(C.hellos.at(-1).device_id, first);
    await until('C 的用量', async () => (await js('return app.useC2.getState().usage?.me')) === 'me-C');
    await js(`await app.conn.switchTo(${q(two)})`); await online(); assert.equal(A.hellos.at(-1).device_id, second);
    await until('A 的用量', async () => (await js('return app.useC2.getState().usage?.me')) === 'me-A');
  }
  // Claude Code 设置和长期指令按账号存在服务器上：页面开着切账号，也要换成新账号的
  const win = () => js(`const row = [...document.querySelectorAll('.set-pane select')].find((x) => [...x.options].some((o) => o.value === '750000'));
    return row ? { v: row.value, off: row.disabled } : null`);
  const cc = new Map([[A, { autoCompactWindow: 200000 }], [C, { autoCompactWindow: 300000 }]]);
  for (const [s, values] of cc) {
    s.on.settings_get = () => s.send({ t: 'settings', values });
    s.on.settings_set = (m) => { Object.assign(values, m.values); s.send({ t: 'settings', values }); };
    s.on.instructions_get = () => s.send({ t: 'instructions', text: `指令-${s.name}` });
  }
  const pick = (v) => js(`const el = [...document.querySelectorAll('.set-pane select')].find((x) => [...x.options].some((o) => o.value === '750000'));
    el.value = ${q(v)}; el.dispatchEvent(new Event('change', { bubbles: true }));`);
  await js('app.useC2.getState().openSettings("claude")');
  await until('A 的压缩阈值', async () => (await win())?.v === '200000');
  await js('await app.conn.switchTo("c1")'); await online();
  await until('C 的压缩阈值', async () => (await win())?.v === '300000');
  await pick('400000'); await until('存到 C', async () => cc.get(C).autoCompactWindow === 400000 && (await win())?.v === '400000');
  assert.equal(C.last('settings_set').values.autoCompactWindow, 400000);
  assert.equal(cc.get(A).autoCompactWindow, 200000);
  // 别处改了，重新打开就是新的
  cc.get(C).autoCompactWindow = 500000;
  await js('app.useC2.getState().closeSettings()'); await until('设置关掉', async () => !(await win()));
  await js('app.useC2.getState().openSettings("claude")'); await until('读到别处改的', async () => (await win())?.v === '500000');
  // 服务器不收：下拉框放开，值不变
  C.on.settings_set = () => C.event('error', 'could not save the settings');
  await pick('100000'); await until('拒绝后放开', async () => { const x = await win(); return x?.v === '500000' && !x.off; });
  // 圆环的 100% 是自动压缩的触发点：阈值减 33k；没设是 150k；关掉自动压缩按 1M
  const ring = (want) => until(`圆环 ${want}`, async () => (await js(`return document.querySelector('.meter-ring')?.textContent`)) === want);
  const save = (values) => js(`app.useC2.getState().saveCCSettings(${q(values)})`);
  C.on.settings_set = (m) => { Object.assign(cc.get(C), m.values); C.send({ t: 'settings', values: cc.get(C) }); };
  await js('app.useC2.getState().closeSettings(); app.useC2.setState({ error: "", context: 233000 })');
  await ring('50%'); // 500k
  await save({ autoCompactWindow: 300000 }); await ring('87%');
  await js(`document.querySelector('.meter-ring').click()`); await sees(/233k \/ 267k[\s\S]*离自动压缩还有\s*34k[\s\S]*阈值选的是 300k/);
  await screenshot('context-ring');
  await js(`document.querySelector('.meter-ring').click()`);
  await save({ autoCompactWindow: null }); await ring('100%');
  await save({ autoCompactEnabled: false }); await ring('23%');
  await js('app.useC2.setState({ context: 0 })');
  // 不开设置页，重连后也会读
  const asked = C.count('settings_get');
  C.kick(); await until('重连后读设置', () => C.count('settings_get') > asked); await online();
  await js('app.useC2.getState().openSettings("instructions")');
  const inst = (name) => until(`${name} 的长期指令`, async () => (await js(`return document.querySelector('.set-pane .set-textarea')?.value`)) === `指令-${name}`);
  await inst('C');
  await js(`await app.conn.switchTo(${q(two)})`); await online(); await inst('A');
  for (const s of cc.keys()) for (const t of ['settings_get', 'settings_set', 'instructions_get']) delete s.on[t];
  await js('app.useC2.getState().closeSettings()');
  await js('await app.conn.switchTo("c1")'); await online();
  await js(`await app.conn.removeAccount(${q(two)})`);
  assert.deepEqual((await prefs()).connections.map((c) => c.id), ['c1']);
});

test('官方被打开就让开；拒绝接管不抢；同意后等它退出再连', async () => {
  let o = await openOfficial(home1);
  await sees(/官方 C2 Cloud 开着/); await until('断开', () => C.live === null || C.live.readyState !== 1);
  let n = C.hellos.length;
  await delay(4000);
  assert.equal(C.hellos.length, n, '让开后还在连');
  assert.equal(o.exitCode ?? o.signalCode, null, '不该动官方');
  // 官方先开着，再开 Urd：先问
  await shut(); await open(home1);
  await dialog(/由 Urd 接管/); await click('先不接管');
  await sees(/官方 C2 Cloud 开着/); await delay(4000);
  assert.equal(C.hellos.length, n, '拒绝后还在连');
  assert.equal(o.exitCode ?? o.signalCode, null);
  // 核心自己也守着：界面绕过去直接 start 也不行
  await assert.rejects(js('await app.invoke("start")'), /退出官方/);
  await click('退出官方并接管'); await online();
  await o.gone;
  assert.equal(C.hellos.length, n + 1);
  // 官方自己退出：只去掉提示，不抢连
  o = await openOfficial(home1); await sees(/官方 C2 Cloud 开着/); n = C.hellos.length;
  o.kill(); await o.gone; await sees(/已断开。/, 15_000); await delay(2000);
  assert.equal(C.hellos.length, n);
  await click('连接'); await online();
});

test('自动移动：写到一半被杀、落盘后丢确认，重开后都能对上，一份不多一份不少', async () => {
  const id = '00000000-0000-0000-0000-00000000000a', dir = join(home1, 'Library/Application Support/com.c2ly.cloud/conversations/me-C');
  const pack = Buffer.from(`C2CONV1\n${JSON.stringify({ id, title: '旧对话', updated_at: 1000, created_at: 900, events: 1 })}\n[900,"user","你好"]\n${'x'.repeat(900_000)}\n`);
  const all = () => (existsSync(dir) ? readdirSync(dir) : []);
  const row = { id, title: '旧对话', created_at: 900, updated_at: 1000, running: false };
  C.sessions = [row]; C.usage = { move_min: 5 };
  let stall = true, lost = true, stored = [];
  C.on.conv_move = (m) => C.event('conv_ready', { session: m.session, digest: sha(pack), size: pack.length }, m.session);
  C.on.conv_get = (m) => {
    if (stall && m.offset) return; // 第二块不给，停在写了一半
    const b = pack.subarray(m.offset, m.offset + 400_000);
    C.event('conv_data', { session: m.session, offset: m.offset, data: b.toString('base64'), sum: sha(b), last: m.offset + b.length >= pack.length }, m.session);
  };
  C.on.conv_stored = (m) => {
    stored.push(m.digest);
    if (m.digest !== sha(pack)) return C.event('conv_error', { session: m.session, error: 'not the same' }, m.session);
    if (lost) return; // 收到了，回答丢了
    C.sessions = []; C.event('conv_cleared', { session: m.session }, m.session);
  };
  C.kick(); await until('重连', () => C.live?.readyState === 1 && C.count('conv_get') >= 2, 40_000);
  assert.deepEqual(all(), [`${id}.part`]);
  await shut('SIGKILL'); stall = false;
  await open(home1); await online();
  await until('重来并落盘', () => stored.length === 1, 40_000);
  assert.equal(stored[0], sha(pack));
  assert.deepEqual(all(), [`${id}.c2conv`]);
  assert.equal(C.sessions.length, 1, '没确认前服务器那份还在');
  await shut('SIGKILL'); lost = false;
  const movesBefore = C.count('conv_move');
  await open(home1); await online();
  // 列表反复推送时，对账仍应按时执行。重复确认是幂等的。
  const flood = setInterval(() => C.send({ t: 'chat_sessions', sessions: C.sessions }), 750);
  try { await until('重开后核对', () => stored.length >= 2 && C.sessions.length === 0, 30_000); }
  finally { clearInterval(flood); }
  assert.ok(stored.every((d) => d === sha(pack)));
  assert.equal(C.count('conv_move'), movesBefore, '落盘之后不应重新下载');
  assert.equal(sha(readFileSync(join(dir, `${id}.c2conv`))), sha(pack));
  await until('列表里是本机的', async () => { const l = await js('return app.useC2.getState().sessions'); return l.length === 1 && l[0].id === id && l[0].local; });
  const gets = C.count('conv_move'); await delay(3000); assert.equal(C.count('conv_move'), gets);
  // 服务器那份更新：本机的让位
  C.sessions = [{ ...row, updated_at: Math.floor(Date.now() / 1000) }];
  C.on.conv_stored = (m) => C.event('conv_error', { session: m.session, error: 'changed since' }, m.session);
  C.kick(); await until('删掉本机旧的', () => all().length === 0, 40_000);
  C.sessions = []; C.usage = {};
});

test('每日备份：一天一次，只留几份，断在半路不留残件，能原样送回去', async () => {
  const dir = join(box, 'backups'); mkdirSync(dir);
  for (const d of ['20261101', '20261102']) writeFileSync(join(dir, `c2-backup-${d}-000000.tgz`), d);
  const data = Buffer.from(Array.from({ length: 1_200_000 }, (_, i) => (i * 7919) % 251)), name = 'c2-backup-20261203-101500.tgz';
  let whole = true;
  C.on.local_backup = () => {
    for (let o = 0, n = 0; o < data.length; o += 400_000, n++) {
      if (!whole && n === 2) return C.event('lbackup_error', 'the server is busy (memory)');
      C.event('lbackup_chunk', { name, seq: n, data: data.subarray(o, o + 400_000).toString('base64'), last: o + 400_000 >= data.length });
    }
  };
  await js(`await app.writeParentPrefs({ backupDir: ${q(dir)}, backupKeep: 2 })`);
  whole = false; C.kick(); await until('备份失败', () => js('return app.backup.useLocalBackup.getState().error'), 30_000);
  await until('残件清掉', () => readdirSync(dir).length === 2);
  whole = true; C.kick(); await until('备份完成', () => C.last('local_backup_done'), 30_000);
  assert.deepEqual([C.last('local_backup_done').name, C.last('local_backup_done').size], [name, data.length]);
  assert.equal(sha(readFileSync(join(dir, name))), sha(data));
  await until('只留两份', () => q(readdirSync(dir).sort()) === q(['c2-backup-20261102-000000.tgz', name]));
  const n = C.count('local_backup'); C.kick(); await online(); await delay(5000);
  assert.equal(C.count('local_backup'), n, '同一天又备份了');
  const parts = [];
  C.on.local_restore_chunk = (m) => { parts.push(m); if (m.last) C.event('lrestore_done', { restored: 3, present: 1 }); };
  await js('app.useC2.getState().openSettings("cloud")'); await sees(/2026-12-03 10:15/);
  await screenshot("backup", '[aria-label="从 2026-12-03 10:15 的备份恢复"]');
  await js(`document.querySelector('[aria-label="从 2026-12-03 10:15 的备份恢复"]').click()`); await dialog(/从这份备份恢复/); await click('恢复');
  await sees(/已恢复 3 个对话，1 个本来就在/);
  assert.deepEqual(parts.map((p) => p.seq), parts.map((_, i) => i));
  assert.equal(sha(Buffer.concat(parts.map((p) => Buffer.from(p.data, 'base64')))), sha(data));
  await js('app.useC2.getState().closeSettings()');
});

test('定时任务：到点发一次，刷新后不重复', async () => {
  C.on.chat_send = (m) => { C.event('accepted', m.id); C.event('started', '', '00000000-0000-0000-0000-00000000000b'); };
  const now = new Date(), at = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  await js(`await app.auto.saveSchedules([{ id: "s1", n: "日报", v: "写一份日报", folder: "", at: ${q(at)}, days: "daily", on: true, last: "" }])`);
  await until('到点触发', () => C.count('chat_send') === 1, 50_000);
  assert.equal(C.last('chat_send').text, '写一份日报');
  assert.match(corePrefs(home1).schedules[0].last, /^\d{4}-\d\d-\d\d$/);
  await js('setTimeout(() => location.reload(), 50)'); await delay(1500); await until('刷新回来', () => page); await online();
  await delay(35_000);
  assert.equal(C.count('chat_send'), 1, '重复触发');
  await js('app.useC2.getState().openSettings("schedules")'); await sees(/新建定时任务/);
  await screenshot("schedules");
  await js('app.useC2.getState().closeSettings()');
});

test('从官方导入：先导入再请它退出，设置逐项一致，MCP 以官方为准，激活码不带过来', async () => {
  await shut();
  const exact = {
    consent: 'exec', denyAsk: true, writesInFolder: true, net: false, hooks: true, askFirst: true, place: 'cloud', filesPlace: 'pc',
    editor: 'cursor', snippets: [{ n: '问好', v: '你好' }], lastFolder: '/tmp', model: '', effort: '', autoMove: false, pinned: ['x1'], backupKeep: 5,
    schedules: [{ id: 's9', n: '周报', v: '写周报', folder: '', at: '03:00', days: 'weekdays', on: false, last: '2026-11-30' }], autoConnect: true, wait: 30,
  };
  officialPrefs = {
    ...exact, active: 'c2', connected: true, folders: ['/tmp'], proxy: '', me: { c2: 'me-B' }, backupDir: '', keepRunning: false, exportWork: false,
    connections: [{ id: 'c2', name: '老账号', url: B.url, pin, root: '', profile: 'old', joined: true, invites: ['IMPORT-SECRET-1'], inviteText: 'IMPORT-SECRET-2' }],
    mcp: [{ name: 'keep', command: '/bin/echo', args: [], env: { TOKEN: 'IMPORTED-MCP-SECRET' } }, { name: 'dropped', command: '/bin/echo', args: [], env: {} }],
  };
  // 官方在用的身份；这边已经删过一个 MCP、自己加过一个
  mkdirSync(join(home2, '../keys'), { recursive: true });
  const seed = Buffer.alloc(32, 9); writeFileSync(join(home2, '../keys/com.c2ly.cloud.device_key_old'), seed.toString('base64'));
  mkdirSync(join(home2, 'Library/Application Support/C2Refresh'), { recursive: true });
  writeFileSync(dataFile(home2, 'mcp.json'), q({ servers: [{ name: 'mine', command: '/bin/echo', args: [], env: { TOKEN: 'LEGACY-MCP-SECRET' } }], gone: ['dropped'] }));
  const o = await openOfficial(home2), n = B.hellos.length;
  await open(home2); await click('我已阅读并同意');
  await dialog(/会先把官方里的账号/); assert.equal(reads, 0); assert.equal(o.exitCode ?? o.signalCode, null);
  await click('导入并接管');
  await dialog(/千万别勾「删除应用数据」/); await click('知道了'); await online();
  await o.gone;
  assert.equal(B.hellos.length, n + 1); assert.equal(B.hellos.at(-1).invite, undefined);
  const p = corePrefs(home2);
  for (const k of Object.keys(exact)) assert.deepEqual(p[k], exact[k], k);
  assert.deepEqual([p.active, p.connections[0].profile, p.folders, p.me], ['c2', 'old', ['/tmp'], { c2: 'me-B' }]);
  assert.deepEqual((await js('return app.useC2.getState().prefs.mcp.map((m) => m.name)')).sort(), ['dropped', 'keep']);
  assert.deepEqual(leaks(home2, ['IMPORT-SECRET', 'IMPORTED-MCP-SECRET', 'LEGACY-MCP-SECRET']), []);
  const mcpFile = JSON.parse(readFileSync(dataFile(home2, 'mcp.json'), 'utf8'));
  assert.equal(typeof mcpFile.sealedV1, 'string');
  // 之后以这边的为准：官方那份变了也不跟
  officialPrefs.consent = 'all'; await shut(); await open(home2); await online();
  assert.equal((await prefs()).consent, 'exec'); assert.equal(reads, 1);
  await until('加密的 MCP 配置已读回', async () => {
    const mcp = await js('return app.useC2.getState().prefs.mcp');
    return mcp.some((m) => m.name === 'keep' && m.env.TOKEN === 'IMPORTED-MCP-SECRET') &&
      mcp.some((m) => m.name === 'dropped') && !mcp.some((m) => m.name === 'mine');
  });
});

let failed = 0;
try {
  if (only && !tests.some(([name]) => name.includes(only))) throw new Error(`没有场景匹配「${only}」`);
  for (const [name, fn] of tests) {
    const t0 = Date.now();
    try { await fn(); console.log(`✔ ${name}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`); if (only && name.includes(only)) break; }
    catch (e) {
      failed++; console.log(`✖ ${name}\n${e.stack}`);
      console.log('界面：', await js('return app.text().slice(0, 1500)').catch((x) => x.message));
      console.log('状态：', await js('return JSON.stringify(app.useConn.getState())').catch((x) => x.message));
      await keepFailure('core').catch((x) => console.log('没留下现场：', x.message));
      break; // 后面的接着前面的状态跑，没必要继续
    }
  }
} finally {
  for (const c of children) c.kill('SIGKILL');
  rmSync(box, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
