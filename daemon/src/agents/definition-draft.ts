import fs from 'node:fs';
import type { AppContext } from '../app/context.js';
import { configuredDefaultModel } from '../llm/model-selection.js';
import {
  completeJson,
  completeText,
  LlmTaskError,
  type LlmTaskTarget,
} from '../llm/tasks.js';
import type { LlmRequest } from '../llm/types.js';

/** A draft that failed for a reason the route can map to an HTTP status. */
export class DefinitionDraftError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DefinitionDraftError';
  }
}

export interface DraftDefinitionInput {
  workspaceId: string;
  name: string;
  summary?: string;
  /** Include workspace name/ends/knowledge titles/top-level dirs in the prompt. */
  includeWorkspace?: boolean;
}

export interface DraftAgentInput {
  workspaceId: string;
  /** Free-form description of what the assistant should be/do. */
  idea: string;
  includeWorkspace?: boolean;
}

export interface DraftAgentResult {
  name: string;
  summary: string;
  instructions: string;
}

export interface DraftPanelInput {
  workspaceId: string;
  idea: string;
  /** Advisors to generate (default 3, clamped to 2..5). */
  count?: number;
  includeWorkspace?: boolean;
}

export interface DraftPanelResult {
  advisors: DraftAgentResult[];
}

/** Narrow slice of the provider we actually use, so tests can inject a fake. */
interface DraftModel {
  provider: { id: string; complete(req: LlmRequest): Promise<{ text: string }> };
  model: string;
}

export interface DraftDefinitionDeps {
  resolveModel?: (requested?: string) => Promise<DraftModel>;
}

const MAX_CONTEXT_CHARS = 2400;
const MAX_TOKENS = 700;
const MAX_NAME_CHARS = 40;
const MAX_SUMMARY_CHARS = 40;
/** Defensive caps on what we paste into a prompt; the UI caps much lower. */
const MAX_INPUT_NAME_CHARS = 200;
const MAX_INPUT_SUMMARY_CHARS = 400;
const MAX_INPUT_IDEA_CHARS = 4_000;

const DEFINITION_SYSTEM = [
  'You write the system prompt ("definition") for an AI assistant, from its name and one-line summary.',
  "Write in the same language as the user's name/summary (Chinese if those are Chinese).",
  'Describe the role, what to focus on, working style, and boundaries/what to avoid.',
  'Address the assistant as "you". Keep it practical: 120-250 Chinese characters or 80-160 English words.',
  'Output ONLY the definition body: no title, no markdown fences, no quotes, no preamble.',
].join(' ');

const DRAFT_SYSTEM = [
  'You design an AI assistant from a description of what the user wants it to do.',
  "Write in the same language as the user's description (Chinese if it is Chinese).",
  'Reply with ONE JSON object and nothing else:',
  '{"name": "...", "summary": "...", "instructions": "..."}',
  `- name: the assistant's name, at most ${MAX_NAME_CHARS} characters.`,
  `- summary: one line shown in a room roster, at most ${MAX_SUMMARY_CHARS} characters.`,
  '- instructions: the system prompt, second person ("you"/"你"), 120-250 Chinese characters or 80-160 English words, covering role, focus, style and boundaries.',
  'No markdown, no code fences, no commentary outside the JSON.',
].join(' ');

const PANEL_SYSTEM = [
  'You assemble a cabinet of AI advisors for one specific idea.',
  "Write in the same language as the user's idea (Chinese if it is Chinese).",
  'Design advisors that attack the idea from DISTINCT, non-overlapping angles.',
  'Always cover: user/product value, technical architecture/feasibility, and risk/opposition. Add domain-specific lenses when the idea calls for them.',
  'Reply with ONE JSON array and nothing else:',
  '[{"name": "...", "summary": "...", "instructions": "..."}]',
  `- name: advisor name grounded in this idea's domain, at most ${MAX_NAME_CHARS} characters.`,
  `- summary: one line shown in the meeting roster, at most ${MAX_SUMMARY_CHARS} characters.`,
  '- instructions: a complete system prompt in second person, 120-250 Chinese characters or 80-160 English words: role, focus, questions they must answer, output contract, and what they must not do.',
  'No two advisors may share the same lens. Do not write generic "you are an expert" filler.',
  'No markdown, no code fences, no commentary outside the JSON array.',
].join(' ');

/**
 * Generate an assistant's long-form definition in one tool-free completion.
 *
 * Deliberately not a builtin run: it needs no session, tools, or kernel. The
 * model is the builtin default (first configured provider/model); no provider
 * configured is a 409 the UI turns into "go configure one".
 */
