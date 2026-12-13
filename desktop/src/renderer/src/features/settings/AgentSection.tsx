import { useEffect, useMemo, useState } from 'react';
import { api } from '../../ipc/client';
import { useConnection } from '../../store/connection';
import { useScope } from '../../store/sessions';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { sortRuntimes } from '../../../../shared/runtime-identity';
import type {
  AgentProfileDetailDto,
  AgentProfileDto,
  AgentProfileRequest,
  PeerExposedAgentDto,
  WorkspaceDto,
} from '../../../../shared/contract';

interface RuntimeOption {
  id: string;
  name: string;
  available: boolean;
}

interface Draft {
  name: string;
  summary: string;
  /** Long-form system prompt; not shown in the room roster. */
  instructions: string;
  runtime: string;
  readOnly: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: '',
  summary: '',
  instructions: '',
  runtime: '',
  readOnly: true,
};

type ShareAccess = 'read' | 'write';

/** v1 shares only the two backends whose read path the daemon can hard-restrict. */
function canShare(agent: AgentProfileDto): boolean {
  return (
    agent.kind !== 'peer' &&
    (agent.backend === 'builtin' || (agent.backend === 'claude' && !agent.readOnly))
  );
}

function canShareRead(agent: AgentProfileDto): boolean {
  return agent.backend === 'builtin';
}

function defaultShareAccess(agent: AgentProfileDto): ShareAccess {
  return canShareRead(agent) ? 'read' : 'write';
}

/**
 * Workspace-level agent definitions.
 *
 * This is the only place an assistant is *created*: a definition is reusable
 * across sessions, so it cannot belong to one room. A session's roster only
 * decides who takes part in that room and lets the user @ them.
 */
