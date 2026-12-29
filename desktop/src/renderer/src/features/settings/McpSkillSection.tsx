import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { Icon } from '../../ui/Icon';
import type {
  McpServerDetailDto,
  McpServerDto,
  McpServerRequest,
  McpServerTransport,
  RuntimeSkillDto,
  SkillDetailDto,
  SkillDto,
  SkillRuntime,
  SkillScope,
  UpsertSkillRequest,
} from '../../../../shared/contract';

interface Pair {
  key: string;
  value: string;
}

interface McpDraft {
  id: string | null;
  name: string;
  transport: McpServerTransport;
  command: string;
  args: string;
  env: Pair[];
  url: string;
  headers: Pair[];
  enabled: boolean;
}

interface SkillDraft {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  allowedTools: string;
  body: string;
  /** Read-only list shown in the editor (existing bundle files). */
  bundlePaths?: string[];
}

const EMPTY_MCP: McpDraft = {
  id: null,
  name: '',
  transport: 'stdio',
  command: '',
  args: '',
  env: [],
  url: '',
  headers: [],
  enabled: true,
};

const TRANSPORT_LABEL: Record<McpServerTransport, string> = {
  stdio: '本地进程（stdio）',
  http: '远程 · Streamable HTTP',
  sse: '远程 · 旧式 SSE',
};

const RUNTIME_LABEL: Record<SkillRuntime, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  dsh: 'DSH',
  antigravity: 'Antigravity',
};

/** Older daemons omit `runtimes`; their skills are linked into all supported runtimes. */
const ALL_RUNTIMES: SkillRuntime[] = ['claude', 'codex', 'dsh', 'antigravity'];

function errorText(res: { status: number; data: unknown }): string {
  const { apiCode, message } = apiErrorOf(res.data);
  return friendlyMessage(apiCode, res.status, message, '操作失败');
}

function pairsToRecord(pairs: Pair[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key) out[key] = pair.value;
  }
  return out;
}

function recordToPairs(record: Record<string, string> | undefined): Pair[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ key, value }));
}

function draftFromServer(server: McpServerDetailDto): McpDraft {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    command: server.command ?? '',
    args: server.args.join('\n'),
    env: recordToPairs(server.env),
    url: server.url ?? '',
    headers: recordToPairs(server.headers),
    enabled: server.enabled,
  };
}

/**
 * Settings → MCP & 技能.
 *
 * Two independent surfaces: MCP servers are global (injected into every
 * runtime), skills can be managed globally or per workspace. Secrets (env
 * values, header values) only load when an editor opens.
 */
