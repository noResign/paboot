import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, exportKnowledge } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { Markdown } from '../chat/Markdown';
import { PLAN_STATUS_LABELS } from '../cabinet/planStatus';
import {
  TOP_FOLDERS,
  basenameOf,
  buildKnowledgeTree,
  topFolderForKind,
  type KnowledgeTreeFolder,
  type TopFolderKey,
} from './knowledgeTree';
import type {
  KnowledgeDocDetailDto,
  KnowledgeDocDto,
  KnowledgeDocumentKind,
  KnowledgePlanStatus,
} from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  workspaceName: string;
  onClose(): void;
}

const KNOWLEDGE_SUBKINDS: Array<{ id: KnowledgeDocumentKind; label: string }> = [
  { id: 'note', label: '笔记' },
  { id: 'tech_doc', label: '技术文档' },
  { id: 'adr', label: 'ADR' },
  { id: 'decision', label: '决策' },
  { id: 'gotcha', label: '踩坑' },
  { id: 'contract', label: '契约' },
  { id: 'runbook', label: 'Runbook' },
];

const CREATABLE_ROOTS = TOP_FOLDERS.filter((item) => item.creatable);

interface FormState {
  title: string;
  kind: KnowledgeDocumentKind;
  rootDir: TopFolderKey;
  subFolder: string;
  tags: string;
  summary: string;
  body: string;
}

const EMPTY_FORM: FormState = {
  title: '',
  kind: 'note',
  rootDir: 'knowledge',
  subFolder: '',
  tags: '',
  summary: '',
  body: '',
};

function formFrom(detail: KnowledgeDocDetailDto): FormState {
  return {
    title: detail.title,
    kind: detail.kind,
    rootDir: topFolderForKind(detail.kind),
    subFolder: '',
    tags: detail.tags.join(', '),
    summary: detail.summary ?? '',
    body: detail.body,
  };
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown };
    if (typeof record.message === 'string' && record.message) return record.message;
    if (typeof record.error === 'string' && record.error) return record.error;
  }
  return `请求失败（HTTP ${status}）`;
}

function renderPathBreadcrumb(posixPath: string): string {
  return posixPath.split('/').join(' / ');
}

/**
 * K0 knowledge explorer & Markdown editor.
 *
 * Mirrors the workspace knowledge directory tree (`WORKSPACE.md`,
 * `conventions/`, `requirements/`, `knowledge/`, `plans/`). Files are
 * auto-collected from disk; saving from the UI marks the document curated
 * silently without exposing verification workflow chrome.
 */
