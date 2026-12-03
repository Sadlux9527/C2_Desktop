// 阶段 5：/rewind 文件恢复（基于项目外独立 bare Git 快照仓库）。
// 快照仓库：<数据目录 C2Refresh>/snapshots/<project-id>.git
// 环境变量 GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE 全部指向快照仓库，绝不触碰真实项目的 .git/index 或暂存区。
import * as native from "./native";

export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024; // 单文件 20 MB 以上不收
export const DEFAULT_MAX_SNAPSHOTS = 60;
export const DEFAULT_MAX_REPO_BYTES = 512 * 1024 * 1024; // 快照仓库总上限 512 MB
export const DEFAULT_MIN_FREE_BYTES = 100 * 1024 * 1024; // 剩余磁盘低于 100 MB 时拒绝操作

export interface SkippedLargeFile {
  path: string;
  size: number;
}

export interface SnapshotRecord {
  id: string;
  projectId: string;
  folder: string;
  session: string | null;
  atMs: number;
  turnMark?: string | null;
  kind: "turn" | "pre-restore";
  tree: string;
  commit: string;
  afterTurnTree?: string;
  afterTurnAtMs?: number;
  fileCount: number;
  skippedLarge: SkippedLargeFile[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
  ms: number;
  maxFileBytes: number;
  label?: string;
}

export interface RestoreDiffItem {
  /** 从目标快照到当前现场的变化：M=修改，A=快照后新增（恢复将删除），D=快照后删除（恢复将写回），R=改名（恢复将改回原名） */
  status: "M" | "A" | "D" | "R";
  path: string;
  oldPath?: string;
  /** 是否在对话停下后由用户手动 / 外部终端修改过 */
  manual: boolean;
  /** 同一目录内是否检测到其他会话在目标时间之后也有改动 */
  otherSession?: boolean;
}

export interface ProtectedConflict {
  path: string;
  protectedPath: string;
  reason: "large" | "ignored";
}

export interface RestorePreview {
  target: SnapshotRecord;
  currentTree: string;
  diffs: RestoreDiffItem[];
  manualCount: number;
  otherSessionCount: number;
  protectedConflicts: ProtectedConflict[];
  skippedLarge: SkippedLargeFile[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
}

export type RestoreStage = "disk-check" | "stale-preview" | "conflict-check" | "backup-current" | "checkout" | "clean-added" | "done";

export interface RestoreJournal {
  projectId: string;
  folder: string;
  targetId: string;
  targetTree: string;
  preRestoreId?: string;
  preRestoreTree?: string;
  stage: RestoreStage;
  startedAt: number;
}

export interface RestoreResult {
  ok: boolean;
  stage: RestoreStage;
  targetId: string;
  preRestoreId?: string;
  restoredCount?: number;
  removedCount?: number;
  stalePreview?: boolean;
  conflicts?: ProtectedConflict[];
  error?: string;
}

export interface SnapshotOptions {
  session?: string | null;
  atMs?: number;
  turnMark?: string | null;
  kind?: "turn" | "pre-restore";
  label?: string;
  maxFileBytes?: number;
  minFreeBytes?: number;
  maxSnapshots?: number;
  maxRepoBytes?: number;
  skipPrune?: boolean;
  /** 让当前快照先返回。淘汰与 git gc 在后台继续占用同一项目锁。 */
  backgroundPrune?: boolean;
  /** 自动快照最多让发送等多久，包括等项目锁的时间。手动快照和恢复不设这个期限。 */
  maxWaitMs?: number;
}

export interface RestoreOptions {
  minFreeBytes?: number;
  maxFileBytes?: number;
  /** 传入预览阶段拿到的 currentTree；若确认期间工作区又发生了变化，立即中止恢复并提示重新预览。 */
  expectedCurrentTree?: string;
  /** 测试专用：在指定阶段结束后人为中断，用于验收恢复中断后的二次恢复能力。 */
  interruptAfterStage?: "backup-current" | "checkout";
}

interface SnapshotMetaFile {
  projectId: string;
  folder: string;
  snapshots: SnapshotRecord[];
  lastLarge: string[];
  snapsSinceGc: number;
}

// 每个项目串行执行快照与恢复，避免并发修改同一个 c2-index
const projectLocks = new Map<string, Promise<unknown>>();
function withSnapLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const prev = projectLocks.get(projectId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  projectLocks.set(projectId, next.catch(() => {}));
  return next;
}

/** 根据规范化目录路径生成稳定且安全的快照仓库 ID。 */
export function projectSnapId(folderReal: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < folderReal.length; i++) {
    const c = folderReal.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  const base = (folderReal.split("/").filter(Boolean).pop() || "proj")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20) || "proj";
  return `${base}-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(4, "0").slice(0, 4)}`;
}

const META_REL = (pid: string) => `snapshots/${pid}.meta.json`;
const JOURNAL_REL = (pid: string) => `snapshots/${pid}.journal.json`;
const REPO_REL = (pid: string) => `snapshots/${pid}.git`;

function gitEnv(repoDir: string, workTree: string, indexFile?: string): Record<string, string> {
  return {
    GIT_DIR: repoDir,
    GIT_WORK_TREE: workTree,
    GIT_INDEX_FILE: indexFile || `${repoDir}/c2-index`,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "C2 Snapshot",
    GIT_AUTHOR_EMAIL: "snapshot@c2.local",
    GIT_COMMITTER_NAME: "C2 Snapshot",
    GIT_COMMITTER_EMAIL: "snapshot@c2.local",
    // 快照按字节存取。Windows 上的 Git 默认开 autocrlf，会在恢复时把 LF 换成 CRLF；长路径也要自己打开
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.longpaths",
    GIT_CONFIG_VALUE_1: "true",
  };
}

let cachedHomeReal: string | null = null;

/** 防止误把根目录、主目录或 C2Refresh 自身当作快照工作区。 */
async function resolveWorkTree(folder: string): Promise<{ ok: true; real: string; dataDir: string; projectId: string } | { ok: false; error: string }> {
  const h = await native.hello();
  if (!h?.dataDir) return { ok: false, error: "原生通道不可用" };
  const [st, homeSt] = await Promise.all([
    native.stat(folder).catch(() => null),
    cachedHomeReal === null ? native.stat("~").catch(() => null) : Promise.resolve(null),
  ]);
  if (!st?.exists || st.type !== "dir") return { ok: false, error: "工作区目录不存在" };
  const real = (st.realpath || st.path).replace(/\/+$/, "") || "/";
  if (cachedHomeReal === null && homeSt) cachedHomeReal = (homeSt.realpath || homeSt.path || "").replace(/\/+$/, "");
  const homeReal = cachedHomeReal || "";
  const dataReal = h.dataDir.replace(/\/+$/, "");
  if (
    real === "/" ||
    real === "/Users" ||
    real === "/tmp" ||
    real === "/private/tmp" ||
    /^[A-Za-z]:(\/Users)?$/i.test(real) || // Windows 的 C:/ 和 C:/Users
    (homeReal && real === homeReal) ||
    real === dataReal ||
    real.startsWith(`${dataReal}/`)
  ) {
    return { ok: false, error: `目录 ${real} 不适合作为快照工作区` };
  }
  return { ok: true, real, dataDir: dataReal, projectId: projectSnapId(real) };
}

async function readMeta(dataDir: string, pid: string, folder: string): Promise<SnapshotMetaFile> {
  const txt = await native.readText(`${dataDir}/${META_REL(pid)}`, 4 * 1024 * 1024).catch(() => "");
  if (txt) {
    try {
      const parsed = JSON.parse(txt) as Partial<SnapshotMetaFile>;
      if (Array.isArray(parsed.snapshots)) {
        return {
          projectId: pid,
          folder: parsed.folder || folder,
          snapshots: parsed.snapshots,
          lastLarge: Array.isArray(parsed.lastLarge) ? parsed.lastLarge : [],
          snapsSinceGc: typeof parsed.snapsSinceGc === "number" ? parsed.snapsSinceGc : 0,
        };
      }
    } catch { /* 损坏则重建元数据视图 */ }
  }
  return { projectId: pid, folder, snapshots: [], lastLarge: [], snapsSinceGc: 0 };
}

async function writeMeta(meta: SnapshotMetaFile): Promise<void> {
  await native.writeData(META_REL(meta.projectId), JSON.stringify(meta, null, 2));
}

async function writeJournal(j: RestoreJournal): Promise<void> {
  await native.writeData(JOURNAL_REL(j.projectId), JSON.stringify(j, null, 2));
}

async function clearJournal(pid: string): Promise<void> {
  await native.call("fs.remove", { path: JOURNAL_REL(pid) }).catch(() => {});
}

export async function readInterruptedRestore(folder: string): Promise<RestoreJournal | null> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return null;
  const txt = await native.readText(`${ctx.dataDir}/${JOURNAL_REL(ctx.projectId)}`, 256 * 1024).catch(() => "");
  if (!txt) return null;
  try {
    const j = JSON.parse(txt) as RestoreJournal;
    return j && j.stage !== "done" ? j : null;
  } catch {
    return null;
  }
}

