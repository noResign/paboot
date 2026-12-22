import fs from 'node:fs';
import path from 'node:path';

import type { Db, WorkspaceRow } from '../db/db.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { log } from '../platform/log.js';
import type { Registry } from '../runtimes/registry.js';
import { LIFE_SPACE_KEY } from '../types/spaces.js';
import { ensureWorkspaceSpaceManager } from '../space-admin/ensure.js';
import { applyWorkspaceTemplate } from './apply.js';
import { readSpaceMarker, seedBuiltinSpace } from './seed.js';
import type { SpaceDefinition } from './types.js';

export interface EnsureBuiltinSpacesOptions {
  dataDir: string;
  /** When present, built-in definitions seed their shipped documents. */
  knowledge?: KnowledgeStore;
  /** When present, template preset Bots can resolve available runtimes. */
  registry?: Registry;
}

/**
 * Prepare and validate the runtime cwd below `<dataDir>/spaces/<key>/`.
 * Lives in the domain layer so `db/repos/` stays free of filesystem policy.
 */
function prepareRuntimeCwd(dataDir: string, definition: SpaceDefinition): string {
  const cwd = path.resolve(dataDir, definition.cwd.path);
  fs.mkdirSync(cwd, { recursive: true });
  const realPath = fs.realpathSync(cwd);
  const baseDir = path.join(dataDir, 'spaces', definition.key);
  fs.mkdirSync(baseDir, { recursive: true });
  const base = fs.realpathSync(baseDir);
  const relative = path.relative(base, realPath);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`space "${definition.key}" cwd escapes its runtime home: ${realPath}`);
  }
  return realPath;
}

/**
 * Ensure every `mode: 'singleton'` built-in space exists, one definition at a
 * time. `mode: 'reusable'` definitions are templates applied on demand and are
 * never auto-instantiated on startup.
 *
 * Also demotes any retired singleton built-in row whose definition no longer
 * ships with the daemon, so it never turns into an undeletable zombie workspace.
 */
export function ensureBuiltinSpaces(
  db: Db,
  definitions: readonly SpaceDefinition[],
  options: EnsureBuiltinSpacesOptions,
): Array<{ workspace: WorkspaceRow }> {
  const singletons = definitions.filter((def) => def.mode !== 'reusable');
  const activeSingletonKeys = new Set(singletons.map((def) => def.key));
  activeSingletonKeys.add(LIFE_SPACE_KEY);

  // Demote retired singleton built-in spaces so users can clean them up.
  for (const existing of db.workspaces.listWorkspaces()) {
    if (existing.builtin_key && !activeSingletonKeys.has(existing.builtin_key)) {
      db.workspaces.demoteRemovedBuiltinSpace(existing.id);
      log.info(`space "${existing.builtin_key}": retired definition demoted to normal workspace`);
    }
  }

  const ensured: Array<{ workspace: WorkspaceRow }> = [];
  for (const definition of singletons) {
    try {
      const realPath = prepareRuntimeCwd(options.dataDir, definition);
      let workspace = db.workspaces.ensureBuiltinWorkspace(definition, { realPath });

      if (options.knowledge && definition.sourceDir) {
        const root = options.knowledge.root(workspace.id);
        const marker = readSpaceMarker(root);
        let seededName = marker?.seededName ?? definition.name;
        // Only migrate a name the user never changed: the marker remembers the
        // definition name applied last.
        if (marker && workspace.name === marker.seededName && workspace.name !== definition.name) {
          db.workspaces.updateWorkspace(workspace.id, { name: definition.name });
          workspace = db.workspaces.getWorkspace(workspace.id) as WorkspaceRow;
          seededName = definition.name;
        }
        if (definition.bots && definition.bots.length > 0) {
          const applied = applyWorkspaceTemplate({
            db,
            knowledge: options.knowledge,
            registry: options.registry,
            definition,
            workspace,
            seededName,
          });
          workspace = applied.workspace;
        } else {
          seedBuiltinSpace({
            knowledge: options.knowledge,
            definition,
            workspaceId: workspace.id,
            cwd: workspace.path,
            seededName,
          });
        }
      }

      ensureWorkspaceSpaceManager(db, workspace);
      ensured.push({ workspace });
    } catch (err) {
      log.warn(`space "${definition.key}": ensure failed`, err);
    }
  }

  // Sync already-bound reusable template workspaces on startup so newly
  // shipped template docs/bots and untouched doc upgrades land automatically,
  // while preserving every user edit and deletion.
  if (options.knowledge) {
    const reusableByKey = new Map(
      definitions
        .filter((def) => def.mode === 'reusable' && def.sourceDir)
        .map((def) => [def.key, def]),
    );
    if (reusableByKey.size > 0) {
      for (const workspace of db.workspaces.listWorkspaces()) {
        if (workspace.builtin_key || !workspace.template_key) continue;
        const definition = reusableByKey.get(workspace.template_key);
        if (!definition) continue;
        try {
          applyWorkspaceTemplate({
            db,
            knowledge: options.knowledge,
            registry: options.registry,
            definition,
            workspace,
          });
        } catch (err) {
          log.warn(`space "${definition.key}": startup sync failed for workspace ${workspace.id}`, err);
        }
      }
    }
  }

  return ensured;
}
