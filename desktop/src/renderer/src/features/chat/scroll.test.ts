import { describe, expect, it } from 'vitest';
import { isNearBottom, nextFollowingState, STICK_THRESHOLD_PX } from './scroll';

const base = { scrollHeight: 1000, clientHeight: 800, scrollTop: 200 };
/** The furthest the container can scroll: 1000 - 800. */
const MAX_SCROLL_TOP = base.scrollHeight - base.clientHeight;

describe('isNearBottom', () => {
  it('is true when pinned to the bottom', () => {
    expect(isNearBottom({ ...base, scrollTop: MAX_SCROLL_TOP })).toBe(true);
  });

  it('tolerates sub-pixel slack at the bottom', () => {
    expect(isNearBottom({ ...base, scrollTop: MAX_SCROLL_TOP - STICK_THRESHOLD_PX })).toBe(true);
  });

  it('is false once the user has scrolled away', () => {
    expect(isNearBottom({ ...base, scrollTop: MAX_SCROLL_TOP - STICK_THRESHOLD_PX - 1 })).toBe(false);
    expect(isNearBottom({ ...base, scrollTop: 0 })).toBe(false);
  });

  it('is true when the content fits entirely (nothing to scroll)', () => {
    expect(isNearBottom({ scrollHeight: 500, clientHeight: 800, scrollTop: 0 })).toBe(true);
  });
});

describe('nextFollowingState', () => {
  it('stays following when new content grows scrollHeight without upward scroll', () => {
    expect(
      nextFollowingState({
        wasFollowing: true,
        prevScrollTop: 200,
        metrics: { scrollHeight: 1300, clientHeight: 800, scrollTop: 200 },
      }),
    ).toBe(true);
  });

  it('detaches when the user actively scrolls upward away from the bottom', () => {
    expect(
      nextFollowingState({
        wasFollowing: true,
        prevScrollTop: 200,
        metrics: { scrollHeight: 1000, clientHeight: 800, scrollTop: 100 },
      }),
    ).toBe(false);
  });

  it('re-attaches once a detached user scrolls back near the bottom', () => {
    expect(
      nextFollowingState({
        wasFollowing: false,
        prevScrollTop: 80,
        metrics: { scrollHeight: 1000, clientHeight: 800, scrollTop: 180 },
      }),
    ).toBe(true);
  });
});
