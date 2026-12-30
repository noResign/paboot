import {
  MemoryExtractionError,
  extractMemory,
  sourceAgentId,
  type ExtractionResult,
  type WorkspaceFamily,
} from './extract.js';
import type { LlmCompletion, LlmRequest } from '../llm/types.js';
import type { MemoryModelSelection } from './model.js';
import { recallQuery } from './recall.js';
import type { MemoryStore } from './store/index.js';
import type { MemoryItem, MemoryScope, MemorySource } from './types.js';
import { log } from '../platform/log.js';

/** [debug] One model call inside a memory extraction batch. */
export interface MemoryExtractionDebugRecord {
  batchKey: string;
  attempt: number;
  maxAttempts: number;
  provider: string;
  model: string;
  workspaceId: string | null;
  scope: string;
  sessionId: string | null;
  runId: string | null;
  sourceIds: string[];
  request: LlmRequest;
  completion: LlmCompletion | null;
  error: string | null;
  durationMs: number;
  deterministic: boolean;
  willRetry: boolean;
  failureState: {
    consecutiveFailures: number;
    lastError: string;
    lastErrorAt: number | null;
    dead: boolean;
  } | null;
}

interface ExtractionAttempt {
  attempt: number;
  request: LlmRequest | null;
  completion: LlmCompletion | null;
  error: string | null;
  durationMs: number;
}

export interface MemoryWorkerOptions {
  store: MemoryStore;
  /** Resolve the explicitly configured memory model; null = record-only. */
  resolveModel: () => Promise<MemoryModelSelection | null>;
  /** Resolve whether a scope belongs to a `life` or `dev` workspace. */
  resolveFamily?: (scope: MemoryScope) => WorkspaceFamily;
  /**
   * Gate consolidation by workspace memory switch: disabled workspaces must not
   * trigger LLM extraction even if legacy pending sources remain in the DB.
   */
  isScopeEnabled?: (scope: MemoryScope) => boolean;
  intervalMs?: number;
  debounceMs?: number;
  minBatchSources?: number;
  batchSize?: number;
  maxBatchSources?: number;
  maxBatchChars?: number;
  contextSources?: number;
  failureLimit?: number;
  pruneIntervalMs?: number;
  now?: () => number;
  /** [debug] Observability hook for the `/debug` live page. Never throws. */
  onExtractionCall?: (record: MemoryExtractionDebugRecord) => void;
}

export interface MemoryWorkerResult {
  inactive: boolean;
  processed: number;
  extracted: number;
  skipped: number;
  failed: number;
}

const INACTIVE: MemoryWorkerResult = {
  inactive: true,
  processed: 0,
  extracted: 0,
  skipped: 0,
  failed: 0,
};

const BUSY: MemoryWorkerResult = {
  inactive: false,
  processed: 0,
  extracted: 0,
  skipped: 0,
  failed: 0,
};

/**
 * Single-writer Memory v2 consolidation loop.
 *
 * Debounces captured conversation turns per session, supplies the scope's
 * existing active L2 items as context, and applies `add / update` item upserts
 * plus session-level L3 `episode` updates.
 */
export class MemoryWorker {
  private readonly store: MemoryStore;
  private readonly resolveModel: () => Promise<MemoryModelSelection | null>;
  private readonly resolveFamily: (scope: MemoryScope) => WorkspaceFamily;
  private readonly isScopeEnabled: (scope: MemoryScope) => boolean;
  private readonly intervalMs: number;
  private readonly debounceMs: number;
  private readonly minBatchSources: number;
  private readonly batchSize: number;
  private readonly maxBatchSources: number;
  private readonly maxBatchChars: number | undefined;
  private readonly contextSources: number;
  private readonly failureLimit: number;
  private readonly pruneIntervalMs: number;
  private readonly now: () => number;
  private readonly onExtractionCall:
    | ((record: MemoryExtractionDebugRecord) => void)
    | undefined;
  private timer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private activeRun: Promise<MemoryWorkerResult> | null = null;