export async function draftAgentDefinition(
  ctx: AppContext,
  input: DraftDefinitionInput,
  deps: DraftDefinitionDeps = {},
): Promise<{ instructions: string }> {
  const name = input.name.trim();
  if (!name) throw new DefinitionDraftError('name_required', 400, 'name is required');
  if (name.length > MAX_INPUT_NAME_CHARS) {
    throw new DefinitionDraftError('name_too_long', 400, 'name is too long');
  }
  const workspace = ctx.db.workspaces.getWorkspace(input.workspaceId);
  if (!workspace) {
    throw new DefinitionDraftError('workspace_not_found', 404, 'workspace not found');
  }

  const summary = input.summary?.trim();
  if (summary && summary.length > MAX_INPUT_SUMMARY_CHARS) {
    throw new DefinitionDraftError('summary_too_long', 400, 'summary is too long');
  }
  const context = input.includeWorkspace
    ? workspaceContext(ctx, workspace.path, workspace.name, workspace.id)
    : '';
  const user = [
    `名字：${name}`,
    summary ? `简介：${summary}` : null,
    context ? `\n工作区上下文（仅供参考，用来让定义更贴合这个空间）：\n${context}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  const instructions = await runDraftText(ctx, deps, DEFINITION_SYSTEM, user);
  return { instructions };
}

/**
 * Draft a whole assistant (name/summary/definition) from a free-form idea.
 * Returns the fields only — the client fills its form and the user reviews and
 * saves, so a bad generation never creates an agent by itself.
 */
export async function draftAgentFromIdea(
  ctx: AppContext,
  input: DraftAgentInput,
  deps: DraftDefinitionDeps = {},
): Promise<DraftAgentResult> {
  const idea = input.idea.trim();
  if (!idea) throw new DefinitionDraftError('idea_required', 400, 'idea is required');
  if (idea.length > MAX_INPUT_IDEA_CHARS) {
    throw new DefinitionDraftError('idea_too_long', 400, 'idea is too long');
  }
  const workspace = ctx.db.workspaces.getWorkspace(input.workspaceId);
  if (!workspace) {
    throw new DefinitionDraftError('workspace_not_found', 404, 'workspace not found');
  }

  const context = input.includeWorkspace
    ? workspaceContext(ctx, workspace.path, workspace.name, workspace.id)
    : '';
  const user = [
    `用户想要的助手：${idea}`,
    context ? `\n工作区上下文（仅供参考）：\n${context}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return runDraftJson(ctx, deps, {
    system: DRAFT_SYSTEM,
    user,
    root: 'object',
    parse: parseDraftObject,
  });
}

export async function draftPanelFromIdea(
  ctx: AppContext,
  input: DraftPanelInput,
  deps: DraftDefinitionDeps = {},
): Promise<DraftPanelResult> {
  const idea = input.idea.trim();
  if (!idea) throw new DefinitionDraftError('idea_required', 400, 'idea is required');
  if (idea.length > MAX_INPUT_IDEA_CHARS) {
    throw new DefinitionDraftError('idea_too_long', 400, 'idea is too long');
  }
  const workspace = ctx.db.workspaces.getWorkspace(input.workspaceId);
  if (!workspace) {
    throw new DefinitionDraftError('workspace_not_found', 404, 'workspace not found');
  }

  const count = Number.isInteger(input.count)
    ? Math.min(5, Math.max(2, input.count as number))
    : 3;
  const context = input.includeWorkspace
    ? workspaceContext(ctx, workspace.path, workspace.name, workspace.id)
    : '';
  const user = [
    `想法：${idea}`,
    `请生成 ${count} 位内阁成员。`,
    context ? `\n工作区上下文（仅供参考）：\n${context}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return runDraftJson(ctx, deps, {
    system: PANEL_SYSTEM,
    user,
    root: 'array',
    maxTokens: 1_800,
    timeoutMs: 45_000,
    parse: (value) => parsePanelArray(value, count),
  });
}

async function resolveOptionalOverride(
  ctx: AppContext,
  deps: DraftDefinitionDeps,
): Promise<LlmTaskTarget | undefined> {
  if (!deps.resolveModel) return undefined;
  try {
    const defaultModel = ctx.db?.misc
      ? (configuredDefaultModel((key) => ctx.db.misc.getSetting(key)) ?? undefined)
      : undefined;
    return await deps.resolveModel(defaultModel);
  } catch (err) {
    throw mapDraftError(err);
  }
}

async function runDraftText(
  ctx: AppContext,
  deps: DraftDefinitionDeps,
  system: string,
  user: string,
  options: { maxTokens?: number; timeoutMs?: number } = {},
): Promise<string> {
  const target = await resolveOptionalOverride(ctx, deps);
  try {
    return await completeText({
      ...(target ? { target } : {}),
      slot: 'default',
      getSetting: (key) => ctx.db?.misc?.getSetting(key) ?? null,
      system,
      user,
      maxTokens: options.maxTokens ?? MAX_TOKENS,
      temperature: 0.4,
      timeoutMs: options.timeoutMs ?? 25_000,
    });
  } catch (err) {
    throw mapDraftError(err);
  }
}

async function runDraftJson<T>(
  ctx: AppContext,
  deps: DraftDefinitionDeps,
  options: {
    system: string;
    user: string;
    root: 'object' | 'array';
    maxTokens?: number;
    timeoutMs?: number;
    parse: (value: unknown) => T | null;
  },
): Promise<T> {
  const target = await resolveOptionalOverride(ctx, deps);
  try {
    return await completeJson({
      ...(target ? { target } : {}),
      slot: 'default',
      getSetting: (key) => ctx.db?.misc?.getSetting(key) ?? null,
      system: options.system,
      user: options.user,
      root: options.root,
      maxTokens: options.maxTokens ?? MAX_TOKENS,
      temperature: 0.4,
      timeoutMs: options.timeoutMs ?? 25_000,
      parse: options.parse,
    });
  } catch (err) {
    throw mapDraftError(err);
  }
}

function mapDraftError(err: unknown): Error {
  if (err instanceof DefinitionDraftError) return err;
  if (err instanceof LlmTaskError) {
    switch (err.code) {
      case 'no_provider':
        return new DefinitionDraftError('no_provider', 409, err.message);
      case 'model_unavailable':
        return new DefinitionDraftError('model_unavailable', 409, err.message);
      case 'timeout':
        return new DefinitionDraftError('generation_timeout', 504, err.message);
      case 'cancelled':
        return new DefinitionDraftError('generation_cancelled', 499, err.message);
      case 'empty_response':
        return new DefinitionDraftError('empty_response', 502, err.message);
      case 'bad_json':
        return new DefinitionDraftError('bad_response', 502, err.message);
      case 'request_failed':
        return new DefinitionDraftError('generation_failed', 502, err.message);
    }
  }
  if (err instanceof Error && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (code === 'no_provider' || code === 'model_not_found' || code === 'no_api_key') {
      return new DefinitionDraftError(
        code === 'no_provider' ? 'no_provider' : 'model_unavailable',
        409,
        err.message,
      );
    }
  }
  return err instanceof Error ? err : new Error(String(err));
}

function parseDraftObject(parsed: unknown): DraftAgentResult {
  if (!isRecord(parsed)) {
    throw new DefinitionDraftError('bad_response', 502, 'the model did not return a usable JSON object');
  }
  const name = typeof parsed['name'] === 'string' ? parsed['name'].trim() : '';
  const summary = typeof parsed['summary'] === 'string' ? parsed['summary'].trim() : '';
  const instructions =
    typeof parsed['instructions'] === 'string' ? parsed['instructions'].trim() : '';
  if (!name || !instructions) {
    throw new DefinitionDraftError('bad_response', 502, 'the draft is missing a name or definition');
  }
  return {
    name: clamp(name, MAX_NAME_CHARS),
    summary: clamp(summary, MAX_SUMMARY_CHARS),
    instructions,
  };
}

function parsePanelArray(parsed: unknown, count: number): DraftPanelResult {
  if (!Array.isArray(parsed)) {
    throw new DefinitionDraftError('bad_response', 502, 'the model did not return a usable JSON array');
  }

  const advisors: DraftAgentResult[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    const summary = typeof item['summary'] === 'string' ? item['summary'].trim() : '';
    const instructions =
      typeof item['instructions'] === 'string' ? item['instructions'].trim() : '';
    if (!name || !instructions) continue;
    advisors.push({
      name: clamp(name, MAX_NAME_CHARS),
      summary: clamp(summary, MAX_SUMMARY_CHARS),
      instructions,
    });
    if (advisors.length >= count) break;
  }
  if (advisors.length === 0) {
    throw new DefinitionDraftError('bad_response', 502, 'the model returned no usable advisors');
  }
  return { advisors };
}

function clamp(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Structured workspace context only — names and one-line summaries, never file
 * contents. Bounded so a huge workspace cannot blow the prompt budget.
 */
function workspaceContext(
  ctx: AppContext,
  workspacePath: string,
  workspaceName: string,
  workspaceId: string,
): string {
  const lines = [`工作区：${workspaceName}`, `主目录：${workspacePath}`];

  const docs = ctx.knowledge.list(workspaceId, { verified: true }).slice(0, 12);
  if (docs.length > 0) {
    lines.push(`知识：${docs.map((doc) => doc.title).join('、')}`);
  }

  try {
    const dirs = fs
      .readdirSync(workspacePath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .slice(0, 20);
    if (dirs.length > 0) lines.push(`顶层目录：${dirs.join(', ')}`);
  } catch {
    // The workspace path may be gone; the rest of the context is still useful.
  }

  const text = lines.join('\n');
  return text.length > MAX_CONTEXT_CHARS ? `${text.slice(0, MAX_CONTEXT_CHARS)}…` : text;
}
