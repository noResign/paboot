import path from 'node:path';
import type { AppContext } from '../app/context.js';
import type { Agent } from '../agents/index.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import {
  MEMORY_CONTEXT_CLOSE,
  MEMORY_CONTEXT_OPEN,
  type ContextPrelude,
} from '../context/prelude.js';
import {
  resolveReplyStyleInstruction,
  RESPONSE_STYLE_CLOSE,
  RESPONSE_STYLE_OPEN,
} from '../context/reply-style.js';
import { buildSessionOverviewGuidanceBlock } from '../context/semantic.js';
import { ensureKnowledgeRoot } from '../knowledge/paths.js';
import { resolveLlmModel } from '../llm/model-selection.js';
import { captureRunMessages } from '../memory/ingest.js';
import { captureRunObservation } from '../memory/observe.js';
import { resolveRunMemoryScope } from '../memory/scope-resolver.js';
import { resolveMemoryOwnerAgentId } from '../memory/types.js';
import { log } from '../platform/log.js';
import { existingDirs, workspaceRoots } from '../workspaces/workspace-service.js';

/** Stable room context (roster + leader routing), already formatted by agents/. */
export function roomPrelude(text: string | undefined): ContextPrelude | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return {
    prefix: `${MEMORY_CONTEXT_OPEN}\n${trimmed}\n${MEMORY_CONTEXT_CLOSE}`,
    used: trimmed.length,
    overBudget: false,
    omitted: 0,
  };
}

/**
 * The agent's persona as a stable context block. It uses the same prelude
 * marker as memory/knowledge so capture strips it and prompt caching can reuse
 * the unchanged block on later turns.
 */
export function agentPrelude(
  agent: Agent | undefined,
  backend: string,
  readOnlyEnforced: boolean,
): ContextPrelude | null {
  const sections: string[] = [];
  const text = agent?.instructions.trim() ?? '';
  if (text) sections.push(`## 你的角色\n${text}`);
  // Weak backends get an instruction where they cannot get a guardrail; saying
  // it on a hard backend would be redundant with the missing tools.
  if (agent?.readOnly && !readOnlyEnforced) {
    sections.push(
      `## 只读模式\n你在会话 ${backend} 中只是只读成员：不要修改文件，也不要执行会改变系统状态的命令。`,
    );
  }
  if (sections.length === 0) return null;
  const body = sections.join('\n\n');
  return {
    prefix: `${MEMORY_CONTEXT_OPEN}\n${body}\n${MEMORY_CONTEXT_CLOSE}`,
    used: body.length,
    overBudget: false,
    omitted: 0,
  };
}

export function sessionOverviewPrelude(
  session: SessionRow,
  runtime: string,
): ContextPrelude | null {
  if (runtime === 'builtin' || runtime === 'command') return null;
  const block = buildSessionOverviewGuidanceBlock(session);
  if (!block) return null;
  return {
    prefix: `${MEMORY_CONTEXT_OPEN}\n${block.content}\n${MEMORY_CONTEXT_CLOSE}`,
    used: block.content.length,
    overBudget: false,
    omitted: 0,
  };
}

/**
 * Communication style for every runtime. It rides the same stable prelude as
 * knowledge/memory, so native-system-prompt runtimes get it in their system
 * prompt and prelude runtimes get it on the first message.
 */
export function replyStylePrelude(
  ctx: AppContext,
  runtime: string,
): ContextPrelude | null {
  // A command session's "prompt" is a shell command, not a conversation;
  // prepending prose would corrupt it.
  if (runtime === 'command') return null;
  const text = resolveReplyStyleInstruction((key) => ctx.db.misc.getSetting(key));
  if (!text) return null;
  return {
    prefix: `${RESPONSE_STYLE_OPEN}\n${text}\n${RESPONSE_STYLE_CLOSE}`,
    used: text.length,
    overBudget: false,
    omitted: 0,
  };
}

/**
 * Extra directories for one run: workspace roots plus the dev knowledge root.
 * The knowledge root behaves like any attached directory for runtimes with
 * add-dir support; DeepSeek reaches it through escalation approvals instead.
 */
