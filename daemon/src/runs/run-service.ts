import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AppContext } from '../app/context.js';
import type { Agent, AgentThread } from '../agents/index.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { parseStoredModelParameters } from '../db/model-selection.js';
import type { NormalizedEvent, SseFrame } from '../types/api.js';
import type { ProductPermissionMode } from '../permissions/permission-mode.js';
import {
  resolveEffectivePermissionMode,
  stricterPermissionMode,
} from '../permissions/security-profile.js';
import type { RuntimeDriver } from '../runtimes/RuntimeDriver.js';
import { defaultCapabilities } from '../runtimes/types.js';
import type { RunOutcome } from '../runtimes/engine.js';
import { log } from '../platform/log.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import { cleanupNativeSessions } from './native-session-cleanup.js';
import {
  existingDirs,
  isDaemonOwnedCwd,
  workspaceAllowedPabootRoots,
  workspaceRoots,
} from '../workspaces/workspace-service.js';
import { ensureKnowledgeRoot } from '../knowledge/paths.js';
import {
  appendPrelude,
  mergePreludes,
  MEMORY_CONTEXT_CLOSE,
  MEMORY_CONTEXT_OPEN,
  type ContextPrelude,
} from '../context/prelude.js';
import { resolveReplyStyleInstruction } from '../context/reply-style.js';
import { perRunToolServers } from '../mcp/injection.js';
import { enabledUserToolServers } from '../mcp/user-servers.js';
import { sessionRunBrief } from '../db/dto.js';
import { configuredDefaultModel, configuredMemoryModel, resolveLlmModel } from '../llm/model-selection.js';
import { knowledgeContext } from './knowledge-context.js';
import { memoryContext } from './memory-context.js';
import { memoryRecall } from './memory-recall.js';
import { resolveMemoryOwnerAgentId } from '../memory/types.js';
import { planContext } from './plan-context.js';
import {
  clearSpaceCapabilityTracking,
  collectSpaceToolServers,
  recordSpaceCapabilityDelivered,
  shouldResendSpaceCapabilityOnResume,
  spaceCapabilityContext,
} from './space-context.js';
import {
  agentPrelude,
  extraDirsForRun,
  replyStylePrelude,
  roomPrelude,
  scheduleMemoryCapture,
  sessionOverviewPrelude,
} from './run-context.js';
import { generateSessionTitle, titleFromPrompt } from './session-title.js';
import { workspaceSpaceKey } from '../spaces/identity.js';
import { spaceRunEnv } from '../spaces/run-env.js';

export { extraDirsForRun } from './run-context.js';

/** Claude's resume failure when the conversation is gone from its own storage. */
const MISSING_NATIVE_SESSION_RE = /No conversation found with session ID/i;
const RESET_NATIVE_SESSION_MESSAGE = '会话记录已不存在，已重置；请重新发送';

/**
 * The transport side of a run. The chat route writes SSE frames; the scheduler
 * and the command runner pass a sink that drops frames (persistence and
 * notifier broadcast still happen inside `startSessionRun`, so replay works).
 */
export interface RunSink {
  /** When set, `startSessionRun` persists `session_id` + `room_seq` in one INSERT. */
  roomSessionId?: string;
  begin?(): void;
  frame(frame: SseFrame): void;
  end?(): void;
}

