#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, printHelp, VERSION, type CliOptions } from './app/cli.js';
import { loadConfig, type Config } from './app/config.js';
import type { AppContext } from './app/context.js';
import { acquireDataDirLock, lockPath } from './app/data-dir-lock.js';
import { log } from './platform/log.js';
import { syncAllSkills, syncTemplateSkills } from './skills/apply.js';
import { listLocalAddresses } from './platform/network.js';
import { createKnowledgeStore } from './knowledge/store.js';
import { scaffoldWorkspaceKnowledge } from './knowledge/scaffold.js';
import { MemoryKnowledgeIndexer } from './memory/knowledge-index.js';
import { configuredMemoryModel, resolveMemoryModel } from './memory/model.js';
import { isMemoryEnabled } from './memory/settings.js';
import { MemoryStore } from './memory/store/index.js';
import { MemoryWorker } from './memory/worker.js';
import { AttachmentStore } from './attachments/store.js';
import { DEFAULT_PROVIDERS_FILE } from './llm/credentials.js';
import { ProviderManager } from './providers/provider-manager.js';
import { PermissionManager } from './permissions/permissions.js';
import { answerForEvent } from './permissions/question-answers.js';
import { fromLegacyPermissionMode } from './permissions/permission-mode.js';
import { RunNotifier } from './runs/run-notifier.js';
import { SessionNotifier } from './runs/session-notifier.js';
import { DebugRecorder } from './debug/recorder.js';
import { registerRuntimeDrivers } from './runtimes/drivers.js';
import { loadBuiltinConfig, logBuiltinConfigWarnings } from './runtimes/builtin/config.js';
import { SpillStore } from './runtimes/builtin/tools/spill.js';
import { pruneDirectBotHistory } from './runs/direct-bot-retention.js';
import { Scheduler } from './scheduling/scheduler.js';
import { createRegistry } from './runtimes/registry.js';
import { configuredDefaultModel, syncModelDefaults } from './llm/model-selection.js';
import { clearRuntimeInfo, startHeartbeat, writeRuntimeInfo } from './app/runtime-info.js';
import { startServer } from './app/server.js';
import { resolveServerId } from './db/server-id.js';
import { LIFE_DEFINITION, LIFE_SPACE_KEY } from './spaces/definitions.js';
import { isDaemonOwnedWorkspace, workspaceSpaceKey } from './spaces/identity.js';
import { hasRealRepoInstructions } from './spaces/seed.js';
import { BUNDLED_SPACES_DIR, extraSpaceDirs } from './spaces/bundled.js';
import { loadSpaceCapabilities, SpaceCapabilityRegistry } from './spaces/capabilities.js';
import { ensureBuiltinSpaces } from './spaces/ensure.js';
import { loadSpaceDefinitions } from './spaces/load.js';
import { SpaceRegistry } from './spaces/registry.js';

/**
 * Load a `.env` file into `process.env` (never overrides an already-set env
 * var). Defaults to `./.env`; pass `--env-file` or set `PABOOT_ENV_FILE` to
 * override. Missing file is fine; a malformed file only warns.
 */
