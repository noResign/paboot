# paboot Memory v2

> 长期记忆模块的 daemon 实现说明。本文件只描述已实现的行为、存储结构、上下文注入边界与接口契约。

## 1. 设计目标与分层架构

Memory v2 采用 **四层结构（L0–L3）**，通过「新会话前缀冻结 + 按轮动态召回 + 零审批工具读写」让记忆在真实对话中稳定生效，同时砍掉高治理摩擦的伪知识图谱（冲突裁决、重复合并、实体表、Open Loop 待办表）：

| 层级 | 表 | 职责 | 生命周期 |
|---|---|---|---|
| **L0 原始捕获** | `mem_sources` + `mem_tombstones` | 捕获对话 user/assistant 可见文本或手动笔记；忘记时写墓碑防止复燃 | 随会话异步追加 |
| **L1 核心画像** | `mem_session_snapshots`（按会话冻结） | 每个新会话启动时编译 ~1000 字符的核心记忆与工具索引，在会话内字节冻结，保证 Prompt Cache 命中 | 会话首次注入时冻结 |
| **L2 语义记忆** | `mem_items` + `mem_item_evidence` | 按 `life` / `dev` 分域的 8 类结构化记忆条目（带 `topic_key`、`keywords` 检索别名、来源引用与权威度） | LLM Read-Modify-Write 归纳 / 用户或 Agent 显式读写 |
| **L3 会话足迹** | `mem_episodes` | 每个会话一张聚合卡片（`title`、`summary`、`outcomes`、`handoff` 上次未完衔接点，以及机械提取的读写文件列表） | 每次 run 结束机械更新，后台归纳时由 LLM 精炼 |

辅助检索层（K2 知识镜像 + FTS5 索引）：`mem_documents` / `mem_document_chunks` / `mem_search` / `mem_state`。

## 2. 存储与跨空间隔离策略

- 独立 SQLite 库 `<dataDir>/memory/memory.db`，开启 WAL + `busy_timeout=5000`，`MEMORY_SCHEMA_VERSION = 3`。
  打开旧版 v1 `memory.db` 时自动清理旧版 `mem_*` 表并重建；打开 v2 `memory.db` 时**原地无损增量迁移**至 v3（为 `mem_items` 追加可空 `agent_id` 列、重建按 `(scope, COALESCE(agent_id, ''), category, topic_key)` 的 active 唯一索引、并将 `mem_session_snapshots` 派生缓存主键扩展为 `(session_id, agent_id)`）。主库消息与 K2 知识文件不受影响。
- 主库只保留工作区与会话级开关（`memory_settings`、`workspaces.profile_mode`、`workspaces.life_readable`、`sessions.memory_mode`），不做跨库外键。
- **产品默认开关（`memory/settings.ts`）**：
  - `life`（个人空间）：默认 `enabled = true`、`injectionEnabled = true`、`profileMode = 'portable'`（可选 `off | portable | full`）。
  - `dev`（研发工作区）：默认 `enabled = false`、`injectionEnabled = true`、**`profileMode = 'off'`（默认物理隔离，不跨空间继承个人画像）**、`lifeReadable = false`。研发工作区只有手动开启 `profileMode = 'portable'` 时，才会在读策略中包含 `user` scope 下 `share_class = 'portable'` 的全局便携画像。
- **统一读策略（`memory/read-policy.ts`）**：
  - `dev`：`workspace:<id>` +（当 `profileMode === 'portable'` 时）`user` scope 的 `portable` 条目。`private` 条目不跨空间读取，也不进入 `dev` 自动注入。
  - `life`：`workspace:<lifeId>` + 按 `profileMode` 过滤的 `user` scope 条目 + 所有 `enabled && lifeReadable` 的 `dev` 工作区的 `normal` 级只读条目。
  - `secret` 永不落库、永不建索引、永不注入。

## 3. 捕获与墓碑（L0 + 机械 L3 基线）

- **异步捕获**：`runs/run-service.ts` 在 run 终态及消息落库后通过 `setImmediate` 投递，不阻塞 SSE。
- **过滤规则**：
  - 剥离 `<private>` / `<no-memory>` 块以及 `<paboot-memory-context>` 注入块；
  - `command` / `task_config` 等系统辅助会话不捕获；
  - `sessions.memory_mode = 'off'` 不捕获；`no_injection` 仍捕获但不注入；
  - 从 `off` 切回 `normal / no_injection` 时记录当前会话最大 `message_id` 为捕获水位，关闭期间历史不回填。
