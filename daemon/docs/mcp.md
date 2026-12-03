# MCP servers（用户自定义）

> 代码：`src/mcp/injection.ts`（注入）、`src/mcp/user-servers.ts`（校验 / 行映射）、
> `src/mcp/probe.ts`（连通测试）、`src/routes/mcp-servers.ts`、`src/db/db.ts`（`mcp_servers` 表）。

除内置的 `paboot_tasks` / `paboot_todos` / `paboot_memory` / `paboot_plans` 外，用户可以在客户端
「设置 → MCP & 技能」里添加任意 MCP server。它们存在 daemon 的 SQLite 里，**每个 run 自动注入
所有 runtime**。`paboot_plans` 例外：只在 `purpose='cabinet'` 的内阁会议上挂载，只提供
`save_plan`；普通会话拿不到这个工具。

## 数据模型

`mcp_servers`：

| 列 | 说明 |
|---|---|
| `id` | UUID |
| `name` | 唯一；`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`，`paboot_` 前缀保留给内置 server |
| `transport` | `stdio` / `http`（Streamable HTTP）/ `sse`（旧式 HTTP+SSE） |
| `command` / `args` / `env` | stdio 字段；args/env 以 JSON 存储 |
| `url` / `headers` | 远程字段；headers 以 JSON 存储 |
| `enabled` | 关闭后不注入任何 run |

用户 stdio server 的 env 会带上 `PATH`/`HOME` 等基础变量（否则 `npx` 之类无法把子进程拉起来），
但不会继承 daemon 的 `PABOOT_*` 或 provider 密钥。

接口：`GET /api/mcp-servers`、`GET/PATCH/DELETE /api/mcp-servers/:id`、`POST /api/mcp-servers`、
`POST /api/mcp-servers/:id/test`。**写接口只允许 operator token**（`requireRolePolicy` 既有策略）。
列表只返回 `envKeys` / `headerKeys`；带值的详情 `GET /api/mcp-servers/:id` **也只允许 operator**
（agent token 对 GET 是全通的，必须在路由里单独拦截）。

列表**只返回用户自定义的 server**；daemon 内置的 `paboot_tasks` / `paboot_todos` /
`paboot_memory` / `paboot_plans` 仍会在对应 run 自动注入（`paboot_plans` 仅内阁会议），
但不出现在管理页里（显示也无法操作）。

## 注入

`perRunToolServers()` 先放内置 server，再追加 `enabledUserToolServers()`；同名（内置）优先。
`ToolServerSpec` 是判别联合：

```ts
{ name, transport: 'stdio', command, args, env }
{ name, transport: 'http' | 'sse', url, headers }
```

各 runtime 的翻译：

| runtime | stdio | http | sse |
|---|---|---|---|
| Claude | `--mcp-config` `{command,args,env}` | `{type:"http",url,headers}` | `{type:"sse",url,headers}` |
| Codex | `-c mcp_servers.*.command/args/env` | `-c mcp_servers.*.url` + `.http_headers` | **跳过**（Codex 只支持 Streamable HTTP） |
| DeepSeek（ACP） | `{name,command,args,env}` | `{name,type:"http",url,headers}` | `{name,type:"sse",...}` |
| builtin | 内置 stdio 客户端 | `@modelcontextprotocol/sdk` 的 Streamable HTTP 客户端 | SDK 的 SSE 客户端 |

## 安全边界

- 用户新增 MCP server 等于允许 daemon 在自己的主机上执行任意命令 / 访问任意 URL，所以写接口
  只对 operator 开放，`agent` 角色只能 GET。
- `env` 的 `PABOOT_*` 键被拒绝（防止伪造内部 server 的凭据注入）；header 值拒绝 CR/LF。
- 运行时审批仍走各 runtime 原有 MCP 门控：Claude 的 PreToolUse hook、builtin 的
  `sideEffect: 'mcp'` 策略；Codex 的 user server 与内置 server 一样带
  `default_tools_approval_mode="approve"`。
- `/debug` 的 tool server 快照只记录键名，不记录 env/header 的值。

## 测试

`tests/mcp-transport.test.ts`（三种 runtime 翻译 + 内置名优先）、`tests/mcp-servers-routes.test.ts`
（CRUD / 脱敏 / 保留名 / 连通测试）、`tests/mcp-injection.test.ts`。
