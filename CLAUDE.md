# CLAUDE.md

本仓库的**纲领性**入口指南，只讲原则、边界与红线；实现细节按需读各子项目 `README.md` 与 `docs/`。

## 项目概览

**paboot**：「一个客户端，操纵你所有的 agent」。本机运行 `daemon`，驱动编码 agent（Claude Code、Codex、DeepSeek Harness、Antigravity、进程内 Builtin runtime），将输出归一化为统一 HTTP/SSE 事件流推给 Android / iOS / Desktop 客户端，支持多 Bot 房间协作、会话续接、断线重连、工具审批、定时任务、知识 / Memory v2、内阁方案与跨机 Bot 共享。

> **安全红线**：远程驱动带 shell 权限的 agent 等同远程代码执行。认证、权限审批、工作目录边界、默认拒绝（deny-by-default）是核心不变量，不是附加项。

## 目录与技术栈

```
paboot/
├─ CLAUDE.md / AGENTS.md  本入口指南（两份全文同步，分别供 Claude Code 与 Codex / DeepSeek / Builtin 读取）
├─ .editorconfig          统一代码风格（Kotlin/Gradle/XML 4 空格，TS/JSON/YAML 2 空格，LF，行宽 120）
├─ docs/
│  ├─ ui/                 跨端 UI 设计源（shared/ · mobile/ · desktop/，索引见 README.md）
│  └─ local/              作者本机私有笔记（gitignore，不入库）
├─ daemon/                Node >=24.9 (ESM) + TS strict + Express + node:sqlite + Vitest；含 spaces/ 与 docs/
├─ android/               Kotlin + Compose + M3 + Retrofit/OkHttp + MMKV（:app / :lib-network / :lib-updater）
├─ desktop/               Electron + React/Vite + zustand（Linux AppImage+deb / macOS dmg+zip / Windows nsis）
└─ ios/                   原生 UIKit（App/）+ SwiftPM（PabootProtocol / PabootClient / PabootMarkdownUI）
```

- **传输契约**：跨端共享 DTO、SSE 事件 union 与错误形状按域拆在 `daemon/src/types/api/*.ts`，由 `daemon/src/types/api.ts` 统一 re-export。

## 开发规范

### 通用

- **产品术语 vs 代码命名**：面向用户的 UI / 提示文案统一称 **Bot**（会话 Tab / 设置列表等复数容器称 **Bots**），不再用「助手」；HTTP 协议路径、SQLite 表名与现有代码标识符保持 `agent_profiles` / `session_agents` / `agents` 不改 wire 契约，后续新增或重构非协议层的内部命名可逐步改用 `Bot`。
- **文件命名**：一文件一顶层公开类型且同名（sealed 嵌套子类与配套顶层函数随父类型同放）；**例外**：wire DTO 按业务域合并为 `<域>Dtos.kt` / `<域>Dtos.swift`，统一放 `<协议>/dto/`（不再建域子目录）。
- **传输契约同步**：改 `daemon/src/types/api*` 时必须同步评估并更新 Desktop / Android / iOS 对应 DTO（Desktop 通过 `@noresign/paboot/protocol` 直接引用，改动后需重编译 `daemon` 生成 `.d.ts`）。
- **三平台兼容（Linux / macOS / Windows）**：daemon 与 Desktop 禁止假设 POSIX——路径/盘符/分隔符与大小写、shell（Windows 默认 `cmd.exe`，仅显式设 `CLAUDE_CODE_GIT_BASH_PATH` 用 Git Bash）、env/HOME、`.cmd`/`.exe` 解析、权限、托盘/通知/窗口、换行符、快捷键、原生依赖均须兼顾。平台差异同步到 `daemon/docs/windows.md` 与 `desktop/README.md`。
- **移动端双端同步**：移动端功能默认 Android + iOS 同步落地（DTO / Repository / ViewModel / UI），不留单端休眠能力；视觉与交互以 `docs/ui/mobile/` 为源。Android **不要主动执行 `.gradlew`**（由用户自测）；iOS 在 Linux 下不可编译，仅做代码与静态检查，不要声称已运行验证。
- **文档同步**：行为/协议/安全模型变化时，同步 `daemon/docs/`（索引见 `daemon/docs/daemon.md`）或 `docs/ui/`；修改 `CLAUDE.md` 时同步更新根目录 `AGENTS.md`。

