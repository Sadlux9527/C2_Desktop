import { transport } from "../bridge";
import { openPreview, selectPreview } from "../preview";
import { folderOf, useC2 } from "../store";

export interface ForwardedPort { local: number; remote: number; connections: number; error: string }

export const cloudPreviewFolder = (account: string) => `cloud:${account}`;
export const portAddress = (local: number) => `http://127.0.0.1:${local}/`;

export function portFromUrl(href: string): number | undefined {
  const match = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(?=[/?#]|$)/i.exec(href);
  if (match && URL.canParse(href)) return Number(match[1]);
}

export function forwardedUrl(local: number, target?: string) {
  if (!target) return portAddress(local);
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(local);
  return url.href;
}

export async function forwardPreview(port: number, target?: string) {
  const { prefs: { active: account }, status } = useC2.getState();
  if (status !== "online") throw new Error("尚未连接服务器，连接后可转发云端端口。");
  const local = await transport.invoke<number>("port_forward", { port });
  const state = useC2.getState();
  if (state.prefs.active !== account) return false;
  const id = openPreview(cloudPreviewFolder(account), forwardedUrl(local, target), { cloudPort: port });
  if (id) selectPreview(folderOf(state), id);
  return !!id;
}
