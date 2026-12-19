import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import { buildMemoryBrief } from '../src/memory/brief';
import { resolveReadPolicy } from '../src/memory/read-policy';
import { MemoryStore } from '../src/memory/store/index';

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

describe('Memory v2 promotion & cross-workspace portable profile', () => {
  it('promotes a workspace item to user scope and makes portable items opt-in readable from dev', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('promote'));
    stores.push(store);
    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
    const dev = db.workspaces.createWorkspace({
      name: 'backend-repo',
      path: tmpDir('repo'),
    });
    db.workspaces.putMemorySettings(dev.id, {
      enabled: true,
      injectionEnabled: true,
      providerOverride: null,
    });

    const sourceItem = store.items.upsertItem({
      scope: `workspace:${life.id}`,
      category: 'preference',
      topicKey: 'coding-style',
      content: '代码注释保持精简，优先使用早返回减少嵌套',
      keywords: ['代码风格', '早返回'],
    })!;

    const promoted = store.items.promoteItem(sourceItem.id, 'portable')!;
    expect(promoted).toMatchObject({
      scope: 'user',
      authority: 'user_confirmed',
      shareClass: 'portable',
      promotedFrom: sourceItem.id,
    });

    // Dev default (profileMode = 'off'): does NOT see the global portable item.
    const devIsolated = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(dev.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });
    expect(buildMemoryBrief(store, devIsolated)).toBeNull();

    // Once dev opts into `profileMode = 'portable'`, its L1 brief inherits it!
    db.workspaces.updateWorkspaceMemory(dev.id, { profileMode: 'portable' });
    const devOptedIn = resolveReadPolicy({
      workspace: db.workspaces.getWorkspace(dev.id)!,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });
    const brief = buildMemoryBrief(store, devOptedIn)!;
    expect(brief).not.toBeNull();
    expect(brief.markdown).toContain('### 全局个人画像');
    expect(brief.markdown).toContain('优先使用早返回减少嵌套');
  });
});
