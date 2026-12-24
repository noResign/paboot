# daemon 技术方案 · 权限与安全

> 索引见 [daemon.md](daemon.md)

## 权限审批

每个 Session 有自己的权限模式（统一由 `permissions/evaluator.ts` 裁决）：

| 模式 | Write/Edit | Bash 只读 | Bash 常规开发 | Bash 高危/不可逆 | WebSearch / WebFetch | 常规 MCP | 高危 MCP (`paboot_tasks` / `delete_todo` / `memory_forget`) |
|---|---|---|---|---|---|---|---|
| `readOnly` | **拒绝** | 自动 | **拒绝** | **拒绝** | 自动 | 只读自动，写类**拒绝** | **拒绝** |
| `auto` | 自动 | 自动 | 自动 | **询问** | 自动 | 自动 | **询问** |
| `bypass` | 自动 | 自动 | 自动，不注入 hook | 自动，不注入 hook | 自动 | 自动 | 自动 |

> `auto` 模式为默认模式，专为低打扰的日常开发设计：编辑、测试/构建等常规命令、联网查询和空间/常用 MCP 默认自动放行；但破坏性/不可逆命令（`rm -rf`、`git push`、`git reset --hard`、`sudo`、`curl|sh`、凭据路径等）、写共享用户级 skill（`save_skill(scope='user')`）及高危 MCP（含 `memory_forget`）仍要求明确审批，且**不接受会话级「允许全部」持久化放行**。其中 `~/.paboot/` 路径校验仅对**本机非 peer 会话**豁免当前工作区自身的受权子目录（本工作区知识根 `<dataDir>/workspaces/<id>/`、内置空间/托管多仓库 `cwd` 以及 `<workspace>/.paboot/skills`），且仍严格拦截 daemon 敏感文件（`token`、`providers.json`、`*.sqlite`、`memory/` 等）、其他工作区目录、元数据文件（`.paboot-space.json`、`knowledge/.meta.json`）以及任何含 `..`（含 `\.\.` 等反斜杠转义后成为 `..` 的写法，以及 `tar -C` / `git -C` / `env --chdir` 等切目录后的相对回溯）/ 变量展开 / 未闭合引号的命令；run 一旦被 `untrusted_input` 污染即撤销该豁免。语法上只读的单条 Bash（如 `cat X`）同样先过危险命令检查，读取 daemon 内部或凭据路径（`cat ~/.paboot/token`、`head ~/.ssh/id_rsa`）在 `auto` 下也须审批；`.paboot` 的识别按 shell 拼词后进行（`.pab""oot`、`.pab\oot` 同样命中）。cwd 位于数据目录内的会话（内置空间、托管多仓库容器）中，任何含 `..` 的 Bash 命令都要求审批。Builtin 与外部 runtime 共用同一 `untrusted_input` 污点硬边界。**所有硬边界（`readOnly` Bot、`untrusted_input` 污点、Peer 策略、Builtin `PathPolicy` 与 `server-strict` 路径隔离）在所有模式下同样强制生效**：一旦 run 被不可信远端输入污染，Claude Code 会强制退回 `--permission-mode default`、撤销联网与记忆预授权，并在 `bypass` 下也挂载全量 PreToolUse hook。
>
> 客户端 UI 统一暴露三档选择器：`Read-only`（`readOnly`）< `Auto`（`auto`，默认）< `Bypass`（`bypass`，`!bypassAllowed` 时隐藏）。1:1 直连只读 Bot 时输入框与会话权限弹窗均自动锁定展示 `Read-only`。路由入口向后兼容旧客户端传入的 `ask` / `acceptEdits`（统一归一化为 `auto`）。

模式到 Claude Code `--permission-mode` 的映射：

```text
readOnly -> default（hook 拦截所有 Write/Edit/Bash/MCP，写操作由 evaluator 硬拒绝）
auto     -> acceptEdits（hook 跳过 Write/Edit/WebSearch/WebFetch，仅对 Bash 与非自 gate MCP 回调 evaluator）
bypass   -> bypassPermissions
```

