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
  /** Override the marker's `seededName` (used by singleton spaces so user renames aren't overwritten). */
  seededName?: string;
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
      const namespacedKey = `${definition.key}:${bot.key}`;
      if (existingByTemplateKey.has(namespacedKey) || existingByTemplateKey.has(bot.key)) {
        previouslySeededBots.add(namespacedKey);
        continue;
      }
      if (
        !input.restoreMissingBots &&
        (previouslySeededBots.has(namespacedKey) || previouslySeededBots.has(bot.key))
      ) {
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
          permissionCeiling: bot.permissionCeiling ?? (bot.readOnly ? 'readOnly' : 'bypass'),
          skills: bot.skills ? [...bot.skills] : null,
          templateBotKey: namespacedKey,
          enabled: true,
        });
        existingNames.add(uniqueName.toLowerCase());
        existingByTemplateKey.add(namespacedKey);
        previouslySeededBots.add(namespacedKey);
        seededBots.push(bot.key);
      } catch (err) {
        log.warn(`space template "${definition.key}": failed to seed bot "${bot.key}"`, err);
      }
    }
  }

  const seededBotKeys = [...previouslySeededBots];
  const resolvedSeededName = input.seededName ?? previousMarker?.seededName ?? updated.name;
  let seededDocs: string[] = [];
  if (knowledge && definition.sourceDir && input.seedDocs !== false) {
    const writeRuntimeStubs = Boolean(updated.builtin_key) || updated.is_managed_cwd === 1;
    // Never create a competing WORKSPACE.md in a user git repo that already
    // owns a real CLAUDE.md / AGENTS.md (even on explicit template reset).
    const skipWorkspaceDoc = !writeRuntimeStubs && hasRealRepoInstructions(updated.path);
    seededDocs = seedSpaceDocuments({
      knowledge,
      definition,
      workspaceId: updated.id,
      cwd: updated.path,
      seededName: resolvedSeededName,
      writeRuntimeStubs,
      overwrite: input.overwriteDocs === true,
      skipWorkspaceDoc,
      seededBotKeys,
    });
  } else if (root && seededBots.length > 0) {
    writeSpaceMarker(root, {
      key: definition.key,
      version: definition.version,
      seededName: resolvedSeededName,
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
  // Distinguish "probed and available", "probed and unavailable", and "never
  // probed yet". Builtin is in-process so it stays available unless a probe
  // explicitly marked it unavailable; external CLIs are only chosen when no
  // registry exists (unit tests) or their detection reported `available === true`
  // (or no probe has run on the registry at all).
  const hasAnyProbe =
    registry !== undefined &&
    registry.list().some((item) => registry.detection(item.id) !== undefined);

  const preferences = bot.preferredBackends ?? ['builtin', 'claude', 'codex', 'deepseek'];
  for (const candidate of preferences) {
    const detection = registry?.detection(candidate);
    if (candidate === 'builtin') {
      if (detection?.available !== false) return { kind: 'builtin', runtime: null };
      continue;
    }
    if (!registry || !hasAnyProbe) {
      return { kind: 'runtime', runtime: candidate };
    }
    if (detection?.available === true) {
      return { kind: 'runtime', runtime: candidate };
    }
  }
  return { kind: 'builtin', runtime: null };
}
