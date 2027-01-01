import { useCallback, useEffect, useRef, useState } from 'react';
import { isNearBottom, nextFollowingState } from './scroll';

interface Options {
  /** Changing this resets to "following" — e.g. when the user opens another session. */
  resetKey?: string | null;
  /** Called whenever the container updates, so the caller can add its own deps. */
  signature: string;
  /** Incremented when older messages are prepended at the top; suppresses auto-scroll-to-bottom. */
  prependNonce?: number;
}

export interface StickToBottom {
  ref: React.RefObject<HTMLDivElement | null>;
  /** True while the user is scrolling away from the bottom (fades out after a pause). */
  showJump: boolean;
  jumpToBottom(): void;
  onScroll(): void;
}

/** The affordance is a hint, not a permanent toolbar: hide it once scrolling stops. */
const JUMP_HIDE_MS = 3000;

/**
 * Keeps the transcript pinned to the bottom while a run streams — unless the
 * user has scrolled up, in which case we stop chasing and surface a jump
 * affordance instead.
 *
 * `signature` is a cheap string standing in for "something rendered changed"
 * (message count + the last message's text length); a full deep-compare on
 * every token would defeat the point.
 */
export function useStickToBottom({ resetKey, signature, prependNonce = 0 }: Options): StickToBottom {
  const ref = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const lastScrollTop = useRef(0);
  const lastPrependNonce = useRef(prependNonce);
  const [showJump, setShowJump] = useState(false);
  const hideTimer = useRef<number | null>(null);

  const rafRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const cancelScheduledScroll = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearHideTimer();
      cancelScheduledScroll();
    },
    [clearHideTimer, cancelScheduledScroll],
  );

  const scrollToBottom = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    lastScrollTop.current = element.scrollTop;
  }, []);

  const scheduleScrollToBottom = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (!following.current) return;
      scrollToBottom();
    });
  }, [scrollToBottom]);

  // Opening a different session starts fresh at the bottom.
  useEffect(() => {
    following.current = true;
    lastPrependNonce.current = prependNonce;
    setShowJump(false);
    clearHideTimer();
    cancelScheduledScroll();
    scrollToBottom();
  }, [resetKey, scrollToBottom, clearHideTimer, cancelScheduledScroll]);

  const observerRef = useRef<ResizeObserver | null>(null);
  const observedContentRef = useRef<Element | null>(null);

  // Catch height growth that does not change `signature` (async images,
  // RunTrace expand, status/error rows, or composer resize shrinking clientHeight).
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!following.current) return;
      scheduleScrollToBottom();
    });
    observer.observe(element);
    const content = element.firstElementChild;
    if (content) observer.observe(content);
    observerRef.current = observer;
    observedContentRef.current = content;
    return () => {
      observer.disconnect();
      observerRef.current = null;
      observedContentRef.current = null;
    };
  }, [resetKey, scheduleScrollToBottom]);

  useEffect(() => {
    const element = ref.current;
    const observer = observerRef.current;
    const content = element?.firstElementChild ?? null;
    if (observer && content !== observedContentRef.current) {
      if (observedContentRef.current) observer.unobserve(observedContentRef.current);
      if (content) observer.observe(content);
      observedContentRef.current = content;
    }
    if (prependNonce !== lastPrependNonce.current) {
      lastPrependNonce.current = prependNonce;
      following.current = false;
      cancelScheduledScroll();
      return;
    }
    if (!following.current) return;
    scheduleScrollToBottom();
  }, [signature, prependNonce, scheduleScrollToBottom, cancelScheduledScroll]);

  const onScroll = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const prevScrollTop = lastScrollTop.current;
    lastScrollTop.current = element.scrollTop;
    const nextFollow = nextFollowingState({
      wasFollowing: following.current,
      prevScrollTop,
      metrics: element,
    });
    following.current = nextFollow;
    clearHideTimer();
    if (nextFollow || isNearBottom(element)) {
      setShowJump(false);
      return;
    }
    setShowJump(true);
    // Momentum scrolling emits events continuously, so every event restarts the
    // countdown; only a real pause hides the button.
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setShowJump(false);
    }, JUMP_HIDE_MS);
  }, [clearHideTimer]);

  const jumpToBottom = useCallback(() => {
    following.current = true;
    clearHideTimer();
    setShowJump(false);
    scrollToBottom();
    scheduleScrollToBottom();
  }, [scrollToBottom, scheduleScrollToBottom, clearHideTimer]);

  return { ref, showJump, jumpToBottom, onScroll };
}
