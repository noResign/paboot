# paboot daemon 技术方案

> 面向维护者和后续接入客户端的开发者，代码在 `daemon/`

| 文件 | 章节 |
|---|---|
| 本文 | 概述 · 总体架构 · 核心模块 · 目录结构 · 安装使用 · 构建 / 运行 · 已知限制 |
| [runtimes.md](runtimes.md) | 运行时接入（三条路径 · DeepSeek / Antigravity · 会话清理 · MCP · 图片 · 模型参数） |
| [builtin-runtime.md](builtin-runtime.md) | 内置运行时（Builtin）：提示词双通道 · AgentKernel 循环/缓存/护栏 · Compaction · 原生工具 · 安全边界 |
| [protocol.md](protocol.md) | 数据模型 · HTTP/SSE 协议 · 会话与跨端续接 · 运行信息文件 |
| [context.md](context.md) | 上下文装配契约（ContextAssembler）：顺序 / 归属 / 去重 / 预算 / runtime 规则 |
| [debug.md](debug.md) | 实时上下文监控 `/debug`：使用方式 / 采集与内存 / 页面字段 / API（纯内存） |
| [llm.md](llm.md) | 共享 LLM 层：类型契约 / provider 目录 / 凭据（只写不读）/ registry / `none` |
| [knowledge.md](knowledge.md) | K0 curated 知识：磁盘布局 / `.meta.json` 治理 / 扫描 / API / 指针注入 / 附加目录 |
| [panels.md](panels.md) | 内阁：会议数据模型 / 组阁 / 多轮编排 / panel API / save_plan 联动 |
| [memory.md](memory.md) | Memory M0 – M2：捕获 / 抽取 / 观察与摘要 / 去重与冲突 / 实体 / brief 与召回 / API / 配置与边界 |
| [todos.md](todos.md) | 全局待办：数据模型 / REST / MCP `paboot_todos` / 与定时任务的区别 |
| [mcp.md](mcp.md) | 用户自定义 MCP server：stdio / 远程、注入矩阵、安全、测试 |
| [skills.md](skills.md) | 技能：全局 + 工作区、链接到 Claude/Codex/DSH/Antigravity、builtin 白名单 |
| [permissions.md](permissions.md) | 权限审批 · 安全模型 |
| [configuration.md](configuration.md) | 配置参数参考 |
| [docker.md](docker.md) | Docker 部署（镜像只含 daemon；默认工作区隔离，可选挂宿主机项目） |
| [windows.md](windows.md) | Windows 兼容：shell / `.cmd` 解析 / 进程树 / 停机 |

## 概述

`daemon` 是一个跑在 macOS/Linux/Windows 本机的守护进程：它驱动编码 agent，把输出解析成统一的
流式事件，通过 HTTP/SSE 推给客户端（Android / iOS / 桌面），并支持会话续接、断线重连、
取消、工具审批、多 agent 并发。

驱动方式有两条：`spawn` 本机已安装的 agent CLI（已接入 Claude Code、Codex 与 DeepSeek Harness），
或使用跑在进程内的 **builtin runtime**（`runtimes/builtin/`，无需任何外部 CLI，只依赖模型
provider 的 HTTP 接口，自带工具 / MCP / Skill）。

核心定位：**「一个客户端，操纵你所有的 agent」**。

**关键心智模型**：客户端只是入口，任务在电脑上执行。**客户端断连不影响任务，多客户端一体化设计**——daemon 继续跑，重连后能续上，多客户端内容一致，随时切换客户端进行会话。

## 总体架构

```
客户端 (Android / iOS / 桌面)
   │  HTTP(S) + Bearer token
   │  POST /api/chat              (发指令，返回 SSE)
   │  GET  /api/runs/:id/stream   (重连：回放 + 续直播)
   ▼
┌────────────────────────────────────────────────────────┐
│ daemon (Node >=24.9 + Express + node:sqlite，零原生依赖)  │
│  ├─ auth.ts           Bearer token（常量时间比较 + 失败冷却）│
│  ├─ db.ts             SQLite（会话/消息/运行/事件/审计）   │
│  ├─ permissions.ts    工具审批 + auto-allow + 超时拒绝    │
│  ├─ run-notifier.ts   runId → 多个 SSE 订阅者（fan-out）  │
│  └─ runtimes/   engine(claude) / session(codex|deepseek) →事件│
└────────────────────────────────────────────────────────┘
   │ spawn(cli, [...], { cwd: session.cwd })
   ▼
本机编码 agent（Claude Code 无头 -p；Codex app-server；DeepSeek Harness dsh acp）
```

