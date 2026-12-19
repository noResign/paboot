/**
 * Shared shape of a space template / built-in space definition. Lives in the
 * protocol leaf so both `db/` and the `spaces/` domain can use it without a
 * layer cycle.
 */

export type SpaceInstantiationMode = 'singleton' | 'reusable';

export interface SpaceUiQuickAction {
  id: string;
  label: string;
  description?: string;
  /** Optional template bot key to @mention / target when triggered. */
  botKey?: string;
  prompt: string;
}

export interface SpaceUiNavItem {
  /** Stable navigation item id within the space, e.g. `requirements`. */
  id: string;
  /** Display label / tooltip in the left activity rail. */
  label: string;
  /** Optional icon key mapped by clients (e.g. `file`, `layers`, `cabinet`, `sliders`, `clock`, `zap`, `folder`). */
  icon?: string;
  /** Sort order within the space section (ascending; defaults to declaration order). */
  order?: number;
  /** Native client view key registered in `ShellModuleRegistry`, e.g. `corp-requirements`. */
  viewKey: string;
}

export interface SpaceUiManifest {
  icon?: string;
  accent?: string;
  tagline?: string;
  /** Ordered overview modules to show, e.g. ['overview-doc', 'bots', 'directories', 'knowledge', 'memory', 'recent']. */
  modules?: readonly string[];
  /** Optional specialized UI profile key; clients without it fall back to `modules`. */
  uiProfile?: string;
  /** Quick-start prompts displayed on the workspace overview. */
  quickActions?: readonly SpaceUiQuickAction[];
  /** Native left-rail navigation views contributed by this space. */
  navItems?: readonly SpaceUiNavItem[];
}

export type SpaceMcpServerSpec =
  | {
      name: string;
      transport: 'stdio';
      command: string;
      args?: readonly string[];
      env?: Readonly<Record<string, string>>;
    }
  | {
      name: string;
      transport: 'http' | 'sse';
      url: string;
      headers?: Readonly<Record<string, string>>;
    };

export interface SpaceBotTemplate {
  /** Stable key within the template, used for idempotent seeding & reset. */
  key: string;
  name: string;
  summary: string;
  avatar?: string | null;
  instructions: string;
  readOnly?: boolean;
  permissionCeiling?: 'ask' | 'acceptEdits' | 'bypass';
  /** Preferred backends in priority order, e.g. ['builtin', 'claude', 'codex']. */
  preferredBackends?: readonly string[];
  skills?: readonly string[] | null;
}

export interface SpaceDefinition {
  schemaVersion: 1;
  /** Stable identity; regex-validated by the loader, not by the DB. */
  key: string;
  name: string;
  description?: string;
  /**
   * `singleton`: managed built-in space auto-ensured on startup (e.g. `life`),
   * undeletable and fixed under `<dataDir>/spaces/<key>/`.
   * `reusable`: space template that can be applied to 0..N user workspaces.
   */
  mode: SpaceInstantiationMode;
  /** Deterministic catalogue order; personal space is 0. */
  order: number;
  /** Behaviour axis: drives context injection and memory policy. */
  family: 'dev' | 'life';
  /**
   * For `singleton` spaces: fixed directory where every session starts below
   * `<dataDir>/spaces/<key>/`. Unused for `reusable` templates whose instances
   * bind to user-chosen or per-workspace managed directories.
   */
  cwd: { base: 'dataDir'; path: string };
  /** Content version, applied by the seed/apply stage. */
  version: string;
  /** Hold the default workspace over newly created user workspaces (singleton only). */
  holdDefault: boolean;
  /** Old display names that may be migrated by `ensure`. */
  legacyNames?: readonly string[];
  /** Files shipped with the definition, relative to its directory. */
  content?: { workspace?: string; conventions?: string; knowledge?: string };
  /**
   * Shipped read-only skills directory (`<template>/skills/<id>/SKILL.md`).
   * Mounted dynamically in `skillRootsFor` without copying into user repos.
   */
  skillsDir?: string;
  /**
   * Shipped commands. Sessions in workspaces bound to this template get the
   * directory appended to PATH for the spawned runtime only; system commands
   * always win. Absolute after loading; undefined = ships no commands.
   */
  bin?: string;
  /** Preset Bots seeded automatically when the template is applied. */
  bots?: readonly SpaceBotTemplate[];
  /** Space-scoped MCP servers mounted dynamically into runs for workspaces bound to this space. */
  mcpServers?: readonly SpaceMcpServerSpec[];
  /** Declarative UI metadata and optional custom profile hint. */
  ui?: SpaceUiManifest;
  /** Absolute definition directory; set by the loader, never by the JSON. */
  sourceDir?: string;
}

export type SpaceTemplate = SpaceDefinition;

export const LIFE_SPACE_KEY = 'life';

/** Fallback definition used only when the bundled `spaces/life/space.json` is unavailable. */
export const LIFE_DEFINITION: SpaceDefinition = {
  schemaVersion: 1,
  key: LIFE_SPACE_KEY,
  name: '个人空间',
  description: '保存跨项目的偏好、计划、资料和长期上下文的个人空间。',
  mode: 'singleton',
  order: 0,
  family: 'life',
  cwd: { base: 'dataDir', path: 'spaces/life/workspace' },
  version: '1.0.0',
  holdDefault: false,
  legacyNames: ['', '生活'],
};
