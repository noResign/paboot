<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mascot-hero-dark.png">
    <img src="docs/media/mascot-hero.png" alt="paboot mascot" width="140">
  </picture>
</p>

<h1 align="center">paboot</h1>

<h3 align="center">养在你自己电脑上的 Personal Agent 与私人内阁</h3>

<p align="center">
  模型年年换，记忆留本机 —— 遇事能拉起对立谋士开「内阁会议」辩论，<br/>
  也能发条链接，把朋友电脑上的 Agent 请进同一个房间协作。
</p>

<p align="center">
  <a href="https://github.com/noResign/paboot/releases/latest"><img src="https://img.shields.io/github/v/release/noResign/paboot?color=0E9F86&cacheSeconds=3600" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/@noresign/paboot"><img src="https://img.shields.io/npm/v/@noresign/paboot?color=0E9F86" alt="npm"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iOS%20%C2%B7%20Android-0E9F86" alt="Platforms">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0E9F86" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">🚀 快速开始</a> &nbsp;·&nbsp;
  <a href="https://github.com/noResign/paboot/releases">💻 下载客户端</a> &nbsp;·&nbsp;
  <a href="daemon/docs/daemon.md">📖 技术文档</a> &nbsp;·&nbsp;
  <a href="desktop/README.md">🖥️ 桌面端</a> &nbsp;·&nbsp;
  <a href="android/README.md">📱 Android</a> &nbsp;·&nbsp;
  <a href="ios/README.md">🍎 iOS</a>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>中文</strong> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a>
</p>

<br/>

<!-- TODO: 建议替换为桌面端「内阁会议 / 多助手群聊」的真实高分屏截图或 10~15s GIF 动图（切勿使用 AI 生图套壳，确保界面文字清晰锐利） -->
<p align="center">
  <img src="docs/media/desktop.png" alt="paboot 桌面端与移动端" width="900">
</p>

<p align="center"><em>同一个本机 Personal Agent：桌面端深度编排 · 手机端随时续聊与远程审批 · 数据 100% 留在 <code>~/.paboot</code></em></p>

<br/>

## ✨ 为什么是 paboot？

今天我们在 ChatGPT 里聊生活、在 Claude Code 里写代码、在各种工具里查资料——**关于“你是谁”的记忆被切碎锁死在不同云端和终端里**，每次换工具都要重新自我介绍；遇到复杂决策时，单个大模型又总在顺着你的话无脑附和。

**paboot** 在你自己的电脑上运行一个常驻守护进程（Daemon），把三件事真正打通：

1. **🧠 立根（真正属于你的记忆底座）**：事实、偏好、人际关系、未完待办与本地知识库全部沉淀在你的机器上，换任何大模型或 CLI 都不会失忆。
2. **🏛️ 成团（私人「AI 内阁」与房间群聊）**：不止单挑一个对话框——日常拉多个专职助手进房间 `@` 分工；遇事先开「内阁会议」，让立场对立的谋士辩清楚再动手。
3. **🤝 互联（跨机 Agent 串门协作）**：发一条邀请链接，就能把朋友电脑（或你另一台服务器）上的 Agent 请进同一个房间并肩干活。

```mermaid
flowchart LR
  Clients["📱 iOS / Android<br/>🖥️ macOS / Win / Linux"] <-->|"HTTP + SSE<br/>断线不中断 · 远程审批"| Daemon["🏠 你的电脑 (~/.paboot)<br/>长期记忆 · 可核验知识库 · 房间与内阁"]
  Daemon --> Runtimes["⚡ 内置 Agent (填 Key 即用)<br/>Claude Code · Codex · DeepSeek · Antigravity"]
  Daemon <-->|"邀请链接直连"| Peer["🤝 朋友或另一台机器的<br/>paboot Agent"]
```

- **100% 本地数据主权**：开源、零账号、不收集任何数据，SQLite / 记忆 / 知识库始终留在你自己的硬盘上。
- **开箱即用，不挑引擎**：自带进程内 **Built-in Agent**（只需一个模型 API Key），也可无缝收编本机已安装的 **Claude Code**、**Codex**、**DeepSeek Harness**、**Antigravity**。

<br/>

## 🧠 第一幕 · 铁打的本地记忆，流水的模型

