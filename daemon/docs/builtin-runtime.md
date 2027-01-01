# daemon 技术方案 · 内置运行时（Builtin Runtime）

> 索引见 [daemon.md](daemon.md) · 运行时总览见 [runtimes.md](runtimes.md) · 配置见 [configuration.md](configuration.md) · 权限模型见 [permissions.md](permissions.md)

## 1. 定位与总体架构

`runtimes/builtin/` 是运行在 daemon 进程内的自研编码与工作区 Agent 运行时：不 spawn 任何外部 Agent CLI，直接经由共享 LLM 层（`src/llm/`）驱动 Anthropic / OpenAI 兼容模型，自带完整工具集、MCP 挂载、Skill 渐进披露、持久化 transcript、两阶段压缩与权限审批，对外通过 `RuntimeDriver`（id: `builtin`）产出与其他 runtime 一致的 `NormalizedEvent` 事件流。

### 模块布局

```
daemon/src/runtimes/builtin/
├─ driver.ts              RuntimeDriver 入口：解析模型/预算/路径策略/工具/MCP/上下文并启动内核
├─ defaults.ts / config.ts <dataDir>/builtin.json 配置模型与校验
├─ budget.ts              按模型窗口派生 system / runtimeContext / projectDocs / result 预算
├─ models.ts / detect.ts  模型解析与可用性探测
├─ prompt.ts              PromptSectionSpec 编译、信任层级（system > agent > workspace > external）、head/tail 分槽
├─ runtime-context.ts     RuntimeContextSource 收集、优先级排序、去重与预算裁剪
├─ context/               runtime-policy / assembly / environment / project-docs / semantic / room
├─ kernel/
│  ├─ agent.ts            AgentKernel 主循环（LLM 调用、缓存、工具编排、压缩、护栏、收尾）
│  └─ stream.ts           LLM chunk 流式消费（text / reasoning / reasoning_signature / tool_call）
├─ transcript/            DbTranscriptStore / projection / render（消息渲染、图片解析、旧工具结果裁剪）
├─ compact.ts             两阶段长会话压缩（Stage 1 裁剪旧大输出，Stage 2 按 turn 摘要）
├─ tokens.ts              CJK 感知 token 估算 + 基于真实 usage 的在线 EWMA 校准器
├─ tools/                 ToolRegistry / ToolExecutor（分段并发）/ 原生工具实现 / ReadFilesTracker / Spill
├─ mcp/                   McpToolProvider（stdio + 远程 MCP 统一桥接进 ToolRegistry）
├─ skills/                SkillsCatalogContextSource / load_skill / save_skill
├─ web/                   WebFetch（provider / 本地 http 双后端 + HTML→Markdown）/ WebSearch
└─ security/              PathPolicy（grants / denyRoots / allowRoots / unrestrictedRoots）/ hardDenyRoots
```

### 一次 Run 的数据流

```
run-service.startSessionRun
  └─ builtin/driver.ts (runBuiltin)
       ├─ 解析模型 & TokenCalibrator & BuiltinContextBudget
       ├─ 构造 PathPolicy（denyRoots / allowRoots / unrestrictedRoots / readOnly / peer 边界）
       ├─ 追加 user 消息到 native_messages（按 sessionId + agentId 隔离）
       ├─ 从历史 transcript 重建 ReadFilesTracker
       ├─ 装配 NativeToolProvider + McpToolProvider → ToolRegistry → ToolExecutor
       └─ AgentKernel.run()
            └─ for (;;)
                 ├─ 预算检查 / 触顶前无工具优雅收尾判定
                 ├─ assembleContext（纯读步复用缓存；写/Bash/MCP 或校准系数变化后刷新）
                 ├─ loadMessages（必要时触发两阶段 compaction）
                 ├─ provider.stream(request)  [promptCache: true + thinking 签名续传]
                 ├─ 持久化 assistant blocks（reasoning+signature / text / tool_call）
                 ├─ 若无 tool_call → 汇总 usage/cost → turn_end → 返回
                 └─ ToolExecutor.executeBatch（连续只读分段并发，写/执行屏障串行）
                      └─ Doom-loop 检测 → 写入 tool_result → 下一轮循环
```

---