export function extraDirsForRun(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  /** The directory this run actually starts in (an agent may work in a subdir). */
  runCwd: string,
  /** Directories the agent declared it may also touch (validated at write time). */
  agentExtraDirs: readonly string[] = [],
  /** A plan is bound/referenced, so the run must be able to Read its file. */
  includeKnowledgeRoot = false,
): string[] {
  const wanted = [...workspaceRoots(ctx.db, workspace), ...agentExtraDirs].filter(
    (root) => root !== runCwd,
  );
  if (workspace.family === 'dev' || includeKnowledgeRoot) {
    try {
      const knowledgeRoot = ensureKnowledgeRoot(ctx.knowledge.root(workspace.id));
      // Built-in spaces keep knowledge inside their fixed cwd, so it is already
      // one of the run roots and must not be passed again as an extra dir.
      if (path.resolve(knowledgeRoot) !== path.resolve(runCwd)) wanted.push(knowledgeRoot);
    } catch (err) {
      log.warn(`run ${session.id}: could not prepare knowledge root`, err);
    }
  }
  const extraDirs = existingDirs([...new Set(wanted)]);
  if (extraDirs.length < new Set(wanted).size) {
    const dropped = [...new Set(wanted)].filter((root) => !extraDirs.includes(root));
    log.warn(`run ${session.id}: ignoring missing extra dir(s): ${dropped.join(', ')}`);
  }
  return extraDirs;
}

/**
 * Copy the run's visible messages into L0 after the terminal state is durable.
 * The snapshot is taken synchronously (cheap) and the insert runs on the next
 * turn so capture failures cannot affect the run outcome.
 */
export function scheduleMemoryCapture(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runId: string,
): void {
  const memory = ctx.memory;
  if (!memory) return;
  const messages = ctx.db.messages.listMessages(session.id);
  setImmediate(() => {
    void (async () => {
      try {
        // Re-read policy at capture time: if the user turned memory off while the
        // run was finishing, the stale run-start snapshot must not win.
        const latestSession = ctx.db.sessions.getSession(session.id);
        const latestWorkspace = ctx.db.workspaces.getWorkspace(workspace.id);
        if (!latestSession || !latestWorkspace) return;
        const settings = ctx.db.workspaces.getMemorySettings(latestWorkspace.id);
        const scope = resolveRunMemoryScope(latestSession, latestWorkspace, runId, settings);
        if (!scope) return;

        // A peer run's tool events name files on the *other* machine. Text is
        // already skipped by `source='peer'`, but the mechanical observation would
        // still write those absolute paths into this machine's memory.
        const peerRun = ctx.db.runs.getRun(runId)?.trigger === 'peer';
        if (!peerRun) {
          const observed = captureRunObservation({
            store: memory,
            scope,
            sessionTitle: latestSession.title,
            messages,
            toolEvents: ctx.db.runs.listToolEvents(runId),
          });
          if (observed.episode) {
            log.info(
              `run ${runId}: episode ${observed.episode.id.slice(0, 8)}, ` +
                `${observed.episode.filesRead.length} read / ` +
                `${observed.episode.filesModified.length} modified file(s)`,
            );
          }
        }

        // Never pile up pending raw sources when no usable memory model is
        // configured or available — skip capture until extraction can actually run.
        const memoryModel = await resolveLlmModel({
          slot: 'memory',
          getSetting: (key) => ctx.db.misc.getSetting(key),
          envMemoryModel: ctx.config.memoryModel,
        });
        if (!memoryModel || !memoryModel.provider.available) return;

        // Attribute background extraction to a Bot only for 1:1 direct-bot sessions.
        // Group rooms distill into workspace-wide memory (`agentId = null`).
        const directAgent = latestSession.direct_agent_id
          ? ctx.db.agents.getAgent(latestSession.direct_agent_id)
          : undefined;
        const captureAgentId = resolveMemoryOwnerAgentId(directAgent);

        const captured = captureRunMessages({
          store: memory,
          session: latestSession,
          workspace: latestWorkspace,
          messages,
          runId,
          agentId: captureAgentId,
          settings,
        });
        if (captured > 0) {
          log.info(`run ${runId}: captured ${captured} memory source(s)`);
          ctx.memoryWorker?.kick();
        }
      } catch (err) {
        log.warn(`memory capture failed for run ${runId}`, err);
      }
    })();
  });
}
