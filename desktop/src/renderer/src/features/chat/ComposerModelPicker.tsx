import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { quotaBadge } from './quotaBadge';
import type { ModelOptionDto, ModelParameterDto, RuntimeQuotaDto } from '../../../../shared/contract';

interface Props {
  model: string | null;
  models: ModelOptionDto[];
  modelsLoading?: boolean;
  modelsError: string | null;
  /** Subscription quota of the active runtime; absent for API-key runtimes. */
  quota?: RuntimeQuotaDto | null;
  modelParameters: Record<string, string>;
  disabled?: boolean;
  onSelect(model: string | null, parameters: Record<string, string>): void;
  onRefresh?(): void;
  onOpen?(): void;
}

export interface Point {
  x: number;
  y: number;
}

export interface SubmenuBounds {
  left: number;
  top: number;
  bottom: number;
}

/**
 * Resolve the model currently active in the UI.
 * When `session.model` is unset (`null`), display the runtime's first/default
 * model directly instead of a vague "默认模型" placeholder, so its parameters
 * (such as Thinking effort) are immediately inspectable and selectable.
 */
export function resolveActiveModel(
  model: string | null,
  models: readonly ModelOptionDto[],
): ModelOptionDto | null {
  if (model) {
    return models.find((option) => option.id === model) ?? null;
  }
  return models.find((option) => option.isDefault) ?? models[0] ?? null;
}

/** Filter `current` parameters down to values supported by `target`. */
export function compatibleModelParameters(
  target: ModelOptionDto | null,
  current: Record<string, string>,
): Record<string, string> {
  const supported = target?.parameters ?? [];
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) =>
      supported.some(
        (parameter) =>
          parameter.id === key && parameter.values.some((option) => option.id === value),
      ),
    ),
  );
}

/** Label for a model parameter header (e.g. `Thinking effort`). */
export function modelParameterHeading(parameter: ModelParameterDto): string {
  return parameter.id === 'reasoningEffort' ? 'Thinking effort' : parameter.label || parameter.id;
}

/** Short label for the primary parameter value shown beside a model name. */
export function primaryParameterValueLabel(
  option: ModelOptionDto,
  explicitParameters: Record<string, string> | null,
): string | null {
  const param = option.parameters?.[0];
  if (!param) return null;
  const activeId = (explicitParameters ? explicitParameters[param.id] : undefined) ?? param.defaultId;
  if (!activeId) return null;
  return param.values.find((value) => value.id === activeId)?.label || activeId;
}

/**
 * Classic safe-triangle hover-intent check: returns `true` when the pointer is
 * travelling rightward from `anchor` toward the right-hand submenu edge, so
 * briefly grazing a neighboring model row never hijacks the open submenu.
 */
