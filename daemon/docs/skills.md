# Skills

> 代码：`src/skills/`（registry / roots / service / apply / catalog）、`src/routes/skills.ts`。

技能是一个目录下的 `SKILL.md`（极简 frontmatter + Markdown 正文）。paboot 里有两个作用域：

- **全局用户技能**：`<dataDir>/skills/<id>/SKILL.md`（即 `~/.paboot/skills`）
- **工作区技能**：`<workspace.path>/.paboot/skills/<id>/SKILL.md`，同名时覆盖全局

paboot 是唯一编辑入口；保存 / 删除时会把技能**链接到各 runtime 自己的发现目录**，让 runtime
按原生机制加载（不再有 `paboot_skills` MCP）。

## 落盘映射

| runtime | 全局技能（用户级） | 工作区技能（项目级） |
|---|---|---|
| Claude Code | `$CLAUDE_CONFIG_DIR/skills`（默认 `~/.claude/skills`） | `<workspace>/.claude/skills` |
| Codex | `$CODEX_HOME/skills`（默认 `~/.codex/skills`） | `<workspace>/.codex/skills` |
| DSH | `$DSH_HOME/skills`（默认 `~/.dsh/skills`） | `<workspace>/.dsh/skills` |
| Antigravity | `$ANTIGRAVITY_CONFIG_DIR/skills`（默认 `~/.gemini/config/skills`） | `<workspace>/.agents/skills` |

> 实测（Antigravity `agy 1.6.4`）：全局目录 `~/.gemini/config/skills` 与工作区内软链
> （`<workspace>/.agents/skills/<id>` → `<workspace>/.paboot/skills/<id>`）均能被 `agy acp` 发现；
> 但 `agy acp` 会忽略工作区 `.agents/skills/` 中解析到**工作区之外**的软链。因此，空间内置模板技能
> 同步到 `.agents/skills/<id>` 时采用**受管目录拷贝**（写入 `.paboot-managed.json` 标记来源与内容指纹），
> 支持增量更新、解绑清理与工作区覆盖替换，同时绝不覆盖无标记的用户自有目录。

> 实测（Codex CLI 0.160）：用户级 `$CODEX_HOME/skills` 会被 `skills/list` 扫描，接受我们的
> frontmatter（`when-to-use` / `allowed-tools` 不会被拒绝），并且能正确跟随符号链接目录
> （`skills/list` 返回的是链接解析后的真实路径）；项目级 `.codex/skills` 目录仍会写入，
> 是否被当前 Codex 版本扫描取决于 Codex 自身。DSH 则明确支持 `<repo>/.dsh/skills` 作为项目级根。
> Codex 自己在 `$CODEX_HOME/skills/.system` 下的内置技能不会被 paboot 触碰。

实现是**目录符号链接**（Windows 用 junction），目标指向 paboot 的来源目录，所以：

- 在 paboot 里编辑正文，runtime 下一次读取就是最新内容；
- 链接只按 skill id 创建，不触碰 runtime 目录里已有的其他技能；
- 删除时只移除「解析回 paboot 作用域」的链接，用户自己的同名真实目录/链接不会被删；
- 目标已存在且不是 paboot 管理的链接时，跳过该 runtime 并记 warning，不覆盖。

创建/修改/删除会即时同步；daemon 启动时还会全量 `syncAllSkills()` 补齐缺失链接、清理源已被
外部删除的悬空链接。GET 请求是只读的：打开技能页不会再创建/删除任何链接。

## 管理接口

- 全局：`GET /api/skills`、`GET/PUT/DELETE /api/skills/:id`、`PUT /api/skills/:id/runtimes`
- 工作区：`GET /api/workspaces/:id/skills`、`GET/PUT/DELETE /api/workspaces/:id/skills/:sid`、
  `PUT /api/workspaces/:id/skills/:sid/runtimes`

`PUT` 是 upsert，body 为 `{ name?, description, whenToUse?, allowedTools?, body, files? }`。
id 必须匹配 `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`。写接口 operator-only。

`SkillDto.runtimes`（`claude|codex|dsh|antigravity`）表示这个技能同步到哪些 runtime。默认全部；通过
`PUT .../runtimes`（body `{ runtimes: [...] }`）设置，传空数组即只留在 paboot。选择存在技能目录内的
`.runtime-sync.json`（点文件，不出现在文件清单里）。保存 / 删除 / daemon 启动的 `syncAllSkills()`
都按这份配置建或删链接，所以取消同步不会被重启打回来。覆盖导入（`overwrite=1`）是整目录替换，
导入前会先读出这份配置、写回新目录，否则用户的同步选择会被重置成全同步。

