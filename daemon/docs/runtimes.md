# daemon 技术方案 · 运行时接入

> 索引见 [daemon.md](daemon.md)

## 运行时接入（三条路径）

运行时按驱动方式分三条路径，最后都产出同一份 `NormalizedEvent`。

**① argv + stdout 流式 CLI（`RuntimeAdapter`）**——`runtimes/types.ts` 定义接口，实现它并在
`registry.ts` 的 adapter 表注册一行：

| 成员 | 职责 |
|---|---|
| `id` / `name` / `bin` | 标识与可执行文件名 |
| `detect(env)` | 探测版本 / 认证 / 能力 flag（从 `--help` 解析） |
| `buildArgs(ctx)` | 拼 spawn 命令行（各 CLI argv 不同） |
| `createParser(onEvent)` | 把运行时私有 stdout 翻译成 `NormalizedEvent` |
| `encodeUserMessage(text)` | 把 prompt 编码成该运行时的 stdin 格式 |
| `keepStdinOpen` | stream-json 类运行时保持 stdin 打开以支持中途追加 |

通用 `engine.ts` 只负责运行时无关的部分：spawn、stdio 接线、`turn_end` 时关 stdin、
SIGTERM→SIGKILL 取消、退出码分类、**空闲看门狗**。目前只有 `runtimes/claude/`
（detect / stream / adapter）走这条路。

**② RPC 对等进程（`RuntimeDetector`）**——Codex 走 `codex app-server` 的 stdio JSON-RPC，
DeepSeek Harness 走 `dsh acp`（ACP v1），Antigravity 走 `agy acp`（ACP v1，同样是换行分隔
JSON-RPC）。它们都没有 argv 可拼、也没有逐行 stdout 可解析，所以不实现 `RuntimeAdapter`：
`registry.ts` 用 `RuntimeDetector` 登记它们（回答「装没装」「有哪些 model」），运行由
`runtimes/codex/session.ts` / `runtimes/deepseek/session.ts` / `runtimes/antigravity/session.ts`
自行驱动。Codex 在需要目录时短启 app-server 调 `model/list`；DeepSeek 和 Antigravity 的默认
目录是静态的，由 Registry 缓存。三者共用 `runtimes/stdio-rpc.ts` 的通用 peer 传输（请求 /
响应 / 通知 / 服务端反向请求）。
**③ 进程内 runtime（Builtin）**——`runtimes/builtin/` 不 spawn 外部 CLI：`AgentKernel` 直接调用
共享 `llm/` provider，执行原生工具、MCP server、skill 与图片输入，transcript 落在主库的
`native_*` 表。它照样注册 `RuntimeDriver`，并和其他 runtime 消费同一份 per-run
`ToolServerSpec[]`（MCP 由进程内 `McpToolProvider` 挂载；server 侧看到
`PABOOT_RUNTIME=builtin` 会跳过自己的审批 gate）。

builtin 的原生工具：`Read` / `Write` / `Edit` / `Bash` / `Grep` / `Glob` / `TodoWrite` /
`WebSearch` / `WebFetch` / `AskUserQuestion`。
Write / Edit 覆盖已有文件前必须在本会话 Read 过（readFiles 从 transcript 重建，重启不丢）；
Bash 复用平台 shell 与进程树取消，环境变量只透传白名单，超限输出写 `~/.paboot/spill/`；
Read / Grep / Glob / TodoWrite 免审批，Bash 的只读命令自动放行，其余按 Session 权限模式审批。
只读 agent（`readOnly`）不挂 Write / Edit；Bash 仍然可用，但只放行同一份只读白名单，
任何可能修改状态的命令直接拒绝（而不是询问）。

**内置空间的命令（`bin`）**：定义里的 `space.json` 可声明 `bin`（相对定义目录）。属于该空间的
会话在 spawn 时把该目录**追加**到 PATH —— 只写进本次 run 的子进程环境，系统命令始终优先，
daemon 自身 `process.env`、shell 配置和其它会话都不变，run 结束即消失。builtin 的 Bash 与
Claude / Codex / DeepSeek 的 spawn 共用同一份 per-run env（`RuntimeDriverRequest.env`）。