### daemon

- **Runtime 接入三条路径**：
  1. argv + stdout 流式：实现 `src/runtimes/types.ts` 的 `RuntimeAdapter`，在 `runtimes/registry.ts` 注册（当前：Claude Code）。
  2. RPC 对等：用 `RuntimeDetector` 登记 + 独立会话驱动（共用 `runtimes/stdio-rpc.ts`），在 `runtimes/drivers.ts` 注册 `RuntimeDriver`（Codex 走 `codex app-server`，DeepSeek 走 `dsh acp`，Antigravity 走 `agy acp`，均不实现 `RuntimeAdapter`）。
  3. 进程内自研：`runtimes/builtin/`（共享 `llm/` provider 目录，AgentKernel 跑 tool / MCP / skill / image，自带 driver）。
  所有运行时统一注册 `RuntimeDriver`，调度按 id 取 driver 不写分支；列表将 Builtin 排首位，外部 runtime 仅列本机已安装项。
- **目录与分层**：`src/` 按层与领域建子目录（根目录只留 `index.ts`、`permission-hook.ts`、`version.ts`）；`mcp/servers/<name>/tools/` 按真实 server 名建目录。只有 `app/` 可全量依赖，其他层对 `app/` 仅允许 `import type`；`db/`、`runtimes/` 与各业务领域不得依赖 `routes/`——边界由 `tests/architecture.test.ts` 守护，改目录先跑它。
- **数据模型与迁移**：新表 DAO 放 `src/db/repos/<domain>.ts`，DDL 放 `src/db/schema/tables/<domain>.ts`，业务调用 `db.<domain>.*`。表变更必须在 `src/db/schema/migrations.ts` 追加新版本，禁止修改已发布 migration 或往构造函数加 `ensureColumn`。
- **路由与安全**：所有 HTTP 端点按领域放 `src/routes/<domain>.ts`（含 `health.ts`）。认证、`--permission-mode`、PreToolUse hook、只读白名单、工作目录均属安全边界，须保持 deny-by-default。Claude Code CLI flag 须先 `--help` 探测（`runtimes/claude/detect.ts`）。
- **数据根与配置**：数据根固定 `~/.paboot`（含 SQLite / token / `daemon_runtime.json` / 单实例锁 `paboot.lock` / `attachments/` / `memory/` / `providers.json`），用于稳定 `serverId`。env 可写入 `.env`（flag 优先）。`dist/`、`node_modules/` 不入库不手改。提交前至少跑 `pnpm typecheck` + `pnpm test`（涉及入口/打包加 `pnpm build`）。

### Android / iOS

- **Android 模块**：网络相关全部放 `:lib-network`（`com.noresign.paboot.network`：OkHttp / Retrofit / kotlinx-serialization / wire DTO / SSE / 错误包装），不引 `android.*` / UI / MMKV，内部分层单向 `sse/ → http/ → llm/ | daemon/`（见 `android/lib-network/README.md`）。`:app` 严格 MVVM（`data/repository` / `data/local` / `model` / `viewmodel` / `ui` / `navigation`），UI 不碰网络，持久化用 MMKV（`SettingsStore`）。跨 module DTO 属性先用局部变量接再判空。UI 的 runtime 身份做可配置映射；底部 Tab 固定为 **会话 / 文件 / 任务 / 设置**。
- **iOS 结构**：`ios/App/`（UIKit：`Application/AppContainer`、`UI/Screens`、`ViewModels`、`Data/Repositories`、`Navigation`、`Notifications`）+ `ios/PabootCore/`（`PabootProtocol` / `PabootClient` / `PabootMarkdownUI`，DTO 放 `PabootProtocol/Dtos/`）。`ios/App/` 使用 Xcode 16 Build-able Folder（`PBXFileSystemSynchronizedRootGroup`）自动同步源码，构建配置位于 `ios/Config/*.xcconfig`（本机签名放 gitignore 的 `ios/Config/Local.xcconfig`）。

