import { createAgent, listAgents } from '../agents/index.js';
import type { Db, WorkspaceRow } from '../db/db.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { log } from '../platform/log.js';
import type { Registry } from '../runtimes/registry.js';
import { hasRealRepoInstructions, readSpaceMarker, seedSpaceDocuments, writeSpaceMarker } from './seed.js';
import type { SpaceBotTemplate, SpaceDefinition } from './types.js';

export interface ApplyTemplateInput {
  db: Db;
  knowledge?: KnowledgeStore;
  registry?: Registry;
  definition: SpaceDefinition;
  workspace: WorkspaceRow;
  /** Force overwrite shipped template docs (explicit reset). */
  overwriteDocs?: boolean;
  /** Re-create missing template bots even if they were previously deleted (explicit reset). */
  restoreMissingBots?: boolean;
  /** Skip seeding documents (used when resetting bots only). */
  seedDocs?: boolean;
  /** Skip seeding bots (used when resetting docs only). */
  seedBots?: boolean;
}

export interface ApplyTemplateResult {
  workspace: WorkspaceRow;
  seededDocs: string[];
  seededBots: string[];
}

/**
 * Bind a space template to a workspace and materialize its shipped docs and
 * preset Bots.
 *
 * - Documents land in the workspace's knowledge root (`<dataDir>/workspaces/<id>`
 *   for user workspaces; never pollutes a user git repo with `CLAUDE.md`/`AGENTS.md`).
 * - Preset Bots are all created automatically on first apply, tagged with
 *   `templateBotKey`, and recorded in `.paboot-space.json#seededBotKeys` so user
 *   edits or deletions are respected on subsequent restarts/upgrades.
 */
export function applyWorkspaceTemplate(input: ApplyTemplateInput): ApplyTemplateResult {
  const { db, knowledge, registry, definition, workspace } = input;

  db.workspaces.setWorkspaceTemplate(workspace.id, definition.key, definition.version);
  const updated = db.workspaces.getWorkspace(workspace.id) as WorkspaceRow;

  const root = knowledge?.root(workspace.id);
  const previousMarker = root ? readSpaceMarker(root) : null;
  const previouslySeededBots = new Set<string>(
    previousMarker?.key === definition.key ? (previousMarker.seededBotKeys ?? []) : [],
  );

  const seededBots: string[] = [];
  if (input.seedBots !== false && definition.bots && definition.bots.length > 0) {
    const existingAgents = listAgents(db, workspace.id).filter((agent) => !agent.panelId);
    const existingByTemplateKey = new Set(
      existingAgents.map((agent) => agent.templateBotKey).filter((k): k is string => Boolean(k)),
    );
    const existingNames = new Set(existingAgents.map((agent) => agent.name.toLowerCase()));

    for (const bot of definition.bots) {
      if (existingByTemplateKey.has(bot.key)) {
        previouslySeededBots.add(bot.key);
        continue;
      }
      if (!input.restoreMissingBots && previouslySeededBots.has(bot.key)) {
        // User intentionally deleted this preset bot; never resurrect automatically.
        continue;
      }
      const uniqueName = allocateBotName(bot.name, existingNames);
      const backend = resolveBotBackend(bot, registry);
      try {
        createAgent(db, updated, {
          workspaceId: updated.id,
          name: uniqueName,
          summary: bot.summary,
          avatar: bot.avatar ?? null,
          kind: backend.kind,
          runtime: backend.runtime,
          instructions: bot.instructions,
          readOnly: bot.readOnly === true,
          permissionCeiling: bot.permissionCeiling ?? (bot.readOnly ? 'ask' : 'acceptEdits'),
          skills: bot.skills ? [...bot.skills] : null,
          templateBotKey: bot.key,
          enabled: true,
        });
        existingNames.add(uniqueName.toLowerCase());
        existingByTemplateKey.add(bot.key);
        previouslySeededBots.add(bot.key);
        seededBots.push(bot.key);
      } catch (err) {
        log.warn(`space template "${definition.key}": failed to seed bot "${bot.key}"`, err);
      }
    }
  }

  const seededBotKeys = [...previouslySeededBots];
  let seededDocs: string[] = [];
  if (knowledge && definition.sourceDir && input.seedDocs !== false) {
    const writeRuntimeStubs = Boolean(updated.builtin_key) || updated.is_managed_cwd === 1;
    const skipWorkspaceDoc =
      !writeRuntimeStubs && input.overwriteDocs !== true && hasRealRepoInstructions(updated.path);
    seededDocs = seedSpaceDocuments({
      knowledge,
      definition,
      workspaceId: updated.id,
      cwd: updated.path,
      seededName: updated.name,
      writeRuntimeStubs,
      overwrite: input.overwriteDocs === true,
      skipWorkspaceDoc,
      seededBotKeys,
    });
  } else if (root && seededBots.length > 0) {
    writeSpaceMarker(root, {
      key: definition.key,
      version: definition.version,
      seededName: previousMarker?.seededName ?? updated.name,
      ...(previousMarker?.fileHashes ? { fileHashes: previousMarker.fileHashes } : {}),
      seededBotKeys,
    });
  }

  return {
    workspace: db.workspaces.getWorkspace(workspace.id) as WorkspaceRow,
    seededDocs,
    seededBots,
  };
}

/**
 * Unbind a reusable template from a workspace. Stops mounting the template's
 * live skills / bin / UI metadata while preserving already-seeded Bots and docs.
 */
export function unbindWorkspaceTemplate(db: Db, workspace: WorkspaceRow): WorkspaceRow {
  db.workspaces.setWorkspaceTemplate(workspace.id, null, null);
  return db.workspaces.getWorkspace(workspace.id) as WorkspaceRow;
}

function allocateBotName(base: string, takenLower: ReadonlySet<string>): string {
  const clean = base.trim() || 'Bot';
  if (!takenLower.has(clean.toLowerCase())) return clean;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${clean} ${i}`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${clean} ${Date.now()}`;
}

function resolveBotBackend(
  bot: SpaceBotTemplate,
  registry: Registry | undefined,
): { kind: 'builtin' | 'runtime'; runtime: string | null } {
  const available = registry
    ? new Set(
        registry
          .list()
          .filter((item) => registry.detection(item.id)?.available === true)
          .map((item) => item.id),
      )
    : null;
  const effectiveAvailable = available && available.size > 0 ? available : null;

  const preferences = bot.preferredBackends ?? ['builtin', 'claude', 'codex', 'deepseek'];
  for (const candidate of preferences) {
    if (candidate === 'builtin') {
      if (!effectiveAvailable || effectiveAvailable.has('builtin')) return { kind: 'builtin', runtime: null };
      continue;
    }
    if (!effectiveAvailable || effectiveAvailable.has(candidate)) {
      return { kind: 'runtime', runtime: candidate };
    }
  }
  return { kind: 'builtin', runtime: null };
}
