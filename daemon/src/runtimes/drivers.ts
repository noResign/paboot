import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { AppContext } from '../app/context.js';
import { toClaudePermissionMode } from '../permissions/permission-mode.js';
import { startRun } from './engine.js';
import { createBuiltinDriver } from './builtin/driver.js';
import { startCodexRun } from './codex/session.js';
import { ANTIGRAVITY_BIN } from './antigravity/detect.js';
import { initializeAntigravityAcp, spawnAntigravityAcp } from './antigravity/rpc.js';
import { startAntigravityRun } from './antigravity/session.js';
import { DEEPSEEK_BIN } from './deepseek/detect.js';
import { initializeDeepSeekAcp, spawnDeepSeekAcp } from './deepseek/rpc.js';
import { startDeepSeekRun } from './deepseek/session.js';
import { deleteAcpSession } from './acp-session-delete.js';
import { deleteClaudeSession } from './claude/sessions.js';
import { deleteCodexThread } from './codex/thread-delete.js';
import { createCommandDriver } from './command.js';
import { codexToolServerArgs } from '../mcp/injection.js';
import { claudePermissionHookMatcher } from '../permissions/hook-matcher.js';
import { defaultCapabilities, type RuntimeAdapter, type RuntimeCapabilities } from './types.js';
import type { Registry } from './registry.js';
import type { RuntimeDriver, RuntimeDriverRequest } from './RuntimeDriver.js';

/**
 * Execution drivers keyed by runtime id. argv-driven runtimes (Claude) reuse the
 * generic `engine.startRun`; each RPC-driven runtime (Codex, DeepSeek Harness)
 * supplies its own. This is the single wiring point — adding a runtime means
 * registering a driver here, not editing the chat route.
 */
export function registerRuntimeDrivers(registry: Registry, ctx: AppContext): void {
  const capabilities = (id: string): RuntimeCapabilities =>
    registry.detection(id)?.capabilities ?? defaultCapabilities;

  for (const adapter of registry.adapters()) {
    registry.registerDriver(createArgvDriver(adapter, { ctx, capabilities }));
  }
  registry.registerDriver(createBuiltinDriver(ctx));
  registry.registerDriver(createCodexDriver(ctx));
  registry.registerDriver(createDeepSeekDriver(ctx));
  registry.registerDriver(createAntigravityDriver(ctx));
  registry.registerDriver(createCommandDriver({ idleTimeoutMs: ctx.config.runIdleTimeoutMs }));
}

interface ArgvDriverDeps {
  ctx: AppContext;
  capabilities(id: string): RuntimeCapabilities;
}

/** argv runtime: build the `startRun` request the generic engine expects. */
function createArgvDriver(adapter: RuntimeAdapter, deps: ArgvDriverDeps): RuntimeDriver {
  const { config, hookPath } = deps.ctx;
  const daemonHost = ['0.0.0.0', '::'].includes(config.host) ? '127.0.0.1' : config.host;
  const daemonUrl = `${config.tls ? 'https' : 'http'}://${daemonHost}:${config.port}`;
  // Claude Code is the only argv runtime; its transcripts live under its config
  // dir and are keyed by the session id paboot generated.
  const deleteNativeSession: RuntimeDriver['deleteNativeSession'] =
    adapter.id === 'claude'
      ? (ref) => deleteClaudeSession(config.runtimeHomes.claude, ref.nativeSessionId)
      : undefined;
  return {
    id: adapter.id,
    ...(deleteNativeSession ? { deleteNativeSession } : {}),
    start(req) {
      const capabilities = deps.capabilities(adapter.id);
      // Host-picking runtimes (Claude `--session-id`) name the session up front
      // so it can be resumed later. The id is NOT persisted here: only the CLI's
      // init event proves the conversation exists (see `engine.ts`), otherwise a
      // run that fails to start leaves a ghost id behind.
      const newSessionId =
        !req.resumeNativeSessionId && capabilities.sessionId ? randomUUID() : undefined;

      const tainted = req.isUntrustedInput?.() === true;
      const includeReads = (req.denyRoots?.length ?? 0) > 0;
      const claudeMode = tainted ? 'default' : toClaudePermissionMode(req.permissionMode);

      return startRun({
        id: req.runId,
        adapter,
        prompt: req.prompt,
        cwd: req.cwd,
        model: req.model,
        modelParameters: req.modelParameters,
        resumeSessionId: req.resumeNativeSessionId,
        newSessionId,
        permissionMode: claudeMode,
        capabilities,
        env: req.env ?? process.env,
        extraDirs: req.extraDirs,
        systemContext: req.systemContext,
        dataDir: deps.ctx.config.dataDir,
        images: req.images,
        onNativeSessionId: req.onNativeSessionId,
        toolServers: req.toolServers ?? [],
        permissionHook:
          !tainted && req.permissionMode === 'bypass'
            ? undefined
            : {
                hookPath,
                daemonUrl,
                // The hook runs inside the agent process; give it the read-only
                // agent token, never the operator token.
                token: config.agentToken,
                timeoutMs: config.permissionTimeoutMs,
                matcher: claudePermissionHookMatcher(
                  req.permissionMode === 'readOnly' ? 'readOnly' : 'auto',
                  { includeReads, untrusted: tainted },
                ),
                allowWeb: !tainted && !includeReads,
                allowMemory: !tainted,
              },
        idleTimeoutMs: config.runIdleTimeoutMs,
        onEvent: req.onEvent,
      });
    },
  };
}