`Read` / `Grep` **不纳入门禁**：读工作区外的文件不审批（见下文「读取不门控」）。`readOnly` 模式下 PreToolUse
hook 的 matcher 为 `Bash|Write|Edit|MultiEdit|NotebookEdit|mcp__.*`（负向 lookahead 排除自 gate 的 `mcp__paboot_memory__*` 和内阁专用的 `mcp__paboot_plans__*`），拦截后由 `evaluator.ts` 放行只读命令/工具、硬拒绝写操作；`auto` 模式下 matcher 缩窄为 `Bash|mcp__.*`（同上负向排除），由 `evaluator.ts` 对常规命令和普通 MCP 自动放行、对高危命令与高危 MCP 弹审批；`bypass` 不注入 hook。`WebSearch` / `WebFetch` 在三种模式下均自动放行，不触发审批。

`Glob` **不纳入**：它只返回文件名、不返回内容，却是探索阶段最频繁的调用，
每加一个受门禁的工具就多一次 hook 进程 spawn。

### 读取不门控

`Read` / `Grep` 不纳入 PreToolUse matcher；在 `readOnly` / `auto` 下，engine 同时在
传给 Claude Code 的 `--settings` 中注入 `permissions.allow: ["Read", "Grep", "mcp__paboot_memory__*"]`。
仅移除 hook 不会解除 CLI 自身的目录检查，显式允许规则才使工作区外的读取默认无需审批。
因此读工作区外的文件——包括 agent 自己的 `~/.claude/...` 记忆文件——默认**不审批、
不弹框，也不往工作区加任何目录**。用户或管理员显式配置的 `deny` / `ask` 规则仍优先，
其他 CLI / OS 限制也不被这份允许规则覆盖。配置在下一次 spawn 时生效。

> 安全提示：这意味着 agent 可无审批读取本机任意文件（含密钥、配置）。从客户端驱动一个带 shell
> 的 agent 时，这是刻意的取舍——之前那套「越界读取→审批→目录授权」的机制已整体移除
> （`permission-paths.ts`、hook 的离线放行、`PABOOT_ALLOWED_DIRS` 均已删除）。
>
> **内置空间之间不隔离读取**：外部 runtime 的读取不门控；builtin 的 hard deny 覆盖
> `workspaces/`、`memory/` 等 daemon 内部数据，但**不包含 `<dataDir>/spaces` 与 `<dataDir>/managed`**（内置空间
> cwd、托管多仓库容器 cwd、skill 与内置空间知识在那里）。本地 Builtin run 对当前工作区自身的知识根
> `<dataDir>/workspaces/<id>/` 通过 `unrestrictedRoots` + `extraDirs` 放行读写（受正常权限审批约束，
> 且 `knowledge/.meta.json` 与 `.paboot-space.json` 仍硬拒绝）；其他工作区的知识根与跨机 peer run 仍严格拒绝。
> 内置空间的 `WORKSPACE.md`、conventions、knowledge 都在自己的 cwd 下。一个空间里的 agent 仍可能读到其他运行时空间；需要隔离时另做 per-space deny。
>
> **分享 / peer run**：合同只有 `read` / `write`。`read` 在通用工具策略之前执行 peer 边界：
> 只挂载读文件/搜索工具，读取限制在被分享的工作区与附加目录内，并拒绝 `.env*`、私钥、
> `.ssh`、`.aws` 等敏感文件；不挂载 Write/Edit/MCP/Bash。`write` 明确等同本机执行能力，
> 不提供工作区沙箱。两种模式都会 deny `dataDir`，但共享的内置空间 cwd 仍按现有 grant 规则工作。