async function ensureBareRepo(dataDir: string, pid: string): Promise<string> {
  const repoDir = `${dataDir}/${REPO_REL(pid)}`;
  const headSt = await native.stat(`${repoDir}/HEAD`).catch(() => null);
  if (!headSt?.exists) {
    // 确保 snapshots 父目录存在
    await native.writeData("snapshots/.keep", "").catch(() => {});
    const init = await native.runGit(["init", "-q", "--bare", repoDir], { cwd: dataDir });
    if (init.code !== 0) {
      throw new Error(`初始化快照仓库失败：${init.stderr.trim() || `exit ${init.code}`}`);
    }
  }
  // 清理上次异常强杀残留的 index 锁（在项目串行锁内安全）
  const lockRel = `${REPO_REL(pid)}/c2-index.lock`;
  const lockSt = await native.stat(`${dataDir}/${lockRel}`).catch(() => null);
  if (lockSt?.exists) {
    await native.call("fs.remove", { path: lockRel }).catch(() => {});
  }
  return repoDir;
}

/** 数据目录所在磁盘的剩余空间；给了 repoDir 就顺便算快照仓库多大。 */
async function checkDiskAndRepoSize(dataDir: string, repoDir?: string): Promise<{ freeBytes: number; repoBytes: number }> {
  const r = await native.call<{ freeBytes: number; sizeBytes: number }>("fs.usage", { path: dataDir, ...(repoDir ? { sizeOf: repoDir } : {}) });
  return { freeBytes: r.freeBytes, repoBytes: r.sizeBytes };
}

function escapeGitExclude(rel: string): string {
  const escaped = rel.replace(/[\\*?[\]]/g, (ch) => "\\" + ch);
  return "/" + escaped;
}

/**
 * 找出工作区里超过 maxFileBytes 且未被 .gitignore 忽略的普通文件。
 * 首次建索引时全目录快扫一次；已有索引时先用 git status 找变动路径 + 上次大文件清单逐个 stat，避免拖慢增量拍摄。
 */
