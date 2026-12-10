import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KnowledgeStore } from '../src/knowledge/store';
import { MAX_PLAN_VERSIONS } from '../src/knowledge/versions';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plan-versions-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const store = new KnowledgeStore(tempDir());
  const plan = store.createAgentDocument('ws-1', {
    title: 'Plan',
    body: '# Plan\n\n- [ ] one\n',
    kind: 'plan',
    planMeta: { sourceSessionId: 's1', baseCommit: 'abc1234' },
  });
  return { store, plan };
}

describe('plan versions', () => {
  it('records the initial plan and every content edit, newest first', () => {
    const { store, plan } = setup();
    expect(store.listPlanVersions('ws-1', plan.id)).toHaveLength(1);

    store.update('ws-1', plan.id, { body: '# Plan\n\n- [x] one\n' });
    const versions = store.listPlanVersions('ws-1', plan.id);
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ version: 2, author: 'user' });
    expect(versions[1]).toMatchObject({ version: 1, author: 'agent' });

    const first = store.getPlanVersion('ws-1', plan.id, versions[1]!.id);
    expect(first.body).toContain('- [ ] one');
  });

  it('does not version tag or status-only changes', () => {
    const { store, plan } = setup();
    store.update('ws-1', plan.id, { tags: ['x'] });
    store.setPlanStatus('ws-1', plan.id, 'implementing');
    expect(store.listPlanVersions('ws-1', plan.id)).toHaveLength(1);
  });

  it('reverts by appending a new version with the old body', () => {
    const { store, plan } = setup();
    store.update('ws-1', plan.id, { body: '# Plan\n\n- [x] one\n' });
    const v1 = store.listPlanVersions('ws-1', plan.id)[1]!;
    const reverted = store.revertPlan('ws-1', plan.id, v1.id);
    expect(reverted.body).toContain('- [ ] one');
    const versions = store.listPlanVersions('ws-1', plan.id);
    expect(versions).toHaveLength(3);
    expect(versions[0]!.version).toBe(3);
  });

  it('keeps the newest N unpinned versions and never prunes pinned ones', () => {
    const { store, plan } = setup();
    for (let index = 0; index < MAX_PLAN_VERSIONS + 5; index += 1) {
      store.update('ws-1', plan.id, { body: `# Plan\n\nrevision ${index}\n` });
    }
    let versions = store.listPlanVersions('ws-1', plan.id);
    expect(versions.filter((item) => !item.pinned)).toHaveLength(MAX_PLAN_VERSIONS);

    const pinned = versions[versions.length - 1]!;
    store.pinPlanVersion('ws-1', plan.id, pinned.id);
    for (let index = 0; index < MAX_PLAN_VERSIONS + 2; index += 1) {
      store.update('ws-1', plan.id, { body: `# Plan\n\nfinal ${index}\n` });
    }
    versions = store.listPlanVersions('ws-1', plan.id);
    expect(versions.some((item) => item.id === pinned.id)).toBe(true);
    expect(versions.filter((item) => !item.pinned)).toHaveLength(MAX_PLAN_VERSIONS);
  });

  it('toggles a stage without downgrading verification', () => {
    const { store, plan } = setup();
    const verified = store.verify('ws-1', plan.id, true);
    expect(verified.authority).toBe('curated');
    store.setPlanTaskState('ws-1', plan.id, 0, true);
    const current = store.get('ws-1', plan.id);
    expect(current.body).toContain('- [x] one');
    expect(current.authority).toBe('curated');
    expect(store.listPlanVersions('ws-1', plan.id)[0]).toMatchObject({ author: 'agent' });
  });

  it('records user stage progress without treating it as plan verification', () => {
    const { store, plan } = setup();
    const current = store.get('ws-1', plan.id);
    expect(current.authority).toBe('derived');

    store.setPlanTaskState('ws-1', plan.id, 0, true, 'user');

    const updated = store.get('ws-1', plan.id);
    expect(updated.authority).toBe('derived');
    expect(updated.reviewStatus).toBe('confirmed');
    expect(updated.lastEditedBy).toBe('user');
    expect(store.listPlanVersions('ws-1', plan.id)[0]).toMatchObject({ author: 'user' });
  });
});