### Desktop

- **三进程与安全边界**：`src/main/` + `src/preload/`（零依赖 `contextBridge`）+ `src/renderer/`（zustand + React），共用契约放 `src/shared/`。`contextIsolation` / `nodeIntegration: false` / `sandbox` / `webSecurity` 固定不变，渲染层不直接碰 Node/Electron、网络请求由主进程发出；由 `tests/preload-sandbox.test.ts` 与 `tests/protocol-purity.test.ts` 守护。打包细节（esbuild 单文件打包 daemon、`extraResources`、三份 tsconfig、皮肤系统）见 `desktop/README.md`。
- **启动与版本兼容**：恢复已保存连接 → **上次选中的主机优先**（远程不可达时停连接页，不自动顶替为本机）→ 本机无 daemon 时探测/自动启动（默认落「个人空间」，不询问目录）。**不要求 app 版本 == daemon 版本**，差异靠协议向后兼容兜底。

## 关键设计决策（速览）

- **权限审批**：Session 独立模式 `readOnly` / `auto`（默认）/ `bypass`，由 `permissions/evaluator.ts` 统一裁决并落 `PermissionManager`（Claude 走 PreToolUse hook 轮询、Codex 走 app-server approval、DeepSeek / Antigravity 走 ACP `session/request_permission`、Builtin 进程内审批）。`readOnly` 放行 `Read`/`Grep`/`Glob`/`WebSearch`/`WebFetch`/只读 Bash 并硬拒绝写操作与高副作用工具；`auto` 自动放行工作区编辑、常规开发 Bash、联网查询与常规 MCP，仅对高危/不可逆 Bash（`rm -rf`/`git push`/`sudo` 等）、用户级 `save_skill` 与高危 MCP（`paboot_tasks`/`delete_todo`/`memory_forget`）弹审批；`bypass` 全放行（`server-strict` 默认降级为 `auto`）；「允许全部」为 Session + toolName 级持久化 grant，默认/超时拒绝。Bot 级 `readOnly` 与 `untrusted_input` 硬边界始终优先生效；**读（`Read`/`Grep`）不门控**，工作区边界只约束写入。
- **工作空间与空间模版**：显式 `--workspace` 权威；无显式目录时默认内置「个人空间」（`family=life`，`<dataDir>/spaces/life/workspace`）。空间定义通过 `spaces/<key>/space.json` 随包分发，分 `mode: 'singleton'`（内置单例，不可删但可停用）与 `mode: 'reusable'`（可复用空间模版，如 `fullstack`，可 1:N 套用到多个工作区，自动创建预设 Bot、初始化规范文档、挂载只读 `skills/` 与 UI 快捷入口）。多仓库场景支持 `managedCwd: true` 在 `<dataDir>/managed/<id>` 创建独立托管主目录并附加多个代码仓库 `dirs`（删除工作区仅清理知识根 `<dataDir>/workspaces/<id>`，不动托管代码目录）；Bot `cwd` / `extraDirs` 可落在工作区任一授权根目录内。默认工作区可删（自动切兜底工作区），`?cascade=1` 才级联删会话。Session 绑定 `workspace_id + cwd` 且 `cwd` 必在所属 Workspace 内；客户端本地记上次所选工作区，不展示「设为默认」。工作区介绍通过白名单端点 `GET/PUT /api/workspaces/:id/instructions` 读写主目录 `CLAUDE.md` 与 `AGENTS.md`（内置/托管空间在 stub 状态下直接读写知识根 `WORKSPACE.md`；保存同步写入两份，不兼容单数 `AGENT.md`）。技能优先级为 `workspace > template > user`。
- **多 Bot 房间与断线续传**：旧 `/api/chat` 已移除，统一走房间协议——`POST /api/sessions/:id/turns` 触发单/多 Bot 并发（支持 `@` 本机及跨机共享 `agent_profiles`），`GET /api/sessions/:id/stream?after=` 单连接多路复用房间帧并按 `roomSeq` 续传，单 run 支持 `GET /api/runs/:id/stream?after=`；取消走 `/api/sessions/:id/cancel`、`/api/tasks/:id/cancel` 或 `/api/runs/:id/cancel`。客户端断开后 run 继续跑，事件按 `(run_id, seq)` 持久化。房间内支持按 Bot 独立清空上下文/切换 runtime（运行中拒绝）；多视角评审走内阁会议（`panels/`）并联动 `knowledge` 计划流。
- **定时任务**：daemon 内 `scheduler.ts`（30s tick、5 段 cron）调度，绑定独立会话（删会话连带删任务），执行请求 `bypass` 但受安全 profile 约束；新建走 AI 配置会话 + MCP 桥（详见 `daemon/docs/scheduled-tasks.md`）。
- **会话与 Token**：`native_session_id`（房间各 Bot 在 `session_agents`）存对应 runtime 自身会话 id（Claude session / Codex thread / DeepSeek & Antigravity ACP session / Builtin transcript），不导入本机 Claude TUI 会话。**runtime 会话随 paboot 会话同生共死**：删除会话（含工作区 `?cascade=1`）、按 Bot 清空上下文、切换 Bot runtime 时，后台经 `RuntimeDriver.deleteNativeSession` 不可恢复地删掉对应的 runtime 会话记录（Claude 无官方接口，按会话 UUID 删文件；Codex `thread/delete`→`archive`；ACP 仅在声明 `session/delete` 时调用），刻意取代旧的「保留 transcript 供本机续接」，客户端确认文案须写明（详见 `daemon/docs/runtimes.md`）。Token 持久化在 `<data-dir>/token`，分 operator / agent / server 三角色（详见 `daemon/docs/configuration.md`）。

