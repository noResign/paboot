import { createContext, useContext } from 'react';
import type { WorkspaceFileLink } from './knowledgeLink';

/**
 * Lets Markdown rendered anywhere in the shell turn references to the current
 * workspace's knowledge files or code/doc files into in-app links that open
 * `KnowledgePanel` or the right-hand `ChatAside` file viewer.
 * `null` (no provider, e.g. detached session windows) keeps plain rendering.
 */
export interface KnowledgeLinkHandlers {
  /** Relative knowledge doc path for `raw`, or `null` if it is not a knowledge reference. */
  resolve(raw: string): string | null;
  /** Open the knowledge panel at the given relative path. */
  open(path: string): void;
  /** Workspace file target for `raw`, or `null` if it is not inside the current workspace. */
  resolveFile?(raw: string): WorkspaceFileLink | null;
  /** Open the right-hand file viewer at the given workspace file (and optional line range). */
  openFile?(target: WorkspaceFileLink): void;
}

export const KnowledgeLinkContext = createContext<KnowledgeLinkHandlers | null>(null);

export function useKnowledgeLinks(): KnowledgeLinkHandlers | null {
  return useContext(KnowledgeLinkContext);
}