- 技能是目录包：只有 `SKILL.md` 必需；`references/`、`scripts/`、`assets/` 都可选。
- `files` 可选（`references/*.md`、`scripts/*`），只在需要随保存写文件时提供；编辑已有技能
  不带 `files` 就完全不动包内文件。
- 编辑只重写 `SKILL.md`，**保留未管理的 frontmatter**（`version`、`metadata` 及其嵌套行），
  被管理键的缩进续行会一起移除，避免留下孤立 YAML 列表项。
- `GET /api/skills/:id` 的 `files` 返回整个目录的文件清单（路径 + 大小，含 SKILL.md）。

## 扫描 / 管理 runtime 目录里已有的技能

`GET /api/runtime-skills`、`GET /api/workspaces/:id/runtime-skills` 会按当前作用域扫描
Claude / Codex / DSH / Antigravity（全局为各自 config 下的 `skills/`，工作区为 `.claude/.codex/.dsh/.agents` 的 `skills/`），返回每个 runtime 能发现的技能（含其他工具安装、非 paboot
管理的）。每条带 `runtime / id / name / description / path / layout(dir|file) / symlink /
managedByPaboot`，界面上显示真实路径并允许删除：

- paboot 创建的链接（`managedByPaboot=true`）不能在这里删，会 409 `skill_managed_by_paboot`；
  请到 paboot 技能列表删（删除后链接由同步逻辑清理）。
- 真实目录 → 递归删除；符号链接 → 只删链接本身，目标不动；flat `<id>.md` → 删该文件。
- `.system` 等点开头目录不扫描；单目录最多读 1000 项。

## zip 导入

`POST /api/skills/import`、`POST /api/workspaces/:id/skills/import`，body 是原始 zip
（`Content-Type: application/zip`），query 可选 `id`、`overwrite=1`。

- 接受 `SKILL.md` 在 zip 根，或任意一层目录包着它（含 GitHub `repo-main/skills/<name>/SKILL.md`
  这种结构；包装目录会被剥掉，可带 `scripts/` / `references/` / `assets/`）。
- 上限：zip 32 MB、解压总量 64 MB、单文件 10 MB、1000 项；`SKILL.md` ≤ 256 KB。
- 拒绝绝对路径、盘符、`..`；忽略 `__MACOSX` / `.DS_Store`。
- 先解到作用域内的临时目录，校验 frontmatter（必须有 description）后再 rename；目标已存在时
  默认 409 `skill_exists`，`overwrite=1` 才替换。
- id 优先级：query `id` → 顶层目录名 → frontmatter name 的 slug。

## 安全

- 写入时拒绝符号链接目录 / 文件，先写临时文件再 rename，路径固定在对应作用域的 `skills/` 下。
- 单个 `SKILL.md` 上限 256 KB；frontmatter 字段折成单行，防止换行注入额外键。
- 目录扫描会 realpath 校验，`SKILL.md` 逃出技能目录时忽略。
- 运行时链接的替换/删除都要求目标解析回 paboot 作用域目录，避免动到用户自己的技能。

## builtin 自助安装

builtin runtime 多一个 `save_skill` 原生工具：用户在对话里让 AI 装技能时，它直接把
`<id>/SKILL.md` 写进对应作用域（默认工作区，`scope=user` 需要 local profile），随后按上面的同步
配置链接到 runtime 目录。它绕过路径策略（用户级技能在 dataDir 下，普通 Write 够不到），但仍走正常
写审批；read-only 与 peer run 不挂载这个工具。`scope=user` 会写 dataDir 并链接到 runtime home，
所以即使在 `auto` 模式下也会强制走审批；工作区作用域仍按普通写处理。工具描述里已写明存放规范和
「不要手写 `.claude/.codex/.dsh/.agents` 镜像」，因此不需要往系统提示词里塞路径。

## Agent 白名单

`agents.skills`（`string[] | null`）仍然只对 **builtin** 生效（映射为 `AgentProfile.allowedSkills`，
在 catalog 与 `load_skill` 两侧过滤）。外部 runtime 现在由各自的目录原生发现技能，paboot 不再
做 per-agent 过滤；`null` 表示全部可用。

## 测试

`tests/builtin-skills.test.ts`（builtin 行为）、`tests/skills-service.test.ts`（双作用域 CRUD /
路径穿越 / 符号链接）、`tests/skills-apply.test.ts`（四个 runtime 链接 / 冲突 / 悬空链接清理）、
`tests/skills-routes.test.ts`（接口 + 落盘 + 运行时列表/删除 + zip 导入）、
`tests/skills-runtime.test.ts`、`tests/skills-import.test.ts`。
