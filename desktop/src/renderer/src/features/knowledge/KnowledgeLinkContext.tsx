import { createContext, useContext } from 'react';

/**
 * Lets Markdown rendered anywhere in the shell turn references to the current
 * workspace's knowledge files into in-app links that open `KnowledgePanel`.
 * `null` (no provider, e.g. detached session windows) keeps plain rendering.
 */
export interface KnowledgeLinkHandlers {
  /** Relative knowledge doc path for `raw`, or `null` if it is not a knowledge reference. */
  resolve(raw: string): string | null;
  /** Open the knowledge panel at the given relative path. */
  open(path: string): void;
}

export const KnowledgeLinkContext = createContext<KnowledgeLinkHandlers | null>(null);

export function useKnowledgeLinks(): KnowledgeLinkHandlers | null {
  return useContext(KnowledgeLinkContext);
}
