# daemon 技术方案 · 共享 LLM 层（`llm/`）

> 索引见 [daemon.md](daemon.md)。P0.4 只落骨架：类型契约、provider 目录、凭据、registry 与
> `none` 降级。具体 HTTP adapter（Anthropic Messages / OpenAI 兼容）在 P3.1；provider 管理 API /
> 设置页在 P2。本层同时服务 builtin runtime、Memory 和后台任务，任何人不得另建 provider 栈。

## 1. 契约

`LlmRequest`：`provider`、裸 `model`、`system`、`messages`（中立 `LlmMessage[]`）、`tools`、
`maxTokens?`、`temperature?`、`signal`。provider 专属的消息格式不进入契约，由 adapter 自行 render。

中立内容块支持 `text`、`thinking`（带 `signature`，供 Anthropic 工具续接时回放）、`image`、`tool_use`、`tool_result`。`image` 是
`{ type: 'image', mediaType: 'image/png'|'image/jpeg'|'image/webp'|'image/gif', data }`，
`data` 是**不带 `data:` 前缀的 base64**。图片只在请求边界变成 base64：builtin transcript / SSE /
事件只保留 attachment 引用，字节存 `~/.paboot/attachments/`，不进 DB、不进日志。未指定 `maxTokens`
时 Anthropic 与 OpenAI 兼容 adapter 默认上限均为 `16_384`。

`LlmChunk`（流式）：

- `text_delta` / `reasoning_delta` / `reasoning_signature`；
- `tool_call_start` / `tool_call_delta`（工具参数是**原始 JSON 字符串**，由 loop 累积解析）；
- `usage`（`Usage` + `contextTokens`）；
- `finish`（`FinishReason` + 可选 `rawReason`）。

`LlmCompletion`：`text`、`reasoning?`、`toolCalls`、`finishReason`、`rawFinishReason?`、`usage`。
`complete()` 无工具、非流式（或内部聚合），供 Memory 抽取 / 整理、会话标题等后台调用；
不要为了抽取 spawn 一个 agent 会话。

`FinishReason`：`stop | length | tool_use | content_filter | error | cancelled | unavailable`。
`unavailable` 只由显式 `none` provider 产生。

## 2. Provider 目录与模型 id

模型 id 统一 `<provider>:<model>`，在**第一个冒号**处切分（模型名可以再含冒号）。
`catalog.parseModelId` / `formatModelId` 负责编解码；未知 provider / 非法 id 抛 `LlmError`，
由调用方转成 400，不做静默回退。

内置模板：`anthropic`、`openai`、`deepseek`（后两者是 OpenAI 兼容 kind，baseUrl 不同）。
模板只给 baseUrl、`apiKeyEnv` 和空模型数组；模型目录由 P2 刷新 / P3 adapter 填充，
避免把会过期的模型名写死。模型元数据支持 `supportsTools` / `supportsImages` / `enabled` /
可选 `price`（`inputPerMTok` / `outputPerMTok`，用于内置 runtime 的 run 累计 cost）：附件入口和
请求构造都要先看当前模型是否支持图片；非 vision 模型的历史图片在渲染时替换为文字占位
（「图片已省略：当前模型不支持图片输入」），不让 run 整体失败。

Provider 来源按 id 合并，后者覆盖前者：

1. 内置模板；
2. `PABOOT_LLM_PROVIDERS` 内联 JSON；
3. `PABOOT_LLM_PROVIDERS_FILE`（默认 `~/.paboot/providers.json`，存在才读）。

`models` 数组整体替换，不做逐模型合并（避免出现删不掉的幽灵模型）。新 id 首次定义必须带
`kind` + `baseUrl`。JSON 格式支持数组或 `{ providers: [...] }`；单个条目坏掉只记 warning 跳过，
不会拖垮整个目录。

## 3. 凭据（只写不读）

