import { useEffect, useMemo, useRef, useState } from 'react';
import { useTodos } from '../../store/todos';
import type { TodoDto, TodoPriority } from '../../../../shared/contract';
import { Icon } from '../../ui/Icon';

interface WorkspaceBrief {
  id: string;
  name: string;
}

interface Props {
  connectionId: string | null;
  workspaces: readonly WorkspaceBrief[];
  /** Stamped onto new todos as their origin; null falls back to 「个人」. */
  currentWorkspaceId: string | null;
}

const PRIORITIES: TodoPriority[] = ['none', 'low', 'medium', 'high'];
const PRIORITY_LABEL: Record<TodoPriority, string> = {
  none: '无',
  low: '低',
  medium: '中',
  high: '高',
};
const PRIORITY_RANK: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2, none: 3 };

const pad = (n: number): string => String(n).padStart(2, '0');

function dueLabel(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const md = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return sameYear ? md : `${date.getFullYear()}-${md}`;
}

function toLocalInput(ms: number | null): string {
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** `YYYY-MM-DD` (date-only picker) → local midnight in epoch ms. */
function fromDateInput(value: string): number | null {
  if (!value) return null;
  const ms = new Date(`${value}T00:00:00`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function isOverdue(todo: TodoDto): boolean {
  return todo.status === 'open' && todo.dueAt !== null && todo.dueAt < Date.now();
}

function subtaskProgress(todo: TodoDto): string | null {
  if (!todo.subtasks.length) return null;
  return `${todo.subtasks.filter((s) => s.done).length}/${todo.subtasks.length}`;
}

/** A global todo list: one shared list, each row shows where it came from. */
export function TodosPage({ connectionId, workspaces, currentWorkspaceId }: Props) {
  const scope = useTodos((state) => (connectionId ? state.byConnection[connectionId] : undefined));
  const statusFilter = useTodos((state) => state.statusFilter);
  const tagFilter = useTodos((state) => state.tagFilter);
  const setStatusFilter = useTodos((state) => state.setStatusFilter);
  const setTagFilter = useTodos((state) => state.setTagFilter);
  const load = useTodos((state) => state.load);
  const create = useTodos((state) => state.create);
  const update = useTodos((state) => state.update);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (connectionId) void load(connectionId);
  }, [connectionId, load]);

  useEffect(() => {
    if (!connectionId) return;
    const timer = setInterval(() => void load(connectionId, { silent: true }), 20_000);
    return () => clearInterval(timer);
  }, [connectionId, load]);

  const todos = scope?.todos ?? [];
  const workspaceName = useMemo(() => {
    const map = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
    return (id: string | null): string => (id ? (map.get(id) ?? '已删除工作区') : '个人');
  }, [workspaces]);

  const allTags = useMemo(
    () => Array.from(new Set(todos.flatMap((todo) => todo.tags))).sort(),
    [todos],
  );

  const visible = useMemo(() => {
    const rows = todos.filter(
      (todo) =>
        (statusFilter === 'all' || todo.status === statusFilter) &&
        (!tagFilter || todo.tags.includes(tagFilter)),
    );
    // Keep the daemon ordering (due/priority) but expose it consistently.
    return [...rows].sort((a, b) => {
      if ((a.status === 'done') !== (b.status === 'done')) return a.status === 'done' ? 1 : -1;
      if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) {
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      }
      if (a.dueAt === null && b.dueAt === null) return 0;
      if (a.dueAt === null) return 1;
      if (b.dueAt === null) return -1;
      return a.dueAt - b.dueAt;
    });
  }, [todos, statusFilter, tagFilter]);

  // Keep the detail pane in lockstep with the list: when the selected todo
  // leaves the current filter (e.g. it was just completed under "未完成"), clear
  // it rather than showing a phantom item that is no longer in the list.
  const selected = visible.find((todo) => todo.id === selectedId) ?? null;

  async function handleCreate(input: {
    title: string;
    priority: TodoPriority;
    dueAt: number | null;
  }): Promise<boolean> {
    if (!connectionId) return false;
    const title = input.title.trim();
    if (!title) return false;
    setActionError(null);
    const result = await create(connectionId, {
      title,
      priority: input.priority,
      dueAt: input.dueAt,
      workspaceId: currentWorkspaceId,
    });
    if (result.ok) {
      setComposing(false);
      setSelectedId(result.todo.id);
      return true;
    }
    setActionError(result.error);
    return false;
  }

  async function handleToggle(todo: TodoDto): Promise<void> {
    if (!connectionId) return;
    setActionError(null);
    const result = await update(connectionId, todo.id, {
      status: todo.status === 'done' ? 'open' : 'done',
    });
    if (!result.ok) setActionError(result.error);
  }

  const openCount = todos.filter((todo) => todo.status === 'open').length;
  const doneCount = todos.length - openCount;

  return (
    <div className="tasks">
      <div className="tasks-head">
        <div>
          <div className="title">待办</div>
          <div className="sub">全局共 {openCount} 项未完成 · 来自所有工作区</div>
        </div>
        <div className="todo-filters">
          {(['all', 'open', 'done'] as const).map((value) => (
            <button
              key={value}
              className={`todo-chip${statusFilter === value ? ' active' : ''}`}
              onClick={() => setStatusFilter(value)}
            >
              {value === 'all' ? '全部' : value === 'open' ? '未完成' : '已完成'}
            </button>
          ))}
        </div>
      </div>

      {scope?.error && <div className="tasks-message">{scope.error}</div>}
      {actionError && <div className="tasks-message">{actionError}</div>}

      <div className="tasks-split">
        <div className="tasks-list">
          <button className="todo-new-btn" onClick={() => setComposing(true)}>
            <Icon name="plus" size={14} /> 新建待办
          </button>

          {allTags.length > 0 && (
            <div className="todo-filters todo-tag-filters">
              <button
                className={`todo-chip${tagFilter === null ? ' active' : ''}`}
                onClick={() => setTagFilter(null)}
              >
                全部标签
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  className={`todo-chip${tagFilter === tag ? ' active' : ''}`}
                  onClick={() => setTagFilter(tag === tagFilter ? null : tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}

          {visible.length === 0 ? (
            <div className="todo-empty">
              <p>
                {statusFilter === 'done'
                  ? '还没有已完成的待办'
                  : statusFilter === 'open'
                    ? '没有未完成的待办'
                    : '还没有待办'}
              </p>
              <p className="todo-hint">
                {statusFilter === 'open' && doneCount > 0
                  ? '已完成的事项在「已完成」里，随时可以切过去查看或改回。'
                  : '点上方「新建待办」，或让 agent 通过 paboot_todos 工具创建。'}
              </p>
            </div>
          ) : (
            visible.map((todo) => (
              <div
                key={todo.id}
                className={`todo-row${todo.id === selected?.id ? ' selected' : ''}${todo.status === 'done' ? ' done' : ''}`}
                onClick={() => setSelectedId(todo.id)}
              >
                <button
                  className={`todo-check${todo.status === 'done' ? ' checked' : ''}`}
                  aria-label={todo.status === 'done' ? '标为未完成' : '标为完成'}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleToggle(todo);
                  }}
                >
                  {todo.status === 'done' && <Icon name="check" size={12} />}
                </button>
                <div className="todo-row-main">
                  <div className="todo-row-title">{todo.title}</div>
                  <div className="todo-row-meta">
                    {todo.priority !== 'none' && (
                      <span className={`todo-priority p-${todo.priority}`}>{PRIORITY_LABEL[todo.priority]}</span>
                    )}
                    {todo.dueAt !== null && (
                      <span className={`todo-due${isOverdue(todo) ? ' overdue' : ''}`}>{dueLabel(todo.dueAt)}</span>
                    )}
                    {todo.tags.map((tag) => (
                      <span key={tag} className="todo-tag">
                        #{tag}
                      </span>
                    ))}
                    {subtaskProgress(todo) && <span className="todo-progress">{subtaskProgress(todo)}</span>}
                    <span className="todo-origin">
                      {todo.source === 'ai' ? 'AI' : '我'} · {workspaceName(todo.workspaceId)}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="tasks-detail">
          {selected && connectionId ? (
            <TodoDetail
              key={selected.id}
              connectionId={connectionId}
              todo={selected}
              workspaces={workspaces}
              workspaceName={workspaceName}
              onError={setActionError}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <div className="tasks-detail-empty">选择左侧一条待办查看详情</div>
          )}
        </div>
      </div>

      {composing && (
        <TodoDialog onCreate={handleCreate} onClose={() => setComposing(false)} />
      )}
    </div>
  );
}

interface DialogProps {
  onCreate(input: { title: string; priority: TodoPriority; dueAt: number | null }): Promise<boolean>;
  onClose(): void;
}

/** Modal for a new todo. Title is a 3-line textarea; ⌘/Ctrl+Enter adds. */
function TodoDialog({ onCreate, onClose }: DialogProps) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TodoPriority>('none');
  const [due, setDue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  async function submit(): Promise<void> {
    if (!title.trim() || submitting) return;
    setSubmitting(true);
    const ok = await onCreate({ title, priority, dueAt: fromDateInput(due) });
    setSubmitting(false);
    if (ok) onClose();
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal todo-dialog"
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <span>新建待办</span>
          <button className="btn ghost" title="关闭" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <textarea
          ref={titleRef}
          className="todo-dialog-input"
          rows={3}
          placeholder="要做什么？"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit();
            if (event.key === 'Escape') onClose();
          }}
        />
        <div className="todo-dialog-meta">
          <div className="todo-pri-group" role="group" aria-label="优先级">
            {PRIORITIES.map((value) => (
              <button
                key={value}
                type="button"
                className={`todo-pri p-${value}${priority === value ? ' active' : ''}`}
                onClick={() => setPriority(value)}
              >
                {PRIORITY_LABEL[value]}
              </button>
            ))}
          </div>
          <input
            type="date"
            className="todo-due-input"
            value={due}
            onChange={(event) => setDue(event.target.value)}
            title="截止日期（可选）"
          />
        </div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void submit()}
            disabled={submitting || !title.trim()}
          >
            {submitting ? '添加中…' : '添加'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface DetailProps {
  connectionId: string;
  todo: TodoDto;
  workspaces: readonly WorkspaceBrief[];
  workspaceName(id: string | null): string;
  onError(message: string | null): void;
  onDeleted(): void;
}

function TodoDetail({ connectionId, todo, workspaces, workspaceName, onError, onDeleted }: DetailProps) {
  const update = useTodos((state) => state.update);
  const remove = useTodos((state) => state.remove);
  const addSubtask = useTodos((state) => state.addSubtask);
  const toggleSubtask = useTodos((state) => state.toggleSubtask);
  const deleteSubtask = useTodos((state) => state.deleteSubtask);
  const [newSubtask, setNewSubtask] = useState('');

  async function patch(next: Parameters<typeof update>[2]): Promise<void> {
    onError(null);
    const result = await update(connectionId, todo.id, next);
    if (!result.ok) onError(result.error);
  }

  async function handleDelete(): Promise<void> {
    if (!window.confirm('删除这条待办？此操作不可撤销。')) return;
    const result = await remove(connectionId, todo.id);
    if (result.ok) onDeleted();
    else onError(result.error);
  }

  async function handleAddSubtask(): Promise<void> {
    const title = newSubtask.trim();
    if (!title) return;
    onError(null);
    const result = await addSubtask(connectionId, todo.id, title);
    if (result.ok) setNewSubtask('');
    else onError(result.error);
  }

  return (
    <div className="todo-detail">
      <input
        className="todo-title-input"
        defaultValue={todo.title}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value && value !== todo.title) void patch({ title: value });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
        }}
      />

      <div className="todo-detail-grid">
        <label>
          <span>优先级</span>
          <select value={todo.priority} onChange={(event) => void patch({ priority: event.target.value as TodoPriority })}>
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>截止</span>
          <input
            type="datetime-local"
            value={toLocalInput(todo.dueAt)}
            onChange={(event) => void patch({ dueAt: fromLocalInput(event.target.value) })}
          />
        </label>
        <label>
          <span>工作区</span>
          <select
            value={todo.workspaceId ?? ''}
            onChange={(event) => void patch({ workspaceId: event.target.value || null })}
          >
            <option value="">个人（无工作区）</option>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>标签</span>
          <input
            defaultValue={todo.tags.join(', ')}
            placeholder="用逗号分隔"
            onBlur={(event) => {
              const tags = event.target.value
                .split(',')
                .map((tag) => tag.trim())
                .filter(Boolean);
              const current = [...todo.tags].sort().join(',');
              const next = [...tags].sort().join(',');
              if (current !== next) void patch({ tags });
            }}
          />
        </label>
      </div>

      <div className="todo-detail-meta">
        <span>{todo.source === 'ai' ? 'AI 创建' : '手动创建'}</span>
        <span>来源：{workspaceName(todo.workspaceId)}</span>
        <span>{new Date(todo.createdAt).toLocaleString()}</span>
      </div>

      <div className="todo-subtasks">
        <div className="todo-subtasks-head">子任务</div>
        {todo.subtasks.map((subtask) => (
          <div key={subtask.id} className={`todo-subtask${subtask.done ? ' done' : ''}`}>
            <button
              className={`todo-check${subtask.done ? ' checked' : ''}`}
              onClick={() => void toggleSubtask(connectionId, todo.id, subtask.id, !subtask.done)}
            >
              {subtask.done && <Icon name="check" size={12} />}
            </button>
            <span>{subtask.title}</span>
            <button
              className="icon-btn"
              title="删除子任务"
              onClick={() => void deleteSubtask(connectionId, todo.id, subtask.id)}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
        <div className="todo-subtask-add">
          <input
            className="todo-input"
            placeholder="添加子任务…"
            value={newSubtask}
            onChange={(event) => setNewSubtask(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void handleAddSubtask();
            }}
          />
          <button className="icon-btn" title="添加子任务" onClick={() => void handleAddSubtask()}>
            <Icon name="plus" size={14} />
          </button>
        </div>
      </div>

      <div className="todo-detail-actions">
        <button
          className="btn"
          onClick={() => void patch({ status: todo.status === 'done' ? 'open' : 'done' })}
        >
          {todo.status === 'done' ? '标为未完成' : '标记完成'}
        </button>
        <button className="btn danger" onClick={() => void handleDelete()}>
          删除
        </button>
      </div>
    </div>
  );
}
