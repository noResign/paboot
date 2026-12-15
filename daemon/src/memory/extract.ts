import type { LlmCompletion, LlmProvider, LlmRequest } from '../llm/types.js';
import {
  DEV_MEMORY_CATEGORIES,
  LIFE_MEMORY_CATEGORIES,
  MEMORY_CATEGORIES,
  type MemoryCategory,
  type MemoryItem,
  type MemorySource,
  type Sensitivity,
} from './types.js';

export type WorkspaceFamily = 'life' | 'dev';

export interface ExtractedEvidence {
  sourceId: string;
  quote: string;
}

export interface ExtractedItemOperation {
  op: 'add' | 'update' | 'noop';
  targetId: string | null;
  category: MemoryCategory;
  topicKey: string;
  content: string;
  keywords: string[];
  confidence: number;
  importance: number;
  sensitivity: 'normal' | 'private';
  evidence: ExtractedEvidence[];
}

export interface ExtractedEpisode {
  title: string;
  summary: string;
  outcomes: string[];
  handoff: string;
}

export interface ExtractionResult {
  operations: ExtractedItemOperation[];
  episode: ExtractedEpisode | null;
}

export type ExtractionErrorCode = 'invalid_json' | 'invalid_schema' | 'provider_unavailable';

export class MemoryExtractionError extends Error {
  constructor(
    message: string,
    readonly code: ExtractionErrorCode,
  ) {
    super(message);
    this.name = 'MemoryExtractionError';
  }
}

const ALL_CATEGORIES = new Set<string>(MEMORY_CATEGORIES);
const SENSITIVITIES = new Set<Sensitivity>(['normal', 'private', 'secret']);

export function extractionSystemPrompt(family: WorkspaceFamily = 'life'): string {
  const isDev = family === 'dev';
  const categories = isDev ? DEV_MEMORY_CATEGORIES.join(' | ') : LIFE_MEMORY_CATEGORIES.join(' | ');
  const domainGuide = isDev
    ? [
        '你正在归纳「开发/项目工作区」的长期工程记忆。只提取跨会话仍有价值的工程经验：',
        '- convention：用户明确要求或纠正的代码风格、目录分层、命名与提交规范；',
        '- architecture：关键架构决策、模块职责边界及取舍原因；',
        '- gotcha：踩过的隐蔽坑、环境/构建/依赖限制、禁止触碰的边界；',
        '- workflow：测试、构建、部署与协作习惯。',
        '不要把一次性普通改 bug 过程、临时报错堆栈或常规常识当成长期记忆。',
      ].join('\n')
    : [
        '你正在归纳「个人空间」的长期个人记忆。只提取跨会话仍有价值的个人信息：',
        '- identity：职业、常住地、背景、长期身份事实；',
        '- preference：沟通风格、饮食作息、工具与审美等稳定偏好；',
        '- relationship：家人、朋友、同事、宠物等重要关系（把姓名/称呼/品种等别名放进 keywords）；',
        '- context：当前阶段关注主线、近期重要计划或状态（新状态应 update 取代旧状态）。',
        '不要提取寒暄闲聊、一次性问答、通用百科知识或助手单方面的猜测。',
      ].join('\n');

  return [
    '你是 paboot 的长期记忆归纳器（Memory v2）。只输出一个合法 JSON 对象，不要 markdown 代码块、不要解释。',
    domainGuide,
    '核心规则：',
    `1. category 只能取：${categories}。`,
    '2. 采用「读旧写新」增量归纳：参考 [existing_memories] 清单，输出 operations 数组：',
    '   - 全新主题用 op="add"；',
    '   - 已有主题发生状态变化、细节补充或纠正时，用 op="update" 并填写对应 targetId（或保持相同 topicKey），用最新准确结论直接替换旧表述；',
    '   - 已有记忆已充分覆盖且无新信息时省略或用 op="noop"。',
    '3. topicKey 是该主题在同分类下的稳定短标识（如 "residence"、"reply-style"、"pet-dog"、"db-migration-rule"）。',
    '4. content 是一句独立、清晰、可直接放进系统提示词的中文陈述（不超过 140 字）。',
    '5. keywords 提供 3~8 个高价值检索词（同义词、相关实体名、昵称/别名、模块名），提升后续无向量检索召回率。',
    '6. 每条 add/update 必须附带 evidence 数组；quote 必须逐字取自本次待抽取 [source] 的原文（不可引用 [context]）。',
    '7. 严禁输出密码、API Key、Token、私钥、验证码等机密（若涉及则直接忽略或标 sensitivity="secret" 以便服务端丢弃）；个人隐私/健康/财务标 sensitivity="private"，其余标 "normal"。',
    '8. 同时输出本会话的阶段足迹 episode：{title, summary, outcomes, handoff}。',
    '   - handoff 专门写「如果下次会话用户说『接着上次弄』，最需要知道当前停在哪一步或还剩什么未闭环」（若已完全闭环则填空字符串 ""）。',
    '输出 JSON 示例：',
    isDev
      ? '{"operations":[{"op":"add","targetId":null,"category":"convention","topicKey":"db-migration-append-only",' +
        '"content":"数据库表结构变更必须在 migrations.ts 追加新版本，禁止修改已发布的 migration",' +
        '"keywords":["migration","数据库","schema","migrations.ts"],"confidence":0.95,"importance":0.9,"sensitivity":"normal",' +
        '"evidence":[{"sourceId":"<source_id>","quote":"表结构变更必须在 migrations.ts 追加新版本"}]}],' +
        '"episode":{"title":"重构记忆存储层","summary":"将旧版多表迁移为精简的 v2 结构","outcomes":["完成 schema v2 与单测"],"handoff":"还剩桌面端面板适配未验证"}}'
      : '{"operations":[{"op":"add","targetId":null,"category":"identity","topicKey":"residence",' +
        '"content":"现居上海","keywords":["上海","居住地","城市","搬家"],"confidence":0.95,"importance":0.85,"sensitivity":"normal",' +
        '"evidence":[{"sourceId":"<source_id>","quote":"我上个月搬到上海了"}]}],' +
        '"episode":{"title":"搬家与生活近况沟通","summary":"记录了搬到上海后的通勤与生活偏好","outcomes":["更新居住城市信息"],"handoff":""}}',
  ].join('\n');
}