- **墓碑机制（`mem_tombstones`）**：用户或 Agent 调用「忘记」时，目标 `mem_items` 置为 `archived`，并同时写入 `topic` 墓碑（`scope + category + topic_key`）与关联原话的 `source` 墓碑，防止后台从相同原话或同一主题复燃。
- **机械会话足迹（`memory/observe.ts`）**：每次 run 结束时，先用首条用户消息、最新回合摘要与主库 `tool_events` 中确定性的文件读写路径（`Read / Write / Edit / MultiEdit / NotebookEdit`）机械 upsert 当前 `session_id` 的 `mem_episodes` 行；即使未配置记忆模型（`仅记录` 模式），会话足迹与文件线索依然可用。

## 4. 域感知归纳（Read-Modify-Write）

- **总开关默认关闭**：所有工作区（包括 `life` 个人空间与 `dev` 代码工作区）的 `memory_settings.enabled` 默认均为 `false`，仅在用户主动开启后才运行记忆机制。该总开关同时门控原话捕获、后台整理 worker（`MemoryWorker.isScopeEnabled`）与上下文注入，关闭时不记录原话、不调用整理 LLM、不消耗 token。
- **不积压 `pending` 原话**：即使工作区记忆已开启，若未配置记忆模型或记忆模型当前不可用，run 结束时不向 `mem_sources` 写入 `pending` 原话（仍保留手动新建记忆与机械会话足迹）。
- **模型解析**：使用设置页「模型 Provider」中勾选的全局 `settings.memory_model`（首次配置出可用模型时由 `llm/model-selection.ts` 自动预选轻量非推理模型，无 UI 部署可用 `PABOOT_MEMORY_MODEL` 兜底）。用户可在桌面端/移动端随时切换模型或显式关闭（写入 `'off'` 哨兵）。
- **分域分类体系（8 类）**：
  - `life` 空间聚焦：`identity`（身份背景）、`preference`（习惯偏好）、`relationship`（人物关系）、`context`（近期状态）。
  - `dev` 空间聚焦：`convention`（编码约定）、`architecture`（架构决策）、`gotcha`（踩坑记录）、`workflow`（工作流程）。
- **Read-Modify-Write 一步到位归纳（`memory/extract.ts`）**：
  - Worker 按会话防抖批处理（默认同会话满 20 条 pending 或空闲 5 分钟触发，且后台调度按会话独立判断就绪状态，不提前切分正在活跃对话的会话；同一 `run_id` 的 user/assistant 永不拆半）。
  - 说话人边界与高门槛过滤：`[source]` 显式标注 `role=user / role=assistant`，服务端硬约束每条后台 `add`/`update` 必须至少包含一条非 `assistant` 原话证据，杜绝仅凭助手长篇排查分析或周会草稿生成 L2 记忆；单次排查细节、读代码可还原的实现细节与临时版本方案归入 L3 `episode` 而不写入 L2。
  - 抽取前选出当前 scope **同归属**（`item.agentId === batchAgentId`）最相关的已有 `active` 记忆（超过 60 条时先按当前批次词项检索相关 Top-36，再补足最近更新/用户确认条目至 60 条）作为 `[existing_memories]` 一并交给 LLM，由 LLM 直接输出结构化决策：
  - **Bot 归属规则（`mem_items.agent_id`）**：不新增独立 scope，仍在原 `workspace:<id>` 内通过可空 `agent_id` 标记记忆来源：
    - 1:1 Bot 会话（后台自动归纳、`memory_save`、`remember`）→ 归属该 Bot；
    - 多 Bot 群聊房间：后台自动归纳归 `NULL`（工作区通用），单 Bot 主动调 `memory_save` → 归属该 Bot；
    - 隐式默认 Bot（`is_implicit=1`）、内阁临时成员（`panel_id!=null`）及 `user` 全局 scope → 统一为 `NULL`；
    - 删 Bot（`deleteAgentProfile`）时调用 `releaseAgentItems` 将其记忆 `agent_id` 置空转为工作区通用记忆（保留原 `updated_at` 随现有衰减机制自然归档清理，撞 `topic_key` 唯一键时自动加短后缀去重），并清除该 Bot 的快照缓存。
    - `add`：新增跨周/跨任务仍有价值的稳定事实或约定，生成规范化 `topicKey`、精炼 `content`、3–8 个检索别名 `keywords`（同义词、缩写、关联实体名）及原文 `quote`；
    - `update`：补充或修正已有条目（**硬约束**：`authority = 'user_confirmed'` 的条目永远禁止被后台 LLM 自动覆盖或降级）；
    - `noop`：日常排查/一次性闲聊或已有记忆已覆盖，直接忽略（默认优先返回空 `operations`）。
  - 同一次调用同时精炼当前会话的 `episode`（`title`、`summary`、`outcomes`、`handoff` 上次未完衔接点）；文件列表始终合并服务端机械提取结果，不依赖模型猜测。