数据流：

```
用户发消息 → POST /api/chat
  → 解析会话 → 创建 run → spawn agent（cwd = workspace）
  → agent stdout → createParser → NormalizedEvent → 持久化(events) + SSE 推送 + fan-out
  → agent exit → 发 terminal status → res.end()
```

## 核心模块

| 目录 / 文件 | 职责 |
|---|---|
| `index.ts` | 入口：加载 .env → 解析 CLI → loadConfig → 建 Db/registry → 探测运行时 → startServer |
| `version.ts` | 版本号（package.json 唯一来源）；**必须留在 src 根**，见下方说明 |
| `permission-hook.ts` | 独立可执行入口：PreToolUse hook（被按路径 spawn） |
| `app/` | 组合根与进程生命周期：`cli`（参数解析）、`config`（env+CLI 合并、token）、`context`（`AppContext`）、`data-dir-lock`、`runtime-info`、`server`（Express 组合根） |
| `http/` | HTTP/SSE 传输原语：`auth`（Bearer 鉴权 + 按来源失败冷却）、`cors`、`sse`（帧写入 + 终态判断） |
| `platform/` | 无领域依赖的共享原语：`log`、`network`（监听地址翻译）、`paths`、`executable`（跨平台 spawn / `.cmd` 解析）、`shell`（命令任务 shell）、`process-tree`（进程树终止） |
| `db/` | 持久化：`db.ts`（`node:sqlite`）、`dto.ts`（run DTO 映射）、`model-selection.ts`、`server-id.ts` |
| `workspaces/` | 工作区领域：`workspace` / `workspace-service`（路径校验、目录选择）、`changes`（git 改动/diff）、`file-browser`（目录懒加载与文件读取） |
| `spaces/` | 内置空间与空间模版：`load`（`space.json` / `bots/*.json` / `skills/` / `bin/` / `mcpServers` / `ui`）、`bundled`（随包 + `<dataDir>/custom-spaces/` + `PABOOT_EXTRA_SPACES_DIRS` 扫描）、`capabilities`（`SpaceCapabilityRegistry` + `capability.mjs` 自动加载，路由强制 `/api/` 鉴权边界）、`ensure`（单例启动 ensure、增量同步与下线降级）、`seed`（按 SHA-256 hash 落盘与平滑升级）、`apply`（套用 / 切换 / 解绑 / 重置）、`registry`（运行期模版与空间 MCP 注册表）、`run-env`（per-run `bin` PATH）、`identity`（`isBuiltinSpace` / `isPersonalSpace` / `workspaceSpaceKey`） |
| `runs/` | run / session 领域：`run-service`（chat/scheduler/command 共用生命周期）、`space-context`（空间能力上下文 prelude 与空间级 MCP 组装）、`run-notifier`（SSE fan-out）、`session-runs`（在跑 run 按 session 索引）、`session-title`、`session-destroy`（会话删除唯一入口：取消 run → 关房间流 / 拒审批 → 事务删库 → 清 spill 与附件；`db/` 以外不得直接调 `db.sessions.deleteSession`，覆盖面由 `tests/session-delete.test.ts` 守护）、`native-session-cleanup`（删会话后在后台删除各 runtime 自身的会话记录） |
| `rooms/` | 房间流与 turn 派发：`session-events`（订阅者 fan-out、帧落库、回放游标）、`dispatch-turn`（`/turns` 与「建会话带首条 prompt」共用的校验 + `createTurn` + 启动 run） |
| `permissions/` | 权限领域：`permissions`（`PermissionManager`）、`evaluator`（统一工具审批裁决与高危操作守卫）、`read-only`（只读工具名与 ACP 别名白名单）、`permission-mode`（产品模式 ↔ CLI 模式与旧值兼容）、`hook-matcher`（Claude PreToolUse hook 匹配器）、`security-profile`（`local` / `server-strict`）、`tool-grants`（grant key 映射）、`command-safety`（只读与高危 Bash 判定） |
| `context/` | 上下文装配：`types`（section / 排序 / 预算）、`assembler`（合并 / 去重 / 整段裁剪）、`prelude`（`<paboot-memory-context>` 包装）、`semantic`（runtime 无关的语义上下文收集层：knowledge / plan / memory index） |
| `memory/` | Memory M0 – M2：`memory.db` schema / store、`settings`（workspace 开关）、`read-policy`（dev / life 跨读）、scope 解析、捕获过滤与 ingest、LLM 抽取 worker、observation / summary、去重与冲突 / 实体、brief / 按轮召回 / 检索阶梯；见 [memory.md](memory.md) |
| `llm/` | 共享 LLM 层：`types`（request / chunk / completion / usage）、`catalog`（provider / 模型 id）、`credentials`（env / providers.json，密钥只写不读）、`registry`（含 `none`）；adapter 在 P3.1 |
| `knowledge/` | K0 curated 知识：`paths`（根 / slug / containment）、`manifest`（`.meta.json` 原子读写 / hash）、`store`（扫描 / 读写 / verify / 永久删除 / export）、`index`（confirmed → ContextSection）、`zip`（无依赖导出） |
| `scheduling/` | 定时任务领域：`scheduler`（30s tick + 启动对账）、`schedule`（cron 校验/求值）、`task-config`（AI 配置会话 prompt） |
| `mcp/` | MCP 模块：`injection.ts`（每 run 的 `ToolServerSpec` 组装 + 各 runtime 注入参数）、`stdio-server.ts`（通用 stdio server loop）、`gate.ts`（memory 自 gate）、`context.ts` / `types.ts`、`servers/paboot_tasks/`、`servers/paboot_memory/`；后续 MCP server 按真实名称建同名目录 |
| `routes/*.ts` | HTTP/SSE 边界，按域拆分（完整清单见 [protocol.md](protocol.md) 的端点表） |
| `runtimes/` | runtime 插件层：`engine`（argv 通用生命周期）、`registry`、`drivers`（driver 装配点）、`active-runs`、`stdio-rpc`、`claude/`、`codex/`、`deepseek/`、`command` |
| `types/api.ts` + `types/api/*.ts` | 传输契约：按域拆分的 DTO / 事件 union，`api.ts` 以 `export type *` 统一导出（原有导入路径不变） |

