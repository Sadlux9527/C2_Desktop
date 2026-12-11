// 项目资料：文件在假硬盘上。
import "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { switchTo } from "../../src/core/conn";
import { addSource, getProject, readNotes, refreshSources, searchBlocks, writeNotes } from "../../src/project/store";
import { useC2 } from "../../src/store";
import { fake } from "./mount";
import { disk, put, useDisk } from "./disk";

beforeEach(() => useDisk({
  "fs.write": ({ path, text }: any) => { put("/data/" + path, text); return { path, length: text.length }; },
  "fs.stat": ({ path }: any) => {
    const f = disk.get(path);
    if (f) return { path, realpath: path, exists: true, type: "file", size: f.bytes.length, mtimeMs: f.mtime };
    return { path, realpath: path, exists: path === "/work", type: "dir" };
  },
}));
afterEach(() => { delete fake.on.native; });

test("换了账号，同一个文件夹的约定还在", async () => {
  await writeNotes("/work", "用两个空格缩进");
  await switchTo("c2");
  await expect.poll(() => useC2.getState().prefs.active).toBe("c2");
  const p = await getProject("/work");
  expect(p && await readNotes(p.id)).toBe("用两个空格缩进");
  await switchTo("c1");
  await expect.poll(() => useC2.getState().prefs.active).toBe("c1");
});

test("资料的原文件没了：不再搜到它", async () => {
  put("/work/报价.md", "# 报价\n\n含税单价三十二元");
  await addSource("/work", "/work/报价.md");
  expect(await searchBlocks("/work", "含税单价")).toHaveLength(1);
  disk.delete("/work/报价.md");
  await refreshSources((await getProject("/work"))!.id);
  expect(await searchBlocks("/work", "含税单价")).toEqual([]);
});