async function findLargeNonIgnored(
  workTree: string,
  repoDir: string,
  env: Record<string, string>,
  hasIndex: boolean,
  prevLarge: string[],
  ignoredSet: Set<string>,
  maxFileBytes: number,
  checkDeadline?: () => void,
): Promise<SkippedLargeFile[]> {
  if (!hasIndex) {
    const { files: list } = await native.call<{ files: SkippedLargeFile[] }>("fs.large", { path: workTree, minBytes: maxFileBytes });
    return list.filter((x) => !ignoredSet.has(x.path));
  }

  // 增量：只检查本次 git status 报告改动/新增的路径 + 上次已知的大文件路径
  const stRes = await native.runGit(["status", "--porcelain", "-z", "-uall"], { cwd: workTree, env, maxOutput: 4 * 1024 * 1024 });
  const candidates = new Set<string>(prevLarge);
  if (stRes.code === 0 && stRes.stdout) {
    const tokens = stRes.stdout.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok || tok.length < 4) continue;
      const xy = tok.slice(0, 2);
      const p = tok.slice(3);
      if (p) candidates.add(p);
      if (xy.includes("R") || xy.includes("C")) i++; // 跳过 rename 原路径
    }
  }
  const toCheck = [...candidates].filter((rel) => rel && !ignoredSet.has(rel) && !rel.startsWith(".git/"));
  const large: SkippedLargeFile[] = [];
  for (let i = 0; i < toCheck.length; i += 32) {
    checkDeadline?.();
    const chunk = toCheck.slice(i, i + 32);
    const stats = await Promise.all(chunk.map((rel) => native.stat(`${workTree}/${rel}`).catch(() => null)));
    for (let j = 0; j < chunk.length; j++) {
      const st = stats[j];
      if (st?.exists && st.type === "file" && !st.isLink && typeof st.size === "number" && st.size > maxFileBytes) {
        large.push({ path: chunk[j], size: st.size });
      }
    }
  }
  return large;
}

/** 写入快照仓库专用的 info/exclude（只影响快照仓库，不碰真实项目的 .gitignore / .git/info/exclude）。 */
async function writeSnapExclude(pid: string, large: SkippedLargeFile[], extraIgnored: string[] = []): Promise<void> {
  const seen = new Set<string>();
  const lines = [
    "# C2 snapshot auto-exclude (files above size limit + real repo local excludes)",
    ".git/",
  ];
  for (const x of large) {
    if (!seen.has(x.path)) { seen.add(x.path); lines.push(escapeGitExclude(x.path)); }
  }
  for (const p of extraIgnored) {
    if (!seen.has(p)) { seen.add(p); lines.push(escapeGitExclude(p)); }
  }
  await native.writeData(`${REPO_REL(pid)}/info/exclude`, lines.join("\n") + "\n");
}

/** 检测两个相对路径是否完全重合或存在文件/目录父子替换冲突。 */
function pathsConflict(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** 检测目标快照树将要写回的路径与当前未入快照的超限大文件/被忽略路径之间是否存在覆盖冲突。 */
async function findProtectedConflicts(
  workTree: string,
  env: Record<string, string>,
  targetTree: string,
  skippedLarge: SkippedLargeFile[],
  ignoredList: string[],
): Promise<ProtectedConflict[]> {
  if (!skippedLarge.length && !ignoredList.length) return [];
  const lsRes = await native.runGit(["ls-tree", "-r", "-z", "--name-only", targetTree], {
    cwd: workTree,
    env,
    maxOutput: 8 * 1024 * 1024,
  });
  if (lsRes.code !== 0 || !lsRes.stdout) return [];
  const targetPaths = lsRes.stdout.split("\0").filter(Boolean);
  const conflicts: ProtectedConflict[] = [];
  const seen = new Set<string>();

  for (const tp of targetPaths) {
    for (const lg of skippedLarge) {
      if (pathsConflict(tp, lg.path)) {
        const key = `large:${tp}:${lg.path}`;
        if (!seen.has(key)) {
          seen.add(key);
          conflicts.push({ path: tp, protectedPath: lg.path, reason: "large" });
        }
      }
    }
    for (const ig of ignoredList) {
      if (pathsConflict(tp, ig)) {
        const key = `ignored:${tp}:${ig}`;
        if (!seen.has(key)) {
          seen.add(key);
          conflicts.push({ path: tp, protectedPath: ig, reason: "ignored" });
        }
      }
    }
  }
  return conflicts;
}

/** 计算当前工作区的快照树（不创建 ref，供拍快照和预览 diff 共用）。 */
async function captureWorktree(
  workTree: string,
  repoDir: string,
  pid: string,
  prevLarge: string[],
  maxFileBytes: number,
  indexPath?: string,
  checkDeadline?: () => void,
): Promise<{
  tree: string;
  fileCount: number;
  skippedLarge: SkippedLargeFile[];
  ignoredList: string[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
}> {
  const idx = indexPath || `${repoDir}/c2-index`;
  const env = gitEnv(repoDir, workTree, idx);
  // 先并行检查索引、真实 .git 目录，并清空快照自用 exclude
  const [idxSt, realGitDot] = await Promise.all([
    native.stat(idx).catch(() => null),
    native.stat(`${workTree}/.git`).catch(() => null),
    writeSnapExclude(pid, [], []),
  ]);
  const hasIndex = !!idxSt?.exists;
  checkDeadline?.();

  // 若工作区本身是 Git 仓库，并行读取快照与真实仓库的 --exclude-standard，把仅在真实仓库本地排除的文件同步到快照 exclude
  const [ignRes, realIgn] = await Promise.all([
    native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], { cwd: workTree, env, maxOutput: 4 * 1024 * 1024 }),
    realGitDot?.exists
      ? native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], { cwd: workTree, env: { GIT_OPTIONAL_LOCKS: "0" }, maxOutput: 4 * 1024 * 1024 })
      : Promise.resolve(null),
  ]);
  const snapIgnored = ignRes.code === 0 && ignRes.stdout ? ignRes.stdout.split("\0").filter(Boolean) : [];
  let realLocalOnlyIgnored: string[] = [];
  const ignoredSet = new Set<string>(snapIgnored);
  if (realIgn && realIgn.code === 0 && realIgn.stdout) {
    for (const p of realIgn.stdout.split("\0").filter(Boolean)) {
      if (!ignoredSet.has(p)) {
        ignoredSet.add(p);
        realLocalOnlyIgnored.push(p);
      }
    }
  }
  const ignoredList = [...ignoredSet];

  checkDeadline?.();
  const skippedLarge = await findLargeNonIgnored(workTree, repoDir, env, hasIndex, prevLarge, ignoredSet, maxFileBytes, checkDeadline);
  checkDeadline?.();
  await writeSnapExclude(pid, skippedLarge, realLocalOnlyIgnored);

  // 如果之前已跟踪的小文件后来变大超过上限，或后来被加入 .git/info/exclude，仅从快照 index 移除（不动工作区文件）
  const toEvict = [...skippedLarge.map((x) => x.path), ...realLocalOnlyIgnored];
  if (toEvict.length && hasIndex) {
    for (let i = 0; i < toEvict.length; i += 200) {
      checkDeadline?.();
      await native.runGit(["rm", "--cached", "--ignore-unmatch", "-f", "--", ...toEvict.slice(i, i + 200)], { cwd: workTree, env });
    }
  }

  checkDeadline?.();
  const addRes = await native.runGit(["add", "-A", "."], { cwd: workTree, env, timeoutMs: 120_000 });
  checkDeadline?.();
  if (addRes.code !== 0) {
    throw new Error(`写入快照索引失败：${addRes.stderr.trim() || `exit ${addRes.code}`}`);
  }
  const treeRes = await native.runGit(["write-tree"], { cwd: workTree, env });
  if (treeRes.code !== 0 || !treeRes.stdout.trim()) {
    throw new Error(`生成快照树失败：${treeRes.stderr.trim() || `exit ${treeRes.code}`}`);
  }
  const tree = treeRes.stdout.trim();
  checkDeadline?.();
  const lsRes = await native.runGit(["ls-files", "-z"], { cwd: workTree, env, maxOutput: 8 * 1024 * 1024 });
  const fileCount = lsRes.code === 0 && lsRes.stdout ? lsRes.stdout.split("\0").filter(Boolean).length : 0;

  return {
    tree,
    fileCount,
    skippedLarge,
    ignoredList,
    skippedIgnoredCount: ignoredList.length,
    skippedIgnoredSample: ignoredList.slice(0, 8),
  };
}

