import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceDto } from '../../../../shared/contract';
import { comboLabel, formatCombo } from '../../shortcuts/shortcuts';
import { isWorkspacePinned } from '../../store/pinnedWorkspaces';
import { isPersonalSpace, workspaceLabel } from '../../store/workspaceList';
import { Icon } from '../../ui/Icon';
import { IS_MAC } from '../../ui/platform';

interface Props {
  /** All enabled workspaces (shown in the searchable quick-switch popover). */
  workspaces: readonly WorkspaceDto[];
  /** Workspaces currently shown in the topbar strip (pinned + temporary active). */
  barWorkspaces: readonly WorkspaceDto[];
  /** Workspace ids rendered only because they are active (not pinned). */
  ephemeralIds: ReadonlySet<string>;
  /** `null` = show all enabled workspaces; array = custom pinned ids. */
  pinnedIds: readonly string[] | null;
  activeId: string;
  /** Fallback when the active workspace is disabled/hidden from the active list. */
  fallbackWorkspace?: WorkspaceDto | null;
  /** Workspace ids that currently have at least one running run. */
  runningIds: ReadonlySet<string>;
  /** Workspace ids that currently have a pending permission approval. */
  needsInputIds: ReadonlySet<string>;
  /** Controlled open state for the quick-switch popover (driven by `⌘J` / trigger click). */
  pickerOpen: boolean;
  onPickerOpenChange(open: boolean): void;
  onSelect(workspaceId: string): void;
  onReorder(sourceId: string, targetId: string, position: 'before' | 'after'): void;
  onTogglePin(workspaceId: string): void;
  onResetPins(): void;
  onManageWorkspaces(): void;
}

/**
 * Topbar workspace pill bar + searchable quick-switcher (`⌘J` / `Ctrl+J`).
 *
 * Replaces the native `<select>` in the left rail so switching workspaces is a
 * single click (or one keystroke) even when the rail is collapsed, while
 * surfacing background running / approval badges across all workspaces.
 */
