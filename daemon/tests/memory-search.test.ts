import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/memory/store/index';

const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  dirs.push(real);
  return real;
}

describe('MemorySearchRepo v2', () => {
  it('matches item content, keywords/aliases, episodes, and removes archived items', () => {
    const store = new MemoryStore(tmpDir('search'));
    stores.push(store);

    const pet = store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'relationship',
      topicKey: 'pet-dog',
      content: '家里养了一只叫旺财的犬',
      keywords: ['柯基', '宠物狗', '遛狗'],
    })!;
    const ep = store.episodes.upsertEpisode({
      scope: 'workspace:life-1',
      sessionId: 's-1',
      title: '周末出行安排',
      summary: '讨论了世纪公园露营计划',
      handoff: '确认租帐篷时间',
    });

    // Keyword/alias expansion match even when `柯基` is not in `content`:
    const byAlias = store.search.searchMemory({
      scopes: ['workspace:life-1'],
      query: '柯基',
    });
    expect(byAlias.map((hit) => hit.refId)).toContain(pet.id);

    // Category filter restricts to matching item category:
    const filteredOut = store.search.searchMemory({
      scopes: ['workspace:life-1'],
      query: '柯基',
      category: 'identity',
    });
    expect(filteredOut).toEqual([]);

    // Episode handoff match:
    const epHits = store.search.searchMemory({
      scopes: ['workspace:life-1'],
      query: '租帐篷',
    });
    expect(epHits.find((hit) => hit.kind === 'episode')?.refId).toBe(ep.id);

    // Forgetting removes the item from search immediately:
    store.items.forgetItem(pet.id);
    expect(
      store.search.searchMemory({
        scopes: ['workspace:life-1'],
        query: '旺财',
      }),
    ).toEqual([]);
  });
});
