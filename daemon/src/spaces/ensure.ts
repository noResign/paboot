import type { Db, EndRow, WorkspaceRow } from '../db/db.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { log } from '../platform/log.js';
import { readSpaceMarker, seedBuiltinSpace } from './seed.js';
import type { SpaceDefinition } from './types.js';

export interface EnsureBuiltinSpacesOptions {
  dataDir: string;
  /** When present, built-in definitions seed their shipped documents. */
  knowledge?: KnowledgeStore;
}

/**
 * Ensure every built-in space exists, one definition at a time. A broken
 * definition is skipped and logged; it must never stop the daemon from booting
 * or block the other definitions.
 */
export function ensureBuiltinSpaces(
  db: Db,
  definitions: readonly SpaceDefinition[],
  options: EnsureBuiltinSpacesOptions,
): Array<{ workspace: WorkspaceRow; end: EndRow | null }> {
  const ensured: Array<{ workspace: WorkspaceRow; end: EndRow | null }> = [];
  for (const definition of definitions) {
    try {
      const result = db.ends.ensureBuiltinWorkspace(definition, options);
      let workspace = result.workspace;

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
        seedBuiltinSpace({
          knowledge: options.knowledge,
          definition,
          workspaceId: workspace.id,
          cwd: workspace.path,
          seededName,
        });
      }

      ensured.push({ workspace, end: result.end });
    } catch (err) {
      log.warn(`space "${definition.key}": ensure failed`, err);
    }
  }
  return ensured;
}
