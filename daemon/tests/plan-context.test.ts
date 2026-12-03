import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import type { SessionRow, WorkspaceRow } from '../src/db/db';
import { renderPlanContext } from '../src/knowledge/plan-context';
import { KnowledgeStore } from '../src/knowledge/store';
import { planContext } from '../src/runs/plan-context';
import { PlanContextSource } from '../src/runtimes/builtin/context/plan';
import type { RuntimeContextCollectContext } from '../src/runtimes/builtin/runtime-context';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plan-context-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makePlan(store: KnowledgeStore, body = '# Ship It\n\nDo it.') {
  return store.createAgentDocument('ws-1', {
    title: 'Ship It',
    body,
    kind: 'plan',
    planMeta: { sourceSessionId: 'sess-1', panelId: null },
  });
}

describe('plan context', () => {
  it('renders the plan path, status, and title for external runtimes', () => {
    const store = new KnowledgeStore(tempDir());
    const plan = makePlan(store);
    const ctx = { knowledge: store } as unknown as AppContext;
    const session = { id: 'sess-1', plan_id: plan.id, runtime: 'claude' } as unknown as SessionRow;
    const workspace = { id: 'ws-1', path: '/tmp/ws' } as unknown as WorkspaceRow;

    const prelude = planContext(ctx, session, workspace, 'claude');
    expect(prelude?.prefix).toContain('<plan ');
    expect(prelude?.prefix).toContain('status="draft"');
    expect(prelude?.prefix).toContain('Ship It');
    expect(prelude?.path).toBe(plan.absolutePath);
    expect(prelude?.planId).toBe(plan.id);

    expect(planContext(ctx, session, workspace, 'builtin')).toBeNull();
    expect(planContext(ctx, session, workspace, 'command')).toBeNull();
    expect(
      planContext(ctx, { ...session, plan_id: null } as unknown as SessionRow, workspace, 'claude'),
    ).toBeNull();
  });

  it('uses a turn-level plan reference when the session has none', () => {
    const store = new KnowledgeStore(tempDir());
    const plan = makePlan(store);
    const ctx = { knowledge: store } as unknown as AppContext;
    const session = { id: 'sess-1', plan_id: null, runtime: 'claude' } as unknown as SessionRow;
    const workspace = { id: 'ws-1', path: '/tmp/ws' } as unknown as WorkspaceRow;

    const prelude = planContext(ctx, session, workspace, 'claude', plan.id);
    expect(prelude?.planId).toBe(plan.id);
    expect(prelude?.prefix).toContain('Ship It');

    // An unknown id degrades to no context instead of failing the run.
    expect(planContext(ctx, session, workspace, 'claude', 'kn_missing')).toBeNull();
  });

  it('never inlines the plan body, even a huge one', () => {
    const store = new KnowledgeStore(tempDir());
    const body = `# Big\n\n${'x'.repeat(40_000)}`;
    const plan = makePlan(store, body);
    const detail = store.get('ws-1', plan.id);

    const rendered = renderPlanContext(detail);
    expect(rendered).not.toContain('xxxx');
    expect(rendered).toContain(detail.absolutePath);
    expect(rendered).toContain('Read');
    expect(rendered.length).toBeLessThan(1_000);
  });

  it('feeds builtin sessions through the context source', () => {
    const store = new KnowledgeStore(tempDir());
    const plan = makePlan(store);
    const source = new PlanContextSource(store);

    const contributions = source.collect({
      session: { planId: plan.id },
      agent: { workspace: { id: 'ws-1', family: 'dev' } },
    } as unknown as RuntimeContextCollectContext);

    expect(contributions).toHaveLength(1);
    expect(contributions[0]?.source).toBe('plan');
    expect(contributions[0]?.content).toContain('Ship It');

    expect(
      source.collect({
        session: {},
        agent: { workspace: { id: 'ws-1', family: 'dev' } },
      } as unknown as RuntimeContextCollectContext),
    ).toEqual([]);
  });
});
