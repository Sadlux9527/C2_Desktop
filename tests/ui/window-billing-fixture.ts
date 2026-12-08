import type { NativeEvent } from "../../src/native";
import type { PopMsg } from "../../src/popout-link";

type Status = "offline" | "online";
export interface BillingWindow extends Window {
  billingTest?: {
    ready(): boolean;
    status(value: Status): Promise<void>;
    requests(): string[];
  };
  __c2native?: { emit(ev: NativeEvent): void };
}

const win = window as BillingWindow;
const isBillingRequest = (t: string) => t === "sub_get" || t === "ticket_list";

async function boot() {
  if (!new URLSearchParams(location.search).has("popout")) {
    const { chat, fake, push } = await import("../unit/fake-tauri");
    // 先接好再加载入口：入口一加载就发出的请求也记得到、答得到
    fake.on.control = ({ msg }) => {
      fake.sent.push(msg);
      if (msg.t === "sub_get") void chat({ t: "event", kind: "sub_state", text: "{}" });
      return null;
    };
    await import("../../src/main");
    const { useC2 } = await import("../../src/store");
    win.billingTest = {
      ready: () => useC2.getState().prefs.active === "c1" && !!document.querySelector("#root > *"),
      status: (status) => push("c2ly-status", status),
      requests: () => fake.sent.map(({ t }) => t).filter(isBillingRequest),
    };
    return;
  }

  const sent: string[] = [];
  let ready = false;
  const fromHost = (msg: PopMsg) => win.__c2native!.emit({ type: "win.message", from: 0, msg: { j: JSON.stringify(msg) } });
  const native = {
    async postMessage(call: { op: string; to?: number; msg?: { j: string } }) {
      if (call.op === "win.hello") return { win: 17 };
      if (call.op !== "win.post" || call.to !== 0 || !call.msg) return null;
      const msg = JSON.parse(call.msg.j) as PopMsg;
      if (msg.t === "ready") ready = true;
      if (msg.t === "invoke") {
        const t = (msg.args.msg as { t?: string } | undefined)?.t;
        if (msg.cmd === "control" && t && isBillingRequest(t)) sent.push(t);
        fromHost({ t: "reply", id: msg.id, ok: false, error: "not allowed by host" });
      }
      return null;
    },
  };
  Object.defineProperty(window, "webkit", { value: { messageHandlers: { c2native: native } } });
  await import("../../src/main");
  win.billingTest = {
    ready: () => ready && !!document.querySelector(".popout-page"),
    async status(status) {
      fromHost({ t: "state", full: status === "offline", patch: { conn: "ready", status, usage: { cloud: true }, folder: `/test/${status}` } });
    },
    requests: () => sent,
  };
}

void boot();
