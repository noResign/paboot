# Curated knowledge (K0)

> 代码：`src/knowledge/` · 路由：`src/routes/knowledge.ts` · 注入：`src/runs/knowledge-context.ts` ·
> 附加目录：`src/runs/run-service.ts` 的 `extraDirsForRun`
> 设计背景见 `docs/local/paboot_memory/knowledge.md`（本机私有笔记，不入库）。

K0 解决「换一个会话也能读到项目约定 / 需求 / 踩坑」：markdown 文件是正文真源，
daemon 只维护 `.meta.json` 治理状态，**不建 memory.db / FTS**（K2 再接索引）。

**收录策略（2026-11-05）**：识别到的文件**自动收录并注入**，不阻塞在人工确认上。
人工核验只作为一个标记：`authority=curated` = 已核验，`authority=derived` = 未核验。
未核验条目仍会注入，但指针里会带「（未核验）」。

## 1. 磁盘布局

```
内置空间：<workspace.path>/
用户工作区：<dataDir>/workspaces/<workspaceId>/
  WORKSPACE.md
  conventions/**/*.md
  knowledge/**/*.md
  knowledge/.meta.json          # daemon 独占写入
  requirements/**/*.md
  plans/*.md                    # workspace-level implementation plans
```

- 内置空间（含 life）的知识根就是其固定 cwd；用户自建工作区（含 `managedCwd` 容器工作区）的知识根
  使用稳定的 `<dataDir>/workspaces/<workspaceId>/`，避免污染真实代码仓库，且托管容器主目录放在
  `<dataDir>/managed/<workspaceId>/`（删工作区仅清理知识根，不动托管代码目录）。
- 扫描只进入 `conventions/`、`knowledge/`、`requirements/`、`plans/` 与根级 `WORKSPACE.md`；
  忽略隐藏文件、不跟随 symlink，也不遍历无关子目录（如 `archive/`、`_trash/`）。
- **升级兼容（移除 Ends）**：迁移 v12 移除端概念后，若旧工作区知识根下仍存在 `ends/` 目录，下次
  `reconcile` 会自动将其无损归档至 `archive/ends/`，并清理 `.meta.json` 中失效的 `ends/...` 条目，
  不再参与上下文注入。
- 路径 containment 拒绝 `..`、绝对路径、反斜杠和 symlink 逃逸（`knowledge/paths.ts`）。
- 用户 `dev` 工作区的知识根会作为该 run 的**附加目录**传给 runtime（见 §5「AI 读写知识」）；
  内置空间的知识根等于 cwd，不会重复加入附加目录。它不是 `workspace_dirs` 里的一行。

## 2. 治理状态（`.meta.json`）

每篇文档记录 `id / kind / title / summary / origin / authority / reviewStatus /
tags / contentHash / createdAt / updatedAt / lastEditedBy`。`kind='plan'` 额外记录
`planStatus / sourceSessionId / panelId`（只存在 `.meta.json`，不写正文 frontmatter）。

- 新文件 → `reviewStatus=confirmed`、`authority=derived`（自动收录，未核验）。
- 外部内容变化 → 保持 confirmed，但 `authority=derived`（旧的人工核验不再覆盖新正文）。
- UI 新建 / 编辑 → `authority=curated`（人工动作即核验）。
- `POST /verify` 可单独切换核验标记，不改文件。
- 文件消失 → `missing`，从注入中排除；回来后自动重新收录，但仍为未核验。
- 同一文件重复扫描幂等（按 hash 对比，不需要常驻 watcher）。
- `.meta.json` 损坏 → 备份为 `.meta.json.corrupt-<ts>` 并按空 manifest 处理（全部重新收录为未核验）。
- 写入用同目录临时文件 + rename 原子替换。
- 旧版本留下的 `pending / rejected` 条目在下一次 reconcile 时迁移为 `confirmed`。

### 新建工作区模板

`POST /api/workspaces` 新建工作区（以及首次启动时 seed 出来的真实工作区）只自动创建一份文档：

```
WORKSPACE.md                    # 工作区说明
```