**MCP 工具**（`mcp__<server>__<tool>`）在统一 `evaluator.ts` 下按风险分级：
- `readOnly` 模式下仅放行只读类内存查询与内阁方案落盘（`paboot_plans.save_plan`），其余写类 MCP 硬拒绝；
- `auto` 模式下常规 MCP（如普通待办读写、空间工具、常规外部 MCP）默认自动放行；高危 MCP（`paboot_tasks` 定时任务、`paboot_todos.delete_todo`、`paboot_memory.memory_forget`）仍要求客户端明确审批；
- **空间管家专用工具（`space_*`，仅 Builtin `systemRole='space_manager'` 挂载）**：空间管家定位为纯管理与调度角色，**不挂载 `Write`/`Edit`/`Bash`**，编码与命令执行统一调度给子会话、既有会话或其他 Bot；所有 `space_*` 工具服务端硬锁当前 `workspaceId`。只读检索类（`space_list_sessions` / `space_search_sessions` / `space_read_session` / `space_get_session_status` / `space_get_overview` / `space_get_bot` / `space_list_quick_prompts`）并发放行；常规空间构建与调度类（`space_create_session` / `space_send_session` / `space_cancel_session` / `space_write_instructions` / `space_write_doc` / `space_create_bot` / `space_update_bot` / `space_manage_quick_prompts`）按普通 `write` 在 `auto` 下直接执行、`readOnly` 下拒绝——其中创建/更新 Bot 不暴露 `permissionCeiling` 旋钮（与 UI 保持一致，由 `readOnly` 与会话模式控制），`space_create_session` / `space_send_session` 均强制权限 `<= 父 Run 有效权限`、禁用正文 `@` 自解析并禁止指挥空间管家自身（当前会话 / 管家 1:1 / 管家主答房间 / `@` 管家）、校验引擎可用性、子会话并发上限 5 个；破坏性/高影响操作（`space_delete_bot` / `space_delete_doc` / `space_delete_skill` / `space_delete_session` / `space_update_workspace_settings` / `space_apply_template`）纳入 `isHighRiskApprovalRequired`，在 `auto` 下强制逐次弹窗审批且不接受 `allow_all` 持久化放行。`space_search_sessions` / `space_read_session` 返回均包裹转义后的 `<untrusted-history>` 提示级边界（不触发远端 peer 级硬 `untrusted_input` 污点，以便用户在一轮内查历史并整理文档/配置）。
- `bypass` 模式下全部放行（除非命中 `readOnly` Bot 或 `untrusted_input` 硬边界）。
**WebSearch / WebFetch** 在 `readOnly` / `auto` / `bypass` 下均默认自动放行。

```
claude 要执行工具 → hook(dist/permission-hook.js) → POST /api/internal/permissions/create
  → daemon 广播 permission_request（SSE）→ 客户端决定 → POST .../decision
  → hook 轮询 status → permissionDecision allow/deny → claude 放行/阻止
```

### MCP server 自 gate（memory）

`paboot_tasks` 仍由 Claude hook / Codex / DeepSeek 的审批通道处理；`paboot_memory`
在 MCP server 进程内自己 gate：工具执行前调
`POST /api/internal/permissions/create` 并轮询 `/status`，非 `allowed` 一律返回 MCP error。
这样不依赖 runtime 是否 gate MCP 调用：

- `runs.permission_mode` 是 run 启动时解析后的**实际生效模式**。create 端点统一调用 `evaluator.ts`：
  `bypass`、只读记忆查询及 `auto` 下的 `memory_save` 直接 allow 不广播；`readOnly` 会话下写/删记忆工具在 evaluator 与 `/api/internal/memory/*` 均硬拒绝；
  `auto` 下的 `memory_forget` 在 MCP 工具入口强制调 `requireToolPermission`，创建 pending 并推给客户端审批（且禁止签发 `allow_all` 持久化授权）。
- run 不存在时 create 返回 404，避免留下客户端永远看不到的 pending 请求。
- `PABOOT_RUNTIME=builtin` 时 server **跳过内部 gate**：builtin 的 `ToolExecutor` 已经通过
  `PermissionBroker` + `evaluator.ts` 审过一次，再 gate 会双弹。
- `paboot_plans` 是另一个例外：它只在 `purpose='cabinet'` 的内阁会议上挂载，只提供
  `save_plan`；内部端点只信 runId 并重新校验 session purpose 与 workspace，不经过 hook。
  builtin 的审批策略对 `mcp__paboot_plans__save_plan` 直接 allow——这正是只读的 cabinet 首辅
  唯一允许的写操作（把方案落进知识库）。
- builtin 原生工具在 `ToolExecutor` 内统一委托 `evaluator.ts` 判定：`Read` / `Grep` / `Glob` / `TodoWrite` /
  `WebSearch` / `WebFetch` 不询问；`Write` / `Edit` 在 `readOnly` 下硬拒绝、`auto` / `bypass` 下放行；
  `Bash` 在 `readOnly` 下仅放行只读白名单命令（其余硬拒绝），在 `auto` 下放行常规开发命令、对高危/不可逆命令
  （`isDangerousBash`）弹审批，在 `bypass` 下全放行。
  Write / Edit 覆盖已有文件前必须在本会话 Read 过；路径边界另由 `security/path-policy.ts`
  判定，审批不能越过路径策略。