  constructor(options: MemoryWorkerOptions) {
    this.store = options.store;
    this.resolveModel = options.resolveModel;
    this.resolveFamily = options.resolveFamily ?? (() => 'life');
    this.isScopeEnabled = options.isScopeEnabled ?? (() => true);
    this.intervalMs = options.intervalMs ?? 30_000;
    this.debounceMs = options.debounceMs ?? 300_000;
    this.minBatchSources = options.minBatchSources ?? 20;
    this.batchSize = options.batchSize ?? 200;
    this.maxBatchSources = options.maxBatchSources ?? 20;
    this.maxBatchChars = options.maxBatchChars;
    this.contextSources = options.contextSources ?? 4;
    this.failureLimit = options.failureLimit ?? 3;
    this.pruneIntervalMs = options.pruneIntervalMs ?? 24 * 3_600_000;
    this.now = options.now ?? Date.now;
    this.onExtractionCall = options.onExtractionCall;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.safeTick(), this.intervalMs);
    this.timer.unref?.();
    setImmediate(() => this.safeTick());
  }

  async stop(waitMs = 2_000): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.clearDebounce();
    const active = this.activeRun;
    if (!active) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      timer.unref?.();
      void active.then(
        () => finish(),
        (err: unknown) => {
          log.warn('memory worker active run failed during stop', err);
          finish();
        },
      );
    });
  }

  private safeRun(options: { respectDebounce?: boolean } = {}): void {
    if (this.stopped || this.running) return;
    const run = this.runOnce(options);
    this.activeRun = run;
    void run
      .catch((err: unknown) => log.warn('memory worker run failed', err))
      .finally(() => {
        if (this.activeRun === run) this.activeRun = null;
      });
  }

  private safeTick(): void {
    if (this.stopped) return;
    try {
      this.tick();
    } catch (err) {
      log.warn('memory worker tick failed', err);
    }
  }

  kick(): void {
    if (this.stopped) return;
    try {
      this.clearDebounce();
      const stats = this.store.sources
        .pendingSessionStats()
        .filter((session) => this.isScopeEnabled(session.scope));
      if (stats.length === 0) return;
      if (stats.some((session) => session.count >= this.minBatchSources)) {
        setImmediate(() => this.safeRun({ respectDebounce: true }));
        return;
      }
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.safeRun({ respectDebounce: true });
      }, this.debounceMs);
      this.debounceTimer.unref?.();
    } catch (err) {
      log.warn('memory worker kick failed', err);
    }
  }

  tick(): void {
    if (this.running) return;
    this.maybePruneStaleItems();
    const stats = this.store.sources
      .pendingSessionStats()
      .filter((session) => this.isScopeEnabled(session.scope));
    if (stats.length === 0) return;
    const now = this.now();
    const ready = stats.some(
      (session) =>
        session.count >= this.minBatchSources ||
        now - session.lastCreatedAt >= this.debounceMs,
    );
    if (ready) this.safeRun({ respectDebounce: true });
  }

  maybePruneStaleItems(): number {
    if (this.pruneIntervalMs <= 0) return 0;
    const now = this.now();
    const lastPrunedAt = Number(this.store.getState('last_decay_prune_at') ?? 0);
    if (lastPrunedAt > 0 && now - lastPrunedAt < this.pruneIntervalMs) return 0;
    const archived = this.store.items.pruneStaleDerivedItems({ now });
    const purged = this.store.purgeExpiredStorage({ now });
    this.store.setState('last_decay_prune_at', String(now));
    if (archived > 0) {
      log.info(`memory decay: archived ${archived} stale derived item(s)`);
    }
    if (
      purged.archivedItems > 0 ||
      purged.sources > 0 ||
      purged.ops > 0 ||
      purged.snapshots > 0
    ) {
      log.info(
        `memory gc: purged ${purged.archivedItems} archived item(s), ${purged.sources} source(s), ` +
          `${purged.ops} op(s), ${purged.snapshots} snapshot(s)${purged.vacuumed ? ' (vacuumed)' : ''}`,
      );
    }
    return archived;
  }

  async runOnce(options: { respectDebounce?: boolean } = {}): Promise<MemoryWorkerResult> {
    if (this.running) return BUSY;
    this.running = true;
    this.clearDebounce();
    try {
      // Filter scopes before applying LIMIT in SQL so a disabled workspace with
      // >= batchSize stale pending rows can never starve enabled workspaces.
      const now = this.now();
      const enabledStats = this.store.sources
        .pendingSessionStats()
        .filter((session) => this.isScopeEnabled(session.scope));
      const readyStats = options.respectDebounce
        ? enabledStats.filter(
            (session) =>
              session.count >= this.minBatchSources ||
              now - session.lastCreatedAt >= this.debounceMs,
          )
        : enabledStats;
      if (readyStats.length === 0) return BUSY;

      const pending = options.respectDebounce
        ? this.store.sources.listPendingSourcesForSessions(readyStats, this.batchSize)
        : this.store.sources.listPendingSources(
            this.batchSize,
            [...new Set(readyStats.map((session) => session.scope))],
          );
      if (pending.length === 0) return BUSY;

      const model = await this.resolveModel().catch((err: unknown) => {
        log.warn('memory model resolution failed', err);
        return null;
      });
      if (!model || !model.provider.available) {
        this.store.setState('last_provider_missing_at', String(this.now()));
        return INACTIVE;
      }

      const result: MemoryWorkerResult = {
        inactive: false,
        processed: 0,
        extracted: 0,
        skipped: 0,
        failed: 0,
      };
      const maxBatchChars = this.maxBatchChars ?? batchCharBudget(model.modelConfig.contextWindow);
      for (const session of groupBySession(pending)) {
        for (const batch of batchTurns(session.turns, this.maxBatchSources, maxBatchChars)) {
          const first = batch[0]!;
          const context =
            session.sessionId === null
              ? []
              : this.store.sources.listSessionSourcesBefore(
                  first.scope,
                  session.sessionId,
                  first.rowId,
                  this.contextSources,
                );
          await this.processGroup(batch, context, model, result);
        }
      }
      return result;
    } finally {
      this.running = false;
    }
  }

  private clearDebounce(): void {
    if (!this.debounceTimer) return;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
  }

  private async processGroup(
    sources: MemorySource[],
    contextSources: MemorySource[],
    model: MemoryModelSelection,
    result: MemoryWorkerResult,
  ): Promise<void> {
    const first = sources[0]!;
    const family = this.resolveFamily(first.scope);
    const batchAgentId = resolveBatchAgentId(sources);
    const existingItems = selectExistingItems(this.store, first.scope, sources, batchAgentId);
    const batchKey = `extract:${first.scope}:${first.id}:${sources.length}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    const attempts: ExtractionAttempt[] = [];
    try {
      const extraction = await this.extractWithRetry(
        sources,
        contextSources,
        existingItems,
        family,
        model,
        controller.signal,
        attempts,
      );

      let persistedItems = 0;
      for (const op of extraction.operations) {
        const item = this.store.items.upsertItem(
          {
            scope: first.scope,
            endId: first.endId,
            agentId: batchAgentId,
            category: op.category,
            topicKey: op.topicKey,
            content: op.content,
            keywords: op.keywords,
            authority: 'derived',
            confidence: op.confidence,
            importance: op.importance,
            sensitivity: op.sensitivity,
            targetId: op.op === 'update' ? op.targetId : null,
          },
          op.evidence.map((entry) => ({
            sourceId: entry.sourceId,
            quote: entry.quote,
          })),
        );
        if (item) persistedItems += 1;
      }

      if (extraction.episode && first.sessionId) {
        const lastSource = sources[sources.length - 1]!;
        this.store.episodes.upsertEpisode({
          scope: first.scope,
          endId: first.endId,
          sessionId: first.sessionId,
          lastRunId: lastSource.runId ?? first.runId,
          title: extraction.episode.title,
          summary: extraction.episode.summary,
          outcomes: extraction.episode.outcomes,
          handoff: extraction.episode.handoff,
        });
      }

      const durable = persistedItems > 0 || extraction.episode !== null;
      const status = durable ? 'extracted' : 'skipped';
      for (const source of sources) {
        this.store.sources.setSourceStatus(source.id, status);
        this.store.setState(`extract_failures:${source.id}`, '0');
        result.processed += 1;
        if (status === 'extracted') result.extracted += 1;
        else result.skipped += 1;
      }
      this.store.setState('last_consolidated_at', String(this.now()));
      this.store.setState('last_success_at', String(this.now()));
      this.store.setState('consecutive_failures', '0');
      this.store.setState('last_extraction_error', '');
      this.emitExtractionAttempts(batchKey, attempts, model, first, sources, null, false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const deterministic = isDeterministicExtractionFailure(err);
      log.warn(`memory extraction failed for ${batchKey}: ${message}`);
      for (const source of sources) {
        result.processed += 1;
        result.failed += 1;
        if (deterministic) {
          this.recordFailure(source, message);
        } else {
          this.store.setState(`extract_last_error:${source.id}`, message);
        }
      }
      this.store.setState('last_extraction_error', message);
      this.store.setState('last_extraction_error_at', String(this.now()));
      const consecutive = Number(this.store.getState('consecutive_failures') ?? 0) + 1;
      this.store.setState('consecutive_failures', String(consecutive));
      this.emitExtractionAttempts(batchKey, attempts, model, first, sources, message, deterministic);
    } finally {
      clearTimeout(timer);
    }
  }

  private async extractWithRetry(
    sources: MemorySource[],
    contextSources: MemorySource[],
    existingItems: readonly MemoryItem[],
    family: WorkspaceFamily,
    model: MemoryModelSelection,
    signal: AbortSignal,
    attempts: ExtractionAttempt[],
  ): Promise<ExtractionResult> {
    try {
      return await this.runAttempt(
        sources,
        contextSources,
        existingItems,
        family,
        model,
        signal,
        attempts,
      );
    } catch (err) {
      if (
        err instanceof MemoryExtractionError &&
        (err.code === 'invalid_json' || err.code === 'invalid_schema')
      ) {
        return await this.runAttempt(
          sources,
          contextSources,
          existingItems,
          family,
          model,
          signal,
          attempts,
        );
      }
      throw err;
    }
  }

  private runAttempt(
    sources: MemorySource[],
    contextSources: MemorySource[],
    existingItems: readonly MemoryItem[],
    family: WorkspaceFamily,
    model: MemoryModelSelection,
    signal: AbortSignal,
    attempts: ExtractionAttempt[],
  ): Promise<ExtractionResult> {
    const capture: ExtractionAttempt = {
      attempt: attempts.length + 1,
      request: null,
      completion: null,
      error: null,
      durationMs: 0,
    };
    attempts.push(capture);
    return extractMemory({
      provider: model.provider,
      providerId: model.providerId,
      model: model.model,
      family,
      sources,
      contextSources,
      existingItems,
      signal,
      debug: {
        onRequest: (request) => {
          capture.request = request;
        },
        onResponse: (completion, durationMs) => {
          capture.completion = completion;
          capture.durationMs = durationMs;
        },
        onError: (error, durationMs) => {
          capture.error = error instanceof Error ? error.message : String(error);
          capture.durationMs = durationMs;
        },
      },
    });
  }

  private emitExtractionAttempts(
    batchKey: string,
    attempts: ExtractionAttempt[],
    model: MemoryModelSelection,
    first: MemorySource,
    sources: readonly MemorySource[],
    finalError: string | null,
    deterministic: boolean,
  ): void {
    if (!this.onExtractionCall) return;
    const failureState =
      finalError === null
        ? null
        : {
            consecutiveFailures: Number(this.store.getState('consecutive_failures') ?? 0),
            lastError: String(this.store.getState('last_extraction_error') ?? finalError),
            lastErrorAt: Number(this.store.getState('last_extraction_error_at') ?? 0) || null,
            dead: sources.every(
              (source) =>
                Number(this.store.getState(`extract_failures:${source.id}`) ?? 0) >= this.failureLimit,
            ),
          };
    attempts.forEach((capture, index) => {
      const request = capture.request;
      if (!request) return;
      const isLast = index === attempts.length - 1;
      try {
        this.onExtractionCall?.({
          batchKey,
          attempt: capture.attempt,
          maxAttempts: 2,
          provider: model.providerId,
          model: model.model,
          workspaceId: first.workspaceId,
          scope: first.scope,
          sessionId: first.sessionId,
          runId: first.runId,
          sourceIds: sources.map((source) => source.id),
          request,
          completion: capture.completion,
          error: isLast ? finalError ?? capture.error : capture.error,
          durationMs: capture.durationMs,
          deterministic: isLast ? deterministic : true,
          willRetry: !isLast,
          failureState: isLast ? failureState : null,
        });
      } catch (err) {
        log.warn('memory extraction debug hook failed', err);
      }
    });
  }

  private recordFailure(source: MemorySource, message: string): void {
    const key = `extract_failures:${source.id}`;
    const failures = Number(this.store.getState(key) ?? 0) + 1;
    this.store.setState(key, String(failures));
    if (failures >= this.failureLimit) {
      this.store.sources.setSourceStatus(source.id, 'skipped');
      this.store.setState(`extract_dead:${source.id}`, message);
    }
  }
}

function isDeterministicExtractionFailure(err: unknown): boolean {
  return (
    err instanceof MemoryExtractionError &&
    (err.code === 'invalid_json' || err.code === 'invalid_schema')
  );
}

interface SourceTurn {
  sources: MemorySource[];
}

interface SessionTurns {
  sessionId: string | null;
  turns: SourceTurn[];
}

function groupTurns(sources: readonly MemorySource[]): SourceTurn[] {
  const turns = new Map<string, SourceTurn>();
  for (const source of sources) {
    const key = [
      source.scope,
      source.endId ?? '',
      source.sessionId ?? '',
      source.runId ?? source.id,
    ].join('|');
    const turn = turns.get(key) ?? { sources: [] };
    turn.sources.push(source);
    turns.set(key, turn);
  }
  return [...turns.values()];
}

/**
 * Attribute a consolidation batch to a Bot only when every source in the batch
 * carrying an `agentId` agrees on the same Bot (i.e. a 1:1 direct-bot session).
 */
function resolveBatchAgentId(sources: readonly MemorySource[]): string | null {
  let owner: string | null = null;
  for (const source of sources) {
    const agentId = sourceAgentId(source);
    if (!agentId) return null;
    if (owner === null) owner = agentId;
    else if (owner !== agentId) return null;
  }
  return owner;
}

/**
 * Pick up to `maxItems` existing active items to supply as `[existing_memories]`
 * during Read-Modify-Write extraction. Restricts to items with the same owner
 * (`agentId === batchAgentId`) so one Bot's extraction never mutates another
 * Bot's or workspace-wide entries.
 */
function selectExistingItems(
  store: MemoryStore,
  scope: MemoryScope,
  sources: readonly MemorySource[],
  batchAgentId: string | null,
  maxItems = 60,
): MemoryItem[] {
  const all = store.items
    .listItems(scope, 'active')
    .filter((item) => item.agentId === batchAgentId);
  if (all.length <= maxItems) return all;

  const byId = new Map(all.map((item) => [item.id, item]));
  const selected: MemoryItem[] = [];
  const seen = new Set<string>();

  const combined = sources
    .map((source) => source.content.slice(0, 600))
    .join('\n');
  const query = recallQuery(combined, 48);
  const relevantBudget = Math.floor(maxItems * 0.6);
  if (query !== '') {
    const hits = store.search.searchMemory({
      scopes: [scope],
      query,
      limit: relevantBudget + 10,
    });
    for (const hit of hits) {
      if (selected.length >= relevantBudget) break;
      if (hit.kind !== 'item' || seen.has(hit.refId)) continue;
      const item = byId.get(hit.refId);
      if (!item) continue;
      seen.add(item.id);
      selected.push(item);
    }
  }

  for (const item of all) {
    if (selected.length >= maxItems) break;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    selected.push(item);
  }
  return selected;
}

function groupBySession(sources: readonly MemorySource[]): SessionTurns[] {
  const sessions = new Map<string, SessionTurns>();
  for (const turn of groupTurns(sources)) {
    const first = turn.sources[0]!;
    const key = [first.scope, first.endId ?? '', first.sessionId ?? ''].join('|');
    const session = sessions.get(key) ?? { sessionId: first.sessionId, turns: [] };
    session.turns.push(turn);
    sessions.set(key, session);
  }
  return [...sessions.values()];
}

function batchCharBudget(contextWindow: number | undefined): number {
  const window = contextWindow && contextWindow > 0 ? contextWindow : 32_000;
  return Math.max(8_000, Math.floor(window * 0.75));
}

function batchTurns(
  turns: readonly SourceTurn[],
  maxSources: number,
  maxChars: number,
): MemorySource[][] {
  const batches: MemorySource[][] = [];
  let current: MemorySource[] = [];
  let chars = 0;
  for (const turn of turns) {
    const turnChars = turn.sources.reduce((sum, source) => sum + source.content.length, 0);
    if (
      current.length > 0 &&
      (current.length + turn.sources.length > maxSources || chars + turnChars > maxChars)
    ) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(...turn.sources);
    chars += turnChars;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
