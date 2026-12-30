import fs from 'node:fs';
import path from 'node:path';

import type { AppContext } from '../../app/context.js';
import { collectSharedRunContextBlocks } from '../../context/semantic.js';
import { resolveMemoryOwnerAgentId } from '../../memory/types.js';
import type { SessionRow, WorkspaceRow } from '../../db/db.js';
import { log } from '../../platform/log.js';
import type { NormalizedEvent, PermissionStatus, QuestionDto } from '../../types/api.js';
import type { RuntimeDriver, RuntimeDriverRequest } from '../RuntimeDriver.js';
import { registerActiveRun, type ManagedRun } from '../active-runs.js';
import type { RunOutcome } from '../engine.js';
import type { TranscriptContentBlock } from '../../types/transcript.js';
import { DEFAULT_BUILTIN_CONFIG } from './config.js';
import { resolveContextBudget } from './budget.js';
import { summarizeCompaction } from './compact.js';
import { buildAnthropicBody } from '../../llm/anthropic.js';
import { buildOpenAIBody } from '../../llm/openai.js';
import { AgentKernel } from './kernel/agent.js';
import { configuredDefaultModel, resolveBuiltinModel } from './models.js';
import { createTokenCalibrator } from './tokens.js';
import {
  assembleAgentContext,
  builtinGlobalPromptSections,
  EnvironmentContextSource,
  ProjectDocsContextSource,
  RoomContextSource,
  SemanticContextSource,
} from './context/index.js';
import { SkillsCatalogContextSource } from './skills/catalog.js';
import { resolveReplyStyleInstruction } from '../../context/reply-style.js';
import { workspaceSpaceKey } from '../../spaces/identity.js';
import { isDaemonOwnedCwd, workspaceAllowedPabootRoots } from '../../workspaces/workspace-service.js';
import type { AgentContextProfile } from './runtime-context.js';
import { createTranscriptStore } from './transcript/store.js';
import {
  createAttachmentImageResolver,
  createToolFileImageResolver,
} from './transcript/render.js';
import { NativeToolProvider } from './tools/native.js';
import { createReadTool } from './tools/read.js';
import { ReadFilesTracker } from './tools/read-files.js';
import { createWriteTool } from './tools/write.js';
import { createEditTool } from './tools/edit.js';
import { createBashTool } from './tools/bash.js';
import { createGrepTool } from './tools/grep.js';
import { createGlobTool } from './tools/glob.js';
import { createTodoTool } from './tools/todo.js';
import {
  answerTimeoutMs,
  createAskUserQuestionTool,
  type QuestionExchange,
} from './tools/ask-user-question.js';
import { createWebFetchTool } from './tools/webfetch.js';
import { createWebSearchTool } from './tools/websearch.js';
import { resolveFetchBackend } from './web/fetch.js';
import { resolveSearchBackend } from './web/search.js';
import { createLoadSkillTool } from './skills/load-tool.js';
import { createSaveSkillTool } from './skills/save-tool.js';
import { SkillRegistry } from '../../skills/registry.js';
import { skillRootsFor } from '../../skills/roots.js';
import { createPermissionBroker } from './tools/permission-broker.js';
import { ToolExecutor } from './tools/executor.js';
import { ToolRegistry } from './tools/registry.js';
import type { ToolProvider } from './tools/types.js';
import { McpToolProvider } from './mcp/provider.js';
import type { AgentProfile, AgentRunContext, PathGrant, ResolvedPathPolicy, ToolDescriptor } from './types.js';
import type { AgentPromptPreset, PromptSectionSpec } from './prompt.js';
import { generateSessionTitle, titleFromPrompt } from '../../runs/session-title.js';
import { isBypassAllowed } from '../../permissions/security-profile.js';
import { hardDenyRoots } from './security/deny-roots.js';
import { extraSpaceDirs } from '../../spaces/bundled.js';
import { parseStructuredAnswers, readAnswerText } from '../../permissions/question-answers.js';
import { blocksAfterUntrustedInput } from '../../permissions/taint.js';
import {
  SPACE_ADMIN_SYSTEM_SECTION,
  SpaceAdminContextSource,
  SpaceAdminToolProvider,
} from './space-admin/index.js';

