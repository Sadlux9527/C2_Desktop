<p align="center"><img src="public/urd.svg" width="96" height="96" alt="Urd Desktop 图标"></p>

<h1 align="center">Urd Desktop</h1>

<p align="center">内置 C2 核心的桌面客户端，macOS 和 Windows 都能用。</p>

<p align="center">
  <a href="https://github.com/Sadlux9527/Urd-Desktop/releases/latest"><img src="https://img.shields.io/github/v/release/Sadlux9527/Urd-Desktop?label=%E6%9C%80%E6%96%B0%E7%89%88" alt="最新版"></a>
  <a href="https://github.com/Sadlux9527/Urd-Desktop/releases"><img src="https://img.shields.io/github/downloads/Sadlux9527/Urd-Desktop/total?label=%E4%B8%8B%E8%BD%BD" alt="下载次数"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20%E8%8A%AF%E7%89%87%20%7C%20Intel-555" alt="macOS Apple 芯片和 Intel">
  <img src="https://img.shields.io/badge/Windows-x64-555" alt="Windows x64">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Sadlux9527/Urd-Desktop?label=%E8%AE%B8%E5%8F%AF%E8%AF%81" alt="许可证"></a>
</p>

<p align="center">
  <a href="https://github.com/Sadlux9527/Urd-Desktop/releases/latest"><b>下载最新版</b></a> ·
  <a href="#安装">安装说明</a> ·
  <a href="https://github.com/Sadlux9527/Urd-Desktop/issues/new/choose">反馈问题</a>
</p>

