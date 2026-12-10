// 认出云端容器里在跑的网页服务：在容器里跑一小段 sh，列出在监听的端口，再各连一次看答不答网页。
// 读 /proc 而不用 ss / netstat：精简的镜像里不一定装了。只有纯逻辑，node 里能直接测。

/** known 里的端口已经知道是网页，还在监听就算，不再去连：免得每次查都在用户的服务日志里多一行。 */
export function portScan(known: number[], proc = "/proc/net"): string {
  return [
    `for h in $(cat ${proc}/tcp ${proc}/tcp6 2>/dev/null | while read -r _ a _ s _; do [ "$s" = 0A ] && echo "\${a##*:}"; done | sort -u); do`,
    `p=$((0x$h)); [ "$p" -ge 1024 ] || continue`,
    `case " ${known.join(" ")} " in *" $p "*) echo "$p 200 0"; continue;; esac`,
    `(c=$(curl -s -o /dev/null -m 2 --noproxy '*' -w '%{http_code}' "http://localhost:$p/" 2>/dev/null); echo "$p \${c:-0} $?") &`,
    `done; wait`,
  ].join("\n");
}

/** 每行「端口 HTTP状态 curl退出码」。 */
export function parsePortScan(out: string): number[] {
  const ports = new Set<number>();
  for (const line of out.split("\n")) {
    const m = /^(\d+) (\d+) (\d+)$/.exec(line.trim());
    if (!m) continue;
    const [port, code, exit] = m.slice(1).map(Number);
    // 28 是连上了但 2 秒没答完（头一次编译的开发服务器），127 是容器里没有 curl。400、426 多是调试口和 WebSocket
    if (exit === 28 || exit === 127 || (code >= 200 && code !== 400 && code !== 426)) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}