export interface StartSessionRunInput {
  session: SessionRow;
  workspace: WorkspaceRow;
  prompt: string;
  /** Pre-allocated run id (peer runs need it before the first frame). */
  runId?: string;
  driver: RuntimeDriver;
  permissionMode: ProductPermissionMode;
  /** Effective run ceiling; peer contracts may tighten the local agent. */
  readOnly?: boolean;
  /** Space-manager tool scope override for auto-woken review turns. */
  spaceAdminMode?: 'full' | 'orchestrate_only' | 'read_only';
  delegationDepth?: number;
  delegationChainId?: string;
  /** This run's prompt carries remote-peer text; latch the taint boundary. */
  untrustedInput?: boolean;
  /** Do not mount shell tools for this run. */
  disableShell?: boolean;
  /** Peer read boundary: reads may only target the run roots. */
  readRootsOnly?: boolean;
  /** Peer read boundary: hide common credential files. */
  protectSensitiveFiles?: boolean;
  /** Paths this run must never touch (peer runs: the daemon data dir). */
  denyRoots?: string[];
  /** Peer runs only: enforce access before the ordinary approval matrix. */
  peerToolPolicy?: (toolName: string, toolInput: unknown) => 'allow' | 'deny';
  model: string | null;
  /** Explicit request-level parameters; omitted = agent/session fallback. */
  modelParameters?: Record<string, string> | null;
  /** Image attachment ids admitted with this run. */
  attachmentIds?: string[];
  trigger: 'user' | 'scheduled' | 'run_now' | 'peer';
  /** Peer runs: which machine and which idempotency key owns this row. */
  peerId?: string | null;
  clientRunId?: string | null;
  /** Scheduled-task id (`runs.task_id`); unrelated to an agent task. */
  taskId?: string | null;
  /** The room turn this run answers, when it came from `POST /turns`. */
  turnId?: string | null;
  /** The `agent_tasks` row driving this run, when it came from a turn. */
  agentTaskId?: string | null;
  /** How the room task was triggered (`leader_default` | `mention` | `summon` | `panel`). */
  taskSource?: string | null;
  /** Plan referenced by this turn (overrides the session-bound plan). */
  planId?: string | null;
  /**
   * The caller already committed the user's message (the turn path does it
   * before any task starts). Writing it again would show the question once per
   * answering agent.
   */
  skipUserMessage?: boolean;
  /**
   * Prior room timeline for this agent, already formatted and bounded.
   *
   * Rebuilt per run, so it goes next to the user message rather than into the
   * (cacheable) system block. Absent for single-agent runs.
   */
  roomContext?: string;
  /**
   * Stable room description (roster, plus leader routing) for the system
   * block. Changes only when membership does, unlike `roomContext`.
   */
  roomSystem?: string;
  commandId?: string | null;
  sink: RunSink;
  /**
   * The agent answering this message plus its conversation handle.
   *
   * When present these override the session's runtime / cwd / native id: two
   * agents in one room each run in their own directory with their own provider
   * conversation. When absent the run behaves exactly as it did before agents
   * existed — the scheduler and the command runner still take that path.
   */
  agent?: Agent;
  thread?: AgentThread;
}

export interface RunHandle {
  runId: string;
  /** Resolves after the terminal status is persisted. */
  done: Promise<RunOutcome>;
}

/**
 * Start one run against an already-resolved session and workspace. Extracted
 * from the `/api/chat` handler so the scheduler and the command runner share
 * exactly the same persistence, notifier and terminal-frame rules.
 *
 * Callers own validation (session busy, workspace/cwd checks, runtime
 * detection) and session creation; this function owns everything after that.
 */