Urd Desktop 内置了 [C2 Cloud 的开源核心](https://github.com/c2lycloud/c2-cloud-client)，装好就能连服务器，不用另装官方客户端。除了完整兼容官方的本机和云端模式，还把平时写代码、看文档时顺手的功能都加了进来：工作区管理、分屏、文档与扫描件识别，以及右侧的改动 / 文件 / 终端 / 预览面板。

> Urd（读音近似「乌尔德」）是北欧神话里守着命运之泉的女神。

---

## 主要功能

### 侧栏与工作区
- 支持按工作区、目录树、单列表或日期查看会话，重名目录会自动补上级路径，也能给工作区起别名、归档或手动拖顺序。
- 正在跑、后台跑完未读、等确认三种状态分开标出来，一眼就能看出哪个对话需要管。
- 嫌侧栏占地方的话，可以调紧凑密度、收成窄图标条，或者干脆藏起来，鼠标贴到左边缘再浮出来。

### 看对话
- 平时用精简的「对话」模式，排查细节时按 `Ctrl+O` 切到「轨迹」模式，把思考过程和工具输入输出全展开。
- 长对话旁边有轮次刻度（`Alt+↑/↓`），可以直接跳回某一轮；发出新消息后会停在那一轮开头，回答往下长不会把开头推走。
- 支持代码高亮、KaTeX 数学公式和本机路径直跳；回答还在输出时，没写完的粗体、行内代码和链接也会先按写完的样子排好，不露出半截符号。可以导出为 Markdown、独立 HTML、完整轨迹或原始 JSONL。
- 窗口在后台遇到审批、提问或任务完成会发系统通知和提示音。输入框旁边还可以打开一只像素天鹅（乌尔德之泉里的那只，默认藏着，顺带能看额度）。

### 输入、附件与命令
- 草稿按账号和会话各自保存，切对话或等回复时继续打字、加附件都不会被冲掉；写 Markdown 或公式时上方会出实时预览。
- PDF、Word（`.docx`）、Excel（`.xlsx`）、CSV、PPTX 和图片直接拖进去就能解析，可以只选某几页、某个工作表或段落；扫描件直接调系统原生 OCR（macOS Vision / Windows OCR）认字。本机对话里拖其他文件或文件夹，会自动填成 `@路径` 让 Claude 自己打开。
- 输入框支持 `/` 命令和技能、`@` 引用文件、`;` 常用片段、`!` 直接在项目目录跑命令并附带输出；底栏随时切本机权限、模型、推理强度和计划模式（`Shift+Tab`），点上下文圆环可以看 Token 明细和花费，或直接触发 `/compact`、`/handoff`。

### 分屏、回溯与开发流
- `⌘\` / `Ctrl+\` 开双栏分屏，左右同时盯两个对话，宽度随便拖，也能一键互换。
- 自己发过的任何一条消息都能改了重来；重来时会拿那一轮的工作区快照做 diff，可以一键把文件还原回当时的样子（命令和脚本改过的也算）。
- 内置 Git Worktree，可以从当前仓库直接拉一个独立分支目录开新对话；顶栏会显示当前分支的 GitHub PR 和 CI 状态，方便直接让 Claude 修 CI 或合并。
- 可以按项目记一份长期资料，新对话自动参考；在回答、文件或改动里选中文字可以直接引用到输入框（文件和改动里的会带上 `路径:行号`）。
- 带了几个顺手的命令：`/goal <条件>` 让它一直做到达标，`/btw`（`⌘;` / `Ctrl+;`）带着当前上下文开个临时小窗问一句，`/ref` 引用别的对话，`/code-review` 审查最近改动并生成可跳行号的卡片。

### 右侧面板（`⌘J` / `Ctrl+J`）
- **改动**：看本会话或单轮回答改了哪些文件，支持单条或全部撤销，也可以直接在 diff 上写批注打包发给 Claude 改。
- **文件**：看目录树、直接改代码保存、一键用外部编辑器（VS Code / Cursor / Zed / Windsurf / IDEA）打开；PDF、Word、Excel / CSV、PPT、图片、Markdown 和 GBK 文本都能直接看，文件被改了会自动刷新。
- **终端与输出**：内置本机终端和云端容器终端，命令输出也收在一处。
- **预览与成品**：内嵌看本机开发服务，能点选页面元素截图发回对话；代码块里的 React / HTML 成品也能直接沙盒预览。
- 这些标签页都可以弹出成独立窗口，多屏用起来方便。

### 本机、云端与外观
- 支持 C2 Cloud 的本机和云端两种模式：本机直接操作你电脑上的项目，云端跑在独享容器里，关机断网也接着跑。云端文件上传、本机和云端会话搬运、只读分享链接、额度查看、MCP 扩展（含 `.mcpb`）和 `CLAUDE.md` 编辑都有。
- 自带 7 套配色（浅色 / 深色 / 跟随系统，也能自己调局部颜色），正文、界面、代码字体和缩放都可以按习惯改。
- `⌘K` / `Ctrl+K` 全局搜对话、项目目录、技能片段和快捷操作。

---

## 常用快捷键

| 操作 | macOS | Windows |
| --- | --- | --- |
| 全局搜索 | `⌘ K` | `Ctrl + K` |
| 在当前窗格的对话里查找 | `⌘ F` | `Ctrl + F` |
| 新对话 | `⌘ N` | `Ctrl + N` |
| 开关右侧面板 | `⌘ J` | `Ctrl + J` |
| 开关分屏 | `⌘ \` | `Ctrl + \` |
| 切换「对话 / 轨迹」 | `⌃ O` | `Ctrl + O` |
| 切到最近用过的对话 | `⌃ Tab` / `⌃ ⇧ Tab` | `Ctrl + Tab` / `Ctrl + Shift + Tab` |
| 跳到上一轮 / 下一轮 | `⌥ ↑` / `⌥ ↓` | `Alt + ↑` / `Alt + ↓` |
| 临时旁路提问（`/btw`） | `⌘ ;` | `Ctrl + ;` |
| 开关计划模式 | `⇧ Tab` | `Shift + Tab` |
| 设置 / 快捷键表 | `⌘ ,` / `⌘ /` | `Ctrl + ,` / `Ctrl + /` |
| 搜历史输入 | `⌃ R` | `Ctrl + R` |
| 停止生成（连按两次）/ 取消编辑 / 收起选中工具条 | `Esc` | `Esc` |

---

## 安装

到 [Releases](https://github.com/Sadlux9527/Urd-Desktop/releases) 下载对应系统的安装包：

- **macOS**（Apple 芯片和 Intel 通用）：下载 `.dmg`，把 `Urd Desktop.app` 拖进「应用程序」。因为没做公证，第一次打开前在终端跑一次：
  ```bash
  xattr -cr "/Applications/Urd Desktop.app"
  ```
- **Windows**（x64）：下载 `setup.exe` 或 `.msi` 安装。第一次运行如果弹出 SmartScreen，点「更多信息 → 仍要运行」。

安装包和更新包都带 GitHub 构建来源证明，想核对的话可以跑 `gh attestation verify <文件> -R Sadlux9527/Urd-Desktop`。

### 登录与更新

- **首次上线**：直接用激活码登录就行，也可以在「设置 → 通用与权限 → 核心」里导入官方客户端已有的账号和设置。导入时会拉起官方客户端读一遍配置再让它退出，等它退完 Urd 才接管连接。
- **自动更新**：软件打开后会自动查新版，有更新会在对话上方提示。点「更新并重启」才会下载安装，不想升可以点「这版先不装」，也可以随时在「设置 → 通用与权限」里手动检查。内置核心跟着 Urd 一起升，不用单独管。

> 0.3.0 起软件改名叫 Urd Desktop（0.2.0 及更早叫 C2 Desktop），系统标识也换了，老版本升级上来后窗口偏好可能需要重新调一下。0.1.2 及更早版本不会自动检查更新，需要手动下一次新版。

---

## 本地开发

桌面外壳用 Tauri v2 + React 19 + TypeScript + Zustand v5，进程里直接跑 [C2 Cloud 开源核心](https://github.com/c2lycloud/c2-cloud-client)。

工具版本都跟着仓库走：Node 看 `.node-version`，pnpm 看 `package.json` 的 `packageManager`，Rust 看 `rust-toolchain.toml`。

```bash
rustup install     # 装 rust-toolchain.toml 定的那版 Rust
pnpm install
pnpm typecheck     # TypeScript 类型检查
pnpm build         # 前端构建
pnpm tauri dev     # 启动本地调试窗口
pnpm verify        # 跑全部测试
```

在 Windows 上搭环境、跑测试和手动检查，看 [tests/README-windows.md](tests/README-windows.md)。

## 反馈

遇到 bug 或有顺手的点子，直接到 [Issues](https://github.com/Sadlux9527/Urd-Desktop/issues/new/choose) 开一个就行。报 bug 时顺手写上 Urd 版本号（「设置 → 通用与权限」里能看到）和系统。贴截图或日志前，记得把激活码、登录码和分享链接遮掉。

## 许可证与提交

基于 [Apache-2.0](LICENSE) 开源，上游内核为 [c2lycloud/c2-cloud-client](https://github.com/c2lycloud/c2-cloud-client)（同样是 Apache-2.0），第三方组件保留各自的许可证。提 PR 或本地提交请带上 `-s`（`git commit -s`）做 DCO 签署。
