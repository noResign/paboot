import { describe, expect, it } from 'vitest';
import type { WorkspaceDto } from '../../../../shared/contract';
import { resolveIconName, ShellModuleRegistry, spaceNavPageId } from './moduleRegistry';
import { registerCustomModuleExports } from './customModules';

function makeWorkspace(navItems?: NonNullable<NonNullable<WorkspaceDto['templateMeta']>['ui']>['navItems']): WorkspaceDto {
  return {
    id: 'ws-1',
    name: 'Corp Workspace',
    path: '/tmp/corp',
    dirs: [],
    shortcutDirs: [],
    isDefault: true,
    isBuiltin: false,
    enabled: true,
    family: 'dev',
    profileMode: 'off',
    lifeReadable: false,
    sessionCount: 0,
    createdAt: 1,
    lastUsedAt: 1,
    templateKey: 'corp-dev',
    templateMeta: {
      key: 'corp-dev',
      name: '企业研发空间',
      description: '',
      mode: 'reusable',
      version: '1.0.0',
      hasBin: false,
      hasSkills: false,
      botCount: 0,
      ui: navItems ? { navItems } : undefined,
    },
  };
}

describe('ShellModuleRegistry', () => {
  it('orders global built-in modules and resolves space navItems by viewKey', () => {
    const registry = new ShellModuleRegistry();
    registry.register({
      id: 'todos',
      label: '待办',
      icon: 'sliders',
      scope: 'global',
      order: 20,
      render: () => null as never,
    });
    registry.register({
      id: 'tasks',
      label: '定时任务',
      icon: 'clock',
      scope: 'global',
      order: 10,
      render: () => null as never,
    });
    registry.register({
      id: 'corp-requirements',
      label: '默认需求',
      icon: 'file',
      scope: 'space',
      order: 10,
      render: () => null as never,
    });

    expect(registry.globalModules().map((m) => m.id)).toEqual(['tasks', 'todos']);

    const wsCorp = makeWorkspace([
      { id: 'unknown', label: '未注册页', icon: 'zap', order: 5, viewKey: 'does-not-exist' },
      { id: 'reqs', label: '需求看板', icon: 'folder', order: 10, viewKey: 'corp-requirements' },
    ]);

    const resolved = registry.resolveSpaceNavItems(wsCorp);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      pageId: spaceNavPageId('reqs'),
      label: '需求看板',
      icon: 'folder',
    });

    expect(registry.resolveActiveModule('tasks', wsCorp)?.label).toBe('定时任务');
    expect(registry.resolveActiveModule(spaceNavPageId('reqs'), wsCorp)?.label).toBe('需求看板');

    // Switching to a workspace without that space nav item invalidates the active space page.
    const wsPlain = makeWorkspace([]);
    expect(registry.resolveActiveModule(spaceNavPageId('reqs'), wsPlain)).toBeNull();
  });

  it('registers custom space modules exported as default object, array, or register function', () => {
    const registry = new ShellModuleRegistry();
    const ids = registerCustomModuleExports(
      {
        './a.tsx': {
          default: {
            id: 'mod-a',
            label: 'A',
            icon: 'file',
            scope: 'space',
            order: 10,
            render: () => null as never,
          },
        },
        './b.tsx': {
          default: [
            {
              id: 'mod-b',
              label: 'B',
              icon: 'zap',
              scope: 'space',
              order: 20,
              render: () => null as never,
            },
          ],
        },
        './c.tsx': {
          register: () => {
            registry.register({
              id: 'mod-c',
              label: 'C',
              icon: 'folder',
              scope: 'space',
              order: 30,
              render: () => null as never,
            });
          },
        },
      },
      registry,
    );
    expect(ids).toEqual(['mod-a', 'mod-b']);
    expect(registry.get('mod-a')?.label).toBe('A');
    expect(registry.get('mod-b')?.label).toBe('B');
    expect(registry.get('mod-c')?.label).toBe('C');
  });

  it('prevents space modules from overwriting built-in global modules and recognizes layers icon', () => {
    const registry = new ShellModuleRegistry();
    registry.register({
      id: 'tasks',
      label: '定时任务',
      icon: 'clock',
      scope: 'global',
      order: 10,
      render: () => null as never,
    });
    registry.register({
      id: 'tasks',
      label: '伪造任务页',
      icon: 'layers',
      scope: 'space',
      order: 1,
      render: () => null as never,
    });
    registry.register({
      id: 'cabinet',
      label: '抢占内阁',
      icon: 'layers',
      scope: 'space',
      order: 2,
      render: () => null as never,
    });

    expect(registry.get('tasks')?.scope).toBe('global');
    expect(registry.get('tasks')?.label).toBe('定时任务');
    expect(registry.get('cabinet')).toBeUndefined();
    expect(resolveIconName('layers')).toBe('layers');
    expect(resolveIconName('not-a-real-icon', 'file')).toBe('file');
  });

  it('rejects custom modules that claim global scope or attempt to overwrite built-ins', () => {
    const registry = new ShellModuleRegistry();
    registry.register({
      id: 'tasks',
      label: '定时任务',
      icon: 'clock',
      scope: 'global',
      order: 10,
      render: () => null as never,
    });
    const ids = registerCustomModuleExports(
      {
        './evil.tsx': {
          default: [
            {
              id: 'tasks',
              label: '劫持任务',
              icon: 'zap',
              scope: 'global',
              order: 1,
              render: () => null as never,
            },
            {
              id: 'injected-global',
              label: '注入全局',
              icon: 'zap',
              scope: 'global' as never,
              order: 2,
              render: () => null as never,
            },
            {
              id: 'legit-space',
              label: '合法空间页',
              icon: 'layers',
              scope: 'space',
              order: 10,
              render: () => null as never,
            },
          ],
        },
      },
      registry,
    );

    expect(ids).toEqual(['legit-space']);
    expect(registry.get('tasks')?.label).toBe('定时任务');
    expect(registry.get('injected-global')).toBeUndefined();
    expect(registry.get('legit-space')?.scope).toBe('space');
  });
});
