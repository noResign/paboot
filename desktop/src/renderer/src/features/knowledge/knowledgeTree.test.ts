import { describe, expect, it } from 'vitest';
import type { KnowledgeDocDto } from '../../../../shared/contract';
import {
  ancestorFolderPaths,
  buildKnowledgeTree,
  findKnowledgeDocByPath,
  normalizeKnowledgePath,
} from './knowledgeTree';

function doc(overrides: Partial<KnowledgeDocDto> & { id: string; path: string; title: string }): KnowledgeDocDto {
  return {
    workspaceId: 'ws-1',
    kind: 'note',
    summary: null,
    tags: [],
    origin: 'user',
    authority: 'curated',
    reviewStatus: 'confirmed',
    contentHash: 'sha256:test',
    updatedAt: 1,
    lastEditedBy: 'user',
    ...overrides,
  };
}

describe('buildKnowledgeTree', () => {
  it('builds a nested folder hierarchy, pins WORKSPACE.md, and drops missing entries', () => {
    const tree = buildKnowledgeTree([
      doc({ id: '1', path: 'conventions/git.md', title: 'Git', kind: 'convention' }),
      doc({ id: '2', path: 'WORKSPACE.md', title: 'Workspace', kind: 'workspace_context' }),
      doc({ id: '3', path: 'knowledge/backend/auth/jwt.md', title: 'JWT', kind: 'tech_doc' }),
      doc({ id: '4', path: 'knowledge/backend/db.md', title: 'DB', kind: 'note' }),
      doc({ id: '5', path: 'knowledge/ghost.md', title: 'Ghost', reviewStatus: 'missing' }),
      doc({ id: '6', path: 'requirements/v2/templates.md', title: 'Templates', kind: 'requirement' }),
    ]);

    expect(tree.totalDocs).toBe(5);
    expect(tree.rootFiles.map((d) => d.path)).toEqual(['WORKSPACE.md']);
    // Empty `plans` folder is omitted until a plan exists.
    expect(tree.folders.map((f) => f.path)).toEqual(['conventions', 'requirements', 'knowledge']);

    const knowledge = tree.folders.find((f) => f.path === 'knowledge')!;
    expect(knowledge.totalCount).toBe(2);
    expect(knowledge.folders).toHaveLength(1);
    const backend = knowledge.folders[0]!;
    expect(backend.path).toBe('knowledge/backend');
    expect(backend.subFolder).toBe('backend');
    expect(backend.files.map((f) => f.title)).toEqual(['DB']);
    expect(backend.folders[0]!.path).toBe('knowledge/backend/auth');
    expect(backend.folders[0]!.subFolder).toBe('backend/auth');
    expect(backend.folders[0]!.files.map((f) => f.title)).toEqual(['JWT']);
  });

  it('includes plans folder when plan documents exist', () => {
    const tree = buildKnowledgeTree([
      doc({ id: 'p1', path: 'plans/launch.md', title: 'Launch', kind: 'plan', planStatus: 'draft' }),
    ]);
    const plans = tree.folders.find((f) => f.path === 'plans');
    expect(plans?.totalCount).toBe(1);
    expect(plans?.creatable).toBe(false);
  });

  it('normalizes initialPath, resolves matching documents, and computes ancestor folders', () => {
    const docs = [
      doc({ id: 'd1', path: 'WORKSPACE.md', title: 'Workspace' }),
      doc({ id: 'd2', path: 'requirements/auth/spec.md', title: 'Auth Spec', kind: 'requirement' }),
    ];
    expect(normalizeKnowledgePath('  ./requirements\\auth\\spec.md ')).toBe('requirements/auth/spec.md');
    expect(normalizeKnowledgePath('/WORKSPACE.md')).toBe('WORKSPACE.md');
    expect(normalizeKnowledgePath('   ')).toBeNull();

    expect(findKnowledgeDocByPath(docs, './requirements/auth/spec.md')?.id).toBe('d2');
    expect(findKnowledgeDocByPath(docs, 'requirements\\auth\\spec.md')?.id).toBe('d2');
    expect(findKnowledgeDocByPath(docs, 'd2')?.id).toBe('d2');
    expect(findKnowledgeDocByPath(docs, 'requirements/missing.md')).toBeNull();

    expect(ancestorFolderPaths('requirements/auth/spec.md')).toEqual(['requirements', 'requirements/auth']);
    expect(ancestorFolderPaths('WORKSPACE.md')).toEqual([]);
  });
});
