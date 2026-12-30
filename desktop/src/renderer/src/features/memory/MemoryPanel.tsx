import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import {
  buildCategoryChips,
  buildMemoryBotOptions,
  buildSourceChips,
  createLatestRequestGate,
  filterByMemorySource,
  filterMemoryEpisodes,
  filterMemoryItems,
  MEMORY_CATEGORY_LABEL,
  MEMORY_CATEGORY_SPECS,
  memoryBotLabel,
  type MemoryCategoryFilter,
  type MemorySourceFilter,
} from './memoryList';
import type {
  AgentProfileDto,
  MemoryBriefDto,
  MemoryCategoryDto,
  MemoryEpisodeDto,
  MemoryItemDto,
  MemorySearchHitDto,
  MemorySensitivityDto,
  MemoryShareClassDto,
  MemoryStatusDto,
  WorkspaceMemoryDto,
} from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  workspaceName: string;
  family?: 'dev' | 'life';
  onClose(): void;
}

type Tab = 'items' | 'episodes';

const AUTHORITY_LABEL: Record<MemoryItemDto['authority'], string> = {
  user_confirmed: '已确认',
  derived: '自动提炼',
};

const SEARCH_KIND_LABEL: Record<MemorySearchHitDto['kind'], string> = {
  item: '记忆',
  episode: '会话足迹',
  document: '知识文档',
  source: '对话原话',
};

interface ItemDraft {
  id: string | null; // null = creating new item
  category: MemoryCategoryDto;
  topicKey: string;
  content: string;
  keywordsText: string;
  sensitivity: MemorySensitivityDto;
  /** Explicit owner for new items (`null` = workspace-wide); read-only display when editing. */
  agentId: string | null;
  agentLabel?: string | null;
}

function shortId(id: string): string {
  return id.replace(/-/g, '').slice(0, 4);
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown };
    if (typeof record.message === 'string' && record.message) return record.message;
    if (typeof record.error === 'string' && record.error) return record.error;
  }
  return `请求失败（HTTP ${status}）`;
}