## 2. 系统提示词与双通道上下文装配

Builtin 将系统侧信息分为 **System Prompt（策略通道）** 与 **Runtime Context（状态快照通道）**，两者在进入 LLM 前合并为 `system` / `systemParts`，但不写入对话历史表（避免反复膨胀 transcript）。

### 2.1 分层与信任优先级

`prompt.ts` 按 `PromptTrust` 强制保护：`system (3) > agent (2) > workspace (1) > external (0)`。低信任层不能覆盖高信任层的同 id 段落，预算超限时优先丢弃非 `system` 尾部段落。

全局默认段落（`context/runtime-policy.ts`）：

| Section ID | 位置槽 (`placement`) | 职责 |
|---|---|---|
| `global.safety` | `head` | 身份定位、事实诚实约束（禁止编造工具结果与输出） |
| `global.approval` | `head` | 权限边界说明、项目指令不可覆盖系统安全规则 |
| `global.execution` | `head` | 通用工程执行纪律：直接静默调工具不写过程旁白、实证优先于推测（可观测/可复现时不靠纯读代码猜测，`brief` 风格只精简表达不省略调查验证）、并行发起独立只读查询、文件读写搜索用专用工具而运行态观测/执行/验证用 `Bash`、改前读改后验、仅复杂多步任务用 `TodoWrite` |
| `agent.role` | `head` | Bot 自身人设指令（`## 你的角色`，仅当 Bot 配置了 `instructions`） |
| `global.reply-style` | **`tail`** | 平台回复风格（`off` 时省略），置于全部静态文档之后 |

> **刻意不重复 `## Available tools`**：工具名称、描述与参数已通过模型 API 的 `tools` schema 完整传入，`assembly.ts` 不再在 system prompt 里二次抄写纯文本工具清单，减少 token 浪费并避免稀释行为指令。

### 2.2 Runtime Context 来源与优先级

按 `priority` 降序拼接进 `runtimeContext.text`（总预算由 `context.runtimeContextRatio` / `maxRuntimeContextTokens` 控制）：

1. **`EnvironmentContextSource`**（`priority: 100`, `required: true`）：workspace 名称与路径、cwd、平台架构、extraDirs。**刻意不含当前时间戳**，避免每轮改写前缀破坏缓存。
2. **`RoomContextSource`**：多 Bot 房间花名册与路由/回执规则（单聊为空）。
3. **`SemanticContextSource`**：复用 `src/context/semantic.ts` 的共享语义层（workspace 知识索引、绑定/引用方案、session-frozen L1 记忆画像、空间能力上下文）。
4. **`ProjectDocsContextSource`**（`priority: 30`）：加载仓库根目录（向上查找 `.git`）的 `CLAUDE.md` 与 `AGENTS.md`（去重并跳过自动生成的 stub），受 `projectDocs.shareOfRuntimeContext` / `maxTokens` / `maxFileBytes` 约束。
5. **`SkillsCatalogContextSource`**（`priority: 20`）：渐进披露可用技能的名称与简介（不注入正文，按需由 `load_skill` 加载）。
6. **`SpaceAdminContextSource`**（仅 `systemRole='space_manager'`，priority `10`，`trust: 'workspace'`）：置于静态上下文末尾以保全 Prompt Caching 前缀，注入单行清洗后的当前工作区概览（目录、模版、Bots、文档、技能、活跃/待审批子会话与 `COUNT(*)` 统计的最近会话摘要），写工具标 `mutatesContext: true` 使变更后下一步自动刷新；同时在 `system` 槽注入 `system.space-admin` 轻管控与调度指引。

### 2.3 最终发送顺序与 Prompt Caching

`AgentKernel` 将组装结果排布为两段 `LlmSystemPart[]`：

1. **`stable` 块（标记 `cache: true`）**：
   `system.stableText`（安全 + 审批 + 执行纪律 + Bot 人设）
   → `runtimeContext.text`（环境 + 房间 + 语义上下文 + `CLAUDE.md`/`AGENTS.md` + Skills 目录）
   → **`system.tailText`（`global.reply-style`）**
2. **`dynamic` 块（无缓存标记）**：
   `system.dynamicText` → `Earlier conversation summary`（如有压缩摘要）→ 预算收尾提示（如有）

