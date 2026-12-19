import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { useConnection } from '../../store/connection';
import { useScope, useSessions, type WorkspaceMutation } from '../../store/sessions';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { isBuiltinSpace, isPersonalSpace, manageableWorkspaces } from '../../store/workspaceList';
import { api } from '../../ipc/client';
import {
  clampPermissionMode,
  permissionModeOptions,
  PERMISSION_MODE_LABEL,
  sortRuntimes,
} from '../../../../shared/runtime-identity';
import { bypassAllowedOf, useConfig } from '../../store/config';
import { DirectoryPickerDialog } from './DirectoryPickerDialog';
import type {
  AgentDto,
  ProductPermissionMode,
  SpaceTemplateDto,
  WorkspaceDto,
  WorkspaceMemoryDto,
} from '../../../../shared/contract';

type PickerState = { mode: 'create' | 'add-dir'; workspaceId?: string };
type CreateDraft = {
  templateKey: string;
  managedCwd: boolean;
  name: string;
  path: string;
};

/**
 * 工作区管理 (`docs/local/pages/settings.md` §6.9 ⑧), rendered as the 「工作区」
 * section of the settings page — the design puts it in the snav, not on a page
 * of its own. Delete is a hover button + right-click item here, where the phone
 * swipes (`desktop_ui_design.md` §7.2).
 */