`WebFetch` 后端可插拔，两个实现共用同一接口：

- **provider 后端**（`auto` 优先 / `provider`）：用当前模型 provider 的地址推导
  `<origin>/v1/tools/fetch`，在服务商侧抓取并返回 Markdown，天然无法访问内网 / 回环。
- **本地后端**（`http`，或 `auto` 在 provider 无可用 key 时回退）：由 daemon 进程直连，
  **可访问内网与回环**，免 Key 不计费。回退时记 warn 日志，因为可达范围变了。
  文本 / JSON / XML 原样返回，HTML 用 turndown + GFM 转成 Markdown（PDF 等二进制拒绝）；
  HTML 转换是同步的，所以有 20 万字符与 512 层嵌套两道硬护栏。同源重定向 ≤ 3 跳、跨源拒绝、
  URL 2048 字符上限、拒绝带凭证的 URL、响应 2 MiB / 20 万字符上限、不带 cookie 与
  `Authorization`。工具的 description 会随后端切换，模型据此知道能碰什么。
- 显式 `provider` 不可用时**不回退**，返回明确错误。

`WebSearch` 使用同一套 provider 后端推导：`POST <origin>/v1/tools/search`，只返回标题 /
URL / 摘要，**不拉整页正文**；要读某条结果再调 `WebFetch`。它没有本机后端，provider 无 key
或地址不可推导时**不注册工具**（而不是注册一个永远失败的工具）。与 `WebFetch` 一样标记为
`network` 副作用，在 `readOnly` / `auto` / `bypass` 下均默认自动放行。Builtin 模型同时支持通过
`modelParameters.reasoningEffort` 透传推理强度（Anthropic 映射为 `thinking.budget_tokens`，OpenAI 兼容接口映射为
`reasoning_effort`，网关不支持时自动回退重试）。

会话标题：首轮用户消息后自动生成并落库，失败时保留 `titleFromPrompt` 的截取结果。只有标题
仍是「prompt 截取值」时才会覆盖，用户改过的标题不会被冲掉。

- **builtin**：driver 用本次 run 的模型发一次**无工具**的小请求（标题与对话同一个 provider）。
- **直连 runtime**（Claude Code / Codex / DeepSeek）：daemon 侧没有该对话的 provider，所以由
  `run-service` 在 `startSessionRun` 里统一用**后台模型**（与记忆整理同一个 `memory_model`）
  生成。没配置后台模型时保持默认标题，按记录模式处理。房间一轮里多个 agent 并发启动时只发一次。

`AskUserQuestion` 是**阻塞式**：工具创建一条 pending `UserInput` 权限记录，发 `question` 事件
（带 `permissionId`），等待客户端通过权限决策端点回填结构化答案，答案作为该调用的 `tool_result`
让模型在同一个 run 里继续。Claude 等 headless runtime 不支持阻塞，仍走「答案作为下一条消息」。
Codex 的 `item/tool/requestUserInput` 也走同一条事件与卡片（不再是 `UserInput` 模态框）。
工具预算与 spill 保留期在 [configuration.md](configuration.md) 的 `builtin.json` 中配置。

**长会话**：接近模型窗口时先在渲染层把旧的超大工具结果换成占位（保留 spill 指针），仍超阈值
再按 turn 边界把更早的前缀摘成一段写进 `native_compactions`；原文不删，重启后按
`through_seq` 恢复为「摘要 + 最近消息」。provider 请求按 stable → dynamic → 摘要排序，
但**显式缓存断点当前关闭**（不传 `cache_control`）；以后需要时再恢复。细节与阈值见
[configuration.md](configuration.md) 的 `context.compaction`。

所有运行时都通过 `RuntimeDriver` 注册执行驱动，`routes/chat.ts` 只按 id 取
`registry.driver(id)` 并调用 `start`，**接入新运行时不需要改 chat 路由**。

**事件流是 runtime 无关的**：客户端只认 `NormalizedEvent`，不感知底层是哪个 CLI。

## DeepSeek Harness（ACP）

