# 内置核心开发验收

本分支使用官方 `c2lycloud/c2-cloud-client` 0.1.47，提交 `162274b050c978beb9f3435da1f3a8cce15f124a`。Rust 最低版本为 1.92。依赖和两个目标平台使用同一份 Cargo.lock。

## 离线复测

```sh
pnpm typecheck
node --experimental-strip-types --test tests/smoke/core-events.test.mjs tests/smoke/core-conn.test.mjs
(cd src-tauri && cargo tree --locked --offline -d && cargo test --locked --offline --lib)
C2DESK_SMOKE=1 pnpm tauri build --config src-tauri/tauri.core-test.conf.json --debug --no-bundle --target universal-apple-darwin -- --locked
node tests/smoke/run-core.mjs src-tauri/target/universal-apple-darwin/debug/c2-desktop
C2DESK_E2E_SHOTS="$PWD/tmp/core-stage23" node tests/smoke/core-e2e.mjs src-tauri/target/universal-apple-darwin/debug/c2-desktop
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

### 2026-12-03 写入授权复测通过

同一真账号在「全确认」下分别发起两次写入，目标是项目根目录中两个原本不存在的测试文件。

1. 第一张权限卡出现后点击「拒绝」，对话收到 `DIRECT_DENIED`。
2. 第二张权限卡出现后，从「设置 → 通用与权限 → 运行核心」点击「刷新主窗口」。设置页关闭，待处理的写入请求重新出现，卡片摘要仍指向第二个测试文件。点击「拒绝」后，对话收到 `RELOAD_DENIED`。

两次请求结束后均核对了目标文件不存在。测试版权限恢复为原来的「跳过确认」并断开退出。重新打开官方 C2 Cloud 后，界面显示在线，在同一条对话历史里核对了两次拒绝回复。

### 2026-12-03 签名覆盖与钥匙串预检

两组都将不同内容的 A、B 构建依次放到同一个 `installed/c2-desktop` 路径，使用 `com.c2desktop.app.coretest`。固定自签组通过 `rcodesign` 使用同一张临时证书，指定相同的签名要求（identifier 和叶证书指纹）。四个产物均通过 `codesign --verify --all-architectures --strict`，固定自签产物还通过同一条证书要求校验。签名完成后已清理临时私钥。整个对照只使用「预检身份与权限」，官方客户端保持在线。

| 签名 | A 版预检 | 覆盖为 B 版后的预检 |
| --- | --- | --- |
| ad-hoc | 成功，采样期间未看到系统授权窗口。A 版在此前的现场验收中使用过 | 观测到 SecurityAgent 窗口，随后预检成功 |
| 固定自签 | 观测到 SecurityAgent 进程，随后预检成功 | 观测到 SecurityAgent 窗口，随后预检成功 |

此次没有记录 A 版授权时选的是「允许」还是「始终允许」。要验证授权能否跨更新保留，需要记录 A 版明确选择「始终允许」后的 B 版表现。钥匙串「拒绝 → 同版重试」也待现场跑通。回归测试已验证 macOS 取消及拒权错误与条目缺失会显示不同提示，15 项 Rust 测试通过。

官方 0.1.47 的登录欢迎消息没有回传登记的设备 ID，独立核对需要官方团队提供同次登录的服务端记录。

### 2026-12-03 Windows 原生验收通过

GitHub Actions 在 Windows 上完成了提交 `21d82f9` 的 MSVC 编译和链接、Rust 单元测试、内置核心双窗口刷新冒烟，以及官方客户端启动与重连。首轮测试中，模拟代理只读取了 CONNECT 方法就关闭套接字。修正测试服务器后，它读取完整请求头，客户端断言收到了 HTTP 407。[工作流记录](https://github.com/Sadlux9527/C2_Desktop/actions/runs/47077162554)