- gate 的内部轮询有独立 deadline；daemon 不可达、deny、timeout 全部 fail closed。

审批策略（`routes/permissions.ts` + `permissions/command-safety.ts`）：

1. **Session grant**（用户点过「允许全部 Bash」）→ 直接放行，不再广播；
2. **只读 Bash 白名单**（`ls`/`cat`/`grep`/`node --version`/`git status`…，且命令里不含
   `|`、`>`、`<`、`&`、`;`、反引号、`$` 这些 shell 元字符）→ 自动放行；
3. 其余（修改/写入/删除/未知）→ 广播给客户端，弹「允许 / 拒绝 / 允许全部」；
4. **超时或断线 → 默认拒绝**（deny-by-default）。

规则：

- `allow_all` 写入 `session_permission_grants`，作用域为 **当前 Session + 同一个 grant key**：
  普通工具是 toolName 本身（`Bash`、`Write`…），**MCP 工具是 server 级通配**
  `mcp__<server>__*`——一个 server 往往暴露几十个工具，逐个批准没法用；key 映射见
  `tool-grants.ts`（`toGrantKey` / `grantKeyCandidates`）；
- 查 grant 时 MCP 工具会同时匹配 server 级通配与早期写入的精确名字，旧 grant 继续有效；
- 「允许全部」会把当前已 pending 的、同一 grant key 覆盖的请求一并放行，并广播最终状态；
- grant 持久化到 SQLite，daemon 重启/App 重连后仍有效；
- 用户可在 Session 权限设置中撤销单条或全部；
- 切换权限模式不会清空已有 grant；切到 `bypass` 时 grant 暂时不生效，切回后继续生效；
- 权限模式只影响后续 Run，当前 Run 已经在使用的 hook/模式不会热切换。

- **超时三层对齐**：审批决策窗口由 `PABOOT_PERMISSION_TIMEOUT_SECONDS` 统一控制（**默认 300 秒 /
  5 分钟**：人不在电脑前也来得及看到手机上的卡片），daemon 定时器、hook 轮询兜底、Claude hook 的
  `timeout` 都从它推导；builtin 的 `AskUserQuestion` 用同一个窗口等答案，它的工具级超时自动取
  `窗口 + 15s`，不会在卡片还挂着的时候先被工具超时打断。
- **审批解决广播**：被审批的请求如果已经广播给客户端，之后无论用户决策、`allow-all`、超时还是
  run 清理导致状态变化，daemon 都会向该 run 的 SSE 推送一条同 `permissionId` 的状态帧。

审批状态会**写回 `events` 表**：`permission_request` 事件携带 `status` 字段（`pending` /
`allowed` / `denied` / `timed_out`）。

## 安全模型

- **认证**：非 health 的 `/api/*` 全要 Bearer token（`auth.ts` 常量时间比较），并按 token 分角色：
  - `operator`（客户端/本地 CLI）：全权限；
  - `agent`（runtime / permission hook）：公共 API 只读，另只允许
    `/api/internal/permissions/*`；
  - `server`（MCP server 子进程）：只允许 `/api/internal/*`。
  agent 的 Bash 即使读到自己的 token，也写不了公共端点；operator token 不下发给 agent。
  详见 [configuration.md](configuration.md) 的「token 角色」。
- **传输**：默认 HTTP 绑 `0.0.0.0`（局域网）；跨网络访问建议用组网工具放进加密内网（见 README
  「手机电脑不在同一个局域网」），内网穿透只适合自用。