export function buildExtractionPrompt(
  sources: readonly MemorySource[],
  contextSources: readonly MemorySource[] = [],
  existingItems: readonly Pick<MemoryItem, 'id' | 'category' | 'topicKey' | 'content'>[] = [],
): string {
  const existingBlock =
    existingItems.length > 0
      ? '[existing_memories]\n' +
        existingItems
          .slice(0, 60)
          .map((item) => `- id=${item.id} | ${item.category}/${item.topicKey} | ${item.content}`)
          .join('\n') +
        '\n[/existing_memories]\n\n'
      : '';

  const context = contextSources.map(
    (source) =>
      `[context ${source.id} | ${new Date(source.occurredAt).toISOString()}]\n` +
      `${source.content}\n[/context]`,
  );
  const contextBlock =
    context.length > 0
      ? `以下前序上下文已处理过，仅用于理解指代，不可作为 evidence 引用：\n\n${context.join('\n\n')}\n\n`
      : '';

  const blocks = sources.map(
    (source) =>
      `[source ${source.id} | ${new Date(source.occurredAt).toISOString()} | kind=${source.kind}]\n` +
      `${source.content}\n[/source]`,
  );

  return `${existingBlock}${contextBlock}请从下面的最新消息中归纳长期记忆与会话足迹：\n\n${blocks.join('\n\n')}`;
}

export function parseExtractionResult(
  raw: string,
  sources: readonly MemorySource[],
  family: WorkspaceFamily = 'life',
): ExtractionResult {
  const document = parseJsonDocument(raw);
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new MemoryExtractionError('extraction response is not an object', 'invalid_schema');
  }
  const record = document as Record<string, unknown>;
  if (record['skip'] === true) {
    return { operations: [], episode: null };
  }
  const rawOps = record['operations'] ?? record['items'];
  if (rawOps !== undefined && !Array.isArray(rawOps)) {
    throw new MemoryExtractionError('operations must be an array', 'invalid_schema');
  }

  const byId = new Map(sources.map((source) => [source.id, source]));
  const defaultCategory: MemoryCategory = family === 'dev' ? 'convention' : 'context';
  const operations: ExtractedItemOperation[] = [];
  for (const entry of Array.isArray(rawOps) ? rawOps : []) {
    const parsed = parseOperation(entry, byId, defaultCategory);
    if (parsed) operations.push(parsed);
  }

  return {
    operations,
    episode: parseEpisode(record['episode']),
  };
}