async function createSnapshotRef(
  workTree: string,
  repoDir: string,
  snapId: string,
  tree: string,
  msg: string,
): Promise<string> {
  const env = gitEnv(repoDir, workTree);
  const ct = await native.runGit(["commit-tree", tree, "-m", msg], { cwd: workTree, env });
  if (ct.code !== 0 || !ct.stdout.trim()) {
    throw new Error(`创建快照提交失败：${ct.stderr.trim() || `exit ${ct.code}`}`);
  }
  const commit = ct.stdout.trim();
  const ur = await native.runGit(["update-ref", `refs/c2/snaps/${snapId}`, commit], { cwd: workTree, env });
  if (ur.code !== 0) {
    throw new Error(`记录快照引用失败：${ur.stderr.trim() || `exit ${ur.code}`}`);
  }
  return commit;
}

/** 按数量与仓库体积上限淘汰最旧快照并执行 git gc。 */
export async function pruneSnapshots(
  folder: string,
  opts: { maxSnapshots?: number; maxRepoBytes?: number; forceGc?: boolean } = {},
): Promise<{ removedIds: string[]; ranGc: boolean; repoBytesAfter: number }> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return { removedIds: [], ranGc: false, repoBytesAfter: 0 };
  return withSnapLock(ctx.projectId, () => pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, opts));
}

async function pruneUnlocked(
  workTree: string,
  dataDir: string,
  pid: string,
  opts: { maxSnapshots?: number; maxRepoBytes?: number; forceGc?: boolean } = {},
): Promise<{ removedIds: string[]; ranGc: boolean; repoBytesAfter: number }> {
  const maxSnapshots = opts.maxSnapshots ?? DEFAULT_MAX_SNAPSHOTS;
  const maxRepoBytes = opts.maxRepoBytes ?? DEFAULT_MAX_REPO_BYTES;
  const repoDir = `${dataDir}/${REPO_REL(pid)}`;
  const meta = await readMeta(dataDir, pid, workTree);
  const env = gitEnv(repoDir, workTree);

  const journal = await readInterruptedRestore(workTree);
  const protectedIds = new Set<string>();
  if (journal?.targetId) protectedIds.add(journal.targetId);
  if (journal?.preRestoreId) protectedIds.add(journal.preRestoreId);
  // 永远保留最新 3 张快照
  for (const rec of meta.snapshots.slice(-3)) protectedIds.add(rec.id);

  const removedIds: string[] = [];
  const dropOldest = async (): Promise<boolean> => {
    const idx = meta.snapshots.findIndex((s) => !protectedIds.has(s.id));
    if (idx < 0) return false;
    const [victim] = meta.snapshots.splice(idx, 1);
    await native.runGit(["update-ref", "-d", `refs/c2/snaps/${victim.id}`], { cwd: workTree, env }).catch(() => {});
    await native.runGit(["update-ref", "-d", `refs/c2/snaps/${victim.id}-after`], { cwd: workTree, env }).catch(() => {});
    removedIds.push(victim.id);
    return true;
  };

  while (meta.snapshots.length > maxSnapshots) {
    if (!await dropOldest()) break;
  }

  let { repoBytes } = await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ freeBytes: 0, repoBytes: 0 }));
  let ranGc = false;

  if (repoBytes > maxRepoBytes) {
    // 先删最旧快照直到低于上限或只剩受保护的
    while (repoBytes > maxRepoBytes && meta.snapshots.length > 3) {
      if (!await dropOldest()) break;
      // 每删一批跑一次 gc 以准确衡量真实体积
      if (removedIds.length % 5 === 1 || meta.snapshots.length <= 4) {
        await native.runGit(["gc", "--prune=now", "--quiet"], { cwd: workTree, env, timeoutMs: 120_000 }).catch(() => {});
        ranGc = true;
        repoBytes = (await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ repoBytes: 0 }))).repoBytes;
      }
    }
  }

  if ((removedIds.length > 0 || opts.forceGc || meta.snapsSinceGc >= 20) && !ranGc) {
    await native.runGit(["gc", "--prune=now", "--quiet"], { cwd: workTree, env, timeoutMs: 120_000 }).catch(() => {});
    ranGc = true;
    repoBytes = (await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ repoBytes: 0 }))).repoBytes;
  }

  if (ranGc) meta.snapsSinceGc = 0;
  if (removedIds.length > 0 || ranGc) await writeMeta(meta);
  return { removedIds, ranGc, repoBytesAfter: repoBytes };
}