export function KnowledgePanel({ workspaceId, workspaceName, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [documents, setDocuments] = useState<KnowledgeDocDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<KnowledgeDocDetailDto | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');
  const [showProps, setShowProps] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const autoOpenedRef = useRef(false);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    const res = await api.knowledge(workspaceId, {
      q: query.trim() || undefined,
    });
    if (seq !== requestSeq.current) return;
    setLoading(false);
    setLoadedOnce(true);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setError(null);
    const docs = ((res.data as { documents: KnowledgeDocDto[] }).documents ?? []).filter(
      (doc) => doc.reviewStatus !== 'missing',
    );
    setDocuments(docs);
  }, [workspaceId, query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query.trim() ? 180 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const open = useCallback(
    async (doc: KnowledgeDocDto): Promise<void> => {
      setCreating(false);
      setSelectedId(doc.id);
      setError(null);
      const res = await api.knowledgeDoc(workspaceId, doc.id);
      if (!res.ok) {
        setError(errorMessage(res.data, res.status));
        return;
      }
      const loaded = (res.data as { document: KnowledgeDocDetailDto }).document;
      setDetail(loaded);
      setForm(formFrom(loaded));
    },
    [workspaceId],
  );

  // Open the workspace overview (or first doc) automatically on first load.
  useEffect(() => {
    if (autoOpenedRef.current || !loadedOnce || creating || selectedId) return;
    if (documents.length === 0) return;
    autoOpenedRef.current = true;
    const overview = documents.find((doc) => doc.path === 'WORKSPACE.md') ?? documents[0]!;
    void open(overview);
  }, [loadedOnce, creating, selectedId, documents, open]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  const tree = useMemo(() => buildKnowledgeTree(documents), [documents]);

  function startCreateIn(rootDir: TopFolderKey, subFolder = ''): void {
    const meta = TOP_FOLDERS.find((item) => item.key === rootDir) ?? TOP_FOLDERS[2]!;
    setCreating(true);
    setSelectedId(null);
    setDetail(null);
    setViewMode('edit');
    setShowProps(false);
    setError(null);
    setForm({
      ...EMPTY_FORM,
      rootDir: meta.key,
      kind: meta.defaultKind,
      subFolder,
    });
    // Ensure the target folder branch is expanded so the user sees where it lands.
    if (collapsed[rootDir]) {
      setCollapsed((prev) => ({ ...prev, [rootDir]: false }));
    }
  }

  function changeCreateRoot(nextRoot: TopFolderKey): void {
    const meta = TOP_FOLDERS.find((item) => item.key === nextRoot);
    if (!meta) return;
    setForm((prev) => ({
      ...prev,
      rootDir: nextRoot,
      kind: nextRoot === 'knowledge' && KNOWLEDGE_SUBKINDS.some((k) => k.id === prev.kind)
        ? prev.kind
        : meta.defaultKind,
    }));
  }

  const save = useCallback(async (): Promise<void> => {
    const title = form.title.trim();
    if (!title) {
      setError('标题不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    const tags = form.tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
    const summary = form.summary.trim() || null;

    const res = creating
      ? await api.createKnowledgeDoc(workspaceId, {
          title,
          body: form.body,
          kind: form.kind,
          folder: form.subFolder.trim() || null,
          tags,
          summary,
        })
      : selectedId
        ? await api.updateKnowledgeDoc(workspaceId, selectedId, {
            title,
            body: form.body,
            kind: form.kind,
            tags,
            summary,
          })
        : null;
    setBusy(false);
    if (!res) return;
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    const saved = (res.data as { document: KnowledgeDocDetailDto }).document;
    setCreating(false);
    setSelectedId(saved.id);
    setDetail(saved);
    setForm(formFrom(saved));
    setNotice(creating ? `已创建 ${saved.path}` : '已保存');
    void load();
  }, [creating, form, load, selectedId, workspaceId]);

  // Keyboard shortcuts: Esc closes modal; Cmd/Ctrl+S saves active document.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        if (creating || detail !== null) {
          event.preventDefault();
          if (!busy) void save();
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, creating, detail, onClose, save]);

  async function changePlanStatus(status: KnowledgePlanStatus): Promise<void> {
    if (!selectedId) return;
    const id = selectedId;
    setBusy(true);
    setError(null);
    const res = await api.setPlanStatus(workspaceId, id, status);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setDetail((prev) => (prev && prev.id === id ? { ...prev, planStatus: status } : prev));
    setDocuments((prev) =>
      prev.map((doc) => (doc.id === id ? { ...doc, planStatus: status } : doc)),
    );
    setNotice('方案状态已更新');
  }

  async function remove(): Promise<void> {
    if (!selectedId) return;
    if (!window.confirm(`删除「${form.title || detail?.title || '这篇文档'}」？此操作不可恢复。`)) return;
    setBusy(true);
    const res = await api.deleteKnowledgeDoc(workspaceId, selectedId);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setSelectedId(null);
    setDetail(null);
    setForm(EMPTY_FORM);
    setNotice('已删除');
    void load();
  }

  async function doExport(): Promise<void> {
    setBusy(true);
    const res = await exportKnowledge(
      workspaceId,
      `${workspaceName.replace(/[^A-Za-z0-9._-]+/g, '_') || 'workspace'}-knowledge.zip`,
    );
    setBusy(false);
    if (res.ok) setNotice(`已导出到 ${res.path}`);
    else if (res.code !== 'canceled') setError(res.message);
  }

  function toggleFolder(folderPath: string): void {
    setCollapsed((prev) => ({ ...prev, [folderPath]: !prev[folderPath] }));
  }

  function renderFileRow(doc: KnowledgeDocDto, depth: number, showFullPath = false) {
    const active = !creating && selectedId === doc.id;
    const fileName = basenameOf(doc.path);
    const isAi = doc.origin === 'agent';
    const isDerived = doc.authority === 'derived' && !isAi;
    return (
      <button
        key={doc.id}
        type="button"
        className={`kn-tree-file${active ? ' is-active' : ''}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        title={doc.path}
        onClick={() => void open(doc)}
      >
        <Icon name="file" size={13} className="kn-tree-icon" />
        <span className="kn-tree-file-main">
          <span className="kn-tree-file-title">{doc.title}</span>
          {showFullPath ? (
            <span className="kn-tree-file-sub mono">{doc.path}</span>
          ) : (
            fileName.toLowerCase() !== `${doc.title.toLowerCase()}.md` && (
              <span className="kn-tree-file-sub mono">{fileName}</span>
            )
          )}
        </span>
        {doc.kind === 'plan' && doc.planStatus && (
          <span className={`kn-status plan-${doc.planStatus}`}>
            {PLAN_STATUS_LABELS[doc.planStatus]}
          </span>
        )}
        {isAi && <span className="kn-ai-pill" title="由 Bot 生成">AI</span>}
        {isDerived && <span className="kn-derived-dot" title="外部新增或修改，保存后自动确认" />}
      </button>
    );
  }

  function renderFolder(folder: KnowledgeTreeFolder, depth: number) {
    const isCollapsed = collapsed[folder.path] === true;
    return (
      <div key={folder.path} className="kn-tree-group">
        <div
          className="kn-tree-folder-row"
          style={{ paddingLeft: 6 + depth * 14 }}
        >
          <button
            type="button"
            className="kn-tree-folder-btn"
            onClick={() => toggleFolder(folder.path)}
          >
            <Icon
              name={isCollapsed ? 'chevron-right' : 'chevron-down'}
              size={12}
              className="kn-tree-chevron"
            />
            <Icon name="folder" size={13} className="kn-tree-icon" />
            <span className="kn-tree-folder-name mono">{folder.name}</span>
            {folder.alias && <span className="kn-tree-folder-alias">{folder.alias}</span>}
            {folder.totalCount > 0 && (
              <span className="kn-tree-folder-count">{folder.totalCount}</span>
            )}
          </button>
          {folder.creatable && (
            <button
              type="button"
              className="kn-tree-add"
              title={`在 ${folder.path}/ 下新建文档`}
              aria-label={`在 ${folder.path}/ 下新建文档`}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                startCreateIn(folder.rootDir, folder.subFolder);
              }}
            >
              <Icon name="plus" size={12} />
            </button>
          )}
        </div>
        {!isCollapsed && (
          <div className="kn-tree-children">
            {folder.folders.map((child) => renderFolder(child, depth + 1))}
            {folder.files.map((doc) => renderFileRow(doc, depth + 1))}
            {folder.folders.length === 0 && folder.files.length === 0 && (
              <div
                className="kn-tree-empty-folder"
                style={{ paddingLeft: 28 + depth * 14 }}
              >
                空目录
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const editing = creating || detail !== null;
  const initialLoading = loading && !loadedOnce;
  const isSearching = query.trim().length > 0;
  const isKnowledgeKind =
    form.kind !== 'workspace_context' &&
    form.kind !== 'convention' &&
    form.kind !== 'requirement' &&
    form.kind !== 'plan';

  return (
    <div
      className="kn-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="工作区知识"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="kn-panel">
        <header className="kn-head">
          <div className="kn-head-copy">
            <div className="kn-head-title">
              <h2>知识库</h2>
              <span className="kn-workspace-chip">{workspaceName}</span>
            </div>
            <p className="hint">
              与工作区知识目录实时同步，按目录组织总览、规范、需求与资料（支持多级子目录）。
            </p>
          </div>
          <div className="kn-head-actions">
            <button
              className="btn primary"
              onClick={() => startCreateIn('knowledge')}
              disabled={busy}
            >
              <Icon name="plus" size={14} />
              新建文档
            </button>
            <button className="btn" onClick={() => void doExport()} disabled={busy}>
              导出 ZIP
            </button>
            <button className="icon-btn kn-close" title="关闭" aria-label="关闭" onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>

        <div className="kn-body">
          <aside className="kn-list">
            <div className="kn-sidebar-head">
              <span className="kn-sidebar-title">目录</span>
              <span className="kn-sidebar-count">{tree.totalDocs}</span>
            </div>
            <div className="kn-search-wrap">
              <Icon name="search" size={14} />
              <input
                className="kn-search"
                placeholder="搜索标题、路径或正文…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="kn-items">
              {initialLoading ? (
                <p className="kn-list-hint">加载中…</p>
              ) : isSearching ? (
                documents.length === 0 ? (
                  <div className="kn-list-empty">
                    <Icon name="search" size={18} />
                    <span>没有匹配的文档</span>
                  </div>
                ) : (
                  <div className="kn-tree-search-list">
                    {documents.map((doc) => renderFileRow(doc, 0, true))}
                  </div>
                )
              ) : (
                <div className="kn-tree">
                  {tree.rootFiles.map((doc) => renderFileRow(doc, 0))}
                  {tree.rootFiles.length > 0 && <div className="kn-tree-divider" />}
                  {tree.folders.map((folder) => renderFolder(folder, 0))}
                </div>
              )}
            </div>
          </aside>

          <section className="kn-detail">
            {!editing ? (
              <div className="kn-empty">
                <div className="kn-empty-icon">
                  <Icon name={documents.length === 0 ? 'folder' : 'file'} size={26} />
                </div>
                <h3>{initialLoading ? '加载中…' : documents.length === 0 ? '还没有知识文档' : '选择一篇文档'}</h3>
                <p className="hint">
                  {documents.length === 0
                    ? '点击左侧任意目录旁的 + 号新建文档，或直接把 Markdown 放入知识目录。'
                    : '从左侧目录树选择一篇文档阅读或编辑。'}
                </p>
                <div className="kn-empty-actions">
                  <button
                    className="btn primary"
                    onClick={() => startCreateIn('knowledge')}
                    disabled={busy}
                  >
                    <Icon name="plus" size={14} />
                    新建文档
                  </button>
                  <button className="btn" onClick={() => void doExport()} disabled={busy}>
                    导出 ZIP
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="kn-detail-bar">
                  <div className="kn-detail-loc">
                    {creating ? (
                      <div className="kn-create-path">
                        <select
                          className="kn-path-select mono"
                          value={form.rootDir}
                          onChange={(event) => changeCreateRoot(event.target.value as TopFolderKey)}
                          disabled={busy}
                          aria-label="目标目录"
                        >
                          {CREATABLE_ROOTS.map((root) => (
                            <option key={root.key} value={root.key}>
                              {root.key}/ ({root.alias})
                            </option>
                          ))}
                        </select>
                        <span className="kn-path-sep">/</span>
                        <input
                          className="kn-path-sub mono"
                          value={form.subFolder}
                          onChange={(event) => setForm({ ...form, subFolder: event.target.value })}
                          placeholder="子目录（可选，如 backend/auth）"
                          disabled={busy}
                        />
                      </div>
                    ) : (
                      <div className="kn-breadcrumb-wrap">
                        <span className="kn-breadcrumb mono" title={detail?.path}>
                          {detail ? renderPathBreadcrumb(detail.path) : ''}
                        </span>
                        {detail?.kind === 'plan' && (
                          <select
                            className="kn-plan-select"
                            value={detail.planStatus ?? 'draft'}
                            onChange={(event) =>
                              void changePlanStatus(event.target.value as KnowledgePlanStatus)
                            }
                            disabled={busy}
                            aria-label="方案状态"
                          >
                            {(Object.keys(PLAN_STATUS_LABELS) as KnowledgePlanStatus[]).map(
                              (status) => (
                                <option key={status} value={status}>
                                  {PLAN_STATUS_LABELS[status]}
                                </option>
                              ),
                            )}
                          </select>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="kn-detail-tools">
                    <div className="kn-mode-toggle" role="tablist" aria-label="视图模式">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'edit'}
                        className={`kn-mode-btn${viewMode === 'edit' ? ' is-active' : ''}`}
                        onClick={() => setViewMode('edit')}
                      >
                        <Icon name="pencil" size={12} />
                        编辑
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'preview'}
                        className={`kn-mode-btn${viewMode === 'preview' ? ' is-active' : ''}`}
                        onClick={() => setViewMode('preview')}
                      >
                        <Icon name="eye" size={12} />
                        预览
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`btn tiny ghost${showProps ? ' is-active' : ''}`}
                      onClick={() => setShowProps((prev) => !prev)}
                      title="展开或收起文档属性（摘要、分类、标签）"
                    >
                      <Icon name="sliders" size={12} />
                      属性
                    </button>
                    <button
                      type="button"
                      className="btn tiny primary"
                      onClick={() => void save()}
                      disabled={busy}
                    >
                      {creating ? '创建' : '保存'}
                    </button>
                    {detail && (
                      <button
                        type="button"
                        className="btn tiny danger"
                        onClick={() => void remove()}
                        disabled={busy}
                        title="永久删除该文档"
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>

                <input
                  className="kn-title-input"
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                  placeholder="文档标题…"
                  disabled={busy}
                />

                {showProps && (
                  <div className="kn-props">
                    <label className="kn-prop-field kn-prop-wide">
                      <span>摘要（留空自动提取首段）</span>
                      <input
                        value={form.summary}
                        onChange={(event) => setForm({ ...form, summary: event.target.value })}
                        placeholder="一句话概述，供 Agent 检索指针展示"
                        disabled={busy}
                      />
                    </label>
                    {isKnowledgeKind && (
                      <label className="kn-prop-field">
                        <span>资料分类</span>
                        <select
                          value={form.kind}
                          onChange={(event) =>
                            setForm({ ...form, kind: event.target.value as KnowledgeDocumentKind })
                          }
                          disabled={busy}
                        >
                          {KNOWLEDGE_SUBKINDS.map((kind) => (
                            <option key={kind.id} value={kind.id}>
                              {kind.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="kn-prop-field">
                      <span>标签（逗号分隔）</span>
                      <input
                        value={form.tags}
                        onChange={(event) => setForm({ ...form, tags: event.target.value })}
                        placeholder="api, auth"
                        disabled={busy}
                      />
                    </label>
                  </div>
                )}

                {viewMode === 'edit' ? (
                  <textarea
                    className="kn-editor mono"
                    value={form.body}
                    onChange={(event) => setForm({ ...form, body: event.target.value })}
                    placeholder="输入 Markdown 正文…（支持 Cmd/Ctrl + S 快捷保存）"
                    disabled={busy}
                    spellCheck={false}
                  />
                ) : (
                  <div className="kn-preview">
                    <Markdown text={form.body.trim() ? form.body : '*（正文为空）*'} />
                  </div>
                )}
              </>
            )}
            {error && <div className="kn-error">{error}</div>}
          </section>
        </div>

        {notice && <div className="ws-notice kn-notice">{notice}</div>}
      </div>
    </div>
  );
}
