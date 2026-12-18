import { useEffect, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { ToolIcon } from '../../ui/ToolIcon';
import { Markdown } from './Markdown';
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
import { formatTokens } from '../../../../shared/format';
import type { ContentBlock, UsageInfo } from '../../store/chat/types';

interface Props {
  /** Stable key across live → committed transition (`runId ?? message.id`). */
  traceKey: string;
  /** Blocks inside the collapsible trace (thinking, tools, intermediate narration). */
  traceBlocks: readonly ContentBlock[];
  /** Full blocks of the message, used for live activity detection. */
  allBlocks: readonly ContentBlock[];
  /** True while the run is still in flight. */
  live: boolean;
  /** Run start timestamp (epoch ms), when known. */
  startedAt?: number | null;
  /** Run end timestamp (epoch ms), when known. */
  endedAt?: number | null;
  /** Optional token/cost summary displayed at the bottom of the expanded trace. */
  usage?: UsageInfo | null;
}

/**
 * Inline, multi-level collapsible execution trace rendered above an assistant's
 * final reply inside the conversation stream.
 *
 * Always starts collapsed — both while running and once finished — and opens
 * only when the user clicks it (or uses the global `⌘⇧E` toggle).
 */
export function RunTrace({
  traceKey,
  traceBlocks,
  allBlocks,
  live,
  startedAt = null,
  endedAt = null,
  usage = null,
}: Props) {
  const all = useToolGroups((state) => state.all);
  const override = useToolGroups((state) => state.expandedTraces[traceKey]);
  const setTraceExpanded = useToolGroups((state) => state.setTraceExpanded);

  const [now, setNow] = useState(() => Date.now());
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

  const expandable = traceBlocks.length > 0;
  const open = expandable && (override ?? all ?? false);
  const header = describeTraceHeader({
    live,
    blocks: live ? allBlocks : traceBlocks,
    elapsedMs: live ? elapsedMs : endedAt && startedAt ? Math.max(0, endedAt - startedAt) : null,
  });
  const nodes = open ? buildTraceNodes(traceBlocks) : [];

  return (
    <div className={`run-trace${live ? ' live' : ''}${open ? ' open' : ''}`}>
      {expandable ? (
        <button
          type="button"
          className="trace-root-toggle"
          aria-expanded={open}
          onClick={() => setTraceExpanded(traceKey, !open)}
        >
          {live && <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />}
          <span className="trace-root-primary">{header.primary}</span>
          {header.meta && <span className="trace-root-meta">· {header.meta}</span>}
          <span className="trace-chevron" aria-hidden="true">
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
          </span>
        </button>
      ) : (
        <div className="trace-root-static">
          {live && <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />}
          <span className="trace-root-primary">{header.primary}</span>
          {header.meta && <span className="trace-root-meta">· {header.meta}</span>}
        </div>
      )}

      {open && (
        <div className="trace-tree">
          {nodes.map((node) => (
            <TraceNodeRow key={node.key} node={node} />
          ))}
          {usage && <TraceUsage usage={usage} />}
        </div>
      )}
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

function TraceUsage({ usage }: { usage: UsageInfo }) {
  const parts: string[] = [];
  if (usage.inputTokens !== null) parts.push(`▲ ${formatTokens(usage.inputTokens)}`);
  if (usage.outputTokens !== null) parts.push(`▼ ${formatTokens(usage.outputTokens)}`);
  if (usage.costUsd !== null) parts.push(`$${usage.costUsd.toFixed(3)}`);
  if (parts.length === 0) return null;
  return (
    <div className="trace-usage">
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
    </div>
  );
}
