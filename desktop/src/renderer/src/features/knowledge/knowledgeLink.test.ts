import { describe, expect, it } from 'vitest';
import { resolveKnowledgeLink } from './knowledgeLink';

const WS_ID = 'bfaf0cf6-b66a-43ef-9fba-130b7fb8b9a8';
const userWs = { id: WS_ID, path: '/Users/admin/code/app', builtinKey: null };
const lifeWs = { id: 'life-id', path: '/Users/admin/.paboot/spaces/life/workspace', builtinKey: 'life' };

describe('resolveKnowledgeLink', () => {
  it('maps user-workspace knowledge paths in absolute, ~, file:// and line-suffixed forms', () => {
    expect(
      resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/requirements/auth/spec.md`, userWs),
    ).toBe('requirements/auth/spec.md');
    expect(resolveKnowledgeLink(`~/.paboot/workspaces/${WS_ID}/WORKSPACE.md`, userWs)).toBe('WORKSPACE.md');
    expect(
      resolveKnowledgeLink(`file:///Users/admin/.paboot/workspaces/${WS_ID}/conventions/%E5%BC%80%E5%8F%91.md#L3-L9`, userWs),
    ).toBe('conventions/开发.md');
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/plans/p.md:12`, userWs)).toBe('plans/p.md');
    expect(
      resolveKnowledgeLink(`C:\\Users\\admin\\.paboot\\workspaces\\${WS_ID}\\knowledge\\note.md`, userWs),
    ).toBe('knowledge/note.md');
  });

  it('maps repo instruction files at the workspace root but not other repo files', () => {
    expect(resolveKnowledgeLink('/Users/admin/code/app/CLAUDE.md', userWs)).toBe('CLAUDE.md');
    expect(resolveKnowledgeLink('/Users/admin/code/app/AGENTS.md', userWs)).toBe('AGENTS.md');
    expect(resolveKnowledgeLink('/Users/admin/code/app/docs/readme.md', userWs)).toBeNull();
    expect(resolveKnowledgeLink('/Users/admin/code/app/sub/CLAUDE.md', userWs)).toBeNull();
  });

  it('maps any markdown inside a built-in space root, including ~ paths', () => {
    expect(resolveKnowledgeLink('/Users/admin/.paboot/spaces/life/workspace/notes/a.md', lifeWs)).toBe('notes/a.md');
    expect(resolveKnowledgeLink('~/.paboot/spaces/life/workspace/WORKSPACE.md', lifeWs)).toBe('WORKSPACE.md');
  });

  it('rejects other workspaces, traversal, hidden files, non-markdown, relative and web links', () => {
    expect(resolveKnowledgeLink('/Users/admin/.paboot/workspaces/other-id/WORKSPACE.md', userWs)).toBeNull();
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}-x/WORKSPACE.md`, userWs)).toBeNull();
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/../token.md`, userWs)).toBeNull();
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/.paboot-space.json`, userWs)).toBeNull();
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/knowledge/.meta.md`, userWs)).toBeNull();
    expect(resolveKnowledgeLink(`/Users/admin/.paboot/workspaces/${WS_ID}/a.txt`, userWs)).toBeNull();
    expect(resolveKnowledgeLink('requirements/auth/spec.md', userWs)).toBeNull();
    expect(resolveKnowledgeLink('CLAUDE.md', userWs)).toBeNull();
    expect(resolveKnowledgeLink(`https://example.com/workspaces/${WS_ID}/a.md`, userWs)).toBeNull();
  });
});
