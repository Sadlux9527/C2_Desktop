export interface PreviewWait {
  winId: number;
  ok: (value: unknown) => void;
  fail: (error: Error) => void;
  timer: number;
}

export function askPreview<T>(
  waits: Map<number, PreviewWait>,
  id: number,
  winId: number,
  post: () => Promise<T>,
  timeoutMs: number,
  schedule: (callback: () => void, delay: number) => number,
  clear: (timer: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = schedule(() => {
      waits.delete(id);
      reject(new Error("弹出预览窗口没有回应"));
    }, timeoutMs);
    waits.set(id, { winId, ok: (value) => resolve(value as T), fail: reject, timer });
    post().catch((error) => {
      waits.delete(id);
      clear(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

export function failPreviewWaits(waits: Map<number, PreviewWait>, winId: number, clear: (timer: number) => void) {
  for (const [id, wait] of waits) {
    if (wait.winId !== winId) continue;
    waits.delete(id);
    clear(wait.timer);
    wait.fail(new Error("弹出预览窗口已关闭"));
  }
}

export function singleFlight<K, T>(pending: Map<K, Promise<T>>, key: K, run: () => Promise<T>): Promise<T> {
  const current = pending.get(key);
  if (current) return current;
  const task = run().finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
