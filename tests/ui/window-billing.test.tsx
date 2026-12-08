import { expect, onTestFinished, test } from "vitest";
import { page } from "vitest/browser";
import type { BillingWindow } from "./window-billing-fixture";

async function openBillingWindow(query = "") {
  const popup: { win?: BillingWindow | null } = {};
  const button = document.body.appendChild(document.createElement("button"));
  button.textContent = "打开测试窗口";
  button.onclick = () => { popup.win = window.open(`/tests/ui/window-billing.html${query}`, "_blank"); };
  try {
    await page.getByRole("button", { name: "打开测试窗口" }).click();
  } finally {
    button.remove();
  }
  const win = popup.win;
  if (!win) throw new Error("浏览器未打开测试窗口");
  onTestFinished(async () => {
    win.close();
    await expect.poll(() => win.closed).toBe(true);
  });
  await expect.poll(() => win.billingTest?.ready()).toBe(true);
  return { win, app: win.billingTest! };
}

test("弹出窗口镜像从离线变在线，不向主窗口发订阅和工单查询", async () => {
  const { win, app } = await openBillingWindow("?popout=details");
  const folder = () => win.document.querySelector(".popout-root")?.textContent;
  await app.status("offline");
  await expect.poll(folder).toBe("offline");
  await app.status("online");
  await expect.poll(folder).toBe("online");
  expect(app.requests()).toEqual([]);
});

test("主窗口每次从离线变在线只查一次订阅和工单", async () => {
  const { app } = await openBillingWindow();
  await app.status("offline");
  expect(app.requests()).toEqual([]);
  await app.status("online");
  await app.status("online");
  await expect.poll(() => app.requests()).toEqual(["sub_get", "ticket_list"]);
  await app.status("offline");
  await app.status("online");
  await expect.poll(() => app.requests()).toEqual(["sub_get", "ticket_list", "sub_get", "ticket_list"]);
});