**前置**：Node `>=24.9`，`npm install -g @deepseek-ai/dsh`；首次 `dsh acp` 会自动初始化
`~/.dsh/profiles/acp`。模型凭据用 `DEEPSEEK_API_KEY` 环境变量，或由 `dsh web` 的
**设置 → 模型** 写入 `~/.dsh/.credentials.yaml`。`dsh` 和 `claude` / `codex` 一样按
daemon 的 PATH 查找；源码构建用 `pnpm link --global` 暴露到 PATH。ACP 基础能力不依赖
profile 里的 pnpm 插件安装。

**进程与续接**：每次 run 启动一个 `dsh acp`，按 run 传 `DSH_PERMISSION_MODE`。首次
`session/new` 返回的 ACP session id 存入 `sessions.native_session_id`；后续 run 用
`session/resume`（要求同一个绝对 cwd，不回放历史）。run 结束前调用 `session/close`，
确保 DSH 持久化落盘。

**权限**：paboot 的产品模式映射到 DSH 原生 preset——

| paboot | `DSH_PERMISSION_MODE` | 效果 |
|---|---|---|
| `readOnly` | `read-only` | 只读沙箱，写操作与非只读命令硬拒绝 |
| `auto` | `workspace-write` | 工作区内常规读写与命令自动放行，高危/越界操作经统一 evaluator 审批 |
| `bypass` | `danger-full-access` | 关闭沙箱，DSH approval policy 为 `never` |

DSH 的 `session/request_permission` 只带 `callId`，但它保证先发 `tool_call` update；
驱动用缓存补全 toolName / rawInput，再经 `permissions/evaluator.ts` 与 `PermissionManager` 裁决。

**模型**：`session/new` / `session/resume` 后按需调用 `session/set_config_option`
（`configId=model` / `reasoning_effort`）。model 值是 ACP 的不透明选择器
（`["deepseek-official","deepseek-v4-flash"]`），daemon 原样存储和透传；静态目录包含 ACP
profile 的默认模型和 `packages/llm/llm-deepseek/src/models.ts` 的内置条目
（`deepseek-v4-flash` / `deepseek-v4-pro` / `deepseek-flash`），推理档位
`off/low/high/max`。如果 DSH 跟随服务端模型列表或配置了第三方 provider，静态目录可能落后；
会话不选模型时始终使用运行时默认。

**MCP**：`paboot_tasks` 直接映射成 `session/new.mcpServers` 的 stdio 条目
（`{name, command, args, env:[{name,value}]}`）。

**限制**：ACP 不接受 `additionalDirectories`，工作区额外目录只能通过提权审批访问；
DSH 默认不会为 MCP 工具发起审批；ACP 只推送**已提交**的
assistant message / thought，不是 token 级增量，长回复会在模型步骤结束时成块出现（也正因如此，
空闲看门狗把「有工具在跑」视为活动，避免长命令被误杀）。

## Antigravity（ACP）

**前置**：安装 Antigravity CLI（`agy`）并加入 daemon 的 PATH；首次使用前需完成本地认证
（运行 `agy` 或 `agy acp --login` 登录，或配置 `GEMINI_API_KEY`）。

**进程与续接**：每次 run 启动一个 `agy acp`。首次 `session/new` 返回的 ACP session id
存入 `sessions.native_session_id`；后续 run 优先调用 `session/resume`（若服务端仅声明
`loadSession` 或不支持 `session/resume` 则回退到 `session/load`）。run 结束前尝试调用
`session/close`。

**权限与模式**：若 `session/new` 返回 `modes.availableModes`，驱动会自动按 paboot 权限模式
调用 `session/set_mode` 匹配对应模式；同时服务端反向发起的 `session/request_permission`
统一经由 `permissions/evaluator.ts` 与 `PermissionManager` 裁决（`readOnly` 硬拒写入与高副作用调用，
`auto` 放行常规读写与命令并对高危操作审批，`bypass` 放行，受污染输入始终拦截高风险工具）。

