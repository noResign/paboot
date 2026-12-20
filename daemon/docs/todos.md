# 全局待办（Todos）

一台 daemon 只有**一份全局待办列表**，与工作区无关；每条待办只记录「来源工作区」。
它是用户和 agent 共用的轻量清单：一句话标题 + 可选的截止时间、优先级、标签、子任务。

## 与其它概念的区别

| 概念 | 是什么 | 不是待办 |
| --- | --- | --- |
| **定时任务** `scheduled_tasks` | 周期 cron 唤醒会话/命令 | 一次性事项 |
| **会话内 TodoWrite** `runtimes/builtin/tools/todo.ts` | agent 当前轮次的草稿纸，不持久 | 跨会话不可见 |
| **记忆 open loop** `mem_loops` | memory.db 内部未闭环线索 | 面向记忆管线，不面向用户 |
| **待办** `todos` | 用户 + agent 共享的全局清单 | 不调度、不提醒（本期只展示截止） |

## 数据模型（主库 `db.ts`）

```
todos (
  id, title,
  due_at,                 -- 可空，epoch ms
  priority,               -- none | low | medium | high（默认 none）
  status,                 -- open | done（默认 open）
  source,                 -- user | ai（创建者，不可改）
  workspace_id,           -- 来源工作区，可空=个人
  source_session_id,      -- AI 来源会话
  completed_at, created_at, updated_at
)
todo_tags    (todo_id, tag)                  -- 多标签，独立表便于筛选
todo_subtasks(id, todo_id, title, done, sort_order)  -- 清单项，不继承优先级/标签
```

关键决策：

- **全局、不归属工作区**。`workspace_id` 只是来源标签：客户端（Android / iOS / 桌面）
  新建时提交本机**当前选中的工作区**，且只提交 daemon 已确认存在的 id（本地选择过期则不传）；
  没有选中工作区时才留空，UI 显示「个人」。daemon 对不存在的 `workspaceId` 返回
  `workspace_not_found`。
- **工作区被删不级联删待办**（与定时任务相反）：全局物件要留存，UI 显示「已删除工作区」。
- **`source` 创建时定死**：AI 编辑用户待办后仍标 `user`；`ai` 表示 AI 创建。
- **子任务是 checklist**（title + done），不是嵌套 todo；父项不会因子任务全完成自动完成。
- 删 todo 时事务内连带删 `todo_tags` / `todo_subtasks`。

## REST（`routes/todos.ts`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/todos?status&workspaceId&source&tag&priority` | 全局列表；`status` 默认 `all` |
| GET | `/api/todos/tags` | 现有标签去重，供筛选/联想 |
| POST | `/api/todos` | 新建用户待办（`source=user`） |
| PATCH | `/api/todos/:id` | 改 title/dueAt/priority/status/workspaceId/tags（tags 整体替换） |
| DELETE | `/api/todos/:id` | 删除 |
| POST | `/api/todos/:id/subtasks` | 加子任务 |
| PATCH | `/api/todos/:id/subtasks/:sid` | 改子任务 title/done |
| DELETE | `/api/todos/:id/subtasks/:sid` | 删子任务 |

- 排序：未完成优先 → 优先级高到低 → 截止近到远（无截止最后）→ 创建倒序。
- `dueAt` 接受 epoch ms 或 ISO 字符串；标签去重（大小写不敏感）上限 10、单个 40 字；子任务上限 100。

## AI 工具（MCP `paboot_todos`）

桥接同 `paboot_tasks`：工具只传 `runId` → `/api/internal/mcp/todos/*`，daemon 由 run 解析
会话/工作区，新建时强制 `source=ai`、`workspaceId=当前会话工作区`、`sourceSessionId=当前会话`。
body 里的 `workspaceId` 在内部路由被丢弃，防止被注入的 agent 冒充来源。

| 工具 | 入参 |
| --- | --- |
| `add_todo` | `title*`, `dueAt?`, `priority?`, `tags?`, `subtasks?: string[]` |
| `update_todo` | `id*`, `title?`, `dueAt?`, `priority?`, `status?`, `tags?`（替换） |
| `complete_todo` | `id*` |
| `delete_todo` | `id*` |
| `list_todos` | `status?`(默认 open), `tag?`, `priority?`, `source?`, `workspaceId?` |
| `add_subtask` | `todoId*`, `title*` |
| `toggle_subtask` | `todoId*`, `subtaskId*`, `done?`（省略则翻转） |
| `delete_subtask` | `todoId*`, `subtaskId*` |

待办增改完成属于低风险写入，工具**不自带审批 gate**，由统一 `evaluator.ts` 裁决
（`readOnly` 下写类拒绝、`auto` 下常规增改自动放行而 `delete_todo` 仍弹审批、`bypass` 下全放行）。AI 可对**任何**待办做增改完成删
（用户明确要求全量 CRUD）。

## 接线点

- `db/db.ts`：建表 + `createTodo/listTodos/updateTodo/deleteTodo/...`
- `routes/todos.ts`：对外 REST；`routes/mcp-todos.ts`：agent 内部端点
- `mcp/servers/paboot_todos/`：MCP server 与 8 个工具
- `mcp/injection.ts`（`TODO_TOOL_SERVER` + `perRunToolServers`）、`app/context.ts`
  (`todoMcpServerPath`)、`index.ts`（server 路径）
- 协议：`types/api.ts` 的 `TodoDto` 等，三端 DTO 同步
