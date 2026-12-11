import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { draftPanelFromIdea, DefinitionDraftError } from '../src/agents/index';
import { Db } from '../src/db/db';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panel-draft-'));
  tempDirs.push(dir);
  const db = new Db(':memory:');
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'ask')!;
  return { db, workspace, ctx: { db } as unknown as AppContext };
}

describe('draftPanelFromIdea', () => {
  it('parses a JSON array into advisors', async () => {
    const h = setup();
    const text = JSON.stringify([
      { name: '产品', summary: '用户价值', instructions: '从用户视角审查。' },
      { name: '架构', summary: '技术实现', instructions: '从架构视角审查。' },
      { name: '风险', summary: '风险边界', instructions: '从风险视角审查。' },
    ]);
    const result = await draftPanelFromIdea(
      h.ctx,
      { workspaceId: h.workspace.id, idea: '加一个计划选择器' },
      {
        resolveModel: async () => ({
          provider: { id: 'fake', complete: async () => ({ text }) },
          model: 'fake',
        }),
      },
    );
    expect(result.advisors.map((advisor) => advisor.name)).toEqual(['产品', '架构', '风险']);
    expect(result.advisors[0]?.instructions).toContain('用户');
  });

  it('tolerates fenced JSON and clamps the requested count', async () => {
    const h = setup();
    const text = `\`\`\`json\n${JSON.stringify([
      { name: 'A', summary: 'a', instructions: 'a' },
      { name: 'B', summary: 'b', instructions: 'b' },
      { name: 'C', summary: 'c', instructions: 'c' },
    ])}\n\`\`\``;
    const result = await draftPanelFromIdea(
      h.ctx,
      { workspaceId: h.workspace.id, idea: 'x', count: 2 },
      {
        resolveModel: async () => ({
          provider: { id: 'fake', complete: async () => ({ text }) },
          model: 'fake',
        }),
      },
    );
    expect(result.advisors).toHaveLength(2);
  });

  it('rejects an empty idea and a non-array response', async () => {
    const h = setup();
    await expect(
      draftPanelFromIdea(h.ctx, { workspaceId: h.workspace.id, idea: '' }),
    ).rejects.toBeInstanceOf(DefinitionDraftError);

    await expect(
      draftPanelFromIdea(
        h.ctx,
        { workspaceId: h.workspace.id, idea: 'x' },
        {
          resolveModel: async () => ({
            provider: { id: 'fake', complete: async () => ({ text: '{"name":"x"}' }) },
            model: 'fake',
          }),
        },
      ),
    ).rejects.toBeInstanceOf(DefinitionDraftError);
  });
});