- 正文是 `# 工作区说明` + 一句描述；`summary` 自动取这句描述；
- 由 daemon 提供的模板直接标为 `authority=curated`（已核验），并立即参与指针注入；
- **与仓库 `CLAUDE.md` / `AGENTS.md` 的唯一总览约定**：若真实代码仓库根目录下已存在非空的 `CLAUDE.md` 或 `AGENTS.md`（非内置/托管空间生成的指针 stub），新建工作区或套用可复用空间模版时跳过自动生成 `WORKSPACE.md`（仍正常 seed `conventions/` 与预设 Bot；已有手工编写的 `WORKSPACE.md` 不会删除）。`GET/PUT /api/workspaces/:id/instructions` 通过 `backing: 'repo' | 'workspace_doc'` 标明底层存储位置，桌面端知识库在 `backing === 'repo'` 时直接置顶展示并在线编辑仓库根目录的 `CLAUDE.md`（保存同步写入 `AGENTS.md`）；
- 工作区不一定只用于开发，所以规范 / 知识 / 需求不默认创建，而在知识库目录树中按需新建：
  - `conventions/`、`requirements/`、`knowledge/` 均支持多份文档与多级子目录；
  - 桌面端左侧按目录文件树展示（悬停目录行 `+` 可直接在该目录/子目录下新建），右侧支持 Markdown 编辑与预览切换；移动端按目录分组浏览；
- 已有工作区不会被回填；后续的「工作区知识智能初始化」会复用
  `knowledge/scaffold.ts` 的 `scaffoldWorkspaceKnowledge`，缺失时补建并调用 AI 生成内容；
- 只对真实 `dev` 工作区生效；`life` 跳过。

## 3. 扫描 / 标题 / 摘要

| 路径 | 默认 kind |
|---|---|
| `WORKSPACE.md` | `workspace_context` |
| `conventions/**/*.md` | `convention` |
| `knowledge/**/*.md` | `note` |
| `requirements/**/*.md` | `requirement` |
| `plans/*.md` | `plan`（工作区级） |

标题取第一个 markdown 标题，否则用文件名；摘要取第一段非标题 / 非代码块文本（截断 160 字）。

## 4. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/workspaces/:id/knowledge` | `kind` / `status` / `planStatus` / `verified` / `q` 过滤 |
| GET | `/api/workspaces/:id/knowledge/:kid` | 含 `body` 与 `absolutePath` |
| POST | `/api/workspaces/:id/knowledge` | 人工新建，直接 `confirmed / curated` |
| PATCH | `/api/workspaces/:id/knowledge/:kid` | 编辑后保持 `confirmed / curated` |
| POST | `/api/workspaces/:id/knowledge/:kid/verify` | `{verified: boolean}` 切换人工核验标记 |
| POST | `/api/workspaces/:id/knowledge/:kid/plan-status` | `{status: draft\|implementing\|done\|abandoned}`，只改 meta，不重写正文 |
| DELETE | `/api/workspaces/:id/knowledge/:kid` | **永久删除**文件（不可恢复） |
| GET | `/api/workspaces/:id/knowledge/export` | ZIP（正文 + `.meta.json`） |

- 写 / verify / delete 由 `requireRolePolicy` 自动限制为 **operator token**；agent token 只读。
  写操作写 `audit_log`（`knowledge_create/update/verify/delete`），只记 workspace/id/path/verified，
  不记正文或标题。
- **Agent 写入**走内部通道，不开放给 agent token：cabinet 会议的 `save_plan` MCP 工具调
  `POST /api/internal/mcp/save-plan`（只认 runId，服务端反查 session/workspace，并校验
  `purpose='cabinet'`）。落盘用 `KnowledgeStore.createAgentDocument`：
  `origin=agent / authority=derived / lastEditedBy=agent`，同时写
  `sourceSessionId`，并同步 K2 索引。一个内阁会议只对应一份方案文件：首次创建，会议
  `done` / `interrupted` 后首辅再次调用会更新同一份（id/路径不变）；只有 `draft` 状态可改，
  其余状态返回 `409 plan_locked`。
- 新建按 `kind` 落盘：`requirement → requirements/`、`convention → conventions/`、
  `plan → plans/`，其余 → `knowledge/`；`POST /api/workspaces/:id/knowledge` 支持可选 `folder`
  相对子目录参数（如 `backend/auth`），目录不存在时自动创建（`plan` 不允许嵌套子目录）。
