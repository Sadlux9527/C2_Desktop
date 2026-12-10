// C2 Cloud 的其他助手（ChatGPT / Codex、Gemini）：服务器在云端容器里用它们自己的命令行跑，
// 事件翻成和 Claude 一样的格式（官方 docs/chat.md 第 8 节）。对话列表里这种对话带 `agent`，
// 开始时定下，之后不能换。没有回退（chat_rewind）、在终端里接着、搬到本机这些 Claude 才有的操作。

/** 照官方 apps/desktop/ui/agents.js 的 AGENT_SHORT（Apache-2.0）：界面上叫的名字 */
const SHORT: Record<string, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini" };

export const agentName = (id: string) => SHORT[id] || id;

/** 用的不是 Claude 的对话 */
export const isOtherAgent = (c: { agent?: string } | null | undefined) => !!c?.agent && c.agent !== "claude";

export const agentFixedTip = (id: string) => `这个对话用的是 ${agentName(id)}。助手在对话开始时选定，之后不能更改；要换助手，请开一个新对话。`;