function relativeTime(timestamp: number | null): string {
  if (!timestamp) return '—';
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function dateLabel(timestamp: number | null): string {
  if (timestamp === null) return '—';
  return new Date(timestamp).toLocaleDateString();
}

function parseKeywordsInput(raw: string): string[] {
  return raw
    .split(/[,\n，、]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function MemToggle({
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange(next: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      className={`mem-toggle${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="mem-toggle-track">
        <span className="mem-toggle-thumb" />
      </span>
      <span>{label}</span>
    </button>
  );
}

export function MemoryPanel({ workspaceId, workspaceName, family, onClose }: Props) {
  const scope = `workspace:${workspaceId}`;
  const isLife = family === 'life';
  const defaultCategory: MemoryCategoryDto = isLife ? 'preference' : 'convention';

  const [tab, setTab] = useState<Tab>('items');
  const [items, setItems] = useState<MemoryItemDto[]>([]);
  const [workspaceAgents, setWorkspaceAgents] = useState<AgentProfileDto[]>([]);
  const [episodes, setEpisodes] = useState<MemoryEpisodeDto[]>([]);
  const [brief, setBrief] = useState<MemoryBriefDto | null>(null);
  const [briefRefreshTick, setBriefRefreshTick] = useState(0);
  const [status, setStatus] = useState<MemoryStatusDto | null>(null);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [settings, setSettings] = useState<WorkspaceMemoryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const briefGateRef = useRef(createLatestRequestGate());

  const [showBriefPreview, setShowBriefPreview] = useState(false);
  const [showAdvancedControls, setShowAdvancedControls] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [forgetId, setForgetId] = useState<string | null>(null);
  const [promoteClass, setPromoteClass] = useState<MemoryShareClassDto>('portable');

  const [query, setQuery] = useState('');
  const [selectedSource, setSelectedSource] = useState<MemorySourceFilter>('all');
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategoryFilter>('all');
  const [briefAgentId, setBriefAgentId] = useState<string>('');

  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);

  /** Non-null when the user triggered on-demand FTS5 full-index search (Enter / 搜全库). */
  const [fullSearch, setFullSearch] = useState<{
    query: string;
    hits: MemorySearchHitDto[];
  } | null>(null);
  const [selectedHitId, setSelectedHitId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [itemsRes, episodesRes, statusRes, settingsRes, agentsRes] = await Promise.all([
      api.memoryItems(scope),
      api.memoryEpisodes(scope),
      api.memoryStatus(scope),
      api.workspaceMemory(workspaceId),
      api.workspaceAgents(workspaceId, true),
    ]);
    setLoading(false);
    if (settingsRes.ok) setSettings(settingsRes.data);
    if (agentsRes.ok) setWorkspaceAgents(agentsRes.data.agents);
    if (episodesRes.ok) {
      setEpisodes(episodesRes.data.episodes);
      setSelectedEpisodeId((cur) =>
        cur && episodesRes.data.episodes.some((ep) => ep.id === cur)
          ? cur
          : (episodesRes.data.episodes[0]?.id ?? null),
      );
    }
    if (statusRes.ok) {
      setStatus(statusRes.data);
      setStatusUnavailable(false);
    } else {
      setStatusUnavailable(true);
    }

    setBriefRefreshTick((tick) => tick + 1);

    if (!itemsRes.ok) {
      const code = (itemsRes.data as { code?: string } | null)?.code;
      if (code === 'memory_not_enabled') {
        setItems([]);
        setError(null);
        return;
      }
      setError(errorMessage(itemsRes.data, itemsRes.status));
      return;
    }
    setError(null);
    setItems(itemsRes.data.items);
  }, [scope, workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Independent L1 brief loader with monotonic request guard so switching Bot
  // perspective never reloads the whole panel and stale responses never win.
  useEffect(() => {
    const token = briefGateRef.current.next();
    void (async () => {
      const res = await api.memoryBrief(scope, briefAgentId || null);
      if (!briefGateRef.current.isCurrent(token)) return;
      if (res.ok) setBrief(res.data);
    })();
  }, [scope, briefAgentId, briefRefreshTick]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const queryFilteredItems = useMemo(
    () => filterMemoryItems(items, query),
    [items, query],
  );

  const sourceChips = useMemo(
    () => buildSourceChips(queryFilteredItems, selectedSource),
    [queryFilteredItems, selectedSource],
  );

  const sourceFilteredItems = useMemo(
    () => filterByMemorySource(queryFilteredItems, selectedSource),
    [queryFilteredItems, selectedSource],
  );

  const botOptions = useMemo(
    () => buildMemoryBotOptions(workspaceAgents, items),
    [workspaceAgents, items],
  );
  const localWritableBots = useMemo(
    () => buildMemoryBotOptions(workspaceAgents),
    [workspaceAgents],
  );

  const categoryChips = useMemo(
    () => buildCategoryChips(sourceFilteredItems, isLife, selectedCategory),
    [sourceFilteredItems, isLife, selectedCategory],
  );

  const visibleItems = useMemo(
    () =>
      selectedCategory === 'all'
        ? sourceFilteredItems
        : sourceFilteredItems.filter((item) => item.category === selectedCategory),
    [sourceFilteredItems, selectedCategory],
  );

  const visibleEpisodes = useMemo(
    () => filterMemoryEpisodes(episodes, query),
    [episodes, query],
  );

  useEffect(() => {
    if (showBriefPreview || draft?.id === null || fullSearch !== null) return;
    if (visibleItems.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleItems.some((item) => item.id === selectedId)) {
      setSelectedId(visibleItems[0]!.id);
    }
  }, [draft?.id, fullSearch, visibleItems, selectedId, showBriefPreview]);

  useEffect(() => {
    if (fullSearch !== null) return;
    if (visibleEpisodes.length === 0) {
      setSelectedEpisodeId(null);
      return;
    }
    if (!selectedEpisodeId || !visibleEpisodes.some((ep) => ep.id === selectedEpisodeId)) {
      setSelectedEpisodeId(visibleEpisodes[0]!.id);
    }
  }, [fullSearch, visibleEpisodes, selectedEpisodeId]);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  );

  const selectedEpisode = useMemo(
    () => episodes.find((ep) => ep.id === selectedEpisodeId) ?? null,
    [episodes, selectedEpisodeId],
  );

  const selectedHit = useMemo(
    () => fullSearch?.hits.find((hit) => `${hit.kind}-${hit.id}` === selectedHitId) ?? null,
    [fullSearch, selectedHitId],
  );

  function exitFullSearch(): void {
    setFullSearch(null);
    setSelectedHitId(null);
  }

  function startCreate(): void {
    setTab('items');
    exitFullSearch();
    setShowBriefPreview(false);
    setForgetId(null);
    setNotice(null);
    setError(null);
    const filteredBotId = selectedSource.startsWith('agent:')
      ? selectedSource.slice('agent:'.length)
      : null;
    const prefilledAgentId =
      filteredBotId && localWritableBots.some((bot) => bot.id === filteredBotId)
        ? filteredBotId
        : null;
    setDraft({
      id: null,
      category: selectedCategory === 'all' ? defaultCategory : selectedCategory,
      topicKey: '',
      content: '',
      keywordsText: '',
      sensitivity: 'normal',
      agentId: prefilledAgentId,
    });
  }

  function startEdit(item: MemoryItemDto): void {
    setShowBriefPreview(false);
    setForgetId(null);
    setNotice(null);
    setError(null);
    setDraft({
      id: item.id,
      category: item.category,
      topicKey: item.topicKey,
      content: item.content,
      keywordsText: item.keywords.join(', '),
      sensitivity: item.sensitivity,
      agentId: item.agentId ?? null,
      agentLabel: memoryBotLabel(item),
    });
  }

  async function saveDraft(): Promise<void> {
    if (!draft) return;
    const content = draft.content.trim();
    if (!content) {
      setError('记忆内容不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const keywords = parseKeywordsInput(draft.keywordsText);
    const topicKey = draft.topicKey.trim();

    const res =
      draft.id === null
        ? await api.createMemoryItem(scope, {
            category: draft.category,
            content,
            ...(topicKey ? { topicKey } : {}),
            ...(keywords.length > 0 ? { keywords } : {}),
            sensitivity: draft.sensitivity,
            ...(draft.agentId ? { agentId: draft.agentId } : {}),
          })
        : await api.updateMemoryItem(scope, draft.id, {
            category: draft.category,
            content,
            topicKey,
            keywords,
            sensitivity: draft.sensitivity,
          });
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    const savedItem = res.data.item;
    const nextCategory =
      selectedCategory !== 'all' && selectedCategory !== savedItem.category
        ? savedItem.category
        : selectedCategory;
    if (nextCategory !== selectedCategory) {
      setSelectedCategory(nextCategory);
    }
    if (selectedSource !== 'all' && filterByMemorySource([savedItem], selectedSource).length === 0) {
      setSelectedSource(savedItem.agentId ? `agent:${savedItem.agentId}` : 'workspace');
    }
    if (query.trim() && filterMemoryItems([savedItem], query).length === 0) {
      setQuery('');
    }
    setDraft(null);
    setSelectedId(savedItem.id);
    setNotice(draft.id === null ? '已添加新记忆' : '已保存修改');
    await load();
  }

  async function forget(id: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await api.forgetMemoryItem(scope, id);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setForgetId(null);
    setNotice('已忘记该条记忆，后续不会再从原对话重复提取');
    await load();
  }

  async function promote(item: MemoryItemDto): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await api.promoteMemoryItem(scope, item.id, promoteClass);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setNotice('已提升为全局记忆');
    await load();
  }

  async function updateSettings(patch: {
    enabled?: boolean;
    injectionEnabled?: boolean;
    profileMode?: 'off' | 'portable' | 'full';
    lifeReadable?: boolean;
  }): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await api.updateWorkspaceMemory(workspaceId, patch);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setSettings(res.data);
    await load();
  }

  async function runFullSearch(): Promise<void> {
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    setShowBriefPreview(false);
    setDraft(null);
    const res = await api.memorySearch(scope, q);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setFullSearch({ query: q, hits: res.data.hits });
    const first = res.data.hits[0];
    setSelectedHitId(first ? `${first.kind}-${first.id}` : null);
  }

  const memoryDisabled = settings !== null && !settings.enabled;
  const model = status?.extractionModel ?? null;
  const modelAvailable = status?.modelAvailable === true;
  const pending = status?.pendingSources ?? 0;

  const statusDotClass = memoryDisabled
    ? ''
    : modelAvailable
      ? ' is-on'
      : model
        ? ' is-warn'
        : '';
  const statusText = memoryDisabled
    ? '未开启'
    : statusUnavailable
      ? '状态暂不可用'
      : modelAvailable
        ? '自动整理中'
        : model
          ? '记忆模型不可用'
          : '未配置记忆模型';

  const primaryCategoryOptions = isLife
    ? MEMORY_CATEGORY_SPECS.filter((s) => s.family === 'life')
    : MEMORY_CATEGORY_SPECS.filter((s) => s.family === 'dev');
  const secondaryCategoryOptions = isLife
    ? MEMORY_CATEGORY_SPECS.filter((s) => s.family !== 'life')
    : MEMORY_CATEGORY_SPECS.filter((s) => s.family !== 'dev');

  const draftPreviewKeywords = draft ? parseKeywordsInput(draft.keywordsText) : [];
  const injectedCount = brief?.usedItemIds.length ?? 0;

  return (
    <div
      className="kn-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="记忆"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="kn-panel mem-panel">
        <header className="kn-head">
          <div className="kn-head-copy">
            <div className="kn-head-title">
              <h2>记忆</h2>
              <span className="kn-workspace-chip">{workspaceName}</span>
              <span
                className="mem-state-pill"
                title={
                  memoryDisabled
                    ? '工作区记忆默认关闭，开启后才会捕获、整理和注入记忆'
                    : !modelAvailable
                      ? '未配置可用记忆模型，不会记录待整理原话；请前往「设置 → 模型」配置 Key 并选择记忆模型'
                      : status?.lastSuccessAt
                        ? `最近整理：${relativeTime(status.lastSuccessAt)}`
                        : undefined
                }
              >
                <span className={`mem-dot${statusDotClass}`} />
                <span>{statusText}</span>
                {!memoryDisabled && model && <span className="mem-model mono">· {model}</span>}
                {!memoryDisabled && modelAvailable && status?.lastSuccessAt && (
                  <span>· 上次整理 {relativeTime(status.lastSuccessAt)}</span>
                )}
                {!memoryDisabled && pending > 0 && <span>· {pending} 待整理</span>}
              </span>
            </div>
            <p className="hint">
              {isLife
                ? '记住你的背景、习惯偏好与重要关系，新开对话时自动带入核心内容。'
                : '沉淀当前项目的编码约定、架构决策与踩坑记录；默认与个人隐私画像隔离。'}
            </p>
          </div>
          <div className="kn-head-actions">
            <button
              className="btn"
              onClick={() => {
                setTab('items');
                exitFullSearch();
                setDraft(null);
                setShowBriefPreview((prev) => !prev);
              }}
              title="查看每次新开对话时 Bot 默认带入的核心记忆内容"
            >
              <Icon name="eye" size={14} />
              {showBriefPreview ? '关闭注入预览' : '对话注入预览'}
              {injectedCount > 0 && <span className="mem-seg-count">{injectedCount}</span>}
            </button>
            <button
              className="btn primary"
              disabled={busy || memoryDisabled}
              title={memoryDisabled ? '请先开启此工作区的记忆' : '手动添加一条记忆'}
              onClick={startCreate}
            >
              <Icon name="plus" size={14} />
              新建记忆
            </button>
            <button className="icon-btn kn-close" title="关闭" aria-label="关闭" onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>

        <div className="mem-toolbar">
          <div className="mem-seg" role="tablist" aria-label="记忆视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'items' && fullSearch === null}
              className={`mem-seg-btn${tab === 'items' && fullSearch === null ? ' is-active' : ''}`}
              onClick={() => {
                exitFullSearch();
                setTab('items');
              }}
            >
              <span>记忆条目</span>
              {items.length > 0 && <span className="mem-seg-count">{items.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'episodes' && fullSearch === null}
              className={`mem-seg-btn${tab === 'episodes' && fullSearch === null ? ' is-active' : ''}`}
              onClick={() => {
                exitFullSearch();
                setShowBriefPreview(false);
                setTab('episodes');
              }}
            >
              <span>会话足迹</span>
              {episodes.length > 0 && <span className="mem-seg-count">{episodes.length}</span>}
            </button>
          </div>

          {settings && (
            <div className="mem-controls">
              <MemToggle
                checked={settings.enabled}
                disabled={busy}
                label="启用记忆"
                title="总开关：关闭后不捕获原话、不后台整理、不注入对话，也不消耗整理 token"
                onChange={(checked) => {
                  if (!checked) setShowAdvancedControls(false);
                  void updateSettings({ enabled: checked });
                }}
              />
              {settings.enabled && (
                <div className="mem-advanced-wrap">
                  <button
                    type="button"
                    className={`btn ghost tiny mem-advanced-trigger${showAdvancedControls ? ' is-open' : ''}`}
                    onClick={() => setShowAdvancedControls((open) => !open)}
                  >
                    高级选项
                    <Icon name="chevron-down" size={12} className="mem-advanced-caret" />
                  </button>
                  {showAdvancedControls && (
                    <div className="mem-advanced-popover" role="group" aria-label="高级记忆选项">
                      <MemToggle
                        checked={settings.injectionEnabled}
                        disabled={busy}
                        label="新对话自动带入"
                        title="开启后，新会话首轮自动带入核心记忆，并在每轮对话按需检索相关历史"
                        onChange={(checked) => void updateSettings({ injectionEnabled: checked })}
                      />
                      {isLife ? (
                        <label className="mem-advanced-field">
                          <span>全局画像</span>
                          <select
                            className="mem-select"
                            value={settings.profileMode ?? 'portable'}
                            disabled={busy}
                            onChange={(event) =>
                              void updateSettings({
                                profileMode: event.target.value as 'off' | 'portable' | 'full',
                              })
                            }
                          >
                            <option value="portable">跨空间共享</option>
                            <option value="full">完整（含个人）</option>
                            <option value="off">不带入</option>
                          </select>
                        </label>
                      ) : (
                        <>
                          <MemToggle
                            checked={settings.profileMode === 'portable'}
                            disabled={busy}
                            label="带入跨空间记忆"
                            title="将你在「个人空间」里提升为跨空间共享的记忆（如常用工具、技术背景、工作习惯）带入当前项目，不含个人隐私"
                            onChange={(checked) =>
                              void updateSettings({ profileMode: checked ? 'portable' : 'off' })
                            }
                          />
                          <MemToggle
                            checked={settings.lifeReadable === true}
                            disabled={busy}
                            label="个人空间可查"
                            title="允许在「个人空间」对话中只读检索此项目的公开工程记忆"
                            onChange={(checked) => void updateSettings({ lifeReadable: checked })}
                          />
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {!memoryDisabled && !statusUnavailable && !modelAvailable && (
          <div className="mem-model-banner">
            {model
              ? `当前记忆模型（${model}）不可用，不会记录待整理原话；请前往「设置 → 模型」检查 Key 与启用状态。`
              : '尚未配置记忆模型，当前不会记录待整理原话（仍可手动新建记忆）；请前往「设置 → 模型」选择用于记忆的模型。'}
          </div>
        )}

        <div className="mem-layout">
          <aside className="mem-sidebar">
            <div className="mem-search-row">
              <div className="mem-search-wrap">
                <Icon name="search" size={14} />
                <input
                  className="mem-search"
                  placeholder={
                    tab === 'items'
                      ? '筛选记忆，回车搜全库（含原话/知识）…'
                      : '筛选足迹，回车搜全库（含原话/知识）…'
                  }
                  value={query}
                  onChange={(event) => {
                    const next = event.target.value;
                    setQuery(next);
                    if (fullSearch !== null && next.trim() === '') exitFullSearch();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && query.trim()) void runFullSearch();
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="mem-search-clear"
                    aria-label="清空筛选"
                    onClick={() => {
                      setQuery('');
                      exitFullSearch();
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
              </div>
              {query.trim() && (
                <button
                  type="button"
                  className="btn ghost mem-fullsearch-btn"
                  title="跨记忆条目、会话足迹、知识文档与历史原话做全库检索"
                  disabled={busy}
                  onClick={() => void runFullSearch()}
                >
                  搜全库
                </button>
              )}
            </div>

            {fullSearch !== null ? (
              <>
                <div className="mem-fullsearch-bar">
                  <span>
                    全库检索「{fullSearch.query}」· {fullSearch.hits.length} 条
                  </span>
                  <button
                    type="button"
                    className="mem-fullsearch-back"
                    onClick={exitFullSearch}
                  >
                    返回列表
                  </button>
                </div>
                <div className="mem-groups">
                  {fullSearch.hits.length === 0 ? (
                    <div className="mem-sidebar-empty">
                      <Icon name="search" size={18} />
                      <span>未找到匹配结果</span>
                    </div>
                  ) : (
                    <div className="mem-rows">
                      {fullSearch.hits.map((hit) => {
                        const hid = `${hit.kind}-${hit.id}`;
                        return (
                          <button
                            type="button"
                            key={hid}
                            className={`mem-row${selectedHitId === hid ? ' is-active' : ''}`}
                            onClick={() => setSelectedHitId(hid)}
                          >
                            <span className="mem-row-summary">{hit.title}</span>
                            <span className="mem-row-meta">
                              <span className="mem-tag">{SEARCH_KIND_LABEL[hit.kind]}</span>
                              {hit.category && (
                                <span className="mem-tag">
                                  {MEMORY_CATEGORY_LABEL[hit.category]}
                                </span>
                              )}
                              {hit.path && <span className="mem-tag mono">{hit.path}</span>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : tab === 'items' ? (
              <>
                {items.length > 0 && sourceChips.length > 1 && (
                  <div className="mem-chips" role="tablist" aria-label="按来源筛选记忆">
                    {sourceChips.map((chip) => {
                      const active = selectedSource === chip.id;
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className={`mem-chip${active ? ' is-active' : ''}`}
                          onClick={() =>
                            setSelectedSource((cur) =>
                              cur === chip.id && chip.id !== 'all' ? 'all' : chip.id,
                            )
                          }
                        >
                          <span>{chip.label}</span>
                          <span className="mem-chip-count">{chip.count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {items.length > 0 && categoryChips.length > 1 && (
                  <div className="mem-chips" role="tablist" aria-label="按分类筛选记忆">
                    {categoryChips.map((chip) => {
                      const active = selectedCategory === chip.id;
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className={`mem-chip${active ? ' is-active' : ''}`}
                          onClick={() =>
                            setSelectedCategory((cur) =>
                              cur === chip.id && chip.id !== 'all' ? 'all' : chip.id,
                            )
                          }
                        >
                          <span>{chip.label}</span>
                          <span className="mem-chip-count">{chip.count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="mem-groups">
                  {loading ? (
                    <div className="mem-sidebar-empty">
                      <span>加载中…</span>
                    </div>
                  ) : items.length === 0 ? (
                    <div className="mem-sidebar-empty">
                      <Icon name="folder" size={18} />
                      <span>暂无记忆条目</span>
                    </div>
                  ) : visibleItems.length === 0 ? (
                    <div className="mem-sidebar-empty">
                      <Icon name="search" size={18} />
                      <span>没有匹配的记忆</span>
                      {query.trim() && (
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ marginTop: 6 }}
                          disabled={busy}
                          onClick={() => void runFullSearch()}
                        >
                          搜全库（含原话与知识库）
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mem-rows">
                      {visibleItems.map((item) => {
                        const isActive =
                          !showBriefPreview && draft?.id !== null && selectedId === item.id;
                        return (
                          <button
                            type="button"
                            key={item.id}
                            className={`mem-row${isActive ? ' is-active' : ''}`}
                            onClick={() => {
                              setShowBriefPreview(false);
                              if (draft !== null) setDraft(null);
                              setSelectedId(item.id);
                              setForgetId(null);
                            }}
                          >
                            <span className="mem-row-summary">{item.content}</span>
                            <span className="mem-row-meta">
                              {selectedCategory === 'all' && (
                                <span className="mem-tag">
                                  {MEMORY_CATEGORY_LABEL[item.category]}
                                </span>
                              )}
                              <span
                                className={
                                  item.authority === 'user_confirmed'
                                    ? 'mem-tag is-confirmed'
                                    : 'mem-tag'
                                }
                              >
                                {AUTHORITY_LABEL[item.authority]}
                              </span>
                              {memoryBotLabel(item) && (
                                <span className="mem-tag is-bot" title="由该 Bot 沉淀的专属记忆">
                                  {memoryBotLabel(item)}
                                </span>
                              )}
                              {item.scope !== scope && item.scopeLabel && (
                                <span className="mem-tag">{item.scopeLabel}</span>
                              )}
                              {item.sensitivity === 'private' && (
                                <span className="mem-tag is-warn">私密</span>
                              )}
                              <span className="mem-row-date">{relativeTime(item.updatedAt)}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {!memoryDisabled && !modelAvailable && !statusUnavailable && (
                  <div className="mem-sidebar-foot">
                    {model
                      ? '当前记忆模型不可用，请前往「设置 → 模型」检查 Provider Key。'
                      : '提示：到「设置 → 模型」勾选「用于记忆」可开启对话后自动提炼。'}
                  </div>
                )}
              </>
            ) : (
              <div className="mem-groups">
                {episodes.length === 0 ? (
                  <div className="mem-sidebar-empty">
                    <Icon name="clock" size={18} />
                    <span>暂无会话足迹</span>
                  </div>
                ) : visibleEpisodes.length === 0 ? (
                  <div className="mem-sidebar-empty">
                    <Icon name="search" size={18} />
                    <span>没有匹配的会话足迹</span>
                    {query.trim() && (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ marginTop: 6 }}
                        disabled={busy}
                        onClick={() => void runFullSearch()}
                      >
                        搜全库（含原话与知识库）
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="mem-rows">
                    {visibleEpisodes.map((ep) => {
                      const fileCount = new Set([...ep.filesRead, ...ep.filesModified]).size;
                      return (
                        <button
                          type="button"
                          key={ep.id}
                          className={`mem-row${selectedEpisodeId === ep.id ? ' is-active' : ''}`}
                          onClick={() => setSelectedEpisodeId(ep.id)}
                        >
                          <span className="mem-row-summary">{ep.title || '会话小结'}</span>
                          <span className="mem-row-meta">
                            {ep.handoff.trim() !== '' && (
                              <span className="mem-tag is-confirmed">有待续衔接</span>
                            )}
                            {ep.scope !== scope && ep.scopeLabel && (
                              <span className="mem-tag">{ep.scopeLabel}</span>
                            )}
                            {fileCount > 0 && <span className="mem-tag">{fileCount} 文件</span>}
                            <span className="mem-row-date">{relativeTime(ep.updatedAt)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </aside>

          <section className="mem-detail">
            {error && <p className="mem-error" style={{ marginBottom: 14 }}>{error}</p>}
            {notice && (
              <div className="mem-banner">
                <Icon name="check" size={14} />
                <span>{notice}</span>
              </div>
            )}

            {fullSearch === null && tab === 'items' && (
              <>
                {draft !== null ? (
                  <article className="mem-detail-body">
                    <div className="mem-detail-head">
                      <div>
                        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                          {draft.id === null ? '新建记忆' : '编辑记忆'}
                        </h3>
                        <p className="hint" style={{ margin: '4px 0 0', fontSize: 12 }}>
                          保存后将标记为「已确认」，后台自动提炼不会覆盖你的表述。
                        </p>
                      </div>
                    </div>

                    <div className="mem-form-card">
                      <div className="mem-form-grid">
                        <label className="mem-field">
                          <span>分类</span>
                          <select
                            className="mem-select"
                            style={{ height: 34, background: 'var(--surface-solid)' }}
                            value={draft.category}
                            onChange={(e) =>
                              setDraft({ ...draft, category: e.target.value as MemoryCategoryDto })
                            }
                          >
                            <optgroup label={isLife ? '个人记忆分类' : '工程记忆分类'}>
                              {primaryCategoryOptions.map((opt) => (
                                <option key={opt.category} value={opt.category}>
                                  {opt.label}
                                </option>
                              ))}
                            </optgroup>
                            <optgroup label="其他分类">
                              {secondaryCategoryOptions.map((opt) => (
                                <option key={opt.category} value={opt.category}>
                                  {opt.label}
                                </option>
                              ))}
                            </optgroup>
                          </select>
                        </label>

                        <label className="mem-field">
                          <span>可见范围</span>
                          <select
                            className="mem-select"
                            style={{ height: 34, background: 'var(--surface-solid)' }}
                            value={draft.sensitivity}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                sensitivity: e.target.value as MemorySensitivityDto,
                              })
                            }
                          >
                            <option value="normal">常规（按工作区策略可见）</option>
                            <option value="private">私密（绝不跨工作区共享）</option>
                          </select>
                        </label>
                      </div>

                      {draft.id === null ? (
                        <label className="mem-field">
                          <span>记忆归属</span>
                          <select
                            className="mem-select"
                            aria-label="记忆归属"
                            style={{ height: 34, background: 'var(--surface-solid)' }}
                            value={draft.agentId ?? ''}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                agentId: e.target.value || null,
                              })
                            }
                          >
                            <option value="">工作区通用（所有 Bot 共享）</option>
                            {localWritableBots.map((bot) => (
                              <option key={bot.id} value={bot.id}>
                                Bot 专属：{bot.name}
                                {!bot.enabled ? '（已停用）' : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        draft.agentLabel && (
                          <p className="hint" style={{ margin: 0, fontSize: 12 }}>
                            当前归属：Bot · {draft.agentLabel}
                          </p>
                        )
                      )}

                      <label className="mem-field">
                        <span>记忆内容</span>
                        <textarea
                          className="mem-textarea"
                          placeholder={
                            isLife
                              ? '用一两句话清晰描述，例如：平时喜欢喝无糖冰美式；家里养了一只叫旺财的柯基。'
                              : '用一两句话写清约定或经验，例如：数据库表变更必须在 migrations.ts 追加新版本，禁止修改已发布的 migration。'
                          }
                          value={draft.content}
                          onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                        />
                      </label>

                      <label className="mem-field">
                        <span>
                          检索关键词 / 别名{' '}
                          <span className="mem-field-hint">（可选，逗号分隔，提到相关词时更容易被召回）</span>
                        </span>
                        <input
                          className="mem-input"
                          placeholder={
                            isLife ? '例如：咖啡, 宠物狗, 柯基, 旺财' : '例如：migration, schema, 数据库迁移'
                          }
                          value={draft.keywordsText}
                          onChange={(e) => setDraft({ ...draft, keywordsText: e.target.value })}
                        />
                        {draftPreviewKeywords.length > 0 && (
                          <div className="mem-badges" style={{ marginTop: 4 }}>
                            {draftPreviewKeywords.map((kw) => (
                              <span key={kw} className="mem-kw-chip">
                                #{kw}
                              </span>
                            ))}
                          </div>
                        )}
                      </label>

                      <details className="mem-advanced" open={Boolean(draft.topicKey)}>
                        <summary>高级选项：主题标识（同标识的记忆会自动合并更新）</summary>
                        <div className="mem-advanced-body">
                          <input
                            className="mem-input mono"
                            placeholder="留空自动生成，例如：coffee-pref 或 db-migration-rule"
                            value={draft.topicKey}
                            onChange={(e) => setDraft({ ...draft, topicKey: e.target.value })}
                          />
                        </div>
                      </details>

                      <div className="mem-actions" style={{ paddingTop: 4 }}>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => void saveDraft()}
                          disabled={busy || !draft.content.trim()}
                        >
                          {draft.id === null ? '保存记忆' : '保存修改'}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setDraft(null)}
                          disabled={busy}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </article>
                ) : showBriefPreview ? (
                  <article className="mem-detail-body">
                    <div className="mem-detail-head">
                      <div className="mem-badges">
                        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                          新对话默认带入的记忆
                        </h3>
                        <span className="mem-tag is-confirmed">
                          {injectedCount > 0
                            ? `入选 ${injectedCount} 条 · ${brief?.charCount ?? 0} / 1400 字`
                            : '当前无自动带入内容'}
                        </span>
                        {brief?.truncated && <span className="mem-tag">已按字数上限精简</span>}
                      </div>
                      <div className="mem-head-btns">
                        {botOptions.length > 0 && (
                          <select
                            className="mem-select"
                            aria-label="预览视角"
                            value={briefAgentId}
                            onChange={(event) => setBriefAgentId(event.target.value)}
                          >
                            <option value="">通用视角</option>
                            {botOptions.map((bot) => (
                              <option key={bot.id} value={bot.id}>
                                Bot 视角：{bot.name}
                                {!bot.enabled ? '（已停用）' : ''}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setShowBriefPreview(false)}
                        >
                          返回详情
                        </button>
                      </div>
                    </div>

                    <div className="mem-preview-callout">
                      每次新开一场对话时，系统会按重要度自动挑选以下核心记忆放进 Bot 的背景提示中（同一场对话中途保持固定以提升响应速度；未列入下方的其余记忆由 Bot 在对话过程中按需检索）。
                    </div>

                    {brief && brief.markdown ? (
                      <pre className="mem-preview-box mono">{brief.markdown}</pre>
                    ) : (
                      <div className="kn-empty" style={{ margin: '12px 0' }}>
                        <div className="kn-empty-icon">
                          <Icon name="eye-off" size={24} />
                        </div>
                        <h3>当前暂无默认带入的记忆</h3>
                        <p className="hint">
                          {memoryDisabled
                            ? '此工作区尚未开启记忆，开启并添加记忆后即可在此预览 Bot 默认看到的背景内容。'
                            : settings?.injectionEnabled === false
                              ? '「新对话自动带入」开关已关闭，Bot 不会自动带入记忆。'
                              : '添加第一条记忆后，系统会自动生成新对话默认带入的背景摘要。'}
                        </p>
                      </div>
                    )}
                  </article>
                ) : selected ? (
                  <article className="mem-detail-body">
                    <div className="mem-detail-head">
                      <div className="mem-badges">
                        <span className="kn-status">
                          {MEMORY_CATEGORY_LABEL[selected.category]}
                        </span>
                        <span
                          className={`mem-tag${
                            selected.authority === 'user_confirmed' ? ' is-confirmed' : ''
                          }`}
                        >
                          {AUTHORITY_LABEL[selected.authority]}
                        </span>
                        {memoryBotLabel(selected) && (
                          <span className="mem-tag is-bot" title="由该 Bot 沉淀的专属记忆">
                            Bot · {memoryBotLabel(selected)}
                          </span>
                        )}
                        <span className="mem-tag">{selected.scopeLabel}</span>
                        {selected.sensitivity === 'private' && (
                          <span className="mem-tag is-warn">私密</span>
                        )}
                        <span className="mem-claim-id mono">#mem_{shortId(selected.id)}</span>
                      </div>

                      {selected.scope === scope && (
                        <div className="mem-head-btns">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => startEdit(selected)}
                            disabled={busy || memoryDisabled}
                            title={memoryDisabled ? '请先开启记忆后再编辑' : undefined}
                          >
                            <Icon name="pencil" size={13} />
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              setForgetId((cur) => (cur === selected.id ? null : selected.id))
                            }
                            disabled={busy}
                          >
                            <Icon name="trash" size={13} />
                            忘记
                          </button>
                        </div>
                      )}
                    </div>

                    {forgetId === selected.id && (
                      <div className="mem-danger-box">
                        <span>忘记后会归档该条记忆并记录墓碑，防止后台从原对话再次提取。</span>
                        <div className="mem-danger-actions">
                          <button
                            type="button"
                            className="btn danger"
                            onClick={() => void forget(selected.id)}
                            disabled={busy}
                          >
                            确认忘记
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => setForgetId(null)}
                            disabled={busy}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="mem-statement">
                      <p>{selected.content}</p>
                      {(selected.keywords.length > 0 || selected.topicKey) && (
                        <div className="mem-kw-bar">
                          {selected.keywords.map((kw) => (
                            <span key={kw} className="mem-kw-chip">
                              #{kw}
                            </span>
                          ))}
                          {selected.topicKey && (
                            <span className="mem-topic-chip mono">主题: {selected.topicKey}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <dl className="mem-meta-grid">
                      <div>
                        <dt>置信度</dt>
                        <dd>{Math.round(selected.confidence * 100)}%</dd>
                      </div>
                      <div>
                        <dt>重要度</dt>
                        <dd>{Math.round(selected.importance * 100)}%</dd>
                      </div>
                      <div>
                        <dt>对话命中</dt>
                        <dd>{selected.hitCount} 次</dd>
                      </div>
                      <div>
                        <dt>最近更新</dt>
                        <dd>{dateLabel(selected.updatedAt)}</dd>
                      </div>
                    </dl>

                    <section className="mem-section">
                      <h4>对话原话出处</h4>
                      {selected.evidence.length === 0 ? (
                        <p className="hint" style={{ margin: 0 }}>
                          此记忆由你手动添加，无历史对话原文引用。
                        </p>
                      ) : (
                        selected.evidence.map((ev) => (
                          <blockquote key={ev.sourceId} className="mem-quote-card">
                            “{ev.quote ?? '（无原话摘录）'}”
                          </blockquote>
                        ))
                      )}
                    </section>

                    {selected.scope === scope ? (
                      isLife && (
                        <div className="mem-promote-card">
                          <div className="mem-promote-copy">
                            <b>提升为全局记忆</b>
                            <span>让其他开启了「带入跨空间记忆」的工作区也能共享这条记忆</span>
                          </div>
                          <div className="mem-promote-controls">
                            <select
                              className="mem-select"
                              value={promoteClass}
                              disabled={busy || memoryDisabled}
                              onChange={(e) =>
                                setPromoteClass(e.target.value as MemoryShareClassDto)
                              }
                            >
                              <option value="portable">跨空间共享（开发项目可按需带入）</option>
                              <option value="personal">仅个人（仅完整画像可见）</option>
                              <option value="life_only">仅个人空间</option>
                            </select>
                            <button
                              type="button"
                              className="btn"
                              disabled={busy || memoryDisabled}
                              onClick={() => void promote(selected)}
                            >
                              提升
                            </button>
                          </div>
                        </div>
                      )
                    ) : (
                      <p className="hint" style={{ margin: 0 }}>
                        此条记忆来自「{selected.scopeLabel}」（只读），如需修改或忘记请切换到对应空间。
                      </p>
                    )}
                  </article>
                ) : memoryDisabled ? (
                  <div className="kn-empty">
                    <div className="kn-empty-icon">
                      <Icon name="sliders" size={24} />
                    </div>
                    <h3>此工作区尚未开启记忆</h3>
                    <p className="hint">
                      开启后，对话中明确的项目编码约定、架构取舍与踩坑经验会自动沉淀下来，下次新开会话时无需重复交代。
                    </p>
                    <div className="kn-empty-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busy}
                        onClick={() => void updateSettings({ enabled: true })}
                      >
                        开启工作区记忆
                      </button>
                    </div>
                    <div className="kn-empty-steps">
                      <span>默认隔离个人隐私</span>
                      <span>新对话自动带入</span>
                      <span>随时可改可忘</span>
                    </div>
                  </div>
                ) : (
                  <div className="kn-empty">
                    <div className="kn-empty-icon">
                      <Icon name="message" size={24} />
                    </div>
                    <h3>{items.length === 0 ? '还没有记录下记忆' : '选择一条记忆查看详情'}</h3>
                    <p className="hint">
                      {items.length === 0
                        ? isLife
                          ? '正常聊天即可在后台自动提炼，也可以直接在对话里对 Bot 说「记住…」，或手动新建一条。'
                          : '协作开发时可对 Bot 说「记住这个项目的约定…」，或点击下方按钮手动添加第一条工程记忆。'
                        : '从左侧列表选择一条记忆进行查看、编辑或忘记。'}
                    </p>
                    {items.length === 0 && (
                      <>
                        <div className="kn-empty-actions">
                          <button
                            type="button"
                            className="btn primary"
                            disabled={busy}
                            onClick={startCreate}
                          >
                            <Icon name="plus" size={14} />
                            新建第一条记忆
                          </button>
                        </div>
                        <div className="kn-empty-steps">
                          <span>对话自动提炼</span>
                          <span>说「记住…」即时保存</span>
                          <span>忘记后不再复燃</span>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            )}

            {fullSearch === null && tab === 'episodes' && (
              <>
                {selectedEpisode ? (
                  <article className="mem-detail-body">
                    <div className="mem-detail-head">
                      <div className="mem-badges">
                        <span className="kn-status">会话足迹</span>
                        <span className="mem-tag">{selectedEpisode.scopeLabel}</span>
                        {selectedEpisode.sessionId && (
                          <span className="mem-claim-id mono">
                            会话 #{shortId(selectedEpisode.sessionId)}
                          </span>
                        )}
                      </div>
                      <span className="mem-claim-id mono">
                        {relativeTime(selectedEpisode.updatedAt)}
                      </span>
                    </div>

                    <div className="mem-statement">
                      <p>{selectedEpisode.title || '会话小结'}</p>
                      {selectedEpisode.summary && selectedEpisode.summary !== selectedEpisode.title && (
                        <p
                          style={{
                            marginTop: 8,
                            fontSize: 13,
                            fontWeight: 400,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {selectedEpisode.summary}
                        </p>
                      )}
                    </div>

                    {selectedEpisode.handoff.trim() !== '' && (
                      <div className="mem-handoff-card">
                        <h4>待续衔接点（下次说「接着上次弄」将自动带入）</h4>
                        <p>{selectedEpisode.handoff}</p>
                      </div>
                    )}

                    {selectedEpisode.outcomes.length > 0 && (
                      <section className="mem-section">
                        <h4>本场对话进展</h4>
                        <div className="mem-statement" style={{ padding: '12px 16px' }}>
                          {selectedEpisode.outcomes.map((outcome, idx) => (
                            <p
                              key={`${idx}-${outcome}`}
                              style={{
                                fontSize: 13,
                                fontWeight: 400,
                                marginTop: idx === 0 ? 0 : 6,
                              }}
                            >
                              • {outcome}
                            </p>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="mem-section">
                      <h4>修改的文件（{selectedEpisode.filesModified.length}）</h4>
                      {selectedEpisode.filesModified.length === 0 ? (
                        <p className="hint" style={{ margin: 0 }}>
                          无文件修改记录。
                        </p>
                      ) : (
                        <div className="mem-file-list">
                          {selectedEpisode.filesModified.map((file) => (
                            <div key={file} className="mem-file-row mono">
                              <Icon name="file" size={13} />
                              <span>{file}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="mem-section">
                      <h4>读取的文件（{selectedEpisode.filesRead.length}）</h4>
                      {selectedEpisode.filesRead.length === 0 ? (
                        <p className="hint" style={{ margin: 0 }}>
                          无文件读取记录。
                        </p>
                      ) : (
                        <div className="mem-file-list">
                          {selectedEpisode.filesRead.map((file) => (
                            <div key={file} className="mem-file-row mono">
                              <Icon name="file" size={13} />
                              <span>{file}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </article>
                ) : (
                  <div className="kn-empty">
                    <div className="kn-empty-icon">
                      <Icon name="clock" size={24} />
                    </div>
                    <h3>还没有会话足迹</h3>
                    <p className="hint">
                      在开启记忆的工作区完成对话后，系统会自动汇总每场对话的进展、涉及文件与未完衔接点。
                    </p>
                  </div>
                )}
              </>
            )}

            {fullSearch !== null && (
              <>
                {selectedHit ? (
                  <article className="mem-detail-body">
                    <div className="mem-detail-head">
                      <div className="mem-badges">
                        <span className="kn-status">{SEARCH_KIND_LABEL[selectedHit.kind]}</span>
                        {selectedHit.category && (
                          <span className="mem-tag">
                            {MEMORY_CATEGORY_LABEL[selectedHit.category]}
                          </span>
                        )}
                      </div>
                      <div className="mem-head-btns">
                        {selectedHit.kind === 'item' &&
                          items.some((item) => item.id === selectedHit.id) && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                exitFullSearch();
                                setTab('items');
                                setSelectedCategory('all');
                                setQuery('');
                                setSelectedId(selectedHit.id);
                              }}
                            >
                              查看原条目
                            </button>
                          )}
                        {selectedHit.kind === 'episode' &&
                          episodes.some((ep) => ep.id === selectedHit.id) && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                exitFullSearch();
                                setTab('episodes');
                                setQuery('');
                                setSelectedEpisodeId(selectedHit.id);
                              }}
                            >
                              查看足迹
                            </button>
                          )}
                        <span className="mem-claim-id mono">
                          相关度 {selectedHit.score.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    <div className="mem-statement">
                      <p>{selectedHit.title}</p>
                      {selectedHit.snippet && selectedHit.snippet !== selectedHit.title && (
                        <p
                          style={{
                            marginTop: 8,
                            fontSize: 13,
                            fontWeight: 400,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {selectedHit.snippet}
                        </p>
                      )}
                    </div>

                    {selectedHit.path && (
                      <section className="mem-section">
                        <h4>文档路径</h4>
                        <div className="mem-file-row mono">
                          <Icon name="file" size={13} />
                          <span>{selectedHit.path}</span>
                        </div>
                      </section>
                    )}

                    {selectedHit.files && selectedHit.files.length > 0 && (
                      <section className="mem-section">
                        <h4>关联文件</h4>
                        <div className="mem-file-list">
                          {selectedHit.files.map((file) => (
                            <div key={file} className="mem-file-row mono">
                              <Icon name="file" size={13} />
                              <span>{file}</span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </article>
                ) : (
                  <div className="kn-empty">
                    <div className="kn-empty-icon">
                      <Icon name="search" size={24} />
                    </div>
                    <h3>全库未找到「{fullSearch.query}」</h3>
                    <p className="hint">
                      已检索记忆条目、会话足迹、知识文档与历史对话原话，换个关键词试试或返回列表。
                    </p>
                    <div className="kn-empty-actions">
                      <button type="button" className="btn" onClick={exitFullSearch}>
                        返回列表
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
