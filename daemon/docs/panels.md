# 内阁（panels）

> 代码：`src/panels/` · 路由：`src/routes/panels.ts` · 数据：`panels` / `agent_tasks.panel_*` /
> `agents.panel_id` · 方案落库：`paboot_plans.save_plan`（见 [knowledge.md](knowledge.md)）

内阁不是第三种会话：它是一个普通的群聊会话（`sessions.purpose='cabinet'`）加一层编排。
会话、消息、room SSE、取消、审批全部复用现有房间链路；`panels` 只记录这场会议的状态。

## 1. 数据模型

- **`panels`**：`session_id`（唯一）、`workspace_id`、`turn_id`（用户想法所在的 turn）、`idea`、
  `status`（pending/scouting/debating/synthesizing/done/failed/cancelled/interrupted）、`phase`
  （scout/diverge/critique/synth；`digest` 只用于任务标记）、`round`、`max_rounds`、
  `config_json`（主持人/阁员 id 与快照、`digest` 开关）、`pending_notes`（轮间 ops 队列，
  见 §2.4）、`plan_doc_id`、`error`。
- **`agents.panel_id`**：本场会议的临时阁员。普通助手列表 / `@` 候选 / peer 暴露都过滤
  `panel_id` 非空；会议结束后随会话删除。
- **`agent_tasks.panel_id / panel_phase / panel_round`**：编排器直接创建的任务，
  `source='panel'`，不触发 summon/reply 接力。
- **`sessions.purpose='cabinet'`**：只影响 UI 标签与记忆捕获抑制；知识注入/召回仍保留。
  所有内阁成员（含首辅）都是 `readOnly`。
- **`advisor_templates`**：工作区级可复用阁员（班子），`workspace_id + name` 唯一；
  字段含 `name / summary / instructions / model / runtime / source_agent_id`。它独立于 `agents`，
  保存阁员不会让临时成员进入助手页面。组阁时按 `name` upsert，会议仍使用临时阁员。
  从会议成员保存时按 `source_agent_id` 关联（稳定身份，改名/重名不会串）；手动创建的模板
  `source_agent_id` 为 null。升级前按名字保存的旧模板会在首次重存时被认领一次。
- **阁员 runtime**：`runtime=null` 表示 builtin；也可显式选择 Claude / Codex / DeepSeek。
  首辅固定 builtin；外部 runtime 的只读是建议性的，会议中可能触发审批。

## 2. 创建与编排

1. `POST /api/workspaces/:id/panels/draft`：按想法生成 2–5 位立场互斥的阁员草稿（不落库）。
2. `POST /api/workspaces/:id/panels`：用用户审阅后的阁员创建会话：
   - 首辅（固定系统提示词）+ 阁员（生成的系统提示词），全部 builtin / readOnly；
   - 用户想法作为**唯一一条用户消息**提交并创建 turn；
   - 写入 `panels` 行，异步启动编排器。
   - `autoStart=false` 时只建会话 + 阁员，`panels.status='pending'`，不建 turn、不启动编排；
     用户在会话里发第一条消息时（`POST /turns`）由 `beginPendingPanel` 建 turn 并把内容作为
     首轮补充要求排队，随后启动编排器。这条首消息不能带附件。
3. 编排：`scout`（首辅只读勘察）→ `diverge`（阁员独立提案）→ `critique`（互评修订，
   默认 2 轮、创建时最多 3 轮）→ `synth`（首辅收敛并调用 `save_plan`）。
   - **每轮摘要**：每个 debate 轮结束、至少一位阁员完成后，首辅生成一条 `phase='digest'`
     的轻量任务，用 1–3 句概括分歧 / 失败 / 下一轮关注点。摘要作为 host 消息提交；
     60s 超时或失败只丢摘要，不影响会议。创建时 `digest=false`（快速档）可关闭。
   - **用户延长**：`extend` op 每次给当前会议加一轮，上限由共享公式
     `extendRoundCap(round) = min(20, max(5, round + 2))` 决定（初轮最多 5 轮，续议高轮次允许在当前轮上再延 2 轮，总计不超 20 轮；`PanelDto.extendCap` / `maxTotalRounds` 同步下发给客户端）；`converge` op 在当前轮结束后跳过剩余轮直接收敛。两者都在轮间生效，不打断当前轮。
   - **会后再议（continuation）**：会议进入终态（`done` / `failed` / `cancelled` / `interrupted`）后，
     可通过 `POST /api/panels/:id/continue`（`{prompt, rounds?}`，`rounds` 为 1–3，默认 1）注入新观点，
     跳过已完成勘察（若此前无成功勘察则重跑勘察），从 `highestRound + 1` 继续辩论并重新收敛（总轮次硬上限 20 轮）。
     已有方案为 `draft` 时首辅直接修订，已锁定时只输出修订建议并保留原方案。续议首轮 prompt 分别限制勘察简报（12k）、
     当前方案（12k）与前序观点（有方案时 16k、无方案时 32k）预算，避免超出小上下文窗口。
   - **用量**：`GET /api/panels/:id` 的每轮带 `usage`（calls / inputTokens / outputTokens /
     costUsd / ms），由各 run 持久化的最终 `usage` 帧聚合；`PanelDto.usage` 是整场汇总。
     runtime 不上报时为缺省值，前端只显示已有字段。
   - **会议纪要**：方案落库、会议置 `done` 前，best-effort 写入或原地更新同一篇 `kind='note'` 的
     「会议纪要 · <想法>」知识文档（按会话 id 复用，续议不重复建档）：参与者、方案、每轮摘要、会话链接。
     写失败只记日志，不影响会议结果。
   - 每一轮由服务端创建任务、控制顺序；房间上下文让每个成员看到上一轮别人已提交的发言。
   - 收敛上下文由编排器单独组装（勘察简报 + 各方观点汇总 + 房间投影），不依赖通用投影的 6 条上限；
     观点按最新轮次优先装入 48k 预算（续议且附带当前方案时收紧到 24k），单条 6k，省略时标注条数。
   - 首辅调用 `save_plan` 后，`panels.plan_doc_id` 被写入；编排器据此把会议置 `done`。
   - 会议结束后（`done` / `interrupted`）用户仍可在同一会话里要求首辅修订：再次调用 `save_plan`
     会更新同一份方案文件（id/路径不变），只在方案仍为 `draft` 时允许；`implementing` /
     `done` / `abandoned` 会返回 `plan_locked`，需先把状态改回 `draft`。
   - 失败语义：勘察失败 → `failed`；某一轮全员失败 → `failed`；收敛失败会重试一次
     （仅当本次收敛尚未新建或更新方案时重试，包括续议与已锁定方案场景）。
   - 会议失败不影响 turn 的结算：`agent_tasks.source='panel'` 的失败不计入 turn failed。
