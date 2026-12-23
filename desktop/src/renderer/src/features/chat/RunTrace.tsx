import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { ToolIcon } from '../../ui/ToolIcon';
import { Markdown } from './Markdown';
import { publishOpenSession } from '../../store/sessionBus';
import { useToolGroups } from './toolGroups';
import {
  buildTraceNodes,
  describeToolItem,
  describeTraceHeader,
  formatToolInput,
  type ToolBlock,
  type TraceNode,
} from './traceTree';
import { toolGroupStatus } from './segments';
import type { ContentBlock, TodoItem } from '../../store/chat/types';

interface Props {
  /** Stable key across live → committed transition (`runId ?? message.id`). */
  traceKey: string;
  /** Blocks inside the collapsible trace (thinking, tools, intermediate narration). */
  traceBlocks: readonly ContentBlock[];
  /** Full blocks of the message, used for live activity detection. */
  allBlocks: readonly ContentBlock[];
  /** Per-run task checklist emitted via `TodoWrite` / plan updates. */
  todos?: readonly TodoItem[];
  /** True while the run is still in flight. */
  live: boolean;
  /** Run start timestamp (epoch ms), when known. */
  startedAt?: number | null;
  /** Run end timestamp (epoch ms), when known. */
  endedAt?: number | null;
}

const TRACE_BOTTOM_SLACK_PX = 12;

/**
 * Inline, multi-level collapsible execution trace rendered above an assistant's
 * final reply inside the conversation stream.
 *
 * Finished runs always default to collapsed (both steps card and tool rows).
 * While a run is live and has steps, the steps card renders live under the
 * header unless explicitly collapsed, and collapses cleanly once finished.
 */