- **权限**：Session 级 `readOnly` / `auto`（默认）/ `bypass`；统一由 `evaluator.ts` 裁决，硬边界优先 + 只读/常规分类 + 默认拒绝（见「权限审批」）。Bot 级权限收口为 `readOnly` 开关（可写 Bot 的 ceiling 默认为 `bypass`，不再单独设置中间上限，由 Session 模式与全局 `securityProfile` 共同把关）。
- **全局安全档位**：`~/.paboot/builtin.json` 的 `securityProfile`（`local` / `server-strict`）和
  `allowLocalBypass` / `allowServerBypass` 对所有 runtime 生效；只有当前档位的开关起作用。
  `server-strict` 默认把 `bypass` 静默降级为 `auto`；只有显式 `allowServerBypass: true`
  才恢复。降级统一发生在 `startSessionRun`，chat / 定时任务 /
  run-now 走同一条路径。`local` 下读取默认不受路径限制，但仍硬拒 daemon 敏感文件；写限制在
  工作区 + 附加目录，并按 Session 权限模式裁决；`server-strict` 的读写都只允许授权根，并硬拒绝
  daemon 敏感文件。详见
  [configuration.md](configuration.md) 的「安全档位」。
- **工作目录**：显式 `--workspace` 每次启动都生效（权威值）；`PABOOT_WORKSPACE` / 无参
  （默认进入 `<dataDir>/spaces/life/workspace` 的个人空间；显式项目目录只在首次安装时作为一次性种子）之后不再
  自动重建——用户删掉的工作区不会在重启后自己回来，目录不存在也不会让启动抛错；缺工作区时
  客户端可随时新增。
  每个 Session 绑定 `workspace_id + cwd`，续接和导入都要校验 cwd 位于该 Session 所属 Workspace 内，
  否则 400 `cwd_not_allowed`。**注意**：这条校验针对工作区**主目录**（新 Session 的 cwd 就取自主目录）；
  工作区还可能有附加目录（[protocol.md](protocol.md) 的「附加目录」），它们不参与 cwd 校验，只扩大 agent 的可达范围。
- **删除工作区**：默认只删注册信息（行 + 附加目录 + 浏览书签），磁盘上的目录和文件一律不动；
  有 Session 时 409 `workspace_not_empty`，`?cascade=1` 才会连 Session（含聊天记录、run、事件、
  会话级授权）一起删。级联会先取消这些 Session 在跑的 run，随后在后台**一并删除各 runtime 自己的
  会话记录**（Claude transcript / file-history / session-env / todos、Codex thread、声明了
  `session/delete` 的 ACP session），不可恢复；不支持删除的 runtime 版本原样保留。细节见
  [runtimes.md](runtimes.md)「删除会话时清理 runtime 自身的会话记录」。
- **默认工作区可以删**：删除时 daemon 先把默认切给另一个启用的真实工作区，没有就切给内置
  「个人空间」工作区；两者都没有才 409 `workspace_is_default`。内置个人空间
  本身不可删；内置空间可通过激活开关隐藏或恢复，但不会删除数据，因此「零工作区」这个状态仍然不可达，
  `resolveWorkspaceForRequest` 不会拿到 null。
- **内置「个人空间」工作区**：桌面端首次启动直接落在 `<dataDir>/spaces/life/workspace`，daemon 把它标记
  为内置。它始终出现在列表里；没有启用的真实工作区时它是默认，添加第一个真实工作区后会先让位，
  但用户随时可以把它切回默认。
- **Workspace 嵌套**：允许父子包含关系（典型场景：daemon `--workspace` 指向根目录，之后把其下的
  子目录注册成独立 Workspace）。Session 的归属靠自身 `workspace_id`，不从路径前缀推导；前缀只用于
  校验 cwd 位于所属 Workspace 内，因此嵌套不影响归属正确性。唯一的语义放宽：查询外层 Workspace 的
  TUI 会话列表时会包含落在内层 Workspace 里的会话（外层视为「其下所有内容」）。
