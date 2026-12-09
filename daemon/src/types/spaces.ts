/**
 * Shared shape of a built-in space definition. Lives in the protocol leaf so
 * both `db/` and the `spaces/` domain can use it without a layer cycle.
 */
export interface SpaceDefinition {
  schemaVersion: 1;
  /** Stable identity; regex-validated by the loader, not by the DB. */
  key: string;
  name: string;
  /** Deterministic catalogue order; personal space is 0. */
  order: number;
  /** Behaviour axis: drives context injection and memory policy. */
  family: 'dev' | 'life';
  /**
   * Fixed directory where every session in this space starts. It is always
   * below `<dataDir>/spaces/<key>/`, never inside the installed package.
   * Users add other roots through extra directories.
   */
  cwd: { base: 'dataDir'; path: string };
  /** Content version, applied by the seed stage. */
  version: string;
  /** Hold the default workspace over newly created user workspaces. */
  holdDefault: boolean;
  /** Old display names that may be migrated by `ensure`. */
  legacyNames?: readonly string[];
  /** Internal end seed; v1 only the life definition sets it. */
  end?: { kind: string; name: string; status: string };
  /** Files shipped with the definition, relative to its directory. */
  content?: { workspace?: string; conventions?: string; knowledge?: string };
  /**
   * Shipped commands. Sessions in this space get the directory appended to
   * PATH for the spawned runtime only; system commands always win. Absolute
   * after loading; undefined = the space ships no commands.
   */
  bin?: string;
  /** Absolute definition directory; set by the loader, never by the JSON. */
  sourceDir?: string;
}

export const LIFE_SPACE_KEY = 'life';

/** The personal space is just the first built-in definition. */
export const LIFE_DEFINITION: SpaceDefinition = {
  schemaVersion: 1,
  key: LIFE_SPACE_KEY,
  name: '个人空间',
  order: 0,
  family: 'life',
  cwd: { base: 'dataDir', path: 'spaces/life/workspace' },
  version: '1',
  holdDefault: false,
  legacyNames: ['', '生活'],
  end: { kind: 'life', name: '个人空间', status: 'active' },
};
