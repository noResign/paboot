import path from 'node:path';
import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { buildKnowledgeSections } from '../knowledge/index.js';
import { renderPlanContext } from '../knowledge/plan-context.js';
import type { KnowledgeDocument, KnowledgeDocumentDetail } from '../knowledge/types.js';
import {
  buildMemoryBrief,
  MEMORY_TOOL_GUIDANCE,
  resolveSessionMemoryPrompt,
} from '../memory/brief.js';
import { resolveReadPolicy, type MemoryReadPolicy } from '../memory/read-policy.js';
import { isMemoryInjectionEnabled } from '../memory/settings.js';
import type { MemoryStore } from '../memory/store/index.js';
import { log } from '../platform/log.js';
import { SESSION_OVERVIEW_TOOL_GUIDANCE } from '../session-overview/index.js';
import { workspaceSpaceKey } from '../spaces/identity.js';
import { findRealRepoInstructionFile } from '../spaces/seed.js';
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
      return 'runtime';
    case 'other':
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
  confirmed(workspaceId: string): KnowledgeDocument[];
}

export function buildKnowledgeContextBlocks(input: {
  knowledge: KnowledgeContextReader;
  workspaceId: string;
}): KnowledgeContextResult | null {
  const documents = input.knowledge
    .confirmed(input.workspaceId)
    .filter((doc) => doc.kind !== 'plan');
  if (documents.length === 0) return null;
  const sections = buildKnowledgeSections(
    input.knowledge.root(input.workspaceId),
    documents,
  );
  const blocks: SemanticContextBlock[] = sections.map((section) => ({
    source: section.source,
    kind: section.kind === 'requirements' ? 'requirements' : 'workspace',
    scope: section.scope,
    content: section.content,
    stability: 'dynamic',
    trust: 'workspace',
    priority: section.kind === 'requirements' ? 15 : 10,
  }));
  return { blocks, documents: documents.length };
}

function buildRepoInstructionsPointerBlock(
  workspacePath: string,
): SemanticContextBlock | null {
  const fileName = findRealRepoInstructionFile(workspacePath);
  if (!fileName) return null;
  const absolute = path.join(workspacePath, fileName);
  return {
    source: 'workspace:repo-instructions',
    kind: 'workspace',
    scope: 'workspace',
    content: [
      '## 仓库工作区说明',
      `- [${fileName}] 工作区根目录项目规范与总览 — ${absolute}（如当前运行时未自动加载，请先 Read 该文件）`,
    ].join('\n'),
    stability: 'stable',
    trust: 'workspace',
    priority: 12,
  };
}