把 `reply-style` 放在 `tail` 槽位有两个好处：**仍在 `stable` 缓存前缀内**（不破坏 KV Cache），同时**位于上万 token 的项目文档之后、紧贴对话历史**，获得最高尾部注意力权重。

---

## 3. `AgentKernel` 执行循环与稳定性机制

### 3.1 Prompt Caching 与上下文复用

- 每次模型请求默认携带 `promptCache: true`：Anthropic adapter 对 `stable` 系统块与最后一条消息自动加 `cache_control: { type: 'ephemeral' }`；OpenAI 兼容后端自动受益于稳定前缀。
- **单次 run 内上下文缓存**：首步调用 `assembleContext`，后续纯读步骤（`Read`/`Grep`/`Glob`、只读 `Bash`、只读 MCP 如 `search_memory`/`memory_timeline`）直接复用 `cachedContext`，不再每步重扫磁盘。仅当某步执行了可能改变状态的写/非只读执行/写 MCP 工具（按 `ToolDescriptor.sideEffect` + `blocksInReadOnly` 判定，即使命令非零退出也标脏），或 `TokenCalibrator` 校准系数发生变化时，才将 `contextDirty = true` 于下一步刷新。

### 3.2 Thinking 签名跨步续传与默认输出上限

- **Anthropic Extended Thinking**：`llm/anthropic.ts` 解析 `signature_delta` 按 `content_block` 的 `index` 产出带索引的 `reasoning_signature` chunk，`stream.ts` 按块独立配对并写入 `native_messages`（支持单步多个 `thinking` 块而不拼接签名）。
- **同 Provider 安全回放与降级剥离**：
  - **Anthropic**：`transcript/render.ts` 在存在 `signature` 且当前 `provider` 匹配时将其渲染为 `{ type: 'thinking', thinking, signature }`，确保工具调用第 2 步起仍可保持 extended thinking；当 `allowThinking = false`（老的无签名历史记录降级，或 400 fallback 重试）时，`buildAnthropicBody` 同步剥离无签名或历史 `thinking` 块，避免降级重试再次触发 400。
  - **OpenAI 兼容思考模型（如 DeepSeek Flash / Reasoner、Qwen）**：无签名的 `reasoning_content` 仅在**当前活跃 user turn 的多步工具循环内**（同 `provider`）回放为 `assistant.reasoning_content`，跨新 user turn 自动清空；若严格网关返回 400/422 拒绝 `reasoning_content`，`OpenAIProvider` 自动剥离重试并按 `(baseUrl::model)` 缓存降级。
- **推理强度与默认 `max_tokens`**：`modelParameters.reasoningEffort` 透传到 Anthropic `thinking.budget_tokens`（`low: 2048` / `medium: 8192` / `high: 16384` / `xhigh: 32768`）或 OpenAI `reasoning_effort`，网关不支持时自动降级重试。目录未配置 `maxOutput` 时，默认 `max_tokens` 为 `16_384`（避免带推理模型轻易被 4096 截断）。

### 3.3 Token 密度校准

`tokens.ts` 使用 CJK 感知启发式（宽字符 ~1 token、ASCII ~4 字符/token）估算请求大小；每步收到模型真实 `usage` 后，`TokenCalibrator` 按 `provider:model` 做进程级 EWMA 校准（排除含图片请求，避免视觉计费拉偏纯文本比例），用于精准驱动压缩与截断阈值。

### 3.4 Doom-loop 纠偏与预算优雅收尾

- **Doom-loop 检测**：追踪相同 `(toolName, arguments)` 连续失败次数与连续全错步数。同参连续失败 ≥ 3 次或进入第 5 个连续失败步时，在回传给模型的 `tool_result` 末尾追加纠偏提示，促使模型停止盲目重试、转而排查错误或换方案；任何成功调用即清零计数。
- **预算触顶优雅收尾**：在步数即将用尽（`maxSteps >= 2` 且到达最后一步）或 `tool_calls` 预算已满但尚余步数时，内核切换为收尾模式（`tools: []` + 注入收尾提示），让模型基于已有工作输出总结与待办，而不是直接以 `budget_exceeded` 硬失败丢弃成果。