密钥解析顺序：providers.json / 内联 JSON 的 `apiKey` → provider 的 `apiKeyEnv` 环境变量 → 无。
支持的 env：`ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` / `OPENAI_API_KEY`（以及各自的
`*_BASE_URL`，由 provider 定义覆盖）。

- `loadProviders()` 返回内部 `ResolvedProvider`（含 `apiKey`，只给 adapter 用）；
- **任何 API / 日志 / DB 都只能使用 `toPublicProvider()`**：只有 `hasApiKey` 与
  `apiKeySource: file|env|null`，没有明文 key；
- `writeProvidersFile()` 原子写入（临时文件 + rename），权限固定 `0600`；目录不存在时创建。
- 本层不落 SQLite；provider 管理 API（P2）负责「省略=不变 / null=清除 / 字符串=覆盖」的语义。

## 4. Registry 与 `none`

`LlmRegistry` 持有 provider 实例，始终注册 `none`：

- `none.available=false`，`unavailableReason='no llm provider configured'`；
- `none.stream()` 只 yield `{type:'finish', reason:'unavailable'}`；`none.complete()` 返回
  `finishReason:'unavailable'`、`usage:null`——**不抛异常**，调用方即使忽略 `available` 也只会
  得到明确的空结果；
- `hasAvailableProvider()` 是 Memory「仅记录、不抽取」的判断依据；
- `resolveModel('<provider>:<model>')` 切分并 `require` provider；未知 provider 抛 `LlmError`。

P0.4 只注册 `none`。P3.1 的 adapter 由 catalog + `ResolvedProvider` 构造后 `register()`；
真实 provider 的 `available` 由 adapter 根据 key / 配置决定。

## 5. 统一模型槽位与一次性任务入口

为避免各业务模块重复筛选 Provider、解析 `<provider>:<model>` 与手写超时/JSON 容错，所有非对话类 AI 能力与模型选择收拢在 `llm/` 下两个模块：

- **模型槽位与解析（`llm/model-selection.ts`）**：
  - 统一维护 `default`（`settings.default_model`，供 Builtin 默认对话、AI 生成 Bot/内阁、外部 Runtime 会话标题及后续通用 AI 辅助）与 `memory`（`settings.memory_model`，供个人空间记忆后台提取）两个全局槽位；
  - `syncModelDefaults()` 在 daemon 启动及所有 Provider 写操作（新增/编辑/删除/刷新模型）后自动运行：
    - 首次出现可用模型（已配 Key 且 `enabled !== false`）时，自动将首个可用模型写入 `default_model`，并将轻量非推理模型（优先避开 `reasoner`/`opus`/`thinking` 等重型模型）预选写入 `memory_model`；各工作区记忆总开关本身默认关闭，未手动启用前不会触发后台整理或消耗 token；
    - 当前 `default_model` 失效时自动顺延到下一个可用模型（无可用模型时清空）；
    - 用户通过 `/api/config` 显式关闭 `memory_model`（无 `PABOOT_MEMORY_MODEL` 环境变量兜底时写入 `'off'` 哨兵）后，后续 Provider 改动不会再自动重新开启。
  - `validateModelSelection()`、`collectUsableCandidates()`、`resolveLlmModel()` 成为 Builtin、Memory、`/api/config` 与后台任务的单一真源。
- **一次性 AI 调用封装（`llm/tasks.ts`）**：
  - 提供 `completeText()` 与 `completeJson<T>()`，统一按槽位解析模型、串联 `timeoutMs` 与外部 `AbortSignal`、归一化错误码（`no_provider` / `model_unavailable` / `timeout` / `empty_response` / `bad_json` / `request_failed`）并容错剥离 markdown code fence；
  - 当前已接入 AI 生成 Bot / 补全定义 / 生成内阁（`agents/definition-draft.ts`）与会话标题生成（`runs/session-title.ts`），后续新增通用 AI 辅助功能直接复用此入口。
