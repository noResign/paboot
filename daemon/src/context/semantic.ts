import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { resolveSessionEnd, resolveSessionEndsScope } from '../ends/scope.js';
import type { SessionEndsScope } from '../ends/scope.js';
import { renderEndContext } from '../ends/render.js';
import { buildKnowledgeSections } from '../knowledge/index.js';
import { renderPlanContext } from '../knowledge/plan-context.js';
import type { KnowledgeDocument, KnowledgeDocumentDetail } from '../knowledge/types.js';
import { buildConfirmedProfile } from '../memory/brief.js';
import { resolveReadPolicy, type MemoryReadPolicy } from '../memory/read-policy.js';
import { isMemoryInjectionEnabled } from '../memory/settings.js';
import type { MemoryStore } from '../memory/store/index.js';
import { log } from '../platform/log.js';
import type { ContextScope, ContextSection, ContextSectionKind } from './types.js';

/**
 * Runtime-agnostic semantic context layer.
 *
 * Every run (external runtime or builtin) collects the same semantic blocks
 * here; the runtime-specific adapters only render them onto their own channel
 * (native system prompt / first-message prelude / builtin runtime sections).
 * Adding a new context capability belongs in this file, never in one runtime's
 * adapter.
 */
export type SemanticContextKind =
  | 'workspace'
  | 'end'
  | 'requirements'
  | 'environment'
  | 'project'
  | 'knowledge'
  | 'memory'
  | 'skill-catalog'
  | 'task'
  | 'other';

export type SemanticContextStability = 'stable' | 'dynamic';
export type SemanticContextTrust = 'system' | 'workspace' | 'external';

export interface SemanticContextBlock {
  /** Stable identity used for dedupe. */
  source: string;
  kind: SemanticContextKind;
  scope: ContextScope;
  content: string;
  /** `stable` is cacheable across turns; `dynamic` may change per turn. */
  stability: SemanticContextStability;
  trust: SemanticContextTrust;
  priority: number;
  required?: boolean;
  /** Whole-block cap in the receiving channel's measure unit. */
  tokenBudget?: number;
}

/** External-runtime (ContextAssembler) projection of a semantic block. */
export function semanticBlocksToSections(
  blocks: readonly SemanticContextBlock[],
): ContextSection[] {
  return blocks.map((block) => ({
    kind: sectionKindFor(block.kind),
    scope: block.scope,
    priority: block.priority,
    ...(block.tokenBudget === undefined ? {} : { tokenBudget: block.tokenBudget }),
    content: block.content,
    source: block.source,
  }));
}

function sectionKindFor(kind: SemanticContextKind): ContextSectionKind {
  switch (kind) {
    case 'requirements':
      return 'requirements';
    case 'end':
      return 'end';
    case 'memory':
      return 'memory';
    case 'task':
      return 'task';
    case 'environment':
    case 'project':
    case 'skill-catalog':
    case 'other':
      return 'runtime';
    default:
      return 'workspace';
  }
}

// ---- knowledge ----

export interface KnowledgeContextResult {
  blocks: SemanticContextBlock[];
  /** How many confirmed documents contributed pointers. */
  documents: number;
}

export interface KnowledgeContextReader {
  root(workspaceId: string): string;
  confirmed(workspaceId: string, endId: string | null): KnowledgeDocument[];
}

export function buildKnowledgeContextBlocks(input: {
  knowledge: KnowledgeContextReader;
  workspaceId: string;
  endId: string | null;
}): KnowledgeContextResult | null {
  const documents = input.knowledge
    .confirmed(input.workspaceId, input.endId)
    .filter((doc) => doc.kind !== 'plan');
  if (documents.length === 0) return null;
  const sections = buildKnowledgeSections(
    input.knowledge.root(input.workspaceId),
    documents,
  );
  const blocks: SemanticContextBlock[] = sections.map((section) => ({
    source: section.source,
    kind:
      section.kind === 'requirements'
        ? 'requirements'
        : section.kind === 'end'
          ? 'end'
          : 'workspace',
    scope: section.scope,
    content: section.content,
    stability: 'dynamic',
    trust: 'workspace',
    priority:
      section.kind === 'requirements' ? 15 : section.kind === 'end' ? 12 : 10,
  }));
  return { blocks, documents: documents.length };
}

export function collectKnowledgeContextBlocks(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
): KnowledgeContextResult | null {
  if (session.runtime === 'command') return null;
  // Partial test harnesses omit the store; production always wires it.
  if (!ctx.knowledge) return null;
  try {
    // Archived ends stop contributing end-scoped knowledge; workspace docs stay.
    return buildKnowledgeContextBlocks({
      knowledge: ctx.knowledge,
      workspaceId: workspace.id,
      endId: resolveSessionEnd(ctx.db, session)?.id ?? null,
    });
  } catch (err) {
    // Injection is an optimisation: a broken knowledge store must never stop
    // the user's run. Surface it in the log and continue without the block.
    log.warn(`knowledge context failed for workspace ${workspace.id}: ${String(err)}`);
    return null;
  }
}

// ---- ends ----

export function buildEndsContextBlocks(input: {
  workspaceFamily: string;
  scope: SessionEndsScope;
}): SemanticContextBlock[] {
  if (input.workspaceFamily !== 'dev') return [];
  const { ends, primary } = input.scope;
  if (ends.length === 0 || !primary) return [];

  const rendered = renderEndContext(ends, primary);
  const blocks: SemanticContextBlock[] = [];
  if (rendered.primary) {
    blocks.push({
      source: 'end:primary',
      kind: 'end',
      scope: 'end',
      content: rendered.primary,
      stability: 'dynamic',
      trust: 'workspace',
      priority: 14,
    });
  }
  blocks.push({
    source: 'end:index',
    kind: 'end',
    scope: 'end',
    content: rendered.index,
    stability: 'dynamic',
    trust: 'workspace',
    priority: 13,
  });
  return blocks;
}