export function WorkspaceSection() {
  const connectionId = useConnection((state) => state.activeId);
  const scope = useScope(connectionId);
  const bypassAllowed = bypassAllowedOf(useConfig((state) => state.config));

  const createWorkspace = useSessions((state) => state.createWorkspace);
  const updateWorkspace = useSessions((state) => state.updateWorkspace);
  const applyWorkspaceTemplate = useSessions((state) => state.applyWorkspaceTemplate);
  const resetWorkspaceTemplate = useSessions((state) => state.resetWorkspaceTemplate);
  const deleteWorkspace = useSessions((state) => state.deleteWorkspace);
  const addWorkspaceDir = useSessions((state) => state.addWorkspaceDir);
  const removeWorkspaceDir = useSessions((state) => state.removeWorkspaceDir);

  const { menu, open, close } = useContextMenu();
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<SpaceTemplateDto[]>([]);
  const [createDraft, setCreateDraft] = useState<CreateDraft | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [rename, setRename] = useState<WorkspaceDto | null>(null);
  const [renameText, setRenameText] = useState('');
  const [removing, setRemoving] = useState<WorkspaceDto | null>(null);
  const [cascade, setCascade] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  /** Workspace memory master switch, keyed by workspace id (see the `memory` row). */
  const [memory, setMemory] = useState<Record<string, WorkspaceMemoryDto>>({});
  /** True once the batch below answered — a missing entry then means "unavailable". */
  const [memoryLoaded, setMemoryLoaded] = useState(false);
  const [memoryBusyId, setMemoryBusyId] = useState<string | null>(null);

  const workspacePaths = useMemo(() => scope.workspaces.map((item) => item.path), [scope.workspaces]);
  const managedWorkspaces = useMemo(() => manageableWorkspaces(scope.workspaces), [scope.workspaces]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  const reusableTemplates = useMemo(
    () => templates.filter((tpl) => tpl.mode === 'reusable'),
    [templates],
  );

  useEffect(() => {
    if (!connectionId) return;
    let live = true;
    void api.agents().then((res) => {
      if (live && res.ok) setAgents(res.data.agents);
    });
    void api.spaceTemplates().then((res) => {
      if (live && res.ok) setTemplates(res.data.templates);
    });
    return () => {
      live = false;
    };
  }, [connectionId]);

  // The memory master switch lives here as well as in the memory panel
  // (`docs/ui/desktop/pages/memory.md`): enabling memory is a workspace-level
  // decision, and hunting for it inside a panel is how it reads as "missing".
  // One GET per managed workspace — the answer is a handful of flags.
  const managedIds = useMemo(
    () => managedWorkspaces.map((workspace) => workspace.id).join(','),
    [managedWorkspaces],
  );
  useEffect(() => {
    if (!connectionId || !managedIds) return;
    let live = true;
    void Promise.all(
      managedIds.split(',').map((id) => api.workspaceMemory(id).then((res) => [id, res] as const)),
    ).then((results) => {
      if (!live) return;
      const next: Record<string, WorkspaceMemoryDto> = {};
      for (const [id, res] of results) {
        if (res.ok) next[id] = res.data;
      }
      setMemory(next);
      setMemoryLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [connectionId, managedIds]);

  /** Toggle the workspace's memory master switch; the panel reads the same endpoint. */
  async function toggleMemory(workspace: WorkspaceDto, enabled: boolean): Promise<void> {
    setMemoryBusyId(workspace.id);
    const res = await api.updateWorkspaceMemory(workspace.id, { enabled });
    setMemoryBusyId(null);
    if (!res.ok) {
      const data = res.data as { error?: string; message?: string };
      setNotice(data?.message ?? data?.error ?? `保存记忆设置失败（HTTP ${res.status}）`);
      return;
    }
    setMemory((current) => ({ ...current, [workspace.id]: res.data }));
    setNotice(enabled ? '已启用工作区记忆' : '已关闭工作区记忆');
  }

  /** Runs a mutation, routing its failure (or a success line) into the banner. */
  async function run(id: string, action: () => Promise<WorkspaceMutation>, success: string): Promise<void> {
    setBusyId(id);
    const res = await action();
    setBusyId(null);
    setNotice(res.ok ? success : res.error);
  }

  /** Same, but only when connected — the section is reachable before a target exists. */
  function mutate(id: string, action: (cid: string) => Promise<WorkspaceMutation>, success: string): void {
    if (!connectionId) return;
    void run(id, () => action(connectionId), success);
  }

  function openPicker(state: PickerState): void {
    setPickerError(null);
    setPicker(state);
  }

  async function pickDirectory(path: string): Promise<void> {
    if (!connectionId || !picker) return;
    const { mode, workspaceId } = picker;
    if (mode === 'create' && createDraft) {
      setCreateDraft((prev) => (prev ? { ...prev, path, managedCwd: false } : prev));
      setPicker(null);
      return;
    }
    setPickerBusy(true);
    setPickerError(null);
    const res =
      mode === 'create'
        ? await createWorkspace(connectionId, path)
        : await addWorkspaceDir(connectionId, workspaceId as string, path);
    setPickerBusy(false);
    if (!res.ok) {
      setPickerError(res.error);
      return;
    }
    setPicker(null);
    setNotice(mode === 'create' ? '工作区已新增' : '附加目录已添加');
  }

  function openCreateDialog(): void {
    setCreateError(null);
    setCreateDraft({
      templateKey: '',
      managedCwd: false,
      name: '',
      path: '',
    });
  }

  async function submitCreateWorkspace(): Promise<void> {
    if (!connectionId || !createDraft) return;
    if (!createDraft.managedCwd && !createDraft.path.trim()) {
      setCreateError('请先选择主目录，或切换为「多仓库托管目录」模式');
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    const res = await createWorkspace(connectionId, {
      ...(createDraft.managedCwd ? { managedCwd: true } : { path: createDraft.path.trim() }),
      ...(createDraft.name.trim() ? { name: createDraft.name.trim() } : {}),
      ...(createDraft.templateKey ? { templateKey: createDraft.templateKey } : {}),
    });
    setCreateBusy(false);
    if (!res.ok) {
      setCreateError(res.error);
      return;
    }
    setCreateDraft(null);
    setNotice(createDraft.templateKey ? '已基于模版创建工作区并初始化预设 Bot 与规范' : '工作区已新增');
  }

  async function confirmRename(): Promise<void> {
    if (!connectionId || !rename) return;
    const name = renameText.trim();
    if (!name) {
      setNotice('名称不能为空');
      return;
    }
    const res = await updateWorkspace(connectionId, rename.id, { name });
    if (!res.ok) {
      setNotice(res.error);
      return;
    }
    setRename(null);
    setNotice('已重命名');
  }

  async function confirmDelete(): Promise<void> {
    if (!connectionId || !removing) return;
    const target = removing;
    const res = await deleteWorkspace(connectionId, target.id, cascade);
    if (!res.ok) {
      setNotice(res.error);
      return;
    }
    setRemoving(null);
    setNotice(
      cascade && target.sessionCount > 0 ? `已删除工作区与 ${target.sessionCount} 个会话` : '工作区已删除',
    );
  }

  function menuFor(workspace: WorkspaceDto): MenuItem[] {
    const items: MenuItem[] = [
      {
        id: 'toggle',
        label: workspace.enabled ? '取消激活' : '激活',
        run: () =>
          mutate(
            workspace.id,
            (cid) => updateWorkspace(cid, workspace.id, { enabled: !workspace.enabled }),
            workspace.enabled ? '已取消激活' : '已激活',
          ),
      },
      { id: 'rename', label: '重命名', run: () => { setRename(workspace); setRenameText(workspace.name); } },
      { id: 'add-dir', label: '添加附加目录', run: () => openPicker({ mode: 'add-dir', workspaceId: workspace.id }) },
    ];
    if (isBuiltinSpace(workspace)) return items;
    items.push({
      id: 'delete',
      label: '删除',
      danger: true,
      run: () => {
        setCascade(false);
        setRemoving(workspace);
      },
    });
    return items;
  }

  return (
    <>
      <div className="settings-section">
        <div className="section-head">
          <h3>工作区</h3>
          <button className="btn tiny" onClick={openCreateDialog}>
            ＋ 新增工作区
          </button>
        </div>
        <div className="hint" style={{ marginTop: 0 }}>
          工作区的主目录就是 agent 的工作目录；附加目录由这个工作区的所有会话共用，也是唯一的
          增删入口。会话归属由当前工作区决定，新建会话时不可切换。
        </div>
      </div>

      {managedWorkspaces.length === 0 ? (
        <div className="settings-section">
          <div className="hint" style={{ marginTop: 0 }}>
            还没有添加工作区，点「＋ 新增工作区」添加一个。
          </div>
        </div>
      ) : (
        managedWorkspaces.map((workspace) => (
          <div
            key={workspace.id}
            className="settings-section ws-card"
            onContextMenu={(event) => open(event, menuFor(workspace))}
          >
            <div className="ws-card-head">
              <div className="ws-card-title">
                <b>{workspace.name || workspace.path}</b>
                {workspace.templateMeta && !isPersonalSpace(workspace) && (
                  <span className="badge">{workspace.templateMeta.name}</span>
                )}
                {workspace.managedCwd && <span className="badge">多仓托管目录</span>}
                {!workspace.enabled && <span className="badge warn">未激活</span>}
              </div>
              {!isBuiltinSpace(workspace) && (
                <button
                  className="btn ghost tiny ws-delete"
                  onClick={() => {
                    setCascade(false);
                    setRemoving(workspace);
                  }}
                >
                  删除
                </button>
              )}
            </div>

            {!isPersonalSpace(workspace) && (
              <div className="mono ws-card-path" title={workspace.path}>
                <span className="badge">{workspace.managedCwd ? '托管主目录' : '主目录'}</span>
                {workspace.path}
              </div>
            )}
            <div className="hint" style={{ marginTop: 4 }}>
              {workspace.sessionCount} 个会话
            </div>

            {workspace.dirs.map((dir) => (
              <div className="ws-dir-row" key={dir}>
                <span className="mono ws-dir-path" title={dir}>
                  ＋ {dir}
                </span>
                <button
                  className="btn ghost tiny"
                  disabled={busyId === workspace.id}
                  onClick={() =>
                    mutate(workspace.id, (cid) => removeWorkspaceDir(cid, workspace.id, dir), '已移除附加目录')
                  }
                >
                  移除
                </button>
              </div>
            ))}

            <div className="ws-card-footer">
              <div className="ws-memory">
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={memory[workspace.id]?.enabled === true}
                    disabled={memoryBusyId === workspace.id || !memory[workspace.id]}
                    onChange={(event) => void toggleMemory(workspace, event.target.checked)}
                  />
                  <span>工作区记忆</span>
                </label>
                <span className="ws-memory-hint">
                  {!memory[workspace.id]
                    ? memoryLoaded
                      ? '记忆设置不可用'
                      : '读取中…'
                    : memory[workspace.id]!.enabled
                      ? memory[workspace.id]!.injectionEnabled
                        ? '已启用：捕获并注入到新会话'
                        : '已启用：只记录，不注入'
                      : '默认关闭；开启后捕获整理，并注入到新会话'}
                </span>
              </div>

              <div className="ws-defaults">
                <div className="ws-defaults-head">
                  <span>新会话默认</span>
                  <span className="ws-defaults-hint">仅影响新会话</span>
                </div>
                <div className="ws-defaults-grid">
                  <label className="ws-default-field">
                    <span>Agent</span>
                    <select
                      value={workspace.defaultRuntime ?? ''}
                      disabled={busyId === workspace.id}
                      onChange={(event) =>
                        mutate(
                          workspace.id,
                          (cid) =>
                            updateWorkspace(cid, workspace.id, {
                              defaultRuntime: event.target.value || null,
                            }),
                          '已更新默认 Agent',
                        )
                      }
                    >
                      <option value="">跟随全局</option>
                      {sortRuntimes(
                        agents
                          // Only installed runtimes, but never hide the current default.
                          .filter(
                            (agent) => agent.available || agent.id === workspace.defaultRuntime,
                          ),
                      ).map((agent) => (
                        <option key={agent.id} value={agent.id} disabled={!agent.available}>
                          {agent.name}
                          {agent.available ? '' : '（未安装）'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ws-default-field">
                    <span>权限</span>
                    <select
                      value={
                        workspace.defaultPermissionMode
                          ? clampPermissionMode(workspace.defaultPermissionMode, bypassAllowed)
                          : ''
                      }
                      disabled={busyId === workspace.id}
                      onChange={(event) =>
                        mutate(
                          workspace.id,
                          (cid) =>
                            updateWorkspace(cid, workspace.id, {
                              defaultPermissionMode:
                                (event.target.value as ProductPermissionMode) || null,
                            }),
                          '已更新默认权限',
                        )
                      }
                    >
                      <option value="">跟随全局</option>
                      {permissionModeOptions(null, bypassAllowed).map((option) => (
                        <option key={option.mode} value={option.mode}>
                          {PERMISSION_MODE_LABEL[option.mode]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {!isBuiltinSpace(workspace) && reusableTemplates.length > 0 && (
                <div className="ws-defaults">
                  <div className="ws-defaults-head">
                    <span>空间模版</span>
                    <span className="ws-defaults-hint">
                      套用后自动创建预设 Bot、挂载只读 Skills 并初始化规范；切换或解绑会保留已有 Bot 与规范文档
                    </span>
                  </div>
                  <div className="ws-defaults-grid">
                    <label className="ws-default-field">
                      <span>模版</span>
                      <select
                        value={workspace.templateKey ?? ''}
                        disabled={busyId === workspace.id}
                        onChange={(event) => {
                          const nextKey = event.target.value || null;
                          if (nextKey === (workspace.templateKey ?? null)) return;
                          if (workspace.templateKey) {
                            const action = nextKey ? '切换空间模版' : '解绑当前空间模版';
                            if (
                              !window.confirm(
                                `确定${action}？旧模版创建的 Bot 与规范文档会保留在工作区中，不会自动删除。`,
                              )
                            ) {
                              return;
                            }
                          }
                          mutate(
                            workspace.id,
                            (cid) => applyWorkspaceTemplate(cid, workspace.id, nextKey),
                            nextKey
                              ? '已套用空间模版（旧模版已有 Bot 与文档已保留）'
                              : '已解绑空间模版（已有 Bot 与文档已保留）',
                          );
                        }}
                      >
                        <option value="">无模版（空白工作区）</option>
                        {reusableTemplates.map((tpl) => (
                          <option key={tpl.key} value={tpl.key}>
                            {tpl.name}（{tpl.bots.length} Bot · {tpl.skillIds.length} Skill）
                          </option>
                        ))}
                      </select>
                    </label>
                    {workspace.templateKey && (
                      <div className="ws-default-field" style={{ justifyContent: 'flex-end' }}>
                        <span>模版资产</span>
                        <button
                          type="button"
                          className="btn tiny"
                          disabled={busyId === workspace.id}
                          onClick={() =>
                            mutate(
                              workspace.id,
                              (cid) => resetWorkspaceTemplate(cid, workspace.id, { docs: true, bots: true }),
                              '已恢复模版默认规范并补齐缺失的预设 Bot',
                            )
                          }
                        >
                          恢复默认资产
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="ws-card-actions">
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={workspace.enabled}
                    disabled={busyId === workspace.id}
                    onChange={(event) =>
                      mutate(
                        workspace.id,
                        (cid) =>
                          updateWorkspace(cid, workspace.id, { enabled: event.target.checked }),
                        event.target.checked ? '已激活' : '已取消激活',
                      )
                    }
                  />
                  <span>激活</span>
                </label>
                <button
                  className="btn tiny"
                  onClick={() => {
                    setRename(workspace);
                    setRenameText(workspace.name);
                  }}
                >
                  重命名
                </button>
                <button className="btn tiny" onClick={() => openPicker({ mode: 'add-dir', workspaceId: workspace.id })}>
                  ＋ 附加目录
                </button>
              </div>
            </div>
          </div>
        ))
      )}

      {notice && <div className="ws-notice">{notice}</div>}

      {createDraft && (
        <div className="modal-scrim" onClick={() => !createBusy && setCreateDraft(null)}>
          <div
            className="modal ws-rename"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>新增工作区</span>
              <button
                className="btn ghost"
                title="关闭"
                disabled={createBusy}
                onClick={() => setCreateDraft(null)}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
            {reusableTemplates.length > 0 && (
              <div className="field">
                <label>空间模版</label>
                <select
                  value={createDraft.templateKey}
                  disabled={createBusy}
                  onChange={(event) =>
                    setCreateDraft((prev) =>
                      prev ? { ...prev, templateKey: event.target.value } : prev,
                    )
                  }
                >
                  <option value="">空白工作区</option>
                  {reusableTemplates.map((tpl) => (
                    <option key={tpl.key} value={tpl.key}>
                      {tpl.name}（{tpl.bots.length} Bot · {tpl.skillIds.length} Skill）
                    </option>
                  ))}
                </select>
                {createDraft.templateKey && (
                  <div className="hint" style={{ marginTop: 4 }}>
                    {reusableTemplates.find((t) => t.key === createDraft.templateKey)?.description}
                  </div>
                )}
              </div>
            )}
            <div className="field">
              <label>主目录模式</label>
              <label className="switch" style={{ marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={createDraft.managedCwd}
                  disabled={createBusy}
                  onChange={(event) =>
                    setCreateDraft((prev) =>
                      prev ? { ...prev, managedCwd: event.target.checked } : prev,
                    )
                  }
                />
                <span>多仓库模式（使用托管主目录，再挂多个代码仓库为附加目录）</span>
              </label>
            </div>
            {!createDraft.managedCwd && (
              <div className="field">
                <label>主目录</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    readOnly
                    value={createDraft.path}
                    placeholder="点击右侧选择本地目录…"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={createBusy}
                    onClick={() => openPicker({ mode: 'create' })}
                  >
                    选择目录
                  </button>
                </div>
              </div>
            )}
            <div className="field">
              <label>名称（可选）</label>
              <input
                value={createDraft.name}
                maxLength={80}
                disabled={createBusy}
                placeholder={
                  createDraft.managedCwd
                    ? reusableTemplates.find((t) => t.key === createDraft.templateKey)?.name ?? '多仓库工作区'
                    : '默认使用目录名'
                }
                onChange={(event) =>
                  setCreateDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))
                }
              />
            </div>
            {createError && <div className="hint" style={{ color: 'var(--danger)' }}>{createError}</div>}
            <div className="perm-actions">
              <button
                className="btn primary"
                disabled={createBusy}
                onClick={() => void submitCreateWorkspace()}
              >
                {createBusy ? '创建中…' : '创建'}
              </button>
              <button className="btn" disabled={createBusy} onClick={() => setCreateDraft(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {picker && (
        <DirectoryPickerDialog
          mode={picker.mode}
          workspacePaths={workspacePaths}
          busy={pickerBusy}
          error={pickerError}
          onClose={() => setPicker(null)}
          onPick={(path) => void pickDirectory(path)}
        />
      )}

      {rename && (
        <div className="modal-scrim" onClick={() => setRename(null)}>
          <div className="modal ws-rename" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <span>重命名工作区</span>
              <button className="btn ghost" title="关闭" onClick={() => setRename(null)}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="field">
              <label>名称</label>
              <input
                autoFocus
                value={renameText}
                maxLength={80}
                onChange={(event) => setRenameText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void confirmRename();
                }}
              />
            </div>
            <div className="perm-actions">
              <button className="btn primary" onClick={() => void confirmRename()}>
                保存
              </button>
              <button className="btn" onClick={() => setRename(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {removing && (
        <div className="modal-scrim" onClick={() => setRemoving(null)}>
          <div className="modal ws-delete-modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <span>删除工作区</span>
              <button className="btn ghost" title="关闭" onClick={() => setRemoving(null)}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <div>
              确定删除「{removing.name || removing.path}」吗？
              <div className="hint">只删除工作区本身，磁盘上的目录和文件不受影响。</div>
            </div>
            {removing.sessionCount > 0 && (
              <label className="switch">
                <input type="checkbox" checked={cascade} onChange={(event) => setCascade(event.target.checked)} />
                <span>
                  同时删除该工作区下的 {removing.sessionCount} 个会话。
                  聊天记录、运行事件与会话级授权一并删除；电脑上的 Claude Code 会话记录不受影响，
                  同一个目录重新加回来仍能续接。
                </span>
              </label>
            )}
            <div className="perm-actions">
              <button
                className="btn danger"
                disabled={removing.sessionCount > 0 && !cascade}
                onClick={() => void confirmDelete()}
              >
                删除
              </button>
              <button className="btn" onClick={() => setRemoving(null)}>
                取消
              </button>
            </div>
            {removing.sessionCount > 0 && !cascade && (
              <div className="hint">这个工作区还有会话，勾选「同时删除会话」后才能删。</div>
            )}
          </div>
        </div>
      )}

      <ContextMenu menu={menu} onClose={close} />
    </>
  );
}