---

## 4. Transcript 持久化与两阶段 Compaction

### 4.1 持久化与多 Bot 隔离

Builtin 对话落在主 SQLite 库的三张 `native_*` 表（见 [protocol.md](protocol.md)）：

- `native_threads`：按 `(session_id, agent_id)` 隔离，同一房间内多个 Builtin Bot 互不污染 transcript。
- `native_messages`：append-only 序列（`user` / `assistant` / `tool`），图片只存 `attachmentId` 元数据，渲染请求时才通过 `createAttachmentImageResolver` 读取 base64；非视觉模型或缺失附件自动降级为文本占位。
- `native_compactions`：记录压缩摘要与覆盖截止序号 `through_seq`（原文永不物理删除，便于审计与排障）。

**上下文生命周期**：删除会话、`clear-history`、按 Bot `reset-context`、以及通过 `PATCH /api/agent-profiles/:id` 切换 Bot runtime 时，均会同步调用 `clearNativeTranscriptByOwner` 删除对应 `native_compactions` / `native_messages` / `native_threads`。

### 4.2 崩溃恢复与两阶段 Compaction

- **断链自愈**：渲染 transcript 时，若因崩溃/取消存在未配对的 `tool_call`，自动补齐合成错误 `tool_result`，保证后续请求不会被 provider 拒绝。
- **Stage 1（裁剪旧大工具结果）**：上下文达到 `triggerAt`（默认窗口 80%）时，先将保留窗口（`keepRecentRatio`, 默认 40%）之前大于 `toolResultKeepBytes`（默认 8 KiB）的工具输出在渲染层替换为短占位（保留 `full output: <spillPath>` 指针）。若裁剪后已低于 `toolResultPruneTarget`（默认 60%），跳过摘要调用。
- **Stage 2（滚动摘要）**：若仍超阈值且可压缩前缀 ≥ `minCompactTokens`，按 turn 边界切分并调用当前模型生成摘要写入 `native_compactions`；后续请求按 `through_seq` 恢复为「系统内摘要 + 最近完整对话」。

---

## 5. 工具体系与执行管线

### 5.1 `ToolRegistry` 与 `ToolExecutor`

- `ToolRegistry` 聚合 `NativeToolProvider` 与 `McpToolProvider`，所有工具共享统一 `ToolDescriptor`（含 `sideEffect`、`concurrencySafe`、`timeoutMs`）与统一管线：`tool_use` 事件 → 边界策略（`untrusted_input` / `peerToolPolicy`）→ 权限审批 → 超时/取消执行 → `maxResultTokens` 截断（默认 8000 tokens，保留 75% 头 + 25% 尾）→ `tool_result` 事件。
- **分段并发（`executeBatch`）**：将同一步的多个工具调用按顺序切段——连续的 `concurrencySafe: true` 只读调用按 `maxParallel = 8` 并发执行；任意写/执行/控制工具充当串行屏障，保证读写绝不竞争且结果严格保持原始调用顺序。

### 5.2 原生工具矩阵