function loadDotEnvFile(envFile?: string): void {
  const file = envFile ?? process.env.PABOOT_ENV_FILE ?? path.join(process.cwd(), '.env');
  try {
    process.loadEnvFile(file);
    log.info(`loaded config from ${file}`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    log.warn(`failed to load ${file}: ${(err as Error).message}`);
  }
}

function printConnectInfo(config: Config): void {
  const protocol = config.tls ? 'https' : 'http';
  const port = config.port;
  const lan = listLocalAddresses();
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.host);

  if (loopback) {
    log.warn(`bound to ${config.host} — remote clients on the LAN cannot reach it.`);
    log.warn('to accept LAN connections, start with: PABOOT_HOST=0.0.0.0');
    if (lan.length > 0) {
      log.info(`your LAN address(es): ${lan.map((a) => `${protocol}://${a}:${port}`).join(', ')}`);
    }
  } else if (lan.length > 0) {
    log.info('connect from another device using one of:');
    for (const addr of lan) log.info(`  ${protocol}://${addr}:${port}`);
  } else {
    log.info(`listening on ${protocol}://${config.host}:${port} (no LAN IPv4 detected)`);
  }
}

async function main(): Promise<void> {
  let cli: CliOptions;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${printHelp()}\n`);
    process.exitCode = 1;
    return;
  }
  if (cli.help) {
    process.stdout.write(printHelp());
    return;
  }
  if (cli.version) {
    process.stdout.write(`paboot ${VERSION}\n`);
    return;
  }

  loadDotEnvFile(cli.envFile);

  const config = loadConfig(process.env, {
    host: cli.host,
    port: cli.port,
    workspace: cli.workspace,
    token: cli.token,
    permissionMode: cli.permissionMode,
  });
  if (cli.printOperatorToken) {
    // Deliberately before the data-dir lock: printing must work while a
    // daemon is already running and holding the lock.
    process.stdout.write(`${config.token}\n`);
    return;
  }

  // Take the data dir *before* anything opens the DB. A second daemon on the
  // same root would fight over the SQLite file and, worse, its boot-time
  // `interruptOrphanedRuns` would rewrite this process's live runs as
  // interrupted — killing runs that are still streaming (see data-dir-lock.ts).
  const lock = acquireDataDirLock(config.dataDir);
  if (!lock.ok) {
    log.error(
      `${config.dataDir} 上已经有 daemon 在运行${lock.pid ? `（pid ${lock.pid}）` : ''}——` +
        `一个数据目录同时只能跑一个 daemon。确认它已停止后重试，` +
        `或确认没有它的进程后删除 ${lockPath(config.dataDir)}。`,
    );
    process.exitCode = 1;
    return;
  }

  // Lazy-import the DB so `--help` / `--version` don't load node:sqlite
  // (and don't print Node's experimental-sqlite warning on stderr).
  const { Db } = await import('./db/db.js');
  const db = new Db(path.join(config.dataDir, 'paboot.sqlite'));
  const knowledge = createKnowledgeStore(config.dataDir, (workspaceId) => {
    const workspace = db.workspaces.getWorkspace(workspaceId);
    return workspace
      ? { builtinKey: workspace.builtin_key, path: workspace.path }
      : undefined;
  });
  const providers = new ProviderManager({
    providersFile: process.env.PABOOT_LLM_PROVIDERS_FILE?.trim() || DEFAULT_PROVIDERS_FILE(),
  });
  try {
    syncModelDefaults(db.misc, await providers.list(), { envMemoryModel: config.memoryModel });
  } catch (err) {
    log.warn(`providers: initial model default sync skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
  const workspacePathsBeforeSeed = new Set(db.workspaces.listWorkspaces().map((workspace) => workspace.path));
  const registry = createRegistry({
    getDefaultBuiltinModel: () => configuredDefaultModel((key) => db.misc.getSetting(key)),
  });
  log.info('paboot daemon starting');
  log.info(`data dir: ${config.dataDir}`);
  log.info(`workspace: ${config.workspace}`);

  // Probe every registered runtime concurrently before seeding built-in spaces
  // so preset Bots can pick their preferred available backend (Codex, DeepSeek,
  // Antigravity, Builtin, or Claude) instead of seeing unprobed runtimes as missing.
  const detections = await Promise.all(
    registry.list().map(async (entry) => ({
      id: entry.id,
      detection: await registry.detect(entry.id, process.env),
    })),
  );
  const claude = detections.find((item) => item.id === 'claude')?.detection;
  if (claude?.available) {
    const authState = claude.authed === true ? 'authenticated' : claude.authed === false ? 'NOT authenticated' : 'auth unknown';
    log.info(`claude: v${claude.version ?? '?'} (${authState})`);
    log.info(`claude capabilities: ${JSON.stringify(claude.capabilities)}`);
  } else {
    log.warn(`claude runtime NOT available: ${claude?.error ?? 'not found'}`);
  }

  // Built-in spaces are product assets shipped with the daemon. Their
  // definitions/content are read-only package files; their fixed cwd is created
  // below `<dataDir>/spaces/<key>/` so installed packages need no write access.
  const spaceDefinitions = loadSpaceDefinitions([
    BUNDLED_SPACES_DIR,
    ...extraSpaceDirs(config.dataDir),
  ]);
  const builtinDefinitions = spaceDefinitions.some((definition) => definition.key === LIFE_SPACE_KEY)
    ? spaceDefinitions
    : [LIFE_DEFINITION, ...spaceDefinitions];
  // Keep definitions for the life of the process: runs and routes resolve a
  // workspace's shipped commands (bin PATH) and other assets through it.
  const spaces = new SpaceRegistry(builtinDefinitions);
  const spaceCapabilities = new SpaceCapabilityRegistry();
  await loadSpaceCapabilities(builtinDefinitions, spaceCapabilities);
  ensureBuiltinSpaces(db, builtinDefinitions, {
    dataDir: config.dataDir,
    knowledge,
    registry,
  });
  // Remove the retired `defaultworkspace` fallback. Empty rows disappear; the
  // rare old row that still owns sessions is demoted to a normal workspace so
  // history is never silently destroyed.
  db.workspaces.migrateLegacyBuiltinFallback();
  const seededWorkspace =
    config.workspaceSource === 'default'
      ? db.workspaces.finalizeWorkspaceDefaults(fromLegacyPermissionMode(config.permissionMode))
      : db.workspaces.seedDefaultWorkspace(
          config.workspace,
          fromLegacyPermissionMode(config.permissionMode),
          config.workspaceSource,
        );
  // Peer runs also keep executing on the other machine after this process
  // dies. Cancel those first; `interruptOrphanedRuns` then marks the local rows.
  const { reconcilePeerRuns, startPeerMonitor } = await import('./peer/index.js');
  void reconcilePeerRuns(db)
    .then((cancelled) => {
      if (cancelled > 0) log.info(`cancelled ${cancelled} orphaned peer run(s) on their machines`);
    })
    .catch((err) => log.warn('failed to reconcile peer runs', err));
  // Runs are only ever `running` while a process is live. After a restart the
  // active-run registry is empty, so anything still `running` is a run the
  // previous process left behind — reconcile it before serving requests.
  const orphanedRuns = db.runs.interruptOrphanedRuns('daemon restarted while the run was in flight');
  if (orphanedRuns > 0) log.warn(`interrupted ${orphanedRuns} orphaned run(s) left by a previous process`);
  // Multi-agent shadow tables: fill agents/session_agents/agent_threads so the
  // next phase has real data to read. Additive and failure-tolerant — a bug
  // here leaves the shadow tables incomplete, never a broken request.
  const {
    backfillMultiAgent,
    backfillNativeThreadAgents,
    backfillRunAttribution,
    backfillRunTurnIds,
  } = await import('./agents/index.js');
  const backfill = backfillMultiAgent(db, log);
  if (backfill.ran && (backfill.implicitAgents || backfill.leadersAdded || backfill.threadsAdded)) {
    log.info(
      `multi-agent backfill: ${backfill.implicitAgents} implicit agent(s), ` +
        `${backfill.leadersAdded} leader(s), ${backfill.threadsAdded} thread(s)`,
    );
  }
  // Second stage, gated separately: move pre-agent builtin transcripts onto
  // their session's leader so existing conversations survive the driver switch.
  const movedThreads = backfillNativeThreadAgents(db, log);
  if (movedThreads > 0) log.info(`multi-agent backfill: ${movedThreads} native thread(s) re-keyed`);
  // Third stage: attribute runs that predate agent ownership to their leader,
  // so historical answers can still show a speaker.
  const attributedRuns = backfillRunAttribution(db, log);
  if (attributedRuns > 0) log.info(`multi-agent backfill: ${attributedRuns} run(s) attributed`);
  // Fourth stage: give room runs their turn id from the task that produced them,
  // so clients can draw one user question per turn for existing conversations.
  const turnedRuns = backfillRunTurnIds(db, log);
  if (turnedRuns > 0) log.info(`multi-agent backfill: ${turnedRuns} run(s) linked to a turn`);
  const { ensureAllWorkspacesSpaceManager } = await import('./space-admin/ensure.js');
  const ensuredSpaceManagers = ensureAllWorkspacesSpaceManager(db);
  if (ensuredSpaceManagers > 0) {
    log.info(`space-manager: ensured ${ensuredSpaceManagers} built-in space manager bot(s)`);
  }

  // Older daemons disabled tasks when their session disappeared. Tidy those
  // dangling rows once at boot so the task list cannot show broken entries.
  const orphanedTasks = db.scheduledTasks.deleteOrphanedScheduledTasks();
  if (orphanedTasks > 0) log.warn(`deleted ${orphanedTasks} scheduled task(s) whose session no longer exists`);

  const builtinConfig = await loadBuiltinConfig(config.dataDir);
  logBuiltinConfigWarnings(builtinConfig);
  const spill = new SpillStore(config.dataDir, builtinConfig.config.tools.spill.retentionDays);
  const prunedSpill = spill.prune();
  if (prunedSpill > 0) log.info(`spill: pruned ${prunedSpill} expired file(s)`);

  const notifier = new RunNotifier();
  const sessionNotifier = new SessionNotifier();
  const memory = new MemoryStore(config.dataDir);
  // [debug] process-local debug capture; auto mode is idle without a /debug client
  const debug = new DebugRecorder({
    mode: config.debugMode,
    maxBytes: config.debugMaxBytes,
    maxTotalBytes: config.debugMaxTotalBytes,
    secrets: [config.token, config.agentToken, config.serverToken],
  });
  const ctx: AppContext = {
    config,
    db,
    knowledge,
    memory,
    attachments: new AttachmentStore(db, config.dataDir),
    providers,
    builtinConfig: builtinConfig.config,
    spill,
    registry,
    spaces,
    spaceCapabilities,
    permissions: new PermissionManager(
      config.permissionTimeoutMs,
      (req) => {
        // Questions are persisted with the answer the user gave, not just the
        // fact that they answered: a replayed card has to show the choice.
        db.runs.updateEventPermissionStatus(req.runId, req.id, req.status, answerForEvent(req.response));
        // Pending requests may be resolved by timeout / run cleanup / allow-all
        // without a direct client action. Push the new status so every attached
        // client can remove it from its approval queue.
        if (req.announced) {
          notifier.emit(req.runId, {
            type: 'permission_request',
            permissionId: req.id,
            toolName: req.toolName,
            toolInput: req.toolInput,
            status: req.status,
          });
        }
      },
    ),
    notifier,
    sessionNotifier,
    hookPath: path.join(path.dirname(fileURLToPath(import.meta.url)), 'permission-hook.js'),
    mcpServerPath: path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'servers',
      'paboot_tasks',
      'server.js',
    ),
    memoryMcpServerPath: path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'servers',
      'paboot_memory',
      'server.js',
    ),
    todoMcpServerPath: path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'servers',
      'paboot_todos',
      'server.js',
    ),
    planMcpServerPath: path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'servers',
      'paboot_plans',
      'server.js',
    ),
    debug,
  };
  // A restart cannot resume an in-flight orchestrator; say so instead of
  // leaving the meeting stuck in "debating" forever.
  ctx.db.turns.markRunningPanelsInterrupted();
  // Only a workspace created by this boot gets the universal docs; existing
  // workspaces are never backfilled (the knowledge page gets an init action).
  if (
    seededWorkspace &&
    !workspacePathsBeforeSeed.has(seededWorkspace.path) &&
    seededWorkspace.is_builtin !== 1 &&
    seededWorkspace.family === 'dev' &&
    !hasRealRepoInstructions(seededWorkspace.path)
  ) {
    scaffoldWorkspaceKnowledge(ctx.knowledge, seededWorkspace.id);
  }
  // K2 lives in memory.db but the files stay authoritative; rebuild the mirror
  // for every known workspace at boot, then keep it fresh from knowledge routes.
  const knowledgeIndex = new MemoryKnowledgeIndexer(memory, ctx.knowledge);
  ctx.knowledgeIndex = knowledgeIndex;
  for (const workspace of db.workspaces.listWorkspaces()) {
    try {
      knowledgeIndex.syncWorkspace(workspace.id);
    } catch (err) {
      log.warn(`knowledge index sync failed for workspace ${workspace.id}`, err);
    }
  }
  // Re-link every managed skill into the runtimes' own skill roots, and drop
  // links whose paboot source was removed while the daemon was stopped.
  try {
    const allWorkspaces = db.workspaces.listWorkspaces();
    const knownTemplateRoots = ctx.spaces?.allSkillsDirs() ?? [];
    syncAllSkills({
      dataDir: config.dataDir,
      workspacePaths: allWorkspaces.map((workspace) => workspace.path),
      homes: config.runtimeHomes,
      extraManagedRoots: knownTemplateRoots,
    });
    for (const workspace of allWorkspaces) {
      if (!isDaemonOwnedWorkspace(workspace)) continue;
      syncTemplateSkills({
        workspacePath: workspace.path,
        templateSkillsDir: ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace)) ?? null,
        knownTemplateRoots,
        homes: config.runtimeHomes,
      });
    }
  } catch (err) {
    log.warn('skill sync to runtimes failed', err);
  }

  const memoryWorker = new MemoryWorker({
    store: memory,
    // Settings saved from the UI pick a model; the env var is the headless
    // fallback. Neither = background memory extraction disabled.
    resolveModel: () =>
      resolveMemoryModel(configuredMemoryModel((key) => ctx.db.misc.getSetting(key), config.memoryModel)),
    resolveFamily: (scope) => {
      if (!scope.startsWith('workspace:')) return 'life';
      const workspace = db.workspaces.getWorkspace(scope.slice('workspace:'.length));
      return workspace?.family === 'dev' ? 'dev' : 'life';
    },
    isScopeEnabled: (scope) => {
      if (!scope.startsWith('workspace:')) return true;
      const workspace = db.workspaces.getWorkspace(scope.slice('workspace:'.length));
      if (!workspace) return false;
      return isMemoryEnabled(workspace, db.workspaces.getMemorySettings(workspace.id));
    },
    // [debug] mirror background memory model calls into the live page
    onExtractionCall: (record) => {
      debug.recordMemoryExtraction({
        batchKey: record.batchKey,
        attempt: record.attempt,
        maxAttempts: record.maxAttempts,
        provider: record.provider,
        model: record.model,
        workspaceId: record.workspaceId,
        scope: record.scope,
        sessionId: record.sessionId,
        runId: record.runId,
        sourceIds: record.sourceIds,
        request: record.request,
        completion: record.completion,
        error: record.error,
        durationMs: record.durationMs,
        deterministic: record.deterministic,
        willRetry: record.willRetry,
        failureState: record.failureState,
      });
    },
  });
  ctx.memoryWorker = memoryWorker;
  const effectiveMemoryModel = configuredMemoryModel(
    (key) => ctx.db.misc.getSetting(key),
    config.memoryModel,
  );
  if (effectiveMemoryModel) {
    log.info(`memory: extraction model ${effectiveMemoryModel}`);
  } else {
    log.info('memory: extraction disabled (pick a memory model in Settings → Providers)');
  }

  // Register the execution driver for each runtime (argv and RPC alike) now
  // that the daemon services they depend on exist.
  registerRuntimeDrivers(registry, ctx);

  const scheduler = new Scheduler(ctx);

  // [debug] The store is process-local; this only drops finished runs after
  // the retention window, matching what the live page may show.
  const debugPruneTimer = setInterval(
    () => debug.prune(config.debugKeepMinutes * 60_000),
    60_000,
  );
  debugPruneTimer.unref?.();

  // Optional user-configured retention for permanent 1:1 direct-bot chats.
  // Defer the initial pass until after the server is listening so startup stays fast.
  let directBotInitialPruneTimer: ReturnType<typeof setTimeout> | null = null;
  const directBotPruneTimer = setInterval(
    () => {
      void pruneDirectBotHistory(ctx).catch((err) => {
        log.warn('direct-bot retention pass failed', err);
      });
    },
    6 * 60 * 60_000,
  );
  directBotPruneTimer.unref?.();

  // Publish where we are — but only once the socket is actually accepting, so
  // a client that reads the file can connect to what it names.
  let stopHeartbeat: (() => void) | null = null;
  let stopPeerMonitor: (() => void) | null = null;

  // Until now a signal simply killed the process; now it also retracts the
  // runtime info file so clients stop dialing us. Every event is committed
  // before it reaches a socket, so exiting immediately is safe.
  //
  // Windows has no SIGTERM, so an owning client can ask for this same path over
  // HTTP (`POST /api/system/shutdown`); see `routes/system.ts`.
  let stopping = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info(`${reason} received, shutting down`);
    try {
      scheduler.stop();
      clearInterval(debugPruneTimer);
      if (directBotInitialPruneTimer) clearTimeout(directBotInitialPruneTimer);
      clearInterval(directBotPruneTimer);
      stopPeerMonitor?.();
      await memoryWorker.stop();
      stopHeartbeat?.();
      memory.close();
    } catch (err) {
      log.warn('shutdown cleanup failed', err);
    } finally {
      clearRuntimeInfo(config.dataDir);
      lock.release();
      process.exit(0);
    }
  };

  // Start before listening: a client that connects right after startup should
  // not see a stale "offline" peer while the first probe is still pending.
  stopPeerMonitor = startPeerMonitor(ctx);

  const server = startServer(ctx, { requestShutdown: (reason) => void shutdown(reason) });
  printConnectInfo(config);

  server.once('listening', () => {
    const info = writeRuntimeInfo(config, resolveServerId(db));
    if (info) {
      stopHeartbeat = startHeartbeat(config.dataDir);
      log.info(`runtime info: ${info.listen} (serverId ${info.serverId})`);
    }
    scheduler.start();
    memoryWorker.start();
    directBotInitialPruneTimer = setTimeout(() => {
      directBotInitialPruneTimer = null;
      void pruneDirectBotHistory(ctx).catch((err) => {
        log.warn('direct-bot initial retention pass failed', err);
      });
    }, 5_000);
    directBotInitialPruneTimer.unref?.();
  });

  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  // Windows consoles deliver Ctrl+Break as SIGBREAK. Registering it elsewhere
  // throws ERR_UNKNOWN_SIGNAL, so this must stay platform-gated.
  if (process.platform === 'win32') {
    process.once('SIGBREAK', () => { void shutdown('SIGBREAK'); });
  }

  log.info(`operator token: ${config.token}`);
  log.info(`  (${config.tokenGenerated ? 'generated and persisted at' : 'loaded from'} ${config.tokenPath})`);
  log.info(`permission mode: ${config.permissionMode}`);
}

main().catch((err) => {
  log.error('fatal', err);
  process.exit(1);
});