/**
 * 给工作区拍一张快照（每次发消息前调用，或恢复前备份当前现场）。
 * 磁盘空间不足时直接报错返回，不破坏仓库。
 */
export async function takeSnapshot(folder: string, opts: SnapshotOptions = {}): Promise<SnapshotRecord> {
  if (opts.maxWaitMs === undefined) return captureSnapshot(folder, opts);
  const waitMs = opts.maxWaitMs;
  const deadline = performance.now() + waitMs;
  const timeoutError = new Error("工作区快照超时");
  const checkDeadline = () => {
    if (performance.now() >= deadline) throw timeoutError;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeoutError), waitMs); });
  try {
    return await Promise.race([captureSnapshot(folder, opts, checkDeadline), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function captureSnapshot(folder: string, opts: SnapshotOptions, checkDeadline?: () => void): Promise<SnapshotRecord> {
  const ctx = await resolveWorkTree(folder);
  checkDeadline?.();
  if (!ctx.ok) throw new Error(ctx.error);
  const minFreeBytes = opts.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  return withSnapLock(ctx.projectId, async () => {
    // 超时后仍持有项目锁，等正在执行的 Git 操作结束再让下一次快照使用索引。
    checkDeadline?.();
    const t0 = performance.now();
    const { freeBytes } = await checkDiskAndRepoSize(ctx.dataDir);
    if (freeBytes < minFreeBytes) {
      const mb = Math.floor(freeBytes / (1024 * 1024));
      const needMb = Math.ceil(minFreeBytes / (1024 * 1024));
      throw new Error(`磁盘空间不足：剩余 ${mb} MB，低于安全阈值 ${needMb} MB，已取消快照`);
    }

    checkDeadline?.();
    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    checkDeadline?.();
    const cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, maxFileBytes, undefined, checkDeadline);
    checkDeadline?.();
    const atMs = opts.atMs ?? Date.now();
    const id = `snap-${atMs}-${Math.random().toString(36).slice(2, 7)}`;
    const kind = opts.kind ?? "turn";
    const commit = await createSnapshotRef(ctx.real, repoDir, id, cap.tree, `c2 ${kind} ${opts.session || "new"}`);
    const ms = Math.round(performance.now() - t0);

    const rec: SnapshotRecord = {
      id,
      projectId: ctx.projectId,
      folder: ctx.real,
      session: opts.session ?? null,
      atMs,
      turnMark: opts.turnMark ?? null,
      kind,
      tree: cap.tree,
      commit,
      fileCount: cap.fileCount,
      skippedLarge: cap.skippedLarge,
      skippedIgnoredCount: cap.skippedIgnoredCount,
      skippedIgnoredSample: cap.skippedIgnoredSample,
      ms,
      maxFileBytes,
      label: opts.label ? opts.label.slice(0, 60) : undefined,
    };

    let published = false;
    try {
      checkDeadline?.();
      await writeMeta({
        ...meta,
        snapshots: [...meta.snapshots, rec],
        lastLarge: cap.skippedLarge.map((x) => x.path),
        snapsSinceGc: meta.snapsSinceGc + 1,
      });
      published = true;
      checkDeadline?.();
    } catch (error) {
      // 元数据写入若赶上期限，仍在项目锁内撤下本轮记录再清理 ref。
      if (published) await writeMeta(meta);
      await native.runGit(["update-ref", "-d", `refs/c2/snaps/${id}`], { cwd: ctx.real, env: gitEnv(repoDir, ctx.real) }).catch(() => {});
      throw error;
    }

    if (!opts.skipPrune && !opts.backgroundPrune) {
      await pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, {
        maxSnapshots: opts.maxSnapshots,
        maxRepoBytes: opts.maxRepoBytes,
      }).catch(() => {});
    }
    return rec;
  }).then((rec) => {
    if (!opts.skipPrune && opts.backgroundPrune) {
      void withSnapLock(ctx.projectId, () => pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, {
        maxSnapshots: opts.maxSnapshots,
        maxRepoBytes: opts.maxRepoBytes,
      })).catch(() => {});
    }
    return rec;
  });
}

/** 按精确 snapshotId 将新对话 / 重来分支首轮拍下的快照绑定到正式 sessionId。 */
export async function bindSnapshotById(folder: string, snapId: string, sessionId: string): Promise<boolean> {
  if (!folder || !snapId || !sessionId) return false;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return false;
  return withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const rec = meta.snapshots.find((s) => s.id === snapId);
    if (!rec) return false;
    rec.session = sessionId;
    await writeMeta(meta);
    return true;
  });
}

/** 新对话发出后拿到了正式 sessionId，将最近一张未绑定会话的快照关联到该会话（兼容兜底）。 */
export async function bindPendingSnapshot(folder: string, sessionId: string): Promise<void> {
  if (!folder || !sessionId) return;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return;
  await withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const now = Date.now();
    for (let i = meta.snapshots.length - 1; i >= 0; i--) {
      const s = meta.snapshots[i];
      if (s.kind === "turn" && s.session === null && now - s.atMs < 120_000) {
        s.session = sessionId;
        await writeMeta(meta);
        return;
      }
    }
  });
}

/**
 * 一轮对话结束（running -> false）时记录该轮末工作区树，
 * 以便恢复预览时精准识别你在对话停下之后「手动改过的文件」。
 */
export async function markTurnEnd(folder: string, sessionId: string | null, snapId?: string): Promise<string | null> {
  if (!folder || !sessionId) return null;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return null;
  return withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    let target: SnapshotRecord | null = null;
    for (let i = meta.snapshots.length - 1; i >= 0; i--) {
      if (meta.snapshots[i].session === sessionId && meta.snapshots[i].kind === "turn" && (!snapId || meta.snapshots[i].id === snapId)) {
        target = meta.snapshots[i];
        break;
      }
    }
    if (!target || target.afterTurnTree) return null;
    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, target.maxFileBytes || DEFAULT_MAX_FILE_BYTES);
    // 用单独 ref 钉住 afterTurnTree，防止 gc 回收
    const commit = await createSnapshotRef(ctx.real, repoDir, `${target.id}-after`, cap.tree, `c2 after-turn ${sessionId}`);
    void commit;
    target.afterTurnTree = cap.tree;
    target.afterTurnAtMs = Date.now();
    await writeMeta(meta);
    return cap.tree;
  });
}