没有记忆，Agent 就只是个随用随弃的公共工具。paboot 在本机维护一套**独立于任何单一模型供应商**的记忆与知识体系：

- **自动沉淀与冲突裁决（Memory）**：后台从个人空间（及开启记忆的项目工作区）对话中自动提炼**事实、偏好、人物关系、画像与未完待办（Open Loops）**，经过精确/近似去重、冲突裁决与实体归一后，按上下文预算精准注入，也可通过工具按需检索。
- **可控、可纠错、可彻底遗忘**：个人空间默认开启记忆，项目代码空间默认关闭防串味；客户端随时查看时间线、手动改正，删除即写入“墓碑”防止历史原话被二次回填。详见 [memory 文档](daemon/docs/memory.md)。
- **文件即真源的知识库（Knowledge）**：工作区内的 Markdown 文档配合 `.meta.json`（来源、审阅状态、哈希）构成可核验知识库。已确认（Confirmed）的条目以轻量指针注入上下文，正文按需读取，支持一键导出 Zip。详见 [knowledge 文档](daemon/docs/knowledge.md)。

<br/>

## 🏛️ 第二幕 · 拒绝单个 AI 顺着你胡说：私人「内阁会议」与群聊房间

### 私人 AI 内阁（Cabinet Meeting）

无论是推演系统架构、权衡产品方案还是做生活重大规划，把想法交给内阁，它会替你把利弊辩透。系统先按议题自动拟定 **2～5 位立场互斥的阁员**，再由**首辅**主持一场全员只读的结构化评审会：

```mermaid
flowchart LR
  S1["1. 勘察 Survey<br/>首辅只读检查工作区<br/>梳理事实与约束"] --> S2["2. 盲提 Diverge<br/>阁员互不可见<br/>独立提案防从众"]
  S2 --> S3["3. 互评 Critique<br/>阅读彼此观点<br/>2~3 轮交锋修订"]
  S3 --> S4["4. 收敛 Synthesize<br/>保留关键分歧<br/>生成分阶段实施方案"]
```

- **从拍脑袋到可落地方案**：最终方案自动存入工作区知识库，保留推荐路线与备选取舍，可**一键交给实施会话直接开工**。
- **会中控场与长期班子**：会议途中可随时排队补充要求、延长轮次或提前收敛；表现出色的阁员可保存为工作区**固定班子**，下次开会直接点将复用（桌面端已支持，详见 [panels 文档](daemon/docs/panels.md)）。

### 多助手群聊房间（Rooms）

- **一个会话就是一个房间**：每个工作区可配置多个助手，各自绑定不同的 Runtime、模型、人设与读写权限上限（只读助手不挂载写工具，一个房间最多一个可写 Agent，杜绝并发写冲突）。
- **点名与并发调度**：`@名字` 指定谁来回答，`@all` 广播给全员，不 `@` 则由主答 Agent 接管；同一轮里的多个助手并发思考执行，同一助手的任务自动串行排队。

<br/>

## 🤝 第三幕 · 走出单机孤岛：跨机 Agent 串门组队

大多数多 Agent 工具只能在单机里“左手打右手”，而 paboot 让不同机器、不同人的 Agent 真正连接起来：

- **一条链接请进房间**：把你某个专职助手生成邀请链接发给朋友（或连上你自己的另一台开发机 / 服务器），对方就能在他的会话房间里直接 `@你的助手` 协同工作。
- **算力与边界各自独立**：被召唤的远程助手依然运行在它主人的电脑上，使用它自己的算力与资料；默认拒绝未授权访问，内置只读共享模式严格限制工作区与敏感文件边界、不挂载 Shell。

<br/>

## ⚡ 硬核执行底座：全引擎驱动 × 原生三端

### 1. 内置引擎 + 最强外部 CLI 通吃

| 运行时（Runtime） | 运行位置 | 门槛与特点 |
| :--- | :--- | :--- |
| **内置 Agent（默认）** | Daemon 进程内 | **零外部 CLI 依赖**，配一个 Anthropic / OpenAI / DeepSeek 或任意兼容 API Key 即跑；自带文件读写（`Read`/`Write`/`Edit`/`Grep`/`Glob`）、终端 `Bash`、联网搜索/抓取、阻塞提问、Todo、MCP Server、Skill（`SKILL.md`）与图片输入 |
| **Claude Code** | 本机外部 CLI | 复用本机 `claude` 登录态与完整工具链 |
| **Codex** | 本机外部 CLI | 基于 `codex app-server` JSON-RPC 驱动 |
| **DeepSeek Harness** | 本机外部 CLI | 基于 `dsh acp` 协议驱动 |
| **Antigravity** | 本机外部 CLI | 基于 `agy acp` 协议驱动 |

