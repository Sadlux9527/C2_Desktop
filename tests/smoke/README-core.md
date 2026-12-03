# 内置核心开发验收

本分支使用官方 `c2lycloud/c2-cloud-client` 0.1.47，提交 `162274b050c978beb9f3435da1f3a8cce15f124a`。Rust 最低版本为 1.92。依赖和两个目标平台使用同一份 Cargo.lock。

## 离线复测

```sh
pnpm typecheck
node --experimental-strip-types --test tests/smoke/core-events.test.mjs
(cd src-tauri && cargo tree --locked -d && cargo test --locked --lib)
C2DESK_SMOKE=1 pnpm tauri build --config src-tauri/tauri.core-test.conf.json --debug --no-bundle --target universal-apple-darwin -- --locked
node tests/smoke/run-core.mjs src-tauri/target/universal-apple-darwin/debug/c2-desktop
```

Rust 回环服务器使用内存中的合成身份，检查 WSS 指纹、代理拒绝、签名登录、收发和重连。首个任务要求写文件，核对授权拒绝后文件仍不存在。事件测试让快照和实时事件交错到达。原生冒烟页启动两个窗口，在主窗口刷新后检查权限快照及子窗口报到。Windows 可通过手动工作流 `smoke-windows` 的 `core-embed` 作业运行原生构建和双窗冒烟。

## 真账号测试窗口

测试程序的 identifier 是 `com.c2desktop.app.coretest`。普通构建默认使用官方 C2 Cloud。两种构建都在「设置 → 通用与权限 → 运行核心」选择模式，下次启动生效。

1. 运行上面构建的独立测试程序，打开设置里的「预检身份与权限」。官方窗口需保持打开，供测试程序读取当前连接和权限。界面显示公开设备 ID 后，与官方团队核对。
2. 在约定的空闲时段退出原先安装的 C2 Desktop，然后退出官方 C2 Cloud。在测试程序里点「连接」。
3. 向本机项目发一条消息，请 AI 列出项目目录。在询问模式下拒绝一次写操作。刷新主窗口，核对对话、连接、用量和待处理授权。
4. 在设置中断开，退出测试程序，重新打开官方 C2 Cloud，核对原设备仍可正常对话。

钥匙串对照要保留同一个测试标识和可执行文件路径。分别用 ad-hoc 和同一张固定自签证书对两个内容不同的开发构建签名，逐项记录拒绝后重试、首次允许和覆盖更新后的弹窗行为。记录系统结果及公开设备 ID 即可。

## 2026-12-03 本机结果

macOS 的 Apple Silicon 和 Intel 已在真实壳依赖图上链接，通用开发产物含 `arm64` 与 `x86_64`。本机通过回环测试、归档只读测试、事件竞态测试及原生双窗冒烟。Windows 依赖图已解析。本 Mac 交叉检查在 `ring` 编译 C 代码时缺 Windows SDK 的 `assert.h`，Windows 原生结果待测。两个不同的 ad-hoc 构建（A、B）已在 `src-tauri/target/core-signing-test/adhoc/` 通过双架构签名校验。系统当前可用代码签名身份数为零。隔离钥匙串的临时自签证书未被 `codesign` 识别为签名身份。钥匙串首次允许、拒绝后重试和更新后弹窗的签名对照待测。

### 真账号接管与回退

- 在官方 C2 Cloud 在线时，独立 ad-hoc 开发版 A 通过只读预检，设置页显示已载入权限和公开设备 ID。退出官方进程后，测试版用现有账号连接，在 `C2_Desktop` 的本机新对话中读到了与磁盘一致的顶层目录。服务端所见设备 ID 尚待官方团队核对。
- 现场将测试版权限从「跳过确认」切到「全确认」，发起一次测试写入。界面出现权限卡。尝试刷新后，自动化未观测到 WebView 重载，再查找「拒绝」时卡片已消失。目标文件已生成，未取得可归因于本次点击的拒绝回执。已核对并删除该 4 字节测试文件。真账号刷新和拒绝写入仍待复测。
- 测试版切回原权限，显示「已断开」后退出。重新打开官方 C2 Cloud 后，界面显示在线，新对话对「七乘以十三」回复 `91`。
- 随后扩展了回环回归。首个写入请求进入桌面端使用的 Rust 待授权列表，从刷新快照读出请求 ID 后提交拒绝，收到 RPC 错误，文件始终不存在。重复提交允许返回已结束。前端事件测试检查 `allow: false` 及请求 ID 的传递。14 项 Rust 测试、前端事件测试、类型检查、macOS 双架构开发构建和原生双窗刷新冒烟均通过。

下次现场复测分两次发起写入。第一次直接点「拒绝」并核对文件未生成。第二次在权限卡出现时刷新，确认页面已重新加载并恢复同一请求，再点「拒绝」并验证结果。