## 部署（作者本机私有工作流）

> `.claude/` 已 gitignore，开源读者忽略本节；完整脚本与参数见 `.claude/skills/deploy/SKILL.md`。

- **触发时机**：仅用户明确要求「发布 / 部署 / 发版」时执行。
- **公开分发红线**：**禁止代发 npm 公共仓**，也不要主动建议、提示或输出发布 npm 的命令。
- **客户端对话保护**：从客户端对话发起发布时，**必须走 `.claude/skills/deploy/scripts/chat-deploy.sh`**，不要直接跑 `deploy.sh`（重启 daemon 会杀掉当前 agent）。
- **版本源（统一语义化并入库）**：Android `android/version.txt`（正式包 versionCode/versionName 须高于本地 debug `1`/`0.0.0-*`）、daemon `daemon/package.json`（同步 `daemon/src/version.ts`）、Desktop `desktop/package.json`（不做应用内自更新）。

## git 提交规范

遵循 Conventional Commits：`<type>(<scope>): <subject>`（type 小写英文，冒号后空一格，不加句号）。

- **type**：`feat` / `fix` / `refactor` / `docs` / `chore` / `test` / `perf`（不用 `modify`）。
- **scope**：可选，`daemon` / `android` / `desktop` / `ios` / `docs`；跨端或全局改动省略。
- **subject**：**英文**祈使句、首字母小写；多点改动只写主干 1～2 项并用 ` & ` 连接（如 `feat(android): add pull-to-refresh & fold old sessions`）。
