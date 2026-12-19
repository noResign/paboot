# 自定义空间原生页面自动扫描目录

**推荐按空间 key 建子目录**（每个空间一个独立目录，内部可任意拆多页面、子组件、hooks、store、API 与 CSS）：

```text
desktop/src/renderer/src/custom-spaces/
├─ custom-demo/
│  ├─ index.tsx          ← 唯一入口，自动扫描注册（导出单个模块或模块数组）
│  ├─ BoardPage.tsx
│  ├─ api.ts
│  ├─ components/        ← 不会被误扫，可随意拆任意层级
│  └─ styles.css         ← 在 index.tsx 里直接 import './styles.css' 即可生效
└─ media-studio/
   ├─ index.tsx          ← 可一次导出 [CreatorPageModule, AnalyticsPageModule]
   ├─ CreatorPage.tsx
   └─ AnalyticsPage.tsx
```

自动扫描规则（见 `features/shell/customModules.ts`）：
- 扫描 `custom-spaces/*/index.{ts,tsx}`（推荐：按空间分目录，内部文件互不干扰）；
- 也兼容顶层单文件 `custom-spaces/*.{ts,tsx}`（轻量尝鲜用）；
- 入口文件支持导出 `export default moduleDescriptor`、`export default [modA, modB]` 或具名 `export function register()`；
- 本目录除本 `README.md` 外均已 `.gitignore`，私有空间页面不会污染开源仓。

完整可直接复制试用的示例见 `daemon/examples/custom-space/README.md`。