**模型与参数**：探测时优先调用 `agy models` 动态获取本机可用模型列表（含 `isDefault` 与各模型
`reasoningEffort` 档位），失败或不可用时回退内置静态目录；驱动根据 `session/new` 返回的 `configOptions`
自动决定是独立设置 `reasoning_effort`/`effort` 配置项，还是拼成 `<model>-<effort>` 通过
`session/set_config_option` 传入。会话不选模型时始终使用 `agy` 当前默认模型。

**MCP**：与 DeepSeek 一样通过 `session/new.mcpServers` 传入 stdio/http/sse 条目。注意
`agy acp` 对 `session/new` 传入的 MCP server 采用全量 eager 加载，避免一次性注入过多大型
自定义 server 触及 eager token 上限。

## 命令任务（内部 runtime）

`runtimes/command.ts` 注册为 id `command` 的 `RuntimeDriver`，标记 `internal: true` /
`requiresDetection: false`：`/api/chat` 拒绝客户端直接使用，只有调度器会启动它。它 spawn
`/bin/sh -c <command>`（独立进程组，取消时 SIGTERM → 3s → SIGKILL），把 stdout/stderr 以
`text_delta` 写入事件流，结束时补 `tool_result`（只带 exit code）。run / events / cancel
全部复用 `startSessionRun`。

## 删除会话时清理 runtime 自身的会话记录

paboot 删除会话（单删或工作区级联）后，会在**后台**把该会话拥有的 runtime 会话一并删掉
（`runs/native-session-cleanup.ts`）。要删的 id 来自 `sessions.native_session_id` 和房间各 Bot 的
`agent_threads.native_session_id / native_thread_id`，在删库前读出。各 runtime 通过可选的
`RuntimeDriver.deleteNativeSession` 接入，只走官方 / 文档化途径：

| runtime | 方式 | 不支持时 |
|---|---|---|
| Claude Code | 删 `<CLAUDE_CONFIG_DIR 或 ~/.claude>` 下以会话 UUID 命名的条目：`projects/*/<id>.jsonl`、`projects/*/<id>/`、`file-history/<id>/`、`session-env/<id>/`、`todos/<id>-*.json`（非 UUID 直接拒绝） | — |
| Codex | 短启 `codex app-server` 调 `thread/delete` | 老版本无此方法时退回 `thread/archive`（移入 `archived_sessions/`） |
| DeepSeek / Antigravity | 短启 `dsh acp` / `agy acp`，`initialize` 声明了 `sessionCapabilities.delete` 才调 `session/delete` | 原样保留，记一条 info 日志（agy 1.6.0 尚未声明 delete） |
| Builtin | transcript 在主库 `native_*` 表，随删库一起清掉 | — |
| peer / command | 不涉及本机 runtime 会话，跳过 | — |

约束：

- 先等被取消的 run 退出（最多 30s）再删，避免退出中的 CLI 把 transcript 又写回来，或 Codex 因线程仍在用而拒绝。
- 若该 id 仍被别的会话或 Bot thread 引用，则跳过。
- 全局串行执行：级联删除大量会话时不会同时拉起一堆 CLI 进程。
- 尽力而为：失败只记 warn，不影响删除接口的返回，也不会回滚 paboot 侧的删除。
- 同一套清理也用于按 Bot「清空上下文」（`POST /api/sessions/:id/agents/:agentId/reset-context`）和
  切换 Bot 的 runtime（`PATCH /api/agent-profiles/:id` 改了 backend，会作用到它所在的每个房间）：被丢弃的
  runtime 会话随后在后台删除。两者在运行中都已拒绝；只改名称 / cwd 等不换 backend 的修改不会删任何东西。
- 从房间移除 Bot 或删除 Bot 定义时 thread 有意保留（历史可读），对应的 runtime 会话也保留，直到会话被删除。

## 通用工具桥（MCP）

daemon 按 run 组装 `ToolServerSpec[]`（内置 `paboot_tasks` / `paboot_todos` / `paboot_memory`，
最后追加用户自定义 server），每个 runtime 只负责把这份列表注册进自己的配置。`ToolServerSpec`
支持 stdio 与远程 http/sse，映射细则见 [mcp.md](mcp.md)。技能不走 MCP，而是链接到各 runtime
自己的 `.claude/.codex/.dsh` 技能目录，见 [skills.md](skills.md)：