export function startSessionRun(ctx: AppContext, input: StartSessionRunInput): RunHandle {
  const { session, workspace, prompt, driver, model, modelParameters } = input;
  // Everything below reads the *effective* run identity rather than the session
  // row, so one session can host several agents without any further branching
  // here: runtime, cwd and the provider conversation all come from the agent's
  // thread when there is one.
  const thread = input.thread;
  const agent = input.agent;
  const runtime = thread?.backend ?? session.runtime;
  const runCwd = thread?.cwd ?? session.cwd;
  const resumeNativeSessionId = thread ? thread.nativeSessionId : session.native_session_id;
  // `session.model` and `session.model_parameters` belong to `session.runtime`
  // (the leader's backend chosen in the composer). A member running on a
  // different backend must never inherit them — otherwise e.g. an Antigravity
  // or Claude model id is handed to `builtin` and fails as unconfigured.
  const sameBackendAsSession = runtime === session.runtime;
  const effectiveModel =
    model ?? agent?.model ?? (sameBackendAsSession ? session.model : null) ?? null;
  // Request wins, then the agent's own selection, then the session default
  // (only when this run shares the session's backend). An explicit `null`
  // still means "no parameters" and stops fallback.
  const effectiveModelParameters =
    modelParameters !== undefined
      ? modelParameters
      : agent?.modelParameters ??
        (sameBackendAsSession ? parseStoredModelParameters(session.model_parameters) : null);
  // Single security boundary for every runtime and every entry point (chat,
  // scheduled runs, run-now). A stored `bypass` is honored only when the
  // daemon-wide policy allows it.
  const resolvedMode = resolveEffectivePermissionMode(
    input.permissionMode,
    ctx.builtinConfig,
  );
  // The agent's ceiling only ever tightens: an agent declared `readOnly` stays
  // `readOnly` in a `bypass` room, and a loose agent cannot loosen a `readOnly`
  // room either.
  //
  // Two kinds are exempt:
  //   - implicit agents are the stand-in for the pre-agent daemon, so they must
  //     not narrow anything;
  //   - peer agents approve on the other machine under their contract, so a
  //     local ceiling would describe a decision this daemon does not make.
  const ceilingApplies = agent !== undefined && !agent.isImplicit && agent.kind !== 'peer';
  const baseMode =
    agent && ceilingApplies
      ? stricterPermissionMode(resolvedMode, agent.permissionCeiling)
      : resolvedMode;
  const effectiveReadOnly = Boolean(input.readOnly || agent?.readOnly || baseMode === 'readOnly');
  const permissionMode: ProductPermissionMode = effectiveReadOnly ? 'readOnly' : baseMode;
  const runId = input.runId ?? randomUUID();
  // Read before this run is created: a session's first turn gets a generated
  // title, later turns leave whatever title it already has alone.
  const isFirstRun = ctx.db.runs.listRuns(session.id).length === 0;

  ctx.db.workspaces.touchWorkspace(workspace.id);
  if (!input.skipUserMessage) {
    ctx.db.messages.addMessage(
      session.id,
      'user',
      prompt,
      input.trigger === 'peer' ? { source: 'peer' } : undefined,
    );
  }
  // Bump recency when the run starts, not only when it ends: the session list
  // is ordered by last_active_at, so waiting for a long run to finish would
  // leave the session buried mid-list while it is clearly the active one.
  ctx.db.sessions.touchSession(session.id);
  ctx.db.misc.audit(
    input.trigger === 'user' ? 'chat' : input.trigger === 'peer' ? 'peer_run' : 'scheduled_run',
    JSON.stringify({
      sessionId: session.id,
      runtime,
      model: effectiveModel,
      modelParameters: effectiveModelParameters,
      trigger: input.trigger,
      taskId: input.taskId ?? null,
      permissionMode,
      ...(input.peerId ? { peerId: input.peerId, clientRunId: input.clientRunId ?? null } : {}),
    }),
  );
  ctx.db.runs.createRun({
    id: runId,
    sessionId: session.id,
    runtime,
    model: effectiveModel,
    modelParameters: effectiveModelParameters,
    prompt,
    attachmentIds: input.attachmentIds ?? [],
    status: 'running',
    commandId: input.commandId ?? null,
    taskId: input.taskId ?? null,
    trigger: input.trigger,
    permissionMode,
    agentId: agent?.id ?? null,
    threadId: thread?.id ?? null,
    turnId: input.turnId ?? null,
    peerId: input.peerId ?? null,
    clientRunId: input.clientRunId ?? null,
  });
  // Latch before the first tool call can happen: the boundary reads this flag
  // live, so it must be set before the driver starts.
  if (input.untrustedInput) ctx.db.runs.markRunUntrusted(runId);
  // Tell anyone watching this session (another device, another window) that
  // its transcript is about to grow. The run's own event stream stays the
  // source of truth; this is only the "something started" hint.
  const createdRun = ctx.db.runs.getRun(runId);
  if (createdRun) {
    const brief = sessionRunBrief(createdRun);
    ctx.sessionNotifier.publish(session.id, {
      type: 'run_started',
      sessionId: session.id,
      run: input.taskSource ? { ...brief, taskSource: input.taskSource } : brief,
    });
  }
  for (const id of input.attachmentIds ?? []) {
    ctx.attachments.bind(id, { runId });
  }
  if (isFirstRun) maybeGenerateTitle(ctx, session, prompt, runtime, input.trigger);

  // [debug] Live-only entry so `/debug` can show the run before its first
  // model step; it disappears from the page when the process ends or it ages out.
  ctx.debug?.startRun({
    runId,
    sessionId: session.id,
    workspaceId: workspace.id,
    runtime,
    model: effectiveModel,
  });

  const done = (async (): Promise<RunOutcome> => {
    let seq = 0;
    let assistantText = '';
    /** The committed message for this run's answer, when it produced text. */
    let messageId: number | null = null;
    // 运行期间会话可能被删（删会话 / 删工作区级联）。run 行一没，再写事件和消息就只是
    // 往不存在的东西上挂孤儿行，所以置位后 send 直接静默。
    let runDeleted = false;

    const roomSessionId = input.sink.roomSessionId;

    const send = (ev: NormalizedEvent): void => {
      if (runDeleted) return;
      // Thinking comes as thousands of tiny deltas per run (a long turn can
      // carry >100k of them). Clients only need the `thinking_start` marker to
      // show their indicator, so the content is neither persisted nor streamed.
      if (ev.type === 'thinking_delta') return;
      seq += 1;
      if (ev.type === 'text_delta') assistantText += ev.delta;
      const roomSeq = roomSessionId ? ctx.db.runs.allocateRoomSeq(roomSessionId) : undefined;
      try {
        ctx.db.runs.appendEvent(
          runId,
          seq,
          ev.type,
          ev,
          roomSessionId && roomSeq !== undefined ? { sessionId: roomSessionId, roomSeq } : undefined,
        );
      } catch (err) {
        log.warn('failed to persist event', err);
      }
      const frame: SseFrame =
        roomSeq !== undefined ? { runId, seq, roomSeq, event: ev } : { runId, seq, event: ev };
      try {
        input.sink.frame(frame);
      } catch (err) {
        log.warn('failed to write run frame', err);
      }
      // Single-run stream (`/api/runs/:id/stream`) resumes by per-run `seq`,
      // so omit `roomSeq` to keep live SSE `id:` consistent with replay frames.
      ctx.notifier.broadcast(runId, { runId, seq, event: ev });
    };

    input.sink.begin?.();
    send({
      type: 'status',
      label: 'starting',
      runtime,
      sessionId: session.id,
    });

    // Roots this session may touch without an ask: the workspace's primary dir
    // plus every dir granted to it. `--add-dir` covers the ones that aren't the
    // spawn cwd (an imported TUI session can have a subdir as its cwd, leaving
    // the primary to be granted explicitly). The engine also exports the same
    // set to the hook as its spawn-time allowlist.
    const extraDirs = extraDirsForRun(
      ctx,
      session,
      workspace,
      runCwd,
      agent?.extraDirs ?? [],
      Boolean(input.planId || session.plan_id),
    );

    // Knowledge goes to the runtime only: the user message and `runs.prompt`
    // stay raw so replay/capture see what the user actually typed.
    //   native system prompt → every run (Claude --append-system-prompt), so an
    //     edited doc takes effect next turn while an unchanged block keeps the
    //     cache warm;
    //   otherwise → first-message prelude only (K0 behavior), never on resume.
    const memoryAgentId = resolveMemoryOwnerAgentId(agent);
    const knowledge = knowledgeContext(ctx, session, workspace, runtime);
    const memory = memoryContext(ctx, session, workspace, runtime, memoryAgentId);
    const spaceCapabilityPrelude =
      input.trigger === 'peer' ? null : spaceCapabilityContext(ctx, session, workspace, runtime);
    // A session-bound plan is stable context; a turn-level reference is not
    // (the user may point at a different plan next message), so external
    // runtimes get it next to the user prompt. Builtin consumes the same id
    // through the shared semantic layer (`context/semantic.ts`).
    const turnPlanId = input.planId ?? null;
    const plan = turnPlanId ? null : planContext(ctx, session, workspace, runtime);
    const turnPlan =
      turnPlanId && runtime !== 'builtin' && runtime !== 'command'
        ? planContext(ctx, session, workspace, runtime, turnPlanId)
        : null;
    const recall = memoryRecall(ctx, session, workspace, prompt, runtime, memoryAgentId);
    // Only stable context goes into the (cacheable) system prompt. Per-turn
    // recall is appended to *this user message* instead: it changes every turn,
    // and putting it in the system block would invalidate the whole prefix.
    // The agent's own persona belongs with the other stable context: it is the
    // same every turn for this agent, so it stays cacheable. Builtin renders it
    // as a system section from `agentInstructions` instead — sending it twice
    // would put an unused copy in the debug systemContext.
    const memoryBlock = mergePreludes(
      knowledge,
      memory,
      sessionOverviewPrelude(session, runtime),
      plan,
      spaceCapabilityPrelude,
      runtime === 'builtin'
        ? null
        : agentPrelude(
            agent,
            runtime,
            runtime === 'codex' || agent?.kind === 'peer' || input.readOnly === true,
          ),
      roomPrelude(input.roomSystem),
    );
    // Keep response style outside `<paboot-memory-context>` and at the very end
    // of the stable block so external runtimes treat it as a top-priority output
    // rule rather than background memory.
    const replyStyleBlock = runtime === 'builtin' ? null : replyStylePrelude(ctx, runtime);
    const injected = appendPrelude(memoryBlock, replyStyleBlock);
    // The reply style makes `injected` non-null even with no other context, so
    // this capability probe now always runs; fall back to the defaults when a
    // runtime has no detection record instead of dereferencing `undefined`.
    const nativeSystemPrompt =
      injected !== null &&
      (ctx.registry.detection(runtime)?.capabilities ?? defaultCapabilities).nativeSystemPrompt === true;
    const isResume = resumeNativeSessionId !== null;
    const spaceMemberKey = thread?.id ?? agent?.id ?? runtime;
    const resendSpaceCapability = shouldResendSpaceCapabilityOnResume({
      sessionId: session.id,
      memberKey: spaceMemberKey,
      nativeSystemPrompt,
      isResume,
      prelude: spaceCapabilityPrelude,
    });
    // Per-turn context (room projection, updated space context on resume, memory
    // recall, referenced plan) rides the user message and is rebuilt for every
    // run — never the cacheable system block.
    const perTurn = [
      input.roomContext?.trim(),
      resendSpaceCapability ? spaceCapabilityPrelude?.prefix : undefined,
      recall?.prefix,
      turnPlan?.prefix,
    ].filter((part): part is string => typeof part === 'string' && part !== '');
    const promptWithContext =
      perTurn.length > 0 ? `${perTurn.join('\n\n')}\n\n${prompt}` : prompt;
    const usePrelude = injected !== null && !nativeSystemPrompt && !isResume;
    const promptSent = usePrelude && injected ? `${injected.prefix}\n\n${promptWithContext}` : promptWithContext;
    if (resendSpaceCapability && spaceCapabilityPrelude) {
      log.info(
        `run ${runId}: space capability context changed on resume, resending via perTurn (${spaceCapabilityPrelude.used} chars)`,
      );
    }
    if (knowledge) {
      const mode = nativeSystemPrompt
        ? 'system prompt'
        : usePrelude
          ? 'first-message prelude'
          : 'skipped (resume without native injection)';
      log.info(
        `run ${runId}: knowledge ${mode}, ${knowledge.documents} pointer(s), ` +
          `${knowledge.used} chars (index ${knowledge.indexVersion}` +
          `${knowledge.overBudget ? ', truncated' : ''})`,
      );
    }
    if (plan) {
      const mode = nativeSystemPrompt
        ? 'system prompt'
        : usePrelude
          ? 'first-message prelude'
          : 'skipped (resume without native injection)';
      log.info(`run ${runId}: plan ${mode}, ${plan.used} chars (${plan.planId})`);
    }
    if (turnPlan) {
      log.info(`run ${runId}: referenced plan on user message, ${turnPlan.used} chars`);
    }

    const sessionId = session.id;
    ctx.notifier.register(runId, send);
    const isPeerOrReadOnly = input.trigger === 'peer' || effectiveReadOnly;
    const toolServers = perRunToolServers(ctx, runId, runtime, session.id, {
      spaceServers: isPeerOrReadOnly ? [] : collectSpaceToolServers(ctx, { runId, runtime, sessionId, workspace }),
      userServers: isPeerOrReadOnly ? [] : enabledUserToolServers(ctx.db),
      purpose: session.purpose,
      planId: session.plan_id,
      readOnly: effectiveReadOnly,
    });

    // [debug] Capture what paboot is about to inject before the driver
    // starts, so a provider/spawn failure still leaves it in the debug view.
    const injectionMode =
      injected === null
        ? 'none'
        : nativeSystemPrompt
          ? 'native-system-prompt'
          : usePrelude
            ? 'first-message-prelude'
            : 'skipped-resume';
    ctx.debug?.recordRunInjection({
      sessionId: session.id,
      workspaceId: workspace.id,
      runId,
      runtime,
      sessionKind: session.kind,
      purpose: session.purpose,
      memoryMode: session.memory_mode,
      model: effectiveModel,
      modelParameters: effectiveModelParameters,
      permissionMode,
      extraDirs,
      toolServers,
      resumeNativeSession: resumeNativeSessionId !== null,
      knowledge: knowledge === null ? null : {
        prefix: knowledge.prefix,
        used: knowledge.used,
        overBudget: knowledge.overBudget,
        omitted: knowledge.omitted,
        documents: knowledge.documents,
        indexVersion: knowledge.indexVersion,
      },
      memory: memory === null ? null : {
        prefix: memory.prefix,
        used: memory.used,
        overBudget: memory.overBudget,
        omitted: memory.omitted,
        claims: memory.claims,
        truncated: memory.truncated,
        usedClaimIds: memory.usedClaimIds,
      },
      recall: recall === null ? null : {
        prefix: recall.prefix,
        used: recall.used,
        overBudget: recall.overBudget,
        omitted: recall.omitted,
        hits: recall.hits,
        cue: recall.cue,
        query: recall.query,
        terms: recall.terms,
        dropped: recall.dropped,
        droppedCount: recall.droppedCount,
      },
      merged: injected === null ? null : {
        prefix: injected.prefix,
        used: injected.used,
        overBudget: injected.overBudget,
        omitted: injected.omitted,
      },
      injectionMode,
      prompt,
      promptSent,
      systemContext: nativeSystemPrompt && injected ? injected.prefix : null,
    });

    const runEnv = input.trigger === 'peer' ? undefined : spaceRunEnv(ctx.spaces, workspaceSpaceKey(workspace));

    const images = (input.attachmentIds ?? []).flatMap((id) => {
      const row = ctx.attachments.get(id);
      return row
        ? [{ id: row.id, mediaType: row.mediaType, storagePath: row.storagePath }]
        : [];
    });

    const allowedPabootRoots =
      input.trigger === 'peer'
        ? undefined
        : workspaceAllowedPabootRoots({
            workspace,
            knowledgeRoot: ctx.knowledge ? ctx.knowledge.root(workspace.id) : null,
          });

    try {
      const active = driver.start({
        runId,
        sessionId,
        // The in-process runtime keys its transcripts by agent; other drivers
        // ignore this. Passing it here keeps `runtimes/` free of agent imports.
        readOnly: effectiveReadOnly,
        ...(allowedPabootRoots ? { allowedPabootRoots } : {}),
        ...(isDaemonOwnedCwd(ctx.config?.dataDir, runCwd) ? { daemonOwnedCwd: true } : {}),
        ...(agent
          ? {
              agentId: agent.id,
              ...(agent.skills ? { agentSkills: agent.skills } : {}),
              ...(agent.instructions.trim() ? { agentInstructions: agent.instructions.trim() } : {}),
              ...(agent.systemRole ? { agentSystemRole: agent.systemRole } : {}),
            }
          : {}),
        ...(input.spaceAdminMode ? { spaceAdminMode: input.spaceAdminMode } : {}),
        ...(input.delegationDepth !== undefined ? { delegationDepth: input.delegationDepth } : {}),
        ...(input.delegationChainId ? { delegationChainId: input.delegationChainId } : {}),
        prompt: promptSent,
        rawPrompt: prompt,
        cwd: runCwd,
        model: effectiveModel ?? undefined,
        modelParameters: effectiveModelParameters ?? undefined,
        permissionMode,
        isUntrustedInput: () => ctx.db.runs.isRunUntrusted(runId),
        ...(input.disableShell ? { disableShell: true } : {}),
        ...(input.readRootsOnly ? { readRootsOnly: true } : {}),
        ...(input.protectSensitiveFiles ? { protectSensitiveFiles: true } : {}),
        planId: input.planId ?? undefined,
        resumeNativeSessionId: resumeNativeSessionId ?? undefined,
        // The driver reports the native id once known: a host-picking runtime
        // names it up front, a self-allocating one (Codex) when the provider
        // reports it. With a thread it belongs to that thread alone — writing it
        // session-wide would hand one agent's conversation to its room-mates.
        onNativeSessionId: (nativeId) => {
          // Self-allocating runtimes (Codex, ACP) report the id only after the
          // run started. If the session was deleted in between, destroySession
          // could not see this id; hand it to the cleanup queue directly (it
          // waits for this cancelled run to exit) instead of persisting it.
          if (!ctx.db.sessions.getSession(sessionId)) {
            const exiting = getActiveRun(runId)?.promise;
            void cleanupNativeSessions(
              ctx,
              [{ runtime, nativeSessionId: nativeId, cwd: runCwd }],
              exiting ? [exiting] : [],
            );
            return;
          }
          if (thread) ctx.db.sessions.setAgentThreadNativeId(thread.id, nativeId);
          else ctx.db.sessions.setNativeSessionId(sessionId, nativeId);
        },
        extraDirs,
        denyRoots: input.denyRoots,
        peerToolPolicy: input.peerToolPolicy,
        attachmentIds: input.attachmentIds,
        images,
        env: runEnv,
        systemContext: nativeSystemPrompt && injected ? injected.prefix : undefined,
        ...(input.roomSystem?.trim() ? { roomSystem: input.roomSystem } : {}),
        toolServers,
        // The service owns the terminal frame: provider errors may arrive before
        // exit, while the run metadata is not ready yet.
        onEvent: (event) => send('terminal' in event && event.terminal ? { ...event, terminal: false } : event),
      });

      const outcome = await active.promise;
      // A resume can fail because the runtime no longer has that conversation
      // (deleted outside paboot, or a ghost id left by a run that never started).
      // Forget the id so the next message opens a fresh conversation instead of
      // failing against the same dead one forever.
      let finalOutcome = outcome;
      if (
        outcome.status === 'failed' &&
        resumeNativeSessionId &&
        MISSING_NATIVE_SESSION_RE.test(outcome.error ?? '') &&
        ctx.db.runs.getRun(runId)
      ) {
        if (thread) ctx.db.agents.clearAgentThreadNativeId(thread.id);
        else ctx.db.sessions.clearNativeSessionId(sessionId);
        clearSpaceCapabilityTracking(sessionId, spaceMemberKey);
        finalOutcome = { ...outcome, error: RESET_NATIVE_SESSION_MESSAGE };
        log.warn(
          `run ${runId}: native session ${resumeNativeSessionId} no longer exists; reset for the next run`,
        );
      }
      if (!ctx.db.runs.getRun(runId)) {
        // 会话/工作区在运行期间被删了：清掉从 cancel 到进程退出之间迟到写入的事件，
        // 并跳过收尾持久化（会话行都没了，写消息只会留下孤儿行）。
        runDeleted = true;
        clearSpaceCapabilityTracking(sessionId);
        ctx.db.sessions.deleteEventsForRun(runId);
      } else {
        if (
          !nativeSystemPrompt &&
          runtime !== 'builtin' &&
          runtime !== 'command' &&
          input.trigger !== 'peer' &&
          (finalOutcome.status === 'succeeded' || assistantText.trim().length > 0)
        ) {
          recordSpaceCapabilityDelivered(sessionId, spaceMemberKey, spaceCapabilityPrelude);
        }
        ctx.db.sessions.touchSession(sessionId);
        // Persist the assistant's aggregated visible text as a message so the
        // transcript is complete without replaying every event. Tool / thinking
        // detail stays in the events table.
        //
        // Attribution is written here, at the moment the text becomes final, so
        // two agents answering one turn can never swap answers: there is no
        // later "adopt the last unattributed row" step to race on.
        if (assistantText.trim()) {
          messageId = ctx.db.messages.addMessage(sessionId, 'assistant', assistantText.trim(), {
            agentId: agent?.id ?? null,
            turnId: input.turnId ?? null,
            taskId: input.agentTaskId ?? null,
            commit: input.agentTaskId !== undefined && input.agentTaskId !== null,
          });
        }
        // Memory capture is post-run and best-effort: the SSE stream and the
        // terminal frame must never wait for memory.db or an extraction call.
        scheduleMemoryCapture(ctx, session, workspace, runId);
      }
      ctx.db.runs.updateRun(runId, {
        status: finalOutcome.status,
        endedAt: Date.now(),
        exitCode: finalOutcome.exitCode,
        error: finalOutcome.error,
      });
      // [debug] mark the live run finished; retention/pruning is in-memory only
      ctx.debug?.finishRun(runId, {
        status: runDeleted ? 'deleted' : finalOutcome.status,
        error: finalOutcome.error,
      });
      publishRunFinished(ctx, sessionId, runId);
      if (finalOutcome.error && finalOutcome.status === 'failed') {
        send({ type: 'error', code: 'run_failed', message: finalOutcome.error, terminal: true });
      }
      send({ type: 'status', label: finalOutcome.status, terminal: true });
      return {
        ...finalOutcome,
        messageId,
        ...(assistantText.trim() ? { replyText: assistantText.trim() } : {}),
      };
    } catch (err) {
      log.error('run failed unexpectedly', err);
      const message = err instanceof Error ? err.message : String(err);
      ctx.db.runs.updateRun(runId, { status: 'failed', endedAt: Date.now(), error: message });
      // [debug]
      ctx.debug?.finishRun(runId, { status: 'failed', error: message });
      publishRunFinished(ctx, sessionId, runId);
      send({ type: 'error', code: 'run_error', message, terminal: true });
      return { status: 'failed', exitCode: null, error: message };
    } finally {
      ctx.notifier.unregister(runId);
      ctx.permissions.clearRun(runId);
      input.sink.end?.();
    }
  })();

  return { runId, done };
}