- 客户端新建/编辑保存的文档直接 `confirmed / curated`。

### 方案（plan）列表与实现

- `GET /api/workspaces/:id/plans`：列出 `kind='plan'` 的文档，附 `planStatus`、
  来源会议 `sourceSessionId`、实现会话 `implementationSessionId`、`baseCommit` / `stale`、
  `progress`（`done/total`，来自正文 checkbox）与 `readyToClose`。
- `POST /api/workspaces/:id/plans/:kid/implement`：未核验 / 已关闭 / **代码已变化（stale）**
  的方案需要 `{ confirm: true }`，否则 409 `plan_needs_confirmation`（`reasons` 含
  `unverified` / `closed` / `stale`）；可带 `runtime` 指定实现会话的
  runtime（缺省用工作区默认），未知 runtime 返回 400 `unknown_runtime`；通过后创建（已有绑定会话则复用）
  一个 `sessions.plan_id` 指向该方案的普通会话，把方案置 `implementing`，并通过同一 turn
  管线起首轮 run。实现时当前版本会被 `pin`，不受版本清理影响。

- **版本**：`plans/.versions/<docId>.json` 存清单、`plans/.versions/<docId>/<vid>.md` 存正文
  （隐藏目录，扫描忽略）。每次正文/标题写入产生一个版本（`author=user|agent`）；状态/标签/摘要
  变更不产生。保留最近 20 个未 `pin` 版本，`pin` 的永久保留。
  - `GET .../plans/:kid/versions`、`GET .../versions/:vid`；
  - `GET .../plans/:kid/diff?from=&to=`（`to` 缺省为当前正文，行级 unified hunks）；
  - `POST .../plans/:kid/revert {versionId}`：把旧正文写成**新版本**，保留历史。
- **阶段进度**：正文里的 `- [ ]` / `- [x]` 被解析为阶段进度。
  - `POST .../plans/:kid/tasks {index, done}` 由用户勾选（走用户写入，产生版本）；
  - 实现会话额外挂载 `update_plan_task` MCP 工具（`POST /api/internal/mcp/update-plan-task`），
    只认 runId 并取 `sessions.plan_id`；勾选**保留** authority/reviewStatus，不降级核验。
- **`baseCommit`**：`save_plan` 创建/修订时记录工作区当前 `git rev-parse HEAD`；列表读取时与
  当前 HEAD 比较，不一致即 `stale`（非 git 工作区不判陈旧）。
- plan-bound 会话只注入**方案指针**（id / 状态 / 标题 / 绝对路径），正文不随 prompt 下发；
  Agent 动手前用 Read 打开该文件。方案块统一由语义上下文层 `context/semantic.ts`
  （`buildPlanContextBlock`）产出：外部 runtime 走 `runs/plan-context.ts` 渲染到前导 / system
  prompt，builtin 走 `SemanticContextSource` 渲染到 runtime context；引用方案时知识根会作为
  附加目录传给 run，保证文件可读。
- 普通会话也可以在单个 turn 上带 `planId` 临时引用方案：只影响该轮的 run，不改
  `sessions.plan_id`、不改 `planStatus`、不新建会话（桌面端 `/implement` 用这个入口）。

- 删除用户工作区时整个知识根（`<dataDir>/workspaces/<id>/`）**永久删除**；内置空间不可删。
  删除不可恢复，需要保留就先导出 ZIP。
- 导出 ZIP 用内置 store-only writer（`knowledge/zip.ts`），不引入新依赖。

## 5. 注入（首条消息前导块）

- 对 `dev` 工作区与内置空间（含 `life` 个人空间）都注入；`command` 除外。
  语义内容统一由 `context/semantic.ts` 收集：外部 runtime（Claude / Codex / DeepSeek）走
  前导 / system prompt，`builtin` 走 runtime context 段（`SemanticContextSource`，每个模型 step），
  两条通道只是渲染方式不同，内容与过滤规则同源。