export function AgentSection({ currentWorkspaceId }: { currentWorkspaceId?: string | null }) {
  const connectionId = useConnection((state) => state.activeId);
  const scope = useScope(connectionId);
  const workspaces = useMemo(() => scope.workspaces, [scope.workspaces]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentProfileDto[] | null>(null);
  /** The list DTO omits mechanism fields on purpose; the editor reads details. */
  const [details, setDetails] = useState<Record<string, AgentProfileDetailDto>>({});
  const [runtimes, setRuntimes] = useState<RuntimeOption[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** AI drafting is one shared request, used by both the create and edit forms. */
  const [generating, setGenerating] = useState(false);
  const [useWorkspaceContext, setUseWorkspaceContext] = useState(false);
  /** Free-form description for "AI 起草" (whole assistant, not just a field). */
  const [idea, setIdea] = useState('');
  /** The manual create fields stay collapsed until wanted (or after AI drafts). */
  const [manualOpen, setManualOpen] = useState(false);
  /** Inline editor for an existing definition; only name/summary are editable here. */
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    name: string;
    summary: string;
    instructions: string;
  }>({
    name: '',
    summary: '',
    instructions: '',
  });
  /** Cross-machine sharing: loaded lazily when the row is expanded. */
  const [sharing, setSharing] = useState<string | null>(null);
  const [exposures, setExposures] = useState<Record<string, PeerExposedAgentDto | null>>({});
  const [shareAccess, setShareAccess] = useState<Record<string, ShareAccess>>({});
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  /** Add-a-remote-assistant form; connections are per agent, not per machine. */
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [remoteLabel, setRemoteLabel] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);

  const selected: WorkspaceDto | undefined =
    workspaces.find((workspace) => workspace.id === workspaceId) ?? workspaces[0];


  useEffect(() => {
    if (workspaces.length === 0) return;
    if (workspaceId && workspaces.some((workspace) => workspace.id === workspaceId)) return;
    const initial =
      currentWorkspaceId && workspaces.some((workspace) => workspace.id === currentWorkspaceId)
        ? currentWorkspaceId
        : workspaces[0]!.id;
    setWorkspaceId(initial);
  }, [workspaceId, workspaces, currentWorkspaceId]);

  useEffect(() => {
    if (!connectionId) return;
    let live = true;
    void api.agents().then((res) => {
      if (!live || !res.ok) return;
      setRuntimes([
        { id: 'builtin', name: '内置（无需 CLI）', available: true },
        ...res.data.agents
          .filter((runtime) => runtime.id !== 'builtin')
          .map((runtime) => ({
            id: runtime.id,
            name: runtime.name || runtime.id,
            available: runtime.available,
          })),
      ]);
    });
    return () => {
      live = false;
    };
  }, [connectionId]);

  useEffect(() => {
    setDraft((current) => ({
      ...current,
      runtime:
        current.runtime ||
        (runtimes.some((runtime) => runtime.id === selected?.defaultRuntime)
          ? (selected?.defaultRuntime ?? '')
          : (runtimes[0]?.id ?? 'builtin')),
    }));
  }, [runtimes, selected?.defaultRuntime]);

  async function load(): Promise<void> {
    if (!selected) {
      setAgents([]);
      return;
    }
    const res = await api.workspaceAgents(selected.id, true);
    if (!res.ok) {
      setError(`无法读取助手列表（HTTP ${res.status}）`);
      setAgents([]);
      return;
    }
    setAgents(res.data.agents);
    setError(null);

    // Mechanism fields (readOnly) only exist on the detail endpoint. Small N,
    // and only while this settings section is on screen.
    const loaded = await Promise.all(
      res.data.agents.map(async (agent) => {
        const detail = await api.agentProfile(agent.id);
        return detail.ok ? ([agent.id, detail.data.agent] as const) : null;
      }),
    );
    setDetails(Object.fromEntries(loaded.filter((entry) => entry !== null)));
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  function errorText(res: { status: number; data: unknown }): string {
    const { apiCode, message } = apiErrorOf(res.data);
    return friendlyMessage(apiCode, res.status, message, '操作失败');
  }

  /**
   * Draft the definition with the builtin model from the current name/summary.
   * Fills the editor only; the user still edits and saves.
   */
  async function generateDefinition(target: 'create' | 'edit'): Promise<void> {
    if (!selected) return;
    const name = (target === 'create' ? draft.name : editDraft.name).trim();
    if (!name) {
      setError('先填这个名字，再生成定义');
      return;
    }
    const summary = (target === 'create' ? draft.summary : editDraft.summary).trim();
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.draftAgentDefinition(selected.id, {
        name,
        ...(summary ? { summary } : {}),
        includeWorkspace: useWorkspaceContext,
      });
      if (!res.ok) {
        setError(
          res.status === 404 ? '当前 daemon 版本不支持 AI 生成，升级后再试' : errorText(res),
        );
        return;
      }
      if (target === 'create') {
        setDraft((current) => ({ ...current, instructions: res.data.instructions }));
      } else {
        setEditDraft((current) => ({ ...current, instructions: res.data.instructions }));
      }
    } finally {
      setGenerating(false);
    }
  }

  /** Draft name + summary + definition from a description; fills the form only. */
  async function draftFromIdea(): Promise<void> {
    if (!selected) return;
    const text = idea.trim();
    if (!text) {
      setError('先描述一下你想要什么样的助手');
      return;
    }
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.draftAgentFromIdea(selected.id, {
        idea: text,
        includeWorkspace: useWorkspaceContext,
      });
      if (!res.ok) {
        setError(
          res.status === 404 ? '当前 daemon 版本不支持 AI 起草，升级后再试' : errorText(res),
        );
        return;
      }
      setDraft((current) => ({
        ...current,
        name: res.data.name,
        summary: res.data.summary,
        instructions: res.data.instructions,
      }));
      // Show the filled-in fields so the user can review before creating.
      setManualOpen(true);
    } finally {
      setGenerating(false);
    }
  }

  async function create(): Promise<void> {
    const name = draft.name.trim();
    if (!selected || !name) {
      setError('先给助手起个名字');
      return;
    }
    setBusy(true);
    setError(null);
    const body: AgentProfileRequest = {
      name,
      summary: draft.summary.trim() || undefined,
      instructions: draft.instructions.trim() || undefined,
      kind: draft.runtime === 'builtin' ? 'builtin' : 'runtime',
      runtime: draft.runtime === 'builtin' ? null : draft.runtime,
      readOnly: draft.readOnly,
    };
    const res = await api.createAgentProfile(selected.id, body);
    if (!res.ok) {
      setError(errorText(res));
      setBusy(false);
      return;
    }
    setDraft((current) => ({ ...current, name: '', summary: '', instructions: '' }));
    setIdea('');
    setNotice(`已创建「${res.data.agent.name}」。在会话里输入 @ 即可把它拉进房间。`);
    await load();
    setBusy(false);
  }

  /** Abandon the in-progress create form: clear the AI draft and collapse it. */
  function cancelCreate(): void {
    setDraft(EMPTY_DRAFT);
    setIdea('');
    setUseWorkspaceContext(false);
    setManualOpen(false);
    setError(null);
    setNotice(null);
  }

  async function startEdit(agent: AgentProfileDto): Promise<void> {
    // `instructions` only exists on the detail endpoint. Details are loaded for
    // the whole list, but fetch on demand so opening the editor can never save
    // an empty definition over a real one.
    let instructions = details[agent.id]?.instructions;
    if (instructions === undefined) {
      const res = await api.agentProfile(agent.id);
      if (res.ok) instructions = res.data.agent.instructions;
    }
    setEditing(agent.id);
    // The list DTO falls an empty summary back to the name; do not pre-fill that.
    setEditDraft({
      name: agent.name,
      summary: agent.summary === agent.name ? '' : agent.summary,
      instructions: instructions ?? '',
    });
    setError(null);
    setNotice(null);
  }

  async function saveEdit(agent: AgentProfileDto): Promise<void> {
    const name = editDraft.name.trim();
    if (!name) {
      setError('名字不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    const body: AgentProfileRequest = {
      name,
      summary: editDraft.summary.trim(),
      instructions: editDraft.instructions.trim(),
    };
    const res = await api.updateAgentProfile(agent.id, body);
    if (!res.ok) {
      setError(errorText(res));
      setBusy(false);
      return;
    }
    setEditing(null);
    setNotice(`已更新「${res.data.agent.name}」`);
    await load();
    setBusy(false);
  }

  async function setReadOnly(agent: AgentProfileDto, value: boolean): Promise<void> {
    setBusy(true);
    const body: AgentProfileRequest = { readOnly: value };
    const res = await api.updateAgentProfile(agent.id, body);
    if (!res.ok) setError(errorText(res));
    await load();
    setBusy(false);
  }

  async function remove(agent: AgentProfileDto): Promise<void> {
    const confirmed = window.confirm(
      `删除「${agent.name}」？\n\n所有会话里的这个助手也会被移除；历史消息会保留，显示为「已移除的助手」。`,
    );
    if (!confirmed) return;
    setBusy(true);
    const res = await api.deleteAgentProfile(agent.id);
    if (!res.ok) setError(errorText(res));
    else setNotice(`已删除「${agent.name}」`);
    await load();
    setBusy(false);
  }

  async function loadExposure(agentId: string): Promise<void> {
    const res = await api.peerExposure(agentId);
    if (res.ok) {
      setExposures((current) => ({ ...current, [agentId]: res.data }));
      return;
    }
    if (res.status === 404) {
      setExposures((current) => ({ ...current, [agentId]: null }));
      return;
    }
    setError(errorText(res));
  }

  function toggleShare(agent: AgentProfileDto): void {
    setError(null);
    setNotice(null);
    setInviteUrl(null);
    if (sharing === agent.id) {
      setSharing(null);
      return;
    }
    setSharing(agent.id);
    if (!(agent.id in exposures)) void loadExposure(agent.id);
  }

  async function enableShare(agent: AgentProfileDto, patch: Record<string, unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await api.setPeerExposure(agent.id, patch);
    if (!res.ok) setError(errorText(res));
    else {
      setExposures((current) => ({ ...current, [agent.id]: res.data }));
      setNotice(
        res.data.enabled
          ? `「${agent.name}」已${res.data.contract.access === 'read' ? '只读' : '可读写'}共享。`
          : `「${agent.name}」已暂停共享。`,
      );
    }
    setBusy(false);
  }

  async function makeInvite(agent: AgentProfileDto): Promise<void> {
    setBusy(true);
    setError(null);
    setInviteUrl(null);
    const res = await api.createPeerInvite(agent.id, {});
    if (!res.ok) setError(errorText(res));
    else {
      setInviteUrl(res.data.url);
      setNotice('邀请 24 小时内有效，且只能用一次。');
    }
    setBusy(false);
  }

  async function revokeAll(agent: AgentProfileDto): Promise<void> {
    if (!window.confirm(`吊销「${agent.name}」的全部跨机连接？对方需要重新邀请。`)) return;
    setBusy(true);
    setError(null);
    const res = await api.revokePeerTokens(agent.id);
    if (!res.ok) setError(errorText(res));
    else {
      setNotice(`已吊销全部连接（${res.data.revoked} 个凭证）`);
      await loadExposure(agent.id);
    }
    setBusy(false);
  }

  async function joinRemote(): Promise<void> {
    if (!selected) return;
    const url = remoteUrl.trim();
    if (!url) {
      setError('先粘贴邀请链接');
      return;
    }
    setRemoteBusy(true);
    setError(null);
    setNotice(null);
    const res = await api.joinPeer({
      url,
      workspaceId: selected.id,
      ...(remoteLabel.trim() ? { label: remoteLabel.trim() } : {}),
    });
    if (!res.ok) {
      setError(errorText(res));
      setRemoteBusy(false);
      return;
    }
    setRemoteUrl('');
    setRemoteLabel('');
    setRemoteOpen(false);
    setNotice(
      `已添加远端助手「${res.data.agents[0]?.name ?? res.data.label}」。它现在也在助手列表里，用 @ 点名即可。`,
    );
    await load();
    setRemoteBusy(false);
  }

  async function probeRemote(agent: AgentProfileDto): Promise<void> {
    const peerId = details[agent.id]?.peerId;
    if (!peerId) return;
    setBusy(true);
    const res = await api.probePeer(peerId);
    if (!res.ok) setError(errorText(res));
    else setNotice(res.data.online ? '对方在线' : '对方没有响应');
    setBusy(false);
  }

  async function removeRemote(agent: AgentProfileDto): Promise<void> {
    const peerId = details[agent.id]?.peerId;
    if (!peerId) return;
    if (!window.confirm(`断开远端助手「${agent.name}」？这台机器与对方的连接会被删除。`)) return;
    setBusy(true);
    const res = await api.removePeer(peerId);
    if (!res.ok) setError(errorText(res));
    else setNotice(`已断开「${agent.name}」`);
    await load();
    setBusy(false);
  }

  return (
    <section className="settings-section agent-section">
      <div className="section-head">
        <h3>助手</h3>
        {workspaces.length > 1 && (
          <label className="agent-workspace-picker">
            <span>工作区</span>
            <select
              className="agent-workspace"
              value={selected?.id ?? ''}
              onChange={(event) => setWorkspaceId(event.target.value)}
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="agent-lead">
        工作区级的助手定义。创建后不会自动进入任何会话——在会话里用 <b>@</b> 点名，它才会加入那个房间并回答。
      </p>

      <div className="agent-toolbar">
        <button className="btn" onClick={() => setRemoteOpen((open) => !open)}>
          {remoteOpen ? '取消添加远端助手' : '添加远端助手'}
        </button>
        <span className="hint">远端助手也是助手；一个邀请对应一个助手。</span>
      </div>
      {remoteOpen && (
        <div className="agent-remote">
          <p className="hint">
            让对方在它的助手行点「共享」并生成邀请链接。只支持同一局域网、Tailscale 或 SSH
            隧道；加入后对方的助手会出现在这个工作区。
          </p>
          <input
            value={remoteUrl}
            placeholder="paboot://join?host=…&port=…&fp=…&t=…&exp=…"
            onChange={(event) => setRemoteUrl(event.target.value)}
          />
          <input
            value={remoteLabel}
            placeholder="给它起个名字（可选），例如：公司那台"
            maxLength={40}
            onChange={(event) => setRemoteLabel(event.target.value)}
          />
          <p className="hint">
            ⚠ 它的回答由那台机器生成，消耗对方的额度；对方能使用它自己的全部工具与上下文。
          </p>
          <div className="agent-remote-actions">
            <button
              className="btn primary"
              disabled={remoteBusy || !remoteUrl.trim()}
              onClick={() => void joinRemote()}
            >
              {remoteBusy ? '正在连接…' : '添加'}
            </button>
          </div>
        </div>
      )}

      <div className="agent-list">
        {agents === null ? (
          <div className="hint">正在读取助手…</div>
        ) : agents.length === 0 ? (
          <div className="agent-empty">
            <b>还没有助手</b>
            <span className="hint">在下面创建一个，或添加远端助手。</span>
          </div>
        ) : (
          agents.map((agent) => (
            <article className="agent-card" key={agent.id}>
              <header className="agent-card-head">
                <div className="agent-card-title">
                  <b>{agent.name}</b>
                  <span className="agent-badges">
                    {details[agent.id]?.isImplicit && <span className="badge">默认</span>}
                    {agent.kind === 'peer' && <span className="badge">远程助手</span>}
                    {agent.kind === 'peer' && agent.peerAccess && (
                      <span className={`badge${agent.peerAccess === 'write' ? ' warn' : ''}`}>
                        {agent.peerAccess === 'read' ? '只读' : '可读写'}
                      </span>
                    )}
                    {agent.heavy && <span className="badge">外部 CLI</span>}
                    {!agent.enabled && <span className="badge">已停用</span>}
                    {agent.enabled && !agent.online && <span className="badge warn">当前离线</span>}
                  </span>
                </div>
                <div className="agent-card-actions">
                  {agent.kind === 'peer' ? (
                    <>
                      <button className="btn ghost" disabled={busy} onClick={() => void probeRemote(agent)}>
                        探活
                      </button>
                      <button className="btn ghost" disabled={busy} onClick={() => void removeRemote(agent)}>
                        断开
                      </button>
                    </>
                  ) : (
                    <>
                      {canShare(agent) && !details[agent.id]?.isImplicit && (
                        <button className="btn ghost" disabled={busy} onClick={() => toggleShare(agent)}>
                          {sharing === agent.id ? '收起共享' : '共享'}
                        </button>
                      )}
                      <button
                        className="btn ghost"
                        disabled={busy}
                        onClick={() =>
                          editing === agent.id ? setEditing(null) : void startEdit(agent)
                        }
                      >
                        {editing === agent.id ? '取消' : '编辑'}
                      </button>
                    </>
                  )}
                </div>
              </header>
              {editing === agent.id ? (
                <div className="agent-edit-form">
                  <input
                    value={editDraft.name}
                    placeholder="名字，例如：审阅"
                    maxLength={40}
                    onChange={(event) =>
                      setEditDraft((current) => ({ ...current, name: event.target.value }))
                    }
                  />
                  <input
                    value={editDraft.summary}
                    placeholder="一句话简介"
                    maxLength={40}
                    onChange={(event) =>
                      setEditDraft((current) => ({ ...current, summary: event.target.value }))
                    }
                  />
                  <div className="agent-instructions-field">
                    <div className="agent-field-head">
                      <span>定义（可选）</span>
                      <div className="agent-field-head-actions">
                        <label
                          className="agent-toggle"
                          title="会把「创建到」工作区的名称、端、知识标题、顶层目录名发给模型（不含文件内容）"
                        >
                          <input
                            type="checkbox"
                            checked={useWorkspaceContext}
                            onChange={(event) => setUseWorkspaceContext(event.target.checked)}
                          />
                          参考所选工作区
                        </label>
                        <button
                          className="btn ghost"
                          disabled={generating || !editDraft.name.trim()}
                          onClick={() => void generateDefinition('edit')}
                        >
                          {generating ? '生成中…' : '重写定义'}
                        </button>
                      </div>
                    </div>
                    <textarea
                      className="agent-instructions"
                      value={editDraft.instructions}
                      placeholder="告诉它它是谁、该怎么工作。会作为这个助手的系统提示，不进入房间名册。"
                      maxLength={20000}
                      rows={6}
                      onChange={(event) =>
                        setEditDraft((current) => ({ ...current, instructions: event.target.value }))
                      }
                    />
                  </div>
                  <div className="agent-edit-actions">
                    <button
                      className="btn primary"
                      disabled={busy || !editDraft.name.trim()}
                      onClick={() => void saveEdit(agent)}
                    >
                      {busy ? '正在保存…' : '保存'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="agent-summary">
                  {agent.summary || agent.backend}
                  {details[agent.id] && ` · ${details[agent.id]!.readOnly ? '只读' : '可写'}`}
                </p>
              )}
              {editing !== agent.id && details[agent.id] && !details[agent.id]!.isImplicit && (
                <footer className="agent-card-foot">
                  <label className="agent-toggle">
                    <input
                      type="checkbox"
                      checked={details[agent.id]!.readOnly}
                      disabled={busy}
                      onChange={(event) => void setReadOnly(agent, event.target.checked)}
                    />
                    只读（不改代码）
                  </label>
                  <button
                    className="btn ghost danger"
                    disabled={busy}
                    onClick={() => void remove(agent)}
                  >
                    删除
                  </button>
                </footer>
              )}

              {sharing === agent.id && canShare(agent) && (
                <div className="agent-share">
                  {!(agent.id in exposures) ? (
                    <div className="hint">正在读取共享状态…</div>
                  ) : exposures[agent.id] === null ? (
                    (() => {
                      const access = shareAccess[agent.id] ?? defaultShareAccess(agent);
                      return (
                        <>
                          <div className="hint">
                            首版是可信网络直连。只读模式不能改文件、调用 MCP 或执行 shell；
                            可读写模式等同本机执行权限，包括执行命令和读取密钥文件。
                          </div>
                          <label className="hint" style={{ display: 'flex', gap: 6 }}>
                            共享权限
                            <select
                              className="model-select"
                              value={access}
                              disabled={busy}
                              onChange={(event) =>
                                setShareAccess((current) => ({
                                  ...current,
                                  [agent.id]: event.target.value as ShareAccess,
                                }))
                              }
                            >
                              {canShareRead(agent) && <option value="read">只读（推荐）</option>}
                              <option value="write" disabled={agent.readOnly}>
                                可读写
                              </option>
                            </select>
                          </label>
                          {access === 'write' && (
                            <div className="hint danger">
                              ⚠ 可读写会开放本机 shell、文件操作和密钥读取能力，仅用于完全可信的机器。
                            </div>
                          )}
                          <div>
                            <button
                              className="btn primary"
                              disabled={busy}
                              onClick={() => void enableShare(agent, { access })}
                            >
                              开启共享
                            </button>
                          </div>
                        </>
                      );
                    })()
                  ) : (
                    (() => {
                      const exposure = exposures[agent.id]!;
                      return (
                        <>
                          <div className="hint">
                            {exposure.enabled ? '已启用' : '已暂停'} ·{' '}
                            {exposure.contract.access === 'read' ? '只读' : '可读写'} · 合同版本{' '}
                            {exposure.contract.version}
                          </div>
                          <label className="hint" style={{ display: 'flex', gap: 6 }}>
                            共享权限
                            <select
                              className="model-select"
                              value={exposure.contract.access}
                              disabled={busy}
                              onChange={(event) =>
                                void enableShare(agent, {
                                  access: event.target.value as ShareAccess,
                                })
                              }
                            >
                              {canShareRead(agent) && <option value="read">只读（推荐）</option>}
                              <option value="write" disabled={agent.readOnly}>
                                可读写
                              </option>
                            </select>
                          </label>
                          {exposure.contract.access === 'write' && (
                            <div className="hint danger">
                              ⚠ 对方可以执行命令、改文件、调用 MCP，并可能读取本机密钥；仅用于完全可信的机器。
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              className="btn"
                              disabled={busy}
                              onClick={() => void enableShare(agent, { enabled: !exposure.enabled })}
                            >
                              {exposure.enabled ? '暂停共享' : '恢复共享'}
                            </button>
                            <button className="btn" disabled={busy} onClick={() => void makeInvite(agent)}>
                              生成邀请链接
                            </button>
                            <button className="btn" disabled={busy} onClick={() => void revokeAll(agent)}>
                              吊销全部连接
                            </button>
                          </div>
                          {inviteUrl && (
                            <div className="agent-invite-row">
                              <input readOnly value={inviteUrl} />
                              <button
                                className="btn"
                                onClick={() => void navigator.clipboard.writeText(inviteUrl)}
                              >
                                复制
                              </button>
                            </div>
                          )}
                          <div className="hint">
                            ⚠ 撤销只影响之后的调用；对方已经读到的内容和记忆收不回。
                          </div>
                        </>
                      );
                    })()
                  )}
                </div>
              )}
            </article>
          ))
        )}
      </div>

      <div className="agent-create">
        <div className="agent-create-head">
          <b>新建助手</b>
          <span className="hint">
            简介会展示给用户，也会进入其他 agent 的房间名册——写「能做什么」而不是「很强大」。
          </span>
          {selected && (
            <span className="agent-create-workspace">
              创建到：
              {workspaces.length > 1 ? (
                <select
                  className="agent-workspace"
                  value={selected.id}
                  onChange={(event) => setWorkspaceId(event.target.value)}
                  aria-label="创建到的工作区"
                >
                  {workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
              ) : (
                <b>{selected.name}</b>
              )}
            </span>
          )}
        </div>
        <div className="agent-idea">
          <textarea
            value={idea}
            placeholder="描述你想要的助手：它帮你做什么、关注什么、不要做什么…"
            maxLength={1000}
            rows={2}
            onChange={(event) => setIdea(event.target.value)}
          />
          <div className="agent-idea-actions">
            <label
              className="agent-toggle"
              title="会把「创建到」工作区的名称、端、知识标题、顶层目录名发给模型（不含文件内容）"
            >
              <input
                type="checkbox"
                checked={useWorkspaceContext}
                onChange={(event) => setUseWorkspaceContext(event.target.checked)}
              />
              参考所选工作区
            </label>
            <button
              className="btn primary"
              disabled={generating || !idea.trim()}
              onClick={() => void draftFromIdea()}
            >
              {generating ? '起草中…' : 'AI 起草'}
            </button>
          </div>
          <span className="hint">AI 会生成名称、简介和定义填到下面的表单里，你可以再改。</span>
        </div>
        <div className="agent-manual-toggle">
          <button className="btn ghost" onClick={() => setManualOpen((open) => !open)}>
            {manualOpen ? '收起手动填写' : '手动填写'}
          </button>
          {!manualOpen && <span className="hint">不想用 AI 就手动填</span>}
        </div>
        {manualOpen && (
          <>
        <div className="agent-create-grid">
          <div className="agent-create-row">
            <input
              value={draft.name}
              placeholder="名字，例如：审阅"
              maxLength={40}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            />
            <select
              className="model-select"
              value={draft.runtime}
              onChange={(event) => setDraft((current) => ({ ...current, runtime: event.target.value }))}
            >
              {sortRuntimes(
                runtimes
                  // Only installed runtimes, but never hide the current value.
                  .filter((runtime) => runtime.available || runtime.id === draft.runtime),
              ).map((runtime) => (
                <option key={runtime.id} value={runtime.id} disabled={!runtime.available}>
                  {runtime.name}
                  {runtime.available ? '' : '（不可用）'}
                </option>
              ))}
            </select>
          </div>
          <input
            value={draft.summary}
            placeholder="一句话简介，例如：审查改动，指出问题，不改代码"
            maxLength={40}
            onChange={(event) => setDraft((current) => ({ ...current, summary: event.target.value }))}
          />
          <div className="agent-instructions-field">
            <div className="agent-field-head">
              <span>定义（可选）</span>
              <div className="agent-field-head-actions">
                <button
                  className="btn ghost"
                  disabled={generating || !draft.name.trim()}
                  onClick={() => void generateDefinition('create')}
                >
                  {generating ? '生成中…' : '重写定义'}
                </button>
              </div>
            </div>
            <textarea
              className="agent-instructions"
              value={draft.instructions}
              placeholder="告诉它它是谁、该怎么工作。会作为这个助手的系统提示，不进入房间名册。"
              maxLength={20000}
              rows={6}
              onChange={(event) =>
                setDraft((current) => ({ ...current, instructions: event.target.value }))
              }
            />
          </div>
        </div>
        <label className="agent-toggle">
          <input
            type="checkbox"
            checked={draft.readOnly}
            onChange={(event) =>
              setDraft((current) => ({ ...current, readOnly: event.target.checked }))
            }
          />
          只读（可以读代码、给建议，但不修改文件）
        </label>
        <div className="agent-create-actions">
          <button className="btn" disabled={busy} onClick={cancelCreate}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={busy || !draft.name.trim() || !draft.runtime}
            onClick={() => void create()}
          >
            {busy ? '正在处理…' : '创建'}
          </button>
        </div>
          </>
        )}
      </div>

      {notice && <div className="agent-notice">{notice}</div>}
      {error && <div className="error-text">{error}</div>}
    </section>
  );
}
