import { chat, conv, got, list, push } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { useC2 } from "../../src/store";
import { cloudList } from "../../src/cloud/files";
import { cloudTermLive, endCloudTerm, openCloudTerm } from "../../src/cloud/term";
import { addUpload, dropUpload, useUploads } from "../../src/cloud/upload";

const state = useC2.getState;
const reply = (kind: string, body: object) => chat({ t: "event", kind, text: JSON.stringify(body) });

afterEach(async () => {
  state().closeSplit();
  for (const u of useUploads.getState().list) dropUpload(u.id);
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
  await push("c2ly-status", "online");
});

test("switching accounts closes cloud panes and cancels requests from the previous account", async () => {
  await list(conv("shared"));
  state().openSplit("shared");
  useC2.setState({ awaitingSessions: { shared: true }, unreadSessions: { shared: true } });
  const term = openCloudTerm("shared", false);
  const files = cloudList("old-project").then(() => "listed", () => "cancelled");
  await vi.waitFor(() => expect(got("file_list")).toHaveLength(1));
  const request = got("file_list")[0];
  try {
    await state().switchAccount("c2");
    await vi.waitFor(() => expect(state().prefs.active).toBe("c2"));
    await push("c2ly-status", "online");
    await reply("file_list", { id: request.id, entries: [{ name: "old-file" }] });
    expect(await files).toBe("cancelled");
    expect(state()).toMatchObject({ splitSession: null, awaitingSessions: {}, unreadSessions: {} });
    expect(cloudTermLive(term)).toBe(false);
    expect(got("term_close")).toHaveLength(0);
  } finally {
    endCloudTerm(term);
  }
});

test("cancelling a blocked upload immediately lets the next file start", async () => {
  const first = await addUpload("panel", { file: new File(["first"], "first.txt") }, true);
  const second = await addUpload("panel", { file: new File(["second"], "second.txt") }, true);
  await vi.waitFor(() => expect(got("file_put").map((m) => m.id)).toEqual([first]));
  dropUpload(first!);
  try {
    await vi.waitFor(() => expect(got("file_put").map((m) => m.id)).toEqual([first, second]));
    expect(got("file_cancel").map((m) => m.id)).toEqual([first]);
  } finally {
    // Free the old request on the unfixed code too, so the red run can exit promptly.
    await reply("file_done", { id: first });
    await reply("file_done", { id: second });
  }
});

test("the same conversation id in the new account does not paint the old account's history", async () => {
  await list(conv("equal-id"));
  state().open("equal-id");
  await chat({ t: "history", session: "equal-id", more: false, events: [{ id: 1, kind: "user", at: 1, text: "旧账号消息" }] });
  expect(state().items.some((item) => item.k === "user")).toBe(true);
  await state().switchAccount("c2");
  await list(conv("equal-id"));
  state().open("equal-id");
  expect(state().items.some((item) => item.k === "user")).toBe(false);
});
