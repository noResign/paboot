import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { runtimeIdentity, sortRuntimes } from '../../../../shared/runtime-identity';
import { Icon } from '../../ui/Icon';
import {
  quotaUnavailableLabel,
  remainingPercent,
  resetCountdown,
} from '../chat/quotaBadge';
import type {
  AgentDto,
  ConfigResponse,
  ProviderDto,
  ProviderModelDto,
  RuntimeQuotaDto,
} from '../../../../shared/contract';

type ProviderKind = 'anthropic' | 'openai';

interface ModelDraft extends ProviderModelDto {
  /** Used only by React lists before the daemon assigns an id. */
  rowKey: string;
}

interface ProviderDraft {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  apiKey: string;
  clearKey: boolean;
  hasApiKey: boolean;
  models: ModelDraft[];
}

const EMPTY_DRAFT: ProviderDraft = {
  id: '',
  kind: 'openai',
  label: '',
  baseUrl: '',
  apiKey: '',
  clearKey: false,
  hasApiKey: false,
  models: [],
};

const PROVIDER_KIND_LABEL: Record<ProviderKind, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
};

function normalizedLabel(value: string): string {
  return value.replace(/[\s_-]+/g, '').toLowerCase();
}

function showProviderId(provider: ProviderDto): boolean {
  return normalizedLabel(provider.id) !== normalizedLabel(provider.label || provider.id);
}

function modelDraft(model?: ProviderModelDto): ModelDraft {
  return {
    rowKey: crypto.randomUUID(),
    id: model?.id ?? '',
    label: model?.label ?? '',
    contextWindow: model?.contextWindow,
    maxOutput: model?.maxOutput,
    supportsTools: model?.supportsTools ?? true,
    supportsImages: model?.supportsImages ?? false,
    enabled: model?.enabled ?? true,
  };
}

function editDraft(provider: ProviderDto): ProviderDraft {
  return {
    id: provider.id,
    kind: provider.kind,
    label: provider.label,
    baseUrl: provider.baseUrl,
    apiKey: '',
    clearKey: false,
    hasApiKey: provider.hasApiKey,
    models: provider.models.map((model) => modelDraft(model)),
  };
}

interface TestStatus {
  tone: 'info' | 'ok' | 'error';
  text: string;
}

interface RuntimeQuotaEntry {
  loading: boolean;
  quota: RuntimeQuotaDto | null;
  failedStatus: number | null;
}

/**
 * Provider management for the builtin runtime and Memory. The daemon's provider
 * catalog is global: one key set and one model catalog feed both consumers.
 */