- **遗忘曲线、自动衰落归档与物理回收 GC（`memory/brief.ts` + `memory/store/items.ts` + `memory/store/gc.ts`）**：
  - L1 排序采用间隔重复式指数衰减（`2^(-ageDays / halfLifeDays)`）：以 `max(updated_at, last_used_at)` 计算未活跃时长，每次召回命中刷新时钟并拉长半衰期（基础半衰期 14 天，`context` 7 天，随 `hit_count` 最高放宽至 5 倍）；`user_confirmed` 享有 `+1000` 权威加权。
  - Worker 定期（默认每 24 小时）执行自然遗忘与物理存储 GC：
    1. **自然遗忘（`pruneStaleDerivedItems`）**：仅针对工作区内的自动提炼条目（`authority='derived'` 且 `scope<>'user'`），0 命中超过 30 天（`context` 超过 14 天）或虽命中过但超过 90 天未再使用则自动软归档并移出检索索引。自然遗忘**不写墓碑**（后续再次提及仍可重新习得），`user_confirmed` 与 `user` 全局画像永不自动淘汰。
    2. **物理回收（`purgeExpiredStorage`）**：防止 `memory.db` 无限膨胀——物理删除超过 30 天的 `archived` 条目及其证据关联（墓碑保留）；物理删除超过 90 天、已处理且不再被任何记忆引用的 `mem_sources` 与对应 FTS5 `mem_search(kind='source')` 索引，并在 `mem_state` 推进会话级清理水位防止旧消息被重复捕获；同步裁剪超过 90 天的 `mem_ops` 与过期 `mem_session_snapshots`，并在批量回收后执行 WAL checkpoint / `VACUUM`。

## 5. 上下文注入与按轮召回

### 5.1 会话冻结 L1 核心画像（`memory/brief.ts` + `runs/memory-context.ts`）

- 新会话首次组装语义上下文时，按 `authority = 'user_confirmed'` → 重要度与基于 `max(updated_at, last_used_at)` 的间隔重复衰减分 → `hit_count` 选取高价值 `mem_items` 编译为紧凑的 `## 长期记忆画像` 列表（默认预算 1400 字符），附上简短的 `paboot_memory` 工具说明，并持久化写入 `mem_session_snapshots(session_id, agent_id)`。
- **Bot 视角优先级与软上限**：
  - 具名 Bot 发言时，L1 按 **本 Bot 专属记忆（默认 60% 软上限，约 840 字）> 工作区通用记忆（`agent_id IS NULL`）> `user` 全局画像** 顺次装入；其他 Bot 沉淀的记忆不主动塞入 L1（防止串味与挤占预算），但工作区/全局未占满剩余 40% 时本 Bot 溢出项可回收空余预算。
  - 非 Bot / 隐式运行时视角保持原逻辑读全量（工作区通用记忆略优先于单 Bot 条目）。
- **字节级稳定**：同一会话内按 `(session_id, agent_id)` 独立冻结，多 Bot 群聊中各 Bot 拥有各自视角的冻结前缀，互不破坏 LLM Prefix Cache。
- **本会话回声过滤**：证据仅来自当前会话的新条目不进入该会话的实时编译或召回。

### 5.2 全句均匀采样 + 关键词别名按轮召回（`memory/recall.ts` + `runs/memory-recall.ts`）

- 每轮用户消息发送前执行轻量召回，结果拼在**当前用户消息前导**（`<paboot-memory-context>`），不污染 system prompt：
  1. **全句均匀采样分词**：从整句头部到尾部均匀步进提取拉丁标识符、中文 2-gram 与 3-gram（上限 48 个词项），解决长句后半段实体词被截断以及双字名词（如项目代号、宠物品种）漏召回的问题；
  2. **检索阶梯（`mem_search` FTS5 trigram + LIKE 回退）**：同时匹配记忆正文、`topic_key` 与 `keywords` 检索别名；命中 `item.keywords` 精确别名的 2 字词视为强相关命中；**全量可搜（含其他 Bot 沉淀的记忆）**，Bot 视角下先取 Top-40 候选再按单调复合分（`score + boost`，本 Bot `+0.18` > 工作区通用 `+0.08` > 全局 `user` `+0.04` > 其他 Bot `0`）排序以保证严格弱序与传递性，命中其他 Bot 条目时标注 `[记忆 · <Bot名>]`；
  3. **去重过滤**：自动排除已在当前 `(session_id, agent_id)` L1 快照（`frozenItemIds`）中注入过的条目，以及证据仅来自当前会话的回声条目；命中的 L2 条目自动递增 `hit_count` 与 `last_used_at`；
  4. **跨会话衔接（`[上次衔接]`）**：当用户发出「继续 / 接着上次 / 上次说到哪」等延续信号时，自动附带最近其他会话 `mem_episodes` 中非空的 `handoff` 衔接点与小结。