/** 列出指定项目的全部快照（按时间升序）。 */
export async function listSnapshots(folder: string): Promise<SnapshotRecord[]> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return [];
  const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
  return meta.snapshots;
}

/**
 * 为「从这里重来」查找最匹配的轮次快照：
 * 仅在同会话、合理时间窗口（atMs 前 30 秒至后 15 秒）内匹配，绝不把缺失快照的轮次静默指到遥远的旧快照。
 */
export async function findSnapshotForRewind(
  folder: string,
  session: string,
  atMs: number,
  turnMark?: string | null,
): Promise<SnapshotRecord | null> {
  const list = await listSnapshots(folder);
  if (!list.length) return null;
  const turns = list.filter((s) => s.kind === "turn" && s.session === session);
  if (!turns.length) return null;
  if (turnMark) {
    const exact = turns.find((s) => s.turnMark && s.turnMark === turnMark);
    if (exact) return exact;
  }
  const inWindow = turns.filter((s) => s.atMs >= atMs - 30_000 && s.atMs <= atMs + 15_000);
  if (!inWindow.length) return null;
  // 窗口内优先选不晚于 atMs + 5s 的最近一张，否则选时间绝对差最小的一张
  const before = inWindow.filter((s) => s.atMs <= atMs + 5000);
  if (before.length) return before[before.length - 1];
  return inWindow.reduce((best, s) => (Math.abs(s.atMs - atMs) < Math.abs(best.atMs - atMs) ? s : best));
}

/** 解析 git diff --name-status -M -z 输出。 */
function parseDiffNameStatusZ(out: string): { status: "M" | "A" | "D" | "R"; path: string; oldPath?: string }[] {
  if (!out) return [];
  const parts = out.split("\0");
  const items: { status: "M" | "A" | "D" | "R"; path: string; oldPath?: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    const ch = code[0];
    if (ch === "R" || ch === "C") {
      const oldPath = parts[++i];
      const newPath = parts[++i];
      if (oldPath && newPath) items.push({ status: "R", oldPath, path: newPath });
    } else if (ch === "M" || ch === "A" || ch === "D" || ch === "T") {
      const p = parts[++i];
      if (p) items.push({ status: ch === "T" ? "M" : ch, path: p });
    } else {
      i++;
    }
  }
  return items;
}

/**
 * 恢复前预览：计算目标快照到当前工作区的精确 diff（支持增/删/改/改名），
 * 并结合轮末树与活动记录单独标出「用户手动改过的文件」。
 */
export async function previewRestore(
  folder: string,
  targetId: string,
  opts: {
    claudeTouchedPaths?: string[];
    otherSessionPaths?: string[];
    maxFileBytes?: number;
  } = {},
): Promise<RestorePreview> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) throw new Error(ctx.error);
  return withSnapLock(ctx.projectId, async () => {
    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const target = meta.snapshots.find((s) => s.id === targetId);
    if (!target) throw new Error(`找不到快照 ${targetId}`);

    const maxFileBytes = opts.maxFileBytes ?? target.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, maxFileBytes);
    const env = gitEnv(repoDir, ctx.real);

    const diffRes = await native.runGit(
      ["diff", "--name-status", "-M", "-z", target.tree, cap.tree],
      { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
    );
    if (diffRes.code !== 0) {
      throw new Error(`计算恢复差异失败：${diffRes.stderr.trim() || `exit ${diffRes.code}`}`);
    }
    const rawDiffs = parseDiffNameStatusZ(diffRes.stdout);

    // 识别「手动改过的文件」：
    // 1. 优先用最近一轮结束时记录的 afterTurnTree 对比当前工作区，差异里的文件必为对话停下后手动/外部改过
    const manualSet = new Set<string>();
    const afterCandidates = meta.snapshots
      .filter((s) => s.afterTurnTree && s.atMs >= target.atMs)
      .sort((a, b) => (b.afterTurnAtMs || 0) - (a.afterTurnAtMs || 0));
    const latestAfter = afterCandidates[0]?.afterTurnTree;
    if (latestAfter) {
      const mRes = await native.runGit(
        ["diff", "--name-status", "-M", "-z", latestAfter, cap.tree],
        { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
      );
      if (mRes.code === 0) {
        for (const item of parseDiffNameStatusZ(mRes.stdout)) {
          manualSet.add(item.path);
          if (item.oldPath) manualSet.add(item.oldPath);
        }
      }
    } else if (opts.claudeTouchedPaths) {
      // 如果还没有 afterTurnTree，则把未出现在 Claude 活动记录里的改动标记为可能手动/脚本改动
      const claudeSet = new Set(opts.claudeTouchedPaths);
      for (const item of rawDiffs) {
        if (!claudeSet.has(item.path) && (!item.oldPath || !claudeSet.has(item.oldPath))) {
          manualSet.add(item.path);
        }
      }
    }

    const otherSet = new Set(opts.otherSessionPaths || []);
    const diffs: RestoreDiffItem[] = rawDiffs.map((d) => ({
      ...d,
      manual: manualSet.has(d.path) || (!!d.oldPath && manualSet.has(d.oldPath)),
      otherSession: otherSet.has(d.path) || (!!d.oldPath && otherSet.has(d.oldPath)),
    }));
    const protectedConflicts = await findProtectedConflicts(ctx.real, env, target.tree, cap.skippedLarge, cap.ignoredList);

    return {
      target,
      currentTree: cap.tree,
      diffs,
      manualCount: diffs.filter((d) => d.manual).length,
      otherSessionCount: diffs.filter((d) => d.otherSession).length,
      protectedConflicts,
      skippedLarge: cap.skippedLarge,
      skippedIgnoredCount: cap.skippedIgnoredCount,
      skippedIgnoredSample: cap.skippedIgnoredSample,
    };
  });
}