export function ProviderSection() {
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  /** Persisted global settings from /api/config. */
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [memoryModel, setMemoryModel] = useState<string | null>(null);
  /** Checkbox states inside the currently open provider editor. */
  const [draftDefaultModel, setDraftDefaultModel] = useState<string | null>(null);
  const [draftMemoryModel, setDraftMemoryModel] = useState<string | null>(null);
  /** True only when the user explicitly clicked the role buttons in this editor session. */
  const [defaultModelTouched, setDefaultModelTouched] = useState(false);
  const [memoryModelTouched, setMemoryModelTouched] = useState(false);
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [editing, setEditing] = useState(false);
  const [focusKeyOnOpen, setFocusKeyOnOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestStatus>>({});
  const [runtimes, setRuntimes] = useState<AgentDto[]>([]);
  const [runtimesLoading, setRuntimesLoading] = useState(true);
  const [runtimeQuotas, setRuntimeQuotas] = useState<Record<string, RuntimeQuotaEntry>>({});
  const quotaGenRef = useRef(0);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void refresh();
    void refreshRuntimeQuotas(false);
    return () => {
      quotaGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (draft && focusKeyOnOpen) {
      apiKeyInputRef.current?.focus();
      setFocusKeyOnOpen(false);
    }
  }, [draft, focusKeyOnOpen]);

  const configuredProviders = useMemo(
    () => providers.filter((provider) => provider.hasApiKey),
    [providers],
  );
  const unconfiguredProviders = useMemo(
    () => providers.filter((provider) => !provider.hasApiKey),
    [providers],
  );

  function resolveModelLabel(qualifiedId: string | null): string | null {
    if (!qualifiedId) return null;
    const colon = qualifiedId.indexOf(':');
    if (colon <= 0) return qualifiedId;
    const pid = qualifiedId.slice(0, colon);
    const mid = qualifiedId.slice(colon + 1);
    const p = providers.find((item) => item.id === pid);
    const m = p?.models.find((item) => item.id === mid);
    return m?.label?.trim() || mid;
  }

  const defaultModelLabel = useMemo(
    () => resolveModelLabel(defaultModel),
    [defaultModel, providers],
  );
  const memoryModelLabel = useMemo(
    () => resolveModelLabel(memoryModel),
    [memoryModel, providers],
  );

  const title = useMemo(
    () => (draft ? (editing ? `编辑 ${draft.label || draft.id}` : '新增 Provider') : ''),
    [draft, editing],
  );

  useEffect(() => {
    if (!draft) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) closeEditor();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft, busy]);

  function closeEditor(): void {
    if (busy) return;
    setDraft(null);
    setDraftDefaultModel(defaultModel);
    setDraftMemoryModel(memoryModel);
    setDefaultModelTouched(false);
    setMemoryModelTouched(false);
    setError(null);
  }

  const anyQuotaLoading = useMemo(
    () => runtimesLoading || Object.values(runtimeQuotas).some((entry) => entry.loading),
    [runtimesLoading, runtimeQuotas],
  );

  async function refreshRuntimeQuotas(forceRefresh: boolean): Promise<void> {
    const gen = ++quotaGenRef.current;
    setRuntimesLoading(true);
    const agentsRes = await api.agents();
    if (quotaGenRef.current !== gen) return;
    setRuntimesLoading(false);
    if (!agentsRes.ok) return;

    const available = sortRuntimes(agentsRes.data.agents.filter((agent) => agent.available));
    setRuntimes(available);
    setRuntimeQuotas(() => {
      const next: Record<string, RuntimeQuotaEntry> = {};
      for (const agent of available) {
        next[agent.id] = { loading: true, quota: null, failedStatus: null };
      }
      return next;
    });

    for (const agent of available) {
      void api.agentQuota(agent.id, { refresh: forceRefresh }).then((res) => {
        if (quotaGenRef.current !== gen) return;
        setRuntimeQuotas((current) => ({
          ...current,
          [agent.id]: {
            loading: false,
            quota: res.ok ? res.data.quota : null,
            failedStatus: res.ok ? null : res.status,
          },
        }));
      });
    }
  }

  async function refresh(): Promise<void> {
    const [res, configRes] = await Promise.all([api.providers(), api.config()]);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '加载 Provider 失败'));
      return;
    }
    setProviders(res.data.providers);
    if (configRes.ok) {
      const cfg = configRes.data as ConfigResponse;
      setDefaultModel(cfg.defaultModel ?? null);
      setMemoryModel(cfg.memoryModel ?? null);
    }
  }

  function openCreate(): void {
    setEditing(false);
    setDraft({ ...EMPTY_DRAFT, models: [] });
    setDraftDefaultModel(defaultModel);
    setDraftMemoryModel(memoryModel);
    setDefaultModelTouched(false);
    setMemoryModelTouched(false);
    setError(null);
  }

  function openEdit(provider: ProviderDto, focusKey = false): void {
    setEditing(true);
    setDraft(editDraft(provider));
    setDraftDefaultModel(defaultModel);
    setDraftMemoryModel(memoryModel);
    setDefaultModelTouched(false);
    setMemoryModelTouched(false);
    setFocusKeyOnOpen(focusKey);
    setError(null);
  }

  async function save(): Promise<void> {
    if (!draft || busy) return;
    if (!editing && !draft.id.trim()) {
      setError('Provider id 不能为空');
      return;
    }
    if (!draft.baseUrl.trim()) {
      setError('baseUrl 不能为空');
      return;
    }
    const models = draft.models
      .filter((model) => model.id.trim())
      .map((model) => ({
        id: model.id.trim(),
        ...(model.label?.trim() ? { label: model.label.trim() } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.maxOutput ? { maxOutput: model.maxOutput } : {}),
        supportsTools: model.supportsTools !== false,
        supportsImages: model.supportsImages === true,
        enabled: model.enabled !== false,
      }));
    setBusy(true);
    setError(null);
    const common = {
      kind: draft.kind,
      label: draft.label.trim() || draft.id.trim(),
      baseUrl: draft.baseUrl.trim(),
      models,
    };
    const res = editing
      ? await api.updateProvider(draft.id, {
          ...common,
          ...(draft.clearKey
            ? { apiKey: null }
            : draft.apiKey.trim()
              ? { apiKey: draft.apiKey.trim() }
              : {}),
        })
      : await api.createProvider({
          id: draft.id.trim(),
          ...common,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        });
    setBusy(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '保存 Provider 失败'));
      return;
    }
    const patch: { defaultModel?: string | null; memoryModel?: string | null } = {};
    if (editing && defaultModelTouched && draftDefaultModel !== defaultModel) {
      patch.defaultModel = draftDefaultModel;
    }
    if (editing && memoryModelTouched && draftMemoryModel !== memoryModel) {
      patch.memoryModel = draftMemoryModel;
    }
    if (Object.keys(patch).length > 0) {
      // Only persist explicit clicks on the role toggle buttons. Disabling or
      // deleting a model leaves role reconciliation to the daemon's
      // `syncModelDefaults` (so auto-advancing `default_model` is never clobbered).
      const configRes = await api.updateConfig(patch);
      if (!configRes.ok) {
        const { apiCode, message } = apiErrorOf(configRes.data);
        setError(friendlyMessage(apiCode, configRes.status, message, '保存模型设置失败'));
      } else {
        if ('defaultModel' in patch) setDefaultModel(draftDefaultModel);
        if ('memoryModel' in patch) setMemoryModel(draftMemoryModel);
      }
    }
    setDefaultModelTouched(false);
    setMemoryModelTouched(false);
    setDraft(null);
    await refresh();
  }

  async function remove(provider: ProviderDto): Promise<void> {
    if (!window.confirm(`删除 Provider「${provider.label || provider.id}」？历史会话会保留，但之后使用该模型的 run 会失败。`)) {
      return;
    }
    const res = await api.deleteProvider(provider.id);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '删除 Provider 失败'));
      return;
    }
    await refresh();
  }

  async function test(provider: ProviderDto): Promise<void> {
    setTestResults((current) => ({ ...current, [provider.id]: { tone: 'info', text: '测试中…' } }));
    const res = await api.testProvider(provider.id);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setTestResults((current) => ({
        ...current,
        [provider.id]: { tone: 'error', text: friendlyMessage(apiCode, res.status, message, '连接失败') },
      }));
      return;
    }
    setTestResults((current) => ({
      ...current,
      [provider.id]: {
        tone: 'ok',
        text: `连接成功 · ${res.data.latencyMs}ms · ${res.data.modelCount ?? 0} 个模型`,
      },
    }));
  }

  async function refreshModels(provider: ProviderDto): Promise<void> {
    setTestResults((current) => ({ ...current, [provider.id]: { tone: 'info', text: '刷新模型…' } }));
    const res = await api.refreshProviderModels(provider.id);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setTestResults((current) => ({
        ...current,
        [provider.id]: { tone: 'error', text: friendlyMessage(apiCode, res.status, message, '刷新模型失败') },
      }));
      return;
    }
    setTestResults((current) => ({
      ...current,
      [provider.id]: { tone: 'ok', text: `已刷新 · ${res.data.provider.models.length} 个模型` },
    }));
    await refresh();
  }

  function patchModel(index: number, patch: Partial<ModelDraft>): void {
    setDraft((current) => current && {
      ...current,
      models: current.models.map((model, i) => (i === index ? { ...model, ...patch } : model)),
    });
  }

  function renderConfiguredCard(provider: ProviderDto) {
    const enabledModels = provider.models.filter((model) => model.enabled !== false);
    const visibleModels = enabledModels.slice(0, 6);
    const hiddenCount = enabledModels.length - visibleModels.length;
    const status = testResults[provider.id];
    return (
      <div className="provider-card configured" key={provider.id}>
        <div className="provider-head">
          <div className="provider-title">
            <b>{provider.label || provider.id}</b>
            {showProviderId(provider) && <span className="provider-id mono">{provider.id}</span>}
            <span className="badge subtle">{PROVIDER_KIND_LABEL[provider.kind]}</span>
          </div>
          <span className="provider-key ok">
            <span className="provider-key-dot" />
            已配置{provider.apiKeySource ? ` · ${provider.apiKeySource}` : ''}
          </span>
        </div>
        <div className="provider-meta mono">{provider.baseUrl}</div>
        <div className="provider-model-chips">
          {visibleModels.length > 0 ? (
            <>
              {visibleModels.map((model) => {
                const qualified = `${provider.id}:${model.id}`;
                const isDefault = defaultModel === qualified;
                const isMemory = memoryModel === qualified;
                return (
                  <span
                    className={`provider-chip${isDefault ? ' is-default' : ''}${isMemory ? ' is-memory' : ''}`}
                    key={model.id}
                    title={model.id}
                  >
                    <span>{model.label?.trim() || model.id}</span>
                    {isDefault && <span className="provider-chip-tag is-default">默认</span>}
                    {isMemory && <span className="provider-chip-tag">记忆</span>}
                  </span>
                );
              })}
              {hiddenCount > 0 && <span className="provider-chip more">+{hiddenCount}</span>}
            </>
          ) : (
            <span className="provider-empty-models">未启用模型</span>
          )}
        </div>
        <div className="provider-foot">
          <div className="settings-actions">
            <button className="btn" onClick={() => openEdit(provider)}>编辑</button>
            <button className="btn" onClick={() => void test(provider)}>测试连接</button>
            <button className="btn" onClick={() => void refreshModels(provider)}>刷新模型</button>
            {!provider.builtin && (
              <button className="btn danger" onClick={() => void remove(provider)}>删除</button>
            )}
          </div>
          {status && <span className={`provider-status ${status.tone}`}>{status.text}</span>}
        </div>
      </div>
    );
  }

  function renderUnconfiguredRow(provider: ProviderDto) {
    return (
      <div className="provider-card unconfigured" key={provider.id}>
        <div className="provider-compact-info">
          <div className="provider-title">
            <b>{provider.label || provider.id}</b>
            {showProviderId(provider) && <span className="provider-id mono">{provider.id}</span>}
            <span className="badge subtle">{PROVIDER_KIND_LABEL[provider.kind]}</span>
          </div>
          <div className="provider-meta mono">{provider.baseUrl}</div>
        </div>
        <div className="provider-compact-actions">
          <button className="btn soft" onClick={() => openEdit(provider, true)}>配置 Key</button>
          {!provider.builtin && (
            <button className="btn danger" onClick={() => void remove(provider)}>删除</button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="settings-section">
      <div className="section-head">
        <div className="provider-section-title">
          <h3>模型</h3>
          {defaultModelLabel && (
            <span className="provider-default-pill" title={`当前默认模型：${defaultModel}`}>
              默认 · {defaultModelLabel}
            </span>
          )}
          {memoryModelLabel && (
            <span className="provider-memory-pill" title={`当前记忆模型：${memoryModel}`}>
              记忆 · {memoryModelLabel}
            </span>
          )}
        </div>
        <button className="btn soft" disabled={busy} onClick={openCreate}>新增 Provider</button>
      </div>

      {(runtimesLoading || runtimes.length > 0) && (
        <div className="runtime-quota-card">
          <div className="runtime-quota-head">
            <div className="runtime-quota-head-left">
              <span className="runtime-quota-title">已接入 Runtime</span>
              {!runtimesLoading && (
                <span className="badge subtle">{runtimes.length}</span>
              )}
            </div>
            <button
              type="button"
              className={`btn ghost tiny runtime-quota-refresh${anyQuotaLoading ? ' is-spinning' : ''}`}
              disabled={anyQuotaLoading}
              onClick={() => void refreshRuntimeQuotas(true)}
            >
              <Icon name="refresh" size={12} />
              <span>刷新额度</span>
            </button>
          </div>
          {runtimesLoading && runtimes.length === 0 ? (
            <div className="runtime-quota-empty">正在检测本机已接入的 Runtime…</div>
          ) : (
            <div className="runtime-quota-rows">
              {runtimes.map((agent) => {
                const identity = runtimeIdentity(agent.id);
                const entry = runtimeQuotas[agent.id];
                const quota = entry?.quota ?? null;
                const windows =
                  quota && quota.billing === 'subscription' && quota.supported
                    ? quota.windows.filter((w) => Number.isFinite(w.utilization))
                    : [];
                return (
                  <div className="runtime-quota-row" key={agent.id}>
                    <div className="runtime-quota-id">
                      <span
                        className="runtime-quota-dot"
                        style={{ background: identity.color }}
                        aria-hidden="true"
                      />
                      <span className="runtime-quota-name">
                        {identity.displayName || agent.name}
                      </span>
                      {quota?.planType && (
                        <span className="badge subtle">{quota.planType}</span>
                      )}
                    </div>
                    <div className="runtime-quota-detail">
                      {!entry || entry.loading ? (
                        <span className="runtime-quota-note">查询中…</span>
                      ) : windows.length > 0 ? (
                        <div className="runtime-quota-windows">
                          {windows.map((window) => {
                            const left = remainingPercent(window);
                            const reset = resetCountdown(window.resetsAt);
                            const tone =
                              left === 0 ? ' is-empty' : left <= 20 ? ' is-low' : '';
                            return (
                              <span
                                className={`runtime-quota-pill${tone}`}
                                key={window.id}
                                title={`${window.label}：已用 ${window.utilization}% · 剩 ${left}%${reset ? ` · ${reset}` : ''}`}
                              >
                                <span className="runtime-quota-win-label">{window.label}</span>
                                <span className="runtime-quota-win-left">剩 {left}%</span>
                                {reset && (
                                  <span className="runtime-quota-win-reset">{reset}</span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="runtime-quota-note">
                          {quotaUnavailableLabel(quota, entry.failedStatus)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {(configuredProviders.length > 0 || unconfiguredProviders.length > 0) && (
        <div className="provider-group-label">模型 Provider</div>
      )}

      {configuredProviders.length > 0 && (
        <div className="provider-list">
          {configuredProviders.map(renderConfiguredCard)}
        </div>
      )}

      {unconfiguredProviders.length > 0 && (
        <>
          {configuredProviders.length > 0 && (
            <div className="provider-group-label">未配置 ({unconfiguredProviders.length})</div>
          )}
          <div className="provider-list">
            {unconfiguredProviders.map(renderUnconfiguredRow)}
          </div>
        </>
      )}

      {draft && (
        <div className="modal-scrim" onClick={closeEditor}>
          <div
            className="modal provider-modal"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>{title}</span>
              <button className="btn ghost" title="关闭" disabled={busy} onClick={closeEditor}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="provider-form-grid">
            <div className="field">
              <label>ID</label>
              <input
                value={draft.id}
                readOnly={editing}
                placeholder="my-provider"
                onChange={(event) => setDraft({ ...draft, id: event.target.value })}
              />
            </div>
            <div className="field">
              <label>类型</label>
              <select
                value={draft.kind}
                onChange={(event) => setDraft({ ...draft, kind: event.target.value as ProviderKind })}
              >
                <option value="openai">OpenAI-compatible</option>
                <option value="anthropic">Anthropic</option>
              </select>
            </div>
            <div className="field">
              <label>显示名称</label>
              <input
                value={draft.label}
                placeholder="我的 Provider"
                onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              />
            </div>
            <div className="field provider-base-url">
              <label>Base URL</label>
              <input
                value={draft.baseUrl}
                placeholder="https://api.example.com"
                onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label>API Key</label>
            <input
              ref={apiKeyInputRef}
              type="password"
              autoComplete="new-password"
              value={draft.apiKey}
              placeholder={editing ? (draft.hasApiKey ? '已配置；留空不修改' : '未配置；输入新 Key') : '可选，也可以稍后设置'}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value, clearKey: false })}
            />
            {editing && draft.hasApiKey && (
              <label className="provider-clear-key">
                <input
                  type="checkbox"
                  checked={draft.clearKey}
                  onChange={(event) => setDraft({ ...draft, clearKey: event.target.checked, apiKey: '' })}
                />
                清除已保存的 Key（环境变量 fallback 仍可生效）
              </label>
            )}
          </div>

          <div className="provider-model-head">
            <b>模型目录</b>
            <button
              className="btn"
              onClick={() => setDraft({ ...draft, models: [...draft.models, modelDraft()] })}
            >
              添加模型
            </button>
          </div>
          <div className="provider-model-list">
            {draft.models.length === 0 && <div className="hint">还没有模型。至少添加一个模型后 builtin 才会显示为可用。</div>}
            {draft.models.map((model, index) => {
              const isEnabled = model.enabled !== false;
              const qualifiedId = model.id.trim() ? `${draft.id}:${model.id.trim()}` : '';
              const canAssignRole = Boolean(qualifiedId) && isEnabled && (draft.hasApiKey || Boolean(draft.apiKey.trim()));
              const isDefault = Boolean(qualifiedId) && draftDefaultModel === qualifiedId;
              const isMemory = Boolean(qualifiedId) && draftMemoryModel === qualifiedId;
              return (
                <div className={`provider-model-row${isEnabled ? '' : ' is-disabled'}`} key={model.rowKey}>
                  <div className="provider-model-row-bar">
                    <label
                      className="provider-switch"
                      title={isEnabled ? '已启用；关闭后全局不可选用此模型' : '已停用；开启后才能在全局选用此模型'}
                    >
                      <input
                        type="checkbox"
                        checked={isEnabled}
                        onChange={(event) => {
                          const nextEnabled = event.target.checked;
                          patchModel(index, { enabled: nextEnabled });
                          if (!nextEnabled && qualifiedId) {
                            if (draftDefaultModel === qualifiedId) setDraftDefaultModel(null);
                            if (draftMemoryModel === qualifiedId) setDraftMemoryModel(null);
                          }
                        }}
                      />
                      <span className="provider-switch-track" aria-hidden="true" />
                      <span className="provider-switch-label">{isEnabled ? '已启用' : '已停用'}</span>
                    </label>
                    <div className="provider-model-row-actions">
                      {editing && (
                        <>
                          <button
                            type="button"
                            className={`provider-role-btn${isDefault ? ' is-default' : ''}`}
                            disabled={!canAssignRole}
                            title="Builtin 默认模型及 AI 生成 Bot / 内阁时优先使用"
                            onClick={() => {
                              setDraftDefaultModel(isDefault ? null : qualifiedId);
                              setDefaultModelTouched(true);
                            }}
                          >
                            {isDefault ? '✓ 默认' : '设为默认'}
                          </button>
                          <button
                            type="button"
                            className={`provider-role-btn${isMemory ? ' is-memory' : ''}`}
                            disabled={!canAssignRole}
                            title="负责后台整理个人空间里的会话"
                            onClick={() => {
                              setDraftMemoryModel(isMemory ? null : qualifiedId);
                              setMemoryModelTouched(true);
                            }}
                          >
                            {isMemory ? '✓ 记忆' : '用于记忆'}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn danger provider-model-delete"
                        onClick={() => {
                          if (qualifiedId) {
                            if (draftDefaultModel === qualifiedId) setDraftDefaultModel(null);
                            if (draftMemoryModel === qualifiedId) setDraftMemoryModel(null);
                          }
                          setDraft({ ...draft, models: draft.models.filter((_, i) => i !== index) });
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="provider-model-identity">
                    <label className="provider-model-field">
                      <span>模型 ID</span>
                      <input
                        value={model.id}
                        placeholder="model id"
                        onChange={(event) => patchModel(index, { id: event.target.value })}
                      />
                    </label>
                    <label className="provider-model-field">
                      <span>显示名称</span>
                      <input
                        value={model.label ?? ''}
                        placeholder="显示名称"
                        onChange={(event) => patchModel(index, { label: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="provider-model-params">
                    <label className="provider-model-number">
                      <span>上下文</span>
                      <input
                        type="number"
                        value={model.contextWindow ?? ''}
                        placeholder="128000"
                        onChange={(event) => patchModel(index, {
                          contextWindow: event.target.value ? Number(event.target.value) : undefined,
                        })}
                      />
                    </label>
                    <label className="provider-model-number">
                      <span>最大输出</span>
                      <input
                        type="number"
                        value={model.maxOutput ?? ''}
                        placeholder="8192"
                        onChange={(event) => patchModel(index, {
                          maxOutput: event.target.value ? Number(event.target.value) : undefined,
                        })}
                      />
                    </label>
                    <div className="provider-model-flags">
                      <label><input type="checkbox" checked={model.supportsTools !== false} onChange={(event) => patchModel(index, { supportsTools: event.target.checked })} /> Tools</label>
                      <label><input type="checkbox" checked={model.supportsImages === true} onChange={(event) => patchModel(index, { supportsImages: event.target.checked })} /> 图片</label>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

            {error && <div className="error-text">{error}</div>}
            <div className="modal-actions">
              <button className="btn" disabled={busy} onClick={closeEditor}>取消</button>
              <button className="btn primary" disabled={busy} onClick={() => void save()}>
                {busy ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && !draft && <div className="error-text">{error}</div>}
    </section>
  );
}
