# MCP & 技能（移动端）

入口：**设置 → MCP & 技能 → 「管理 MCP 与技能」**，整页（非 sheet），顶部返回。

## 结构

- 顶部两个 Tab：`MCP servers` / `技能`；右上角「+ 新增」作用于当前 Tab。
- 切换 Tab 不丢已加载的数据。

## MCP servers

列表**只展示用户自定义的 server**；daemon 内置的三个（tasks / todos / memory）仍会自动注入，
但不在此页显示。每张卡片：名称 + 传输方式（stdio / 远程 HTTP / 远程 SSE）、启用开关、
命令或 URL（等宽）、env / header 键名、行内「编辑 / 测试 / 删除」。

- 「+ 新增」/「编辑」打开表单：
  - 名称（必填，`paboot_` 开头会被拒绝）
  - 类型：stdio / HTTP / SSE
  - stdio：命令、参数（每行一个）、环境变量（动态键值行）
  - 远程：URL、请求头（动态键值行）
  - 启用开关
- 「测试」显示 `连接成功 · N 个工具：…` 或错误文本。
- 删除需确认；提示「之后所有 run 都不再注入」。

## 技能

- 作用域切换：`全局` / `当前工作区`（未选工作区时禁用后者）。
- 卡片：名称、id（等宽）、作用域、描述、适用场景、底部「同步到」三个 runtime 标签
  （选中 = 已同步）、行内「编辑 / 删除」。
- 默认同步到 Claude Code / Codex / DSH 的技能目录：全局技能 → 用户级
  （`~/.claude/skills` 等），工作区技能 → 项目级（`<workspace>/.claude/skills` 等）。
  点掉某个 runtime 即取消同步（只删链接，不删技能本身）。
- 设置页**不提供新建技能**：新技能在对话里让 agent 直接生成，或通过 zip 导入；这里只做
  导入、编辑与删除。编辑器底部展示包内文件名，编辑已有技能不会改动这些文件。
- 「导入 zip」：选择技能压缩包导入到当前作用域；同名时弹窗确认覆盖，覆盖会保留原有同步选择。
- **其他工具装的技能**：只扫描并列出非 paboot 管理的条目（跟随作用域），显示名称、id、
  runtime、路径，可删除；paboot 同步过去的技能在上方开关里控制。
- 编辑表单：ID（AI 草稿可改、编辑已有只读）、名称、描述（必填）、适用场景、允许的工具（逗号分隔）、
  正文 Markdown（必填）。
- 工作区技能写入 `<workspace>/.paboot/skills`，优先于同名全局技能。

## 平台差异

- Android：`McpSkillScreen` 使用 `AlertDialog` 承载表单，表单区可滚动。
- iOS：`McpSkillViewController` + 两个编辑 VC，以 `UINavigationController` 模态呈现。
- 保存失败时表单保持打开并展示 daemon 的错误。