/** RPC runtime: Codex drives `codex app-server` and reports its own thread id. */
function createCodexDriver(ctx: AppContext): RuntimeDriver {
  return {
    id: 'codex',
    deleteNativeSession: (ref) =>
      deleteCodexThread({ threadId: ref.nativeSessionId, cwd: existingCwd(ref.cwd), env: process.env }),
    start(req) {
      return startCodexRun({
        id: req.runId,
        sessionId: req.sessionId,
        prompt: req.prompt,
        cwd: req.cwd,
        model: req.model,
        modelParameters: req.modelParameters,
        resumeThreadId: req.resumeNativeSessionId,
        extraDirs: req.extraDirs,
        systemContext: req.systemContext,
        images: req.images,
        onNativeSessionId: req.onNativeSessionId,
        permissionMode: req.permissionMode,
        readOnly: req.readOnly,
        isUntrustedInput: req.isUntrustedInput,
        allowedPabootRoots: req.allowedPabootRoots,
        daemonOwnedCwd: req.daemonOwnedCwd,
        env: req.env ?? process.env,
        extraArgs: codexToolServerArgs(req.toolServers ?? []),
        idleTimeoutMs: ctx.config.runIdleTimeoutMs,
        deps: { permissions: ctx.permissions, notifier: ctx.notifier, db: ctx.db.sessions },
        onEvent: req.onEvent,
      });
    },
  };
}

/** RPC runtime: DeepSeek Harness drives `dsh acp` and allocates its own session id. */
function createDeepSeekDriver(ctx: AppContext): RuntimeDriver {
  return {
    id: 'deepseek',
    deleteNativeSession: (ref) =>
      deleteAcpSession({
        sessionId: ref.nativeSessionId,
        spawn: () =>
          spawnDeepSeekAcp({ bin: DEEPSEEK_BIN, cwd: existingCwd(ref.cwd) ?? os.homedir(), env: process.env }),
        initialize: initializeDeepSeekAcp,
      }),
    start(req) {
      return startDeepSeekRun({
        id: req.runId,
        sessionId: req.sessionId,
        prompt: req.prompt,
        cwd: req.cwd,
        model: req.model,
        modelParameters: req.modelParameters,
        resumeSessionId: req.resumeNativeSessionId,
        images: req.images,
        onNativeSessionId: req.onNativeSessionId,
        permissionMode: req.permissionMode,
        readOnly: req.readOnly,
        isUntrustedInput: req.isUntrustedInput,
        allowedPabootRoots: req.allowedPabootRoots,
        daemonOwnedCwd: req.daemonOwnedCwd,
        env: req.env ?? process.env,
        bin: DEEPSEEK_BIN,
        toolServers: req.toolServers ?? [],
        idleTimeoutMs: ctx.config.runIdleTimeoutMs,
        deps: { permissions: ctx.permissions, notifier: ctx.notifier, db: ctx.db.sessions },
        onEvent: req.onEvent,
      });
    },
  };
}

/** RPC runtime: Antigravity drives `agy acp` (ACP v1) and allocates its own session id. */
function createAntigravityDriver(ctx: AppContext): RuntimeDriver {
  return {
    id: 'antigravity',
    deleteNativeSession: (ref) =>
      deleteAcpSession({
        sessionId: ref.nativeSessionId,
        spawn: () =>
          spawnAntigravityAcp({ bin: ANTIGRAVITY_BIN, cwd: existingCwd(ref.cwd) ?? os.homedir(), env: process.env }),
        initialize: initializeAntigravityAcp,
      }),
    start(req) {
      return startAntigravityRun({
        id: req.runId,
        sessionId: req.sessionId,
        prompt: req.prompt,
        cwd: req.cwd,
        model: req.model,
        modelParameters: req.modelParameters,
        resumeSessionId: req.resumeNativeSessionId,
        images: req.images,
        onNativeSessionId: req.onNativeSessionId,
        permissionMode: req.permissionMode,
        readOnly: req.readOnly,
        isUntrustedInput: req.isUntrustedInput,
        allowedPabootRoots: req.allowedPabootRoots,
        daemonOwnedCwd: req.daemonOwnedCwd,
        env: req.env ?? process.env,
        bin: ANTIGRAVITY_BIN,
        toolServers: req.toolServers ?? [],
        idleTimeoutMs: ctx.config.runIdleTimeoutMs,
        deps: { permissions: ctx.permissions, notifier: ctx.notifier, db: ctx.db.sessions },
        onEvent: req.onEvent,
      });
    },
  };
}

/**
 * A deleted session's cwd may itself be gone (workspace removed). Spawning a
 * runtime there would fail with ENOENT, so fall back to the caller's default
 * (ACP: the home dir). Known limit: an agent that partitions its session store
 * by cwd may then not find the session, and the delete becomes a no-op.
 */
function existingCwd(cwd: string): string | undefined {
  try {
    return fs.statSync(cwd).isDirectory() ? cwd : undefined;
  } catch {
    return undefined;
  }
}
