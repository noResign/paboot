# 内阁（panels）

> 代码：`src/panels/` · 路由：`src/routes/panels.ts` · 数据：`panels` / `agent_tasks.panel_*` /
> `agents.panel_id` · 方案落库：`paboot_plans.save_plan`（见 [knowledge.md](knowledge.md)）

内阁不是第三种会话：它是一个普通的群聊会话（`sessions.purpose='cabinet'`）加一层编排。
会话、消息、room SSE、取消、审批全部复用现有房间链路；`panels` 只记录这场会议的状态。

## 1. 数据模型

- **`panels`**：`session_id`（唯一）、`workspace_id`、`turn_id`（用户想法所在的 turn）、`idea`、
  `status`（pending/scouting/debating/synthesizing/done/failed/cancelled/interrupted）、`phase`
  （scout/diverge/critique/synth）、`round`、`max_rounds`、`config_json`（主持人/阁员 id 与快照）、
  `pending_notes`（排队给下一轮的补充要求）、`plan_doc_id`、`error`。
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
   默认 2 轮、最多 3 轮）→ `synth`（首辅收敛并调用 `save_plan`）。
   - 每一轮由服务端创建任务、控制顺序；房间上下文让每个成员看到上一轮别人已提交的发言。
   - 收敛上下文由编排器单独组装（勘察简报 + 各方观点汇总 + 房间投影），不依赖通用投影的 6 条上限；
     观点按最新轮次优先装入 48k 预算，单条 6k，省略时标注条数。
   - 首辅调用 `save_plan` 后，`panels.plan_doc_id` 被写入；编排器据此把会议置 `done`。
   - 会议结束后（`done` / `interrupted`）用户仍可在同一会话里要求首辅修订：再次调用 `save_plan`
     会更新同一份方案文件（id/路径不变），只在方案仍为 `draft` 时允许；`implementing` /
     `done` / `abandoned` 会返回 `plan_locked`，需先把状态改回 `draft`。
   - 失败语义：勘察失败 → `failed`；某一轮全员失败 → `failed`；收敛失败会重试一次（已保存方案则不重试）。
   - 会议失败不影响 turn 的结算：`agent_tasks.source='panel'` 的失败不计入 turn failed。
4. 会议进行中可 `POST /api/panels/:id/notes` 排队补充要求；下一轮/收敛时消费。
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
| POST | `/api/workspaces/:id/panels` | `{idea, advisors, maxRounds?}` → `{panelId, sessionId}` |
| GET | `/api/workspaces/:id/panels` | 当前工作区会议列表 |
| GET | `/api/panels/:id` | 会议详情 + 参与者 |
| POST | `/api/panels/:id/cancel` | 取消会议与在跑任务 |
| POST | `/api/panels/:id/notes` | `{text}` 排队到下一轮 |

## 4. 边界

- 会议时间是普通房间时间线；客户端仍走 room SSE，不需要额外事件类型。
- 首辅/阁员只读；唯一写操作是 `mcp__paboot_plans__save_plan`（见 [permissions.md](permissions.md)）。
  内部端点只信 runId，并校验 session `purpose='cabinet'`、调用者是会议首辅。
- 内置空间的方案落到其 cwd 的 `plans/`；用户工作区落到 `<dataDir>/workspaces/<id>/plans/`。
- 重启时 `panels.status` 处于运行态的会被标记 `interrupted`；v1 不自动续跑。
- v1 预算只强制轮数与墙上时钟；token 预算、轮间暂停、运行中完整 steering 留到后续。
- **v1 客户端只有桌面端**：移动端群聊尚未实现，内阁依赖房间/群聊链路，暂不接入；
  Android/iOS 目前只同步了 wire DTO，不做页面。
