import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { api } from '../../ipc/client';
import { useConnection } from '../../store/connection';
import { useScope } from '../../store/sessions';
import { Icon } from '../../ui/Icon';
import { RuntimeIcon } from '../../ui/RuntimeIcon';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { runtimeIdentity, sortRuntimes } from '../../../../shared/runtime-identity';
import { sharingButtonLabel, sharingStatusLabel } from './agentSharing';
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

type RetentionMode = 'forever' | '3' | '7' | '14' | '30' | '90' | 'custom';
const RETENTION_PRESETS = ['3', '7', '14', '30', '90'] as const;

interface Draft {
  name: string;
  summary: string;
  /** Long-form system prompt; not shown in the room roster. */
  instructions: string;
  runtime: string;
  readOnly: boolean;
  retentionMode: RetentionMode;
  retentionCustom: string;
}

const EMPTY_DRAFT: Draft = {
  name: '',
  summary: '',
  instructions: '',
  runtime: '',
  readOnly: true,
  retentionMode: '7',
  retentionCustom: '7',
};

function retentionDraftFromDays(
  days: number | null | undefined,
): { retentionMode: RetentionMode; retentionCustom: string } {
  if (days == null) return { retentionMode: 'forever', retentionCustom: '30' };
  const text = String(days);
  if ((RETENTION_PRESETS as readonly string[]).includes(text)) {
    return { retentionMode: text as RetentionMode, retentionCustom: text };
  }
  return { retentionMode: 'custom', retentionCustom: text };
}

function resolveRetentionDays(
  mode: RetentionMode,
  custom: string,
): { ok: true; days: number | null } | { ok: false; error: string } {
  if (mode === 'forever') return { ok: true, days: null };
  if (mode !== 'custom') return { ok: true, days: Number(mode) };
  const trimmed = custom.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '保留天数请填写 1～365 之间的整数' };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 365) {
    return { ok: false, error: '保留天数请填写 1～365 之间的整数' };
  }
  return { ok: true, days: value };
}

function BotOptionsRow({
  showReadOnly,
  readOnly,
  onReadOnlyChange,
  retentionMode,
  retentionCustom,
  onRetentionChange,
  disabled,
}: {
  showReadOnly: boolean;
  readOnly: boolean;
  onReadOnlyChange?: (value: boolean) => void;
  retentionMode: RetentionMode;
  retentionCustom: string;
  onRetentionChange: (next: { retentionMode: RetentionMode; retentionCustom: string }) => void;
  disabled?: boolean;
}) {
  return (
    <div className="agent-options-block">
      <div className={`agent-options-grid${showReadOnly ? '' : ' is-single'}`}>
        {showReadOnly && onReadOnlyChange && (
          <div className="agent-option-cell">
            <span className="agent-option-label">代码权限</span>
            <div className="agent-seg" role="radiogroup" aria-label="代码权限">
              <button
                type="button"
                role="radio"
                aria-checked={readOnly}
                title="只读（不改代码）"
                className={`agent-seg-btn${readOnly ? ' active' : ''}`}
                disabled={disabled}
                onClick={() => onReadOnlyChange(true)}
              >
                只读
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!readOnly}
                title="可写（允许修改文件）"
                className={`agent-seg-btn${!readOnly ? ' active' : ''}`}
                disabled={disabled}
                onClick={() => onReadOnlyChange(false)}
              >
                可写
              </button>
            </div>
          </div>
        )}
        <div className="agent-option-cell">
          <span className="agent-option-label">1:1 聊天记录保留</span>
          <div className="agent-retention-controls">
            <select
              className="model-select"
              aria-label="1:1 聊天记录保留"
              value={retentionMode}
              disabled={disabled}
              onChange={(event) => {
                const nextMode = event.target.value as RetentionMode;
                onRetentionChange({
                  retentionMode: nextMode,
                  retentionCustom:
                    nextMode === 'custom'
                      ? retentionCustom || '30'
                      : nextMode === 'forever'
                        ? retentionCustom
                        : nextMode,
                });
              }}
            >
              <option value="forever">永久保留</option>
              <option value="3">最近 3 天</option>
              <option value="7">最近 7 天</option>
              <option value="14">最近 14 天</option>
              <option value="30">最近 30 天</option>
              <option value="90">最近 90 天</option>
              <option value="custom">自定义天数…</option>
            </select>
            {retentionMode === 'custom' && (
              <label className="agent-retention-custom">
                <input
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  aria-label="自定义保留天数"
                  value={retentionCustom}
                  disabled={disabled}
                  onChange={(event) =>
                    onRetentionChange({
                      retentionMode: 'custom',
                      retentionCustom: event.target.value,
                    })
                  }
                />
                <span>天</span>
              </label>
            )}
          </div>
        </div>
      </div>
      <span className="hint">
        超期后后台自动清理该 Bot 1:1 对话的历史展示记录与过期附件，不影响当前模型上下文。
      </span>
    </div>
  );
}