- 有原生 system prompt 的 runtime（Claude / Codex）**每轮**注入；没有原生注入通道的
  （DeepSeek）只在**新建会话**的首条用户消息前导，resume 不重复注入。
  `purpose=task_config` 的 AI 配置会话也注入（用户决定）。
- 取 `confirmed` 且未 `missing` 的文档：工作区级 + 当前 `session.end_id` 的端级 +
  `requirements`。`kind='plan'` **不进入通用注入**：方案是任务输入，只有 plan-bound 会话
  （`sessions.plan_id` 非空）才注入选中的那一份。
- 注入的是**指针**：`[kind] 标题（未核验） — 摘要 — 绝对路径 （v=xxxxxxxx）`；
  `authority=curated` 的条目不带标记。`v=` 是正文 sha256 前 8 位：正文一改版本就变，
  模型因此有一个“该文件已更新”的明确信号，被提示重新 Read。
- 使用 `ContextAssembler` 排序 / 去重 / 预算（默认 6000 字符，整段丢弃），包在
  `<paboot-memory-context>…</paboot-memory-context>` 中。
- **注入通道**：Claude 用 `--append-system-prompt`，Codex 用 `thread/start` / `thread/resume` 的
  `developerInstructions`，都是每轮传入 assembler 输出；未变化时字节一致（保 prompt cache），
  变化时下一轮生效。DeepSeek 的 ACP `session/new` 没有 instruction 字段，退回首条用户消息前导，
  resume 不重复注入。
- **用户消息与 `runs.prompt` 保存原文**；只有发给 runtime 的 prompt / system prompt 带块。
- **正文-only 更新的边界**：指针行带 `v=`，所以只改正文也会改变注入块；但模型仍可能忽略版本号、
  沿用上一轮记忆。需要确定性生效时，可在对话里明确要求重读，或改标题/摘要。
- 日志会打 `knowledge system prompt|first-message prelude|skipped`、指针数、字符数和
  `indexVersion`（块内容的 sha256 前 16 位），便于排查缓存与刷新。
- 预算超限写日志；为 K0 不新增 SSE 事件，避免三端协议扩展。
- 知识库损坏只 warn，不阻塞 run。

### AI 读写知识（附加目录）

- 用户 `dev` 工作区的知识根 `<dataDir>/workspaces/<id>/` 会作为该 run 的 **extraDir** 传给 runtime；
  内置空间知识已位于 cwd：
  - Claude：`--add-dir`（能力探测通过时）；
  - Codex：进 `writableRoots`；
  - builtin：pathPolicy 的 read/write/list grant；
  - DeepSeek：ACP 不接受 `additionalDirectories`，只能通过提权审批访问。
- 模型可以直接用原生 Read / Write / Edit 维护 `knowledge/`、`requirements/` 等文件；
  新增或修改的文件在下一次 reconcile 时自动收录，`authority=derived`（未核验）。
- 没有 `paboot_knowledge` MCP；原生写入不写 `audit_log`，也不受「单份规范文档」约束——
  该约束只作用于知识页/API 的新建路径。
- 指针仍使用绝对路径；知识根已在附加目录里，支持的 runtime 可以直接 Read。

## 6. 安全边界

自动收录意味着 **agent 自己写进知识目录的文件也会自动注入**（指针带「未核验」）。
知识根作为附加目录暴露给 runtime，agent 可以直接 Read / Write / Edit：
Claude / Codex / builtin 预授权，DeepSeek 走提权审批。
原生写入不写 `audit_log`，也不受「单份规范文档」约束——该约束只作用于知识页 / API 新建。
真正的隔离留给 dataDir 读门控 / run-scoped token / OS 沙箱，不在 K0。

## 7. 测试

`tests/knowledge-paths.test.ts`、`tests/knowledge-store.test.ts`、`tests/knowledge-routes.test.ts`、
`tests/knowledge-injection.test.ts`、`tests/knowledge-scaffold.test.ts`：containment / slug / 原子写 /
自动收录 / 外部修改重置核验 / missing / 幂等扫描 / 旧 pending 迁移 / 创建编辑永久删除 / ZIP /
operator 写权限 / 首轮注入与原文落库 / 未核验标记 / 新工作区模板与按需新建。