export function collectEndsContextBlocks(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
): SemanticContextBlock[] {
  if (session.runtime === 'command') return [];
  return buildEndsContextBlocks({
    workspaceFamily: workspace.family,
    scope: resolveSessionEndsScope(ctx.db, session),
  });
}

// ---- plan ----

export interface PlanContextResult {
  block: SemanticContextBlock;
  planId: string;
  title: string;
  path: string;
}

export interface PlanContextReader {
  get(workspaceId: string, id: string): KnowledgeDocumentDetail;
}

export function buildPlanContextBlock(input: {
  knowledge: PlanContextReader;
  workspaceId: string;
  planId: string;
}): PlanContextResult | null {
  try {
    const plan = input.knowledge.get(input.workspaceId, input.planId);
    if (plan.kind !== 'plan') return null;
    const content = renderPlanContext(plan);
    return {
      block: {
        source: 'plan',
        kind: 'task',
        scope: 'session',
        content,
        stability: 'stable',
        trust: 'workspace',
        priority: 5,
      },
      planId: plan.id,
      title: plan.title,
      path: plan.absolutePath,
    };
  } catch (err) {
    // A broken plan must not stop the implementation run; the user can still
    // see the missing document in the plan list.
    log.warn(
      `plan context failed for workspace ${input.workspaceId} (${input.planId}): ${String(err)}`,
    );
    return null;
  }
}

// ---- memory index ----

/** Progressive disclosure: a fixed instruction, never the claim list itself. */
export const MEMORY_INDEX = [
  '## 长期记忆',
  '本机保存了跨会话的长期记忆。涉及用户偏好、过去决定、未完成事项，或用户说「上次 / 之前 / 记得」时，',
  '先调用 `search_memory(query)` 查询；需要原文用 `memory_source(id)`，需要时间线用 `memory_timeline`，',
  '未完成事项用 `list_open_loops`。不要凭印象编造记忆内容。',
].join('\n');

export function resolveMemoryReadPolicy(
  ctx: AppContext,
  workspace: WorkspaceRow,
): MemoryReadPolicy | null {
  const settings = ctx.db.workspaces.getMemorySettings(workspace.id);
  if (!isMemoryInjectionEnabled(workspace, settings)) return null;
  const policy = resolveReadPolicy({
    workspace,
    workspaces: ctx.db.workspaces.listWorkspaces(),
    getSettings: (workspaceId) => ctx.db.workspaces.getMemorySettings(workspaceId),
  });
  return policy.scopes.length === 0 ? null : policy;
}

export function buildMemoryIndexBlock(input: {
  memoryMode: string | null;
  purpose: string | null;
  policy: MemoryReadPolicy;
  store?: MemoryStore;
  now?: number;
}): SemanticContextBlock | null {
  if (input.memoryMode !== 'normal') return null;
  if (input.purpose === 'task_config') return null;
  if (input.policy.scopes.length === 0) return null;
  const confirmed = input.store
    ? buildConfirmedProfile(
        input.store,
        input.policy,
        input.now === undefined ? {} : { now: input.now },
      )
    : [];
  const content =
    confirmed.length > 0
      ? `${MEMORY_INDEX}\n\n## 已确认画像\n${confirmed.join('\n')}`
      : MEMORY_INDEX;
  return {
    source: 'memory:index',
    kind: 'memory',
    scope: 'workspace',
    content,
    stability: 'stable',
    trust: 'workspace',
    priority: 8,
  };
}

export function collectMemoryIndexBlock(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  options: { now?: number } = {},
): SemanticContextBlock | null {
  if (session.runtime === 'command') return null;
  if (!ctx.memory) return null;
  if (session.purpose === 'task_config') return null;
  if (session.memory_mode !== 'normal') return null;
  try {
    const policy = resolveMemoryReadPolicy(ctx, workspace);
    if (!policy) return null;
    return buildMemoryIndexBlock({
      memoryMode: session.memory_mode,
      purpose: session.purpose,
      policy,
      store: ctx.memory,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } catch (err) {
    // Injection is best-effort; a broken memory.db must not block the run.
    log.warn(`memory context failed for workspace ${workspace.id}: ${String(err)}`);
    return null;
  }
}

// ---- shared stable blocks for builtin ----

/**
 * Collect the stable semantic blocks builtin renders as its runtime-context
 * sections. External runtimes call the same collectors through their prelude
 * adapters (`runs/*-context.ts`), so both channels see the same content.
 */
export function collectSharedRunContextBlocks(
  ctx: AppContext,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    planId?: string | null;
    /** Normalized current time for deterministic profile rendering/tests. */
    now?: number;
  },
): SemanticContextBlock[] {
  const blocks: SemanticContextBlock[] = [];
  blocks.push(...collectEndsContextBlocks(ctx, input.session, input.workspace));

  const knowledge = collectKnowledgeContextBlocks(ctx, input.session, input.workspace);
  if (knowledge) blocks.push(...knowledge.blocks);

  const planId = input.planId ?? input.session.plan_id ?? null;
  if (planId) {
    const plan = buildPlanContextBlock({
      knowledge: ctx.knowledge,
      workspaceId: input.workspace.id,
      planId,
    });
    if (plan) blocks.push(plan.block);
  }

  const memory = collectMemoryIndexBlock(ctx, input.session, input.workspace, {
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (memory) blocks.push(memory);

  return blocks;
}