type ShareAccess = 'read' | 'write';
type AgentFilter = 'all' | 'local' | 'remote' | 'shared';

function isSpaceManager(agent: { systemRole?: string | null } | null | undefined): boolean {
  return agent?.systemRole === 'space_manager';
}

/** v1 shares only the two backends whose read path the daemon can hard-restrict. */
function canShare(agent: AgentProfileDto): boolean {
  return (
    agent.kind !== 'peer' &&
    !isSpaceManager(agent) &&
    (agent.backend === 'builtin' || (agent.backend === 'claude' && !agent.readOnly))
  );
}

function canShareRead(agent: AgentProfileDto): boolean {
  return agent.backend === 'builtin';
}

function defaultShareAccess(agent: AgentProfileDto): ShareAccess {
  return canShareRead(agent) ? 'read' : 'write';
}

function backendLabel(backend: string): string {
  switch (backend) {
    case 'builtin':
      return 'Builtin';
    case 'claude':
      return 'Claude';
    case 'codex':
      return 'Codex';
    case 'deepseek':
      return 'DeepSeek';
    case 'antigravity':
      return 'Antigravity';
    case 'peer':
      return '远端';
    default:
      return backend;
  }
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
  /** Inline editor for an existing definition (name, runtime, summary, instructions). */
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    name: string;
    summary: string;
    instructions: string;
    runtime: string;
    readOnly: boolean;
    retentionMode: RetentionMode;
    retentionCustom: string;
  }>({
    name: '',
    summary: '',
    instructions: '',
    runtime: 'builtin',
    readOnly: true,
    retentionMode: 'forever',
    retentionCustom: '30',
  });
  /** Cross-machine sharing: loaded with the list and refreshed after mutations. */
  const [sharing, setSharing] = useState<string | null>(null);
  const [exposures, setExposures] = useState<Record<string, PeerExposedAgentDto | null>>({});
  const [shareAccess, setShareAccess] = useState<Record<string, ShareAccess>>({});
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  /** Add-a-remote-assistant form; connections are per agent, not per machine. */
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [remoteLabel, setRemoteLabel] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [agentFilter, setAgentFilter] = useState<AgentFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const loadGeneration = useRef(0);

  const selected: WorkspaceDto | undefined =
    workspaces.find((workspace) => workspace.id === workspaceId) ?? workspaces[0];

  const localCount = useMemo(
    () => agents?.filter((agent) => agent.kind !== 'peer').length ?? 0,
    [agents],
  );
  const remoteCount = useMemo(
    () => agents?.filter((agent) => agent.kind === 'peer').length ?? 0,
    [agents],
  );
  const sharedCount = useMemo(
    () => agents?.filter((agent) => exposures[agent.id]?.enabled).length ?? 0,
    [agents, exposures],
  );
  const visibleAgents = useMemo(() => {
    if (!agents) return [];
    switch (agentFilter) {
      case 'local':
        return agents.filter((agent) => agent.kind !== 'peer');
      case 'remote':
        return agents.filter((agent) => agent.kind === 'peer');
      case 'shared':
        return agents.filter((agent) => exposures[agent.id]?.enabled);
      default:
        return agents;
    }
  }, [agents, agentFilter, exposures]);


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
    setSharing(null);
    setEditing(null);
    setExposures({});
    setInviteUrl(null);
    setRemoteOpen(false);
    setCreateOpen(false);
    setAgentFilter('all');
    setNotice(null);
    setError(null);
  }, [selected?.id]);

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
    const generation = ++loadGeneration.current;
    if (!selected) {
      setAgents([]);
      setExposures({});
      return;
    }
    const res = await api.workspaceAgents(selected.id, true);
    if (generation !== loadGeneration.current) return;
    if (!res.ok) {
      setError(`无法读取 Bot 列表（HTTP ${res.status}）`);
      setAgents([]);
      setExposures({});
      return;
    }
    setAgents(res.data.agents);
    setError(null);

    // Mechanism fields (readOnly) only exist on the detail endpoint. Small N,
    // and only while this settings section is on screen. Sharing state is
    // loaded with the same pass so a daemon restart cannot hide an exposure
    // behind the collapsed sharing panel.
    const [loadedDetails, loadedExposures] = await Promise.all([
      Promise.all(
        res.data.agents.map(async (agent) => {
          const detail = await api.agentProfile(agent.id);
          return detail.ok ? ([agent.id, detail.data.agent] as const) : null;
        }),
      ),
      Promise.all(
        res.data.agents
          .filter((agent) => canShare(agent) && !agent.isImplicit)
          .map(async (agent) => {
            const exposure = await api.peerExposure(agent.id);
            return [agent.id, exposure.ok ? exposure.data : null] as const;
          }),
      ),
    ]);
    if (generation !== loadGeneration.current) return;
    setDetails(Object.fromEntries(loadedDetails.filter((entry) => entry !== null)));
    setExposures(Object.fromEntries(loadedExposures));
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
      setError('先描述一下你想要什么样的 Bot');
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
      setError('先给 Bot 起个名字');
      return;
    }
    const retention = resolveRetentionDays(draft.retentionMode, draft.retentionCustom);
    if (!retention.ok) {
      setError(retention.error);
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
      historyRetentionDays: retention.days,
    };
    const res = await api.createAgentProfile(selected.id, body);
    if (!res.ok) {
      setError(errorText(res));
      setBusy(false);
      return;
    }
    setDraft((current) => ({
      ...current,
      name: '',
      summary: '',
      instructions: '',
      retentionMode: '7',
      retentionCustom: '7',
    }));
    setIdea('');
    setNotice(`已创建「${res.data.agent.name}」。在会话里输入 @ 即可把它拉进房间。`);
    setCreateOpen(false);
    await load();
    setBusy(false);
  }

  /** Abandon the in-progress create form: clear the AI draft and collapse it. */
  function cancelCreate(): void {
    setDraft(EMPTY_DRAFT);
    setIdea('');
    setUseWorkspaceContext(false);
    setManualOpen(false);
    setCreateOpen(false);
    setError(null);
    setNotice(null);
  }

  async function startEdit(agent: AgentProfileDto): Promise<void> {
    // `instructions` only exists on the detail endpoint. Details are loaded for
    // the whole list, but fetch on demand so opening the editor can never save
    // an empty definition over a real one.
    let instructions = details[agent.id]?.instructions;
    let readOnly = details[agent.id]?.readOnly ?? agent.readOnly ?? false;
    let historyRetentionDays =
      details[agent.id]?.historyRetentionDays ?? agent.historyRetentionDays ?? null;
    if (instructions === undefined) {
      const res = await api.agentProfile(agent.id);
      if (res.ok) {
        instructions = res.data.agent.instructions;
        readOnly = res.data.agent.readOnly;
        historyRetentionDays = res.data.agent.historyRetentionDays ?? null;
      }
    }
    setEditing(agent.id);
    // The list DTO falls an empty summary back to the name; do not pre-fill that.
    setEditDraft({
      name: agent.name,
      summary: agent.summary === agent.name ? '' : agent.summary,
      instructions: instructions ?? '',
      runtime: agent.backend || 'builtin',
      readOnly,
      ...retentionDraftFromDays(historyRetentionDays),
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
    const retention = resolveRetentionDays(editDraft.retentionMode, editDraft.retentionCustom);
    if (!retention.ok) {
      setError(retention.error);
      return;
    }
    setBusy(true);
    setError(null);
    const body: AgentProfileRequest = {
      name,
      summary: editDraft.summary.trim(),
      instructions: editDraft.instructions.trim(),
      historyRetentionDays: retention.days,
      ...(agent.kind !== 'peer' && !agent.isImplicit
        ? {
            readOnly: editDraft.readOnly,
            ...(!isSpaceManager(agent) && editDraft.runtime
              ? {
                  kind: editDraft.runtime === 'builtin' ? 'builtin' : 'runtime',
                  runtime: editDraft.runtime === 'builtin' ? null : editDraft.runtime,
                }
              : {}),
          }
        : {}),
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

  const editingAgent = useMemo(
    () => (editing ? (agents?.find((agent) => agent.id === editing) ?? null) : null),
    [agents, editing],
  );
  const editingDetail = editingAgent ? details[editingAgent.id] : undefined;

  useEffect(() => {
    if (!editing && !createOpen && !remoteOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (editing && !busy) {
        setEditing(null);
      } else if (createOpen && !busy) {
        cancelCreate();
      } else if (remoteOpen && !remoteBusy) {
        setRemoteOpen(false);
        setError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, createOpen, remoteOpen, busy, remoteBusy]);

  async function toggleEnabled(agent: AgentProfileDto): Promise<void> {
    setBusy(true);
    setError(null);
    const nextEnabled = !agent.enabled;
    const res = await api.updateAgentProfile(agent.id, { enabled: nextEnabled });
    if (!res.ok) setError(errorText(res));
    else setNotice(nextEnabled ? `已启用「${agent.name}」` : `已停用「${agent.name}」`);
    await load();
    setBusy(false);
  }

  async function remove(agent: AgentProfileDto): Promise<void> {
    const confirmed = window.confirm(
      `删除「${agent.name}」？\n\n• 它的 1:1 常驻对话（含全部历史消息、附件、快捷输入与 runtime 原生会话记录）会一并永久删除，无法恢复。\n• 它曾参与过的群聊历史会保留，显示为「已移除的 Bot」。`,
    );
    if (!confirmed) return;
    setBusy(true);
    const res = await api.deleteAgentProfile(agent.id);
    if (!res.ok) setError(errorText(res));
    else {
      if (editing === agent.id) setEditing(null);
      setNotice(`已删除「${agent.name}」`);
    }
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
      `已添加远端 Bot「${res.data.agents[0]?.name ?? res.data.label}」。它现在也在 Bots 列表里，用 @ 点名即可。`,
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
    if (
      !window.confirm(
        `断开远端 Bot「${agent.name}」？\n\n• 这台机器与对方的连接会被删除，它的 1:1 常驻对话记录也会一并清除。\n• 它曾参与过的群聊历史会保留。`,
      )
    ) {
      return;
    }
    setBusy(true);
    const res = await api.removePeer(peerId);
    if (!res.ok) setError(errorText(res));
    else setNotice(`已断开「${agent.name}」`);
    await load();
    setBusy(false);
  }

  return (
    <section className="settings-section agent-section">
      <header className="agent-hero">
        <div className="agent-hero-copy">
          <div className="agent-hero-title">
            <h3>Bots</h3>
            {agents !== null && <span className="agent-total">{agents.length}</span>}
          </div>
          <p className="agent-lead">
            左侧栏点击 Bot 头像可随时 1:1 对话；在普通会话中用 <kbd>@</kbd> 点名即可拉入协作。
          </p>
        </div>
        <div className="agent-hero-actions">
          <label className="agent-workspace-picker">
            <span>工作区</span>
            <select
              className="agent-workspace"
              value={selected?.id ?? ''}
              disabled={workspaces.length <= 1}
              onChange={(event) => setWorkspaceId(event.target.value)}
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn ghost"
            onClick={() => {
              setError(null);
              setNotice(null);
              setRemoteOpen(true);
            }}
          >
            <Icon name="plus" size={13} />
            添加远端
          </button>
          <button
            className="btn primary"
            onClick={() => {
              setError(null);
              setNotice(null);
              setCreateOpen(true);
            }}
          >
            <Icon name="plus" size={13} />
            新建 Bot
          </button>
        </div>
      </header>

      {notice && (
        <div className="agent-feedback">
          <Icon name="check" size={14} />
          <span>{notice}</span>
          <button
            className="icon-btn agent-feedback-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => setNotice(null)}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
      {error && !editingAgent && !createOpen && !remoteOpen && (
        <div className="agent-feedback error">
          <Icon name="alert" size={14} />
          <span>{error}</span>
          <button
            className="icon-btn agent-feedback-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => setError(null)}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}

      <div className="agent-filterbar">
        <div className="agent-filters" role="group" aria-label="筛选 Bot">
          {(
            [
              ['all', '全部', agents?.length ?? 0],
              ['local', '本机', localCount],
              ['remote', '远端', remoteCount],
              ['shared', '共享中', sharedCount],
            ] as const
          ).map(([filter, label, count]) => (
            <button
              key={filter}
              className={`agent-filter${agentFilter === filter ? ' active' : ''}`}
              aria-pressed={agentFilter === filter}
              onClick={() => setAgentFilter(filter)}
            >
              {label}
              <span>{count}</span>
            </button>
          ))}
        </div>
        {sharedCount > 0 && (
          <span className="agent-filter-summary">{sharedCount} 个 Bot 正在被远端调用</span>
        )}
      </div>

      <div className="agent-list" role="list">
        {agents === null ? (
          <div className="agent-loading" aria-label="正在读取 Bots">
            <span />
            <span />
            <span />
          </div>
        ) : visibleAgents.length === 0 ? (
          <div className="agent-empty">
            <b>{agents.length === 0 ? '还没有 Bot' : '没有符合条件的 Bot'}</b>
            <span className="hint">
              {agents.length === 0
                ? '创建一个本机 Bot，或添加另一台机器共享的 Bot。'
                : '换一个筛选条件查看全部 Bot。'}
            </span>
            {agents.length === 0 ? (
              <button
                className="btn primary"
                onClick={() => {
                  setRemoteOpen(false);
                  setCreateOpen(true);
                }}
              >
                <Icon name="plus" size={13} />
                新建第一个 Bot
              </button>
            ) : (
              <button className="btn ghost" onClick={() => setAgentFilter('all')}>
                查看全部
              </button>
            )}
          </div>
        ) : (
          visibleAgents.map((agent) => {
            const detail = details[agent.id];
            const exposure = exposures[agent.id];
            const shareSelection = shareAccess[agent.id] ?? defaultShareAccess(agent);
            const identity = runtimeIdentity(agent.backend);
            const isReadOnly = detail?.readOnly ?? agent.readOnly ?? false;
            const retentionDays = detail?.historyRetentionDays ?? agent.historyRetentionDays ?? null;
            return (
              <article
                className={`agent-card${sharing === agent.id ? ' is-sharing' : ''}`}
                key={agent.id}
                role="listitem"
              >
              <header className="agent-card-head">
                <div className="agent-identity">
                  <span
                    className={`agent-avatar${agent.kind === 'peer' ? ' is-remote' : ''}`}
                    style={
                      agent.kind === 'peer'
                        ? undefined
                        : ({ '--bot-accent': identity.color } as CSSProperties)
                    }
                    aria-hidden="true"
                  >
                    {(agent.name.trim()[0] ?? '?').toUpperCase()}
                  </span>
                  <div className="agent-card-main">
                    <div className="agent-card-title">
                      <b>{agent.name}</b>
                      <span className="agent-badges">
                        {isSpaceManager(agent) && <span className="badge share">内置管家</span>}
                        {detail?.isImplicit && <span className="badge">默认</span>}
                        {agent.kind === 'peer' && <span className="badge">远端</span>}
                        {exposure && (
                          <span
                            className={`badge${
                              !exposure.enabled
                                ? ' subtle'
                                : exposure.contract.access === 'write'
                                  ? ' warn'
                                  : ' share'
                            }`}
                          >
                            {sharingStatusLabel(exposure)}
                          </span>
                        )}
                        {agent.heavy && <span className="badge">外部 CLI</span>}
                        {!agent.enabled && <span className="badge">已停用</span>}
                        {agent.enabled && !agent.online && (
                          <span className="badge warn">离线</span>
                        )}
                      </span>
                    </div>
                    <p className="agent-summary">
                      {agent.summary && agent.summary !== agent.name ? agent.summary : '暂无简介'}
                    </p>
                    <div className="agent-card-meta">
                      <span className="agent-meta-pill">
                        <RuntimeIcon id={agent.backend} size={11} />
                        {backendLabel(agent.backend)}
                      </span>
                      {agent.kind === 'peer' ? (
                        <span
                          className={`agent-meta-pill${agent.peerAccess === 'write' ? ' is-warn' : ''}`}
                        >
                          {agent.peerAccess === 'write' ? '远端可写' : '远端只读'}
                        </span>
                      ) : (
                        <span className={`agent-meta-pill${isReadOnly ? '' : ' is-write'}`}>
                          {isReadOnly ? '只读' : '可写'}
                        </span>
                      )}
                      <span className="agent-meta-pill">
                        {retentionDays != null ? `1:1 保留 ${retentionDays} 天` : '1:1 永久保留'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="agent-card-actions">
                  {agent.kind === 'peer' ? (
                    <>
                      <button className="btn ghost" disabled={busy} onClick={() => void probeRemote(agent)}>
                        探活
                      </button>
                      <button
                        className="btn ghost"
                        disabled={busy}
                        onClick={() => void startEdit(agent)}
                      >
                        <Icon name="pencil" size={12} />
                        编辑
                      </button>
                      <button className="btn ghost danger" disabled={busy} onClick={() => void removeRemote(agent)}>
                        断开
                      </button>
                    </>
                  ) : (
                    <>
                      {canShare(agent) && !detail?.isImplicit && (
                        <button className="btn ghost" disabled={busy} onClick={() => toggleShare(agent)}>
                          {sharingButtonLabel(sharing === agent.id, exposure)}
                        </button>
                      )}
                      <button
                        className="btn ghost"
                        disabled={busy}
                        onClick={() => void startEdit(agent)}
                      >
                        <Icon name="pencil" size={12} />
                        编辑
                      </button>
                      {isSpaceManager(agent) && (
                        <button
                          className="btn ghost"
                          disabled={busy}
                          onClick={() => void toggleEnabled(agent)}
                        >
                          {agent.enabled ? '停用' : '启用'}
                        </button>
                      )}
                      {!detail?.isImplicit && !isSpaceManager(agent) && (
                        <button
                          className="icon-btn agent-card-delete"
                          title={`删除「${agent.name}」`}
                          aria-label={`删除「${agent.name}」`}
                          disabled={busy}
                          onClick={() => void remove(agent)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </header>

              {sharing === agent.id && canShare(agent) && (
                <div className="agent-share">
                  {exposure === undefined ? (
                    <div className="agent-share-loading">正在读取共享状态…</div>
                  ) : exposure === null ? (
                    <>
                      <div className="agent-share-head">
                        <div className="agent-share-title">
                          <b>启用远端共享</b>
                          <span>允许另一台 paboot 在会话中用 @ 点名这个 Bot。</span>
                        </div>
                      </div>
                      <div className="agent-share-grid">
                        <label className="agent-share-field">
                          <span>访问权限</span>
                          <select
                            className="model-select"
                            value={shareSelection}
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
                        <div className="agent-share-note">
                          <span>当前选择</span>
                          <b>
                            {shareSelection === 'read'
                              ? '只能读取工作区内的允许文件，不提供 Bash 和写入。'
                              : '可执行命令、修改文件并调用 MCP，仅用于完全可信的机器。'}
                          </b>
                        </div>
                      </div>
                      {shareSelection === 'write' && (
                        <div className="agent-warning danger">
                          <Icon name="alert" size={14} />
                          <span>
                            可读写等同于本机执行权限，包括读取本机密钥文件。
                          </span>
                        </div>
                      )}
                      <div className="agent-share-actions">
                        <button
                          className="btn primary"
                          disabled={busy}
                          onClick={() => void enableShare(agent, { access: shareSelection })}
                        >
                          开启共享
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="agent-share-head">
                        <div className="agent-share-title">
                          <b>共享设置</b>
                          <span>
                            合同版本 {exposure.contract.version} ·{' '}
                            {exposure.hasTokens ? '已有可用连接凭证' : '还没有连接凭证'}
                          </span>
                        </div>
                        <span
                          className={`badge${
                            !exposure.enabled
                              ? ' subtle'
                              : exposure.contract.access === 'write'
                                ? ' warn'
                                : ' share'
                          }`}
                        >
                          {sharingStatusLabel(exposure)}
                        </span>
                      </div>
                      <div className="agent-share-grid">
                        <label className="agent-share-field">
                          <span>访问权限</span>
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
                        <div className="agent-share-note">
                          <span>当前状态</span>
                          <b>
                            {exposure.enabled
                              ? '远端可以发起新的调用'
                              : '已有调用仍可收尾，新调用会被拒绝'}
                          </b>
                        </div>
                      </div>
                      {exposure.contract.access === 'write' && (
                        <div className="agent-warning danger">
                          <Icon name="alert" size={14} />
                          <span>
                            对方可以执行命令、改文件、调用 MCP，并可能读取本机密钥；仅用于完全可信的机器。
                          </span>
                        </div>
                      )}
                      <div className="agent-share-actions">
                        <button
                          className="btn primary"
                          disabled={busy || !exposure.enabled}
                          onClick={() => void makeInvite(agent)}
                        >
                          生成邀请链接
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => void enableShare(agent, { enabled: !exposure.enabled })}
                        >
                          {exposure.enabled ? '暂停共享' : '恢复共享'}
                        </button>
                        <button
                          className="btn ghost danger agent-share-danger"
                          disabled={busy || !exposure.hasTokens}
                          onClick={() => void revokeAll(agent)}
                        >
                          吊销全部连接
                        </button>
                      </div>
                      {inviteUrl && (
                        <div className="agent-invite-row">
                          <input
                            readOnly
                            aria-label="邀请链接"
                            value={inviteUrl}
                          />
                          <button
                            className="btn ghost"
                            onClick={() => void navigator.clipboard.writeText(inviteUrl)}
                          >
                            <Icon name="copy" size={13} />
                            复制
                          </button>
                        </div>
                      )}
                      <div className="agent-share-hint">
                        <Icon name="alert" size={13} />
                        吊销只影响之后的调用；对方已经读到的内容和记忆无法收回。
                      </div>
                    </>
                  )}
                </div>
              )}
              </article>
            );
          })
        )}
      </div>

      {remoteOpen && (
        <div
          className="modal-scrim"
          onClick={() => {
            if (!remoteBusy) {
              setRemoteOpen(false);
              setError(null);
            }
          }}
        >
          <div
            className="modal agent-edit-modal"
            role="dialog"
            aria-modal="true"
            aria-label="添加远端 Bot"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>添加远端 Bot</span>
              <button
                className="icon-btn"
                title="关闭"
                aria-label="关闭添加远端 Bot"
                disabled={remoteBusy}
                onClick={() => {
                  setRemoteOpen(false);
                  setError(null);
                }}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="agent-edit-modal-body">
              <span className="hint">
                粘贴另一台机器生成的邀请链接。一个邀请只能加入一个 Bot。
              </span>
              <div className="agent-remote-grid">
                <label className="agent-input-field agent-remote-url">
                  <span>邀请链接</span>
                  <input
                    value={remoteUrl}
                    autoFocus
                    placeholder="paboot://join?host=…&port=…&fp=…&t=…&exp=…"
                    onChange={(event) => setRemoteUrl(event.target.value)}
                  />
                </label>
                <label className="agent-input-field">
                  <span>本机名称（可选）</span>
                  <input
                    value={remoteLabel}
                    placeholder="例如：公司那台"
                    maxLength={40}
                    onChange={(event) => setRemoteLabel(event.target.value)}
                  />
                </label>
              </div>
              <div className="agent-warning">
                <Icon name="alert" size={14} />
                <span>
                  回答由对方机器生成并消耗对方额度；对方可以使用它自己的全部工具与上下文。
                </span>
              </div>
              {error && <div className="error-text">{error}</div>}
            </div>
            <div className="modal-actions agent-edit-modal-foot">
              <button
                className="btn"
                disabled={remoteBusy}
                onClick={() => {
                  setRemoteOpen(false);
                  setError(null);
                }}
              >
                取消
              </button>
              <button
                className="btn primary"
                disabled={remoteBusy || !remoteUrl.trim()}
                onClick={() => void joinRemote()}
              >
                {remoteBusy ? '正在连接…' : '添加远端 Bot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <div
          className="modal-scrim"
          onClick={() => {
            if (!busy) cancelCreate();
          }}
        >
          <div
            className="modal agent-edit-modal"
            role="dialog"
            aria-modal="true"
            aria-label="新建 Bot"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>新建 Bot</span>
              <div className="agent-modal-head-right">
                {selected && (
                  <span className="agent-create-workspace">
                    创建到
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
                <button
                  className="icon-btn"
                  title="关闭"
                  aria-label="关闭新建 Bot"
                  disabled={busy}
                  onClick={cancelCreate}
                >
                  <Icon name="x" size={15} />
                </button>
              </div>
            </div>
            <div className="agent-edit-modal-body">
              <div className="agent-idea">
                <textarea
                  value={idea}
                  autoFocus
                  placeholder="描述你想要的 Bot：它帮你做什么、关注什么、不要做什么…"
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
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, name: event.target.value }))
                        }
                      />
                      <select
                        className="model-select"
                        value={draft.runtime}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, runtime: event.target.value }))
                        }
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
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, summary: event.target.value }))
                      }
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
                        placeholder="告诉它它是谁、该怎么工作。会作为这个 Bot 的系统提示，不进入房间名册。"
                        maxLength={20000}
                        rows={6}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, instructions: event.target.value }))
                        }
                      />
                    </div>
                  </div>
                  <BotOptionsRow
                    showReadOnly
                    readOnly={draft.readOnly}
                    onReadOnlyChange={(value) => setDraft((current) => ({ ...current, readOnly: value }))}
                    retentionMode={draft.retentionMode}
                    retentionCustom={draft.retentionCustom}
                    onRetentionChange={(next) => setDraft((current) => ({ ...current, ...next }))}
                    disabled={busy}
                  />
                </>
              )}
              {error && <div className="error-text">{error}</div>}
            </div>
            <div className="modal-actions agent-edit-modal-foot">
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
          </div>
        </div>
      )}

      {editingAgent && (
        <div
          className="modal-scrim"
          onClick={() => {
            if (!busy) setEditing(null);
          }}
        >
          <div
            className="modal agent-edit-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`编辑 ${editingAgent.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>编辑「{editingAgent.name}」</span>
              <button
                className="icon-btn"
                title="关闭"
                aria-label="关闭编辑弹窗"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="agent-edit-modal-body">
              <div className="agent-create-row">
                <input
                  value={editDraft.name}
                  placeholder="名字，例如：审阅"
                  maxLength={40}
                  autoFocus
                  onChange={(event) =>
                    setEditDraft((current) => ({ ...current, name: event.target.value }))
                  }
                />
                {editingAgent.kind !== 'peer' &&
                  !editingAgent.isImplicit &&
                  !isSpaceManager(editingAgent) && (
                  <select
                    className="model-select"
                    aria-label="运行时"
                    value={editDraft.runtime}
                    onChange={(event) =>
                      setEditDraft((current) => ({ ...current, runtime: event.target.value }))
                    }
                  >
                    {sortRuntimes(
                      runtimes.filter(
                        (runtime) => runtime.available || runtime.id === editDraft.runtime,
                      ),
                    ).map((runtime) => (
                      <option key={runtime.id} value={runtime.id} disabled={!runtime.available}>
                        {runtime.name}
                        {runtime.available ? '' : '（不可用）'}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {isSpaceManager(editingAgent) && (
                <span className="hint">
                  空间管家固定基于 Builtin 内置运行时运行（可在对话中自由切换 Builtin 模型），不支持删除或跨机共享。
                </span>
              )}
              {editingAgent.kind !== 'peer' &&
                !editingAgent.isImplicit &&
                !isSpaceManager(editingAgent) &&
                editDraft.runtime !== editingAgent.backend && (
                  <span className="hint">
                    切换运行时会重置该 Bot 的模型选择，并删除它在各房间里的外部会话记录（无法恢复；内置记录会保留，直到手动清空上下文）。
                  </span>
                )}
              <input
                value={editDraft.summary}
                placeholder="一句话简介"
                maxLength={40}
                onChange={(event) =>
                  setEditDraft((current) => ({ ...current, summary: event.target.value }))
                }
              />
              {editingAgent.kind !== 'peer' && (
                <div className="agent-instructions-field">
                  <div className="agent-field-head">
                    <span>定义（可选）</span>
                    <div className="agent-field-head-actions">
                      <label
                        className="agent-toggle"
                        title="会把工作区的名称、端、知识标题、顶层目录名发给模型（不含文件内容）"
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
                    placeholder="告诉它它是谁、该怎么工作。会作为这个 Bot 的系统提示，不进入房间名册。"
                    maxLength={20000}
                    rows={6}
                    onChange={(event) =>
                      setEditDraft((current) => ({ ...current, instructions: event.target.value }))
                    }
                  />
                </div>
              )}
              <BotOptionsRow
                showReadOnly={editingAgent.kind !== 'peer' && !editingAgent.isImplicit}
                readOnly={editDraft.readOnly}
                onReadOnlyChange={(value) =>
                  setEditDraft((current) => ({ ...current, readOnly: value }))
                }
                retentionMode={editDraft.retentionMode}
                retentionCustom={editDraft.retentionCustom}
                onRetentionChange={(next) =>
                  setEditDraft((current) => ({ ...current, ...next }))
                }
                disabled={busy}
              />
              {error && <div className="error-text">{error}</div>}
            </div>
            <div className="modal-actions agent-edit-modal-foot">
              {editingAgent.kind !== 'peer' &&
                !editingDetail?.isImplicit &&
                !isSpaceManager(editingAgent) && (
                <button
                  className="btn ghost danger agent-edit-delete"
                  disabled={busy}
                  onClick={() => void remove(editingAgent)}
                >
                  <Icon name="trash" size={12} />
                  删除 Bot
                </button>
              )}
              <button
                className="btn"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                取消
              </button>
              <button
                className="btn primary"
                disabled={busy || !editDraft.name.trim()}
                onClick={() => void saveEdit(editingAgent)}
              >
                {busy ? '正在保存…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