## 目录结构

```
daemon/
├─ src/
│  ├─ index.ts            入口（.env → CLI → config → server），bin 指向 dist/index.js
│  ├─ permission-hook.ts  PreToolUse hook（→ dist/permission-hook.js）
│  ├─ version.ts          版本号（package.json 唯一来源）；路径敏感，必须留在 src 根
│  ├─ app/                组合根 + 进程生命周期（唯一允许认识所有模块的层）
│  │  ├─ cli.ts / config.ts / context.ts
│  │  ├─ data-dir-lock.ts / runtime-info.ts
│  │  └─ server.ts        Express 组合根
│  ├─ http/               auth / cors / sse
│  ├─ platform/           log / executable / shell / process-tree / network / paths（无领域依赖）
│  ├─ db/                 db / dto / model-selection / server-id
│  ├─ workspaces/         workspace / workspace-service / changes / file-browser
│  ├─ spaces/             内置空间与模版：load / ensure / seed / apply / registry / run-env / identity
│  ├─ runs/               run-service / run-notifier / session-runs / session-title / session-destroy / native-session-cleanup
│  ├─ permissions/        permissions / evaluator / read-only / permission-mode / hook-matcher / security-profile / tool-grants / command-safety
│  ├─ context/            ContextAssembler 契约 + 纯函数（顺序 / 去重 / 预算）+ semantic 语义上下文收集层
│  ├─ llm/                共享 LLM 层：types / catalog / credentials / registry（adapter 在 P3.1）
│  ├─ memory/             Memory scope 解析 helper（P4 路由的前置）
│  ├─ knowledge/          K0 curated 知识：paths / manifest / store / index / zip
│  ├─ scheduling/         scheduler / schedule / task-config
│  ├─ mcp/                MCP 模块
│  │  ├─ injection.ts     每 run 的 server 组装 + 各 runtime 注入参数
│  │  ├─ stdio-server.ts  通用 stdio MCP server loop
│  │  ├─ gate.ts          memory 的内部审批 gate
│  │  ├─ context.ts / types.ts
│  │  ├─ servers/paboot_tasks/        → dist/mcp/servers/paboot_tasks/server.js
│  │  └─ servers/paboot_memory/       → dist/mcp/servers/paboot_memory/server.js
│  ├─ rooms/              房间流 fan-out + turn 派发（/turns 与建会话首条共用）
│  ├─ routes/             HTTP/SSE 边界（按域拆）
│  ├─ runtimes/           engine / registry / drivers / active-runs / stdio-rpc + claude/ · codex/ · deepseek/ · command
│  └─ types/api/          传输契约：按域拆分的 DTO（api.ts 统一 export type *）
├─ tests/                Vitest 单测（含 architecture.test.ts 分层守卫）
├─ docs/                 daemon.md（索引）+ protocol / context / llm / knowledge / permissions / runtimes / scheduled-tasks / configuration
├─ .env.example          配置模板
├─ package.json / tsconfig.json / vitest.config.ts
└─ dist/                 构建产物（`paboot` bin 指向 dist/index.js）
```