export function McpSkillSection({ currentWorkspaceId }: { currentWorkspaceId?: string | null }) {
  const [mcpServers, setMcpServers] = useState<McpServerDto[] | null>(null);
  const [mcpDraft, setMcpDraft] = useState<McpDraft | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpResults, setMcpResults] = useState<Record<string, string>>({});

  const [scope, setScope] = useState<SkillScope>('user');
  const [skills, setSkills] = useState<SkillDto[] | null>(null);
  const [runtimeSkills, setRuntimeSkills] = useState<RuntimeSkillDto[] | null>(null);
  const [skillDraft, setSkillDraft] = useState<SkillDraft | null>(null);
  const [skillBusy, setSkillBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const workspaceScope = scope === 'workspace' ? currentWorkspaceId ?? undefined : undefined;

  useEffect(() => {
    void refreshMcp();
  }, []);

  // A workspace scope without a workspace would silently fall back to the
  // global one, so editing would touch the wrong skills.
  useEffect(() => {
    if (scope === 'workspace' && !currentWorkspaceId) setScope('user');
  }, [scope, currentWorkspaceId]);

  useEffect(() => {
    void refreshSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, currentWorkspaceId]);

  async function refreshMcp(): Promise<void> {
    const res = await api.mcpServers();
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setMcpServers(res.data.servers);
  }

  async function refreshSkills(): Promise<void> {
    const [res, runtime] = await Promise.all([
      api.skills(workspaceScope),
      api.runtimeSkills(workspaceScope),
    ]);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setSkills(res.data.skills);
    setRuntimeSkills(runtime.ok ? runtime.data.skills : []);
  }

  async function removeRuntimeSkill(entry: RuntimeSkillDto): Promise<void> {
    if (entry.managedByPaboot) return;
    const confirmed = window.confirm(
      `从 ${RUNTIME_LABEL[entry.runtime]} 删除技能「${entry.name}」？\n\n路径：${entry.path}\n` +
        '真实目录会被递归删除，且无法恢复；如果是符号链接只删链接本身。',
    );
    if (!confirmed) return;
    const res = await api.deleteRuntimeSkill(entry.runtime, entry.id, workspaceScope);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已从 ${RUNTIME_LABEL[entry.runtime]} 删除「${entry.name}」`);
    await refreshSkills();
  }

  async function toggleSkillRuntime(skill: SkillDto, runtime: SkillRuntime): Promise<void> {
    if (skillBusy) return;
    setSkillBusy(true);
    try {
      const current = new Set(skill.runtimes ?? ALL_RUNTIMES);
      if (current.has(runtime)) current.delete(runtime);
      else current.add(runtime);
      const next = ALL_RUNTIMES.filter((item) => current.has(item));
      const res = await api.setSkillRuntimes(skill.id, next, workspaceScope);
      if (!res.ok) {
        setError(errorText(res));
        return;
      }
      await refreshSkills();
    } finally {
      setSkillBusy(false);
    }
  }

  async function importZip(file: File): Promise<void> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const baseId = file.name.replace(/\.zip$/i, '');
    const id = baseId.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    setSkillBusy(true);
    setError(null);
    setNotice(null);
    const send = (overwrite: boolean) =>
      api.importSkill({
        scope,
        workspaceId: workspaceScope ?? null,
        ...(id ? { id } : {}),
        overwrite,
        bytes,
      });
    let res = await send(false);
    if (!res.ok && res.status === 409) {
      if (!window.confirm(`技能「${id || baseId}」已存在，覆盖它？`)) {
        setSkillBusy(false);
        return;
      }
      res = await send(true);
    }
    setSkillBusy(false);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已导入技能「${res.data.skill.name}」`);
    await refreshSkills();
  }

  function openCreateMcp(): void {
    setMcpDraft({ ...EMPTY_MCP, env: [], headers: [] });
    setError(null);
    setNotice(null);
  }

  async function openEditMcp(server: McpServerDto): Promise<void> {
    setError(null);
    setNotice(null);
    const res = await api.mcpServer(server.id);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setMcpDraft(draftFromServer(res.data.server));
  }

  function closeMcpEditor(): void {
    if (mcpBusy) return;
    setMcpDraft(null);
    setError(null);
  }

  async function saveMcp(): Promise<void> {
    if (!mcpDraft || mcpBusy) return;
    if (!mcpDraft.name.trim()) {
      setError('名称不能为空');
      return;
    }
    const body: McpServerRequest = {
      name: mcpDraft.name.trim(),
      transport: mcpDraft.transport,
      enabled: mcpDraft.enabled,
    };
    if (mcpDraft.transport === 'stdio') {
      body.command = mcpDraft.command.trim();
      body.args = mcpDraft.args
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      body.env = pairsToRecord(mcpDraft.env);
    } else {
      body.url = mcpDraft.url.trim();
      body.headers = pairsToRecord(mcpDraft.headers);
    }
    setMcpBusy(true);
    setError(null);
    const res = mcpDraft.id
      ? await api.updateMcpServer(mcpDraft.id, body)
      : await api.createMcpServer(body);
    setMcpBusy(false);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已保存 MCP server「${res.data.server.name}」`);
    setMcpDraft(null);
    await refreshMcp();
  }

  async function removeMcp(server: McpServerDto): Promise<void> {
    if (!window.confirm(`删除 MCP server「${server.name}」？之后所有 run 都不再注入它。`)) return;
    const res = await api.deleteMcpServer(server.id);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已删除「${server.name}」`);
    await refreshMcp();
  }

  async function toggleMcp(server: McpServerDto): Promise<void> {
    const res = await api.updateMcpServer(server.id, { enabled: !server.enabled });
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    await refreshMcp();
  }

  async function testMcp(server: McpServerDto): Promise<void> {
    setMcpResults((current) => ({ ...current, [server.id]: '测试中…' }));
    const res = await api.testMcpServer(server.id);
    setMcpResults((current) => ({
      ...current,
      [server.id]: res.ok
        ? res.data.ok
          ? `连接成功 · ${res.data.tools.length} 个工具${res.data.tools.length ? `：${res.data.tools.map((tool) => tool.name).join(', ')}` : ''}`
          : `连接失败：${res.data.error ?? '未知错误'}`
        : errorText(res),
    }));
  }

  async function openEditSkill(skill: SkillDto): Promise<void> {
    setError(null);
    setNotice(null);
    const res = await api.skill(skill.id, workspaceScope);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    const detail: SkillDetailDto = res.data.skill;
    setSkillDraft({
      id: detail.id,
      name: detail.name,
      description: detail.description,
      whenToUse: detail.whenToUse ?? '',
      allowedTools: detail.allowedTools.join(', '),
      body: detail.body,
      bundlePaths: detail.files
        .map((file) => file.path)
        .filter((path) => path !== 'SKILL.md'),
    });
  }

  function closeSkillEditor(): void {
    if (skillBusy) return;
    setSkillDraft(null);
    setError(null);
  }

  async function saveSkill(): Promise<void> {
    if (!skillDraft || skillBusy) return;
    const id = skillDraft.id.trim();
    if (!id) {
      setError('技能 id 不能为空');
      return;
    }
    const body: UpsertSkillRequest = {
      description: skillDraft.description.trim(),
      body: skillDraft.body,
      ...(skillDraft.name.trim() ? { name: skillDraft.name.trim() } : {}),
      whenToUse: skillDraft.whenToUse.trim(),
      allowedTools: skillDraft.allowedTools
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    };
    setSkillBusy(true);
    setError(null);
    const res = await api.upsertSkill(id, body, workspaceScope);
    setSkillBusy(false);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已保存技能「${res.data.skill.name}」`);
    setSkillDraft(null);
    await refreshSkills();
  }

  async function removeSkill(skill: SkillDto): Promise<void> {
    if (!window.confirm(`删除技能「${skill.name}」？`)) return;
    const res = await api.deleteSkill(skill.id, workspaceScope);
    if (!res.ok) {
      setError(errorText(res));
      return;
    }
    setNotice(`已删除「${skill.name}」`);
    await refreshSkills();
  }

  return (
    <section className="settings-section">
      {notice && <div className="agent-notice">{notice}</div>}
      {error && <div className="error-text">{error}</div>}

      <div className="section-head">
        <h3>MCP server</h3>
        <button className="btn" onClick={openCreateMcp}>新增 MCP server</button>
      </div>
      <div className="hint">
        MCP server 对所有 runtime（Claude / Codex / DeepSeek / builtin）自动生效；只有
        streamable HTTP 能被 Codex 使用，旧式 SSE 在 Codex 上会被跳过。
      </div>

      <div className="provider-list">
        {(mcpServers ?? []).map((server) => (
          <div className="provider-card" key={server.id}>
            <div className="provider-head">
              <div className="provider-title">
                <b>{server.name}</b>
                <span className="badge subtle">{TRANSPORT_LABEL[server.transport]}</span>
                {!server.enabled && <span className="badge subtle">已停用</span>}
              </div>
            </div>
            <div className="provider-meta mono">
              {server.transport === 'stdio'
                ? [server.command, ...server.args].filter(Boolean).join(' ')
                : server.url}
            </div>
            <div className="provider-meta">
              {server.transport === 'stdio'
                ? server.envKeys.length
                  ? `环境变量：${server.envKeys.join(', ')}`
                  : '无环境变量'
                : server.headerKeys.length
                  ? `请求头：${server.headerKeys.join(', ')}`
                  : '无请求头'}
            </div>
            <div className="settings-actions">
              <button className="btn" onClick={() => void openEditMcp(server)}>编辑</button>
              <button className="btn" onClick={() => void testMcp(server)}>测试连接</button>
              <button className="btn" onClick={() => void toggleMcp(server)}>
                {server.enabled ? '停用' : '启用'}
              </button>
              <button className="btn danger" onClick={() => void removeMcp(server)}>删除</button>
            </div>
            {mcpResults[server.id] && <div className="hint">{mcpResults[server.id]}</div>}
          </div>
        ))}
        {mcpServers !== null && mcpServers.length === 0 && (
          <div className="hint">还没有自定义 MCP server。</div>
        )}
      </div>
      <div className="section-head" style={{ marginTop: 24 }}>
        <h3>技能</h3>
        <div className="seg3" title="技能作用域">
          <button className={scope === 'user' ? 'active' : ''} onClick={() => setScope('user')}>
            全局
          </button>
          <button
            className={scope === 'workspace' ? 'active' : ''}
            disabled={!currentWorkspaceId}
            onClick={() => setScope('workspace')}
          >
            当前工作区
          </button>
        </div>
        <label className="btn" style={{ cursor: 'pointer' }}>
          导入 zip
          <input
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void importZip(file);
            }}
          />
        </label>
      </div>
      <div className="hint">
        工作区技能优先于同名全局技能。卡片底部：打勾 = 已同步到该 runtime，空圈 = 未同步；
        点一下切换（取消同步只删链接，不删技能本身）。
      </div>

      <div className="provider-list">
        {(skills ?? []).map((skill) => {
          const isTemplate = skill.source === 'template';
          const linkedExternals = (skill.runtimes ?? []).length > 0;
          return (
            <div className="provider-card" key={skill.id}>
              <div className="provider-head">
                <div className="provider-title">
                  <b>{skill.name}</b>
                  <span className="provider-id mono">{skill.id}</span>
                  <span className="badge subtle">
                    {isTemplate ? '模版（只读）' : skill.scope === 'user' ? '全局' : '工作区'}
                  </span>
                </div>
              </div>
              <div className="provider-meta">{skill.description}</div>
              {skill.whenToUse && <div className="provider-meta">适用：{skill.whenToUse}</div>}
              <div className="skill-foot">
                {isTemplate ? (
                  <div className="hint" style={{ margin: 0 }}>
                    {linkedExternals
                      ? '模版只读技能 · 已自动挂载到 Builtin / Claude / Codex / DSH / Antigravity'
                      : '模版只读技能 · Builtin 自动加载（点击「复制并覆盖」可自定义并同步到 Claude / Codex / DSH / Antigravity）'}
                  </div>
                ) : (
                  <div className="skill-sync">
                    <span className="skill-sync-label">同步到</span>
                    {ALL_RUNTIMES.map((runtime) => {
                      const on = (skill.runtimes ?? ALL_RUNTIMES).includes(runtime);
                      const label = RUNTIME_LABEL[runtime];
                      return (
                        <button
                          key={runtime}
                          type="button"
                          className={`skill-sync-chip${on ? ' on' : ''}`}
                          aria-pressed={on}
                          title={on ? `已同步到 ${label}，点击取消` : `未同步到 ${label}，点击同步`}
                          disabled={skillBusy}
                          onClick={() => void toggleSkillRuntime(skill, runtime)}
                        >
                          <span className="skill-sync-dot" aria-hidden="true">
                            {on ? '✓' : ''}
                          </span>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="skill-foot-actions">
                  <button className="btn tiny ghost" onClick={() => void openEditSkill(skill)}>
                    {isTemplate ? '复制并覆盖' : '编辑'}
                  </button>
                  {!isTemplate && (
                    <button className="btn tiny danger" onClick={() => void removeSkill(skill)}>
                      删除
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {skills !== null && skills.length === 0 && (
          <div className="hint">
            这个作用域还没有技能。技能是一个 SKILL.md + 可选 references/ scripts/ assets/ 的目录包。
          </div>
        )}
      </div>
      <div className="section-head" style={{ marginTop: 24 }}>
        <h3>其他工具装的技能</h3>
      </div>
      <div className="hint">
        扫描 Claude Code / Codex / DSH / Antigravity 自己的技能目录（跟随上方作用域），只显示不是 paboot 管的。
        paboot 同步过去的技能在上方开关里控制。
      </div>
      <div className="provider-list">
        {(runtimeSkills ?? []).filter((entry) => !entry.managedByPaboot).map((entry) => (
          <div className="provider-card" key={`${entry.runtime}:${entry.layout}:${entry.id}`}>
            <div className="provider-head">
              <div className="provider-title">
                <b>{entry.name}</b>
                <span className="provider-id mono">{entry.id}</span>
                <span className="badge subtle">{RUNTIME_LABEL[entry.runtime]}</span>
                {entry.managedByPaboot && <span className="badge subtle">paboot 管理</span>}
              </div>
            </div>
            <div className="provider-meta">{entry.description}</div>
            <div className="provider-meta mono" title={entry.path}>{entry.path}</div>
            <div className="settings-actions">
              <button
                className="btn danger"
                disabled={entry.managedByPaboot || skillBusy}
                onClick={() => void removeRuntimeSkill(entry)}
              >
                {entry.managedByPaboot ? '由 paboot 管理' : '删除'}
              </button>
            </div>
          </div>
        ))}
        {runtimeSkills !== null && runtimeSkills.every((entry) => entry.managedByPaboot) && (
          <div className="hint">这个作用域下没有其他工具安装的技能。</div>
        )}
      </div>

      {mcpDraft && (
        <div className="modal-scrim" onClick={closeMcpEditor}>
          <div
            className="modal provider-modal"
            role="dialog"
            aria-modal="true"
            aria-label="MCP server"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>{mcpDraft.id ? '编辑 MCP server' : '新增 MCP server'}</span>
              <button className="btn ghost" title="关闭" disabled={mcpBusy} onClick={closeMcpEditor}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="field">
              <label>名称</label>
              <input
                value={mcpDraft.name}
                placeholder="github"
                onChange={(event) => setMcpDraft({ ...mcpDraft, name: event.target.value })}
              />
              <div className="hint">字母、数字、下划线或短横线；不能以 paboot_ 开头。</div>
            </div>
            <div className="field">
              <label>类型</label>
              <select
                value={mcpDraft.transport}
                onChange={(event) =>
                  setMcpDraft({ ...mcpDraft, transport: event.target.value as McpServerTransport })
                }
              >
                <option value="stdio">本地进程（stdio）</option>
                <option value="http">远程 · Streamable HTTP</option>
                <option value="sse">远程 · 旧式 SSE</option>
              </select>
            </div>
            {mcpDraft.transport === 'stdio' ? (
              <>
                <div className="field">
                  <label>命令</label>
                  <input
                    value={mcpDraft.command}
                    placeholder="npx"
                    onChange={(event) => setMcpDraft({ ...mcpDraft, command: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label>参数（每行一个）</label>
                  <textarea
                    rows={3}
                    value={mcpDraft.args}
                    placeholder={'-y\n@modelcontextprotocol/server-github'}
                    onChange={(event) => setMcpDraft({ ...mcpDraft, args: event.target.value })}
                  />
                </div>
                <PairEditor
                  label="环境变量"
                  pairs={mcpDraft.env}
                  onChange={(env) => setMcpDraft({ ...mcpDraft, env })}
                />
              </>
            ) : (
              <>
                <div className="field">
                  <label>URL</label>
                  <input
                    value={mcpDraft.url}
                    placeholder="https://mcp.example.com/mcp"
                    onChange={(event) => setMcpDraft({ ...mcpDraft, url: event.target.value })}
                  />
                </div>
                <PairEditor
                  label="请求头"
                  pairs={mcpDraft.headers}
                  onChange={(headers) => setMcpDraft({ ...mcpDraft, headers })}
                />
              </>
            )}
            <label className="provider-clear-key">
              <input
                type="checkbox"
                checked={mcpDraft.enabled}
                onChange={(event) => setMcpDraft({ ...mcpDraft, enabled: event.target.checked })}
              />
              启用（关闭后不注入任何 runtime）
            </label>
            <div className="settings-actions">
              <button className="btn" disabled={mcpBusy} onClick={() => void saveMcp()}>
                保存
              </button>
              <button className="btn ghost" disabled={mcpBusy} onClick={closeMcpEditor}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {skillDraft && (
        <div className="modal-scrim" onClick={closeSkillEditor}>
          <div
            className="modal provider-modal"
            role="dialog"
            aria-modal="true"
            aria-label="技能"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>{skillDraft.id ? `编辑技能 ${skillDraft.id}` : '新增技能'}</span>
              <button className="btn ghost" title="关闭" disabled={skillBusy} onClick={closeSkillEditor}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="field">
              <label>ID</label>
              <input
                value={skillDraft.id}
                readOnly={Boolean(skillDraft.id) && Boolean(skills?.some((item) => item.id === skillDraft.id))}
                placeholder="release-notes"
                onChange={(event) => setSkillDraft({ ...skillDraft, id: event.target.value })}
              />
            </div>
            <div className="field">
              <label>名称</label>
              <input
                value={skillDraft.name}
                placeholder="发布说明"
                onChange={(event) => setSkillDraft({ ...skillDraft, name: event.target.value })}
              />
            </div>
            <div className="field">
              <label>描述（必填）</label>
              <input
                value={skillDraft.description}
                placeholder="什么时候该用这个技能"
                onChange={(event) => setSkillDraft({ ...skillDraft, description: event.target.value })}
              />
            </div>
            <div className="field">
              <label>适用场景（可选）</label>
              <input
                value={skillDraft.whenToUse}
                onChange={(event) => setSkillDraft({ ...skillDraft, whenToUse: event.target.value })}
              />
            </div>
            <div className="field">
              <label>允许的工具（可选，逗号分隔）</label>
              <input
                value={skillDraft.allowedTools}
                placeholder="Read, Write"
                onChange={(event) => setSkillDraft({ ...skillDraft, allowedTools: event.target.value })}
              />
            </div>
            <div className="field">
              <label>正文（Markdown，必填）</label>
              <textarea
                rows={10}
                value={skillDraft.body}
                placeholder={'# 步骤\n1. ...'}
                onChange={(event) => setSkillDraft({ ...skillDraft, body: event.target.value })}
              />
            </div>
            {skillDraft.bundlePaths && skillDraft.bundlePaths.length > 0 && (
              <div className="hint">
                包内文件：{skillDraft.bundlePaths.join('、')}
                （已有文件，本次编辑不会改动）
              </div>
            )}
            <div className="settings-actions">
              <button className="btn" disabled={skillBusy} onClick={() => void saveSkill()}>
                保存
              </button>
              <button className="btn ghost" disabled={skillBusy} onClick={closeSkillEditor}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function PairEditor({
  label,
  pairs,
  onChange,
}: {
  label: string;
  pairs: Pair[];
  onChange(next: Pair[]): void;
}) {
  return (
    <div className="field">
      <label>{label}</label>
      {pairs.map((pair, index) => (
        <div className="settings-actions" key={index} style={{ marginBottom: 6 }}>
          <input
            style={{ flex: 1 }}
            value={pair.key}
            placeholder="KEY"
            onChange={(event) =>
              onChange(pairs.map((item, i) => (i === index ? { ...item, key: event.target.value } : item)))
            }
          />
          <input
            style={{ flex: 2 }}
            value={pair.value}
            placeholder="value"
            onChange={(event) =>
              onChange(pairs.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))
            }
          />
          <button
            className="btn ghost"
            title="移除"
            onClick={() => onChange(pairs.filter((_, i) => i !== index))}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      <button className="btn" onClick={() => onChange([...pairs, { key: '', value: '' }])}>
        添加一项
      </button>
    </div>
  );
}