- **防御性超时**：run 空闲看门狗（`PABOOT_RUN_IDLE_TIMEOUT_SECONDS`，默认 900 秒、0=禁用）。
- **审计**：所有写操作与 `browse_root` 记入 `audit_log`（清单见 [protocol.md](protocol.md) 的「数据模型」）。
- **定时任务**：任务按 `bypass` 发起；若全局 `securityProfile=server-strict` 且未显式
  `allowServerBypass: true`，run 会降级为 `auto`（编辑、常规非高危 Bash、联网查询与常规 MCP 可无人值守自动放行；高危/不可逆 Bash 与高危 MCP 无人审批时仍超时拒绝）。创建时客户端仍必须展示无人值守风险提示。
  daemon 不提供 run 级回滚（2026-11-23 移除）：文件改动只能用 git 自己处理，而外部副作用
  （push/部署/消息等）根本不可撤销，详见 [scheduled-tasks.md](scheduled-tasks.md)。agent 通过 `paboot_tasks` 的 `schedule_task` 创建任务：
  `target` 可选当前会话 / 同 workspace 的已有会话 / 首次触发新建；目标会话由 daemon 校验，
  agent 不能跨 workspace 指定。记录 `created_by='mcp'` 与 audit；每会话最多 20 个；定时 run 内再次
  创建会被 `recursion_blocked`。AI 配置会话使用会话自身的权限模式（默认 `auto`），`paboot_tasks` 属于高危 MCP，因此创建任务时
  仍会经过现有 MCP 审批卡。`paboot_tasks` / `paboot_memory` 都是
  **精确授权 server**：「允许全部」只授权当前工具，不扩到未来工具；`forget` 必须逐次确认。
  `paboot_memory` 由 MCP server 自己 gate，Claude 的 PreToolUse matcher 会排除该前缀，避免双重弹窗。
- **CORS**：`Access-Control-Allow-Origin: *` 仅为让网页客户端可用；真正边界是 token。

### ⚠️ 重要边界：`workspace` 不是沙箱

`workspace` 只决定 **Claude 进程从哪个目录启动（spawn cwd）**，**不是文件系统沙箱**。
Claude 启动后，访问别的目录由「工具权限」决定，与 workspace 无关。
下表为**实测**行为（2026-09，Claude Code 当前版本）：

| 工具 | 行为 |
|---|---|
| Read / Grep | **不受 paboot 门禁**（matcher 不含它们），读任意路径都放行（见上文「读取不门控」） |
| Glob | 不受 paboot 门禁（matcher 不含它），只返回文件名 |
| Write / Edit / MultiEdit | `readOnly` 下硬拒绝；`auto` / `bypass` 下**直接放行**，可写任意路径 |
| Bash 只读（`cat`/`ls`/`grep`…） | 自动放行，**完全不看路径**——`cat <工作区外文件>` 一样放行 |
| Bash 常规开发命令 | `readOnly` 下硬拒绝；`auto` / `bypass` 下自动放行 |
| Bash 高危/不可逆命令 | `readOnly` 下硬拒绝；`auto` 下弹审批；`bypass` 下放行 |
| WebSearch / WebFetch | 三种模式下均默认自动放行 |

**空间自带的命令**不改变审批：内置空间定义里的 `bin/` 只会追加到**该空间会话**子进程的 `PATH`
（系统命令优先，run 结束即失效，不写 daemon 环境），命令本身仍按 Bash 的会话权限模式与只读白名单处理。

**因此读取从来不构成边界**：`Read` 与 `cat` 都放行，终点一致——paboot 对读取不做任何拦截。
曾评估给只读 Bash 白名单补路径校验以堵住这条，**已决定不做**——读命令放行的影响可接受，
而 agent 本就有 Bash 权限，堵住 `cat` 收益有限。（`env` 泄露 `PABOOT_TOKEN` 同理：
读命令本来就放行，摘掉 `env` 只是装饰。**但注意这不是「同一个值」**——见 [configuration.md](configuration.md) 的「operator token 解析顺序」，
env 命中时 `<data-dir>/token` 里可能是旧值。）

要做到文件级物理隔离，需要 OS 层沙箱（bwrap / firejail / 容器 / sandbox-exec），纯靠 Claude
Code CLI 做不到。`workspace` 的准确语义是「**从哪个目录启动**」，不是「只能碰哪些目录」。

### 授权的作用域

只剩一个「允许」：工具授权（「允许全部」），作用域 **Session + toolName**（MCP 为 server 级
通配），落点 `session_permission_grants`，在 Session 权限页撤销。

早期还有一类「目录授权」——批准越界读取后把目录记到工作区；随读取门控一并移除了。
现在 `workspace_dirs` 只是「手动添加的附加目录」（见 [protocol.md](protocol.md) 的「附加目录」），不来自任何审批。
