import { fake, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpForm } from "../../src/components/McpForm";

test("粘贴远程地址：替你换成 mcp-remote 命令存下，并说明要本机有 Node", async () => {
  const kernel: any[] = [];
  fake.on.set_mcp = (a) => { kernel.push(a.servers); return null; };
  let said: string | undefined;
  await show(<McpForm onDone={(m) => { said = m; }} />);
  await userEvent.fill(page.getByLabelText("名称"), "notion");
  await userEvent.fill(page.getByLabelText("启动命令或本机网址"), "https://mcp.notion.com/mcp?a=1&b=2");
  await userEvent.click(page.getByRole("button", { name: "添加" }));
  await expect.poll(() => said).toMatch(/已添加 notion.*mcp-remote.*Node/);
  expect(page.getByRole("alert").query()).toBeNull();
  // 内核收到的是一条命令，地址整个加了引号，& 不会被 shell 拆开
  expect(kernel.at(-1)).toContainEqual({ name: "notion", command: 'npx -y mcp-remote "https://mcp.notion.com/mcp?a=1&b=2"' });
  delete fake.on.set_mcp;
});
