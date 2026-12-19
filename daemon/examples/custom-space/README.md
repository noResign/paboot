# 自定义空间示例（`custom-demo`）

本目录是一份**零改主干源码、直接拷贝即运行**的自定义空间扩展样例，适用于任意垂直场景——例如自媒体空间的「创作台 / 运营页」、企业研发空间的「需求 / 发布页」、科研空间的「文献 / 实验页」等，也可直接给 AI 参考仿写。

---

## 目录说明

```text
daemon/examples/custom-space/
├─ spaces/custom-demo/                  # 整体放入 ~/.paboot/custom-spaces/ 自动加载
│  ├─ space.json                        # 声明 ui.navItems + mcpServers
│  ├─ capability.mjs                    # Daemon 自动加载：鉴权 HTTP 路由 + 语义上下文注入
│  ├─ content/WORKSPACE.md
│  ├─ content/conventions/workflow.md
│  ├─ bots/01-planner.json
│  ├─ skills/item-review/SKILL.md
│  └─ mcp/board-mcp.mjs                 # 可直接运行的 stdio MCP Server
└─ desktop-spaces/custom-demo/          # 整体放入 desktop/src/renderer/src/custom-spaces/ 自动扫描
   ├─ index.tsx                         # 空间 UI 唯一入口（可导出多个页面模块 + 引入 styles.css）
   ├─ api.ts                            # 该空间自己的 daemon 接口封装
   └─ BoardPage.tsx                     # 页面组件（复杂空间可继续拆 components/、hooks/ 等任意目录）
```

---

## 两行命令完整跑通（零改主干代码）

```bash
# 1. 安装空间包（含 space.json、规范、Bot、Skill、MCP 与自动加载的 capability.mjs）
mkdir -p ~/.paboot/custom-spaces
cp -R daemon/examples/custom-space/spaces/custom-demo ~/.paboot/custom-spaces/custom-demo

# 2. 安装 Desktop 空间 UI 目录（按空间 key 独立成目录，已 gitignore，自动扫描 index.tsx）
cp -R daemon/examples/custom-space/desktop-spaces/custom-demo \
      desktop/src/renderer/src/custom-spaces/custom-demo
```

重启 daemon（并重新打开或热更新 Desktop）后：
1. 新建工作区或在工作区设置套用 **「自定义空间示例」**；
2. 切到该工作区后，最左侧栏分割线下方会自动出现 **「看板」** 图标（`⌘K` 命令面板也可搜索）；
3. 在「看板」页面新建/切换条目状态，与 AI 对话调用 `custom_board` MCP 工具实时共享同一份 `<dataDir>/workspaces/<id>/custom-board.json`，且活跃条目会自动注入所有 Runtime 的会话上下文；
4. 点击「交给 AI 处理」直接拉起「策划助手」会话；切回个人空间或普通工作区时，左侧栏入口、上下文与 MCP 均自动隐藏/卸载。

> 如果你只想试纯空间包 + MCP（不装自定义 UI 页），只执行第 1 步即可；未注册的 `viewKey` 会被 Desktop 安全忽略。