4. **轮间 ops 队列**（`panels.pending_notes`，最多 20 条；旧版纯字符串按 note 兼容解析）：
   - `note`：可定向到某位参与人（`agentId`），下轮只进该成员的 prompt；无目标时进所有阁员，
     收敛时统一注入。可 `PATCH` 编辑、`DELETE` 撤回。
   - `rerun`：在当前轮结束、进入收敛前，为重跑指定阁员追加一次任务（同一 phase/round）。
   - `converge`：本轮结束后提前收敛（仅 debating 可排队）。
   - `extend`：会议延长一轮（仅 scouting/debating；受 `extendRoundCap(round)` 上限约束）。
   - 所有 op 只在轮间消费；`synthesizing` 后拒绝新的 ops（409 `panel_not_running`）。
5. `POST /api/panels/:id/cancel` 取消会议及其运行中的任务。

## 3. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/workspaces/:id/advisors` | 工作区可复用阁员（班子） |
| POST | `/api/workspaces/:id/advisors` | `{name, summary?, instructions, model?, runtime?}`，按 name upsert |
| PATCH | `/api/workspaces/:id/advisors/:aid` | 部分编辑；改名不会改变 `source_agent_id` 关联；重名返回 409 |
| POST | `/api/workspaces/:id/advisors/from-agent` | `{agentId}`：把一位会议成员（或工作区助手）复制为班子模板，按 `source_agent_id` 关联/更新 |
| DELETE | `/api/workspaces/:id/advisors/:aid` | 删除班子模板 |
| POST | `/api/workspaces/:id/panels/draft` | `{idea, count?, includeWorkspace?}` → `{advisors}` |
| POST | `/api/workspaces/:id/panels` | `{idea, advisors, maxRounds?, digest?, autoStart?}` → `{panelId, sessionId}` |
| GET | `/api/workspaces/:id/panels` | 当前工作区会议列表（`PanelSummaryDto.error` 可展示失败原因） |
| GET | `/api/panels/:id` | 会议详情 + 参与者 + `rounds`（每轮分隔/摘要/成败）+ `failures` |
| POST | `/api/panels/:id/cancel` | 取消会议与在跑任务 |
| GET | `/api/panels/:id/ops` | 未消费的轮间 ops |
| POST | `/api/panels/:id/notes` | `{text, agentId?}` → `{op}` 排队到下一轮 |
| PATCH | `/api/panels/:id/ops/:opId` | 编辑 note 的正文/目标 |
| DELETE | `/api/panels/:id/ops/:opId` | 撤回任意未消费 op |
| POST | `/api/panels/:id/converge` | 本轮结束后提前收敛（仅 debating） |
| POST | `/api/panels/:id/extend` | 再议一轮（仅 scouting/debating，上限 `min(20, max(5, round + 2))`） |
| POST | `/api/panels/:id/continue` | `{prompt, rounds?}`：终态会议注入新观点再议 1–3 轮并重新收敛（总上限 20 轮） |
| POST | `/api/panels/:id/advisors/:aid/rerun` | 收敛前重跑某位阁员（仅 debating） |

## 4. 边界

- 会议时间是普通房间时间线；客户端仍走 room SSE。会话 hint 额外发布
  `panel_updated`（status/phase/round/planDocId 变化时）与 `members_changed`（加人/移出/
  移交主答）；桌面端用前者刷新会议状态并触发完成/失败通知，用后者刷新名册。
  重连仍以 `state` 快照为准；`useSessionPanel` 仅在收不到 hint 的旧 daemon 上走 10s 兜底轮询。
- 反趋同：critique prompt 要求引用具体理由、禁止空泛同意；组阁时若全部阁员同一 runtime，
  桌面会提示混搭。
- 首辅/阁员只读；唯一写操作是 `mcp__paboot_plans__save_plan`（见 [permissions.md](permissions.md)）。
  内部端点只信 runId，并校验 session `purpose='cabinet'`、调用者是会议首辅。
- 内置空间的方案落到其 cwd 的 `plans/`；用户工作区落到 `<dataDir>/workspaces/<id>/plans/`。
- 重启时 `panels.status` 处于运行态的会被标记 `interrupted`；v1 不自动续跑。
- 预算只强制轮数与墙上时钟；token 预算、**全暂停 / 逐 token steering** 留到后续。
  轮间轻量 steering（补充、定向补充、提前收敛、再议一轮、单阁员重跑）已实现。
- **v1 客户端只有桌面端**：移动端群聊尚未实现，内阁依赖房间/群聊链路，暂不接入；
  Android/iOS 目前只同步了 wire DTO，不做页面。