export function isMovingTowardSubmenu(
  anchor: Point | null,
  current: Point,
  submenu: SubmenuBounds | null,
): boolean {
  if (!anchor || !submenu) return false;
  if (current.x <= anchor.x || anchor.x >= submenu.left) return false;
  const b: Point = { x: submenu.left, y: submenu.top - 16 };
  const c: Point = { x: submenu.left, y: submenu.bottom + 16 };
  const sign = (p1: Point, p2: Point, p3: Point): number =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = sign(current, anchor, b);
  const d2 = sign(current, b, c);
  const d3 = sign(current, c, anchor);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Display name of a model's upstream provider, if present or encoded in `provider:model`. */
export function modelProviderLabel(option: ModelOptionDto): string | null {
  const explicit = option.providerLabel?.trim();
  if (explicit) return explicit;
  const colon = option.id.indexOf(':');
  return colon > 0 ? option.id.slice(0, colon) : null;
}

export interface ModelProviderGroup {
  provider: string | null;
  items: Array<{ option: ModelOptionDto; flatIndex: number }>;
}

/**
 * Group models by provider when at least two distinct providers are present.
 * Single-provider lists stay flat with `provider: null` so non-builtin runtimes
 * and single-key setups have zero extra chrome.
 */
export function groupModelsByProvider(models: readonly ModelOptionDto[]): ModelProviderGroup[] {
  if (models.length === 0) return [];
  const providerOrder: string[] = [];
  const buckets = new Map<string, ModelOptionDto[]>();
  for (const option of models) {
    const label = modelProviderLabel(option);
    if (!label) continue;
    let bucket = buckets.get(label);
    if (!bucket) {
      bucket = [];
      buckets.set(label, bucket);
      providerOrder.push(label);
    }
    bucket.push(option);
  }
  if (providerOrder.length < 2) {
    return [
      {
        provider: null,
        items: models.map((option, flatIndex) => ({ option, flatIndex })),
      },
    ];
  }
  let cursor = 0;
  const groups: ModelProviderGroup[] = [];
  for (const provider of providerOrder) {
    const items = (buckets.get(provider) ?? []).map((option) => ({
      option,
      flatIndex: cursor++,
    }));
    groups.push({ provider, items });
  }
  const ungrouped = models.filter((option) => !modelProviderLabel(option));
  if (ungrouped.length > 0) {
    groups.push({
      provider: '其他',
      items: ungrouped.map((option) => ({ option, flatIndex: cursor++ })),
    });
  }
  return groups;
}

const HOVER_GRACE_MS = 220;

export function ComposerModelPicker({
  model,
  models,
  modelsLoading = false,
  modelsError,
  quota = null,
  modelParameters,
  disabled = false,
  onSelect,
  onRefresh,
  onOpen,
}: Props) {
  const [open, setOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [submenuBottom, setSubmenuBottom] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pointerAnchorRef = useRef<Point | null>(null);
  const lastPointerRef = useRef<Point | null>(null);
  const switchTimerRef = useRef<number | null>(null);

  const activeModel = resolveActiveModel(model, models);
  const activeModelId = model ?? activeModel?.id ?? null;
  const providerGroups = groupModelsByProvider(models);
  const hasMultipleProviders = providerGroups.length > 1;
  const orderedModels = providerGroups.flatMap((group) => group.items.map((item) => item.option));
  // Only a subscription reports a rolling window; an API-key login gets none.
  const badge = quotaBadge(quota);

  function clearSwitchTimer(): void {
    if (switchTimerRef.current !== null) {
      window.clearTimeout(switchTimerRef.current);
      switchTimerRef.current = null;
    }
  }

  function alignSubmenuToRow(optionId: string): void {
    const popover = popoverRef.current;
    const row = rowRefs.current[optionId];
    if (!popover || !row) {
      setSubmenuBottom(6);
      return;
    }
    const popoverRect = popover.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const submenuHeight = submenuRef.current?.getBoundingClientRect().height ?? 0;
    // Align the submenu's bottom edge with the hovered row's bottom edge so it
    // glides vertically with every row and grows upward into the open transcript
    // area, never poking below the composer bar. Only clamp against the viewport top.
    const desiredBottom = Math.max(0, Math.round(popoverRect.bottom - rowRect.bottom));
    const maxViewportBottom =
      submenuHeight > 0
        ? Math.max(0, Math.round(popoverRect.bottom - submenuHeight - 12))
        : desiredBottom;
    setSubmenuBottom(Math.min(desiredBottom, maxViewportBottom));
  }

  function activateHover(optionId: string | null): void {
    clearSwitchTimer();
    setHoveredId(optionId);
    pointerAnchorRef.current = lastPointerRef.current;
    if (optionId) {
      requestAnimationFrame(() => alignSubmenuToRow(optionId));
    }
  }

  useEffect(() => {
    if (!open) {
      clearSwitchTimer();
      setHoveredId(null);
      pointerAnchorRef.current = null;
      lastPointerRef.current = null;
      return;
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearSwitchTimer();
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const triggerName = activeModel
    ? activeModel.label || activeModel.id
    : model || (modelsError ? '模型加载失败' : '暂无模型');
  const triggerProvider = hasMultipleProviders && activeModel ? modelProviderLabel(activeModel) : null;
  const triggerEffort = activeModel
    ? primaryParameterValueLabel(activeModel, modelParameters)
    : null;

  const hoveredOption =
    hoveredId !== null
      ? (models.find((option) => option.id === hoveredId && (option.parameters?.length ?? 0) > 0) ??
        null)
      : null;

  function handleRowPointerEnter(option: ModelOptionDto, event: React.MouseEvent): void {
    const nextId = (option.parameters?.length ?? 0) > 0 ? option.id : null;
    const current: Point = { x: event.clientX, y: event.clientY };
    lastPointerRef.current = current;

    if (nextId === hoveredId) {
      clearSwitchTimer();
      return;
    }

    const submenuEl = submenuRef.current;
    const submenuBounds = submenuEl ? submenuEl.getBoundingClientRect() : null;
    if (
      hoveredOption &&
      isMovingTowardSubmenu(pointerAnchorRef.current, current, submenuBounds)
    ) {
      clearSwitchTimer();
      switchTimerRef.current = window.setTimeout(() => {
        switchTimerRef.current = null;
        activateHover(nextId);
      }, HOVER_GRACE_MS);
      return;
    }

    activateHover(nextId);
  }

  function handleListMouseMove(event: React.MouseEvent): void {
    const current: Point = { x: event.clientX, y: event.clientY };
    const prev = lastPointerRef.current;
    lastPointerRef.current = current;
    // Update the triangle origin whenever moving vertically or leftward so the
    // safe zone stays tight around the user's current row.
    if (!prev || current.x <= prev.x) {
      pointerAnchorRef.current = current;
    }
  }

  function handleRowKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
    option: ModelOptionDto,
  ): void {
    if (event.key === 'ArrowDown' && orderedModels.length > 0) {
      event.preventDefault();
      const next = orderedModels[(index + 1) % orderedModels.length];
      if (next) rowRefs.current[next.id]?.focus();
      return;
    }
    if (event.key === 'ArrowUp' && orderedModels.length > 0) {
      event.preventDefault();
      const prev = orderedModels[(index - 1 + orderedModels.length) % orderedModels.length];
      if (prev) rowRefs.current[prev.id]?.focus();
      return;
    }
    if (event.key === 'ArrowRight' && (option.parameters?.length ?? 0) > 0) {
      event.preventDefault();
      activateHover(option.id);
      requestAnimationFrame(() => {
        const firstSubitem = submenuRef.current?.querySelector<HTMLButtonElement>('button');
        firstSubitem?.focus();
      });
    }
  }

  function handleSubmenuKeyDown(
    event: React.KeyboardEvent<HTMLDivElement>,
    ownerModelId: string,
  ): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      rowRefs.current[ownerModelId]?.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = Array.from(
        submenuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
      );
      if (items.length === 0) return;
      event.preventDefault();
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        currentIndex < 0 ? 0 : (currentIndex + delta + items.length) % items.length;
      items[nextIndex]?.focus();
    }
  }

  function pickModel(option: ModelOptionDto): void {
    const nextParams = compatibleModelParameters(option, modelParameters);
    setOpen(false);
    onSelect(option.id, nextParams);
  }

  function pickParameter(option: ModelOptionDto, parameterId: string, valueId: string): void {
    const nextParams = {
      ...compatibleModelParameters(option, modelParameters),
      [parameterId]: valueId,
    };
    setOpen(false);
    onSelect(option.id, nextParams);
  }

  function handleRefresh(): void {
    if (!onRefresh || modelsLoading) return;
    onRefresh();
  }

  return (
    <div className="composer-model-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`composer-model-btn${open ? ' is-open' : ''}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          modelsError ??
          (triggerProvider
            ? `${triggerProvider} · ${triggerName}（从下一轮开始生效）`
            : '切换模型或推理强度（从下一轮开始生效）')
        }
        onClick={() =>
          setOpen((wasOpen) => {
            if (!wasOpen) onOpen?.();
            return !wasOpen;
          })
        }
      >
        {triggerProvider && <span className="composer-model-provider">{triggerProvider}</span>}
        <span className="composer-model-name">{triggerName}</span>
        {triggerEffort && <span className="composer-model-effort">{triggerEffort}</span>}
        <Icon name="chevron-down" size={12} className="composer-model-caret" />
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="composer-model-popover"
          role="menu"
          aria-label="模型选择"
          onMouseMove={handleListMouseMove}
          onMouseLeave={() => activateHover(null)}
        >
          <div className="composer-model-head" onMouseEnter={() => activateHover(null)}>
            <span className="composer-model-head-title">Model</span>
            {badge && (
              <span className="composer-model-quota" title={badge.title}>
                {badge.text}
              </span>
            )}
            {onRefresh && (
              <button
                type="button"
                className={`icon-btn composer-model-refresh${modelsLoading ? ' is-spinning' : ''}`}
                disabled={modelsLoading}
                title="刷新模型与订阅额度"
                aria-label="刷新模型与订阅额度"
                onClick={handleRefresh}
              >
                <Icon name="refresh" size={13} />
              </button>
            )}
          </div>

          <div className="composer-model-list">
            {models.length === 0 ? (
              <div className="composer-model-empty">
                {modelsError ?? '当前 Runtime 暂无可选模型'}
              </div>
            ) : (
              providerGroups.map((group, groupIndex) => (
                <div className="composer-model-group" key={group.provider ?? '__flat__'}>
                  {group.provider && (
                    <div
                      className={`composer-model-group-label${groupIndex > 0 ? ' has-sep' : ''}`}
                      onMouseEnter={() => activateHover(null)}
                    >
                      {group.provider}
                    </div>
                  )}
                  {group.items.map(({ option, flatIndex }) => {
                    const isSelected = activeModelId === option.id;
                    const hasParams = (option.parameters?.length ?? 0) > 0;
                    const isHovered = hoveredOption?.id === option.id;
                    const effortLabel = primaryParameterValueLabel(
                      option,
                      isSelected ? modelParameters : null,
                    );
                    return (
                      <button
                        key={option.id}
                        ref={(el) => {
                          rowRefs.current[option.id] = el;
                        }}
                        type="button"
                        role="menuitem"
                        className={`composer-model-row${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}`}
                        onMouseEnter={(event) => handleRowPointerEnter(option, event)}
                        onFocus={() => activateHover(hasParams ? option.id : null)}
                        onKeyDown={(event) => handleRowKeyDown(event, flatIndex, option)}
                        onClick={() => pickModel(option)}
                      >
                        <span className="composer-model-row-main">
                          <span className="composer-model-row-name">{option.label || option.id}</span>
                          {effortLabel && (
                            <span className="composer-model-row-effort">{effortLabel}</span>
                          )}
                        </span>
                        {hasParams ? (
                          <Icon name="chevron-right" size={13} className="composer-model-arrow" />
                        ) : isSelected ? (
                          <Icon name="check" size={14} className="composer-model-check" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {model !== null && (
            <>
              <div className="composer-perm-divider" />
              <button
                type="button"
                role="menuitem"
                className="composer-perm-manage"
                onMouseEnter={() => activateHover(null)}
                onClick={() => {
                  setOpen(false);
                  onSelect(null, {});
                }}
              >
                恢复 Runtime 默认
              </button>
            </>
          )}

          {hoveredOption && hoveredOption.parameters && hoveredOption.parameters.length > 0 && (
            <div
              ref={submenuRef}
              className="composer-model-submenu"
              style={{ bottom: `${submenuBottom}px` }}
              role="menu"
              aria-label={modelParameterHeading(hoveredOption.parameters[0]!)}
              onMouseEnter={() => clearSwitchTimer()}
              onKeyDown={(event) => handleSubmenuKeyDown(event, hoveredOption.id)}
            >
              {hoveredOption.parameters.map((parameter, paramIndex) => {
                const isSelectedModel = activeModelId === hoveredOption.id;
                const activeValueId = isSelectedModel
                  ? (modelParameters[parameter.id] ?? parameter.defaultId ?? null)
                  : (parameter.defaultId ?? null);
                return (
                  <div key={parameter.id} className="composer-model-param-group">
                    {paramIndex > 0 && <div className="composer-perm-divider" />}
                    <div className="composer-model-subhead">
                      <span>{modelParameterHeading(parameter)}</span>
                      <span className="composer-model-subhead-model">
                        {hoveredOption.label || hoveredOption.id}
                      </span>
                    </div>
                    {parameter.values.map((value) => {
                      const checked = isSelectedModel && activeValueId === value.id;
                      return (
                        <button
                          key={value.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={checked}
                          className={`composer-model-subitem${checked ? ' is-active' : ''}`}
                          onClick={() => pickParameter(hoveredOption, parameter.id, value.id)}
                        >
                          <span>{value.label || value.id}</span>
                          {checked && (
                            <Icon name="check" size={14} className="composer-model-check" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
