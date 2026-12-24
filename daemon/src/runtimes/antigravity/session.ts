import fs from 'node:fs/promises';
import { registerActiveRun } from '../active-runs.js';
import { evaluateToolPermission } from '../../permissions/evaluator.js';
import { log } from '../../platform/log.js';
import type { ProductPermissionMode } from '../../permissions/permission-mode.js';
import type { PermissionManager } from '../../permissions/permissions.js';
import type { RunNotifier } from '../../runs/run-notifier.js';
import type { NormalizedEvent } from '../../types/api.js';
import type { RuntimeImageInput, ToolServerSpec } from '../types.js';
import { hasToolInput } from '../acp-tool-name.js';
import { asRecord, createAntigravityStreamMapper, mapToolName, readString } from './map.js';
import { resolveAcpModelConfig } from './models.js';
import { initializeAntigravityAcp, spawnAntigravityAcp } from './rpc.js';
import type { StdioRpcConnection } from '../stdio-rpc.js';

/**
 * One Antigravity run: spawn `agy acp`, create or resume/load one ACP session,
 * submit one prompt, translate `session/update` notifications, handle
 * `session/request_permission` via PermissionManager, and settle when the
 * prompt completes.
 */

export interface AntigravityRunOutcome {
  status: 'succeeded' | 'failed' | 'cancelled';
  exitCode: number | null;
  error: string | null;
}

export interface AntigravityRunDeps {
  permissions: PermissionManager;
  notifier: Pick<RunNotifier, 'emit'>;
  db: { hasPermissionGrant(sessionId: string, toolName: string): boolean };
}

export interface AntigravityRunRequest {
  id: string;
  sessionId: string;
  prompt: string;
  cwd: string;
  model?: string;
  modelParameters?: Record<string, string>;
  /** Antigravity ACP session id to resume; omit to create a fresh session. */
  resumeSessionId?: string;
  /** Called with the server-assigned ACP session id so it can be persisted. */
  onNativeSessionId?: (sessionId: string) => void;
  permissionMode: ProductPermissionMode;
  /** Read-only ceiling for room/cabinet agents; disables mutating memory tools. */
  readOnly?: boolean;
  /** Live peer-content taint latch for this run. */
  isUntrustedInput?: () => boolean;
  /** Workspace-scoped `.paboot` roots permitted in local `auto` Bash commands. */
  allowedPabootRoots?: readonly string[];
  /** The run's cwd is inside the daemon data dir; Bash `..` requires approval. */
  daemonOwnedCwd?: boolean;
  env?: NodeJS.ProcessEnv;
  /** `agy` executable (defaults to the caller's resolved bin). */
  bin: string;
  /** MCP servers to expose to Antigravity. */
  toolServers?: ToolServerSpec[];
  /** Image attachments for the initial user turn. */
  images?: RuntimeImageInput[];
  /** Idle watchdog: cancel the run after this many ms with no events (0 = off). */
  idleTimeoutMs?: number;
  deps: AntigravityRunDeps;
  onEvent: (ev: NormalizedEvent) => void;
}

export interface AntigravityActiveRun {
  id: string;
  promise: Promise<AntigravityRunOutcome>;
  cancel(reason?: string): void;
}

const STDERR_PROBLEM = /\b(?:ERROR|WARN(?:ING)?|failed|error|unauthenticated|auth)\b/i;
const STDERR_NOTICE_LIMIT = 20;
const STDERR_NOTICE_MAX_CHARS = 300;
const SESSION_CLOSE_TIMEOUT_MS = 5_000;

