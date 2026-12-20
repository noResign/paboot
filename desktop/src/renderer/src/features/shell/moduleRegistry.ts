import type { ReactElement } from 'react';
import type { SpaceUiNavItemDto, WorkspaceDto } from '../../../../shared/contract';
import type { ShortcutId } from '../../shortcuts/shortcuts';
import { isIconName, type IconName } from '../../ui/Icon';
import type { SettingsSection } from '../settings/SettingsPage';

export type BuiltinModuleId = 'tasks' | 'todos' | 'cabinet';
export type SpacePageId = `space:${string}`;

/**
 * Active main-area page identifier.
 *
 * `'chat'` and `'settings'` are shell primitives; built-in pluggable modules
 * (`'tasks'`, `'todos'`, `'cabinet'`) and space-contributed views
 * (`'space:<navItem.id>'`) are resolved dynamically from `ShellModuleRegistry`.
 */
export type ShellPage = 'chat' | 'settings' | BuiltinModuleId | SpacePageId;

export interface ShellStartSessionOptions {
  agentId?: string;
  title?: string;
  prompt?: string;
}

/**
 * Capabilities exposed by `AppShell` to every pluggable native module
 * (both built-in global modules and space-scoped enterprise views).
 */
export interface ShellModuleContext {
  connectionId: string | null;
  currentWorkspaceId: string | null;
  currentWorkspace: WorkspaceDto | null;
  workspaces: readonly WorkspaceDto[];
  visibleWorkspaces: readonly WorkspaceDto[];
  taskFilter: { id: string; title: string | null } | null;
  clearTaskFilter(): void;
  switchWorkspace(workspaceId: string): void;
  openSession(sessionId: string): void;
  openSessionInWorkspace(sessionId: string, workspaceId: string): void;
  deleteSession(sessionId: string): Promise<void>;
  openSettings(section?: SettingsSection): void;
  /** Create a session (optionally targeting a Bot and prompt) and navigate to it. */
  startSession(options: ShellStartSessionOptions): Promise<string | null>;
}

interface BaseShellModuleDescriptor {
  label: string;
  icon: IconName;
  order: number;
  onSelect?(ctx: ShellModuleContext): void;
  render(ctx: ShellModuleContext): ReactElement;
}

export interface GlobalShellModuleDescriptor extends BaseShellModuleDescriptor {
  id: BuiltinModuleId;
  /** Always visible in the top global section of `ActivityBar`. */
  scope: 'global';
  /** Built-in keyboard shortcut id from `shortcuts.ts`. */
  shortcut?: ShortcutId;
}

export interface SpaceShellModuleDescriptor extends BaseShellModuleDescriptor {
  /** Stable `viewKey` id referenced by `space.json#ui.navItems[].viewKey`. */
  id: string;
  /** Visible in the space extension section only when bound to the active workspace. */
  scope: 'space';
}

export type ShellModuleDescriptor = GlobalShellModuleDescriptor | SpaceShellModuleDescriptor;

export interface ResolvedSpaceNavItem {
  /** Unique `ShellPage` key for this space item: `space:<navItem.id>`. */
  pageId: SpacePageId;
  navItem: SpaceUiNavItemDto;
  label: string;
  icon: IconName;
  module: ShellModuleDescriptor;
}

const BUILTIN_MODULE_IDS = new Set<string>(['tasks', 'todos', 'cabinet']);

export function resolveIconName(name: string | undefined, fallback: IconName = 'file'): IconName {
  if (name && isIconName(name)) return name;
  return fallback;
}

export function spaceNavPageId(navItemId: string): SpacePageId {
  return `space:${navItemId}`;
}

/**
 * Central pluggable registry for left-rail native views.
 *
 * Built-in features (`tasks`, `todos`, `cabinet`) and private/enterprise
 * space views register through the exact same interface so `ActivityBar` and
 * `AppShell` stay free of feature-specific branches.
 */
export class ShellModuleRegistry {
  private readonly modules = new Map<string, ShellModuleDescriptor>();

  register(descriptor: ShellModuleDescriptor): boolean {
    const id = descriptor.id.trim();
    if (!id) throw new Error('shell module id is required');
    const existing = this.modules.get(id);
    if (descriptor.scope === 'global' && !BUILTIN_MODULE_IDS.has(id)) {
      console.warn(`[shellModules] refused non-builtin global module "${id}"`);
      return false;
    }
    if (existing?.scope === 'global') {
      console.warn(
        `[shellModules] refused module "${id}": cannot overwrite built-in global module`,
      );
      return false;
    }
    if (descriptor.scope === 'space' && BUILTIN_MODULE_IDS.has(id)) {
      console.warn(
        `[shellModules] refused space module "${id}": collides with a built-in global module`,
      );
      return false;
    }
    this.modules.set(
      id,
      descriptor.scope === 'global'
        ? { ...descriptor, id: id as BuiltinModuleId }
        : { ...descriptor, id },
    );
    return true;
  }

  unregister(id: string): void {
    this.modules.delete(id);
  }

  get(id: string): ShellModuleDescriptor | undefined {
    return this.modules.get(id);
  }

  globalModules(): GlobalShellModuleDescriptor[] {
    return [...this.modules.values()]
      .filter((mod): mod is GlobalShellModuleDescriptor => mod.scope === 'global')
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  resolveSpaceNavItems(workspace: WorkspaceDto | null): ResolvedSpaceNavItem[] {
    const rawItems = workspace?.templateMeta?.ui?.navItems;
    if (!rawItems || rawItems.length === 0) return [];
    const resolved: ResolvedSpaceNavItem[] = [];
    const sorted = [...rawItems].sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000));
    for (const navItem of sorted) {
      const module = this.modules.get(navItem.viewKey);
      if (!module) continue;
      resolved.push({
        pageId: spaceNavPageId(navItem.id),
        navItem,
        label: navItem.label || module.label,
        icon: resolveIconName(navItem.icon, module.icon),
        module,
      });
    }
    return resolved;
  }

  resolveActiveModule(
    page: ShellPage,
    workspace: WorkspaceDto | null,
  ): { label: string; module: ShellModuleDescriptor } | null {
    if (page === 'chat' || page === 'settings') return null;
    if (page.startsWith('space:')) {
      const match = this.resolveSpaceNavItems(workspace).find((item) => item.pageId === page);
      return match ? { label: match.label, module: match.module } : null;
    }
    const mod = this.modules.get(page);
    if (!mod || mod.scope !== 'global') return null;
    return { label: mod.label, module: mod };
  }
}

/** Default renderer-wide module registry used by `AppShell`. */
export const shellModules = new ShellModuleRegistry();