export function WorkspaceTabs({
  workspaces,
  barWorkspaces,
  ephemeralIds,
  pinnedIds,
  activeId,
  fallbackWorkspace = null,
  runningIds,
  needsInputIds,
  pickerOpen,
  onPickerOpenChange,
  onSelect,
  onReorder,
  onTogglePin,
  onResetPins,
  onManageWorkspaces,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const switcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [popoverLeft, setPopoverLeft] = useState(0);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);

  const visibleList = useMemo(() => {
    const hasActive = workspaces.some((ws) => ws.id === activeId);
    if (hasActive || !fallbackWorkspace) return workspaces;
    return [fallbackWorkspace, ...workspaces];
  }, [workspaces, activeId, fallbackWorkspace]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return visibleList;
    return visibleList.filter((ws) => {
      const label = (workspaceLabel(ws) ?? '').toLowerCase();
      const rawPath = (ws.path ?? '').toLowerCase();
      return label.includes(needle) || rawPath.includes(needle);
    });
  }, [visibleList, query]);

  // Keep the active workspace pill visible inside the horizontal strip.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeId) return;
    const activeEl = strip.querySelector<HTMLElement>('[aria-current="true"]');
    activeEl?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId, visibleList.length]);

  const latestListRef = useRef({ activeId, visibleList });
  latestListRef.current = { activeId, visibleList };

  // Reset search state and focus the filter input only when the popover opens
  // (never when background workspace refreshes replace `visibleList` while open).
  useEffect(() => {
    if (!pickerOpen) {
      setQuery('');
      setCursor(0);
      return undefined;
    }
    const { activeId: currentId, visibleList: currentList } = latestListRef.current;
    const activeIdx = currentList.findIndex((ws) => ws.id === currentId);
    setCursor(activeIdx >= 0 ? activeIdx : 0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [pickerOpen]);

  const hasStrip = visibleList.length > 0 || barWorkspaces.length > 0;

  // Map vertical wheel scrolling to horizontal scrolling on the tab strip via a
  // native non-passive listener so Chromium never logs passive-event warnings.
  useEffect(() => {
    if (!hasStrip) return undefined;
    const el = stripRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        el.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [hasStrip]);

  useEffect(() => {
    setCursor((prev) => {
      if (filtered.length === 0) return 0;
      return Math.min(prev, filtered.length - 1);
    });
  }, [filtered.length]);

  // Anchor the popover under the `▾` switcher button (right-aligned to it when
  // space allows, falling back toward the tab strip start when narrow, and
  // always clamped inside the viewport).
  useLayoutEffect(() => {
    if (!pickerOpen) return undefined;
    const updatePosition = (): void => {
      const root = rootRef.current;
      const btn = switcherBtnRef.current;
      if (!root || !btn) return;
      const rootRect = root.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const margin = 12;
      const popoverWidth =
        popoverRef.current?.offsetWidth || Math.min(320, window.innerWidth - margin * 2);
      const preferredViewportLeft = Math.max(rootRect.left, btnRect.right - popoverWidth);
      const maxViewportLeft = Math.max(margin, window.innerWidth - popoverWidth - margin);
      const clampedViewportLeft = Math.min(
        Math.max(preferredViewportLeft, margin),
        maxViewportLeft,
      );
      setPopoverLeft(Math.round(clampedViewportLeft - rootRect.left));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [pickerOpen, barWorkspaces.length]);

  // Close the popover when clicking outside.
  useEffect(() => {
    if (!pickerOpen) return undefined;
    const onPointerDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) {
        onPickerOpenChange(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [pickerOpen, onPickerOpenChange]);

  if (visibleList.length === 0 && barWorkspaces.length === 0) return null;

  const switcherHint = comboLabel('workspace-switcher', IS_MAC);
  const hasCustomPins = pinnedIds !== null;
  const barIndexById = new Map(barWorkspaces.map((ws, index) => [ws.id, index] as const));

  function pick(ws: WorkspaceDto | undefined): void {
    if (!ws) return;
    onPickerOpenChange(false);
    if (ws.id === activeId) return;
    onSelect(ws.id);
  }

  return (
    <div className="ws-tabs-root" ref={rootRef}>
      <div
        className="ws-tabs-strip"
        ref={stripRef}
        role="tablist"
        aria-label="工作区切换"
      >
        {barWorkspaces.map((ws, index) => {
          const active = ws.id === activeId;
          const ephemeral = ephemeralIds.has(ws.id);
          const label = workspaceLabel(ws) ?? ws.name;
          const personal = isPersonalSpace(ws);
          const waiting = needsInputIds.has(ws.id);
          const running = runningIds.has(ws.id);
          const digitHint =
            index < 9 ? formatCombo(`mod+alt+${index + 1}`, IS_MAC) : '';
          const statusNote = waiting ? ' · 待审批' : running ? ' · 运行中' : '';
          const ephemeralNote = ephemeral ? ' · 临时显示' : '';
          const title = active
            ? `${label}${statusNote}${ephemeralNote}`
            : `切换到「${label}」${statusNote}${digitHint ? ` ${digitHint}` : ''}`;

          const isDragging = draggingId === ws.id;
          const dropSide = dropTarget?.id === ws.id ? dropTarget.position : null;
          const canDrag = barWorkspaces.length > 1;

          return (
            <button
              key={ws.id}
              type="button"
              role="tab"
              draggable={canDrag}
              aria-selected={active}
              aria-current={active ? 'true' : undefined}
              className={
                `ws-tab${active ? ' is-active' : ''}${ephemeral ? ' is-ephemeral' : ''}` +
                `${isDragging ? ' is-dragging' : ''}` +
                `${dropSide === 'before' ? ' is-drop-before' : ''}` +
                `${dropSide === 'after' ? ' is-drop-after' : ''}`
              }
              title={title}
              onClick={() => {
                if (!active) onSelect(ws.id);
              }}
              onDragStart={(event) => {
                if (!canDrag) return;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', ws.id);
                setDraggingId(ws.id);
                setDropTarget(null);
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === ws.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const rect = event.currentTarget.getBoundingClientRect();
                const position: 'before' | 'after' =
                  event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                setDropTarget((prev) =>
                  prev && prev.id === ws.id && prev.position === position
                    ? prev
                    : { id: ws.id, position },
                );
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDropTarget((prev) => (prev?.id === ws.id ? null : prev));
                }
              }}
              onDrop={(event) => {
                if (!draggingId || draggingId === ws.id) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                const position: 'before' | 'after' =
                  event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                const source = draggingId;
                setDraggingId(null);
                setDropTarget(null);
                onReorder(source, ws.id, position);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTarget(null);
              }}
            >
              <Icon name={personal ? 'layers' : 'folder'} size={12} className="ws-tab-icon" />
              <span className="ws-tab-label">{label}</span>
              {waiting ? (
                <span className="ws-tab-dot is-waiting" aria-label="有待审批请求" />
              ) : running ? (
                <span className="ws-tab-dot is-running" aria-label="有会话运行中" />
              ) : null}
            </button>
          );
        })}
      </div>

      <button
        ref={switcherBtnRef}
        type="button"
        className={`ws-switcher-btn${pickerOpen ? ' is-open' : ''}`}
        aria-label="快速切换工作区"
        aria-expanded={pickerOpen}
        aria-haspopup="dialog"
        title={`快速切换工作区${switcherHint ? ` ${switcherHint}` : ''}`}
        onClick={() => onPickerOpenChange(!pickerOpen)}
      >
        <Icon name="chevron-down" size={13} />
      </button>

      {pickerOpen && (
        <div
          ref={popoverRef}
          className="ws-popover"
          style={{ left: popoverLeft }}
          role="dialog"
          aria-label="快速切换工作区"
        >
          <div className="ws-popover-search">
            <Icon name="search" size={13} className="ws-popover-search-icon" />
            <input
              ref={inputRef}
              className="ws-popover-input"
              placeholder="筛选工作区…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setCursor(0);
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setCursor((value) => Math.min(value + 1, Math.max(filtered.length - 1, 0)));
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setCursor((value) => Math.max(value - 1, 0));
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  pick(filtered[cursor]);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  onPickerOpenChange(false);
                }
              }}
            />
          </div>

          <div className="ws-popover-list">
            {filtered.length === 0 ? (
              <div className="ws-popover-empty">没有匹配的工作区</div>
            ) : (
              filtered.map((ws, index) => {
                const active = ws.id === activeId;
                const pinned = isWorkspacePinned(pinnedIds, ws.id);
                const canPin = workspaces.some((item) => item.id === ws.id);
                const label = workspaceLabel(ws) ?? ws.name;
                const personal = isPersonalSpace(ws);
                const waiting = needsInputIds.has(ws.id);
                const running = runningIds.has(ws.id);
                const barIndex = barIndexById.get(ws.id);
                const shortcut =
                  barIndex !== undefined && barIndex < 9
                    ? formatCombo(`mod+alt+${barIndex + 1}`, IS_MAC)
                    : '';

                return (
                  <div
                    key={ws.id}
                    className={`ws-popover-row${index === cursor ? ' is-cursor' : ''}${active ? ' is-active' : ''}`}
                    onMouseEnter={() => setCursor(index)}
                  >
                    <button
                      type="button"
                      className="ws-popover-item"
                      onClick={() => pick(ws)}
                    >
                      <Icon name={personal ? 'layers' : 'folder'} size={14} className="ws-popover-item-icon" />
                      <span className="ws-popover-item-main">
                        <span className="ws-popover-item-name">
                          {label}
                          {waiting && <span className="ws-popover-badge is-waiting">待审批</span>}
                          {!waiting && running && <span className="ws-popover-badge is-running">运行中</span>}
                        </span>
                        <span className="ws-popover-item-meta">
                          {ws.sessionCount} 个会话{!personal && ws.path ? ` · ${ws.path}` : ''}
                        </span>
                      </span>
                      {shortcut && <kbd className="ws-popover-kbd mono">{shortcut}</kbd>}
                      {active && <Icon name="check" size={13} className="ws-popover-check" />}
                    </button>
                    {canPin && (
                      <button
                        type="button"
                        className={`ws-popover-pin${pinned ? ' is-pinned' : ''}`}
                        aria-label={pinned ? `从顶栏取消固定「${label}」` : `固定「${label}」到顶栏`}
                        aria-pressed={pinned}
                        title={pinned ? '已固定到顶栏（点击隐藏）' : '固定到顶栏'}
                        onClick={(event) => {
                          event.stopPropagation();
                          onTogglePin(ws.id);
                        }}
                      >
                        <Icon name="pin" size={13} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="ws-popover-foot">
            <div className="ws-popover-foot-left">
              <button
                type="button"
                className="ws-popover-manage"
                onClick={() => {
                  onPickerOpenChange(false);
                  onManageWorkspaces();
                }}
              >
                <Icon name="settings" size={13} />
                <span>管理工作区…</span>
              </button>
              {hasCustomPins && (
                <button
                  type="button"
                  className="ws-popover-reset"
                  title="恢复在顶栏显示全部工作区"
                  onClick={onResetPins}
                >
                  全部显示
                </button>
              )}
            </div>
            <span className="ws-popover-hint">↑↓ · Enter · Esc</span>
          </div>
        </div>
      )}
    </div>
  );
}
