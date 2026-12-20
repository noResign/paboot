import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Express } from 'express';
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

const RESERVED_CAPABILITY_PREFIXES = ['/api/internal', '/api/system', '/api/debug'] as const;

function isAllowedCapabilityRoutePath(value: unknown): boolean {
  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    // Require a concrete sub-segment under `/api/` (reject bare `/api/` so
    // `use('/api/', mw)` cannot intercept every other plugin or core route),
    // and match case-insensitively because Express routing is case-insensitive.
    if (!/^\/api\/[^/?#]+/.test(normalized)) return false;
    if (normalized.includes('..') || /[\r\n\0]/.test(value)) return false;
    for (const prefix of RESERVED_CAPABILITY_PREFIXES) {
      if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return false;
    }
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
 * Build a minimal route registrar backed by an isolated `express.Router()` so
 * space capability modules can only mount routes under `/api/` (excluding
 * `/api/internal/*`, `/api/system/*`, `/api/debug/*`) and cannot inspect or
 * mutate the host Express app (`app._router`, `app.del`, middleware stack).
 */
function guardCapabilityRouter(router: express.Router, moduleId: string): Express {
  const noopRoute: Record<string, (...args: unknown[]) => unknown> = {};
  for (const verb of ROUTE_REGISTER_METHODS) {
    if (verb === 'use') continue;
    noopRoute[verb] = () => noopRoute;
  }

  const guarded: Record<string, unknown> = {
    route(routePath: unknown) {
      if (!isAllowedCapabilityRoutePath(routePath)) {
        log.warn(
          `space capability "${moduleId}": refused route "${describeRoutePath(routePath)}" (must start with /api/ and not target reserved prefixes)`,
        );
        return noopRoute;
      }
      const targetRoute = router.route(routePath as string);
      const wrappedRoute: Record<string, (...args: unknown[]) => unknown> = {};
      for (const verb of ROUTE_REGISTER_METHODS) {
        if (verb === 'use') continue;
        wrappedRoute[verb] = (...args: unknown[]) => {
          const fn = targetRoute[verb as keyof typeof targetRoute] as (...params: unknown[]) => unknown;
          fn.apply(targetRoute, args);
          return wrappedRoute;
        };
      }
      return wrappedRoute;
    },
  };

  for (const methodName of ROUTE_REGISTER_METHODS) {
    guarded[methodName] = (...args: unknown[]) => {
      if (methodName === 'get' && args.length === 1) {
        return undefined;
      }
      const routePath = args[0];
      if (!isAllowedCapabilityRoutePath(routePath)) {
        log.warn(
          `space capability "${moduleId}": refused ${methodName.toUpperCase()} "${describeRoutePath(routePath)}" (must start with /api/ and not target reserved prefixes)`,
        );
        return guarded;
      }
      const fn = router[methodName as keyof express.Router] as (...params: unknown[]) => unknown;
      fn.apply(router, args);
      return guarded;
    };
  }

  return guarded as unknown as Express;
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
      // Give every module its own isolated Router so middleware registered via
      // `use(...)` in one module cannot affect routes owned by another module.
      const router = express.Router();
      try {
        module.registerRoutes(guardCapabilityRouter(router, module.id), ctx);
        app.use(router);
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
  const seen = new Set<unknown>();
  const push = (val: unknown): void => {
    if (Array.isArray(val)) {
      for (const item of val) push(item);
      return;
    }
    if (val !== undefined && !seen.has(val)) {
      seen.add(val);
      candidates.push(val);
    }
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
