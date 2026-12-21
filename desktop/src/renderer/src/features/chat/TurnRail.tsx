import { useEffect, useRef, useState } from 'react';
import { formatMessageTime } from '../../../../shared/format';
import { findActiveTurnId, type TurnRailItem } from './turnRailModel';

interface HoverState {
  item: TurnRailItem;
  /** Vertical anchor inside `.chat-scroll-wrap` (px from top). */
  top: number;
}

const CARD_ESTIMATED_HEIGHT = 148;
const CARD_EDGE_MARGIN = 12;
/** Height budget the dots try to fit into before the rail scrolls internally. */
const RAIL_FIT_HEIGHT = 400;
const BASE_PITCH = 13;
const MIN_PITCH = 4;

/**
 * Left-margin conversation turn minimap: one dot per user turn with a hover
 * preview card (prompt + Bot reply excerpt + ordinal + timestamp) and click-to-jump.
 */
export function TurnRail({
  turns,
  scrollRef,
  onJump,
}: {
  turns: readonly TurnRailItem[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onJump(target: { navId: string; messageId: string }): void;
}) {
  const [activeId, setActiveId] = useState<string | null>(() =>
    turns.length > 0 ? turns[turns.length - 1]!.id : null,
  );
  const [hovered, setHovered] = useState<HoverState | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || turns.length < 2) {
      setActiveId(turns.length > 0 ? turns[turns.length - 1]!.id : null);
      return;
    }

    let raf = 0;
    const sync = (): void => {
      raf = 0;
      const base = scroller.getBoundingClientRect().top;
      const anchors: { id: string; top: number }[] = [];
      for (const row of scroller.querySelectorAll<HTMLElement>('[data-nav-id]')) {
        const id = row.dataset['navId'];
        if (!id) continue;
        anchors.push({ id, top: row.getBoundingClientRect().top - base });
      }
      const next = findActiveTurnId(turns, anchors);
      setActiveId((prev) => (prev === next ? prev : next));
    };

    const schedule = (): void => {
      if (raf) return;
      raf = window.requestAnimationFrame(sync);
    };

    sync();
    scroller.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [scrollRef, turns]);

  // Keep the active dot in view inside the dot rail itself when a long session
  // has more dots than fit vertically.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !activeId) return;
    const activeBtn = nav.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(activeId)}"]`);
    activeBtn?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  // Drop hover card if the hovered turn vanished (e.g. switched sessions).
  useEffect(() => {
    if (!hovered) return;
    if (!turns.some((item) => item.id === hovered.item.id)) {
      setHovered(null);
    }
  }, [turns, hovered]);

  if (turns.length < 2) return null;

  function showPreview(item: TurnRailItem, button: HTMLElement): void {
    const wrap = navRef.current?.parentElement;
    if (!wrap) {
      setHovered({ item, top: 24 });
      return;
    }
    const wrapRect = wrap.getBoundingClientRect();
    const btnRect = button.getBoundingClientRect();
    const center = btnRect.top - wrapRect.top + btnRect.height / 2;
    const maxTop = Math.max(CARD_EDGE_MARGIN, wrapRect.height - CARD_ESTIMATED_HEIGHT - CARD_EDGE_MARGIN);
    const clamped = Math.min(maxTop, Math.max(CARD_EDGE_MARGIN, center - CARD_ESTIMATED_HEIGHT / 2));
    setHovered({ item, top: clamped });
  }

  const lastId = turns[turns.length - 1]!.id;
  const pitch = Math.max(
    MIN_PITCH,
    Math.min(BASE_PITCH, Math.floor(RAIL_FIT_HEIGHT / Math.max(turns.length, 1))),
  );

  return (
    <>
      <nav
        ref={navRef}
        className={`turn-rail${pitch <= 6 ? ' is-dense' : ''}`}
        style={{ ['--turn-rail-pitch' as string]: `${pitch}px` }}
        aria-label="对话轮次导航"
        onMouseLeave={() => setHovered(null)}
      >
        {turns.map((item) => {
          const isActive = item.id === activeId;
          const isLatest = item.id === lastId;
          const isHovered = hovered?.item.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-turn-id={item.id}
              className={`turn-rail-btn${isActive ? ' is-active' : ''}${isLatest ? ' is-latest' : ''}${isHovered ? ' is-hovered' : ''}`}
              aria-label={`跳到第 ${item.index} / ${turns.length} 轮：${item.prompt}`}
              aria-current={isActive ? 'location' : undefined}
              onMouseEnter={(event) => showPreview(item, event.currentTarget)}
              onFocus={(event) => showPreview(item, event.currentTarget)}
              onBlur={() => setHovered(null)}
              onClick={() => onJump({ navId: item.id, messageId: item.messageId })}
            >
              <span className="turn-rail-dot" />
            </button>
          );
        })}
      </nav>

      {hovered && (
        <div
          className="turn-rail-card"
          style={{ top: hovered.top }}
          role="tooltip"
          aria-hidden="true"
        >
          <div className="turn-rail-card-prompt">{hovered.item.prompt}</div>
          {hovered.item.replyPreview && (
            <div className="turn-rail-card-reply">{hovered.item.replyPreview}</div>
          )}
          <div className="turn-rail-card-foot">
            <span>
              {hovered.item.index} / {turns.length}
            </span>
            <span>
              {[
                hovered.item.meta,
                hovered.item.at !== null ? formatMessageTime(hovered.item.at) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
