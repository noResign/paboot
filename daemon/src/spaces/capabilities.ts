import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Express } from 'express';
import type { AppContext } from '../app/context.js';
import type { SemanticContextBlock } from '../context/semantic.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { log } from '../platform/log.js';
import type { ToolServerSpec } from '../runtimes/types.js';
import { isInside, realOrNull } from '../skills/fs-safety.js';
import type { SpaceDefinition } from './types.js';

export interface SpaceCapabilityContextInput {
  ctx: AppContext;
  session: SessionRow;
  workspace: WorkspaceRow;
  templateKey: string | null;
}

export interface SpaceCapabilityToolInput {
  ctx: AppContext;
  runId: string;
  runtime: string;
  sessionId: string;
  workspace: WorkspaceRow;
  templateKey: string | null;
}

/**
 * Pluggable backend capability module for a space (or global feature).
 *
 * A module can expose:
 * - Authenticated Express routes (`registerRoutes`) so native UI views can
 *   read and mutate domain state;
 * - Per-run MCP servers (`toolServers`) so every runtime (Claude / Codex /
 *   DeepSeek / Builtin) can actively query and invoke the module's capabilities;
 * - Semantic context blocks (`contextBlocks`) so relevant pointers/summaries
 *   are automatically injected into every run.
 */
export interface SpaceCapabilityModule {
  /** Stable unique module id, e.g. `corp-requirements`. */
  id: string;
  /**
   * Space keys this capability applies to. Omit or include `'*'` to apply to
   * every workspace regardless of template binding.
   */
  spaceKeys?: readonly string[];
  registerRoutes?: (app: Express, ctx: AppContext) => void;
  toolServers?: (input: SpaceCapabilityToolInput) => readonly ToolServerSpec[];
  contextBlocks?: (input: SpaceCapabilityContextInput) => readonly SemanticContextBlock[];
}

function matchesSpace(module: SpaceCapabilityModule, templateKey: string | null): boolean {
  if (!module.spaceKeys || module.spaceKeys.length === 0) return true;
  if (module.spaceKeys.includes('*')) return true;
  return Boolean(templateKey && module.spaceKeys.includes(templateKey));
}

const ROUTE_REGISTER_METHODS = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
  'all',
  'use',
]);

function isAllowedCapabilityRoutePath(value: unknown): boolean {
  if (typeof value === 'string') {
    if (!value.startsWith('/api/') && value !== '/api') return false;
    if (value.includes('..') || /[\r\n\0]/.test(value)) return false;
    return true;
  }
  if (Array.isArray(value) && value.length > 0) {
    return value.every((entry) => typeof entry === 'string' && isAllowedCapabilityRoutePath(entry));
  }
  return false;
}

function describeRoutePath(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return JSON.stringify(value);
  return typeof value === 'function' ? '<middleware without path>' : String(value);
}

/**
 * Wrap `Express` so space capability modules can only mount routes under
 * `/api/`, where `requireAuth` and `requireRolePolicy` are enforced by the
 * daemon server. Unauthenticated top-level mounts are logged and skipped.
 */