| 工具 | 并发安全 | 副作用 | 核心能力与设计细节 |
|---|---|---|---|
| `Read` | 是 | `read` | 带行号文本读取（支持 `offset`/`limit`）；单行与总 token 截断保护；分页或截断时提示总行数与下一页 `offset`；记录到 `ReadFilesTracker` |
| `Write` | 否 | `write` | 创建或覆写文本文件；覆写已有文件要求本会话已 `Read` 过（`ReadFilesTracker` 从 transcript 重建） |
| `Edit` | 否 | `write` | 支持单处替换或原子批量 `edits[]`；匹配顺序：精确匹配 → CRLF/LF 归一化 → 行尾空白容错（均按原始偏移局部替换，支持 `replace_all` 且不改写混用行尾文件的未触碰行）；多处匹配报行号、未命中报最近候选行号、成功回显简短上下文片段；同样受 Read-before-write 约束 |
| `Bash` | 否 | `execute` | 跨平台 shell（POSIX `/bin/sh`、Windows `cmd.exe`/显式 Git Bash）与独立进程组取消（SIGTERM → 3s → SIGKILL）；支持授权目录内可选 `cwd` 与 `description`（UI 卡片展示用，shell 忽略）；大输出自动 spill 到 `~/.paboot/spill/` 并保留头尾预览；环境变量走安全白名单（见 §5.3） |
| `Grep` | 是 | `read` | 优先调用 `rg --json`，缺失时回退 Node 遍历器；支持 `files_with_matches` / `content` / `count`、`glob`、`case_insensitive`、`context_lines`（0～10）与 `max_results`；自动跳过敏感凭据文件 |
| `Glob` | 是 | `read` | 按 glob 模式查找工作区文件，拒绝绝对路径与 `..` 逃逸 |
| `TodoWrite` | 否 | `control` | Claude 兼容的任务清单事件（不另建表，客户端直接从运行事件重放） |
| `AskUserQuestion` | 否 | `control` | **阻塞式交互**：创建 pending `UserInput` 权限项并发出 `question` 事件，等待客户端回填结构化答案后作为 `tool_result` 在同一次 run 内继续 |
| `WebFetch` | 是 | `network` | 可插拔双后端：`provider`（`<origin>/v1/tools/fetch`，不可达内网）与本地 `http`（`auto` 无可用 key 时回退并记 warn；支持 HTML→Markdown 转换，带 20 万字符/512 层嵌套/2 MiB/同源 ≤3 跳护栏，不带 cookie 与 `Authorization`） |
| `WebSearch` | 是 | `network` | 仅 provider 后端（`<origin>/v1/tools/search`），返回标题/URL/摘要；不可用时不注册工具 |
| `load_skill` / `save_skill` | 是 / 否 | `read` / `write` | 渐进加载技能正文；安装/保存技能到 workspace 或 user 作用域（只读与 peer 运行隐藏 `save_skill`） |
| `space_*`（`SpaceAdminToolProvider`，仅空间管家挂载） | 读：是 / 写：否 | `read` / `write` | 21 个进程内工作区管理与调度原生工具（零子进程/零 Token，服务端硬锁当前 `workspaceId`；空间管家**不挂载 `Write`/`Edit`/`Bash`**，仅做管理与调度，写代码/改项目文件通过调度会话完成，读文档/技能直接复用 `Read`/`load_skill`/`save_skill`）：会话列表（SQL `EXISTS` 分页）/搜索（标题有界 SQL + `messages.id DESC` 主键逆序流式扫描，无临时排序，单次上限 5000 条；标题与消息各自独立分页游标：`titleMatches` + `titleHasMore` + `nextTitleCursor`（传入 `titleBeforeLastActiveAt`/`titleBeforeId` 续查，按 `last_active_at DESC, id DESC` 稳定排序）与 `messageMatches` + `messageHasMore` + `nextBeforeId`（传入 `beforeId` 续查），顶层 `hasMore` 为两者取或，标题+消息总条数受 `limit` 约束，结果包裹转义后的 `<untrusted-history>` 提示边界）/阅读、全域调度与进度控制（子会话状态 `space_get_session_status` 支持 `limit`/`offset` 分页并返回 `total`/`offset`/`limit`/`hasMore`；`space_create_session` 可按 Bot/多成员或任意本机可用引擎新建子会话，省略 `bot`/`runtime` 时默认走工作区 `defaultRuntime` 或本机首选可用引擎；`space_send_session` 可操纵任意已有会话或传 `bot` 复用/打开其 1:1 会话；`space_cancel_session` 可随时停止运行中会话而保留历史；两者均禁用正文 `@` 自解析、禁止指挥空间管家自身、权限上限 `<= 父 Run 有效权限 & 目标 Bot 上限`、同轮开启 `autoSummarize` 的会话（按单次派发追踪，并等待群聊内部 follow-up 召唤收尾）全部结束后以硬只读轮次（`readOnly: true`，向用户展示简洁摘要气泡、向模型提供 `<untrusted-history>` 明细）自动唤醒父会话汇总；父 Run 取消则不唤醒，daemon 重启按既有逻辑标为 `interrupted`；删父会话自动清空子会话 `parent_session_id`）、空间总览与 Bot/文档/快捷提示读写、高危删除与工作区设置（预校验 + 事务原子提交，强制审批） |

