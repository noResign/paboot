import type { KnowledgeDocDto, KnowledgeDocumentKind } from '../../../../shared/contract';

export type TopFolderKey = 'conventions' | 'requirements' | 'knowledge' | 'plans';

export interface TopFolderMeta {
  key: TopFolderKey;
  alias: string;
  defaultKind: KnowledgeDocumentKind;
  creatable: boolean;
}

export const TOP_FOLDERS: readonly TopFolderMeta[] = [
  { key: 'conventions', alias: '规范', defaultKind: 'convention', creatable: true },
  { key: 'requirements', alias: '需求', defaultKind: 'requirement', creatable: true },
  { key: 'knowledge', alias: '资料', defaultKind: 'note', creatable: true },
  { key: 'plans', alias: '方案', defaultKind: 'plan', creatable: false },
];

export interface KnowledgeTreeFolder {
  /** Full POSIX folder path, e.g. `conventions` or `knowledge/backend/auth`. */
  path: string;
  /** Segment name, e.g. `conventions` or `auth`. */
  name: string;
  /** Semantic Chinese alias shown next to top-level directories. */
  alias?: string;
  rootDir: TopFolderKey;
  /** Relative subfolder inside `rootDir` (`""` for top-level folders). */
  subFolder: string;
  creatable: boolean;
  defaultKind: KnowledgeDocumentKind;
  folders: KnowledgeTreeFolder[];
  files: KnowledgeDocDto[];
  totalCount: number;
}

export interface KnowledgeTree {
  /** Top-level standalone files such as `WORKSPACE.md`. */
  rootFiles: KnowledgeDocDto[];
  /** Ordered top-level directories (`conventions`, `requirements`, `knowledge`, and `plans` if non-empty). */
  folders: KnowledgeTreeFolder[];
  totalDocs: number;
}

export function basenameOf(posixPath: string): string {
  const index = posixPath.lastIndexOf('/');
  return index >= 0 ? posixPath.slice(index + 1) : posixPath;
}

export function folderOf(posixPath: string): string {
  const index = posixPath.lastIndexOf('/');
  return index >= 0 ? posixPath.slice(0, index) : '';
}

export function topFolderForKind(kind: KnowledgeDocumentKind): TopFolderKey {
  if (kind === 'convention') return 'conventions';
  if (kind === 'requirement') return 'requirements';
  if (kind === 'plan') return 'plans';
  return 'knowledge';
}

export function buildKnowledgeTree(documents: readonly KnowledgeDocDto[]): KnowledgeTree {
  const visible = documents.filter((doc) => doc.reviewStatus !== 'missing');
  const rootFiles: KnowledgeDocDto[] = [];

  const folderByPath = new Map<string, KnowledgeTreeFolder>();
  const topFolders: KnowledgeTreeFolder[] = [];

  for (const meta of TOP_FOLDERS) {
    const node: KnowledgeTreeFolder = {
      path: meta.key,
      name: meta.key,
      alias: meta.alias,
      rootDir: meta.key,
      subFolder: '',
      creatable: meta.creatable,
      defaultKind: meta.defaultKind,
      folders: [],
      files: [],
      totalCount: 0,
    };
    folderByPath.set(meta.key, node);
    topFolders.push(node);
  }

  function ensureFolder(
    rootMeta: TopFolderMeta,
    segments: readonly string[],
  ): KnowledgeTreeFolder {
    let parent = folderByPath.get(rootMeta.key)!;
    const acc: string[] = [];
    for (const seg of segments) {
      acc.push(seg);
      const subFolder = acc.join('/');
      const fullPath = `${rootMeta.key}/${subFolder}`;
      let next = folderByPath.get(fullPath);
      if (!next) {
        next = {
          path: fullPath,
          name: seg,
          rootDir: rootMeta.key,
          subFolder,
          creatable: rootMeta.creatable,
          defaultKind: rootMeta.defaultKind,
          folders: [],
          files: [],
          totalCount: 0,
        };
        folderByPath.set(fullPath, next);
        parent.folders.push(next);
      }
      parent = next;
    }
    return parent;
  }

  const metaByKey = new Map<string, TopFolderMeta>(TOP_FOLDERS.map((item) => [item.key, item]));

  for (const doc of visible) {
    const parts = doc.path.split('/').filter(Boolean);
    if (parts.length <= 1) {
      rootFiles.push(doc);
      continue;
    }
    const rootMeta = metaByKey.get(parts[0]!);
    if (!rootMeta) {
      rootFiles.push(doc);
      continue;
    }
    const dirSegments = parts.slice(1, -1);
    const targetFolder = ensureFolder(rootMeta, dirSegments);
    targetFolder.files.push(doc);
  }

  function finalize(folder: KnowledgeTreeFolder): number {
    folder.folders.sort((a, b) => a.name.localeCompare(b.name));
    folder.files.sort((a, b) => a.path.localeCompare(b.path));
    let count = folder.files.length;
    for (const child of folder.folders) {
      count += finalize(child);
    }
    folder.totalCount = count;
    return count;
  }

  rootFiles.sort((a, b) => {
    if (a.path === 'WORKSPACE.md') return -1;
    if (b.path === 'WORKSPACE.md') return 1;
    return a.path.localeCompare(b.path);
  });

  const folders: KnowledgeTreeFolder[] = [];
  for (const folder of topFolders) {
    const count = finalize(folder);
    if (folder.rootDir === 'plans' && count === 0) continue;
    folders.push(folder);
  }

  return {
    rootFiles,
    folders,
    totalDocs: visible.length,
  };
}