function guardCapabilityApp(app: Express, moduleId: string): Express {
  const noopRoute = new Proxy(
    {},
    {
      get() {
        return () => noopRoute;
      },
    },
  );

  return new Proxy(app, {
    get(target, prop, receiver) {
      if (prop === 'route') {
        return (routePath: unknown) => {
          if (!isAllowedCapabilityRoutePath(routePath)) {
            log.warn(
              `space capability "${moduleId}": refused route "${describeRoutePath(routePath)}" (must start with /api/)`,
            );
            return noopRoute;
          }
          return target.route(routePath as string);
        };
      }
      if (typeof prop === 'string' && ROUTE_REGISTER_METHODS.has(prop)) {
        return (...args: unknown[]) => {
          // Preserve Express's 1-argument `app.get('setting')` getter.
          if (prop === 'get' && args.length === 1) {
            return target.get(args[0] as string);
          }
          const routePath = args[0];
          if (!isAllowedCapabilityRoutePath(routePath)) {
            log.warn(
              `space capability "${moduleId}": refused ${prop.toUpperCase()} "${describeRoutePath(routePath)}" (must start with /api/)`,
            );
            return receiver;
          }
          const method = target[prop as keyof Express] as (...params: unknown[]) => unknown;
          return method.apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export class SpaceCapabilityRegistry {
  private readonly modules = new Map<string, SpaceCapabilityModule>();

  register(module: SpaceCapabilityModule): void {
    const id = module.id.trim();
    if (!id) throw new Error('space capability module id is required');
    if (this.modules.has(id)) {
      throw new Error(`space capability module already registered: ${id}`);
    }
    this.modules.set(id, module);
  }

  list(): SpaceCapabilityModule[] {
    return [...this.modules.values()];
  }

  registerAllRoutes(app: Express, ctx: AppContext): void {
    for (const module of this.modules.values()) {
      if (!module.registerRoutes) continue;
      try {
        module.registerRoutes(guardCapabilityApp(app, module.id), ctx);
      } catch (err) {
        log.warn(`space capability "${module.id}": route registration failed`, err);
      }
    }
  }

  collectToolServers(input: SpaceCapabilityToolInput): ToolServerSpec[] {
    const out: ToolServerSpec[] = [];
    for (const module of this.modules.values()) {
      if (!module.toolServers || !matchesSpace(module, input.templateKey)) continue;
      try {
        out.push(...module.toolServers(input));
      } catch (err) {
        log.warn(`space capability "${module.id}": toolServers failed`, err);
      }
    }
    return out;
  }

  collectContextBlocks(input: SpaceCapabilityContextInput): SemanticContextBlock[] {
    const out: SemanticContextBlock[] = [];
    for (const module of this.modules.values()) {
      if (!module.contextBlocks || !matchesSpace(module, input.templateKey)) continue;
      try {
        out.push(...module.contextBlocks(input));
      } catch (err) {
        log.warn(`space capability "${module.id}": contextBlocks failed`, err);
      }
    }
    return out;
  }
}

const CAPABILITY_ENTRY_FILES = ['capability.mjs', 'capability.js'] as const;

function isCapabilityModule(value: unknown): value is SpaceCapabilityModule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec['id'] === 'string' && rec['id'].trim().length > 0;
}

function extractCapabilityModules(loaded: Record<string, unknown>): SpaceCapabilityModule[] {
  const candidates: unknown[] = [];
  const push = (val: unknown): void => {
    if (Array.isArray(val)) candidates.push(...val);
    else if (val !== undefined) candidates.push(val);
  };
  push(loaded['default']);
  push(loaded['capability']);
  push(loaded['capabilities']);
  return candidates.filter(isCapabilityModule);
}

/**
 * Auto-load optional `<spaceDir>/capability.mjs` (or `capability.js`) for every
 * discovered space definition so custom spaces can register HTTP routes,
 * semantic context blocks, and dynamic MCP servers without modifying or
 * rebuilding daemon source code.
 *
 * Containment: the entry file must resolve inside `definition.sourceDir`.
 * Scoping: a loaded module that omits `spaceKeys` is automatically scoped to
 * `[definition.key]` so it cannot leak into unrelated workspaces.
 */
export async function loadSpaceCapabilities(
  definitions: readonly SpaceDefinition[],
  registry: SpaceCapabilityRegistry,
): Promise<string[]> {
  const registeredIds: string[] = [];
  for (const definition of definitions) {
    const sourceDir = definition.sourceDir;
    if (!sourceDir) continue;
    const realRoot = realOrNull(sourceDir);
    if (!realRoot) continue;

    let entryPath: string | null = null;
    for (const fileName of CAPABILITY_ENTRY_FILES) {
      const candidate = path.join(realRoot, fileName);
      if (!fs.existsSync(candidate)) continue;
      const realEntry = realOrNull(candidate);
      if (!realEntry || !isInside(realRoot, realEntry)) {
        log.warn(`space "${definition.key}": skipping capability entry escaping space dir: ${fileName}`);
        continue;
      }
      try {
        if (fs.statSync(realEntry).isFile()) {
          entryPath = realEntry;
          break;
        }
      } catch {
        continue;
      }
    }
    if (!entryPath) continue;

    try {
      const imported = (await import(pathToFileURL(entryPath).href)) as Record<string, unknown>;
      const modules = extractCapabilityModules(imported);
      let loadedCount = 0;
      for (const rawModule of modules) {
        const scoped: SpaceCapabilityModule =
          rawModule.spaceKeys && rawModule.spaceKeys.length > 0
            ? rawModule
            : { ...rawModule, spaceKeys: [definition.key] };
        try {
          registry.register(scoped);
          registeredIds.push(scoped.id);
          loadedCount += 1;
        } catch (err) {
          log.warn(
            `space "${definition.key}": skipping capability module "${scoped.id}" from ${path.basename(entryPath)}`,
            err,
          );
        }
      }
      if (loadedCount > 0) {
        log.info(
          `space "${definition.key}": loaded ${loadedCount} capability module(s) from ${path.basename(entryPath)}`,
        );
      }
    } catch (err) {
      log.warn(`space "${definition.key}": failed to load ${path.basename(entryPath)}`, err);
    }
  }
  return registeredIds;
}