> `version.ts` 留在 src 根：`createRequire('../package.json')` 在 tsc 产物（`dist/version.js`）
> 和桌面端 esbuild 单文件产物（`dist/index.js`）两种形态下都能解析到与 `dist/` 同级的
> `package.json`；移入子目录会破坏其中一种。

### 分层与依赖规则

- `app/` 是唯一组合根，可以认识所有模块；其他层对 `app/` 只允许 `import type`。
- `db/` 不依赖 `routes/`、`runtimes/` 和业务领域。
- `runtimes/`、业务领域不依赖 `routes/`。
- `types/`、`platform/` 是叶子；`http/` 只依赖 `http/`、`platform/`、`types/`。
- `index.ts`、`permission-hook.ts` 只做进程装配，不承载业务逻辑。
- `tests/architecture.test.ts` 会扫描 import 并强制以上规则。

### 扩展落点

- **新业务领域**：`src/<domain>/` + `src/routes/<domain>.ts`；需要持久化时在 `db/` 增加方法。
- **新 runtime**：`src/runtimes/<id>/` + `runtimes/registry.ts` 注册 + `runtimes/drivers.ts` 装配；
  路由/引擎/持久化不动。
- **新可执行进程**：`src/<name>.ts`（与 `index.ts` 同级），同步更新 `ctx` 路径与桌面端
  `bundle-daemon.mjs` 的 entries 列表。
- **新 MCP 工具**：在 `mcp/servers/<server-name>/tools/` 加一个文件，并在同目录 `tools/index.ts`
  注册；`server.ts` / `injection.ts` 不动。
- **新 MCP server**：`src/mcp/servers/<server-name>/server.ts` + `tools/`，在 `mcp/injection.ts`
  注册启动 spec；同步 `ctx` 中的 server 路径（当前为 `paboot_tasks` / `paboot_memory`）与桌面
  打包 entries。需要审批的 server 用 `mcp/gate.ts` 自 gate；builtin runtime 会跳过它。
- **新共享原语**：`src/platform/`（必须保持无领域依赖）。

## 安装使用（装并配置 Claude Code / Codex / DeepSeek Harness 之一，或只给 builtin 配一个模型 API Key）：

```bash
npx @noresign/paboot --help             # 免安装试用
npm install -g @noresign/paboot         # 装成全局命令（命令名仍是 paboot）
paboot --workspace /path/to/project --token <strong-token>
```

`.env` 配置（运行目录下自动加载）：

```bash
cp .env.example .env && vim .env
paboot
```

## 本地构建 / 运行

```bash
cd daemon
pnpm install
pnpm dev        # tsx watch src/index.ts
```

## 已知限制 / 后续

- 只读 Bash 白名单是内置默认，可考虑做成配置文件（`.paboot/policy.json`）可增减。
- 权限模式与「允许全部」均为 **Session 级**；切换 Workspace 或新建 Session 不会继承旧 Session 的 grant。
- 权限审批依赖 Claude Code 的 PreToolUse hook 格式，需随 CLI 版本演进同步探测/适配。
- **`workspace` 不是沙箱**（见 [permissions.md](permissions.md) 的「安全模型」）——文件级隔离需 OS 层沙箱。
- Android 已实现 M1、桌面端（Electron）已接入；iOS 预留。传输契约（`types/api.ts`）是跨端唯一真源，各端据此接入。