/**
 * Sessions whose first turn is already asking for a title. One room turn can
 * start several agents at once; only the first one should spend the call.
 */
const titleGenerations = new Set<string>();

/**
 * Upgrade the prompt-derived title on a session's first turn.
 *
 * builtin generates its own title from the model driving the run; every other
 * runtime (Claude / Codex / DeepSeek) has no daemon-side provider for that
 * conversation, so the call goes through the same background model memory
 * extraction uses. No configured background model means the default title
 * stays, exactly like memory's record-only mode.
 *
 * Only the first run of a `chat` session triggered by a user message qualifies,
 * and only while the title is still the prompt-derived default — a rename by the
 * user (or a previous upgrade) is never overwritten.
 */
function maybeGenerateTitle(
  ctx: AppContext,
  session: SessionRow,
  prompt: string,
  runtime: string,
  trigger: StartSessionRunInput['trigger'],
): void {
  if (runtime === 'builtin' || session.kind !== 'chat' || trigger !== 'user' || session.direct_agent_id) return;
  const defaultTitle = titleFromPrompt(prompt);
  if (defaultTitle === null) return;
  if (session.title !== null && session.title !== defaultTitle) return;
  if (titleGenerations.has(session.id)) return;
  titleGenerations.add(session.id);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  timer.unref?.();
  void (async () => {
    try {
      const getSetting = (key: string): string | null => ctx.db.misc.getSetting(key);
      const preferred =
        configuredDefaultModel(getSetting) ??
        configuredMemoryModel(getSetting, ctx.config.memoryModel);
      if (!preferred) return;
      const selection = await resolveLlmModel({ modelId: preferred });
      if (!selection || !selection.provider.available) return;
      const title = await generateSessionTitle({
        provider: selection.provider,
        model: selection.model,
        prompt,
        signal: controller.signal,
      });
      if (title === null) return;
      const latest = ctx.db.sessions.getSession(session.id);
      if (!latest) return;
      // Lost the race to a rename or another agent's title.
      if (latest.title !== null && latest.title !== defaultTitle) return;
      if (latest.title === title) return;
      ctx.db.sessions.setSessionTitle(session.id, title);
      ctx.sessionNotifier.publish(session.id, {
        type: 'session_updated',
        sessionId: session.id,
        title,
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        log.warn(
          `session ${session.id}: title generation failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      clearTimeout(timer);
      titleGenerations.delete(session.id);
    }
  })();
}

/** Publish the terminal hint once the run row carries its final status. */
function publishRunFinished(ctx: AppContext, sessionId: string, runId: string): void {
  const row = ctx.db.runs.getRun(runId);
  if (!row) return;
  ctx.sessionNotifier.publish(sessionId, {
    type: 'run_finished',
    sessionId,
    run: sessionRunBrief(row),
  });
}
