import type { C2Transport } from "../../src/bridge";

/** Both adapters report local IPC readiness independently of a server login. */
export function assertReady(transport: C2Transport) {
  if (transport.state() !== "ready") throw new Error("传输尚未就绪");
}