export function collectKnowledgeContextBlocks(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
): KnowledgeContextResult | null {
  if (runtime === 'command') return null;
  // Partial test harnesses omit the store; production always wires it.
  if (!ctx.knowledge) return null;
  try {
    const confirmedDocs = ctx.knowledge.confirmed(workspace.id);
    const nonPlanDocs = confirmedDocs.filter((doc) => doc.kind !== 'plan');
    const baseSections =
      nonPlanDocs.length > 0
        ? buildKnowledgeSections(ctx.knowledge.root(workspace.id), nonPlanDocs)
        : [];
    const baseBlocks: SemanticContextBlock[] = baseSections.map((section) => ({
      source: section.source,
      kind: section.kind === 'requirements' ? 'requirements' : 'workspace',
      scope: section.scope,
      content: section.content,
      stability: 'dynamic',
      trust: 'workspace',
      priority: section.kind === 'requirements' ? 15 : 10,
    }));
    // Builtin loads CLAUDE.md / AGENTS.md directly via ProjectDocsContextSource.
    // For external runtimes (Codex / DeepSeek / Antigravity ACP) on repos that
    // skip WORKSPACE.md because they ship CLAUDE.md / AGENTS.md, emit a pointer
    // line (never the body) so runtimes that don't auto-load the file still find it.
    const hasWorkspaceOverviewDoc = confirmedDocs.some((doc) => doc.path === 'WORKSPACE.md');
    const repoPointer =
      runtime !== 'builtin' && !hasWorkspaceOverviewDoc
        ? buildRepoInstructionsPointerBlock(workspace.path)
        : null;
    const blocks = [...baseBlocks, ...(repoPointer ? [repoPointer] : [])];
    if (blocks.length === 0) return null;
    return { blocks, documents: nonPlanDocs.length + (repoPointer ? 1 : 0) };
  } catch (err) {
    // Injection is an optimisation: a broken knowledge store must never stop
    // the user's run. Surface it in the log and continue without the block.
    log.warn(`knowledge context failed for workspace ${workspace.id}: ${String(err)}`);
    return null;
  }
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

// ---- memory index & session-frozen L1 core profile ----

/** Base tool guidance when a workspace has no stored memory items yet. */
export const MEMORY_INDEX = MEMORY_TOOL_GUIDANCE;

export interface ResolvedMemoryContextBlock {
  block: SemanticContextBlock;
  itemIds: string[];
  truncated: boolean;
}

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

export function resolveMemoryIndexBlock(input: {
  memoryMode: string | null;
  purpose: string | null;
  policy: MemoryReadPolicy;
  store?: MemoryStore;
  sessionId?: string;
  agentId?: string | null;
  includePrivate?: boolean;
  now?: number;
}): ResolvedMemoryContextBlock | null {
  if (input.memoryMode !== 'normal') return null;
  if (input.purpose === 'task_config') return null;
  if (input.policy.scopes.length === 0) return null;

  let content = MEMORY_INDEX;
  let itemIds: string[] = [];
  let truncated = false;

  if (input.store) {
    if (input.sessionId) {
      const frozen = resolveSessionMemoryPrompt(input.store, input.sessionId, input.policy, {
        ...(input.now === undefined ? {} : { now: input.now }),
        ...(input.includePrivate === undefined ? {} : { includePrivate: input.includePrivate }),
        ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      });
      content = frozen.content;
      itemIds = frozen.itemIds;
      truncated = frozen.truncated;
    } else {
      const brief = buildMemoryBrief(input.store, input.policy, {
        ...(input.now === undefined ? {} : { now: input.now }),
        ...(input.includePrivate === undefined ? {} : { includePrivate: input.includePrivate }),
        ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      });
      if (brief) {
        content = `${brief.markdown}\n\n${MEMORY_INDEX}`;
        itemIds = brief.usedItemIds;
        truncated = brief.truncated;
      }
    }
  }

  return {
    block: {
      source: 'memory:index',
      kind: 'memory',
      scope: 'workspace',
      content,
      stability: 'stable',
      trust: 'workspace',
      priority: 8,
    },
    itemIds,
    truncated,
  };
}

export function buildMemoryIndexBlock(input: {
  memoryMode: string | null;
  purpose: string | null;
  policy: MemoryReadPolicy;
  store?: MemoryStore;
  sessionId?: string;
  agentId?: string | null;
  includePrivate?: boolean;
  now?: number;
}): SemanticContextBlock | null {
  return resolveMemoryIndexBlock(input)?.block ?? null;
}

export function collectResolvedMemoryBlock(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  options: { now?: number; agentId?: string | null } = {},
): ResolvedMemoryContextBlock | null {
  if (session.runtime === 'command') return null;
  if (!ctx.memory) return null;
  if (session.purpose === 'task_config') return null;
  if (session.memory_mode !== 'normal') return null;
  try {
    const policy = resolveMemoryReadPolicy(ctx, workspace);
    if (!policy) return null;
    return resolveMemoryIndexBlock({
      memoryMode: session.memory_mode,
      purpose: session.purpose,
      policy,
      store: ctx.memory,
      sessionId: session.id,
      ...(options.agentId === undefined ? {} : { agentId: options.agentId }),
      includePrivate: workspace.family === 'life',
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } catch (err) {
    // Injection is best-effort; a broken memory.db must not block the run.
    log.warn(`memory context failed for workspace ${workspace.id}: ${String(err)}`);
    return null;
  }
}

export function collectMemoryIndexBlock(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  options: { now?: number; agentId?: string | null } = {},
): SemanticContextBlock | null {
  return collectResolvedMemoryBlock(ctx, session, workspace, options)?.block ?? null;
}

export function collectSpaceCapabilityBlocks(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
): SemanticContextBlock[] {
  if (runtime === 'command') return [];
  if (session.purpose === 'peer') return [];
  if (!ctx.spaceCapabilities) return [];
  const templateKey = workspaceSpaceKey(workspace);
  return ctx.spaceCapabilities.collectContextBlocks({
    ctx,
    session,
    workspace,
    templateKey,
  });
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
    /** Owning Bot for Bot-perspective L1 memory prioritization; null for non-Bot. */
    agentId?: string | null;
    /** Normalized current time for deterministic profile rendering/tests. */
    now?: number;
  },
): SemanticContextBlock[] {
  const blocks: SemanticContextBlock[] = [];

  const knowledge = collectKnowledgeContextBlocks(ctx, input.session, input.workspace, 'builtin');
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
    ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
  });
  if (memory) blocks.push(memory);

  const overviewBlock = buildSessionOverviewGuidanceBlock(input.session);
  if (overviewBlock) blocks.push(overviewBlock);

  blocks.push(...collectSpaceCapabilityBlocks(ctx, input.session, input.workspace, 'builtin'));

  return blocks;
}

export function buildSessionOverviewGuidanceBlock(
  session: Pick<SessionRow, 'runtime' | 'purpose'>,
): SemanticContextBlock | null {
  if (session.runtime === 'command') return null;
  if (session.purpose === 'task_config' || session.purpose === 'peer' || session.purpose === 'cabinet') {
    return null;
  }
  return {
    source: 'session:overview',
    kind: 'environment',
    scope: 'session',
    content: SESSION_OVERVIEW_TOOL_GUIDANCE,
    stability: 'stable',
    trust: 'system',
    priority: 9,
  };
}