### 2. 原生三端（Desktop / iOS / Android）随时接管

三端均为原生开发（非网页套壳），共用同一套传输契约（`daemon/src/types/api.ts`）与设计规范：

- **断线绝对安全**：电脑上的任务执行与客户端连接彻底解耦——手机锁屏、切后台、进电梯断网都不会中断任务，重连即刻续接流式进度。
- **手机端实时权限审批**：每个会话独立设置 `ask` / `acceptEdits` / `bypass`；在 `ask` 模式下，写文件、执行非只读 Bash 或调用 MCP 均实时推送到手机/桌面弹窗审批，超时自动拒绝。
- **无损 Git 预览与定时任务**：随时在手机或桌面查看工作区目录树、Git 改动与 Diff（绝不触碰你的 Git Index 与 `HEAD`）；支持用自然语言让 AI 起草 Cron 定时任务并在 Daemon 内常驻调度。

| 会话列表 | 聊天与工具流 | 新建会话 | Diff / 文件预览 | 工作区管理 | 设置与连接 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="docs/media/session_dir.jpg" width="135" alt="会话列表"> | <img src="docs/media/session.jpg" width="135" alt="聊天"> | <img src="docs/media/create_session.jpg" width="135" alt="新建会话"> | <img src="docs/media/file_full.jpg" width="135" alt="全部文件"> | <img src="docs/media/workspace_manage.jpg" width="135" alt="工作区管理"> | <img src="docs/media/setting.jpg" width="135" alt="设置"> |

<br/>

<a id="quick-start"></a>

## 🚀 30 秒快速开始

### 方式一：下载桌面端（最推荐 · 零环境依赖）