export const RunTrace = memo(function RunTrace({
  traceKey,
  traceBlocks,
  allBlocks,
  todos = [],
  live,
  startedAt = null,
  endedAt = null,
}: Props) {
  const all = useToolGroups((state) => state.all);
  const override = useToolGroups((state) => state.expandedTraces[traceKey]);
  const setTraceExpanded = useToolGroups((state) => state.setTraceExpanded);

  const [now, setNow] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const liveRef = useRef(live);
  liveRef.current = live;
  const [fade, setFade] = useState({ top: false, bottom: false });

  useEffect(() => {
    if (!live || !startedAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, startedAt]);

  const elapsedMs =
    startedAt && startedAt > 0
      ? Math.max(0, (live ? now : (endedAt ?? now)) - startedAt)
      : null;

  const hasSteps = todos.length > 0;
  const completedSteps = hasSteps ? todos.filter((todo) => todo.status === 'completed').length : 0;
  const expandable = traceBlocks.length > 0 || hasSteps;
  const open = expandable && (override ?? all ?? false);
  const showStepsCard = hasSteps && (open || (live && override !== false && all !== false));
  const showTraceTree = open && traceBlocks.length > 0;
  const header = describeTraceHeader({
    live,
    blocks: live ? allBlocks : traceBlocks,
    elapsedMs: live ? elapsedMs : endedAt && startedAt ? Math.max(0, endedAt - startedAt) : null,
  });
  const nodes = showTraceTree ? buildTraceNodes(traceBlocks) : [];

  const syncFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);

  useEffect(() => {
    if (!showTraceTree) {
      stickToBottomRef.current = true;
      setFade({ top: false, bottom: false });
      return undefined;
    }
    const el = scrollRef.current;
    if (!el) return undefined;
    if (liveRef.current && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    syncFade();
    const observer = new ResizeObserver(() => {
      if (liveRef.current && stickToBottomRef.current && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
      syncFade();
    });
    observer.observe(el);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [showTraceTree, syncFade]);

  const handleTraceScroll = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = remaining <= TRACE_BOTTOM_SLACK_PX;
    syncFade();
  };

  const scrollClass = `trace-tree-scroll${fade.top ? ' fade-top' : ''}${fade.bottom ? ' fade-bottom' : ''}`;
  const isExpandedVisually = open || showStepsCard;

  const handleToggle = (): void => {
    if (open) {
      setTraceExpanded(traceKey, false);
    } else if (showStepsCard && traceBlocks.length === 0) {
      setTraceExpanded(traceKey, false);
    } else {
      setTraceExpanded(traceKey, true);
    }
  };

  return (
    <div className={`run-trace${live ? ' live' : ''}${isExpandedVisually ? ' open' : ''}`}>
      {expandable ? (
        <button
          type="button"
          className="trace-root-toggle"
          aria-expanded={isExpandedVisually}
          onClick={handleToggle}
        >
          {live && <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />}
          <span className="trace-root-primary">{header.primary}</span>
          {header.meta && <span className="trace-root-meta">· {header.meta}</span>}
          <span className="trace-chevron" aria-hidden="true">
            <Icon name={isExpandedVisually ? 'chevron-down' : 'chevron-right'} size={12} />
          </span>
          {hasSteps && <TraceStepsPill done={completedSteps} total={todos.length} />}
        </button>
      ) : (
        <div className="trace-root-static">
          {live && <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />}
          <span className="trace-root-primary">{header.primary}</span>
          {header.meta && <span className="trace-root-meta">· {header.meta}</span>}
        </div>
      )}

      {showStepsCard && <TraceStepsCard todos={todos} />}

      {showTraceTree && (
        <div className="trace-tree">
          <div ref={scrollRef} className={scrollClass} onScroll={handleTraceScroll}>
            <div ref={contentRef} className="trace-tree-content">
              {nodes.map((node) => (
                <TraceNodeRow key={node.key} node={node} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

function TraceStepsPill({ done, total }: { done: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const allDone = total > 0 && done >= total;
  return (
    <span className={`trace-steps-pill${allDone ? ' is-done' : ''}`}>
      <svg className="trace-steps-ring" viewBox="0 0 14 14" aria-hidden="true">
        <circle className="trace-steps-ring-track" cx="7" cy="7" r={radius} />
        <circle
          className="trace-steps-ring-fill"
          cx="7"
          cy="7"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 7 7)"
        />
      </svg>
      <span>
        {done}/{total} 步
      </span>
    </span>
  );
}

function TraceStepGlyph({ status }: { status: string }) {
  if (status === 'completed') {
    return (
      <svg className="trace-step-icon is-done" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.25" />
        <path
          d="M5.4 8.2 7.2 10 10.7 6.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <svg className="trace-step-icon is-active" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="5" y="4.5" width="2" height="7" rx="0.8" fill="currentColor" />
        <rect x="9" y="4.5" width="2" height="7" rx="0.8" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="trace-step-icon is-pending" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

function TraceStepsCard({ todos }: { todos: readonly TodoItem[] }) {
  return (
    <div className="trace-steps-card" role="list" aria-label="任务步骤">
      {todos.map((todo, index) => (
        <div
          key={`${index}-${todo.content}`}
          className={`trace-step-row is-${todo.status}`}
          role="listitem"
        >
          <TraceStepGlyph status={todo.status} />
          <span className="trace-step-text">{todo.content}</span>
        </div>
      ))}
    </div>
  );
}

function TraceNodeRow({ node }: { node: TraceNode }) {
  switch (node.kind) {
    case 'thinking':
      return (
        <div className={`trace-think${node.active ? ' active' : ''}`}>
          {node.active && (
            <span className="think-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
          <span>{node.active ? '思考中' : '思考'}</span>
        </div>
      );
    case 'note':
      return (
        <div className="trace-note">
          <Markdown text={node.text} />
        </div>
      );
    case 'tool':
      return <TraceToolItem tool={node.tool} />;
    case 'tool_group':
      return <TraceToolGroup label={node.label} tools={node.tools} />;
  }
}

/**
 * Level-2 subgroup (e.g. "执行命令 (6) ⌄"). Defaults to open inside an expanded
 * trace so one click on the top summary immediately reveals the step list, while
 * still allowing noisy groups to be folded away.
 */
function TraceToolGroup({ label, tools }: { label: string; tools: ToolBlock[] }) {
  const [open, setOpen] = useState(true);
  const status = toolGroupStatus(tools);
  const statusText = status.running > 0 ? `${status.running} 运行中` : '';

  return (
    <div className="trace-group">
      <button
        type="button"
        className="trace-group-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="trace-group-label">{label}</span>
        <span className="trace-group-count">{tools.length}</span>
        {statusText && <span className="trace-group-status">· {statusText}</span>}
        <span className="trace-chevron" aria-hidden="true">
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
        </span>
      </button>
      {open && (
        <div className="trace-group-items">
          {tools.map((tool) => (
            <TraceToolItem key={tool.id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}

const DELEGATED_SESSION_TOOLS = new Set(['space_create_session', 'space_send_session']);

function extractDelegatedSessionId(tool: ToolBlock): string | null {
  if (!DELEGATED_SESSION_TOOLS.has(tool.name) || tool.running || tool.isError || !tool.result) {
    return null;
  }
  try {
    const parsed = JSON.parse(tool.result) as { sessionId?: unknown };
    return typeof parsed.sessionId === 'string' && parsed.sessionId.trim() ? parsed.sessionId : null;
  } catch {
    return null;
  }
}

/** Level-3 individual tool step row; clicking reveals formatted input and result. */
function TraceToolItem({ tool }: { tool: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const state = tool.running
    ? 'running'
    : tool.isError
      ? 'error'
      : tool.interrupted
        ? 'interrupted'
        : 'done';
  const item = describeToolItem(tool);
  const delegatedSessionId = extractDelegatedSessionId(tool);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const inputText = open ? formatToolInput(tool) : '';

  return (
    <div className={`trace-item ${state}${open ? ' open' : ''}`}>
      <button
        type="button"
        className="trace-item-row"
        aria-expanded={open}
        title={item.fullDetail ?? undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <ToolIcon name={tool.name} size={13} />
        <span className="trace-item-verb">{item.verb}</span>
        {item.detail && <span className="trace-item-detail-text">{item.detail}</span>}
        {state === 'running' && <span className="trace-item-state running">· 运行中…</span>}
        {delegatedSessionId && (
          <span
            role="link"
            tabIndex={0}
            className="trace-item-state"
            title="跳转到该会话"
            onClick={(event) => {
              event.stopPropagation();
              publishOpenSession(delegatedSessionId);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                publishOpenSession(delegatedSessionId);
              }
            }}
          >
            打开会话 →
          </span>
        )}
        <span className="trace-chevron" aria-hidden="true">
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} />
        </span>
      </button>
      {open && (
        <div className="trace-item-body">
          <div className="trace-item-io-wrap">
            <button
              type="button"
              className="icon-btn trace-item-copy"
              title="复制输入"
              onClick={() => {
                void navigator.clipboard.writeText(inputText).then(() => setCopied(true));
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} size={13} />
            </button>
            <pre className="mono trace-io">{inputText}</pre>
          </div>
          {tool.result !== null && <pre className="mono trace-io result">{tool.result}</pre>}
        </div>
      )}
    </div>
  );
}