/**
 * 执行恢复到指定快照：
 * 1. 磁盘空间预检（不足立即停止，不动工作区）
 * 2. 给当前现场拍一张 pre-restore 备份快照（可撤回）
 * 3. git read-tree + git checkout-index -a -f 写回目标树全部文件/权限/符号链接
 * 4. 精准删除目标树之后新增的非忽略文件并清理空父目录（不动 .gitignore 忽略文件与真实 .git）
 * 任意一步失败都停在对应 stage 并返回明确原因；若中途中断，重新调用本函数即可幂等完成恢复。
 */
export async function restoreToSnapshot(
  folder: string,
  targetId: string,
  opts: RestoreOptions = {},
): Promise<RestoreResult> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return { ok: false, stage: "disk-check", targetId, error: ctx.error };
  const minFreeBytes = opts.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;

  return withSnapLock(ctx.projectId, async () => {
    // Step 1: 磁盘空间预检
    let freeBytes = 0;
    try {
      freeBytes = (await checkDiskAndRepoSize(ctx.dataDir)).freeBytes;
    } catch (e: any) {
      return { ok: false, stage: "disk-check", targetId, error: e?.message || String(e) };
    }
    if (freeBytes < minFreeBytes) {
      const mb = Math.floor(freeBytes / (1024 * 1024));
      const needMb = Math.ceil(minFreeBytes / (1024 * 1024));
      return {
        ok: false,
        stage: "disk-check",
        targetId,
        error: `磁盘空间不足：剩余 ${mb} MB，低于安全阈值 ${needMb} MB，未修改任何工作区文件`,
      };
    }

    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const target = meta.snapshots.find((s) => s.id === targetId);
    if (!target) {
      return { ok: false, stage: "disk-check", targetId, error: `找不到目标快照 ${targetId}` };
    }

    const maxFileBytes = opts.maxFileBytes ?? target.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const env = gitEnv(repoDir, ctx.real);

    // Step 2: 捕捉当前实时工作区树，先校验确认框之后现场是否变化、以及是否与未入备份的超限/忽略路径冲突
    let cap: Awaited<ReturnType<typeof captureWorktree>>;
    const t0 = performance.now();
    try {
      cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, maxFileBytes);
    } catch (e: any) {
      return { ok: false, stage: "backup-current", targetId, error: `扫描当前现场失败：${e?.message || String(e)}` };
    }
    const currentTree = cap.tree;

    if (opts.expectedCurrentTree && currentTree !== opts.expectedCurrentTree) {
      return {
        ok: false,
        stage: "stale-preview",
        targetId,
        stalePreview: true,
        error: "确认期间工作区又发生了新的文件变化，已中止恢复；请重新预览最新差异后再确认",
      };
    }

    const conflicts = await findProtectedConflicts(ctx.real, env, target.tree, cap.skippedLarge, cap.ignoredList);
    if (conflicts.length) {
      const sample = conflicts
        .slice(0, 5)
        .map((c) => `${c.protectedPath}（${c.reason === "large" ? "当前已超体积上限未入备份" : "当前被忽略未入备份"}，与目标路径 ${c.path} 冲突）`)
        .join("；");
      return {
        ok: false,
        stage: "conflict-check",
        targetId,
        conflicts,
        error: `已阻止恢复：目标快照将覆盖未进入备份的受保护文件：${sample}。请先手动备份或移走这些文件后再恢复`,
      };
    }

    const journal: RestoreJournal = {
      projectId: ctx.projectId,
      folder: ctx.real,
      targetId: target.id,
      targetTree: target.tree,
      stage: "backup-current",
      startedAt: Date.now(),
    };
    await writeJournal(journal);

    // Step 3: 持久化当前现场为 pre-restore 备份快照（可撤回）
    let preRestoreId: string | undefined;
    try {
      const now = Date.now();
      preRestoreId = `pre-${now}-${Math.random().toString(36).slice(2, 7)}`;
      const commit = await createSnapshotRef(ctx.real, repoDir, preRestoreId, cap.tree, `c2 pre-restore before ${target.id}`);
      const rec: SnapshotRecord = {
        id: preRestoreId,
        projectId: ctx.projectId,
        folder: ctx.real,
        session: target.session,
        atMs: now,
        kind: "pre-restore",
        tree: cap.tree,
        commit,
        fileCount: cap.fileCount,
        skippedLarge: cap.skippedLarge,
        skippedIgnoredCount: cap.skippedIgnoredCount,
        skippedIgnoredSample: cap.skippedIgnoredSample,
        ms: Math.round(performance.now() - t0),
        maxFileBytes,
        label: `恢复前现场备份（目标 ${target.id}）`,
      };
      meta.snapshots.push(rec);
      meta.lastLarge = cap.skippedLarge.map((x) => x.path);
      await writeMeta(meta);

      journal.preRestoreId = preRestoreId;
      journal.preRestoreTree = currentTree;
      journal.stage = "checkout";
      await writeJournal(journal);
    } catch (e: any) {
      return { ok: false, stage: "backup-current", targetId, error: `备份当前现场失败：${e?.message || String(e)}` };
    }

    if (opts.interruptAfterStage === "backup-current") {
      return { ok: false, stage: "backup-current", targetId, preRestoreId, error: "恢复在备份后中断（测试模拟）" };
    }

    // 先算目标树相比当前树多出来的非忽略文件（恢复时应删除）
    const addedRes = await native.runGit(
      ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", target.tree, currentTree],
      { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
    );
    if (addedRes.code !== 0) {
      return { ok: false, stage: "checkout", targetId, preRestoreId, error: `计算新增文件清单失败：${addedRes.stderr.trim()}` };
    }
    const addedFiles = addedRes.stdout ? addedRes.stdout.split("\0").filter(Boolean) : [];

    // 算将写回的文件数用于报告
    const changedRes = await native.runGit(
      ["diff", "--name-only", "--no-renames", "--diff-filter=MDT", "-z", target.tree, currentTree],
      { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
    );
    const restoredCount = changedRes.code === 0 && changedRes.stdout ? changedRes.stdout.split("\0").filter(Boolean).length : 0;

    // Step 3: 先 read-tree 目标树，再按需清理快照后新增的非忽略文件（并清理空父目录，避免文件改名成同名目录阻塞 checkout），
    // 最后 checkout-index -a -f 写回目标树全部文件、权限和符号链接。
    try {
      const rt = await native.runGit(["read-tree", target.tree], { cwd: ctx.real, env });
      if (rt.code !== 0) throw new Error(rt.stderr.trim() || `read-tree exit ${rt.code}`);
      if (opts.interruptAfterStage === "checkout") {
        // 测试模拟：先把目标树写回（尚未删新增文件）就中断，验证再次恢复能彻底清理残留新增文件
        const coPart = await native.runGit(["checkout-index", "-a", "-f"], { cwd: ctx.real, env, timeoutMs: 120_000 });
        if (coPart.code !== 0) throw new Error(coPart.stderr.trim() || `checkout-index exit ${coPart.code}`);
        journal.stage = "clean-added";
        await writeJournal(journal);
        return {
          ok: false,
          stage: "checkout",
          targetId,
          preRestoreId,
          error: "恢复在写回后、清理新增文件前中断（测试模拟，再次执行恢复可回到目标状态）",
        };
      }
      if (addedFiles.length) {
        journal.stage = "clean-added";
        await writeJournal(journal);
        for (let i = 0; i < addedFiles.length; i += 100) {
          const batch = addedFiles.slice(i, i + 100); // Windows 一条命令最长 32767 字符
          const cl = await native.runGit(["clean", "-f", "--", ...batch], { cwd: ctx.real, env, timeoutMs: 60_000 });
          if (cl.code !== 0) throw new Error(cl.stderr.trim() || `git clean exit ${cl.code}`);
        }
        await native.call("fs.pruneDirs", { path: ctx.real, files: addedFiles }).catch(() => {});
      }
      journal.stage = "checkout";
      await writeJournal(journal);
      const co = await native.runGit(["checkout-index", "-a", "-f"], { cwd: ctx.real, env, timeoutMs: 120_000 });
      if (co.code !== 0) throw new Error(co.stderr.trim() || `checkout-index exit ${co.code}`);
      journal.stage = "done";
      await clearJournal(ctx.projectId);
    } catch (e: any) {
      const stage = journal.stage === "clean-added" ? "clean-added" : "checkout";
      return {
        ok: false,
        stage,
        targetId,
        preRestoreId,
        restoredCount,
        error: `${stage === "clean-added" ? "清理新增文件失败" : "写回目标快照文件失败"}：${e?.message || String(e)}（再次执行恢复可继续完成）`,
      };
    }

    return {
      ok: true,
      stage: "done",
      targetId,
      preRestoreId,
      restoredCount,
      removedCount: addedFiles.length,
    };
  });
}