- **Claude**：探测到 `--mcp-config` 后内联 JSON（env 携带
  `PABOOT_DAEMON_URL/TOKEN/RUN_ID`）。`paboot_tasks` 走既有 `mcp__.*` PreToolUse matcher；
  `paboot_memory` 被 matcher 排除，由 server 自己 gate；bypass 不挂 hook。
- **Codex**：通过 `codex app-server -c mcp_servers.<name>.*` 注入，并设
  `default_tools_approval_mode="approve"`——Codex 在 `approvalPolicy=never` 下会拒绝未预批准的
  MCP 调用。
- **DeepSeek Harness**：作为 `session/new.mcpServers` 的 stdio 条目传入（每次 resume 重新挂载）。
  DSH 不会为 MCP 工具本身发起审批，因此记忆写工具靠 `paboot_memory` 的 server 内部 gate。
- **Builtin**：`McpToolProvider` 直接消费同一份列表；原生 `ToolExecutor` 负责审批，server 读到
  `PABOOT_RUNTIME=builtin` 时跳过内部 gate，避免双弹。
- **未来 runtime**：实现「把 `ToolServerSpec` 注册进自己的配置」这一件事即可；工具实现、内部端点、
  调度完全复用。没有 MCP 的 runtime 可退回 CLI helper + `developer_instructions` 方案。

## 图片输入

用户消息可以带最多 8 张图片：客户端先 `POST /api/attachments`，再把 `attachmentIds` 放进
`POST /api/chat`。daemon 校验归属与数量后，按 runtime 转成原生格式：

| runtime | 传输 | 能力判断 |
|---|---|---|
| builtin | `LlmContentBlock.image`（providerImage base64） | 现有模型 `supportsImages` |
| Claude Code | stream-json user content 的 `{type:'image', source:{type:'base64', media_type, data}}` | `imageInput` = 探测到 `--input-format` |
| Codex | `turn/start.input` 追加 `{type:'localImage', path}` | app-server ≥ 0.160 |
| DeepSeek | `session/prompt.prompt` 追加 `{type:'image', data:base64, mimeType}` | initialize 的 `promptCapabilities.image` |
| Antigravity | `session/prompt.prompt` 追加 `{type:'image', data:base64, mimeType}` | initialize 的 `promptCapabilities.image` |

`runs.attachment_ids` 记录本轮的图片 id（`RunDto.attachmentIds`），历史消息据此回显；附件文件仍在
`<dataDir>/attachments/`，客户端按 id 鉴权拉取。图片只在第一轮 prompt 发送，steering 消息不带附件。

## 模型参数（可扩展）

`ModelOption` 除 `id` / `label` 外可带 `parameters: ModelParameter[]`，每个参数是一个
`{id, label, values[], defaultId?}` 描述符（例如 `reasoningEffort`）。约定：

- **目录由 runtime 声明**：argv runtime 通过 `detect().models` 返回，RPC runtime 通过
  `RuntimeDetector.listModels` 返回。某个能力没探测到（如老版本 Claude 没有 `--effort`），
  就不要声明对应参数。
- **daemon 只做通用存储与透传**：`sessions.model_parameters` / `runs.model_parameters` 是 JSON
  map，chat 请求体用 `modelParameters` 透传；不认识的参数 id 也保留，由 runtime 决定是否使用。
- **参数 id 保持 runtime 无关**（目前统一为 `reasoningEffort`），这样换模型/换 runtime 时客户端
  的选择语义一致。各 runtime 自己把它映射到原生机制：Claude → `--effort`，Codex →
  `turn/start.effort`。
- **客户端按描述符渲染**：新增参数（`serviceTier`、`contextTier` 等）不需要改协议或 UI 结构，
  只需 runtime 在目录里声明 + 在自己的驱动里读取。

新增 runtime 时，只要它的 `listModels` 返回带 `parameters` 的目录，并在 spawn/RPC 参数里消费
`modelParameters`，就自动获得模型与参数选择能力。