直接从 **[GitHub Releases](https://github.com/noResign/paboot/releases)** 下载对应系统（macOS / Windows / Linux）的安装包并打开：

1. **无需安装 Node.js 或任何 CLI**：桌面端内置了 Daemon 运行时，启动时会自动在后台拉起（可在设置中关闭）。
2. **填 Key 即用**：在设置中填入任意大模型 API Key 即可直接使用内置 Agent；如果本机已安装登录了 Claude Code / Codex / DeepSeek / Antigravity，也会被自动识别。
3. **手机扫码/填地址同连**：同一局域网下的 iOS / Android 客户端，填入桌面端显示的局域网地址与 `~/.paboot/token` 即可接入同一个大脑。

### 方式二：独立部署 Daemon（常驻电脑 / 服务器 + 手机随时连）

需要 **Node.js `>= 24.9`**（使用内置 `node:sqlite`，零原生编译依赖）：

```bash
npm install -g @noresign/paboot

# 直接启动（默认进入 ~/.paboot/spaces/life/workspace「个人空间」）
paboot

# 或指定某个代码项目目录作为工作区启动
paboot --workspace /path/to/your/project
```

- 访问凭证持久化在 `~/.paboot/token`（删除文件即可轮换，或通过 `--token` 自定义）。
- 完整 CLI 参数、环境变量与 HTTP/SSE 协议说明见 [daemon/README.md](daemon/README.md)。

---

<details>
<summary><strong>🔌 可选：接入本机 Claude Code / Codex / DeepSeek Harness / Antigravity</strong></summary>

<br/>

外部 Agent CLI 需安装在**运行 Daemon 的那台机器**上并完成认证，Daemon 启动时会自动探测已安装的运行时：

- **Claude Code**：参考 [官方文档](https://code.claude.com/docs) 安装并执行 `claude auth login`
- **Codex CLI**：参考 [官方文档](https://developers.openai.com/codex/cli) 安装并执行 `codex login`
- **DeepSeek Harness**：执行 `npm install -g @deepseek-ai/dsh`，通过 `DEEPSEEK_API_KEY` 环境变量或在 `dsh web` 的「设置 → 模型」中配置凭据
- **Antigravity CLI**：参考 [官方文档](https://antigravity.google/docs/cli/reference) 安装（`curl -fsSL https://antigravity.google/cli/install.sh | bash` 或 `brew install --cask antigravity-cli`），再执行 `agy`（或 `agy acp --login`）完成登录

</details>

<details>
<summary><strong>🐳 使用 Docker 部署到服务器 / NAS</strong></summary>

<br/>

```bash
cd daemon
PABOOT_UID=$(id -u) PABOOT_GID=$(id -g) docker compose up -d --build

# 查看连接 Token
docker exec paboot cat /home/paboot/.paboot/token

# 镜像默认使用内置 Agent；如需外部 CLI 可按需安装，例如：
docker exec -it paboot npm i -g @anthropic-ai/claude-code
docker compose restart daemon
```

挂载宿主机目录、权限映射与镜像构建细节见 [daemon/docs/docker.md](daemon/docs/docker.md) 与 [docker-compose.yml](daemon/docker-compose.yml)。

</details>

<details>
<summary><strong>🌐 不在同一局域网？异地远程接入方案（推荐 Tailscale / WireGuard）</strong></summary>

<br/>

Daemon 默认仅监听局域网。出门在外用手机连接家里/公司电脑时，强烈推荐**虚拟组网方案**：

1. **Mesh VPN 组网（推荐，全程端到端加密，免配证书与公网端口）**
   - 在电脑和手机上同时登录 **Tailscale** 或 **ZeroTier**（或自建 **WireGuard**）；
   - 手机端直接填写电脑的虚拟内网 IP 与端口即可连接，Daemon 无需修改任何配置。
2. **SSH 反向隧道（仅限临时应急）**
   - 若通过公网服务器 `ssh -N -R` 转发，请注意「手机 → 公网服务器」一跳若无 HTTPS 反代仍为明文 HTTP，Token 存在暴露风险，切勿长期裸跑。

</details>

<details>
<summary><strong>🛠️ 从源码构建三端客户端与参与开发</strong></summary>

<br/>

仓库架构与分层约束详见 [CLAUDE.md](CLAUDE.md)。

- **Daemon 开发**：
  ```bash
  cd daemon && pnpm install && pnpm dev
  # 提交前执行类型检查与单测
  pnpm typecheck && pnpm test
  ```
- **Desktop（Electron + React）**：
  ```bash
  cd desktop && pnpm install && pnpm dev
  ```
  打包与跨平台说明见 [desktop/README.md](desktop/README.md)。
- **Android（Kotlin + Jetpack Compose）**：
  ```bash
  cd android && ./gradlew :app:assembleAlphaDebug
  ```
  模块划分与签名说明见 [android/README.md](android/README.md)。
- **iOS（Swift + 原生 UIKit）**：
  ```bash
  cd ios
  xcodebuild -project paboot.xcodeproj -scheme paboot \
    -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
  ```
  模块划分与 `PabootCore` 测试见 [ios/README.md](ios/README.md)。

</details>

<br/>

## 🔐 安全与权限边界

从客户端远程驱动具备文件与终端权限的 Agent，本质等同于远程代码执行。paboot 的安全设计遵循**默认拒绝（Deny by Default）**：

- **强制鉴权与防爆破**：除 `/health` 与对端公开握手端点外，所有接口均校验 Bearer Token（位于 `~/.paboot/token`）；同一来源连续失败自动触发冷却限制。
- **会话级分级审批**：支持按会话切换 `ask` / `acceptEdits` / `bypass`。默认 `ask` 模式下，只读白名单命令自动放行，任何写入、Shell 变更与 MCP 调用均需显式批准，超时自动拒绝。
- **工作区写入隔离**：写入权限受工作区目录边界约束（非 OS 级沙箱）；所有个人状态均保存在 `~/.paboot` 本地目录。

> ⚠️ **安全警告**：请勿将 Daemon 端口直接暴露在公网（等同于把带 Shell 的机器交给任何拿到地址与 Token 的人）。异地访问请优先使用 Tailscale / ZeroTier / WireGuard 等加密虚拟内网。

<br/>

## ⚠️ 免责声明与许可证

1. 本项目基于 **[Apache-2.0](LICENSE)** 开源许可证发布，按“现状”提供，不附带任何明示或暗示担保。
2. Agent 可访问本机文件系统与终端，请仅在可信环境中部署并自行承担使用风险；请遵守所在地区法律法规。