/** ACP MCP entries: stdio (command/args/env) or remote (type/url/headers). */
function toAcpMcpServers(servers: ToolServerSpec[]): unknown[] {
  return servers.map((server) =>
    server.transport === 'stdio'
      ? {
          name: server.name,
          command: server.command,
          args: server.args,
          env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
        }
      : {
          name: server.name,
          type: server.transport,
          url: server.url,
          headers: Object.entries(server.headers).map(([name, value]) => ({ name, value })),
        },
  );
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Pick the server-offered option whose kind starts with `allow` / `reject`. */
function offeredOptionId(options: unknown, prefix: 'allow' | 'reject'): string | null {
  if (!Array.isArray(options)) return null;
  for (const option of options) {
    const record = asRecord(option);
    const kind = readString(record, 'kind');
    const optionId = readString(record, 'optionId');
    if (optionId && kind?.startsWith(prefix)) return optionId;
  }
  return null;
}

/**
 * Pick an ACP session mode advertised in `result.modes.availableModes` that
 * best matches paboot's product permission mode. Returns `null` if the server
 * does not advertise modes or no candidate matches (in which case daemon-side
 * `session/request_permission` gating still enforces the policy).
 */
function pickAcpModeId(modes: unknown, permissionMode: ProductPermissionMode): string | null {
  const modesRec = asRecord(modes);
  const available = modesRec?.['availableModes'];
  if (!Array.isArray(available)) return null;

  const ids = available
    .map((m) => readString(asRecord(m), 'id'))
    .filter((id): id is string => id !== null);
  if (ids.length === 0) return null;

  const candidates: Record<ProductPermissionMode, readonly string[]> = {
    readOnly: ['read-only', 'plan', 'ask', 'default', 'request-review', 'review'],
    auto: ['accept-edits', 'acceptEdits', 'workspace-write'],
    bypass: ['auto', 'bypass', 'yolo', 'danger-full-access'],
  };

  for (const candidate of candidates[permissionMode]) {
    if (ids.includes(candidate)) return candidate;
  }
  return null;
}

export function startAntigravityRun(req: AntigravityRunRequest): AntigravityActiveRun {
  const { permissions, notifier, db } = req.deps;

  const openTools = new Set<string>();
  let connection: StdioRpcConnection | null = null;
  let acpSessionId: string | null = null;
  let cancelled = false;
  let cancelReason: string | undefined;
  let settled = false;
  let lastActivity = Date.now();
  let watchdog: ReturnType<typeof setInterval> | null = null;

  let settle!: (outcome: AntigravityRunOutcome) => void;
  const promise = new Promise<AntigravityRunOutcome>((resolve) => {
    settle = resolve;
  });

  /** Keep the stream well-formed no matter where the run ends. */
  const emit = (ev: NormalizedEvent): void => {
    lastActivity = Date.now();
    if (ev.type === 'tool_use') openTools.add(ev.id);
    else if (ev.type === 'tool_result' && ev.toolUseId) openTools.delete(ev.toolUseId);
    req.onEvent(ev);
  };

  const knownServerNames = (req.toolServers ?? []).map((server) => server.name);
  const mapper = createAntigravityStreamMapper((ev) => emit(ev), knownServerNames);

  const closeOpenTools = (): void => {
    for (const id of [...openTools]) {
      emit({
        type: 'tool_result',
        toolUseId: id,
        content: '运行已结束，工具未返回结果',
        isError: true,
        interrupted: true,
      });
    }
    openTools.clear();
  };

  const finish = (outcome: AntigravityRunOutcome): void => {
    if (settled) return;
    settled = true;
    if (watchdog) clearInterval(watchdog);
    closeOpenTools();
    permissions.clearRun(req.id);
    settle(outcome);
  };

  const failureOutcome = (error: string): AntigravityRunOutcome =>
    cancelled
      ? { status: 'cancelled', exitCode: null, error: cancelReason ?? 'cancelled' }
      : { status: 'failed', exitCode: null, error };

  const outcomeForStop = (stopReason: string): AntigravityRunOutcome => {
    if (stopReason === 'cancelled' || cancelled) {
      return { status: 'cancelled', exitCode: null, error: cancelReason ?? null };
    }
    return { status: 'succeeded', exitCode: 0, error: null };
  };

  const seenStderr = new Set<string>();
  const forwardStderr = (line: string): void => {
    if (settled || !STDERR_PROBLEM.test(line)) return;
    const message = line.slice(0, STDERR_NOTICE_MAX_CHARS);
    if (seenStderr.has(message) || seenStderr.size >= STDERR_NOTICE_LIMIT) return;
    seenStderr.add(message);
    emit({ type: 'error', code: 'antigravity_stderr', message: `Antigravity：${message}`, terminal: false });
  };

  const handlePermissionRequest = async (params: unknown): Promise<unknown> => {
    if (settled) throw new Error('run already ended');
    const request = asRecord(params);
    const call = asRecord(request?.['toolCall']);
    const callId = readString(call, 'toolCallId') ?? '';
    const info = callId ? mapper.toolCall(callId) : undefined;
    const cachedName =
      info?.name && info.name !== 'tool' && info.name !== 'other' ? info.name : null;
    const rawName = cachedName ?? readString(call, 'name') ?? readString(call, 'title') ?? info?.name ?? 'tool';
    const toolInput = hasToolInput(info?.input) ? info!.input : (call?.['rawInput'] ?? info?.input ?? {});
    const toolName = mapToolName(rawName, toolInput, knownServerNames);
    const options = request?.['options'];

    const allowOption = offeredOptionId(options, 'allow');
    const rejectOption = offeredOptionId(options, 'reject');

    const verdict = evaluateToolPermission(
      {
        permissionMode: req.permissionMode,
        readOnly: req.readOnly === true,
        untrustedInput: req.isUntrustedInput?.() === true,
        hasGrant: (key) => db.hasPermissionGrant(req.sessionId, key),
        allowedPabootRoots: req.allowedPabootRoots,
        daemonOwnedCwd: req.daemonOwnedCwd === true,
      },
      { toolName, toolInput },
    );
    if (verdict.decision === 'deny') {
      return rejectOption
        ? { outcome: { outcome: 'selected', optionId: rejectOption } }
        : { outcome: { outcome: 'cancelled' } };
    }
    if (verdict.decision === 'allow') {
      return allowOption
        ? { outcome: { outcome: 'selected', optionId: allowOption } }
        : { outcome: { outcome: 'cancelled' } };
    }

    const pending = permissions.create(req.id, req.sessionId, toolName, toolInput);
    const announced = notifier.emit(req.id, {
      type: 'permission_request',
      permissionId: pending.id,
      toolName: pending.toolName,
      toolInput: pending.toolInput,
      status: pending.status,
    });
    if (!announced) {
      log.warn(`antigravity run ${req.id}: no listener for permission ${pending.id}; waiting for a decision anyway`);
    }

    const decided = await permissions.wait(pending.id);
    if (decided.status === 'allowed' && allowOption) {
      return { outcome: { outcome: 'selected', optionId: allowOption } };
    }
    if (rejectOption) return { outcome: { outcome: 'selected', optionId: rejectOption } };
    return { outcome: { outcome: 'cancelled' } };
  };

  const handleServerRequest = async (method: string, params: unknown): Promise<unknown> => {
    if (method === 'session/request_permission') return handlePermissionRequest(params);
    throw new Error(`unsupported antigravity server request: ${method}`);
  };

  const sessionParams = (): Record<string, unknown> => ({
    cwd: req.cwd,
    mcpServers: toAcpMcpServers(req.toolServers ?? []),
  });

  void (async (): Promise<void> => {
    try {
      const env: NodeJS.ProcessEnv = {
        ...(req.env ?? process.env),
        NO_COLOR: '1',
      };
      const conn = spawnAntigravityAcp({ bin: req.bin, cwd: req.cwd, env });
      connection = conn;
      conn.onNotification((method, params) => {
        lastActivity = Date.now();
        if (settled) return;
        if (method !== 'session/update') return;
        const update = asRecord(params);
        if (!update) return;
        mapper.onUpdate(update['update']);
      });
      conn.onServerRequest((method, params) => handleServerRequest(method, params));
      conn.onStderr(forwardStderr);
      conn.onExit((reason) => finish(failureOutcome(reason.message)));

      const capabilities = await initializeAntigravityAcp(conn);
      if (settled || cancelled) return;
      if (req.images?.length && !capabilities.images) {
        throw new Error('Antigravity ACP server did not advertise image input support');
      }

      let result: unknown;
      if (req.resumeSessionId) {
        const resumeMethod =
          !capabilities.resumeSession && capabilities.loadSession ? 'session/load' : 'session/resume';
        try {
          result = await conn.request(
            resumeMethod,
            { sessionId: req.resumeSessionId, ...sessionParams() },
            60_000,
          );
        } catch (err) {
          if (resumeMethod === 'session/resume' && capabilities.loadSession) {
            result = await conn.request(
              'session/load',
              { sessionId: req.resumeSessionId, ...sessionParams() },
              60_000,
            );
          } else {
            throw err;
          }
        }
      } else {
        result = await conn.request('session/new', sessionParams(), 60_000);
      }
      if (settled || cancelled) return;

      const sessionResult = asRecord(result);
      acpSessionId = req.resumeSessionId ?? readString(sessionResult, 'sessionId');
      if (!acpSessionId) throw new Error('agy acp returned no session id');
      if (!req.resumeSessionId) req.onNativeSessionId?.(acpSessionId);

      // Apply ACP session mode if the server advertises a matching one.
      const modeId = pickAcpModeId(sessionResult?.['modes'], req.permissionMode);
      if (modeId) {
        await conn.request('session/set_mode', { sessionId: acpSessionId, modeId }, 60_000);
      }

      // Apply model & reasoning effort knobs using the server's advertised configOptions.
      const configUpdates = resolveAcpModelConfig(
        req.model,
        req.modelParameters?.['reasoningEffort'],
        sessionResult?.['configOptions'],
      );
      if (configUpdates.model) {
        await conn.request(
          'session/set_config_option',
          {
            sessionId: acpSessionId,
            configId: configUpdates.model.configId,
            value: configUpdates.model.value,
          },
          60_000,
        );
      }
      if (configUpdates.effort) {
        await conn.request(
          'session/set_config_option',
          {
            sessionId: acpSessionId,
            configId: configUpdates.effort.configId,
            value: configUpdates.effort.value,
          },
          60_000,
        );
      }
      if (settled || cancelled) return;

      log.info(`antigravity run ${req.id}: acp session ${acpSessionId}`);
      const imageBlocks = await Promise.all(
        (req.images ?? []).map(async (image) => ({
          type: 'image',
          data: (await fs.readFile(image.storagePath)).toString('base64'),
          mimeType: image.mediaType,
        })),
      );
      const response = await conn.request(
        'session/prompt',
        {
          sessionId: acpSessionId,
          prompt: [{ type: 'text', text: req.prompt }, ...imageBlocks],
        },
        0,
      );
      if (settled) return;

      const usage = asRecord(asRecord(response)?.['usage']);
      if (usage) {
        const input = readNumber(usage, 'inputTokens');
        const output = readNumber(usage, 'outputTokens');
        const total = readNumber(usage, 'totalTokens');
        emit({
          type: 'usage',
          usage: {
            ...(input !== null ? { input_tokens: input } : {}),
            ...(output !== null ? { output_tokens: output } : {}),
            ...(total !== null ? { total_tokens: total } : {}),
          },
        });
      }

      const stopReason = readString(asRecord(response), 'stopReason') ?? 'end_turn';
      emit({ type: 'turn_end', stopReason });

      try {
        await conn.request('session/close', { sessionId: acpSessionId }, SESSION_CLOSE_TIMEOUT_MS);
      } catch {
        // The process may already be tearing down or not require explicit close.
      }
      finish(outcomeForStop(stopReason));
    } catch (err) {
      finish(failureOutcome(err instanceof Error ? err.message : String(err)));
    } finally {
      await connection?.close();
    }
  })();

  const cancel = (reason = 'cancelled'): void => {
    if (settled) return;
    cancelled = true;
    cancelReason = reason;
    const conn = connection;
    if (!conn) return;
    if (!acpSessionId) {
      void conn.close();
      return;
    }
    try {
      conn.notify('session/cancel', { sessionId: acpSessionId });
    } catch {
      // The connection is already gone; the close below is enough.
    }
    setTimeout(() => void conn.close(), SESSION_CLOSE_TIMEOUT_MS).unref();
  };

  const idleTimeoutMs = req.idleTimeoutMs ?? 0;
  if (idleTimeoutMs > 0) {
    const intervalMs = Math.max(1000, Math.min(idleTimeoutMs / 2, 30_000));
    watchdog = setInterval(() => {
      if (openTools.size > 0) return;
      if (Date.now() - lastActivity > idleTimeoutMs) {
        log.warn(`antigravity run ${req.id} idle for ${idleTimeoutMs}ms, cancelling`);
        cancel('idle timeout');
      }
    }, intervalMs);
    watchdog.unref();
  }

  const run = { id: req.id, promise, cancel };
  registerActiveRun(run);
  return run;
}