### 5.3 MCP 与内置空间命令集成

- **MCP**：消费 `run-service` 组装的同一份 `ToolServerSpec[]`（`paboot_memory` / `paboot_plans` / `paboot_tasks` / `paboot_todos` / 空间 MCP / 用户自定义 stdio·http·sse MCP）；只读模式下仅保留 `paboot_memory` 与 `paboot_plans`。内部 `paboot_*` server 收到 `PABOOT_RUNTIME=builtin` 时跳过自审批，统一由 `ToolExecutor` 裁决，避免双弹审批。
- **空间命令（`bin`）与 Bash 环境变量白名单**：透传 `RuntimeDriverRequest.env` 到 `Bash`，将内置空间自带命令目录追加到 `PATH`（系统命令始终优先，run 结束即销毁）。`Bash` 默认白名单仅放行基础 shell/系统变量、代理与 CA 信任链（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` / `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE`）、常用工具链目录（`GOPATH` / `CARGO_HOME` / `JAVA_HOME` / `NVM_DIR` / `PNPM_HOME` 等）及 `SSH_AUTH_SOCK`（供 `git` over SSH 使用，注意这会向子 shell 暴露本机 SSH agent 签名能力）；任何模型 API 密钥与 `PABOOT_*` 内部 token 均被隔离。

---

## 6. 安全与权限边界

1. **PathPolicy（`security/path-policy.ts`）**：
   - `grants`：允许读写的根目录（`cwd` + `extraDirs`）。
   - `denyRoots`：所有 profile 下始终禁止访问 `hardDenyRoots`（daemon 数据目录 internals、自定义空间可执行目录、知识根 `.meta.json` / `.paboot-space.json` 等）。
   - `allowRoots` / `unrestrictedRoots`：本地运行豁免当前工作区自己的知识根，使 Builtin 与 Claude/Codex 一样能读写工作区知识文档；Peer 运行不给此豁免，且启用 `readRootsOnly` 与 `protectSensitiveFiles`（屏蔽常见凭据文件名）。
2. **三档权限与只读硬边界**：
   - 统一经 `permissions/evaluator.ts` 与 `PermissionManager` 裁决（`readOnly` / `auto` / `bypass`，`server-strict` 默认不允许 `bypass`）。
   - `readOnly` Bot **根本不注册 `Write` / `Edit` / `save_skill`**，`Bash` 内部二次校验 `isReadOnlyBash` 硬拒非只读命令。
   - `untrusted_input`（消费远端 peer 内容后置位）通过 `ToolExecutor.boundaryPolicy` 同步拦截高风险工具，优先级高于普通 grant。

---

## 7. 会话标题、可观测性与配置

- **默认模型与多 Provider 目录**：`GET /api/agents/builtin/models` 会汇总所有已配 Key 且启用的模型，并附带 `providerLabel`（上游 Provider 显示名，供多 Provider 客户端分组显示）。模型槽位解析与首模型自动初始化由共享层 [llm.md](llm.md)（`llm/model-selection.ts`）统一负责：首次配置出可用模型时自动同时设为 `defaultModel` 与 `memoryModel`；可在设置页或 `PATCH /api/config` 调整，决定 Builtin 的 `isDefault` 标记、未显式选模型时的运行回退，以及通过 `llm/tasks.ts` 调用的 AI 生成 Bot / 内阁成员与外部 Runtime 会话标题模型；Provider 变更导致 `defaultModel` 失效时自动顺延到下一个可用模型。
- **会话标题**：首轮（非直聊 Bot 会话且标题未被用户修改）并行发起一次无工具轻量请求，用当前对话模型生成简洁标题并广播 `session_updated`。
- **实时监控 `/debug`**（见 [debug.md](debug.md)）：`AgentKernel` 通过 `debugStep` / `debugStepResult` 回调向内存态 debug recorder 上报每一步完整脱敏后的请求（含 wire body）、组装上下文、估算 token 与耗时结果。
- **配置项（`<dataDir>/builtin.json`）**：全部参数（`securityProfile`、context 比例与 compaction 阈值、各工具上限、spill 保留天数、web 后端、`maxSteps` / `maxToolCalls`）及默认值详见 [configuration.md](configuration.md)。
