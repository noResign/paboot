import { useEffect, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { useSessions, useScope } from '../../store/sessions';
import {
  directoryName,
  directoryStats,
  isPersonalSpace,
  recentSessions,
  workspaceDirectories,
  workspaceLabel,
} from '../../store/workspaceList';
import { Markdown } from '../chat/Markdown';
import { DirectoryPickerDialog } from './DirectoryPickerDialog';
import { EndsPanel } from '../ends/EndsPanel';
import { KnowledgePanel } from '../knowledge/KnowledgePanel';
import { MemoryPanel } from '../memory/MemoryPanel';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { Icon } from '../../ui/Icon';
import { RuntimeIcon } from '../../ui/RuntimeIcon';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import type { EndDto, SessionDto, WorkspaceDto, WorkspaceInstructionsDto } from '../../../../shared/contract';

interface Props {
  connectionId: string;
  workspace: WorkspaceDto | null;
  sessions: SessionDto[];
  onNewSession(): void;
  onOpenSession(id: string): void;
  onCopy(text: string): void;
  onOpenSettings(): void;
  onWorkspaceCreated(id: string): void;
  /** Return to the session the overview was opened from, when there is one. */
  onBack?(): void;
}

type PickerMode = 'create' | 'add-dir';

/**
 * 「工作区概览」(desktop §6.2a): the main area shown when no session is open.
 * It is a read/operate surface over `workspaces.path` + `workspace_dirs`; no
 * project layer, and no backend calls the rail does not already make.
 */
export function WorkspaceOverview({
  connectionId,
  workspace,
  sessions,
  onNewSession,
  onOpenSession,
  onCopy,
  onOpenSettings,
  onWorkspaceCreated,
  onBack,
}: Props) {
  const scope = useScope(connectionId);
  const createWorkspace = useSessions((state) => state.createWorkspace);
  const addWorkspaceDir = useSessions((state) => state.addWorkspaceDir);
  const removeWorkspaceDir = useSessions((state) => state.removeWorkspaceDir);
  const { menu, open, close } = useContextMenu();

  const [picker, setPicker] = useState<PickerMode | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [endsOpen, setEndsOpen] = useState(false);
  const [selectedEndId, setSelectedEndId] = useState<string | null>(null);
  const [startAddingEnd, setStartAddingEnd] = useState(false);
  const [ends, setEnds] = useState<EndDto[]>([]);
  /**
   * The memory card's copy has to match the switch it opens — that switch is in
   * 设置 → 工作区 too, so a hard-coded "默认关闭" becomes a lie once it is on.
   * `null` = not loaded yet.
   */
  const [memoryEnabled, setMemoryEnabled] = useState<boolean | null>(null);
  const [instructions, setInstructions] = useState<WorkspaceInstructionsDto | null>(null);
  const [instructionsLoading, setInstructionsLoading] = useState(false);
  const [instructionsUnsupported, setInstructionsUnsupported] = useState(false);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);
  const [editingDoc, setEditingDoc] = useState(false);
  const [docDraft, setDocDraft] = useState('');
  const [docSaving, setDocSaving] = useState(false);
  const [docSaveError, setDocSaveError] = useState<string | null>(null);
  const [docExpanded, setDocExpanded] = useState(false);
  const [docOverflows, setDocOverflows] = useState(false);
  const docBodyRef = useRef<HTMLDivElement>(null);
  const activeWorkspaceIdRef = useRef<string | null>(workspace?.id ?? null);
  activeWorkspaceIdRef.current = workspace?.id ?? null;

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    setInstructions(null);
    setInstructionsLoading(true);
    setInstructionsUnsupported(false);
    setInstructionsError(null);
    setEditingDoc(false);
    setDocDraft('');
    setDocSaving(false);
    setDocSaveError(null);
    setDocExpanded(false);
    setDocOverflows(false);
    void api.workspaceInstructions(workspace.id).then((res) => {
      if (cancelled) return;
      setInstructionsLoading(false);
      if (res.ok) {
        setInstructions(res.data);
      } else {
        const err = apiErrorOf(res.data);
        if (res.status === 404 && err.apiCode !== 'workspace_not_found') {
          setInstructionsUnsupported(true);
        } else {
          setInstructionsError(friendlyMessage(err.apiCode, res.status, err.message, '读取工作区介绍失败'));
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [workspace?.id]);

  useEffect(() => {
    const el = docBodyRef.current;
    if (!el || editingDoc) return;
    const measure = () => {
      if (!docExpanded) {
        setDocOverflows(el.scrollHeight > el.clientHeight + 2);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [instructions?.content, editingDoc, docExpanded]);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    void api.workspaceEnds(workspace.id).then((res) => {
      if (!cancelled && res.ok) setEnds(res.data.ends);
    });
    return () => {
      cancelled = true;
    };
  }, [workspace?.id, endsOpen]);

  // Re-read after the memory panel closes: it can flip the same switch.
  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    void api.workspaceMemory(workspace.id).then((res) => {
      if (!cancelled && res.ok) setMemoryEnabled(res.data.enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [workspace?.id, memoryOpen]);

  function openPicker(mode: PickerMode): void {
    setPickerError(null);
    setPicker(mode);
  }

  async function pickDirectory(path: string): Promise<void> {
    if (!picker) return;
    setPickerBusy(true);
    setPickerError(null);
    const res =
      picker === 'create'
        ? await createWorkspace(connectionId, path)
        : workspace
          ? await addWorkspaceDir(connectionId, workspace.id, path)
          : { ok: false as const, error: '工作区不存在' };
    setPickerBusy(false);
    if (!res.ok) {
      setPickerError(res.error);
      return;
    }
    setPicker(null);
    if (picker === 'create') {
      setNotice('工作区已添加');
      if (res.workspace) onWorkspaceCreated(res.workspace.id);
    } else {
      setNotice('附加目录已添加');
    }
  }

  async function removeDir(dir: string): Promise<void> {
    if (!workspace) return;
    const res = await removeWorkspaceDir(connectionId, workspace.id, dir);
    setNotice(res.ok ? '已移除附加目录' : res.error);
  }

  function startEditDoc(): void {
    setDocDraft(instructions?.content ?? '');
    setDocSaveError(null);
    setEditingDoc(true);
  }

  async function saveDoc(): Promise<void> {
    if (!workspace || docSaving || !docDraft.trim()) return;
    const targetWorkspaceId = workspace.id;
    setDocSaving(true);
    setDocSaveError(null);
    const res = await api.saveWorkspaceInstructions(targetWorkspaceId, docDraft);
    if (activeWorkspaceIdRef.current !== targetWorkspaceId) return;
    setDocSaving(false);
    if (!res.ok) {
      const err = apiErrorOf(res.data);
      setDocSaveError(friendlyMessage(err.apiCode, res.status, err.message, '保存工作区介绍失败'));
      return;
    }
    setInstructions(res.data);
    setEditingDoc(false);
    setNotice('已保存到 CLAUDE.md 和 AGENTS.md');
  }

  const pickerDialog = picker && (
    <DirectoryPickerDialog
      mode={picker}
      workspacePaths={scope.workspaces.map((item) => item.path)}
      busy={pickerBusy}
      error={pickerError}
      onClose={() => setPicker(null)}
      onPick={(path) => void pickDirectory(path)}
    />
  );

  if (!workspace) {
    return <div className="main-body">正在加载工作区…</div>;
  }

  const isLife = isPersonalSpace(workspace);
  const sessionsLoaded = scope.sessionsWorkspaceId === workspace.id;

  const dirs = workspaceDirectories(workspace);
  const recent = recentSessions(sessions, 8);
  // `sessions` is empty until the workspace's batch lands, so "no sessions in
  // this dir" is not yet evidence: removal stays off until it is loaded.

  function dirMenu(dir: string, stats: ReturnType<typeof directoryStats>, main: boolean): MenuItem[] {
    const items: MenuItem[] = [{ id: 'copy', label: '复制路径', run: () => onCopy(dir) }];
    // The primary dir is not removable (v1 has no "change primary").
    if (main) return items;
    const blocked = stats.count > 0;
    return [
      ...items,
      {
        id: 'remove',
        label: !sessionsLoaded
          ? '移除附加目录（会话加载中）'
          : blocked
            ? `移除附加目录（仍有 ${stats.count} 个会话）`
            : '移除附加目录',
        danger: true,
        disabled: !sessionsLoaded || blocked,
        run: () => void removeDir(dir),
      },
    ];
  }

  return (
    <div className="workspace-overview">
      <header className="wo-head">
        <div className="wo-head-main">
          {onBack && (
            <button className="icon-btn wo-back" title="返回会话" onClick={onBack}>
              <Icon name="chevron-left" size={16} />
            </button>
          )}
          <div className="wo-title">
            <h1>{workspaceLabel(workspace)}</h1>
            <button className="mono wo-path" title="点击复制主目录路径" onClick={() => onCopy(workspace.path)}>
              {workspace.path}
            </button>
          </div>
        </div>
        <div className="wo-actions">
          <button className="btn primary" onClick={onNewSession}>
            <Icon name="plus" size={15} />
            新建会话
          </button>
          <button className="btn" onClick={() => openPicker('add-dir')}>
            <Icon name="plus" size={15} />
            添加目录
          </button>
          {!isLife && (
            <button className="btn ghost" onClick={onOpenSettings}>
              工作区设置
            </button>
          )}
        </div>
      </header>

      {!instructionsUnsupported && (
        <section className="settings-section wo-doc-section">
          <div className="section-head">
            <div className="wo-doc-head-left">
              <h3>工作区介绍</h3>
              {instructions && instructions.files.length > 0 && (
                <span className="wo-doc-files">
                  {instructions.files.map((file) => (
                    <span
                      key={file}
                      className={`wo-doc-chip${instructions.source === file ? ' is-source' : ''}`}
                      title={instructions.source === file ? '当前展示此文件内容' : '工作区根目录存在此文件'}
                    >
                      {file}
                    </span>
                  ))}
                  {instructions.diverged && (
                    <span
                      className="wo-doc-chip is-warn"
                      title="CLAUDE.md 与 AGENTS.md 内容不同；编辑并保存后会同步为同一份内容"
                    >
                      两份内容不同
                    </span>
                  )}
                </span>
              )}
            </div>
            {!editingDoc && !instructionsLoading && !instructionsError && (
              instructions?.source ? (
                <button className="btn ghost" onClick={startEditDoc}>
                  编辑
                </button>
              ) : (
                <button className="btn" onClick={startEditDoc}>
                  <Icon name="plus" size={14} />
                  新建工作区介绍
                </button>
              )
            )}
          </div>

          {editingDoc ? (
            <div className="wo-doc-editor">
              <textarea
                className="wo-doc-textarea"
                value={docDraft}
                onChange={(e) => setDocDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
                    e.preventDefault();
                    void saveDoc();
                  }
                }}
                placeholder={'# 工作区介绍\n\n写下这个工作区的用途、目录结构、常用命令或协作约定（支持 Markdown）…'}
                disabled={docSaving}
                autoFocus
              />
              <div className="wo-doc-editor-foot">
                <span className="hint">保存后会同时写入工作区根目录的 CLAUDE.md 和 AGENTS.md</span>
                <div className="wo-doc-editor-actions">
                  <button
                    className="btn ghost"
                    type="button"
                    disabled={docSaving}
                    onClick={() => {
                      setEditingDoc(false);
                      setDocSaveError(null);
                    }}
                  >
                    取消
                  </button>
                  <button
                    className="btn primary"
                    type="button"
                    disabled={docSaving || !docDraft.trim()}
                    onClick={() => void saveDoc()}
                  >
                    {docSaving ? '保存中…' : '保存'}
                  </button>
                </div>
              </div>
              {docSaveError && <p className="wo-doc-error">{docSaveError}</p>}
            </div>
          ) : instructionsLoading ? (
            <p className="hint">正在读取 CLAUDE.md / AGENTS.md…</p>
          ) : instructionsError ? (
            <p className="wo-doc-error">{instructionsError}</p>
          ) : !instructions?.source ? (
            <div className="wo-doc-empty">
              <p className="hint">
                根目录暂无 <code>CLAUDE.md</code> 或 <code>AGENTS.md</code>。新建后会同时写入这两个文件，作为工作区介绍与 Bot 默认上下文。
              </p>
            </div>
          ) : (
            <div className="wo-doc-card">
              <div
                ref={docBodyRef}
                className={`wo-doc-body${docExpanded ? ' is-expanded' : ''}${!docExpanded && docOverflows ? ' is-clamped' : ''}`}
              >
                {instructions.content.trim() ? (
                  <Markdown text={instructions.content} />
                ) : (
                  <p className="hint">文件内容为空，点击右上角「编辑」补充工作区介绍。</p>
                )}
              </div>
              {(docOverflows || docExpanded) && (
                <div className="wo-doc-foot">
                  <button
                    type="button"
                    className="wo-doc-toggle"
                    onClick={() => setDocExpanded((v) => !v)}
                  >
                    {docExpanded ? '收起' : '展开查看'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <section className="settings-section">
        <div className="section-head">
          <h3>目录</h3>
          <span className="wo-count">{dirs.length}</span>
        </div>
        {dirs.map((dir, index) => {
          const main = index === 0;
          const stats = directoryStats(sessions, dir);
          return (
            <div className={`wo-dir-row${main ? ' is-main' : ''}`} key={dir}>
              <div className="wo-dir-main">
                <div className="wo-dir-label">
                  <span className="wo-dir-icon">
                    <Icon name="folder" size={14} />
                  </span>
                  <span className={`badge${main ? '' : ' subtle'}`}>{main ? '主目录' : '附加目录'}</span>
                  <button className="mono wo-dir-path" title="点击复制" onClick={() => onCopy(dir)}>
                    {dir}
                  </button>
                </div>
                <div className="wo-dir-meta">
                  <span>{stats.count} 个会话</span>
                  {stats.lastUsedAt > 0 && (
                    <>
                      <span className="sep">·</span>
                      <span>最近 {relativeTime(stats.lastUsedAt)}</span>
                    </>
                  )}
                  {!main && stats.count > 0 && (
                    <>
                      <span className="sep">·</span>
                      <span>仍有会话，先迁移或删除会话</span>
                    </>
                  )}
                </div>
              </div>
              <div className="wo-dir-actions">
                <button className="icon-btn" title="复制路径" onClick={() => onCopy(dir)}>
                  <Icon name="copy" size={14} />
                </button>
                <button
                  className="icon-btn"
                  title="更多操作"
                  onClick={(event) => open(event, dirMenu(dir, stats, main))}
                >
                  <Icon name="more" size={15} />
                </button>
              </div>
            </div>
          );
        })}
        <p className="hint">
          {dirs.length > 1
            ? '附加目录会扩大这个工作区所有会话的可写范围，不是只给当前对话。'
            : '还没有附加目录，可以在「添加目录」里把别的目录加进来。'}
        </p>
      </section>

      <section className="settings-section">
        <div className="section-head">
          <h3>记忆</h3>
        </div>
        <button
          type="button"
          className="wo-knowledge"
          onClick={() => setMemoryOpen(true)}
          aria-label="打开记忆"
        >
          <span className="wo-knowledge-icon">
            <Icon name="eye" size={18} />
          </span>
          <span className="wo-knowledge-copy">
            <b>记忆</b>
            <span className="hint">
              {isLife
                ? '个人空间里的长期事实会自动整理；新会话按记忆注入，可查看来源、改正或忘记。'
                : memoryEnabled
                  ? '长期记忆已启用：会话内容会在后台整理，新会话按记忆注入。'
                  : '这个工作区的长期记忆默认关闭；打开后可启用捕获、整理与注入。'}
            </span>
            <span className="wo-knowledge-meta">
              <span className="wo-knowledge-chip">
                {isLife ? '自动整理' : memoryEnabled ? '已启用' : '默认关闭'}
              </span>
              <span className="wo-knowledge-chip">
                {isLife ? '来源可追溯' : '可允许个人空间读取'}
              </span>
              <span className="wo-knowledge-chip">secret 不注入</span>
            </span>
          </span>
          <span className="wo-knowledge-action">
            {isLife ? '查看记忆' : '打开记忆'}
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
      </section>

      <section className="settings-section">
        <div className="section-head">
          <h3>知识</h3>
        </div>
        <button
          type="button"
          className="wo-knowledge"
          onClick={() => setKnowledgeOpen(true)}
          aria-label="管理工作区知识"
        >
          <span className="wo-knowledge-icon">
            <Icon name="folder" size={18} />
          </span>
          <span className="wo-knowledge-copy">
            <b>工作区知识</b>
            <span className="hint">
              空间规则、约定、决策和需求会自动收录，并在新会话首条消息里按路径注入。
            </span>
            <span className="wo-knowledge-meta">
              <span className="wo-knowledge-chip">自动收录</span>
              <span className="wo-knowledge-chip">按路径注入</span>
              <span className="wo-knowledge-chip">未核验标注</span>
              {!isLife && (
                <span className="wo-knowledge-path mono">~/.paboot/workspaces/&lt;id&gt;/</span>
              )}
              {isLife && <span className="wo-knowledge-chip">保存在当前空间目录</span>}
            </span>
          </span>
          <span className="wo-knowledge-action">
            管理知识
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
      </section>

      <section className="settings-section">
        <div className="section-head">
          <h3>最近会话</h3>
        </div>
        {recent.length === 0 ? (
          <p className="hint">还没有会话。点上方「新建会话」开始。</p>
        ) : (
          recent.map((session) => {
            const identity = runtimeIdentity(session.runtime);
            return (
              <button className="wo-session" key={session.id} onClick={() => onOpenSession(session.id)}>
                <span className="wo-session-title">{session.title ?? '未命名会话'}</span>
                <span className="wo-session-meta">
                  <span style={{ color: identity.color }}>
                    <RuntimeIcon id={session.runtime} size={11} />
                  </span>
                  {identity.displayName}
                  <span className="sep">·</span>
                  {directoryName(session.cwd)}
                  <span className="sep">·</span>
                  {relativeTime(session.lastActiveAt)}
                </span>
              </button>
            );
          })
        )}
      </section>

      {!isLife && (
        <section className="settings-section">
          <div className="section-head">
            <h3>端</h3>
            <button
              className="btn"
              onClick={() => {
                setSelectedEndId(null);
                setStartAddingEnd(true);
                setEndsOpen(true);
              }}
            >
              添加端
            </button>
          </div>
          {ends.length === 0 ? (
            <p className="hint">还没有端。添加一个端（Android / iOS / Web / API…），再挂目录、写规范。</p>
          ) : (
            ends.map((end) => (
              <button
                key={end.id}
                type="button"
                className="wo-knowledge"
                onClick={() => {
                  setSelectedEndId(end.id);
                  setStartAddingEnd(false);
                  setEndsOpen(true);
                }}
              >
                <span className="wo-knowledge-icon"><Icon name="folder" size={18} /></span>
                <span className="wo-knowledge-copy">
                  <b>{end.name}</b>
                  <span className="hint">
                    {end.roots.length} 个目录
                    {end.summary ? ` · ${end.summary}` : ''}
                  </span>
                  <span className="wo-knowledge-meta">
                    <span className="wo-knowledge-chip">
                      {end.status === 'active' ? '已启用' : end.status === 'archived' ? '已归档' : '草稿'}
                    </span>
                  </span>
                </span>
                <span className="wo-knowledge-action">
                  打开 <Icon name="chevron-right" size={14} />
                </span>
              </button>
            ))
          )}
        </section>
      )}

      {pickerDialog}
      {knowledgeOpen && (
        <KnowledgePanel
          workspaceId={workspace.id}
          workspaceName={workspaceLabel(workspace) ?? workspace.name}
          onClose={() => setKnowledgeOpen(false)}
        />
      )}
      {memoryOpen && (
        <MemoryPanel
          workspaceId={workspace.id}
          workspaceName={workspaceLabel(workspace) ?? workspace.name}
          family={workspace.family === 'life' ? 'life' : 'dev'}
          onClose={() => setMemoryOpen(false)}
        />
      )}
      {endsOpen && (
        <EndsPanel
          workspaceId={workspace.id}
          workspaceName={workspaceLabel(workspace) ?? workspace.name}
          initialEndId={selectedEndId}
          startAdding={startAddingEnd}
          onClose={() => {
            setEndsOpen(false);
            setSelectedEndId(null);
            setStartAddingEnd(false);
          }}
        />
      )}
      {notice && <div className="ws-notice">{notice}</div>}
      <ContextMenu menu={menu} onClose={close} />
    </div>
  );
}

function relativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 30 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  return new Date(ts).toLocaleDateString();
}
