import fs from 'node:fs';

import type { SpaceDefinition } from './types.js';

/**
 * Built-in definitions loaded once at startup, keyed by `workspaces.builtin_key`.
 *
 * The composition root builds it after loading `spaces/`; run and route code
 * look up a workspace's shipped assets through it instead of re-reading disk.
 */
export class SpaceRegistry {
  private readonly byKey = new Map<string, SpaceDefinition>();

  constructor(definitions: readonly SpaceDefinition[]) {
    for (const definition of definitions) this.byKey.set(definition.key, definition);
  }

  list(): SpaceDefinition[] {
    return [...this.byKey.values()];
  }

  get(key: string | null | undefined): SpaceDefinition | undefined {
    return key ? this.byKey.get(key) : undefined;
  }

  /** The space's shipped command directory, or null when absent/unusable. */
  binFor(builtinKey: string | null | undefined): string | null {
    const bin = this.get(builtinKey)?.bin;
    if (!bin) return null;
    try {
      return fs.statSync(bin).isDirectory() ? bin : null;
    } catch {
      return null;
    }
  }
}