/** 将快照跳过信息（被忽略文件 + 超限大文件）格式化为简短可读说明。 */
export function formatSnapshotSkipSummary(s: Pick<SnapshotRecord, "skippedLarge" | "skippedIgnoredCount" | "skippedIgnoredSample">): string {
  const parts: string[] = [];
  if (s.skippedIgnoredCount > 0) {
    const sample = s.skippedIgnoredSample.slice(0, 3).join("、");
    parts.push(`跳过 ${s.skippedIgnoredCount} 个被忽略文件${sample ? `（如 ${sample}）` : ""}`);
  }
  if (s.skippedLarge.length > 0) {
    const sample = s.skippedLarge
      .slice(0, 3)
      .map((f) => `${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`)
      .join("、");
    parts.push(`跳过 ${s.skippedLarge.length} 个超过上限的大文件：${sample}`);
  }
  return parts.join("；");
}

/** 将恢复预览 Diff 格式化为确认框正文。 */
export function formatRestoreConfirmBody(preview: RestorePreview): string {
  const lines: string[] = [];
  if (preview.protectedConflicts.length > 0) {
    lines.push(`⛔ 检测到 ${preview.protectedConflicts.length} 项受保护文件冲突（当前已超限或被忽略、未进入备份），无法直接覆盖：`);
    for (const c of preview.protectedConflicts.slice(0, 6)) {
      lines.push(`• ${c.protectedPath}（${c.reason === "large" ? "超限大文件" : "被忽略文件"}，与快照内 ${c.path} 冲突）`);
    }
    lines.push("请先手动备份或移走上述文件后再尝试恢复。\n");
  }
  if (!preview.diffs.length) {
    lines.push("当前工作区与该轮次快照完全一致，没有需要恢复的文件差异。");
  } else {
    lines.push(`恢复前会先备份当前现场，共涉及 ${preview.diffs.length} 项文件变化：`);
    if (preview.manualCount > 0) {
      lines.push(`⚠ 其中 ${preview.manualCount} 项在你停下对话后被手动修改过，恢复将会覆盖这些改动！`);
    }
    if (preview.otherSessionCount > 0) {
      lines.push(`⚠ 其中 ${preview.otherSessionCount} 项同时被当前目录里的其他会话改过。`);
    }
    const labelOf = (d: RestoreDiffItem) => {
      const tag = d.status === "A" ? "将删除(新增)" : d.status === "D" ? "将恢复(已删)" : d.status === "R" ? "将改回原名" : "将还原(修改)";
      const name = d.status === "R" && d.oldPath ? `${d.path} → ${d.oldPath}` : d.path;
      const flags = [d.manual ? "⚠ 手动修改" : "", d.otherSession ? "其他会话改过" : ""].filter(Boolean);
      return `• [${tag}] ${name}${flags.length ? `（${flags.join("，")}）` : ""}`;
    };
    for (const d of preview.diffs.slice(0, 15)) lines.push(labelOf(d));
    if (preview.diffs.length > 15) lines.push(`… 其余 ${preview.diffs.length - 15} 项`);
  }
  const skipInfo = formatSnapshotSkipSummary(preview);
  if (skipInfo) lines.push(`\n快照未包含：${skipInfo}（恢复不会改动这些文件）`);
  return lines.join("\n");
}