export function createBuiltinDriver(ctx: AppContext): RuntimeDriver {
  return {
    id: 'builtin',
    requiresDetection: true,
    start(req: RuntimeDriverRequest): ManagedRun<RunOutcome> {
      const controller = new AbortController();
      let cancelReason: string | undefined;
      const promise = runBuiltin(ctx, req, controller.signal, () => cancelReason);
      const active: ManagedRun<RunOutcome> = {
        id: req.runId,
        promise,
        cancel(reason?: string) {
          cancelReason = reason ?? 'cancelled';
          controller.abort(cancelReason);
        },
      };
      registerActiveRun(active);
      return active;
    },
  };
}

async function runBuiltin(
  ctx: AppContext,
  req: RuntimeDriverRequest,
  signal: AbortSignal,
  cancelReason: () => string | undefined,
): Promise<RunOutcome> {
  let executor: ToolExecutor | undefined;
  try {
    const session = ctx.db.sessions.getSession(req.sessionId);
    if (!session) throw new Error(`session not found: ${req.sessionId}`);
    const workspace = session.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
    if (!workspace) throw new Error('workspace not found for builtin session');

    const defaultModel = configuredDefaultModel((key) => ctx.db.misc.getSetting(key));
    const resolved = await resolveBuiltinModel(req.model, process.env, defaultModel);
    const builtinConfig = ctx.builtinConfig ?? DEFAULT_BUILTIN_CONFIG;
    const budget = resolveContextBudget(builtinConfig, resolved.snapshot.contextWindow);
    const ownKnowledgeRoot = ctx.knowledge ? ctx.knowledge.root(workspace.id) : null;
    const loadedSpaceDirs = (ctx.spaces?.list() ?? [])
      .map((def) => def.sourceDir)
      .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
    const denyRoots = [
      // Daemon internals and executable custom-space dirs (including resolved
      // symlink targets of loaded space definitions) are off-limits under every
      // profile. Memory goes through its MCP server; own knowledge root is
      // exempted below for local runs, while daemon-owned metadata files inside
      // it stay strictly denied.
      ...hardDenyRoots(ctx.config.dataDir, [...extraSpaceDirs(ctx.config.dataDir), ...loadedSpaceDirs]),
      ...(ownKnowledgeRoot
        ? [
            path.join(ownKnowledgeRoot, 'knowledge', '.meta.json'),
            path.join(ownKnowledgeRoot, '.paboot-space.json'),
          ]
        : []),
      // Peer runs must not read the daemon's own secrets even under `local`.
      ...(req.denyRoots ?? []),
    ];
    // The agent may follow a pointer into its own workspace data root
    // (`<dataDir>/workspaces/<id>`: WORKSPACE.md, conventions, knowledge).
    // Peer runs never receive this exemption; built-in/managed shared workspaces
    // are handled explicitly via `unrestrictedRoots` below.
    const allowRoots = !req.peerToolPolicy && ownKnowledgeRoot ? [ownKnowledgeRoot] : [];
    // Exempt daemon-owned roots from ancestor denies while keeping write grants
    // and deeper metadata denies enforced:
    // - Peer runs: only the shared built-in space / managed container root.
    // - Local runs: the workspace's own knowledge root so Builtin matches
    //   Claude / Codex in being able to write workspace knowledge docs.
    const unrestrictedRoots: string[] = [];
    if (req.peerToolPolicy) {
      if (workspace.builtin_key || workspace.is_managed_cwd === 1) {
        unrestrictedRoots.push(workspace.path);
      }
    } else if (ownKnowledgeRoot) {
      unrestrictedRoots.push(ownKnowledgeRoot);
    }
    const calibrator = createTokenCalibrator(resolved.modelId);
    const measure = calibrator.measure;
    const attachments = (req.attachmentIds ?? []).map((id) => {
      const row = ctx.attachments.get(id);
      if (!row) throw new Error(`attachment not found: ${id}`);
      if (row.sessionId && row.sessionId !== session.id) {
        throw new Error(`attachment belongs to another session: ${id}`);
      }
      return row;
    });
    if (attachments.length > 0 && !resolved.snapshot.supportsImages) {
      throw new Error(`model does not support image input: ${resolved.modelId}`);
    }

    const transcript = createTranscriptStore(ctx.db);
    // Keyed by agent so two agents in one session keep separate transcripts.
    // `builtin` is the fallback for callers that predate agents (command runs).
    const agentId = req.agentId ?? 'builtin';
    const thread = transcript.getOrCreateThread({ sessionId: session.id, agentId });
    const isFirstTurn = transcript.list(thread.id).length === 0;
    const userBlocks: TranscriptContentBlock[] = [];
    if (req.prompt) userBlocks.push({ type: 'text', text: req.prompt });
    for (const attachment of attachments) {
      userBlocks.push({
        type: 'image',
        attachmentId: attachment.id,
        mediaType: attachment.mediaType,
        bytes: attachment.bytes,
        width: attachment.width,
        height: attachment.height,
      });
      ctx.attachments.bind(attachment.id, {
        sessionId: session.id,
        workspaceId: workspace.id,
        runId: req.runId,
      });
    }
    transcript.append({
      threadId: thread.id,
      role: 'user',
      blocks: userBlocks,
      source: { kind: 'user' },
      runId: req.runId,
      step: 1,
    });

    const skills = new SkillRegistry(skillRoots(ctx, workspace), {
      maxFileBytes: builtinConfig.skills.maxFileBytes,
    });
    const skillsAvailable = skills.list();
    const profile: AgentProfile = {
      identity: { id: 'builtin', name: 'Builtin', role: 'assistant' },
      instructions: '',
      ...(req.agentSkills === undefined ? {} : { allowedSkills: req.agentSkills }),
      budgetDefaults: { maxSteps: budget.maxSteps, maxToolCalls: budget.maxToolCalls },
    };
    const preset: AgentPromptPreset = { id: 'builtin-default', version: 1 };
    const presets = new Map([[preset.id, preset]]);
    // The agent persona is stable per agent, so it lives in the cacheable
    // system channel rather than in the run's prelude.
    const agentRole: PromptSectionSpec | null = req.agentInstructions
      ? {
          id: 'agent.role',
          order: 100,
          stability: 'stable',
          trust: 'agent',
          template: `## 你的角色\n${req.agentInstructions}`,
        }
      : null;
    const isSpaceManager = req.agentSystemRole === 'space_manager' && !req.peerToolPolicy;
    const spaceAdminMode: 'full' | 'orchestrate_only' | 'read_only' =
      req.readOnly || req.permissionMode === 'readOnly'
        ? 'read_only'
        : (req.spaceAdminMode ?? 'full');
    const isAutoOrchestrateOnly = isSpaceManager && spaceAdminMode === 'orchestrate_only';
    const systemSections: PromptSectionSpec[] = [
      ...(isSpaceManager ? [SPACE_ADMIN_SYSTEM_SECTION] : []),
      ...(agentRole ? [agentRole] : []),
    ];
    // Stable semantic context (ends / knowledge / plan / memory index) is
    // collected by the shared layer, the same one external runtimes use, and
    // only projected onto builtin's runtime-context channel here. It stays
    // per-step (like the other builtin sources) so mid-run edits to knowledge,
    // memory policy or ends show up on the next model step.
    const memoryAgentId = req.agentId
      ? resolveMemoryOwnerAgentId(ctx.db.agents.getAgent(req.agentId))
      : null;
    const contextProfile: AgentContextProfile = {
      agentId,
      promptPreset: preset,
      ...(systemSections.length > 0 ? { systemSections } : {}),
      contextSources: [
        new EnvironmentContextSource(),
        ...(isSpaceManager ? [new SpaceAdminContextSource(ctx)] : []),
        ...(req.roomSystem?.trim() ? [new RoomContextSource(req.roomSystem)] : []),
        new SemanticContextSource((context) =>
          collectSharedRunContextBlocks(ctx, {
            session,
            workspace,
            planId: req.planId ?? session.plan_id ?? null,
            agentId: memoryAgentId,
            ...(context.now === undefined ? {} : { now: context.now }),
          }),
        ),
        new ProjectDocsContextSource({
          maxFileBytes: builtinConfig.projectDocs.maxFileBytes,
          maxTokens: budget.projectDocsTokens,
          measure,
        }),
        new SkillsCatalogContextSource(skills, {
          descriptionMaxChars: builtinConfig.skills.catalogDescriptionChars,
        }),
      ],
    };

    const allowedPabootRoots = req.peerToolPolicy
      ? undefined
      : (req.allowedPabootRoots ??
          workspaceAllowedPabootRoots({ workspace, knowledgeRoot: ownKnowledgeRoot }));
    const daemonOwnedCwd = req.daemonOwnedCwd === true || isDaemonOwnedCwd(ctx.config.dataDir, req.cwd);
    const agent = makeAgentContext({
      ctx,
      req,
      session,
      workspace,
      signal,
      budget,
      securityProfile: builtinConfig.securityProfile,
      allowBypass: isBypassAllowed(builtinConfig),
      denyRoots,
      allowRoots,
      unrestrictedRoots,
      allowedPabootRoots,
      daemonOwnedCwd,
      readRootsOnly: req.readRootsOnly === true,
      protectSensitiveFiles: req.protectSensitiveFiles === true,
    });
    const permissionBroker = createPermissionBroker({
      permissions: ctx.permissions,
      notifier: ctx.notifier,
      grants: ctx.db.sessions,
      allowedPabootRoots,
      ...(req.isUntrustedInput ? { isUntrustedInput: req.isUntrustedInput } : {}),
      ...(daemonOwnedCwd ? { daemonOwnedCwd: true } : {}),
    });
    agent.permissionBroker = permissionBroker;

    // Read-before-write survives resume: seed from the persisted transcript.
    const readFiles = ReadFilesTracker.fromTranscript(transcript.list(thread.id), session.cwd);
    const webSelection = resolveFetchBackend({
      settings: builtinConfig.web.fetch,
      provider: resolved.providerConfig,
    });
    const searchSelection = resolveSearchBackend({
      settings: builtinConfig.web.search,
      provider: resolved.providerConfig,
    });
    if (webSelection.fallbackFrom === 'provider') {
      // Widened reach behind the user's back is exactly the change that has to
      // stay traceable: the local backend can hit intranet and loopback.
      log.warn(
        `run ${req.runId}: WebFetch fell back to the local backend (no usable provider ` +
          'fetch API); it can reach intranet and loopback addresses',
      );
    }
    const pendingQuestions = new Map<string, QuestionDto[]>();
    const questionExchange: QuestionExchange = {
      create(questions) {
        const pending = ctx.permissions.create(req.runId, req.sessionId, 'UserInput', {
          kind: 'questions',
          questions,
          message: '需要你的回答',
        });
        pendingQuestions.set(pending.id, questions);
        pending.validateResponse = (response) => validateQuestionResponse(response, questions);
        return pending.id;
      },
      async wait(permissionId, questionSignal) {
        const decided = await waitForAnswer(
          ctx.permissions.wait(permissionId),
          questionSignal,
          () => ctx.permissions.decide(permissionId, 'deny', 'run cancelled'),
        );
        const questions = pendingQuestions.get(permissionId) ?? [];
        pendingQuestions.delete(permissionId);
        const allowed = decided.status === 'allowed';
        return {
          status:
            decided.status === 'timed_out'
              ? 'timed_out'
              : allowed
                ? 'allowed'
                : 'denied',
          answer: allowed ? formatQuestionAnswers(questions, decided.response) : null,
        };
      },
    };
    // A read-only member gets no write capability at all — not a tool that only
    // fails at call time (03-room §5.2). The built-in space manager is also a
    // pure coordinator/manager: it delegates coding & shell work to child
    // sessions via `space_create_session` rather than editing source files directly.
    const writeTools =
      agent.readOnly || isSpaceManager
        ? []
        : [
            createWriteTool({
              maxFileBytes: builtinConfig.tools.write.maxFileBytes,
              wasRead: (path) => readFiles.has(path),
              recordWrite: (path) => readFiles.add(path),
            }),
            createEditTool({
              maxFileBytes: builtinConfig.tools.edit.maxFileBytes,
              wasRead: (path) => readFiles.has(path),
              recordWrite: (path) => readFiles.add(path),
            }),
          ];
    const nativeTools = [
      createReadTool({
        maxFileBytes: builtinConfig.tools.read.maxFileBytes,
        defaultLimit: builtinConfig.tools.read.defaultLimit,
        maxLimit: builtinConfig.tools.read.maxLimit,
        maxLineChars: builtinConfig.tools.read.maxLineChars,
        maxOutputTokens: budget.maxResultTokens,
        supportsImages: resolved.snapshot.supportsImages,
        measure,
        recordRead: (path) => readFiles.add(path),
      }),
      ...(req.disableShell || isSpaceManager
        ? []
        : [
            createBashTool({
              defaultTimeoutMs: builtinConfig.tools.bash.defaultTimeoutMs,
              maxTimeoutMs: builtinConfig.tools.bash.maxTimeoutMs,
              maxOutputBytes: builtinConfig.tools.bash.maxOutputBytes,
              envAllow: builtinConfig.tools.bash.envAllow,
              ...(req.env ? { env: req.env } : {}),
              ...(ctx.spill ? { spill: ctx.spill } : {}),
              ...(agent.readOnly ? { readOnly: true } : {}),
            }),
          ]),
      ...writeTools,
      createGrepTool({
        maxResults: builtinConfig.tools.grep.maxResults,
        maxFileBytes: builtinConfig.tools.grep.maxFileBytes,
        maxLineChars: builtinConfig.tools.grep.maxLineChars,
      }),
      createGlobTool({ maxResults: builtinConfig.tools.glob.maxResults }),
      createTodoTool(),
      createLoadSkillTool(skills, {
        allowedSkills: profile.allowedSkills,
      }),
      // Skill installation is a paboot mutation, not a path-policy write: the
      // user scope lives under the daemon data dir. Hidden from read-only,
      // peer, and auto-woken orchestrate-only review runs.
      ...(agent.readOnly || req.peerToolPolicy || isAutoOrchestrateOnly
        ? []
        : [
            createSaveSkillTool({
              workspacePath: workspace.path,
              dataDir: ctx.config.dataDir,
              runtimeHomes: ctx.config.runtimeHomes,
              extraManagedRoots: ctx.spaces?.allSkillsDirs(),
              allowUserScope: builtinConfig.securityProfile === 'local',
            }),
          ]),
      // The answer wait is served by the same PermissionManager window as a tool
      // approval, so the tool's own limit sits above it (buffer included) and
      // the card never dies with `tool timed out` while the operator reads it.
      createAskUserQuestionTool(questionExchange, {
        timeoutMs: answerTimeoutMs(ctx.config.permissionTimeoutMs),
      }),
    ];
    // Register WebFetch when a backend is usable. An explicitly configured but
    // unusable backend is still registered so its call returns the reason
    // instead of the tool silently disappearing.
    if (
      builtinConfig.web.fetch.enabled &&
      (webSelection.backend !== null || builtinConfig.web.fetch.provider !== 'auto')
    ) {
      nativeTools.push(
        createWebFetchTool({
          selection: webSelection,
          provider: resolved.provider,
          model: resolved.model,
          maxInputTokens: budget.maxResultTokens,
          measure,
        }),
      );
    }
    // Search has no local fallback: without a usable provider API there is no
    // tool at all, rather than one that always fails.
    if (builtinConfig.web.search.enabled && searchSelection.backend !== null) {
      nativeTools.push(createWebSearchTool({ selection: searchSelection }));
    }
    const nativeProvider = new NativeToolProvider(nativeTools);
    const toolProviders: ToolProvider[] = [nativeProvider];
    if (isSpaceManager) {
      toolProviders.push(
        new SpaceAdminToolProvider(ctx, workspace.id, session.id, req.runId, {
          mode: spaceAdminMode,
          parentPermissionMode: req.permissionMode,
          delegationDepth: req.delegationDepth,
          delegationChainId: req.delegationChainId,
        }),
      );
    }
    // The daemon assembled this run's MCP servers (already filtered by
    // `perRunToolServers` for read-only / cabinet / peer runs). Under readOnly
    // or auto-woken `orchestrate_only` review turns, keep only read-safe
    // internal servers (`paboot_memory`, `paboot_plans`); mutations inside
    // `paboot_memory` are denied below so child output cannot mutate space state.
    const mcpServers = (req.toolServers ?? []).filter((spec) => {
      if ((req.readOnly || isAutoOrchestrateOnly) && spec.name !== 'paboot_memory' && spec.name !== 'paboot_plans') {
        return false;
      }
      if (spec.transport !== 'stdio') return true;
      if (!spec.name.startsWith('paboot_') || spec.command !== process.execPath) return true;
      const entry = spec.args[0];
      return typeof entry === 'string' && fs.existsSync(entry);
    });
    if (mcpServers.length > 0) {
      toolProviders.push(new McpToolProvider(mcpServers));
    }
    const toolsRegistry = new ToolRegistry(toolProviders);
    const toolDescriptors = await toolsRegistry.list({ agent, signal });
    const visibleTools = resolved.snapshot.supportsTools ? toolDescriptors : [];
    executor = new ToolExecutor({
      registry: toolsRegistry,
      boundaryPolicy: (toolName, toolInput) => {
        if (
          ctx.db.runs.isRunUntrusted(req.runId) &&
          blocksAfterUntrustedInput(toolName)
        ) {
          return 'deny';
        }
        if (
          isAutoOrchestrateOnly &&
          (toolName === 'mcp__paboot_memory__memory_save' ||
            toolName === 'mcp__paboot_memory__memory_forget' ||
            toolName === 'save_skill')
        ) {
          return 'deny';
        }
        return req.peerToolPolicy?.(toolName, toolInput);
      },
      maxResultTokens: budget.maxResultTokens,
      measure,
    });

    const imageResolver = resolved.snapshot.supportsImages
      ? createAttachmentImageResolver(ctx.attachments)
      : undefined;
    const toolImageResolver = resolved.snapshot.supportsImages
      ? createToolFileImageResolver({
          policy: agent.pathPolicy,
          cwd: agent.cwd,
          maxFileBytes: builtinConfig.tools.read.maxFileBytes,
        })
      : undefined;
    const startedAt = Date.now();
    let lastContextReport: string | null = null;
    // Resolved once per run: adding it to every model step's system prompt.
    const replyStyle = resolveReplyStyleInstruction((key) => ctx.db.misc.getSetting(key));
    const assembleContext = async (tools: readonly ToolDescriptor[]) => {
      const promptContext = {
        agent,
        profile,
        preset,
        session: {
          id: session.id,
          workspaceId: workspace.id,
          agentId,
          memoryMode: session.memory_mode,
          purpose: session.purpose,
          planId: req.planId ?? session.plan_id ?? null,
        },
        workspace: agent.workspace,
        model: resolved.snapshot,
        toolSet: tools,
        skillCatalog: skillsAvailable,
        stepFacts: {},
        signal,
      };
      const runtimeContextContext = {
        agent,
        profile,
        session: promptContext.session,
        model: resolved.snapshot,
        toolSet: tools,
        skillCatalog: skillsAvailable,
        signal,
        now: startedAt,
      };
      const assembled = await assembleAgentContext({
        profile: contextProfile,
        presets,
        globalSections: builtinGlobalPromptSections(replyStyle),
        promptContext,
        runtimeContextContext,
        systemTokenBudget: budget.systemPromptTokens,
        runtimeContextTokenBudget: budget.runtimeContextTokens,
        measure,
      });
      // Budget drops are otherwise invisible: a whole section can disappear
      // from the prompt with no trace anywhere. Report once per distinct set.
      const omitted = [
        ...assembled.system.omitted.map((item) => `system:${item.id}:${item.reason}`),
        ...assembled.runtimeContext.omitted.map((item) => `runtime:${item.source}:${item.reason}`),
      ];
      if (assembled.system.overBudget || assembled.runtimeContext.overBudget || omitted.length > 0) {
        const report = `${assembled.contextVersion}|${omitted.join(',')}`;
        if (report !== lastContextReport) {
          lastContextReport = report;
          log.warn(
            `builtin run ${req.runId} context trimmed: ` +
              `systemOverBudget=${assembled.system.overBudget} ` +
              `runtimeOverBudget=${assembled.runtimeContext.overBudget}` +
              (omitted.length > 0 ? ` omitted=[${omitted.join(', ')}]` : ''),
          );
        }
      }
      return assembled;
    };

    const rawEffort = req.modelParameters?.['reasoningEffort'];
    const reasoningEffort =
      rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' || rawEffort === 'xhigh'
        ? rawEffort
        : undefined;

    // [debug] wire the per-step snapshot; the recorder no-ops when idle
    const debugRecorder = ctx.debug;
    const kernel = new AgentKernel({
      provider: resolved.provider,
      model: resolved.model,
      modelSnapshot: resolved.snapshot,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      threadId: thread.id,
      transcript,
      toolDescriptors: visibleTools,
      toolExecutor: executor,
      assembleContext,
      tokenCalibrator: calibrator,
      compaction: {
        settings: builtinConfig.context.compaction,
        contextWindow: budget.contextWindowTokens,
        summarize: (plan, previous, signal) =>
          summarizeCompaction({
            transcript,
            threadId: thread.id,
            provider: resolved.provider,
            model: resolved.model,
            plan,
            previous,
            settings: builtinConfig.context.compaction,
            measure,
            signal,
          }),
      },
      ...(imageResolver ? { resolveImage: imageResolver } : {}),
      ...(toolImageResolver ? { resolveToolImage: toolImageResolver } : {}),
      ...(debugRecorder
        ? {
            debugStep: (record) =>
              debugRecorder.recordBuiltinStep({
                sessionId: session.id,
                workspaceId: workspace.id,
                runId: record.runId,
                step: record.step,
                provider: record.provider,
                model: record.model,
                request: record.request,
                assembly: record.context,
                estimatedTokens: record.estimatedTokens,
                // Only build the duplicate wire payload while capture is live.
                wireBody: debugRecorder.active
                  ? resolved.providerConfig.kind === 'anthropic'
                    ? buildAnthropicBody(record.request)
                    : buildOpenAIBody(record.request)
                  : undefined,
              }),
            debugStepResult: (result) =>
              debugRecorder.recordBuiltinStepResult({
                sessionId: session.id,
                workspaceId: workspace.id,
                ...result,
              }),
          }
        : {}),
    });
    // Upgrade the prompt-derived session title once, on the first turn. A title
    // the user (or a previous upgrade) already changed is never overwritten.
    // Title derivation always reads the raw user message: `req.prompt` may
    // carry injected per-turn context (recall / room timeline).
    const titlePrompt = req.rawPrompt ?? req.prompt;
    const defaultTitle = titlePrompt ? titleFromPrompt(titlePrompt) : null;
    const generateTitle =
      isFirstTurn &&
      !session.direct_agent_id &&
      defaultTitle !== null &&
      (session.title === null || session.title === defaultTitle);
    const titleTask = generateTitle
      ? generateSessionTitle({
          provider: resolved.provider,
          model: resolved.model,
          prompt: titlePrompt,
          signal,
        })
          .then((title) => {
            if (title !== null && title !== session.title) {
              ctx.db.sessions.setSessionTitle(session.id, title);
              ctx.sessionNotifier.publish(session.id, {
                type: 'session_updated',
                sessionId: session.id,
                title,
              });
            }
          })
          .catch((error) => {
            if (!signal.aborted) {
              log.warn(
                `run ${req.runId}: title generation failed: ` +
                  `${error instanceof Error ? error.message : String(error)}`,
              );
            }
          })
      : Promise.resolve();

    // Let the title request finish even when the run fails or is cancelled; the
    // task swallows its own errors and uses the run signal, so this is bounded.
    const result = await kernel.run(agent).finally(() => titleTask);
    if (result.status === 'succeeded') return { status: 'succeeded', exitCode: 0, error: null };
    if (result.status === 'cancelled') {
      return { status: 'cancelled', exitCode: null, error: cancelReason() ?? result.error ?? 'cancelled' };
    }
    return { status: 'failed', exitCode: null, error: result.error ?? 'builtin run failed' };
  } catch (error) {
    if (signal.aborted) {
      return { status: 'cancelled', exitCode: null, error: cancelReason() ?? 'cancelled' };
    }
    const message = error instanceof Error ? error.message : String(error);
    log.warn(`builtin run ${req.runId} failed: ${message}`);
    return { status: 'failed', exitCode: null, error: message };
  } finally {
    await executor?.close().catch(() => undefined);
  }
}

