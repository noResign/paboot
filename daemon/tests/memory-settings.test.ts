import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db, type SessionRow, type WorkspaceRow } from '../src/db/db';
import { buildMemoryBrief } from '../src/memory/brief';
import { itemAllowed, resolveReadPolicy } from '../src/memory/read-policy';
import { resolveRunMemoryScope } from '../src/memory/scope-resolver';
import {
  effectiveMemorySettings,
  isMemoryEnabled,
  isMemoryInjectionEnabled,
} from '../src/memory/settings';
import { MemoryStore } from '../src/memory/store/index';
import type { MemoryItem, MemoryShareClass } from '../src/memory/types';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  dirs.push(real);
  return real;
}

function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('memory'));
  stores.push(store);
  const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
  const dev = db.workspaces.createWorkspace({
    name: 'repo',
    path: tmpDir('repo'),
    isDefault: false,
  });
  return { db, store, life, dev };
}

function session(db: Db, workspace: WorkspaceRow): SessionRow {
  return db.sessions.createSession({
    id: `s-${Math.random().toString(16).slice(2)}`,
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
}

function addItem(
  store: MemoryStore,
  scope: `workspace:${string}` | 'user',
  overrides: {
    content?: string;
    topicKey?: string;
    sensitivity?: 'normal' | 'private';
    shareClass?: MemoryShareClass;
  } = {},
): MemoryItem {
  return store.items.upsertItem({
    scope,
    category: scope.startsWith('workspace:dev') ? 'convention' : 'preference',
    topicKey: overrides.topicKey ?? overrides.content ?? 'topic',
    content: overrides.content ?? '偏好简洁回复',
    sensitivity: overrides.sensitivity ?? 'normal',
    ...(scope === 'user' ? { shareClass: overrides.shareClass ?? 'portable' } : {}),
  })!;
}

describe('workspace memory defaults', () => {
  it('defaults both dev and life to disabled until explicitly opted in', () => {
    const { db, life, dev } = setup();
    expect(effectiveMemorySettings(dev, undefined)).toMatchObject({
      enabled: false,
      injectionEnabled: true,
      profileMode: 'off',
      lifeReadable: false,
    });
    expect(effectiveMemorySettings(life, undefined)).toMatchObject({
      enabled: false,
      injectionEnabled: true,
      profileMode: 'portable',
    });
    expect(isMemoryEnabled(dev, undefined)).toBe(false);
    expect(isMemoryEnabled(life, undefined)).toBe(false);
    expect(isMemoryInjectionEnabled(life, undefined)).toBe(false);
    expect(db.workspaces.getMemorySettings(dev.id)).toBeUndefined();
    expect(db.workspaces.getMemorySettings(life.id)).toBeUndefined();
  });

  it('persists switches and supports dev opting into global portable profile', () => {
    const { db, life, dev } = setup();
    db.workspaces.putMemorySettings(dev.id, {
      enabled: true,
      injectionEnabled: true,
      providerOverride: null,
    });
    db.workspaces.updateWorkspaceMemory(dev.id, {
      profileMode: 'portable',
      lifeReadable: true,
    });
    const reloadedDev = db.workspaces.getWorkspace(dev.id)!;
    expect(effectiveMemorySettings(reloadedDev, db.workspaces.getMemorySettings(dev.id))).toMatchObject({
      enabled: true,
      injectionEnabled: true,
      profileMode: 'portable',
      lifeReadable: true,
    });

    db.workspaces.updateWorkspaceMemory(life.id, { profileMode: 'full' });
    expect(effectiveMemorySettings(db.workspaces.getWorkspace(life.id)!, undefined).profileMode).toBe('full');
  });
});

describe('capture scope follows workspace switch', () => {
  it('captures a dev workspace only when enabled', () => {
    const { db, dev } = setup();
    const s = session(db, dev);
    expect(resolveRunMemoryScope(s, dev)).toBeNull();
    db.workspaces.putMemorySettings(dev.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    expect(
      resolveRunMemoryScope(
        s,
        db.workspaces.getWorkspace(dev.id)!,
        null,
        db.workspaces.getMemorySettings(dev.id),
      ),
    ).toMatchObject({
      scope: `workspace:${dev.id}`,
      workspaceId: dev.id,
    });
  });
});

describe('memory read policy', () => {
  it('isolates dev by default, and includes portable user profile only when opted in', () => {
    const { db, store, dev } = setup();
    db.workspaces.putMemorySettings(dev.id, { enabled: true, injectionEnabled: true, providerOverride: null });

    const isolatedPolicy = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(dev.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });
    expect(isolatedPolicy.scopes).toEqual([{ scope: `workspace:${dev.id}`, includePrivate: true }]);
    expect(isolatedPolicy.includesUser).toBe(false);

    // Opt in to portable global profile on dev workspace:
    db.workspaces.updateWorkspaceMemory(dev.id, { profileMode: 'portable' });
    const portablePolicy = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(dev.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });
    expect(portablePolicy.scopes).toEqual([
      { scope: 'user', includePrivate: false },
      { scope: `workspace:${dev.id}`, includePrivate: true },
    ]);
    expect(portablePolicy.includesUser).toBe(true);

    const portableItem = addItem(store, 'user', { content: '代码风格极简', shareClass: 'portable' });
    const lifeOnlyItem = addItem(store, 'user', { content: '周末去露营', shareClass: 'life_only' });
    expect(itemAllowed(portableItem, portablePolicy)).toBe(true);
    expect(itemAllowed(lifeOnlyItem, portablePolicy)).toBe(false);
  });

  it('keeps a disabled workspace readable only through its own scope', () => {
    const { db, life } = setup();
    db.workspaces.putMemorySettings(life.id, { enabled: false, injectionEnabled: true, providerOverride: null });
    const policy = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(life.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });
    expect(policy.scopes).toEqual([{ scope: `workspace:${life.id}`, includePrivate: true }]);
    expect(policy.includesUser).toBe(false);
    expect(policy.profileMode).toBe('off');
  });

  it('filters cross-workspace private items and respects shareClass in life brief', () => {
    const { db, store, life, dev } = setup();
    db.workspaces.putMemorySettings(life.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    db.workspaces.updateWorkspaceMemory(dev.id, { lifeReadable: true });
    db.workspaces.putMemorySettings(dev.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const policy = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(life.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });

    const normalDev = addItem(store, `workspace:${dev.id}`, { content: '项目用 TypeScript strict' });
    const privateDev = addItem(store, `workspace:${dev.id}`, {
      content: '内网测试账号说明',
      sensitivity: 'private',
    });
    const portable = addItem(store, 'user', { content: '习惯中文沟通', shareClass: 'portable' });
    const personal = addItem(store, 'user', { content: '个人家庭信息', shareClass: 'personal' });

    expect(itemAllowed(normalDev, policy)).toBe(true);
    expect(itemAllowed(privateDev, policy)).toBe(false);
    expect(itemAllowed(portable, policy)).toBe(true);
    expect(itemAllowed(personal, policy)).toBe(false);

    const brief = buildMemoryBrief(store, policy)!;
    expect(brief.markdown).toContain('项目用 TypeScript strict');
    expect(brief.markdown).toContain('习惯中文沟通');
    expect(brief.markdown).not.toContain('内网测试账号说明');
    expect(brief.markdown).not.toContain('个人家庭信息');
  });
});