## 6. HTTP 接口

所有 `/api/memory/*` 端点均需携带 `sessionId` 或显式 `scope`（无隐式全局默认）：

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/memory/items` | GET | 列出可读 scope 的记忆条目（默认 `status=active`，可选 `agentId=<id\|workspace\|user>` 筛选，返回 `agentId`/`agentName`；`workspace` 仅含本工作区非 Bot 条目，`user` 仅含全局个人画像） |
| `/api/memory/items` | POST | 手动新建记忆条目（直接标记为 `authority='user_confirmed'`，可选 `agentId` 归属工作区内具名 Bot） |
| `/api/memory/items/:id` | GET / PATCH / DELETE | 查看单条 / 编辑确认（置 `user_confirmed`）/ 忘记（归档 + 写墓碑） |
| `/api/memory/items/:id/promote` | POST | 将工作区记忆晋升为 `user` 全局记忆（`portable / personal / life_only`） |
| `/api/memory/brief` | GET | 预览当前 scope 实时编译的 L1 核心画像（可选 `agentId` 预览指定 Bot 视角，含 `markdown`、`usedItemIds`、`charCount`） |
| `/api/memory/episodes` | GET | 按更新时间倒序返回可读 scope 的 L3 会话足迹（含 `handoff` 与读写文件列表） |
| `/api/memory/search` | GET | `q` + 可选 `files` 检索 L2 `item` / L3 `episode` / K2 `document` / L0 `source` |
| `/api/memory/sources/:id` | GET | 查看 L0 原始捕获记录（受 read-policy 约束） |
| `/api/memory/remember` | POST | 将指定会话消息标记为重点记忆源（`sessionId` + `messageId`） |
| `/api/memory/status` | GET | 待整理数、最近归纳时间、连续失败次数、抽取模型及可用性 |
| `/api/memory/session` | PATCH | 切换会话级 `memory_mode`（`normal \| no_injection \| off`） |
| `/api/workspaces/:id/memory` | GET / PATCH | 读取或更新工作区记忆开关、`injectionEnabled`、`profileMode`、`lifeReadable` |

**工作区关闭记忆时的读写语义**：
- 关闭 = 停止捕获与注入，**不隐藏已有历史**：`GET /api/memory/*` 与 `DELETE /api/memory/items/:id`（忘记清理）照常放行；
- 产生新知识的写接口（`POST/PATCH /api/memory/items`、`promote`、`remember`）以及内部 MCP 端点（`/api/internal/memory/*`）返回 `400 memory_not_enabled`。

## 7. `paboot_memory` MCP 工具（零审批直通）

`paboot_memory` 随每个启用了记忆的本地会话自动挂载（builtin + 外部 runtime），由服务端通过 `PABOOT_RUN_ID` / `PABOOT_SESSION_ID` 解析真实工作区 scope，模型无法越权指定 scope。

5 个工具均对本地可信会话**零审批自动放行**（受污染会话、peer 会话全部禁用；只读 Agent 仅放行前 3 个读工具）：

- `search_memory(query, limit?, files?)`：检索 L2 记忆条目、L3 会话足迹、K2 知识文档与 L0 原文；
- `memory_timeline(limit?)`：查看最近的 L3 会话足迹（含 `outcomes`、`handoff` 与修改文件）；
- `memory_source(sourceId)`：回溯某条记忆关联的 L0 原始对话片段；
- `memory_save(content, category?, topicKey?, keywords?, sensitivity?)`：当用户表达明确偏好、长期背景或说出「记住…」时直接保存/更新当前工作区记忆（标记 `user_confirmed`）；
- `memory_forget(itemId)`：当用户明确要求忘掉某条过时或错误记忆时，归档当前工作区对应条目并写入墓碑。

正式待办事项与定时提醒不进记忆库，统一由全局 `Todos` 与定时任务模块承载。