function makeAgentContext(input: {
  ctx: AppContext;
  req: RuntimeDriverRequest;
  session: SessionRow;
  workspace: WorkspaceRow;
  signal: AbortSignal;
  budget: { maxSteps: number | null; maxToolCalls: number | null };
  securityProfile: 'server-strict' | 'local';
  allowBypass: boolean;
  denyRoots: string[];
  allowRoots: string[];
  unrestrictedRoots: string[];
  allowedPabootRoots?: readonly string[];
  daemonOwnedCwd: boolean;
  readRootsOnly: boolean;
  protectSensitiveFiles: boolean;
}): AgentRunContext {
  const roots = unique([input.req.cwd, ...(input.req.extraDirs ?? [])]);
  const grants: PathGrant[] = roots.map((root) => ({
    root,
    capabilities: ['read', 'write', 'list'],
  }));
  const bypass =
    input.req.permissionMode === 'bypass' && input.allowBypass;
  const pathPolicy: ResolvedPathPolicy = bypass
    ? { mode: 'bypass', grants: [], denyRoots: [], allowRoots: [], unrestrictedRoots: [] }
    : {
        mode: input.securityProfile,
        readRootsOnly: input.readRootsOnly,
        protectSensitiveFiles: input.protectSensitiveFiles,
        grants,
        denyRoots: input.denyRoots,
        allowRoots: input.allowRoots,
        unrestrictedRoots: input.unrestrictedRoots,
      };
  return {
    runId: input.req.runId,
    sessionId: input.session.id,
    actor: { id: input.req.agentId ?? 'builtin', name: 'Builtin', role: 'assistant' },
    workspace: {
      id: input.workspace.id,
      name: input.workspace.name,
      family: input.workspace.family === 'life' ? 'life' : 'dev',
      root: input.workspace.path,
    },
    cwd: input.req.cwd,
    extraDirs: input.req.extraDirs ?? [],
    pathPolicy,
    permissionMode: input.req.permissionMode,
    ...(input.allowedPabootRoots ? { allowedPabootRoots: input.allowedPabootRoots } : {}),
    ...(input.req.isUntrustedInput ? { isUntrustedInput: input.req.isUntrustedInput } : {}),
    ...(input.daemonOwnedCwd ? { daemonOwnedCwd: true } : {}),
    readOnly: input.req.readOnly === true,
    signal: input.signal,
    budget: {
      maxSteps: input.budget.maxSteps,
      maxToolCalls: input.budget.maxToolCalls,
    },
    eventSink: {
      emit: (event) => input.req.onEvent(event as NormalizedEvent),
    },
    permissionBroker: {
      request: async () => ({ status: 'denied', reason: 'permission broker not configured' }),
    },
  };
}


