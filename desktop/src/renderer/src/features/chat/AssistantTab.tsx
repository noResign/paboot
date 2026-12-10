import { useEffect, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { useChat } from '../../store/chat';
import { agentDisplayName } from './agentLabel';
import { hasUnansweredQuestion } from './conversationSegments';
import { listLiveAnswers } from './liveAnswers';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { formatMessageTime } from '../../../../shared/format';
import { RuntimeBadge } from '../../ui/RuntimeIcon';
import type { ChatMessage, ChatSessionState } from '../../store/chat/types';
import type {
  AgentProfileDto,
  SessionAgentDetailResponse,
  SessionAgentDto,
} from '../../../../shared/contract';

interface Props {
  sessionId: string | null;
  workspaceId: string | null;
  /** True when this room is a cabinet meeting; only then can members be saved. */
  cabinet: boolean;
  agents: SessionAgentDto[];
  /**
   * Name of the single implicit leader of a session that has not been created
   * yet. Shown as a placeholder member so the tab matches the badge count.
   */
  pendingAgentName?: string | null;
  /** `used`/`max` from the daemon; absent on older daemons (then no cap is shown). */
  capacity?: { used: number; max: number } | null;
  workspaceAgents: AgentProfileDto[];
  chat: ChatSessionState;
  onOpenTrace(runId: string): void;
  onChanged(): void;
}

/**
 * The assistant tab: live work first, then room membership.
 *
 * Live answers deliberately live here rather than in the conversation
 * transcript. The conversation is reserved for finalized messages, so a long
 * answer cannot keep growing above messages the user sent after it.
 */
export function AssistantTab({
  sessionId,
  workspaceId,
  cabinet,
  agents,
  pendingAgentName = null,
  capacity = null,
  workspaceAgents,
  chat,
  onOpenTrace,
  onChanged,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState<SessionAgentDto | null>(null);
  const [confirmLeader, setConfirmLeader] = useState<SessionAgentDto | null>(null);
  const [savingAgentId, setSavingAgentId] = useState<string | null>(null);
  /** Meeting members whose definitions already have a bench template. */
  const [savedAgentIds, setSavedAgentIds] = useState<ReadonlySet<string>>(new Set());
  /** Which member row is expanded, and the detail fetched for it. */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionAgentDetailResponse | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailSeq = useRef(0);

  // The tab outlives a session switch; an expanded row belongs to the old one.
  useEffect(() => {
    detailSeq.current += 1;
    setExpandedId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }, [sessionId]);

  // A saved template is workspace-level. The member's agent id is the daemon's
  // stable source link, so a reopened meeting still shows the saved state even
  // if the advisor was renamed.
  useEffect(() => {
    let live = true;
    if (!cabinet || !workspaceId) {
      setSavedAgentIds(new Set());
      return undefined;
    }
    void api.advisors(workspaceId).then((res) => {
      if (live && res.ok) {
        setSavedAgentIds(
          new Set(
            res.data.advisors
              .map((advisor) => advisor.sourceAgentId)
              .filter((id): id is string => typeof id === 'string' && id.length > 0),
          ),
        );
      }
    });
    return () => {
      live = false;
    };
  }, [cabinet, workspaceId]);

  async function toggleDetail(agentId: string): Promise<void> {
    const seq = ++detailSeq.current;
    if (expandedId === agentId) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(agentId);
    setDetail(null);
    setDetailError(null);
    if (!sessionId) {
      setDetailError('还没有会话，无法读取助手详情');
      return;
    }
    setDetailLoading(true);
    const res = await api.sessionAgentDetail(sessionId, agentId);
    // A slower fetch for a row the user already collapsed must not paint.
    if (seq !== detailSeq.current) return;
    setDetailLoading(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setDetailError(
        apiCode === 'agent_not_in_session'
          ? '这个助手已经不在会话里了'
          : apiCode === 'session_not_found'
            ? '会话不存在或已被删除'
            : // A generic 404 is an older daemon: the endpoint does not exist yet.
              res.status === 404
              ? '这个 daemon 还不支持助手详情（重启 daemon 后可用）'
              : friendlyMessage(apiCode, res.status, message, '无法读取助手详情'),
      );
      return;
    }
    setDetail(res.data);
  }

  function errorText(res: { status: number; data: unknown }): string {
    const { apiCode, message } = apiErrorOf(res.data);
    return friendlyMessage(apiCode, res.status, message, '操作失败');
  }

  async function run(action: () => Promise<{ ok: boolean; status: number; data: unknown }>) {
    setBusy(true);
    setError(null);
    try {
      const res = await action();
      if (!res.ok) {
        setError(errorText(res));
        return;
      }
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  /** Copy a cabinet member's definition into the workspace advisor bench. */
  async function saveAsAdvisor(agent: SessionAgentDto): Promise<void> {
    if (!workspaceId) return;
    setSavingAgentId(agent.id);
    await run(async () => {
      const res = await api.saveAdvisorFromAgent(workspaceId, agent.id);
      if (res.ok) {
        const sourceId = res.data.advisor?.sourceAgentId ?? agent.id;
        setSavedAgentIds((current) => new Set(current).add(sourceId));
      }
      return res;
    });
    setSavingAgentId(null);
  }

  /** Stop one agent's queued/running answer; the store owns the optimistic row. */
  async function cancelTask(taskId: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const ok = await useChat.getState().cancelTask(taskId);
      if (!ok) setError('这个任务可能已经结束，已刷新');
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function agentName(agentId: string | null | undefined): string {
    if (!agentId) return '助手';
    const member = agents.find((agent) => agent.id === agentId);
    if (member) return agentDisplayName(member);
    return workspaceAgents.find((agent) => agent.id === agentId)?.name ?? '助手';
  }

  function messageText(message: Extract<ChatMessage, { kind: 'assistant' }>): string {
    const text = message.blocks
      .filter((block) => block.kind === 'text')
      .map((block) => (block.kind === 'text' ? block.text : ''))
      .join('\n')
      .trim();
    if (text) return text;
    if (message.blocks.some((block) => block.kind === 'thinking' && block.active)) return '思考中…';
    return '';
  }

  function toolCount(message: Extract<ChatMessage, { kind: 'assistant' }>): number {
    return message.blocks.filter((block) => block.kind === 'tool').length;
  }

  const addable = workspaceAgents.filter(
    (candidate) => !agents.some((member) => member.id === candidate.id),
  );
  // A full room refuses the add anyway; saying so here is the difference between
  // "why did that do nothing" and "move someone out first".
  const roomFull = capacity !== null && capacity.used >= capacity.max;
  // Room answers live in pendingAnswers, per-run streams in messages; both are
  // live work the user can see and, for a question, act on.
  const liveRows = listLiveAnswers(chat).sort(
    (a, b) =>
      Number(hasUnansweredQuestion(b.message.blocks)) -
      Number(hasUnansweredQuestion(a.message.blocks)),
  );
  const liveCount =
    (chat.turnSending ? 1 : 0) +
    liveRows.length +
    chat.dispatchedTasks.length +
    chat.displayQueue.length;

  return (
    <div className="assistant-tab">
      <section className="assistant-live">
        <div className="assistant-section-head">
          <b>当前协作</b>
          <span>{liveCount > 0 ? `${liveCount} 项进行中 / 待显示` : '当前没有进行中的回答'}</span>
        </div>

        {chat.turnSending && (
          <div className="live-row">
            <span className="pending-answer-dot" />
            <b>消息</b>
            {/*
              Nothing has been sent yet at this point: the room stream has to be
              open first, otherwise the answer's frames would arrive before the
              client is listening and the run would look idle. Saying 已发出 here
              was a lie that also hid why the agent took a moment to start.
            */}
            <span>{chat.sessionId ? '正在发送…' : '正在创建会话…'}</span>
          </div>
        )}

        {chat.dispatchedTasks.map((task) => {
          const live =
            chat.pendingAnswers.some((answer) => answer.agentId === task.agentId) ||
            chat.messages.some(
              (message) =>
                message.kind === 'assistant' && message.agentId === task.agentId && !message.done,
            );
          return (
            <div className="live-row" key={task.taskId}>
              <span className="pending-answer-dot" />
              <b>{agentName(task.agentId)}</b>
              <span>{live ? '排队中，等待当前回答结束…' : '已收到任务，准备回答…'}</span>
              <button
                className="btn ghost live-row-stop"
                title="只取消这个排队中的任务，其他助手继续"
                disabled={busy}
                onClick={() => void cancelTask(task.taskId)}
              >
                停止
              </button>
            </div>
          );
        })}

        {liveRows.map((answer) => {
          const text = messageText(answer.message);
          const tools = toolCount(answer.message);
          const awaiting = hasUnansweredQuestion(answer.message.blocks);
          return (
            <div
              className={`assistant-live-card${awaiting ? ' awaiting' : ''}`}
              key={answer.runId}
              role="button"
              tabIndex={0}
              onClick={() => onOpenTrace(answer.runId)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onOpenTrace(answer.runId);
              }}
              title={awaiting ? '打开并回答问题' : '查看实时运行轨迹'}
            >
              <div className="assistant-live-head">
                <span className="pending-answer-dot" />
                <b>{agentName(answer.agentId)}</b>
                <span>正在回答</span>
                {awaiting && <span className="badge ask">需要回答</span>}
                {answer.taskId && (
                  <button
                    className="btn ghost"
                    title="只停止这个助手的回答，其他任务继续"
                    disabled={busy}
                    onClick={(event) => {
                      // The card itself opens the trace; the stop is a local action.
                      event.stopPropagation();
                      void cancelTask(answer.taskId!);
                    }}
                  >
                    停止
                  </button>
                )}
                <span className="assistant-live-open">
                  {awaiting ? '去回答 ›' : '查看轨迹 ›'}
                </span>
              </div>
              {text && <div className="assistant-live-text">{text}</div>}
              {tools > 0 && <div className="assistant-live-meta">{tools} 个工具调用</div>}
            </div>
          );
        })}

        {chat.displayQueue.map((answer) => (
          <div className="live-row" key={answer.runId}>
            <span className="pending-answer-dot ready" />
            <b>{agentName(answer.agentId)}</b>
            <span>已就绪，稍后显示…</span>
          </div>
        ))}
      </section>

      <section className="assistant-roster">
        <div className="assistant-section-head">
          <b>房间成员</b>
          <span>{agents.length + (pendingAgentName ? 1 : 0)} 个助手</span>
        </div>
        {agents.length === 0 && !pendingAgentName && (
          <div className="hint">发送第一条消息后，这里会显示会话成员。</div>
        )}
        {agents.length === 0 && pendingAgentName && (
          <div className="assistant-member">
            <div className="assistant-member-main">
              <div className="assistant-member-name">
                <b>{pendingAgentName}</b>
                <span className="badge">主答</span>
              </div>
              <div className="hint">新会话 · 发送第一条消息后创建</div>
            </div>
          </div>
        )}
        {agents.map((agent) => {
          const live = chat.pendingAnswers.some((answer) => answer.agentId === agent.id);
          const queued = chat.dispatchedTasks.some((task) => task.agentId === agent.id);
          const ready = chat.displayQueue.some((answer) => answer.agentId === agent.id);
          return (
          <div className="assistant-member" key={agent.id}>
            <div
              className="assistant-member-main"
              role="button"
              tabIndex={0}
              aria-expanded={expandedId === agent.id}
              title={expandedId === agent.id ? '收起详情' : '查看这个助手的详情'}
              onClick={() => void toggleDetail(agent.id)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                void toggleDetail(agent.id);
              }}
            >
              <div className="assistant-member-name">
                <b>{agentDisplayName(agent)}</b>
                {agent.role === 'leader' && <span className="badge">主答</span>}
                {/* The runtime a member actually runs on. The session header
                    shows the leader's backend, which can hide the fact that a
                    cabinet advisor is on a different runtime. */}
                <RuntimeBadge id={agent.backend} />
                {agent.heavy && <span className="badge">外部 CLI</span>}
                {live && <span className="badge">正在回答</span>}
                {!live && queued && <span className="badge">排队中</span>}
                {!live && !queued && ready && <span className="badge">已就绪</span>}
                <span className="assistant-member-caret">{expandedId === agent.id ? '▾' : '▸'}</span>
              </div>
              <div className="hint">
                {agent.available ? agent.summary || agent.backend : agent.enabled ? '当前离线' : '已停用'}
                {agent.hasContext ? ' · 已有自己的上下文' : ''}
              </div>
            </div>
            <div className="assistant-member-actions">
              {agent.taskId && agent.taskStatus && (
                <button
                  className="btn ghost"
                  title={
                    agent.taskStatus === 'running'
                      ? '停止这个助手当前的回答'
                      : '取消这个助手排队中的任务'
                  }
                  disabled={busy}
                  onClick={() => void cancelTask(agent.taskId!)}
                >
                  停止
                </button>
              )}
              {agent.hasContext && (
                <button
                  className="btn ghost"
                  // The daemon refuses this mid-run; disabling here explains it
                  // before the user commits to the click.
                  disabled={busy || live || queued}
                  title={live || queued ? '正在回答，结束后再清空' : undefined}
                  onClick={() => setConfirmReset(agent)}
                >
                  清空上下文
                </button>
              )}
              {cabinet && agent.role !== 'leader' && workspaceId && (
                <button
                  className="btn ghost"
                  disabled={busy || savingAgentId === agent.id}
                  title={
                    savedAgentIds.has(agent.id)
                      ? '已保存为班子；再次点击会用当前定义更新模板'
                      : '把这位阁员的定义保存为工作区班子模板'
                  }
                  onClick={() => void saveAsAdvisor(agent)}
                >
                  {savingAgentId === agent.id
                    ? '保存中…'
                    : savedAgentIds.has(agent.id)
                      ? '已存为班子'
                      : '存为班子'}
                </button>
              )}
              {agent.role !== 'leader' && sessionId && (
                <button
                  className="btn ghost"
                  disabled={busy}
                  title={
                    agent.kind === 'peer'
                      ? '远端助手主答后不能召唤本机助手'
                      : '不 @ 任何人时默认由它回答'
                  }
                  onClick={() => {
                    if (agent.kind === 'peer') setConfirmLeader(agent);
                    else void run(() => api.setSessionLeader(sessionId, agent.id));
                  }}
                >
                  设为主答
                </button>
              )}
              {agent.role !== 'leader' && sessionId && (
                <button
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => void run(() => api.removeSessionAgent(sessionId, agent.id))}
                >
                  移出
                </button>
              )}
            </div>
            {expandedId === agent.id && (
              <div className="assistant-detail">
                {detailLoading && <div className="hint">正在读取助手详情…</div>}
                {detailError && <div className="error-text">{detailError}</div>}
                {detail && (
                  <>
                    <DetailRow
                      label="状态"
                      value={
                        detail.task
                          ? detail.task.status === 'running'
                            ? `正在回答 · ${formatElapsed(detail.task.elapsedMs)}`
                            : `排队中 · 已等 ${formatElapsed(detail.task.elapsedMs)}`
                          : detail.agent.available
                            ? '空闲'
                            : detail.agent.enabled
                              ? '当前离线'
                              : '已停用'
                      }
                    />
                    <DetailRow
                      label="最近发言"
                      value={
                        detail.lastSpoke
                          ? `${formatMessageTime(detail.lastSpoke.at)}（第 ${detail.lastSpoke.committedSeq} 条）`
                          : '还没有发过言'
                      }
                    />
                    <DetailRow
                      label="后端"
                      value={
                        [detail.context.backend, detail.context.model].filter(Boolean).join(' · ') ||
                        '—'
                      }
                    />
                    <DetailRow label="目录" value={detail.context.cwd ?? '—'} title={detail.context.cwd ?? undefined} />
                    {detail.context.messageCount !== null && (
                      <DetailRow
                        label="历史"
                        value={`${detail.context.messageCount} 条消息 · ${
                          detail.context.compactionCount ?? 0
                        } 次压缩${
                          detail.context.lastCompactedAt
                            ? ` · 最后 ${formatMessageTime(detail.context.lastCompactedAt)}`
                            : ''
                        }`}
                      />
                    )}
                    {detail.task && (
                      <DetailRow label="任务来源" value={detail.task.source} />
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          );
        })}
      </section>

      {sessionId && (
        <section className="assistant-roster">
          <div className="assistant-section-head">
            <b>拉入已有助手</b>
            <span>
              {capacity ? `${capacity.used}/${capacity.max}` : `${addable.length} 个可选`}
            </span>
          </div>
          {addable.length === 0 ? (
            <div className="hint">
              这个工作区没有其他可加入的助手。新的助手在 <b>设置 → 助手</b> 里创建。
            </div>
          ) : (
            <div className="agent-picker">
              {addable.map((candidate) => (
                <button
                  key={candidate.id}
                  className="agent-option"
                  disabled={!candidate.available || busy || roomFull}
                  title={
                    roomFull
                      ? '房间已满，先移出一个助手'
                      : candidate.summary || candidate.backend
                  }
                  onClick={() => void run(() => api.addSessionAgent(sessionId, candidate.id))}
                >
                  <span>{candidate.name}</span>
                  {!candidate.available && (
                    <span className="badge">{candidate.enabled ? '离线' : '已停用'}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          <div className="hint">
            {roomFull
              ? `房间已满（${capacity!.max} 个助手），先移出一个再加入。`
              : '一个房间最多一个可写助手；其他成员以只读身份加入。'}
          </div>
        </section>
      )}

      {error && <div className="error-text">{error}</div>}

      {confirmLeader && sessionId && (
        <div className="modal-scrim" onClick={() => setConfirmLeader(null)}>
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>让「{agentDisplayName(confirmLeader)}」主答？</span>
            </div>
            <p className="reset-context-desc">
              它是远端助手：之后这个房间的默认回答由它承担，但它不能召唤本机助手；被 @ 的成员仍会回答。
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmLeader(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => {
                  const target = confirmLeader;
                  setConfirmLeader(null);
                  void run(() => api.setSessionLeader(sessionId, target.id));
                }}
              >
                移交
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmReset && sessionId && (
        <div className="modal-scrim" onClick={() => setConfirmReset(null)}>
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>清空「{agentDisplayName(confirmReset)}」的上下文？</span>
            </div>
            <p className="reset-context-desc">
              房间里的历史消息会保留；它下一次发言会从空白上下文开始，相当于新开一段对话。
            </p>
            <p className="reset-context-note">
              不会删除 runtime 自己保存的记忆（例如 Claude 的项目记忆、CLAUDE.md），那部分不归
              paboot 管。
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmReset(null)}>
                取消
              </button>
              <button
                className="btn danger"
                disabled={busy}
                onClick={() => {
                  const target = confirmReset;
                  setConfirmReset(null);
                  void run(() => api.resetAgentContext(sessionId, target.id));
                }}
              >
                清空上下文
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="assistant-detail-row">
      <span className="assistant-detail-label">{label}</span>
      <span className="assistant-detail-value" title={title}>
        {value}
      </span>
    </div>
  );
}

/** Coarse, human duration — the expanded row is for orientation, not timing. */
function formatElapsed(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${minutes % 60}m`;
}