export interface ExtractionDebugSink {
  onRequest(request: LlmRequest): void;
  onResponse(completion: LlmCompletion, durationMs: number): void;
  onError(error: unknown, durationMs: number): void;
}

export async function extractMemory(input: {
  provider: LlmProvider;
  providerId: string;
  model: string;
  family?: WorkspaceFamily;
  sources: readonly MemorySource[];
  contextSources?: readonly MemorySource[];
  existingItems?: readonly Pick<MemoryItem, 'id' | 'category' | 'topicKey' | 'content'>[];
  signal: AbortSignal;
  debug?: ExtractionDebugSink;
}): Promise<ExtractionResult> {
  const family = input.family ?? 'life';
  const request: LlmRequest = {
    provider: input.providerId,
    model: input.model,
    system: extractionSystemPrompt(family),
    messages: [
      {
        role: 'user',
        content: buildExtractionPrompt(input.sources, input.contextSources, input.existingItems),
      },
    ],
    tools: [],
    maxTokens: 2000,
    temperature: 0,
    signal: input.signal,
  };
  const started = Date.now();
  input.debug?.onRequest(request);
  try {
    const completion = await input.provider.complete(request);
    input.debug?.onResponse(completion, Date.now() - started);
    if (completion.finishReason === 'unavailable') {
      throw new MemoryExtractionError('memory provider is unavailable', 'provider_unavailable');
    }
    return parseExtractionResult(completion.text, input.sources, family);
  } catch (err) {
    input.debug?.onError(err, Date.now() - started);
    throw err;
  }
}

function parseOperation(
  item: unknown,
  sources: Map<string, MemorySource>,
  defaultCategory: MemoryCategory,
): ExtractedItemOperation | null {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;

  const opRaw = stringValue(record['op']) ?? 'add';
  if (opRaw === 'noop') return null;
  if (opRaw !== 'add' && opRaw !== 'update') return null;

  const content = stringValue(record['content']);
  if (!content) return null;

  const sensitivityRaw = (stringValue(record['sensitivity']) ?? 'normal') as Sensitivity;
  if (!SENSITIVITIES.has(sensitivityRaw) || sensitivityRaw === 'secret') return null;

  const categoryRaw = stringValue(record['category']);
  const category: MemoryCategory =
    categoryRaw && ALL_CATEGORIES.has(categoryRaw)
      ? (categoryRaw as MemoryCategory)
      : defaultCategory;

  const evidence = parseEvidence(record['evidence'], sources);
  if (evidence.length === 0) return null;

  const topicKey = stringValue(record['topicKey']) ?? '';
  const targetId = stringValue(record['targetId']);
  const keywords = stringArray(record['keywords']);
  const confidence = clamp(numberValue(record['confidence']) ?? 0.8, 0, 1);
  const importance = clamp(numberValue(record['importance']) ?? 0.6, 0, 1);

  return {
    op: opRaw,
    targetId,
    category,
    topicKey,
    content,
    keywords,
    confidence,
    importance,
    sensitivity: sensitivityRaw,
    evidence,
  };
}

function parseEpisode(raw: unknown): ExtractedEpisode | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = stringValue(record['title']) ?? '';
  const summary = stringValue(record['summary']) ?? '';
  const outcomes = stringArray(record['outcomes']);
  const handoff = stringValue(record['handoff']) ?? '';
  if (!title && !summary && outcomes.length === 0 && !handoff) return null;
  return {
    title: title || summary.slice(0, 80) || '会话足迹',
    summary,
    outcomes,
    handoff,
  };
}

function parseEvidence(
  raw: unknown,
  sources: Map<string, MemorySource>,
): ExtractedEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractedEvidence[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const sourceId = stringValue(record['sourceId']);
    const quote = stringValue(record['quote']);
    if (!sourceId || !quote) continue;
    const source = sources.get(sourceId);
    if (!source) continue;
    if (!normalizeForMatch(source.content).includes(normalizeForMatch(quote))) continue;
    out.push({ sourceId, quote });
  }
  return out;
}

function parseJsonDocument(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new MemoryExtractionError('extraction response has no JSON object', 'invalid_json');
  }
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new MemoryExtractionError('extraction response is not valid JSON', 'invalid_json');
  }
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item !== '');
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeForMatch(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}
