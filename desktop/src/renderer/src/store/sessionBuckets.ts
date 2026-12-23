import type { SessionDto } from '../../../shared/contract';

/**
 * Left-rail buckets. Desktop's value is "see who is waiting on me without
 * switching sessions", which a pure `lastActiveAt` sort destroys — a long run
 * finished minutes ago would cover the session that is blocked on an approval.
 * Order is fixed; only the order *within* a bucket is by recency.
 *
 * Only the two **actionable** states get a bucket of their own. Running used to
 * have one as well and it earned nothing: a running row already carries its own
 * marker (pulse dot), so promoting it added no information — it just split
 * "sessions that want nothing from me" into two lists. Older sessions stay in
 * `rest` and are revealed in pages of {@link SESSION_PAGE_SIZE} via an inline
 * "更多" button rather than a separate age-based group.
 */
export type BucketId = 'needsInput' | 'failed' | 'rest';

export interface Bucket {
  id: BucketId;
  label: string;
  sessions: SessionDto[];
}

export const BUCKET_LABELS: Record<BucketId, string> = {
  needsInput: '⚠ 等待我处理',
  failed: '✗ 失败',
  rest: '会话',
};

/** Default number of visible sessions per group. */
export const SESSION_PAGE_SIZE = 7;

/** Number of additional sessions revealed on each "更多" click. */
export const SESSION_LOAD_MORE_STEP = 3;

/** Inactive sessions older than 30 days are omitted beyond the guaranteed first page. */
export const SESSION_HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Cap a recency-sorted session group for display: always keep at least the first
 * {@link SESSION_PAGE_SIZE} items (so older workspaces never look empty), and
 * omit inactive items older than {@link SESSION_HISTORY_WINDOW_MS} from "更多".
 */
export function filterVisibleGroupItems<T extends { id: string; lastActiveAt: number; running?: boolean }>(
  items: readonly T[],
  options: {
    now?: number;
    selectedId?: string | null;
    isExempt?: (item: T) => boolean;
  } = {},
): T[] {
  const cutoff = (options.now ?? Date.now()) - SESSION_HISTORY_WINDOW_MS;
  return items.filter(
    (item, index) =>
      index < SESSION_PAGE_SIZE ||
      item.lastActiveAt >= cutoff ||
      item.running === true ||
      (options.selectedId != null && item.id === options.selectedId) ||
      options.isExempt?.(item) === true,
  );
}

const ORDER: BucketId[] = ['needsInput', 'failed', 'rest'];

export interface BucketInput {
  sessions: SessionDto[];
  /** Session ids with a pending approval this client has seen. */
  needsInput: ReadonlySet<string>;
  /** Session ids whose most recent run failed. */
  failed: ReadonlySet<string>;
}

export function bucketSessions({ sessions, needsInput, failed }: BucketInput): Bucket[] {
  const byBucket = new Map<BucketId, SessionDto[]>(ORDER.map((id) => [id, []]));
  for (const session of sessions) {
    // A session can be running *and* waiting on an approval; "waiting on me"
    // wins, because that is the one the user has to act on.
    const target: BucketId = needsInput.has(session.id)
      ? 'needsInput'
      : failed.has(session.id)
        ? 'failed'
        : 'rest';
    byBucket.get(target)?.push(session);
  }
  return ORDER.map((id) => ({
    id,
    label: BUCKET_LABELS[id],
    sessions: (byBucket.get(id) ?? []).sort((a, b) => b.lastActiveAt - a.lastActiveAt),
  }));
}
