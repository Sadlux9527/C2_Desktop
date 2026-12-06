import { conv, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { useC2 } from "../../src/store";
import { Header } from "../../src/components/Header";
import { fetchPrInfo, type PrInfo } from "../../src/devflow";

vi.mock("../../src/devflow", async (load) => {
  const actual = await load<typeof import("../../src/devflow")>();
  return { ...actual, fetchPrInfo: vi.fn() };
});

const info = (number: number): PrInfo => ({number,title:`PR ${number}`,url:"",state:"OPEN",checks:[],summary:"none",fetchedAt:Date.now()});

test("switching folders discards stale PR data and refresh cannot restore old folder", async () => {
  let resolveFirst!: (value: PrInfo | null) => void;
  let resolveSecond!: (value: PrInfo | null) => void;
  const first = { promise: new Promise<PrInfo | null>((resolve) => { resolveFirst = resolve; }) };
  const second = { promise: new Promise<PrInfo | null>((resolve) => { resolveSecond = resolve; }) };
  vi.mocked(fetchPrInfo).mockImplementation((folder) => folder === "/one" ? first.promise : second.promise);
  await list(conv("one", "one", { folder: "/one" })); useC2.getState().open("one");
  await show(<Header sideHidden={false} onToggleSide={() => {}}/>);
  await list(conv("one", "one", { folder: "/one" }), conv("two", "two", { folder: "/two" }));
  useC2.getState().open("two");
  await vi.waitFor(() => expect(vi.mocked(fetchPrInfo).mock.calls.some(([f])=>f==="/two")).toBe(true));
  resolveSecond(info(22));
  const chip = page.getByRole("button",{name:/PR #22/}); await expect.element(chip).toBeVisible();
  resolveFirst(info(11));
  await new Promise(r=>setTimeout(r,30));
  await expect.element(chip).toBeVisible();
  await chip.click();
  await page.getByRole("button",{name:/刷新/}).click();
  await expect.poll(() => vi.mocked(fetchPrInfo).mock.calls.at(-1)?.[0]).toBe("/two");
});
