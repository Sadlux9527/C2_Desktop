// 工作区快照：真的 Git、真的文件，只有原生通道是假的（照 src-tauri/src/native 的返回写）。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";

// 源码里引用别的文件不写扩展名，Node 自己找不到
registerHooks({
  resolve(spec, ctx, next) {
    try { return next(spec, ctx); } catch (e) { if (spec.startsWith(".")) return next(`${spec}.ts`, ctx); throw e; }
  },
});

const root = realpathSync(mkdtempSync(join(tmpdir(), "urd-snapshot-")));
const dataDir = join(root, "data");
mkdirSync(dataDir);
test.after(() => rmSync(root, { recursive: true, force: true }));

const inData = (p) => (isAbsolute(p) ? p : join(dataDir, p));
const ops = {
  hello: () => ({ dataDir, ops: [], limits: { readMax: 8 << 20 } }),
  "fs.stat": ({ path }) => {
    const p = path === "~" ? homedir() : path, st = statSync(p, { throwIfNoEntry: false });
    return st ? { exists: true, path: p, realpath: realpathSync(p), type: st.isDirectory() ? "dir" : "file", size: st.size, mtimeMs: st.mtimeMs } : { exists: false, path: p };
  },
  "fs.read": ({ path }) => { const b = readFileSync(path); return { b64: b.toString("base64"), offset: 0, length: b.length, size: b.length, eof: true, mtimeMs: 0 }; },
  "fs.write": ({ path, text }) => { mkdirSync(dirname(inData(path)), { recursive: true }); writeFileSync(inData(path), text); return { path, length: text.length }; },
  "fs.remove": ({ path }) => rmSync(inData(path), { recursive: true }),
  "fs.usage": () => ({ freeBytes: 1e12, sizeBytes: 0 }),
  "fs.large": () => ({ files: [] }),
  "fs.pruneDirs": () => null,
  "proc.run": ({ args, cwd, env }) => {
    const r = spawnSync("git", args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
    return { code: r.status, signal: 0, stdout: r.stdout, stderr: r.stderr, truncated: false, timedOut: false, ms: 1 };
  },
};
globalThis.window = { webkit: { messageHandlers: { c2native: { postMessage: async ({ op, ...args }) => ops[op](args) } } } };
const { restoreToSnapshot, takeSnapshot, formatSnapshotSkipSummary } = await import("../../src/rewind.ts");

let n = 0;
function project(files) {
  const dir = join(root, `p${++n}`);
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
async function restore(dir, id) { const r = await restoreToSnapshot(dir, id); assert.ok(r.ok, r.error); }
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "pipe" });

test("恢复出来的文件和拍的时候一个字节都不差，不受 .gitattributes 影响", async () => {
  const dir = project({ ".gitattributes": "* text eol=lf\n*.id ident\n", "a.txt": "一\r\n二\r\n", "v.id": "$Id: 手写的 $\n" });
  const snap = await takeSnapshot(dir);
  writeFileSync(join(dir, "a.txt"), "改了\n"); writeFileSync(join(dir, "v.id"), "改了\n");
  await restore(dir, snap.id);
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "一\r\n二\r\n");
  assert.equal(readFileSync(join(dir, "v.id"), "utf8"), "$Id: 手写的 $\n");
});

test("以前拍过快照的项目：已经收进索引的文件也改成按字节存", async () => {
  const dir = project({ ".gitattributes": "* text eol=lf\n", "a.txt": "一\r\n" });
  const first = await takeSnapshot(dir);
  // 装成旧版本留下的快照仓库：没有 info/attributes，索引里是换过行的内容
  const repo = join(dataDir, "snapshots", `${first.projectId}.git`);
  rmSync(join(repo, "info/attributes"), { force: true }); rmSync(join(repo, "c2-index"));
  execFileSync("git", ["add", "-A", "."], { cwd: dir, env: { ...process.env, GIT_DIR: repo, GIT_WORK_TREE: dir, GIT_INDEX_FILE: join(repo, "c2-index") }, stdio: "pipe" });
  const snap = await takeSnapshot(dir);
  writeFileSync(join(dir, "a.txt"), "改了\n");
  await restore(dir, snap.id);
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "一\r\n");
});

test("项目里面还有别的 Git 仓库：其余文件照样拍，说明哪些没收", async () => {
  const dir = project({ "a.txt": "原来" });
  for (const name of ["新建的", "提交过的"]) {
    const sub = join(dir, name);
    mkdirSync(sub); git(sub, "init", "-q"); writeFileSync(join(sub, "x"), "x");
  }
  git(join(dir, "提交过的"), "add", "."); git(join(dir, "提交过的"), "commit", "-qm", "x");
  for (let i = 0; i < 2; i++) {
    const snap = await takeSnapshot(dir);
    assert.deepEqual([...snap.skippedRepos].sort(), ["提交过的/", "新建的/"]);
    assert.match(formatSnapshotSkipSummary(snap), /跳过 2 个里面的 Git 仓库/);
    writeFileSync(join(dir, "a.txt"), "改了");
    await restore(dir, snap.id);
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "原来");
    assert.equal(readFileSync(join(dir, "新建的", "x"), "utf8"), "x");
  }
});