function skillRoots(ctx: AppContext, workspace: WorkspaceRow) {
  const templateSkillsDir = ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace)) ?? null;
  return skillRootsFor({
    workspacePath: workspace.path,
    templateSkillsDir,
    dataDir: ctx.config.dataDir,
  });
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function validateQuestionResponse(
  response: unknown,
  questions: readonly QuestionDto[],
): string | null {
  if (readAnswerText(response)) return null;
  const answers = parseStructuredAnswers(response);
  if (!answers) return 'answers are required';
  for (const question of questions) {
    if (!question.id || !(answers[question.id]?.length)) return 'Please answer every question';
  }
  const known = new Set(questions.map((question) => question.id));
  for (const id of Object.keys(answers)) {
    if (!known.has(id)) return 'Unknown question';
  }
  return null;
}

function formatQuestionAnswers(
  questions: readonly QuestionDto[],
  response: unknown,
): string | null {
  const legacy = readAnswerText(response);
  if (legacy) return legacy;
  const answers = parseStructuredAnswers(response);
  if (!answers) return null;
  return questions
    .map((question) => `- ${question.question}：${(answers[question.id ?? ''] ?? []).join('、')}`)
    .join('\n');
}

/**
 * Wait for a pending permission while honoring run cancellation. On abort the
 * pending slot is denied so it never outlives the run.
 */
function waitForAnswer(
  pending: Promise<{ status: PermissionStatus; response?: unknown }>,
  signal: AbortSignal,
  onAbort: () => void,
): Promise<{ status: PermissionStatus; response?: unknown }> {
  if (signal.aborted) {
    onAbort();
    return Promise.resolve({ status: 'denied' });
  }
  return new Promise((resolve) => {
    const abort = (): void => {
      onAbort();
      resolve({ status: 'denied' });
    };
    signal.addEventListener('abort', abort, { once: true });
    pending.then((value) => {
      signal.removeEventListener('abort', abort);
      resolve(value);
    });
  });
}
